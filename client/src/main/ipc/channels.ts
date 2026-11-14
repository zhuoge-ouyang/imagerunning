/**
 * IPC 通道的纯函数工具（不依赖 electron，便于单测）
 *
 * 通道名 studio:<命名空间>.<方法> 与 GarmentStudioApi 的 api[命名空间][方法] 一一对应，
 * 主进程按 Object.values(IPC) 通用生成处理函数，不手写映射。
 */
import { isAppError, makeError, StudioError, type AppError } from '@shared/errors';
import { IPC } from '@shared/ipc';

export interface ParsedChannel {
  namespace: string;
  method: string;
}

const CHANNEL_PATTERN = /^studio:([A-Za-z][A-Za-z0-9]*)\.([A-Za-z][A-Za-z0-9]*)$/;

/** 解析通道名；格式不对直接抛错（属于程序错误，启动时就要暴露） */
export function parseChannel(channel: string): ParsedChannel {
  const match = CHANNEL_PATTERN.exec(channel);
  if (!match || match[1] === undefined || match[2] === undefined) {
    throw new Error(`IPC 通道名格式不正确（应为 studio:<命名空间>.<方法>）：${channel}`);
  }
  return { namespace: match[1], method: match[2] };
}

export type BackendMethod = (...args: unknown[]) => unknown;

export interface ResolvedHandler {
  channel: string;
  fn: BackendMethod;
}

/**
 * 为 Object.values(IPC) 的每个通道在后端里找到对应函数（已绑定 this）。
 * 任何一个找不到都直接抛错，保证不会「注册一半」，也不会让界面调用到不存在的处理函数。
 */
export function resolveHandlers(backend: object): ResolvedHandler[] {
  const handlers: ResolvedHandler[] = [];
  const missing: string[] = [];
  for (const channel of Object.values(IPC)) {
    const { namespace, method } = parseChannel(channel);
    const ns: unknown = (backend as Record<string, unknown>)[namespace];
    const fn: unknown = typeof ns === 'object' && ns !== null ? (ns as Record<string, unknown>)[method] : undefined;
    if (typeof fn !== 'function') {
      missing.push(`${channel} → ${namespace}.${method}`);
      continue;
    }
    handlers.push({ channel, fn: (fn as BackendMethod).bind(ns) });
  }
  if (missing.length > 0) {
    throw new Error(`主进程后端缺少以下 IPC 处理函数：\n${missing.join('\n')}`);
  }
  return handlers;
}

/** 任意异常 → AppError：StudioError 取 appError；AppError 原样返回；其他归为 UNKNOWN（detail 为堆栈或字符串） */
export function toAppError(err: unknown): AppError {
  if (err instanceof StudioError) return err.appError;
  if (isAppError(err)) return err;
  if (err instanceof Error) return makeError('UNKNOWN', err.stack ?? `${err.name}: ${err.message}`);
  return makeError('UNKNOWN', String(err));
}
