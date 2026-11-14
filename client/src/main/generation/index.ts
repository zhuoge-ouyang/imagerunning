/**
 * 生成门面（T3 实现）：就绪检查、预览、排队、取消、队列快照
 */
import type { GenerateRequest } from '@shared/ipc';
import type { Angle, Id, Job, JobSpec, QueueSnapshot, Readiness } from '@shared/types';
import { notImplemented } from '../util/notImplemented';

const OWNER = 'T3';

export async function readiness(_projectId: Id): Promise<Readiness> {
  return notImplemented('generation.readiness', OWNER);
}

export async function preview(_projectId: Id, _angle: Angle): Promise<JobSpec> {
  return notImplemented('generation.preview', OWNER);
}

export async function enqueue(_projectId: Id, _request: GenerateRequest): Promise<Job[]> {
  return notImplemented('generation.enqueue', OWNER);
}

export async function cancel(_jobId: Id): Promise<void> {
  return notImplemented('generation.cancel', OWNER);
}

export async function queue(): Promise<QueueSnapshot> {
  return notImplemented('generation.queue', OWNER);
}
