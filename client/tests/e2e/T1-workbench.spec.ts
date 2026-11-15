/// <reference lib="dom" />
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import sharp from 'sharp';

const client = resolve(__dirname, '..', '..');
const root = resolve(client, '..');
// 只有 UPDATE_EVIDENCE=1 时才改写 evidence/T1；平时写到 test-results（已忽略），避免每次运行弄脏工作区
const evidence = process.env['UPDATE_EVIDENCE'] === '1'
  ? join(root, 'evidence', 'T1')
  : join(client, 'test-results', 'T1-evidence');
sharp.cache(false);
sharp.concurrency(1);

async function launch(scale?: number) {
  return electron.launch({
    args: [client, ...(scale === undefined ? [] : [`--force-device-scale-factor=${scale}`])],
    env: { ...(process.env as Record<string, string>), STUDIO_DEMO: '1' },
  });
}

async function resize(app: ElectronApplication, width: number, height: number) {
  // The PNG evidence captures Electron's content area. Set the native window bounds first.
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height });
  await expect.poll(async () => {
    const [actualWidth, actualHeight] = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    // Fractional DPI can round the native window bounds by one DIP.
    return Math.max(Math.abs(actualWidth - width), Math.abs(actualHeight - height));
  }).toBeLessThanOrEqual(1);
}

