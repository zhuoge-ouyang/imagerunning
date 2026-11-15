import { ANGLES, ANGLE_LABEL, GARMENT_CATEGORY_LABEL, LIMITS } from '@shared/constants';
import type { Angle, AngleReadiness, Asset, BlockerCode, GarmentId, Project, Readiness, ViewSlot } from '@shared/types';
import { perAngle } from './factory';

/** 参考矩阵与导入入口共用这条纯规则。未分配图片只应用通用的短边阈值。 */
export function referenceResolutionWarning(
  { width, height }: Pick<Asset, 'width' | 'height'>, name: string, kind: 'model' | 'garment' | 'unassigned',
): string | undefined {
  const shortEdge = Math.min(width, height);
  const subject = name + '（' + width + '×' + height + '）';
  if (kind === 'garment') {
    if (shortEdge >= LIMITS.lowResShortEdge && Math.max(width, height) >= LIMITS.garmentLowResLongEdge) return;
    return subject + '分辨率偏低，会影响面料和花纹还原。建议服装照片长边 ≥' +
      LIMITS.garmentRecommendedLongEdge + ' 像素，并补充领口、蕾丝等特写。';
  }
  if (shortEdge >= LIMITS.lowResShortEdge) return;
  const message = subject + '短边低于 ' + LIMITS.lowResShortEdge + ' 像素。';
  return kind === 'unassigned' ? message + '用作服装参考时建议长边 ≥' + LIMITS.garmentRecommendedLongEdge + ' 像素。' : message;
}

type ImageSize = Pick<Asset, 'width' | 'height'>;
const commonRatios = [[3, 4], [2, 3], [9, 16], [3, 5], [4, 5], [1, 1], [4, 3], [3, 2], [16, 9]] as const;
const ratioLabelTolerance = 0.02;

/** 交叉相乘与宽高比的相对差等价，可避免恰好等于阈值时的除法舍入误差。 */
function relativeAspectDifference(a: ImageSize, b: ImageSize): number {
  return Math.abs(a.width * b.height - b.width * a.height) / (b.width * a.height);
}

function aspectLabel(size: ImageSize): string {
  for (const [width, height] of commonRatios) {
    const difference = relativeAspectDifference(size, { width, height });
    if (difference <= ratioLabelTolerance) return (difference === 0 ? '' : '约 ') + width + ':' + height;
  }
  return '约 ' + Number((size.width / size.height).toPrecision(3)) + ':1';
}

export function aspectMismatchWarning(base: ImageSize, output: ImageSize): string | undefined {
  if (!(output.width > 0 && output.height > 0) || relativeAspectDifference(base, output) <= LIMITS.aspectTolerance) return;
  const modelSize = base.width + '×' + base.height + '（' + aspectLabel(base) + '）';
  const outputSize = output.width + '×' + output.height + '（' + aspectLabel(output) + '）';
  return '模特底图 ' + modelSize + ' 与出片尺寸 ' + outputSize + ' 比例不同。' +
    '模型会补背景或裁边，人物可能被拉伸、压扁或裁掉脚。建议将底图裁成与出片相同比例，或改选「跟随模特底图」。';
}

function viewImage(project: Project, slot: ViewSlot): Asset | undefined {
  if (!slot.assetId || (slot.source !== 'original' && slot.source !== 'ai_fill')) return undefined;
  return project.assets[slot.assetId];
}

export function usableImage(project: Project, slot: ViewSlot): Asset | undefined {
  if (slot.source === 'ai_fill' && !slot.fillApproved) return undefined;
  return viewImage(project, slot);
}

