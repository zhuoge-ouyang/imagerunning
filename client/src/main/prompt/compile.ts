import { ANGLES, ANGLE_LABEL, LIMITS, refKey } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { CompiledPrompt, GarmentCategory, JobInput, PromptCompileInput, PromptParts, Warning } from '@shared/types';
import { fitsTemplate, getTemplate, renderBlock, templateNotFound } from './catalog';

const garmentLabel: Record<GarmentCategory, string> = {
  top: 'upper garment', pants: 'pants or shorts', skirt: 'skirt', dress: 'dress',
};

const CJK = /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u;

export function checkPromptLength(prompt: string, angle: PromptCompileInput['angle']): Warning[] {
  let cjk = 0;
  let other = 0;
  for (const char of prompt) {
    if (CJK.test(char)) cjk++;
    else other++;
  }
  if (other + cjk * LIMITS.promptCjkWeight <= LIMITS.promptSoftLength) return [];
  return [{
    code: 'PROMPT_SOFT_LENGTH',
    angle,
    message: ANGLE_LABEL[angle] + '：提示词超过 ' + LIMITS.promptSoftLength + ' 个英文等效字符，生成可能更慢。可删掉重复的约束。',
  }];
}

function pictureOf(ref: JobInput): string {
  return '<Picture ' + ref.picture + '>';
}

function garmentView(ref: JobInput): string | undefined {
  const garmentId = ref.garmentId;
  return garmentId === null ? undefined : ANGLES.find((angle) => ref.key === refKey.garmentView(garmentId, angle));
}

function garmentName(garment: PromptCompileInput['garments'][number]): string {
  const category = garmentLabel[garment.category];
  return garment.name.trim() ? category + ' (' + garment.name.trim() + ')' : category;
}

function pictureRole(ref: JobInput, input: PromptCompileInput): string {
  const picture = pictureOf(ref);
  const garment = input.garments.find(({ id }) => id === ref.garmentId);
  const label = garment ? garmentName(garment) : 'garment';
  const view = garmentView(ref);
  let role: string;
  switch (ref.role) {
    case 'model_base':
      role = picture + ' is the base photograph to edit, showing the model from the ' + input.angle + '.';
      break;
    case 'garment_view':
      role = picture + ' shows the ' + label + (view ? ' from the ' + view : '') + '.';
      if (input.angle === 'side' && view === 'front') role += ' Use this front view for trim, color, and fabric.';
      break;
    case 'garment_aux':
      role = picture + ' is a supplementary reference for the ' + label + ' (' + ref.label + '). Use it only for garment construction.';
      break;
    case 'detail':
      role = picture + ' is a close-up for the ' + label + ' (' + ref.label + '). Match the visible details in their original locations.';
      break;
    case 'consistency':
      role = picture + ' is the approved front fitting of the same outfit on this model; keep its colors, trims, and garment accessories consistent while preserving the pose, camera angle, and composition of <Picture 1>.';
      break;
    case 'fill_source':
      role = picture + ' is a source reference.';
      break;
  }
  return role + (ref.mirrored ? ' This reference has been flipped horizontally; use its submitted orientation.' : '');
}

export function compilePrompt(input: PromptCompileInput): CompiledPrompt {
  if (input.kind !== 'fitting') throw new StudioError(makeError('NOT_IMPLEMENTED', 'T6 仅支持换装提示词'));
  const { prompt: state, angle, garments } = input;
  const fitting = getTemplate(state.fittingTemplateId);
  if (fitting.kind !== 'fitting' || !fitsTemplate(fitting, input.outfitType)) throw templateNotFound(state.fittingTemplateId);
  const output = getTemplate(state.outputPresetId);
  if (output.kind !== 'output') throw templateNotFound(state.outputPresetId);

  const garmentSources = { g1: '', g2: '' };
  for (const garment of garments) {
    const views = input.inputs.filter((ref) => ref.role === 'garment_view' && ref.garmentId === garment.id);
    const primary = views.find((ref) => garmentView(ref) === angle) ?? views[0];
    garmentSources[garment.id] = 'the ' + garmentName(garment) + (primary ? ' from ' + pictureOf(primary) : '');
  }
  const textOnly = input.textOnly.flatMap(({ garmentId, text }) => {
    const garment = garments.find(({ id }) => id === garmentId);
    if (!garment || !text.trim()) return [];
    return ['Use this written ' + angle + ' construction for the ' + garmentName(garment) +
      ' where that view has no image: ' + text.trim()];
  }).join('\n');
  const facing = input.model.facing === 'unknown' ? 'side profile' : input.model.facing + '-facing 90-degree side profile';
  const parts: PromptParts = {
    template: renderBlock(fitting.angles[angle], {
      ...garmentSources,
      pictureRoles: input.inputs.map((ref) => pictureRole(ref, input)).join('\n'),
      baseClothing: input.model.wearing.trim() ? 'Original clothing in <Picture 1>: ' + input.model.wearing.trim() : '',
      sideFacing: facing,
      textOnly,
    }),
    garment: garments.filter(({ description }) => description.trim()).map((garment) => renderBlock(
      fitting.garmentDescription, { label: garmentName(garment), description: garment.description.trim() },
    )).join('\n'),
    common: state.common.trim(),
    angle: state.perAngle[angle].trim(),
    output: output.text.trim(),
    fixes: '',
  };
  const prompt = Object.values(parts).filter(Boolean).join('\n\n');
  return { prompt, parts, warnings: checkPromptLength(prompt, angle) };
}
