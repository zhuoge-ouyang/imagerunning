import { makeError, StudioError } from '@shared/errors';
import type { ConnectionReport, GpuScan } from '@shared/types';
import { broadcast } from '../ipc/events';
import { resumeGenerationRecovery } from '../generation';
import { inspectNanoBananaConnection } from '../generation/nanobanana';
import { getSettings, resolveNanoBananaKey } from '../settings';
import { inspectConnection } from './connection';
import { releaseOccupant, scanGpu } from './gpu';
import { ensureService, managesUrl, readLogTail, serializeProcessAction, stopManagedService } from './process';

let lastScan: GpuScan | null = null;

export async function check(): Promise<ConnectionReport> {
  const settings = await getSettings();
  const report = settings.imageGen.engine === 'nanobanana'
    ? await inspectNanoBananaConnection(
        settings.imageGen.nanobanana,
        await resolveNanoBananaKey(settings),
        settings.optimizer.proxy,
      )
    : await inspectConnection(settings.comfy.url, settings.comfy.model, managesUrl(settings.comfy.url));
  broadcast('comfy:status', report);
  if (report.ok) resumeGenerationRecovery();
  return report;
}

export async function start(): Promise<ConnectionReport> {
  return serializeProcessAction(async () => {
    const { comfy, dataDir } = await getSettings();
    await ensureService(comfy, dataDir);
    return check();
  });
}

export async function stop(): Promise<void> {
  await serializeProcessAction(async () => {
    await stopManagedService();
    await check();
  });
}

export async function logTail(lines: number): Promise<string> {
  return readLogTail((await getSettings()).dataDir, lines);
}

export async function gpuScan(): Promise<GpuScan> {
  lastScan = await scanGpu(await getSettings());
  if (lastScan.occupants.length) broadcast('gpu:occupied', lastScan);
  return lastScan;
}

export async function gpuRelease(occupantId: string, mode: 'free' | 'close', confirmed: true): Promise<GpuScan> {
  if (confirmed !== true) throw new StudioError(makeError('GPU_RELEASE_NOT_CONFIRMED'));
  return serializeProcessAction(async () => {
    const expected = lastScan?.occupants.find((occupant) => occupant.id === occupantId);
    const settings = await getSettings();
    const now = (await scanGpu(settings)).occupants.find((occupant) => occupant.id === occupantId);
    if (!expected || !now || expected.pid !== now.pid || expected.name !== now.name || expected.port !== now.port) {
      throw new StudioError(makeError('GPU_RELEASE_FAILED', '占用进程已变化，请重新扫描并确认'));
    }
    await releaseOccupant(now, mode);
    lastScan = null;
    return gpuScan();
  });
}

/** Called by the real-mode startup path after the renderer is ready to receive events. */
export async function initializeComfy(): Promise<void> {
  const { comfy, gpu, imageGen } = await getSettings();
  if (imageGen.engine === 'nanobanana') {
    await check();
    return;
  }
  const checks = [comfy.autoStart ? start() : check()];
  const results = await Promise.allSettled([...checks, ...(gpu.checkOnStartup ? [gpuScan()] : [])]);
  const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
  if (errors.length) throw new AggregateError(errors, 'ComfyUI 启动检查失败');
}
