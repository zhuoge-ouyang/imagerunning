/**
 * 任务数据的纯函数工具（不依赖 electron，便于单测）：新建空任务、生成列表摘要
 */
import {
  ANGLES, DEFAULT_OUTPUT_SIZE, EMPTY_CHECKLIST, GARMENT_CATEGORY_LABEL, LIMITS, OUTFIT_LAYOUT, emptySlot,
} from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { CreateProjectInput, DuplicateProjectInput } from '@shared/ipc';
import {
  CONTRACT_VERSION,
  type Angle,
  type AngleState,
  type Garment,
  type Id,
  type IsoTime,
  type OutfitType,
  type Project,
  type ProjectSummary,
  type ReviewStatus,
  type Sha256,
  type ViewSlot,
} from '@shared/types';
import { invalidCommand, validName } from './validation';

/** 复制时仅保留模特及服装引用的素材。 */
function referencedAssets(project: Project): Set<Sha256> {
  const ids = new Set<Sha256>();
  for (const subject of [project.model, ...project.garments]) {
    for (const angle of ANGLES) {
      const { assetId } = subject.views[angle];
      if (assetId) ids.add(assetId);
    }
  }
  for (const garment of project.garments) {
    for (const reference of [...garment.aux, ...garment.details]) ids.add(reference.assetId);
  }
  return ids;
}

/** 保留内容与素材一同复制，清除指向源任务结果的链接。 */
export function createProjectCopy(source: Project, input: DuplicateProjectInput, id: Id, now: IsoTime): Project {
  const keep = input?.keep;
  if (!Array.isArray(keep) || !keep.every((key) => ['model', 'garments', 'prompt', 'output'].includes(key))) {
    throw invalidCommand('keep 必须列出要保留的模特、服装、提示词或出片设置');
  }
  const copy = createEmptyProject({ name: validName(input.name), outfitType: source.outfitType }, id, now);
  for (const key of keep) Object.assign(copy, { [key]: structuredClone(source[key]) });
  for (const subject of [copy.model, ...copy.garments]) {
    for (const slot of Object.values(subject.views)) slot.fillResultId = null;
  }
  for (const assetId of referencedAssets(copy)) {
    const asset = source.assets[assetId];
    if (!asset) {
      throw new StudioError(makeError('PROJECT_CORRUPT', `任务 ${source.id} 引用了不存在的素材 ${assetId}`));
    }
    copy.assets[assetId] = structuredClone(asset);
  }
  return copy;
}

/** 新任务的默认种子 */
export const DEFAULT_SEED = 5942031;
export const DEFAULT_OUTPUT_PRESET_ID = 'output/keep-background@1';

export function fittingTemplateIdFor(outfitType: OutfitType): string {
  return `fitting/${outfitType}@1`;
}

/** 按 ANGLES 为每个角度生成一份 */
export function perAngle<T>(make: (angle: Angle) => T): Record<Angle, T> {
  const record = {} as Record<Angle, T>;
  for (const angle of ANGLES) record[angle] = make(angle);
  return record;
}

export function emptyViews(): Record<Angle, ViewSlot> {
  return perAngle(() => emptySlot());
}

export function emptyAngleState(): AngleState {
  return {
    enabled: true,
    selectedResultId: null,
    review: 'none',
    reviewNote: '',
    checklist: { ...EMPTY_CHECKLIST },
    refOverrides: [],
  };
}

/** 按 OUTFIT_LAYOUT 建空服装：单件 1 件（single）；双件 g1 = upper、g2 = lower */
export function createGarments(outfitType: OutfitType): Garment[] {
  return OUTFIT_LAYOUT[outfitType].map((item) => ({
    id: item.id,
    role: item.role,
    category: item.category,
    name: GARMENT_CATEGORY_LABEL[item.category],
    description: '',
    views: emptyViews(),
    aux: [],
    details: [],
  }));
}

export function createEmptyProject(input: CreateProjectInput, id: Id, now: IsoTime): Project {
  return {
    contractVersion: CONTRACT_VERSION,
    id,
    name: input.name,
    createdAt: now,
    updatedAt: now,
    outfitType: input.outfitType,
    model: {
      libraryId: null,
      name: '模特',
      wearing: '',
      views: emptyViews(),
    },
    garments: createGarments(input.outfitType),
    prompt: {
      fittingTemplateId: fittingTemplateIdFor(input.outfitType),
      outputPresetId: DEFAULT_OUTPUT_PRESET_ID,
      common: '',
      perAngle: perAngle(() => ''),
      fixTags: perAngle<string[]>(() => []),
    },
    output: {
      width: DEFAULT_OUTPUT_SIZE.width,
      height: DEFAULT_OUTPUT_SIZE.height,
      candidates: LIMITS.defaultCandidates,
      seedMode: 'fixed',
      seed: DEFAULT_SEED,
    },
    angles: perAngle(() => emptyAngleState()),
    assets: {},
    jobs: {},
    results: {},
    exports: [],
  };
}

/** 列表缩略图：优先已通过的正面成片，其次模特正面 */
export function projectThumb(project: Project): ProjectSummary['thumb'] {
  const front = project.angles.front;
  if (front.review === 'approved' && front.selectedResultId) {
    const result = project.results[front.selectedResultId];
    if (result && project.assets[result.assetId]) return { projectId: project.id, assetId: result.assetId };
  }
  const modelFront = project.model.views.front.assetId;
  return modelFront ? { projectId: project.id, assetId: modelFront } : null;
}

export function summarizeProject(project: Project): ProjectSummary {
  return {
    id: project.id,
    name: project.name,
    outfitType: project.outfitType,
    updatedAt: project.updatedAt,
    thumb: projectThumb(project),
    progress: perAngle<ReviewStatus | 'disabled'>((angle) =>
      project.angles[angle].enabled ? project.angles[angle].review : 'disabled',
    ),
  };
}
