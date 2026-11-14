/**
 * preload：只暴露底层通道 window.studioBridge；window.api 由界面进程的 createApi（src/renderer/src/api.ts）生成。
 * 原因：contextBridge 跨界传递错误时会丢掉自定义属性，所以 StudioError 必须在界面进程里构造，这里不抛它。
 * 注意：窗口开启了 sandbox，本文件会被打包成 CommonJS 单文件，只能 import electron 和本地源码。
 */
import { contextBridge, ipcRenderer } from 'electron';

/** invoke 只允许 studio: 开头的通道；事件只允许 studio-event: 开头的通道 */
const INVOKE_PREFIX = 'studio:';
const EVENT_PREFIX = 'studio-event:';

function isAllowed(channel: unknown, prefix: string): channel is string {
  return typeof channel === 'string' && channel.startsWith(prefix) && channel.length > prefix.length;
}

contextBridge.exposeInMainWorld('studioBridge', {
  invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    if (!isAllowed(channel, INVOKE_PREFIX)) {
      return Promise.reject(new Error(`studioBridge.invoke 拒绝了不允许的通道：${String(channel)}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel: string, listener: (payload: unknown) => void): () => void {
    if (!isAllowed(channel, EVENT_PREFIX)) {
      throw new Error(`studioBridge.on 拒绝了不允许的通道：${String(channel)}`);
    }
    if (typeof listener !== 'function') {
      throw new Error('studioBridge.on 需要一个监听函数');
    }
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown): void => {
      listener(payload);
    };
    ipcRenderer.on(channel, handler);
    return () => {
      ipcRenderer.removeListener(channel, handler);
    };
  },
});
