/**
 * window.api 的实现：按 Object.values(IPC) 通用生成各命名空间的方法，经 preload 的 studioBridge 调用主进程。
 * 主进程返回 IpcResult 信封；失败时在界面进程里抛 StudioError（instanceof 可用）。
 */
import { isAppError, makeError, StudioError } from '@shared/errors';
import { eventChannel, IPC, type GarmentStudioApi, type IpcResult, type StudioEvents } from '@shared/ipc';

type Invoker = (...args: unknown[]) => Promise<unknown>;

const CHANNEL_PATTERN = /^studio:([A-Za-z][A-Za-z0-9]*)\.([A-Za-z][A-Za-z0-9]*)$/;

function isIpcResult(value: unknown): value is IpcResult<unknown> {
  return typeof value === 'object' && value !== null && typeof (value as { ok?: unknown }).ok === 'boolean';
}

function makeInvoker(bridge: StudioBridge, channel: string): Invoker {
  return async (...args) => {
    let res: unknown;
    try {
      res = await bridge.invoke(channel, ...args);
    } catch (err) {
      // 通道被拒绝、主进程没有注册处理函数等：同样包装成 StudioError
      throw new StudioError(makeError('UNKNOWN', `${channel}：${err instanceof Error ? err.message : String(err)}`));
    }
    if (!isIpcResult(res)) throw new StudioError(makeError('UNKNOWN', `${channel} 返回了无法识别的结果`));
    if (res.ok) return res.data;
    throw new StudioError(isAppError(res.error) ? res.error : makeError('UNKNOWN', `${channel} 返回了无法识别的错误`));
  };
}

export function createApi(bridge: StudioBridge): GarmentStudioApi {
  const namespaces: Record<string, Record<string, Invoker>> = {};
  for (const channel of Object.values(IPC)) {
    const match = CHANNEL_PATTERN.exec(channel);
    if (!match) throw new Error(`IPC 通道名格式不正确（应为 studio:<命名空间>.<方法>）：${channel}`);
    const [, namespace, method] = match;
    (namespaces[namespace] ??= {})[method] = makeInvoker(bridge, channel);
  }
  function on<E extends keyof StudioEvents>(event: E, listener: (payload: StudioEvents[E]) => void): () => void {
    return bridge.on(eventChannel(event), (payload) => listener(payload as StudioEvents[E]));
  }
  return { ...namespaces, on } as unknown as GarmentStudioApi;
}
