import sharp from 'sharp';
import { LIMITS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { Id } from '@shared/types';
import type { ProjectStore } from '../store';
import type { OptimizerImage } from './adapters';

import type { ImageReference } from '@shared/rules';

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
