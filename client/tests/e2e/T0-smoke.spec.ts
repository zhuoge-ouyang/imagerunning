/**
 * T0 启动冒烟测试：以演示模式真实启动 Electron（构建产物 out/），验证
 * 窗口 → preload → IPC → 主进程演示后端 → 素材协议 → 事件推送整条链路。
 *
 * 运行：npm run test:e2e（会先 npm run build）。截图保存到仓库根目录 evidence/T0/smoke.png。
 */
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Locator } from '@playwright/test';

/** client 目录：传给 Electron 后由它读取 package.json 的 main（out/main/index.js） */
const CLIENT_DIR = resolve(__dirname, '..', '..');
const EVIDENCE_DIR = join(CLIENT_DIR, '..', 'evidence', 'T0');

/** 图片已加载完成时的实际宽度（未加载或加载失败为 0） */
function naturalWidth(image: Locator): Promise<number> {
  return image.evaluate((element) => {
    const img = element as unknown as { complete: boolean; naturalWidth: number };
    return img.complete ? img.naturalWidth : 0;
  });
}

test('演示模式启动：标题、样例任务、素材缩略图与模拟生成', async () => {
  const app = await electron.launch({
    args: [CLIENT_DIR],
    env: { ...(process.env as Record<string, string>), STUDIO_DEMO: '1' },
  });
  // 主进程输出带进测试日志，启动失败时便于定位
  app.process().stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[electron] ${chunk.toString()}`));

  try {
    const page = await app.firstWindow();
    page.on('pageerror', (error) => console.error('[renderer]', error.message));

    await expect(page).toHaveTitle('服装换装工作台');
    await expect(page.getByTestId('demo-badge')).toBeVisible();
    await expect(page.getByTestId('demo-badge')).toHaveText('演示模式');
    await expect(page.getByTestId('project-count')).toHaveText('2');

    const thumb = page.getByTestId('demo-thumb');
    await expect(thumb).toBeVisible();
    await expect.poll(() => naturalWidth(thumb), { timeout: 10_000 }).toBeGreaterThan(0);
    await expect.poll(() => naturalWidth(page.getByTestId('result-front')), { timeout: 10_000 }).toBeGreaterThan(0);

    await page.getByRole('button', { name: '模拟生成背面' }).click();
    const status = page.getByTestId('gen-status');
    await expect(status).toHaveText(/生成中|已完成/, { timeout: 10_000 });

    // 模拟生成约 3 秒：等完成后再截图，截图里能看到背面结果
    await expect(status).toContainText('已完成', { timeout: 15_000 });
    await expect.poll(() => naturalWidth(page.getByTestId('result-back')), { timeout: 10_000 }).toBeGreaterThan(0);

    await mkdir(EVIDENCE_DIR, { recursive: true });
    await page.screenshot({ path: join(EVIDENCE_DIR, 'smoke.png') });
  } finally {
    await app.close();
  }
});
