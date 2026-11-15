import sharp from 'sharp';
import { ANGLES, ANGLE_LABEL, LIMITS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { Garment, Id, Sha256 } from '@shared/types';
import type { ProjectStore } from '../store';
import type { OptimizerImage } from './adapters';

interface ImageReference {
  assetId: Sha256;
  label: string;
  mirrored: boolean;
}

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

export async function prepareImages(
  store: ProjectStore,
  projectId: Id,
  references: ImageReference[],
  maxEdge: number,
): Promise<OptimizerImage[]> {
  const edge = Math.floor(maxEdge);
  if (edge < 1) {
    throw new StudioError(makeError('INVALID_COMMAND', 'optimizer.maxImageEdge 至少为 1 像素。'));
  }
  const images: OptimizerImage[] = [];
  for (const { assetId, label, mirrored } of references) {
    const path = await store.assetPath(projectId, assetId, 'full');
    try {
      const jpeg = await sharp(path, { limitInputPixels: LIMITS.maxImportPixels })
        .autoOrient()
        .flop(mirrored)
        .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 85 })
        .toBuffer();
      images.push({ label, mime: 'image/jpeg', base64: jpeg.toString('base64') });
    } catch {
      // Sharp 的异常包含原图绝对路径。报出对应标签和素材哈希，供用户定位。
      throw new StudioError(makeError('ASSET_READ_FAILED', label + '（' + assetId + '）无法读取或转为 JPEG。'));
    }
  }
  return images;
}
