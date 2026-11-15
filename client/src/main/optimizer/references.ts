import { ANGLES, ANGLE_LABEL } from '@shared/constants';
import type { Garment, Sha256 } from '@shared/types';

export interface ImageReference {
  assetId: Sha256;
  label: string;
  mirrored: boolean;
}

/** 上传确认与实际上传共用同一套参考图选择规则。 */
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
