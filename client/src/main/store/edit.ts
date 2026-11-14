/**
 * 编辑命令的纯函数实现：在草稿上就地修改（不依赖 electron，便于单测，T2 可直接复用）。
 * 参数不合法一律抛 INVALID_COMMAND；调用方（store.mutate）保证抛错时任务不变。
 */
import { ulid } from 'ulid';
import { ANGLES, ANGLE_LABEL, LIMITS, emptySlot, refKey } from '@shared/constants';
import type { EditCommand } from '@shared/ipc';
import type {
  Angle,
  Facing,
  Garment,
  GarmentId,
  OutputSettings,
  Project,
  ReviewChecklist,
  ReviewStatus,
  SlotTarget,
  ViewSlot,
} from '@shared/types';
import { notImplemented } from '../util/notImplemented';
import { createGarments, fittingTemplateIdFor } from './factory';
import { invalidCommand, validOutfitType } from './validation';

export { invalidCommand } from './validation';

/** ComfyUI 的 MAX_RESOLUTION */
const MAX_OUTPUT_EDGE = 16384;
const FACINGS: readonly Facing[] = ['left', 'right', 'unknown'];
const REVIEWS: readonly ReviewStatus[] = ['none', 'pending', 'approved', 'needs_fix'];
const CHECKLIST_KEYS: readonly (keyof ReviewChecklist)[] = ['person', 'garment', 'consistency', 'artifacts'];

function assertAngle(value: unknown): asserts value is Angle {
  if (!ANGLES.includes(value as Angle)) throw invalidCommand(`未知角度：${String(value)}`);
}

function assertString(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string') throw invalidCommand(`${field} 必须是字符串`);
}

function assertBoolean(value: unknown, field: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw invalidCommand(`${field} 必须是 true 或 false`);
}

function assertAsset(project: Project, id: unknown): asserts id is string {
  if (typeof id !== 'string' || !Object.hasOwn(project.assets, id)) {
    throw invalidCommand(`任务里没有素材 ${String(id)}`);
  }
}

function referenceAngles(value: unknown): Angle[] {
  if (!Array.isArray(value)) throw invalidCommand('useIn 必须是角度数组');
  return [...new Set(value.map((angle: unknown) => {
    assertAngle(angle);
    return angle;
  }))];
}

function activeRefKeys(project: Project): Set<string> {
  const keys = ANGLES.flatMap((angle) => [refKey.modelView(angle), refKey.result(angle)]);
  for (const garment of project.garments) {
    keys.push(...ANGLES.map((angle) => refKey.garmentView(garment.id, angle)));
    keys.push(...garment.aux.map(({ id }) => refKey.garmentAux(garment.id, id)));
    keys.push(...garment.details.map(({ id }) => refKey.garmentDetail(garment.id, id)));
  }
  return new Set(keys);
}

function pruneRefOverrides(project: Project): void {
  const keys = activeRefKeys(project);
  for (const angle of ANGLES) {
    project.angles[angle].refOverrides = project.angles[angle].refOverrides.filter(({ key }) => keys.has(key));
  }
}

export function findGarment(project: Project, garmentId: GarmentId): Garment {
  const garment = project.garments.find((g) => g.id === garmentId);
  if (!garment) throw invalidCommand(`任务里没有服装 ${String(garmentId)}`);
  return garment;
}

/** 槽位对象（模特或某件服装）的各角度槽位 */
export function viewsOf(project: Project, target: SlotTarget): Record<Angle, ViewSlot> {
  if (typeof target === 'object' && target !== null) {
    if (target.type === 'model') return project.model.views;
    if (target.type === 'garment') return findGarment(project, target.garmentId).views;
  }
  throw invalidCommand(`未知的槽位对象：${JSON.stringify(target)}`);
}

function checkEdge(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_OUTPUT_EDGE) {
    throw invalidCommand(`${label}必须是 0–${MAX_OUTPUT_EDGE} 的整数（0 表示跟随 Picture 1）：${String(value)}`);
  }
  return value;
}

function applyOutputPatch(output: OutputSettings, patch: unknown): void {
  if (typeof patch !== 'object' || patch === null) throw invalidCommand('setOutput.patch 必须是对象');
  const p = patch as Partial<OutputSettings>;
  if (p.width !== undefined) output.width = checkEdge(p.width, '输出宽度');
  if (p.height !== undefined) output.height = checkEdge(p.height, '输出高度');
  if (p.candidates !== undefined) {
    const n = p.candidates;
    if (!Number.isInteger(n) || n < LIMITS.minCandidates || n > LIMITS.maxCandidates) {
      throw invalidCommand(`候选数量必须是 ${LIMITS.minCandidates}–${LIMITS.maxCandidates} 的整数：${String(n)}`);
    }
    output.candidates = n;
  }
  if (p.seedMode !== undefined) {
    if (p.seedMode !== 'fixed' && p.seedMode !== 'random') {
      throw invalidCommand(`种子模式只能是 fixed 或 random：${String(p.seedMode)}`);
    }
    output.seedMode = p.seedMode;
  }
  if (p.seed !== undefined) {
    if (!Number.isSafeInteger(p.seed) || p.seed < 0) throw invalidCommand(`种子必须是非负整数：${String(p.seed)}`);
    output.seed = p.seed;
  }
}

