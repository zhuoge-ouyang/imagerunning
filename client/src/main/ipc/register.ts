/**
 * 注册全部 invoke 通道：按 Object.values(IPC) 通用生成，每个处理函数都返回 IpcResult 信封
 */
import { ipcMain } from 'electron';
import type { IpcResult } from '@shared/ipc';
import type { MainBackend } from '../backend';
import { resolveHandlers, toAppError } from './channels';

export { parseChannel, resolveHandlers, toAppError } from './channels';

export function registerIpc(backend: MainBackend): void {
  // 先全部解析：任何通道缺少处理函数都在启动时直接抛错
  const handlers = resolveHandlers(backend);
  for (const { channel, fn } of handlers) {
    ipcMain.handle(channel, async (_event, ...args: unknown[]): Promise<IpcResult<unknown>> => {
      try {
        return { ok: true, data: await fn(...args) };
      } catch (err) {
        const error = toAppError(err);
        if (error.code === 'UNKNOWN') console.error(`[ipc] ${channel} 发生未预期的错误：`, err);
        return { ok: false, error };
      }
    });
  }
}
