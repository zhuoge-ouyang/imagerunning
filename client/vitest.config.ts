import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** 单元测试：node 环境；别名与 electron.vite.config.ts / tsconfig 的 @shared 保持一致 */
export default defineConfig({
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
  },
});
