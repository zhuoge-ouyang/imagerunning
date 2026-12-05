import { ANGLES, ANGLE_LABEL } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { AppSettings, Job, JobSpec, ModelConfig, Project, Readiness } from '@shared/types';
import { readiness as slotReadiness } from '../store/readiness';
import { compileSpec, specWarnings } from './spec';
import { MAX_WORKFLOW_REFS } from './workflow';

export function activeJob(job: Job): boolean {
  return job.status === 'queued' || job.status === 'preparing' || job.status === 'running';
}

export function readinessFor(project: Project, model: ModelConfig, imageGen?: AppSettings['imageGen']): Readiness {
  const readiness = slotReadiness(project);
  for (const angle of ANGLES) {
    if (!project.angles[angle].enabled) continue;
    const { spec, warnings } = compileSpec(project, angle, model, imageGen);
    readiness.angles[angle].warnings.push(...specWarnings(project, spec), ...warnings);
  }
  return readiness;
}

export function requireReady(readiness: Readiness, spec: JobSpec): void {
  const { blockers } = readiness.angles[spec.angle];
  if (blockers.length) throw new StudioError(makeError('NOT_READY', blockers.map(({ message }) => message).join('\n')));
  if (spec.inputs.length > MAX_WORKFLOW_REFS) {
    throw new StudioError(makeError('NOT_READY', ANGLE_LABEL[spec.angle] + '：参考图超过 H3 工作流支持的 100 张上限'));
  }
}
