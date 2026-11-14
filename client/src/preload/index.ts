/**
 * preload（T0 第 1 段：先暴露空对象，下一段按 GarmentStudioApi 补全）
 * 注意：窗口开启了 sandbox，本文件会被打包成 CommonJS 单文件，只能 import electron 和本地源码。
 */
import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('api', {});
