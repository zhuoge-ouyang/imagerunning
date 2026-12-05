import { createHash, randomBytes } from 'node:crypto';
import { ANGLES, ANGLE_LABEL, LIMITS, refKey } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type {
  Angle, AppSettings, Facing, GarmentId, JobInput, JobSpec, ModelConfig, Project, RefKey, Sha256, SpecHashes, ViewSlot, Warning,
} from '@shared/types';
import { compilePrompt } from '../prompt/compile';
import { NANOBANANA_WORKFLOW_ID } from './nanobanana';
import { WORKFLOW_ID } from './workflow';

type Reference = Omit<JobInput, 'picture'> & { inferred: boolean };

export function validateAngle(angle: Angle): Angle {
  if (!ANGLES.includes(angle)) throw new StudioError(makeError('INVALID_COMMAND', '生成角度无效'));
  return angle;
}

function usableView(project: Project, slot: ViewSlot): slot is ViewSlot & { assetId: Sha256 } {
  return (slot.source === 'original' || (slot.source === 'ai_fill' && slot.fillApproved)) &&
    slot.assetId !== null && Object.hasOwn(project.assets, slot.assetId);
}

export function allocateReferences(project: Project, angle: Angle): { inputs: JobInput[]; inferred: boolean } {
  const available = new Map<RefKey, Reference>();
  const selected = new Set<RefKey>();
  const add = (ref: Reference, use: boolean) => {
    if (!Object.hasOwn(project.assets, ref.assetId)) return;
    available.set(ref.key, ref);
    if (use) selected.add(ref.key);
  };
  const addView = (view: ViewSlot, key: RefKey, label: string, garmentId: GarmentId | null, use: boolean) => {
    if (!usableView(project, view)) return;
    add({
      key, label, garmentId, assetId: view.assetId, mirrored: view.mirrored,
      role: garmentId === null ? 'model_base' : 'garment_view',
      inferred: view.source === 'ai_fill',
    }, use);
  };

  const baseKey = refKey.modelView(angle);
  addView(project.model.views[angle], baseKey, '模特' + ANGLE_LABEL[angle], null, true);
  for (const garment of project.garments) {
    const frontAlso = angle === 'side' || (angle === 'back' && garment.views.back.source === 'text_only');
    const ordered = [angle, ...ANGLES.filter((view) => view !== angle)];
    for (const view of ordered) {
      addView(garment.views[view], refKey.garmentView(garment.id, view), garment.name + ANGLE_LABEL[view],
        garment.id, view === angle || (frontAlso && view === 'front'));
    }
  }
  // Keep garment views together before any optional references.
  for (const garment of project.garments) {
    for (const ref of garment.aux) {
      add({
        key: refKey.garmentAux(garment.id, ref.id), assetId: ref.assetId, label: garment.name + ' · ' + ref.label,
        role: 'garment_aux', garmentId: garment.id, mirrored: ref.mirrored, inferred: false,
      }, ref.useIn.includes(angle));
    }
    for (const ref of garment.details) {
      add({
        key: refKey.garmentDetail(garment.id, ref.id), assetId: ref.assetId, label: garment.name + ' · ' + ref.label,
        role: 'detail', garmentId: garment.id, mirrored: false, inferred: false,
      }, ref.useIn.includes(angle));
    }
  }
  const front = project.angles.front;
  const approved = front.review === 'approved' && front.selectedResultId ? project.results[front.selectedResultId] : undefined;
  if (angle !== 'front' && approved?.angle === 'front' && approved.kind === 'fitting') {
    add({
      key: refKey.result('front'), assetId: approved.assetId, role: 'consistency',
      garmentId: null, mirrored: false, label: '正面成片（已通过）', inferred: approved.inferred,
    }, false);
  }
  for (const { op, key } of project.angles[angle].refOverrides) {
    // Picture 1 is always the current angle's edit canvas, even for imported overrides.
    if (key === baseKey) continue;
    if (op === 'exclude') selected.delete(key);
    if (op === 'include' && available.has(key)) selected.add(key);
  }
  const inputs: JobInput[] = [];
  let inferred = false;
  // Keep the optional approved result after all garment references, even after manual overrides.
  const frontKey = refKey.result('front');
  const keys = [...selected].filter((key) => key !== frontKey);
  if (selected.has(frontKey)) keys.push(frontKey);
  for (const key of keys) {
    const ref = available.get(key)!;
    inferred ||= ref.inferred;
    const { inferred: _inferred, ...input } = ref;
    inputs.push({ ...input, picture: inputs.length + 1, label: input.label + (input.mirrored ? '（镜像）' : '') });
  }
  return { inputs, inferred };
}

