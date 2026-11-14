import type { GenerateRequest } from '@shared/ipc';
import type { Angle, Id, Job, JobSpec, QueueSnapshot, Readiness } from '@shared/types';
import { broadcast } from '../ipc/events';
import { getSettings } from '../settings';
import { getStore, type ProjectStore } from '../store';
import { GenerationQueue } from './queue';
import { readinessFor } from './readiness';
import { buildSeeds, compileSpec, validateAngle } from './spec';

let store: ProjectStore | undefined;
let runner: GenerationQueue | undefined;

function generationQueue(): GenerationQueue {
  const current = getStore();
  if (!runner || store !== current) {
    store = current;
    runner = new GenerationQueue(current, getSettings, broadcast);
  }
  return runner;
}

/** Call once the real store has been registered and the renderer can receive events. */
export function initializeGeneration(): Promise<void> {
  return generationQueue().initialize();
}

export async function readiness(projectId: Id): Promise<Readiness> {
  const [project, { comfy }] = await Promise.all([getStore().get(projectId), getSettings()]);
  return readinessFor(project, comfy.model);
}

export async function preview(projectId: Id, angle: Angle): Promise<JobSpec> {
  validateAngle(angle);
  const [project, { comfy }] = await Promise.all([getStore().get(projectId), getSettings()]);
  const { spec } = compileSpec(project, angle, comfy.model);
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
