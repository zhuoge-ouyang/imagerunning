/// <reference lib="dom" />
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Page, type TestInfo } from '@playwright/test';
import sharp from 'sharp';
import type { GarmentStudioApi } from '../../src/shared/ipc';

const client = resolve(__dirname, '..', '..');
const evidence = resolve(client, '..', 'evidence', 'T6');
const updateEvidence = process.env['UPDATE_EVIDENCE'] === '1';

async function screenshot(page: Page, info: TestInfo, name: string) {
  if (updateEvidence) await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: updateEvidence ? join(evidence, name) : info.outputPath(name), animations: 'disabled' });
}

test('提示词编辑、预览、模板应用、撤销重做和出片设置', async ({}, info) => {
  const app = await electron.launch({ args: [client], env: { ...process.env, STUDIO_DEMO: '1' } as Record<string, string> });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('button', { name: '生成已就绪的 1 个角度' })).toBeEnabled();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1487, 1058));

    const common = page.getByRole('tab', { name: '通用' });
    const side = page.getByRole('tab', { name: '侧面' });
    await expect(page.getByRole('tab', { name: '正面' })).toHaveAttribute('aria-selected', 'true');
    await side.click();
    const sideText = page.getByRole('textbox', { name: '侧面补充' });
    await sideText.fill('保留原有侧面姿势。');
    await common.click();
    const description = page.getByRole('textbox', { name: '服装描述' });
    const original = await description.inputValue();
    const edited = '白蓝短款连衣裙，保留白色花朵蕾丝和粉蓝飘带。';
    await description.fill(edited);
    await expect(page.getByRole('button', { name: 'AI 写描述' })).toBeDisabled();
    await page.getByRole('tab', { name: '正面' }).click();
    await common.click();
    await expect(description).toHaveValue(edited);
    const tabPanel = page.getByRole('tabpanel', { name: '通用' });
    expect(await tabPanel.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
    await screenshot(page, info, 'prompt-tabs.png');

    await page.getByRole('button', { name: '查看最终提示词' }).click();
    const finalPrompt = page.getByRole('dialog', { name: '最终提示词 · 正面' });
    const raw = finalPrompt.locator('pre[aria-label="提示词原文"]');
    await expect(raw).toContainText(edited);
    await expect(finalPrompt.getByText('<Picture 1>', { exact: true })).toBeVisible();
    await expect(finalPrompt.getByText('模特正面', { exact: true })).toBeVisible();
    await expect.poll(() => finalPrompt.locator('img').first().evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true);
    await screenshot(page, info, 'final-prompt.png');
    await finalPrompt.getByRole('button', { name: '复制提示词' }).click();
    await expect(finalPrompt.getByRole('button', { name: '已复制' })).toBeVisible();
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
    expect(copied.replaceAll('\r\n', '\n')).toBe(await raw.textContent());
    await finalPrompt.getByRole('button', { name: '关闭' }).click();

    await description.press('Control+z');
    await expect(description).toHaveValue(original);
    await description.press('Control+y');
    await expect(description).toHaveValue(edited);

    await page.getByRole('button', { name: '换装模板', exact: true }).click();
    const fitting = page.getByRole('dialog', { name: '换装模板' });
    await expect(fitting.getByRole('radio', { name: /连衣裙 · 标准/ })).toBeChecked();
    await fitting.getByRole('button', { name: '另存为自定义模板' }).click();
    await fitting.getByRole('textbox', { name: '模板名称' }).fill('连衣裙测试副本');
    await fitting.getByRole('button', { name: '保存模板' }).click();
    await expect(fitting.getByRole('radio', { name: '连衣裙测试副本' })).toBeChecked();
    await fitting.getByRole('button', { name: '预览' }).click();
    await expect(fitting.locator('pre[aria-label="提示词原文"]')).toContainText(edited);
    await screenshot(page, info, 'fitting-templates.png');
    await fitting.getByRole('button', { name: '删除自定义模板' }).click();
    await fitting.getByRole('button', { name: '确认删除' }).click();
    await expect(fitting.getByRole('radio', { name: '连衣裙测试副本' })).toHaveCount(0);
    await fitting.getByRole('button', { name: '关闭' }).click();

    await page.getByRole('button', { name: '出片模板', exact: true }).click();
    const templates = page.getByRole('dialog', { name: '出片模板' });
    await templates.getByRole('radio', { name: '纯白影棚' }).check();
    await templates.getByRole('button', { name: '预览' }).click();
    await expect(templates.locator('pre[aria-label="提示词原文"]')).toContainText('pure-white studio background');
    await screenshot(page, info, 'output-templates.png');
    await templates.getByRole('button', { name: '应用', exact: true }).click();
    await expect(templates).toHaveCount(0);
    await page.getByRole('button', { name: '查看最终提示词' }).click();
    await expect(raw).toContainText('pure-white studio background');
    await finalPrompt.getByRole('button', { name: '关闭' }).click();

    await description.press('Control+z');
    await page.getByRole('button', { name: '查看最终提示词' }).click();
    await expect(raw).toContainText('Keep the original background and studio lighting');
    await expect(raw).toContainText(edited);
    await finalPrompt.getByRole('button', { name: '关闭' }).click();
    await description.press('Control+y');
    await page.getByRole('button', { name: '查看最终提示词' }).click();
    await expect(raw).toContainText('pure-white studio background');
    await finalPrompt.getByRole('button', { name: '关闭' }).click();

    await page.getByRole('button', { name: '出片设置', exact: true }).click();
    const output = page.getByRole('dialog', { name: '出片设置' });
    // The seeded demo task has one candidate. Applying a scene template preserves its task settings.
    await expect(output.getByLabel('每角度候选数')).toHaveValue('1');
    await output.getByRole('button', { name: '关闭' }).click();
    await page.getByRole('button', { name: '出片模板', exact: true }).click();
    await templates.getByRole('button', { name: '使用模板默认出片设置' }).click();
    await page.getByRole('button', { name: '出片设置', exact: true }).click();
    await expect(output.getByLabel('每角度候选数')).toHaveValue('2');
    await expect(output.getByLabel('输出尺寸')).toHaveValue('standard');
    await expect(output.getByLabel('种子模式')).toHaveValue('fixed');
    await output.getByLabel('输出尺寸').selectOption('preview');
    await output.getByLabel('输出尺寸').selectOption('custom');
    await output.getByLabel('宽度（像素）').fill('960');
    await output.getByLabel('高度（像素）').fill('1600');
    await output.getByLabel('每角度候选数').selectOption('3');
    await output.getByLabel('种子模式').selectOption('random');
    await expect(output.getByLabel('固定种子')).toHaveCount(0);
    await output.getByLabel('种子模式').selectOption('fixed');
    await output.getByLabel('固定种子').fill('7220');
    await screenshot(page, info, 'output-settings.png');
    await output.getByRole('button', { name: '保存出片设置' }).click();
    await expect(output).toHaveCount(0);
    await page.getByRole('button', { name: '出片设置', exact: true }).click();
    await expect(output.getByLabel('宽度（像素）')).toHaveValue('960');
    await expect(output.getByLabel('高度（像素）')).toHaveValue('1600');
    await expect(output.getByLabel('每角度候选数')).toHaveValue('3');
    await expect(output.getByLabel('固定种子')).toHaveValue('7220');
    await output.getByRole('button', { name: '关闭' }).click();
    await side.click();
    await expect(sideText).toHaveValue('保留原有侧面姿势。');

    const scene = page.getByRole('button', { name: '状态预览' });
    await scene.click();
    await page.locator('[id="' + await scene.getAttribute('aria-controls') + '"]')
      .getByRole('button', { name: '双件', exact: true }).click();
    await common.click();
    await expect(page.getByRole('textbox', { name: '服装 A 描述' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: '服装 B 描述' })).toBeVisible();
  } finally {
    await app.close();
  }
});

