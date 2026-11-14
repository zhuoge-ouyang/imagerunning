/// <reference lib="dom" />
/**
 * T0 启动冒烟测试。通过真实 Electron 窗口验证 preload、IPC、素材协议和模拟生成。
 */
import { resolve } from 'node:path';
import { _electron as electron, expect, test, type Locator } from '@playwright/test';

const CLIENT_DIR = resolve(__dirname, '..', '..');

function naturalWidth(image: Locator): Promise<number> {
  return image.evaluate((element: HTMLImageElement) => element.complete ? element.naturalWidth : 0);
}

test('演示模式启动：标题、样例任务、素材缩略图与模拟生成', async ({}, testInfo) => {
  const app = await electron.launch({
    args: [CLIENT_DIR],
    env: { ...(process.env as Record<string, string>), STUDIO_DEMO: '1' },
  });
  app.process().stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[electron] ${chunk.toString()}`));

  try {
    const page = await app.firstWindow();
    page.on('pageerror', (error) => console.error('[renderer]', error.message));

    await expect(page).toHaveTitle('服装换装工作台');
    await expect(page.getByTestId('demo-badge')).toBeVisible();
    await expect(page.getByTestId('demo-badge')).toHaveText('演示模式');
    await page.getByRole('button', { name: '切换任务' }).click();
    await expect(page.getByTestId('project-count')).toHaveText('2');
    await expect(page.getByRole('button', { name: /白蓝连衣裙（演示）/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /丝绒上衣 \+ 牛仔短裤（演示）/ })).toBeVisible();
    await page.keyboard.press('Escape');

    const thumb = page.getByTestId('demo-thumb');
    await expect(thumb).toBeVisible();
    await expect.poll(() => naturalWidth(thumb), { timeout: 10_000 }).toBeGreaterThan(0);
    await expect.poll(() => naturalWidth(page.getByTestId('result-front')), { timeout: 10_000 }).toBeGreaterThan(0);

    await page.getByRole('button', { name: '状态预览' }).click();
    await page.getByRole('button', { name: '模拟生成背面' }).click();
    const status = page.getByTestId('gen-status');
    await expect(status).toHaveText(/生成中|已完成/, { timeout: 10_000 });
    await expect(status).toContainText('已完成', { timeout: 15_000 });
    await expect.poll(() => naturalWidth(page.getByTestId('result-back')), { timeout: 10_000 }).toBeGreaterThan(0);

    await page.screenshot({ path: testInfo.outputPath('smoke.png') });
  } finally {
    await app.close();
  }
});
