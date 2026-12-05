import type { GenerateRequest } from '@shared/ipc';
import type { Angle, Id, Job, JobSpec, QueueSnapshot, Readiness } from '@shared/types';
import { broadcast } from '../ipc/events';
import { getSettings, resolveNanoBananaKey } from '../settings';
import { getStore } from '../store';
import { GenerationQueue } from './queue';
import { readinessFor } from './readiness';
import { buildSeeds, compileSpec, validateAngle } from './spec';

let runner: GenerationQueue | undefined;

function generationQueue(): GenerationQueue {
  // In real mode, the store is registered before the queue starts. Keep a single worker.
  return runner ??= new GenerationQueue(getStore(), getSettings, broadcast, { resolveNanoBananaKey });
}

export function initializeGeneration(): Promise<void> {
  return generationQueue().initialize();
}

export function resumeGenerationRecovery(): void {
  runner?.connectionAvailable();
}

export async function readiness(projectId: Id): Promise<Readiness> {
  const [project, { comfy, imageGen }] = await Promise.all([getStore().get(projectId), getSettings()]);
  return readinessFor(runner?.withLiveJobStatus(project) ?? project, comfy.model, imageGen);
}

export async function preview(projectId: Id, angle: Angle): Promise<JobSpec> {
  validateAngle(angle);
  const [project, { comfy, imageGen }] = await Promise.all([getStore().get(projectId), getSettings()]);
  const { spec } = compileSpec(project, angle, comfy.model, imageGen);
  spec.seeds = buildSeeds(project.output, project.output.candidates);
  return spec;
}

export function enqueue(projectId: Id, request: GenerateRequest): Promise<Job[]> {
  return generationQueue().enqueue(projectId, request);
}

export function cancel(jobId: Id): Promise<void> {
  return generationQueue().cancel(jobId);
}

export function queue(): Promise<QueueSnapshot> {
  return generationQueue().snapshot();
}