function sha256(text: string): Sha256 {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function hashSpec(spec: Pick<JobSpec, 'inputs' | 'prompt' | 'workflowId' | 'width' | 'height' | 'model'>): SpecHashes {
  const { inputs, prompt, workflowId, width, height, model } = spec;
  const { unet, clip, clipType, vae, steps, cfg, sampler, scheduler } = model;
  return {
    refs: sha256(JSON.stringify(inputs.map(({ assetId, mirrored, role, garmentId }) => [assetId, mirrored, role, garmentId]))),
    prompt: sha256(prompt),
    settings: sha256(JSON.stringify([width, height, workflowId, unet, clip, clipType, vae, steps, cfg, sampler, scheduler])),
  };
}

export function buildSeeds(output: Project['output'], count: number): number[] {
  if (!Number.isInteger(count) || count < LIMITS.minCandidates || count > LIMITS.maxCandidates) {
    throw new StudioError(makeError('INVALID_COMMAND', '候选数必须是 1–4 的整数'));
  }
  if (output.seedMode === 'random') {
    // 48 random bits fit safely and exactly in a JS number and in ComfyUI's seed field.
    return Array.from({ length: count }, () => randomBytes(6).readUIntBE(0, 6));
  }
  if (output.seed < 0 || !Number.isSafeInteger(output.seed) || !Number.isSafeInteger(output.seed + (count - 1))) {
    throw new StudioError(makeError('INVALID_COMMAND', '固定种子加上候选偏移后超出安全整数范围'));
  }
  return Array.from({ length: count }, (_, index) => output.seed + index);
}

function modelFacing(view: ViewSlot): Facing {
  if (!view.mirrored || view.facing === 'unknown') return view.facing;
  return view.facing === 'left' ? 'right' : 'left';
}

export function compileSpec(
  project: Project,
  angle: Angle,
  model: ModelConfig,
  imageGen?: AppSettings['imageGen'],
): { spec: JobSpec; warnings: Warning[] } {
  const { inputs, inferred } = allocateReferences(project, angle);
  const textOnly = project.garments.flatMap((garment) => {
    const slot = garment.views[angle];
    return slot.source === 'text_only' && slot.textDescription.trim() !== ''
      ? [{ garmentId: garment.id, text: slot.textDescription }]
      : [];
  });
  const compiled = compilePrompt({
    kind: 'fitting',
    angle,
    outfitType: project.outfitType,
    model: { wearing: project.model.wearing, facing: modelFacing(project.model.views[angle]) },
    garments: project.garments.map(({ id, role, category, name, description }) => ({ id, role, category, name, description })),
    textOnly,
    inputs,
    prompt: project.prompt,
  });
  const useNanoBanana = imageGen?.engine === 'nanobanana';
  const nb = imageGen?.nanobanana;
  const effectiveModel: ModelConfig = useNanoBanana && nb
    ? {
        ...model,
        unet: nb.model,
        scheduler: `${nb.imageSize}|${nb.aspectRatio}|${nb.thinkingLevel}|${nb.responseMode}|${nb.googleSearch ? 'search' : 'nosearch'}`,
      }
    : { ...model };
  const parameters = {
    inputs,
    prompt: compiled.prompt,
    width: project.output.width,
    height: project.output.height,
    workflowId: useNanoBanana ? NANOBANANA_WORKFLOW_ID : WORKFLOW_ID,
    model: effectiveModel,
  };
  return {
    spec: {
      ...parameters, kind: 'fitting', angle, target: null, promptParts: compiled.parts, seeds: [],
      hashes: hashSpec(parameters),
      inferred: inferred || textOnly.length > 0,
    },
    warnings: compiled.warnings,
  };
}

export function specWarnings(project: Project, spec: JobSpec): Warning[] {
  const { angle, inputs, hashes } = spec;
  const warning: Warning[] = [];
  if (inputs.length > LIMITS.manyRefs) {
    warning.push({ code: 'MANY_REFS', angle, message: ANGLE_LABEL[angle] + '：使用 ' + inputs.length + ' 张参考图，生成会明显变慢。' });
  }
  const id = project.angles[angle].selectedResultId;
  const selected = id === null ? undefined : project.results[id];
  if (selected) {
    const labels = { refs: '参考', prompt: '提示词', settings: '设置' } as const;
    const keys = ['refs', 'prompt', 'settings'] as const;
    const changed = keys.filter((key) => selected.hashes[key] !== hashes[key]).map((key) => labels[key]);
    if (changed.length) {
      warning.push({ code: 'STALE_RESULT', angle, message: ANGLE_LABEL[angle] + '：当前结果的' + changed.join('、') + '已变更。' });
    }
  }
  return warning;
}
