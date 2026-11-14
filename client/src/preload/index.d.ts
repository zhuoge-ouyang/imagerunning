/**
 * 渲染进程可见的全局类型（实现见 ./index.ts 与 ../renderer/src/api.ts，契约见 ../shared/ipc.ts）
 */
import type { GarmentStudioApi } from '../shared/ipc';

declare global {
  /** preload 暴露的底层通道。界面代码不要直接使用，统一走 window.api */
  interface StudioBridge {
    /** 只允许 studio: 开头的通道；返回主进程的 IpcResult 信封 */
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
    /** 只允许 studio-event: 开头的通道；返回取消订阅函数 */
    on(channel: string, listener: (payload: unknown) => void): () => void;
  }

  interface Window {
    studioBridge: StudioBridge;
    /** 由 src/renderer/src/main.tsx 在渲染前用 createApi(window.studioBridge) 生成 */
    api: GarmentStudioApi;
  }
}

export {};
