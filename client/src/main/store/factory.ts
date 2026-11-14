/**
 * 任务数据的纯函数工具（不依赖 electron，便于单测）：新建空任务、生成列表摘要
 */
import { ANGLES, EMPTY_CHECKLIST, GARMENT_CATEGORY_LABEL, LIMITS, OUTFIT_LAYOUT, emptySlot } from '@shared/constants';
import type { CreateProjectInput } from '@shared/ipc';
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

/** 复制时仅保留模特及服装引用的素材。 */
export function referencedAssets(project: Project): Set<Sha256> {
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
      width: 0,
      height: 0,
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