test('真实模式保存自定义模板并重启后直接用于生成预览', async ({}, info) => {
  // The isolated build finds the T6 worktree dependencies by ordinary parent-directory resolution.
  const root = info.outputPath('app');
  const dataDir = join(root, 'data');
  const userData = join(root, '.dev-userdata');
  const launch = () => electron.launch({ args: [root], env: {
    ...process.env, STUDIO_DEMO: '0', STUDIO_DATA_DIR: dataDir,
  } as Record<string, string> });

  try {
    await cp(join(client, 'out'), join(root, 'out'), { recursive: true });
    await cp(join(client, 'package.json'), join(root, 'package.json'));
    await mkdir(userData);
    await writeFile(join(userData, 'config.json'), JSON.stringify({
      dataDir, gpu: { checkOnStartup: false }, comfy: { autoStart: false, url: 'http://127.0.0.1:1' },
    }));
    const figure = [...await sharp({ create: { width: 128, height: 128, channels: 3, background: '#9377b4' } }).png().toBuffer()];
    const app = await launch();
    let saved;
    try {
      const page = await app.firstWindow();
      await page.waitForFunction(() => Boolean((globalThis as unknown as { api?: unknown }).api));
      saved = await page.evaluate(async (bytes) => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        const project = await api.projects.create({ name: 'T6 测试', outfitType: 'top' });
        const id = project.id;
        const asset = (await api.assets.importBytes(id, new Uint8Array(bytes), 'reference.png')).assets[0];
        await api.edit.apply(id, { type: 'assignSlot', target: { type: 'model' }, angle: 'front', assetId: asset.id });
        await api.edit.apply(id, { type: 'assignSlot', target: { type: 'garment', garmentId: 'g1' }, angle: 'front', assetId: asset.id });
        await api.edit.apply(id, { type: 'setGarmentInfo', garmentId: 'g1', description: '黑色圆领上衣' });
        const custom = await api.templates.saveAs('output/studio-gray@1', '持久化浅灰影棚');
        const preview = await api.templates.preview(id, 'front', custom.id);
        const original = await api.generation.preview(id, 'front');
        await api.edit.apply(id, { type: 'setPrompt', outputPresetId: custom.id });
        await api.edit.apply(id, { type: 'setOutput', patch: { seed: 7220, candidates: 3 } });
        await api.edit.apply(id, { type: 'setPrompt', common: '衣'.repeat(3300) });
        return { id, custom, preview: preview.prompt, original: original.prompt };
      }, figure);
    } finally {
      await app.close();
    }
    expect(saved.preview).toContain('light-gray studio background');
    expect(saved.original).toContain('Keep the original background and studio lighting');
    const path = join(dataDir, 'templates', saved.custom.id.slice('custom/'.length) + '.json');
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ name: saved.custom.name, version: 1 });

    const reopened = await launch();
    try {
      const page = await reopened.firstWindow();
      await page.waitForFunction(() => Boolean((globalThis as unknown as { api?: unknown }).api));
      const current = await page.evaluate(async (id) => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        const spec = await api.generation.preview(id, 'front');
        const ready = (await api.generation.readiness(id)).angles.front;
        return { prompt: spec.prompt, seeds: spec.seeds, ready: ready.ready, warnings: ready.warnings };
      }, saved.id);
      expect(current.prompt).toContain('light-gray studio background');
      expect(current.prompt).toContain('黑色圆领上衣');
      expect(current.seeds).toEqual([7220, 7221, 7222]);
      expect(current.ready).toBe(true);
      expect(current.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'PROMPT_SOFT_LENGTH' })]));
      await page.evaluate(async ({ id, templateId }) => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        await api.edit.apply(id, { type: 'setPrompt', outputPresetId: 'output/keep-background@1' });
        await api.templates.remove(templateId);
      }, { id: saved.id, templateId: saved.custom.id });
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
