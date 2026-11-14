/**
 * ComfyUI 连接与显存占用门面（T3 实现）
 */
import { makeError, StudioError } from '@shared/errors';
import type { ConnectionReport, GpuScan } from '@shared/types';
import { notImplemented } from '../util/notImplemented';

const OWNER = 'T3';

/** 测试连接：服务、节点、模型 */
export async function check(): Promise<ConnectionReport> {
  return notImplemented('comfy.check', OWNER);
}

/** 启动本地 ComfyUI（启动参数永远不含 --auto-launch） */
export async function start(): Promise<ConnectionReport> {
  return notImplemented('comfy.start', OWNER);
}

/** 只能停止由本软件启动的 ComfyUI */
export async function stop(): Promise<void> {
  return notImplemented('comfy.stop', OWNER);
}

export async function logTail(_lines: number): Promise<string> {
  return notImplemented('comfy.logTail', OWNER);
}

/** 扫描其他占用显存的服务或进程（决策 D7） */
export async function gpuScan(): Promise<GpuScan> {
  return notImplemented('gpu.scan', OWNER);
}

export async function gpuRelease(_occupantId: string, _mode: 'free' | 'close', confirmed: true): Promise<GpuScan> {
  // 决策 D7：释放或关闭其他程序前必须经过用户确认；实现之前也先守住这条规则
  if (confirmed !== true) throw new StudioError(makeError('GPU_RELEASE_NOT_CONFIRMED'));
  return notImplemented('gpu.release', OWNER);
}
