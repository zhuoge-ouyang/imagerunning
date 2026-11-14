import { ANGLES, ANGLE_LABEL, LIMITS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { Angle, AngleReadiness, Blocker, BlockerCode, Job, JobSpec, ModelConfig, Project, Readiness, Warning } from '@shared/types';
import { compileSpec, specWarnings, usableView } from './spec';
import { MAX_WORKFLOW_REFS } from './workflow';

export function activeJob(job: Job): boolean {
  return job.status === 'queued' || job.status === 'preparing' || job.status === 'running';
}

// T2 owns slot-level readiness. This preflight enforces the generation gate while T2 is pending.
function slotBlockers(project: Project, angle: Angle): Blocker[] {
  const issues: Blocker[] = [];
  const report = (code: BlockerCode, message: string, garmentId: Blocker['garmentId'] = null) => {
    issues.push({ code, angle, garmentId, message: ANGLE_LABEL[angle] + '：' + message });
  };
  if (!project.angles[angle].enabled) {
    report('ANGLE_DISABLED', '已关闭');
    return issues;
  }

  const model = project.model.views[angle];
  if (model.source === 'ai_fill' && !model.fillApproved) report('MODEL_FILL_UNAPPROVED', '模特底图需要确认 AI 补图');
  else if (!usableView(project, model)) report('MODEL_VIEW_EMPTY', '缺少模特底图');
  for (const garment of project.garments) {
    const slot = garment.views[angle];
    if (slot.source === 'text_only') {
      if (!slot.textDescription.trim()) report('GARMENT_TEXT_EMPTY', garment.name + '的文字描述为空', garment.id);
      if (angle === 'front' || !usableView(project, garment.views.front)) {
        report('GARMENT_FRONT_REQUIRED', garment.name + '需要可用的正面参考图', garment.id);
      }
    } else if (slot.source === 'ai_fill' && !slot.fillApproved) {
      report('GARMENT_FILL_UNAPPROVED', garment.name + '需要确认 AI 补图', garment.id);
    } else if (!usableView(project, slot)) {
      report('GARMENT_VIEW_EMPTY', '缺少' + garment.name + '的' + ANGLE_LABEL[angle] + '图', garment.id);
    }
  }
  if (Object.values(project.jobs).some((job) => job.spec.kind === 'fitting' && job.spec.angle === angle && activeJob(job))) {
    report('JOB_ACTIVE', '已有作业在排队或生成中');
  }
  return issues;
}

function inputWarnings(project: Project, spec: JobSpec): Warning[] {
  const { angle, inputs } = spec;
  const warnings: Warning[] = [];
  const add = (code: Warning['code'], message: string) => warnings.push({ code, angle, message: ANGLE_LABEL[angle] + '：' + message });
  const lowRes = inputs.filter(({ assetId }) => {
    const asset = project.assets[assetId];
    return Math.min(asset.width, asset.height) < LIMITS.lowResShortEdge;
  });
  if (lowRes.length) add('LOW_RES_REF', lowRes.map((ref) => 'Picture ' + ref.picture).join('、') + ' 短边低于 768 px。');
  if (inputs.some((ref) => ref.garmentId !== null && ref.mirrored)) {
    add('MIRROR_ASYMMETRIC', '已镜像服装参考，非对称款式请检查方向。');
  }
  if (spec.inferred) add('INFERRED_INPUT', '使用了 AI 补图或文字描述。');
  return warnings;
}

export function readinessFor(project: Project, model: ModelConfig): Readiness {
  const angles = {} as Record<Angle, AngleReadiness>;
  for (const angle of ANGLES) {
    const blockers = slotBlockers(project, angle);
    const compiled = compileSpec(project, angle, model);
    angles[angle] = {
      angle,
      ready: blockers.length === 0,
      blockers,
      warnings: [...inputWarnings(project, compiled.spec), ...specWarnings(project, compiled.spec), ...compiled.warnings],
    };
  }
  return { angles, readyAngles: ANGLES.filter((angle) => angles[angle].ready) };
}

export function requireReady(project: Project, spec: JobSpec): void {
  const blockers = slotBlockers(project, spec.angle);
  if (blockers.length) throw new StudioError(makeError('NOT_READY', blockers.map(({ message }) => message).join('\n')));
  if (spec.inputs.length > MAX_WORKFLOW_REFS) {
    throw new StudioError(makeError('NOT_READY', ANGLE_LABEL[spec.angle] + '：参考图超过 H3 工作流支持的 100 张上限'));
  }
}
