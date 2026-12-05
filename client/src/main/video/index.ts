/**
 * 云端图生视频与 PRO 6000 自动开关机管家门面（供主进程 backend.ts 和 index.ts 调用）
 */
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { shell } from 'electron';
import type { CloudAuthStartResult, VideoEnqueueInput } from '@shared/ipc';
import type { CloudMachineStatus, Id, VideoJob } from '@shared/types';
import { broadcast } from '../ipc/events';
import { resourcesDir } from '../paths';
import { getSettings } from '../settings';
import { getStore } from '../store';
import { createWslColabRunner } from './colabCli';
import { CloudMachineManager } from './machine';
import { CloudVideoQueue } from './queue';

let machine: CloudMachineManager | undefined;
let videoQueue: CloudVideoQueue | undefined;

function bootstrapScriptPath(): string {
  const fromResources = join(resourcesDir(), 'cloud', 'bootstrap_h3_video.py');
  if (existsSync(fromResources)) return fromResources;
  return join(dirname(resourcesDir()), 'resources', 'cloud', 'bootstrap_h3_video.py');
}

function workflowTemplatePath(): string {
  const fromRoot = join(dirname(resourcesDir()), 'workflows', 'video.h3.i2v@1.json');
  if (existsSync(fromRoot)) return fromRoot;
  return join(resourcesDir(), 'workflows', 'video.h3.i2v@1.json');
}

function getMachine(): CloudMachineManager {
  return (machine ??= new CloudMachineManager(getSettings, createWslColabRunner(), broadcast, {
    bootstrapScriptPath,
  }));
}

function getVideoQueue(): CloudVideoQueue {
  return (videoQueue ??= new CloudVideoQueue(getStore(), getSettings, getMachine(), broadcast, {
    workflowTemplatePath,
  }));
}

export function status(): Promise<CloudMachineStatus> {
  return Promise.resolve(getMachine().snapshot());
}

export function refresh(): Promise<CloudMachineStatus> {
  return getMachine().refresh();
}

export function beginAuth(): Promise<CloudAuthStartResult> {
  return getMachine().beginAuth();
}

export function completeAuth(code: string): Promise<CloudMachineStatus> {
  return getMachine().completeAuth(code);
}

export function startMachine(): Promise<CloudMachineStatus> {
  return getMachine().ensureReady();
}

export function stopMachine(): Promise<CloudMachineStatus> {
  return getMachine().stop('已手动关机');
}

export function restartMachine(mode: 'kernel' | 'vm'): Promise<CloudMachineStatus> {
  return getMachine().restart(mode);
}

export function listJobs(projectId?: Id): Promise<VideoJob[]> {
  return getVideoQueue().list(projectId);
}

export function enqueue(input: VideoEnqueueInput): Promise<VideoJob> {
  return getVideoQueue().enqueue(input);
}

export function cancelJob(jobId: Id): Promise<void> {
  return getVideoQueue().cancel(jobId);
}

export async function openVideoFolder(projectId: Id): Promise<void> {
  const { dataDir } = await getSettings();
  const dir = join(dataDir, 'projects', projectId, 'videos');
  await mkdir(dir, { recursive: true });
  await shell.openPath(dir);
}

/** 供 app 退出前自动停机释放云端算力 */
export async function shutdownCloudVideoOnExit(): Promise<void> {
  if (!machine) return;
  await machine.shutdownOnExit();
}