async function waitForDesign(page: Page) {
  await expect(page.getByTestId('demo-badge')).toBeVisible();
  await expect(page.getByRole('button', { name: '生成已就绪的 1 个角度' })).toBeEnabled();
  await expect.poll(() => page.getByTestId('result-front').evaluate(
    (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
  )).toBe(true);
}

async function scene(page: Page, name: string) {
  const preview = page.getByRole('button', { name: '状态预览' });
  await preview.click();
  await page.locator(`[id="${await preview.getAttribute('aria-controls')}"]`)
    .getByRole('button', { name, exact: true }).click();
}

async function capture(page: Page, name: string) {
  return page.screenshot({ path: join(evidence, `${name}.png`), animations: 'disabled' });
}

async function compare(actual: Buffer, referenceName: string, name: string) {
  const reference = join(root, 'docs', 'design', `${referenceName}.png`);
  const design = await sharp(reference).metadata();
  const actualSize = await sharp(actual).metadata();
  const width = design.width + actualSize.width;
  const height = Math.max(design.height, actualSize.height);
  await sharp({ create: { width, height, channels: 3, background: '#f8f7f9' } })
    .composite([{ input: reference, top: 0, left: 0 }, { input: actual, top: 0, left: design.width }])
    .png().toFile(join(evidence, `${name}.png`));
}

test('演示状态、弹窗、错误、快捷键及实际生成', async () => {
  const app = await launch();
  let workbench: Buffer;
  let settings: Buffer;
  try {
    const page = await app.firstWindow();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await mkdir(evidence, { recursive: true });
    await resize(app, 1487, 1058);
    await waitForDesign(page);
    await scene(page, '设计稿状态');
    await waitForDesign(page);
    workbench = await capture(page, 'workbench');

    await scene(page, '全局设置');
    let dialog = page.getByRole('dialog', { name: '全局设置' });
    await expect(dialog.getByText('已连接')).toBeVisible();
    await expect(dialog.getByText('提示词优化', { exact: true })).toBeVisible();
    await expect(dialog.getByText('显存', { exact: true })).toBeVisible();
    settings = await capture(page, 'settings');
    await dialog.getByText('提示词优化', { exact: true }).click();
    await expect(dialog.getByRole('radio', { name: '不使用' })).toBeChecked();
    await dialog.getByRole('button', { name: '添加配置' }).click();
    await dialog.getByRole('button', { name: 'ChatGPT（OpenAI 官方）' }).click();
    await expect(dialog.getByLabel('API Key')).toHaveAttribute('type', 'password');
    await dialog.getByRole('button', { name: '获取模型列表' }).click();
    await expect(dialog.getByRole('option', { name: 'demo-vision', exact: true })).toHaveCount(1);
    await dialog.getByLabel('模型', { exact: true }).selectOption('demo-vision');
    await dialog.getByRole('button', { name: '测试', exact: true }).click();
    await expect(dialog.getByRole('status')).toHaveText(/测试通过.*demo-vision/);
    await dialog.getByLabel('代理', { exact: true }).selectOption('manual');
    await expect(dialog.getByLabel('代理地址')).toBeVisible();
    await dialog.getByLabel('超时（秒）').scrollIntoViewIfNeeded();
    await capture(page, 'optimizer-settings');
    await dialog.getByRole('button', { name: /删除配置/ }).click();
    await expect(dialog.getByRole('radio', { name: '不使用' })).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await scene(page, '双件');
    await expect(page.getByText('服装 B · 裤装')).toBeVisible();
    await expect(page.getByTestId('card-front').getByText('本图参考 P1 · P2 · P3')).toBeVisible();
    await capture(page, 'double');
    await page.getByRole('button', { name: '单件', exact: true }).click();
    dialog = page.getByRole('dialog', { name: '切换为单件' });
    await expect(dialog.getByText(/移除服装 B/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('服装 B · 裤装')).toBeVisible();

    await scene(page, '空任务');
    await expect(page.getByTestId('card-front').getByText('待生成正面试穿图')).toBeVisible();
    const generate = page.getByRole('button', { name: '生成试穿三视图' });
    await expect(generate).toBeDisabled();
    await generate.hover();
    await expect(page.getByRole('tooltip').getByText('正面：缺少模特正面底图')).toBeVisible();
    await page.mouse.move(419, 125);
    await capture(page, 'empty');

    await scene(page, '全部通过');
    for (const angle of ['front', 'side', 'back']) {
      await expect(page.getByTestId(`card-${angle}`).getByText('已通过', { exact: true })).toBeVisible();
    }
    await capture(page, 'approved');

    await scene(page, '错误提示');
    const error = page.getByRole('alert');
    await expect(error.getByText('这个功能还没有实现。')).toBeVisible();
    await expect(error.getByText('等待对应工作包完成。')).toBeVisible();
    await error.getByText('技术细节').click();
    await expect(error.getByText(/exporter.run/)).toBeVisible();
    await capture(page, 'error');
    await error.getByRole('button', { name: '关闭提示' }).click();

    await scene(page, '全屏对照');
    dialog = page.getByRole('dialog', { name: '全屏对照' });
    await expect(dialog.getByText('模特底图', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '4 栏' }).click();
    await expect(dialog.getByText('其他候选')).toBeVisible();
    await dialog.getByRole('button', { name: '审核清单' }).click();
    await expect(dialog.getByText(/服装还原/)).toBeVisible();
    await capture(page, 'comparison');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByTestId('card-front').locator('h2').click();
    await page.keyboard.press('2');
    await expect(page.getByRole('tab', { name: '侧面' })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Space');
    await expect(dialog.getByText('侧面成片', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    const resizeHandle = page.getByRole('separator', { name: '调整提示词区高度' });
    await resizeHandle.focus();
    const previousHeight = Number(await resizeHandle.getAttribute('aria-valuenow'));
    await page.keyboard.press('ArrowUp');
    await expect(resizeHandle).toHaveAttribute('aria-valuenow', String(previousHeight + 16));
    await page.keyboard.press('ArrowDown');

    await scene(page, '新建任务');
    dialog = page.getByRole('dialog', { name: '新建任务' });
    await expect(dialog.getByLabel('任务名称')).toBeVisible();
    await capture(page, 'new-project');
    await page.keyboard.press('Escape');
    await scene(page, '复制任务');
    dialog = page.getByRole('dialog', { name: '复制当前任务' });
    await expect(dialog.getByLabel('模特底图')).toBeChecked();
    await capture(page, 'duplicate-project');
    await page.keyboard.press('Escape');

    await scene(page, '显存确认框');
    dialog = page.getByRole('dialog', { name: '检测到显存占用' });
    await expect(dialog.getByText(/8188.*12345/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: '只释放显存' })).toBeDisabled();
    await dialog.getByRole('checkbox').check();
    await expect(dialog.getByRole('button', { name: '只释放显存' })).toBeEnabled();
    await dialog.getByRole('button', { name: '关闭所选进程' }).click();
    await expect(dialog.getByRole('button', { name: '确认关闭所选进程' })).toBeVisible();
    await capture(page, 'gpu');
    await page.keyboard.press('Escape');

    await scene(page, '生成中');
    const back = page.getByTestId('card-back');
    await expect(back.getByRole('progressbar')).toBeVisible();
    await expect(back.getByRole('button', { name: '取消' })).toBeVisible();
    await capture(page, 'generating');
    await expect(page.getByTestId('gen-status')).toHaveText('背面已完成', { timeout: 15_000 });
    await expect.poll(() => page.getByTestId('result-back').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    const front = page.getByTestId('card-front');
    await front.getByRole('button', { name: '通过' }).click();
    await expect(front.getByText('已通过', { exact: true })).toBeVisible();
    await front.getByRole('button', { name: '重做此图' }).click();
    dialog = page.getByRole('dialog', { name: '重新生成已通过的角度' });
    await expect(dialog.getByText(/回到待审核/)).toBeVisible();
    await dialog.getByRole('button', { name: '重新生成' }).click();
    await front.getByRole('button', { name: '取消' }).click();
    await expect(front.getByRole('button', { name: '取消' })).toBeHidden();
    await expect(front.getByText('已通过', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: '切换任务' }).click();
    await page.getByRole('button', { name: '复制当前任务' }).click();
    dialog = page.getByRole('dialog', { name: '复制当前任务' });
    await dialog.getByLabel('任务名称').fill('T1 测试副本');
    await dialog.getByRole('button', { name: '复制任务', exact: true }).click();
    await expect(page.getByRole('button', { name: '切换任务' })).toHaveText('T1 测试副本');
    await expect(page.getByTestId('demo-thumb')).toBeVisible();
    await expect(page.getByTestId('result-front')).toHaveCount(0);

    await page.getByRole('button', { name: '切换任务' }).click();
    await page.getByRole('button', { name: '新建任务', exact: true }).click();
    dialog = page.getByRole('dialog', { name: '新建任务' });
    await dialog.getByLabel('任务名称').fill('T1 测试空白任务');
    await dialog.getByRole('button', { name: '创建任务' }).click();
    await expect(page.getByRole('button', { name: '切换任务' })).toHaveText('T1 测试空白任务');
    await expect(page.getByTestId('demo-thumb')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
  }
  await compare(workbench, 'workbench', 'workbench-comparison');
  await compare(settings, 'model-settings', 'settings-comparison');
});

for (const { width, height, scale, name } of [
  { width: 1280, height: 800, scale: 1, name: '1280x800' },
  { width: 1487, height: 1058, scale: 1.25, name: 'scale-125' },
  { width: 1487, height: 1058, scale: 1.5, name: 'scale-150' },
]) {
  test(`窗口 ${width}×${height} @ ${scale * 100}%`, async () => {
    const app = await launch(scale);
    try {
      const page = await app.firstWindow();
      await mkdir(evidence, { recursive: true });
      await resize(app, width, height);
      await waitForDesign(page);
      await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBeCloseTo(scale, 2);
      for (const button of ['全局设置', '状态预览', '生成已就绪的 1 个角度', '导出 PNG']) {
        await expect(page.getByRole('button', { name: button, exact: true })).toBeInViewport();
      }
      const layouts = page.getByRole('main').or(page.getByRole('banner')).or(page.getByRole('region', { name: '试穿工作区' }));
      for (const layout of await layouts.all()) {
        expect(await layout.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await capture(page, name);
    } finally {
      await app.close();
    }
  });
}
