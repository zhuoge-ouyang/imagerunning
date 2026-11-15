/**
 * 主进程和界面共用的纯规则（契约 v1 的一部分，只有总控能改）。
 *
 * - 只依赖 shared 下的类型和常量，不依赖 electron、node，也不依赖 client/src/main 下的任何模块。
 * - 界面代码不得 import client/src/main/**；需要和主进程共用的纯函数放在这里（协作规范第 3 节）。
 * - 2026-11-15 合并 T10c、T6b 时，由总控从 main/optimizer/references.ts 和 main/store/readiness.ts 原样挪入。
 */
import { ANGLES, ANGLE_LABEL, LIMITS } from './constants';
import type { Asset, Garment, Project, Sha256, ViewSlot } from './types';

// ---- 槽位取图 ----

/** 槽位上的图片素材：原图或 AI 补图（不论补图是否已确认）；空槽位和文字描述返回 undefined */
export function viewImage(project: Project, slot: ViewSlot): Asset | undefined {
  if (!slot.assetId || (slot.source !== 'original' && slot.source !== 'ai_fill')) return undefined;
  return project.assets[slot.assetId];
}

/** 可用于出图的槽位图片：原图，或已确认的 AI 补图 */
export function usableImage(project: Project, slot: ViewSlot): Asset | undefined {
  if (slot.source === 'ai_fill' && !slot.fillApproved) return undefined;
  return viewImage(project, slot);
}

// ---- 云端优化的参考图选择（T10c）----

export interface ImageReference {
  assetId: Sha256;
  label: string;
  mirrored: boolean;
}

/** 「AI 写描述」要上传的服装图：可用的视角图、辅助参考、特写。上传确认与实际上传共用同一套规则。 */
export function garmentImageReferences(garment: Garment): ImageReference[] {
  const images: ImageReference[] = [];
  for (const angle of ANGLES) {
    const view = garment.views[angle];
    if (view.assetId && (view.source === 'original' || (view.source === 'ai_fill' && view.fillApproved))) {
      images.push({ assetId: view.assetId, label: ANGLE_LABEL[angle], mirrored: view.mirrored });
    }
  }
  for (const { assetId, label, mirrored } of garment.aux) {
    images.push({ assetId, label: label.trim() ? '辅助参考：' + label : '辅助参考', mirrored });
  }
  for (const { assetId, label } of garment.details) {
    images.push({ assetId, label: label.trim() ? '特写：' + label : '特写', mirrored: false });
  }
  return images;
}

// ---- 清晰度与比例提醒（T6b，决策 D17、D18）----

export type ImageSize = Pick<Asset, 'width' | 'height'>;

/** 参考矩阵、导入入口和就绪检查共用这条规则。未分配的图片只应用通用的短边阈值。 */
export function referenceResolutionWarning(
  { width, height }: ImageSize, name: string, kind: 'model' | 'garment' | 'unassigned',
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

/** 模特底图与出片尺寸的宽高比相对差超过 LIMITS.aspectTolerance 时返回提醒文字；出片为跟随底图（宽或高为 0）时不提醒 */
export function aspectMismatchWarning(base: ImageSize, output: ImageSize): string | undefined {
  if (!(output.width > 0 && output.height > 0) || relativeAspectDifference(base, output) <= LIMITS.aspectTolerance) return;
  const modelSize = base.width + '×' + base.height + '（' + aspectLabel(base) + '）';
  const outputSize = output.width + '×' + output.height + '（' + aspectLabel(output) + '）';
  return '模特底图 ' + modelSize + ' 与出片尺寸 ' + outputSize + ' 比例不同。' +
    '模型会补背景或裁边，人物可能被拉伸、压扁或裁掉脚。建议将底图裁成与出片相同比例，或改选「跟随模特底图」。';
}
