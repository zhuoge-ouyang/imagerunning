/**
 * 渲染进程可见的 window.api 类型（实现见 ./index.ts，契约见 ../shared/ipc.ts）
 */
import type { GarmentStudioApi } from '../shared/ipc';

declare global {
  interface Window {
    api: GarmentStudioApi;
  }
}

export {};