function checkAngle(project: Project, angle: Angle): AngleReadiness {
  const label = ANGLE_LABEL[angle];
  const blockers: AngleReadiness['blockers'] = [];
  const warnings: AngleReadiness['warnings'] = [];
  const block = (code: BlockerCode, message: string, garmentId: GarmentId | null = null): void => {
    blockers.push({ code, angle, garmentId, message: `${label}：${message}` });
  };
  if (!project.angles[angle].enabled) {
    block('ANGLE_DISABLED', '该角度已关闭');
    return { angle, ready: false, blockers, warnings };
  }

  const lowRes = new Map<string, string>();
  const mirrored = new Set<string>();
  const inferred = new Set<string>();
  const countRef = (asset: Asset, name: string, kind: 'model' | 'garment', mirroredGarment = false): void => {
    const warning = referenceResolutionWarning(asset, name, kind);
    if (warning) lowRes.set(asset.id, warning);
    if (mirroredGarment) mirrored.add(name);
  };

  const model = project.model.views[angle];
  const modelImage = viewImage(project, model);
  let aspectWarning: string | undefined;
  if (!modelImage) {
    block('MODEL_VIEW_EMPTY', `缺少模特${label}底图`);
  } else if (model.source === 'ai_fill' && !model.fillApproved) {
    block('MODEL_FILL_UNAPPROVED', `模特${label}补图待确认`);
  } else {
    countRef(modelImage, `模特${label}`, 'model');
    aspectWarning = aspectMismatchWarning(modelImage, project.output);
    if (model.source === 'ai_fill') inferred.add(`模特${label}`);
  }

  for (const garment of project.garments) {
    const name = `${GARMENT_CATEGORY_LABEL[garment.category]}（服装 ${garment.id === 'g1' ? 'A' : 'B'}）`;
    const slot = garment.views[angle];
    const front = garment.views.front;
    const currentImage = viewImage(project, slot);
    if (slot.source === 'text_only') {
      if (!slot.textDescription.trim()) {
        block('GARMENT_TEXT_EMPTY', `${name}缺少${label}文字描述`, garment.id);
      }
      if (angle === 'front' || !usableImage(project, front)) {
        block('GARMENT_FRONT_REQUIRED', `${name}需要可用的正面图`, garment.id);
      } else if (slot.textDescription.trim()) {
        inferred.add(`${name}${label}文字描述`);
      }
    } else if (!currentImage) {
      const suggestion = angle === 'front' ? '请导入图片' : '可导入或改用文字描述';
      block('GARMENT_VIEW_EMPTY', `${name}缺少${label}图，${suggestion}`, garment.id);
    } else if (slot.source === 'ai_fill' && !slot.fillApproved) {
      block('GARMENT_FILL_UNAPPROVED', `${name}${label}补图待确认`, garment.id);
    } else {
      countRef(currentImage, `${name}${label}`, 'garment', slot.mirrored);
      if (slot.source === 'ai_fill') inferred.add(`${name}${label}`);
    }

    // 与默认参考规则一致，侧面会用到正面，背面在文字替代时用正面。
    if (angle === 'side' || (angle === 'back' && slot.source === 'text_only')) {
      const frontImage = usableImage(project, front);
      if (frontImage) {
        countRef(frontImage, `${name}正面`, 'garment', front.mirrored);
        if (front.source === 'ai_fill') inferred.add(`${name}正面`);
      }
    }
    for (const ref of garment.aux) {
      const asset = project.assets[ref.assetId];
      if (asset && ref.useIn.includes(angle)) countRef(asset, `${name}${ref.label || '辅助参考'}`, 'garment', ref.mirrored);
    }
    for (const ref of garment.details) {
      const asset = project.assets[ref.assetId];
      if (asset && ref.useIn.includes(angle)) countRef(asset, `${name}${ref.label || '特写'}`, 'garment');
    }
  }

  if (Object.values(project.jobs).some(({ spec, status }) =>
    spec.kind === 'fitting' && spec.angle === angle &&
    (status === 'queued' || status === 'preparing' || status === 'running'),
  )) {
    block('JOB_ACTIVE', '已有排队或进行中的试穿作业');
  }
  if (lowRes.size) {
    warnings.push({
      code: 'LOW_RES_REF', angle,
      message: `${label}：${[...lowRes.values()].join('')}`,
    });
  }
  if (inferred.size) {
    warnings.push({ code: 'INFERRED_INPUT', angle, message: `${label}：含 AI 补图或文字描述（${[...inferred].join('、')}）` });
  }
  if (mirrored.size) {
    warnings.push({
      code: 'MIRROR_ASYMMETRIC', angle,
      message: `${label}：${[...mirrored].join('、')}使用镜像，非对称款式慎用`,
    });
  }
  if (aspectWarning) warnings.push({ code: 'ASPECT_MISMATCH', angle, message: `${label}：${aspectWarning}` });
  return { angle, ready: blockers.length === 0, blockers, warnings };
}

/** 试穿的槽位级检查；作业构建器负责应用参考覆盖、总数及结果变更提醒。 */
export function readiness(project: Project): Readiness {
  const angles = perAngle((angle) => checkAngle(project, angle));
  return { angles, readyAngles: ANGLES.filter((angle) => angles[angle].ready) };
}
