import { defineConfig } from '@playwright/test';

/**
 * 端到端测试：直接启动 Electron 构建产物（out/），所以要先 npm run build（npm run test:e2e 会先构建）。
 * Electron 应用有单实例锁，测试只能串行。
 */
export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  reporter: 'list',
  outputDir: 'test-results',
});
