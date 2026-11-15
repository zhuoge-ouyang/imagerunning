/// <reference lib="dom" />
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import sharp from 'sharp';
import type { GarmentStudioApi } from '../../src/shared/ipc';
import { STRUCTURED } from '../unit/T6b-descriptionSamples';

const client = resolve(__dirname, '../..');
const evidence = resolve(client, '../evidence/T6b');
const updateEvidence = process.env['UPDATE_EVIDENCE'] === '1';

async function capture(page: Page, info: TestInfo, name: string) {
  if (updateEvidence) await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: updateEvidence ? join(evidence, name) : info.outputPath(name), animations: 'disabled' });
}

async function dropPhoto(slot: Locator, name: string, sample: string, width: number, height: number) {
  const image = await sharp(join(client, 'resources/demo', sample))
    .resize(width, height, { fit: 'contain', background: '#f8f7f9' }).jpeg().toBuffer();
  await slot.evaluate((element, { name, data }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(data)], name, { type: 'image/jpeg' }));
    element.dispatchEvent(new DragEvent('dragover', { dataTransfer: transfer, bubbles: true, cancelable: true }));
    element.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, { name, data: [...image] });
}

test('真实模式的描述、出片尺寸、参考清晰度与底图比例提醒', async ({}, info) => {
  const root = info.outputPath('app');
  const dataDir = join(root, 'data');
  const userData = join(root, '.dev-userdata');
  try {
    await cp(join(client, 'out'), join(root, 'out'), { recursive: true });
    await cp(join(client, 'package.json'), join(root, 'package.json'));
    await mkdir(userData);
    await writeFile(join(userData, 'config.json'), JSON.stringify({
      dataDir, gpu: { checkOnStartup: false }, comfy: { autoStart: false, url: 'http://127.0.0.1:1' },
    }));
    const app = await electron.launch({
      args: [root, '--force-device-scale-factor=1'],
      env: { ...process.env, STUDIO_DATA_DIR: dataDir, STUDIO_DEMO: '0' } as Record<string, string>,
    });
    try {
      const page = await app.firstWindow();
      await page.waitForFunction(() => Boolean((globalThis as unknown as { api?: unknown }).api));
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800));

      await page.getByRole('main').getByRole('button', { name: '新建任务' }).click();
      const create = page.getByRole('dialog', { name: '新建任务' });
      await create.getByLabel('任务名称').fill('连衣裙画质验收');
      await create.getByLabel('服装品类').selectOption('dress');
      await create.getByRole('button', { name: '创建任务', exact: true }).click();
      await expect(create).toHaveCount(0);
      await page.getByRole('tab', { name: '通用' }).click();

      const description = page.getByRole('textbox', { name: '服装描述' });
      await expect(description).toHaveValue('');
      const guide = page.getByRole('group', { name: '服装描述填写提示' });
      const triggers = page.getByRole('button', { name: '填写提示', exact: true });
      await triggers.click();
      await expect(guide.getByText('领口与开口', { exact: true })).toBeVisible();
      await expect(guide.getByText('闭合件', { exact: true })).toBeVisible();
      await expect(guide.getByText('品类、主色、长度、廓形')).toBeVisible();
      await capture(page, info, 'description-guide.png');
      await page.keyboard.press('Escape');
      await expect(guide).toBeHidden();

      await description.fill('白蓝连衣裙。');
      const suggestions = page.getByRole('list', { name: '描述建议' });
      const short = suggestions.getByText('描述偏短');
      const missing = suggestions.getByText('还没写到');
      await expect(description).toBeFocused();
      await page.getByText(/\d+ 条建议/).click();
      await expect(short).toBeVisible();
      await expect(missing).toContainText('闭合件');
      const grip = page.getByRole('separator', { name: '调整提示词区高度' });
      await grip.press('ArrowUp');
      await grip.press('ArrowUp');
      await description.focus();
      await expect(suggestions).toBeInViewport();
      expect(await suggestions.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return element.scrollTop;
      })).toBeGreaterThan(0);
      await suggestions.evaluate((element) => { element.scrollTop = 0; });
      await capture(page, info, 'description-warning.png');
      await description.fill(STRUCTURED);
      await expect(short).toHaveCount(0);
      await expect(missing).toHaveCount(0);

      const openOutput = page.getByRole('button', { name: '出片设置', exact: true });
      const output = page.getByRole('dialog', { name: '出片设置' });
      const save = output.getByRole('button', { name: '保存出片设置' });
      const size = output.getByLabel('输出尺寸');
      const closeOutput = output.getByRole('button', { name: '关闭' });
      const aspectInDialog = output.getByText(/模特底图 .* 与出片尺寸 .* 比例不同/);
      await openOutput.click();
      await expect(size.locator('option:checked')).toHaveText('3:4 · 1344×1792（推荐）');
      await expect(aspectInDialog).toHaveCount(0);
      await size.selectOption('follow');
      await expect(output.getByText(/清晰度取决于底图.*推荐 3:4 · 1344×1792/)).toBeVisible();
      await capture(page, info, 'output-follow.png');
      await size.selectOption('custom');
      const width = output.getByLabel('宽度（像素）');
      const height = output.getByLabel('高度（像素）');
      const oversized = output.getByText(/超过约 250 万像素/);
      await width.fill('1216');
      await height.fill('2048');
      await expect(oversized).toHaveCount(0);
      await width.fill('1536');
      await height.fill('2560');
      await expect(oversized).toContainText('小腿和鞋子发糊');
      await capture(page, info, 'output-large.png');
      await save.click();
      await expect(output).toHaveCount(0);
      await openOutput.click();
      await expect(width).toHaveValue('1536');
      await expect(height).toHaveValue('2560');
      await size.selectOption('standard');
      await save.click();
      await expect(output).toHaveCount(0);

      const matrix = page.getByRole('complementary', { name: '参考矩阵' });
      const modelSlot = matrix.locator('[data-slot="model:view:front"]');
      const garmentSlot = matrix.locator('[data-slot="garment:g1:view:front"]');
      await dropPhoto(modelSlot, '模特正面.jpg', 'model-front.jpg', 917, 1536);
      await expect(matrix).toHaveAttribute('aria-busy', 'false');
      await expect(modelSlot).toHaveAccessibleName(/原图/);
      await dropPhoto(garmentSlot, '服装正面.jpg', 'dress-front.jpg', 475, 605);
      const lowRes = garmentSlot.getByTitle(/475×605.*面料和花纹还原.*≥1500/);
      await expect(lowRes.getByLabel('低清参考')).toBeVisible();
      await lowRes.hover();
      await expect(page.getByRole('status').filter({ hasText: /服装正面\.jpg.*面料和花纹还原/ })).toBeVisible();
      await capture(page, info, 'reference-low-res.png');
      await expect(page.getByRole('button', { name: '生成已就绪的 1 个角度' })).toBeEnabled();

      await openOutput.click();
      await expect(aspectInDialog).toContainText('917×1536（约 3:5）');
      await expect(aspectInDialog).toContainText('1344×1792（3:4）');
      await capture(page, info, 'output-aspect.png');
      await size.selectOption('follow');
      await expect(aspectInDialog).toHaveCount(0);
      await closeOutput.click();

      const final = page.getByRole('dialog', { name: '最终提示词 · 正面' });
      const openFinal = page.getByRole('button', { name: '查看最终提示词' });
      await openFinal.click();
      await expect(final.getByText(/正面：.*475×605.*面料和花纹还原/)).toBeVisible();
      await expect(final.getByText(/正面：模特底图 917×1536.*比例不同/)).toBeVisible();
      await capture(page, info, 'readiness-warnings.png');
      await final.getByRole('button', { name: '关闭' }).click();

      await dropPhoto(modelSlot, '3比4模特正面.jpg', 'model-front.jpg', 1344, 1792);
      await expect(matrix).toHaveAttribute('aria-busy', 'false');
      const currentWarnings = await page.evaluate(async () => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        const [project] = await api.projects.list();
        return (await api.generation.readiness(project.id)).angles.front.warnings.map(({ code }) => code);
      });
      expect(currentWarnings).toEqual(['LOW_RES_REF']);
      await openOutput.click();
      await expect(aspectInDialog).toHaveCount(0);
      await closeOutput.click();

      await page.getByRole('button', { name: '双件', exact: true }).click();
      await expect(page.getByRole('combobox', { name: '服装品类' })).toHaveValue('top+pants');
      const editorA = page.getByRole('textbox', { name: '服装 A 描述' });
      await expect(page.getByRole('textbox', { name: '服装 B 描述' })).toBeVisible();
      await editorA.fill('');
      await expect(triggers).toHaveCount(2);
      await triggers.first().click();
      await expect(guide.getByText('领口与开口', { exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await triggers.last().click();
      await expect(guide.getByText('裤身', { exact: true })).toBeVisible();
      await expect(guide.getByText('领口与开口', { exact: true })).toHaveCount(0);
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
