import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

/** 三端共用的别名，与 tsconfig.node.json / tsconfig.web.json 的 paths 保持一致 */
const alias = {
  '@shared': resolve('src/shared'),
};

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      // 依赖不打进主进程包，运行时从 node_modules 加载。
      // electron-vite 6 已把 externalizeDepsPlugin 标记为弃用，由 build.externalizeDeps 取代（效果相同）。
      externalizeDeps: true,
    },
  },
  preload: {
    resolve: { alias },
    build: {
      // 同上。窗口开启了 sandbox：preload 只能 import electron 和本地源码，
      // 产物必须是 CommonJS 单文件（package.json 未设置 "type": "module"，electron-vite 默认输出 CJS 的 out/preload/index.js）。
      externalizeDeps: true,
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias },
    plugins: [react()],
  },
});
