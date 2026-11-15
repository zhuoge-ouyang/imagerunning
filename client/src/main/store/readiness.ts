import { ANGLES, ANGLE_LABEL, GARMENT_CATEGORY_LABEL } from '@shared/constants';
// 清晰度、比例提醒和槽位取图是界面也要用的纯规则，放在契约 @shared/rules（2026-11-15 总控从本文件挪出）。
import { aspectMismatchWarning, referenceResolutionWarning, usableImage, viewImage } from '@shared/rules';
import type { Angle, AngleReadiness, Asset, BlockerCode, GarmentId, Project, Readiness } from '@shared/types';
import { perAngle } from './factory';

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