/** 在 project（草稿）上执行一条编辑命令 */
export function applyEditCommand(project: Project, command: EditCommand): void {
  if (typeof command !== 'object' || command === null) throw invalidCommand('编辑命令必须是对象');
  switch (command.type) {
    case 'setModelInfo': {
      if (command.name !== undefined) {
        assertString(command.name, 'name');
        project.model.name = command.name;
      }
      if (command.wearing !== undefined) {
        assertString(command.wearing, 'wearing');
        project.model.wearing = command.wearing;
      }
      return;
    }
    case 'setGarmentInfo': {
      const garment = findGarment(project, command.garmentId);
      if (command.name !== undefined) {
        assertString(command.name, 'name');
        garment.name = command.name;
      }
      if (command.description !== undefined) {
        assertString(command.description, 'description');
        garment.description = command.description;
      }
      return;
    }
    case 'assignSlot': {
      assertAngle(command.angle);
      const views = viewsOf(project, command.target);
      assertAsset(project, command.assetId);
      const slot = views[command.angle];
      slot.source = 'original';
      slot.assetId = command.assetId;
      slot.fillResultId = null;
      slot.fillApproved = false;
      slot.textDescription = '';
      return;
    }
    case 'clearSlot': {
      assertAngle(command.angle);
      viewsOf(project, command.target)[command.angle] = emptySlot();
      return;
    }
    case 'setSlotOptions': {
      assertAngle(command.angle);
      const slot = viewsOf(project, command.target)[command.angle];
      if (command.mirrored !== undefined) {
        assertBoolean(command.mirrored, 'mirrored');
        slot.mirrored = command.mirrored;
      }
      if (command.facing !== undefined) {
        if (!FACINGS.includes(command.facing)) throw invalidCommand(`未知朝向：${String(command.facing)}`);
        slot.facing = command.facing;
      }
      return;
    }
    case 'setPrompt': {
      const prompt = project.prompt;
      if (command.fittingTemplateId !== undefined) {
        assertString(command.fittingTemplateId, 'fittingTemplateId');
        prompt.fittingTemplateId = command.fittingTemplateId;
      }
      if (command.outputPresetId !== undefined) {
        assertString(command.outputPresetId, 'outputPresetId');
        prompt.outputPresetId = command.outputPresetId;
      }
      if (command.common !== undefined) {
        assertString(command.common, 'common');
        prompt.common = command.common;
      }
      if (command.perAngle !== undefined) {
        for (const [angle, text] of Object.entries(command.perAngle ?? {})) {
          assertAngle(angle);
          if (text === undefined) continue;
          assertString(text, `perAngle.${angle}`);
          prompt.perAngle[angle] = text;
        }
      }
      if (command.fixTags !== undefined) {
        for (const [angle, tags] of Object.entries(command.fixTags ?? {})) {
          assertAngle(angle);
          if (tags === undefined) continue;
          if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string')) {
            throw invalidCommand(`fixTags.${angle} 必须是字符串数组`);
          }
          prompt.fixTags[angle] = [...tags];
        }
      }
      return;
    }
    case 'setOutput': {
      applyOutputPatch(project.output, command.patch);
      return;
    }
    case 'setAngleEnabled': {
      assertAngle(command.angle);
      assertBoolean(command.enabled, 'enabled');
      project.angles[command.angle].enabled = command.enabled;
      return;
    }
    case 'selectResult': {
      assertAngle(command.angle);
      const result = typeof command.resultId === 'string' && Object.hasOwn(project.results, command.resultId)
        ? project.results[command.resultId]
        : undefined;
      if (!result) throw invalidCommand(`任务里没有结果 ${String(command.resultId)}`);
      if (result.kind !== 'fitting' || result.angle !== command.angle) {
        throw invalidCommand(`结果 ${command.resultId} 不是${ANGLE_LABEL[command.angle]}的试穿结果`);
      }
      const state = project.angles[command.angle];
      if (state.selectedResultId !== command.resultId) {
        state.selectedResultId = command.resultId;
        // 换了选中结果就要重新审核：已通过（或尚无结果）都变为待审核
        if (state.review === 'approved' || state.review === 'none') state.review = 'pending';
      }
      return;
    }
    case 'setReview': {
      assertAngle(command.angle);
      if (!REVIEWS.includes(command.review)) throw invalidCommand(`未知的审核状态：${String(command.review)}`);
      const state = project.angles[command.angle];
      if ((command.review === 'approved' || command.review === 'needs_fix') && !state.selectedResultId) {
        throw invalidCommand(`${ANGLE_LABEL[command.angle]}还没有选中的结果，不能设为 ${command.review}`);
      }
      if (command.note !== undefined) assertString(command.note, 'note');
      const checklist = { ...state.checklist };
      if (command.checklist !== undefined) {
        if (typeof command.checklist !== 'object' || command.checklist === null) {
          throw invalidCommand('checklist 必须是对象');
        }
        for (const key of CHECKLIST_KEYS) {
          const value = command.checklist[key];
          if (value === undefined) continue;
          if (value !== null && typeof value !== 'boolean') {
            throw invalidCommand(`checklist.${key} 只能是 true、false 或 null`);
          }
          checklist[key] = value;
        }
      }
      state.review = command.review;
      if (command.note !== undefined) state.reviewNote = command.note;
      state.checklist = checklist;
      return;
    }
    case 'setOutfitType': {
      const outfitType = validOutfitType(command.outfitType);
      if (project.outfitType === outfitType) return;
      project.garments = createGarments(outfitType).map((empty) => {
        const previous = project.garments.find(({ id }) => id === empty.id);
        if (!previous) return empty;
        return {
          ...previous,
          role: empty.role,
          category: empty.category,
        };
      });
      if (project.prompt.fittingTemplateId === fittingTemplateIdFor(project.outfitType)) {
        project.prompt.fittingTemplateId = fittingTemplateIdFor(outfitType);
      }
      project.outfitType = outfitType;
      pruneRefOverrides(project);
      return;
    }
    case 'setSlotTextOnly': {
      assertAngle(command.angle);
      if (command.angle === 'front') throw invalidCommand('服装正面必须提供图片');
      assertString(command.text, 'text');
      const garment = findGarment(project, command.garmentId);
      const facing = garment.views[command.angle].facing;
      garment.views[command.angle] = {
        ...emptySlot(), source: 'text_only', textDescription: command.text, facing,
      };
      return;
    }
    case 'addAux':
    case 'addDetail': {
      const garment = findGarment(project, command.garmentId);
      assertAsset(project, command.assetId);
      assertString(command.label, 'label');
      const reference = {
        id: ulid(), assetId: command.assetId, label: command.label, useIn: referenceAngles(command.useIn),
      };
      if (command.type === 'addAux') garment.aux.push({ ...reference, mirrored: false });
      else garment.details.push(reference);
      return;
    }
    case 'updateAux':
    case 'updateDetail': {
      const garment = findGarment(project, command.garmentId);
      const reference = command.type === 'updateAux'
        ? garment.aux.find(({ id }) => id === command.auxId)
        : garment.details.find(({ id }) => id === command.detailId);
      if (!reference) throw invalidCommand('任务里没有指定的辅助参考或特写');
      if (command.label !== undefined) {
        assertString(command.label, 'label');
        reference.label = command.label;
      }
      if (command.useIn !== undefined) reference.useIn = referenceAngles(command.useIn);
      if (command.type === 'updateAux' && command.mirrored !== undefined && 'mirrored' in reference) {
        assertBoolean(command.mirrored, 'mirrored');
        reference.mirrored = command.mirrored;
      }
      return;
    }
    case 'removeAux':
    case 'removeDetail': {
      const garment = findGarment(project, command.garmentId);
      const references = command.type === 'removeAux' ? garment.aux : garment.details;
      const target = command.type === 'removeAux' ? command.auxId : command.detailId;
      const index = references.findIndex(({ id }) => id === target);
      if (index === -1) throw invalidCommand(`任务里没有参考 ${String(target)}`);
      references.splice(index, 1);
      pruneRefOverrides(project);
      return;
    }
    case 'setRefOverrides': {
      assertAngle(command.angle);
      if (!Array.isArray(command.overrides)) throw invalidCommand('overrides 必须是数组');
      const keys = activeRefKeys(project);
      project.angles[command.angle].refOverrides = command.overrides.map((override) => {
        if (!override || (override.op !== 'include' && override.op !== 'exclude') || !keys.has(override.key)) {
          throw invalidCommand('参考调整需要有效的 include/exclude 操作和任务内的参考键');
        }
        if (override.op === 'exclude' && override.key === refKey.modelView(command.angle)) {
          throw invalidCommand('不能排除该角度的模特底图（Picture 1）');
        }
        return { op: override.op, key: override.key };
      });
      return;
    }
    case 'approveFill':
    case 'rejectFill':
      return notImplemented(`applyEdit.${command.type}`, 'M2');
    default: {
      const unknownType: unknown = (command as { type?: unknown }).type;
      throw invalidCommand(`未知的编辑命令：${String(unknownType)}`);
    }
  }
}
