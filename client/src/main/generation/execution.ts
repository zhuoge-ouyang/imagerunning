import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { ulid } from 'ulid';
import { makeError, StudioError } from '@shared/errors';
import type { Asset, JobInput, JobPhase, Project, Result } from '@shared/types';
import { ComfyClient, describeError, type ComfyHistory } from '../comfy/client';
import { completedHistory } from '../comfy/progress';
import type { ProjectStore } from '../store';
import { CONDITION_NODE, DECODE_NODE, SAMPLER_NODE, SAVE_NODE } from './workflow';

const EXTENSIONS: Record<Asset['mime'], string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export async function referenceBytes(store: ProjectStore, project: Project, input: JobInput, signal: AbortSignal) {
  try {
    const asset = project.assets[input.assetId];
    const path = await store.assetPath(project.id, input.assetId, 'full');
    const data = await readFile(path, { signal });
    return input.mirrored
      ? { name: asset.id + '-m.png', data: await sharp(data).autoOrient().flop().png().toBuffer(), mime: 'image/png' }
      : { name: asset.id + '.' + EXTENSIONS[asset.mime], data, mime: asset.mime };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof StudioError) throw error;
    throw new StudioError(makeError('ASSET_READ_FAILED', input.label + '：' + describeError(error)));
  }
}

export function phaseForNode(node: unknown): JobPhase | null {
  switch (node) {
    case CONDITION_NODE: return 'encode';
    case SAMPLER_NODE: return 'sample';
    case DECODE_NODE: return 'decode';
    default: return null;
  }
}

export async function stopPrompt(client: ComfyClient, promptId: string): Promise<void> {
  // Deleting first closes the pending -> running race. Interrupt only the same prompt id.
  await client.deleteFromQueue(promptId);
  const running = async () => (await client.queue()).queue_running.some(([, id]) => id === promptId);
  if (!await running()) return;
  await client.interrupt(promptId);
  const deadline = Date.now() + 10_000;
  while (await running()) {
    if (Date.now() >= deadline) {
      throw new StudioError(makeError('COMFY_INTERRUPTED', 'ComfyUI 未确认中断作业 ' + promptId));
    }
    await delay(100);
  }
}

export async function saveCandidateBytes(
  store: ProjectStore,
  projectId: string,
  jobId: string,
  candidateIndex: number,
  bytes: Uint8Array,
  durationMs: number,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const id = ulid();
  // The store deduplicates image bytes by hash; the serial worker writes each candidate once.
  const asset = await store.saveGeneratedAsset(projectId, bytes, { type: 'generated', jobId, resultId: id });
  await store.mutate(projectId, (draft) => {
    const job = draft.jobs[jobId];
    const result: Result = {
      id, jobId, assetId: asset.id, kind: job.spec.kind, angle: job.spec.angle, target: job.spec.target,
      candidateIndex, seed: job.spec.seeds[candidateIndex], hashes: job.spec.hashes, inferred: job.spec.inferred,
      durationMs, createdAt: new Date().toISOString(),
    };
    draft.results[id] = result;
    if (job.resultIds.length === 0) {
      const state = draft.angles[result.angle];
      state.selectedResultId = id;
      state.review = 'pending';
    }
    job.resultIds.push(id);
  }, 'generation:result');
}

export async function fetchResult(
  client: ComfyClient,
  store: ProjectStore,
  projectId: string,
  jobId: string,
  candidateIndex: number,
  entry: ComfyHistory,
  durationMs: number,
  signal?: AbortSignal,
): Promise<void> {
  completedHistory(entry);
  const image = entry.outputs?.[SAVE_NODE]?.images?.[0];
  if (!image?.filename || typeof image.subfolder !== 'string' || image.type !== 'output') {
    throw new StudioError(makeError('RESULT_FETCH_FAILED', 'SaveImage 节点未返回输出文件'));
  }

  const bytes = await client.view(image, signal);
  await saveCandidateBytes(store, projectId, jobId, candidateIndex, bytes, durationMs, signal);
}

export function recordedDuration(entry: ComfyHistory): number {
  const start = entry.status?.messages?.find(([event]) => event === 'execution_start')?.[1].timestamp;
  const end = entry.status?.messages?.find(([event]) => event === 'execution_success')?.[1].timestamp;
  return typeof start === 'number' && typeof end === 'number' ? Math.max(0, end - start) : 0;
}
