/// <reference lib="dom" />
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import sharp from 'sharp';
import type { GarmentStudioApi } from '../../src/shared/ipc';
import type { Project } from '../../src/shared/types';

const CLIENT = resolve(__dirname, '..', '..');
const EVIDENCE = resolve(CLIENT, '..', 'evidence', 'T2b');
const UPDATE_EVIDENCE = process.env.UPDATE_EVIDENCE === '1';
const evidencePath = (info: TestInfo, name: string) => UPDATE_EVIDENCE ? join(EVIDENCE, name) : info.outputPath(name);

const projectButton = (page: Page) => page.getByRole('button', { name: '切换任务' });
const matrix = (page: Page) => page.getByRole('complementary', { name: '参考矩阵' });
const slot = (page: Page, key: string) => matrix(page).locator(`[data-slot="${key}"]`);
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function picture(background: string) {
  return sharp({ create: { width: 840, height: 1040, channels: 3, background } })
    .composite([{ input: { create: { width: 205, height: 420, channels: 3, background: '#e8edf3' } },
      top: 190, left: 95 }]).png().toBuffer();
}

async function capture(page: Page, info: TestInfo, name: string) {
  if (UPDATE_EVIDENCE) await mkdir(EVIDENCE, { recursive: true });
  await page.screenshot({ path: evidencePath(info, name), animations: 'disabled' });
}

async function isolatedApp() {
  const root = await mkdtemp(join(tmpdir(), 'garment-studio-t2b-e2e-'));
  const appDir = join(root, 'app');
  const dataDir = join(root, 'data');
  const clipboardImage = await picture('#b39080');
  const pickedImage = await picture('#a4b7be');
  try {
    await cp(join(CLIENT, 'out'), join(appDir, 'out'), { recursive: true });
    await symlink(join(CLIENT, 'node_modules'), join(appDir, 'node_modules'), 'junction');
    await mkdir(join(appDir, '.dev-userdata'), { recursive: true });
    await writeFile(join(appDir, '.dev-userdata', 'config.json'), JSON.stringify({
      dataDir, comfy: { url: 'http://127.0.0.1:1', autoStart: false }, gpu: { checkOnStartup: false },
    }));
    await writeFile(join(appDir, 'clip.png'), clipboardImage);
    await writeFile(join(appDir, 'picked.png'), pickedImage);
    const manifest = JSON.parse(await readFile(join(CLIENT, 'package.json'), 'utf8'));
    await writeFile(join(appDir, 'package.json'), JSON.stringify({ ...manifest, main: './test-main.cjs' }));
    // 原生系统界面使用合成文件，保留真实的 IPC 和磁盘持久化。
    await writeFile(join(appDir, 'test-main.cjs'), [
      "const { clipboard, dialog } = require('electron');",
      "const { join } = require('node:path');",
      "const data = require('node:fs').readFileSync(join(__dirname, 'clip.png'));",
      "clipboard.read = async () => [{ types: ['image/png'], getType: async () => new Blob([data], { type: 'image/png' }) }];",
      "dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [join(__dirname, 'picked.png')] });",
      "require('./out/main/index.js');",
    ].join('\n'));
  } catch (err) {
    await rm(root, { recursive: true, force: true });
    throw err;
  }

  return {
    clipboardImage, dataDir, pickedImage,
    launch: () => electron.launch({
      args: [appDir],
      env: { ...(process.env as Record<string, string>), STUDIO_DEMO: '0', STUDIO_DATA_DIR: dataDir },
    }),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

function drop(target: Locator, pictures: Buffer[]) {
  return target.evaluate((element, images) => {
    const dataTransfer = new DataTransfer();
    images.forEach((bytes, index) =>
      dataTransfer.items.add(new File([Uint8Array.from(bytes)], `ref-${index + 1}.png`, { type: 'image/png' })));
    element.dispatchEvent(new DragEvent('dragover', { dataTransfer, bubbles: true, cancelable: true }));
    element.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  }, pictures.map((bytes) => [...bytes]));
}

async function readProject(dataDir: string, id: string): Promise<Project> {
  return JSON.parse(await readFile(join(dataDir, 'projects', id, 'project.json'), 'utf8'));
}

test('真实素材区批量拖放、定向导入、粘贴、镜像、文字替代与重启', async ({}, info) => {
  const fixture = await isolatedApp();
  const name = 'T2b 素材验收';
  const idOf = (page: Page) => page.evaluate(async (name) => {
    const { api } = window as unknown as { api: GarmentStudioApi };
    return (await api.projects.list()).find((project) => project.name === name)!.id;
  }, name);
  try {
    const app = await fixture.launch();
    let saved: Project;
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('heading', { name: '暂无任务' })).toBeVisible();
      await expect(page.getByTestId('demo-badge')).toHaveCount(0);
      await page.getByRole('button', { name: '新建任务', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '新建任务' });
      await dialog.getByLabel('任务名称').fill(name);
      await dialog.getByLabel('服装品类').selectOption('top');
      await dialog.getByRole('button', { name: '创建任务' }).click();
      await expect(projectButton(page)).toHaveText(name);
      const id = await idOf(page);
      const onDisk = () => readProject(fixture.dataDir, id);
      await capture(page, info, 'before-import.png');

      const images = await Promise.all(['#7d90ae', '#91ac93', '#b6a183', '#698da0', '#b596ad', '#849895'].map(picture));
      await drop(matrix(page), images);
      const viewIds = (p: Project) => [p.model.views, p.garments[0]!.views].flatMap((views) =>
        [views.front.assetId, views.side.assetId, views.back.assetId]);
      await expect.poll(async () => viewIds(await onDisk())).toEqual(images.map(hash));
      for (const key of ['model:view:front', 'model:view:side', 'model:view:back',
        'garment:g1:view:front', 'garment:g1:view:side', 'garment:g1:view:back']) {
        await expect.poll(() => slot(page, key).locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
          .toBeGreaterThan(0);
      }
      await capture(page, info, 'after-import.png');

      const overflow = await picture('#91a398');
      await drop(matrix(page), [overflow]);
      await expect.poll(async () => (await onDisk()).garments[0]!.aux[0]?.assetId).toBe(hash(overflow));
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');

      const replacement = await picture('#7e88a0');
      await drop(slot(page, 'model:view:front'), [replacement]);
      await expect.poll(async () => (await onDisk()).model.views.front.assetId).toBe(hash(replacement));
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');
      await slot(page, 'model:view:back').click();
      await page.keyboard.press('Control+v');
      await expect.poll(async () => (await onDisk()).model.views.back.assetId).toBe(hash(fixture.clipboardImage));
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');

      const side = slot(page, 'garment:g1:view:side');
      await side.click({ button: 'right' });
      const menu = page.getByRole('menu', { name: '素材操作' });
      await expect(menu.getByRole('menuitem', { name: '替换', exact: true })).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: '设为辅助参考', exact: true })).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: '设为特写', exact: true })).toBeVisible();
      await capture(page, info, 'slot-menu.png');
      await menu.getByRole('menuitem', { name: '水平镜像', exact: true }).click();
      await expect(page.getByText('服装参考已水平镜像，非对称款式慎用。')).toBeVisible();
      await expect.poll(async () => (await onDisk()).garments[0]!.views.side.mirrored).toBe(true);
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');
      await capture(page, info, 'mirrored.png');
      await side.click({ button: 'right' });
      await menu.getByRole('menuitemradio', { name: '朝向 · 朝左' }).click();
      await expect.poll(async () => (await onDisk()).garments[0]!.views.side.facing).toBe('left');
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');

      const back = slot(page, 'garment:g1:view:back');
      await back.click({ button: 'right' });
      await menu.getByRole('menuitem', { name: '改用文字描述', exact: true }).click();
      const text = page.getByRole('dialog', { name: '文字描述 · 服装 A背面' });
      await text.getByRole('textbox', { name: '服装文字描述' }).fill('后领低于前领，背面无印花。');
      await capture(page, info, 'text-editor.png');
      await text.getByRole('button', { name: '保存描述' }).click();
      await expect(text).toBeHidden();
      await expect(back).toHaveAccessibleName(/文字描述/);
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');
      saved = await onDisk();
      expect(saved.garments[0]!.views.back).toMatchObject({ source: 'text_only', assetId: null, textDescription: '后领低于前领，背面无印花。' });
      expect(saved.assets[hash(images[5]!)]).toBeDefined();
      const warning = await page.evaluate(async (id) => {
        const { api } = window as unknown as { api: GarmentStudioApi };
        return (await api.generation.readiness(id)).angles.side.warnings.map(({ code }) => code);
      }, id);
      expect(warning).toContain('MIRROR_ASYMMETRIC');
      await capture(page, info, 'before-restart.png');
    } finally {
      await app.close();
    }

    const restarted = await fixture.launch();
    try {
      const page = await restarted.firstWindow();
      await expect(projectButton(page)).toHaveText(name);
      await expect(slot(page, 'garment:g1:view:back')).toHaveAccessibleName(/文字描述/);
      await expect(matrix(page).getByText('已镜像', { exact: true })).toBeVisible();
      await expect(matrix(page).getByText('朝左', { exact: true })).toBeVisible();
      const reopened = await page.evaluate(async (id) => {
        const { api } = window as unknown as { api: GarmentStudioApi };
        return await api.projects.open(id);
      }, saved.id);
      expect(reopened).toEqual(saved);
      await capture(page, info, 'after-restart.png');
      const { id, outfitType, model, garments, assets } = reopened;
      await writeFile(evidencePath(info, 'project.example.json'), JSON.stringify({
        id, outfitType, model: { views: model.views },
        garments: garments.map(({ id, views, aux, details }) => ({ id, views, aux, details })), assets,
      }, null, 2) + '\n');

      const onDisk = () => readProject(fixture.dataDir, id);
      const menu = page.getByRole('menu', { name: '素材操作' });
      await slot(page, 'model:view:front').press('Shift+F10');
      await menu.getByRole('menuitem', { name: '替换', exact: true }).click();
      await expect.poll(async () => (await onDisk()).model.views.front.assetId).toBe(hash(fixture.pickedImage));
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');

      await slot(page, 'model:view:side').click({ button: 'right' });
      await menu.getByRole('menuitem', { name: '设为辅助参考' }).click();
      await expect.poll(async () => (await onDisk()).model.views.side.source).toBe('empty');
      expect((await onDisk()).garments[0]!.aux.map(({ assetId }) => assetId)).toContain(saved.model.views.side.assetId);
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');

      await slot(page, 'garment:g1:view:side').click({ button: 'right' });
      await menu.getByRole('menuitem', { name: '设为背面' }).click();
      await expect.poll(async () => (await onDisk()).garments[0]!.views.side.source).toBe('empty');
      expect((await onDisk()).garments[0]!.views.back).toMatchObject({
        source: 'original', assetId: saved.garments[0]!.views.side.assetId, mirrored: true,
      });
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');
      await slot(page, 'garment:g1:view:back').click({ button: 'right' });
      await menu.getByRole('menuitem', { name: '设为特写' }).click();
      await expect.poll(async () => (await onDisk()).garments[0]!.views.back.source).toBe('empty');
      expect((await onDisk()).garments[0]!.details[0]).toMatchObject({
        assetId: saved.garments[0]!.views.side.assetId, useIn: [],
      });
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');

      await page.reload();
      await expect(projectButton(page)).toHaveText(name);
      await expect(matrix(page).locator('[aria-pressed="true"]')).toHaveCount(0);
      await page.keyboard.press('Control+v');
      await expect.poll(async () => (await onDisk()).model.views.side.assetId).toBe(hash(fixture.clipboardImage));
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');
      await slot(page, 'model:view:side').click({ button: 'right' });
      await menu.getByRole('menuitem', { name: '清空', exact: true }).click();
      await expect.poll(async () => (await onDisk()).model.views.side.source).toBe('empty');
      expect((await onDisk()).assets[hash(fixture.clipboardImage)]).toBeDefined();
      await expect(matrix(page)).toHaveAttribute('aria-busy', 'false');

      await projectButton(page).click();
      await page.getByRole('button', { name: '复制当前任务' }).click();
      const copy = page.getByRole('dialog', { name: '复制当前任务' });
      await expect(copy.getByLabel('模特底图')).toBeChecked();
      for (const label of ['服装参考', '提示词', '输出设置']) await expect(copy.getByLabel(label)).not.toBeChecked();
      await copy.getByRole('button', { name: '取消' }).click();
      await page.getByRole('button', { name: '双件', exact: true }).click();
      await expect(matrix(page).getByText('服装 B · 裤装')).toBeVisible();
      await page.getByRole('button', { name: '单件', exact: true }).click();
      const confirm = page.getByRole('dialog', { name: '切换为单件' });
      await expect(confirm.getByText(/移除服装 B/)).toBeVisible();
      await confirm.getByRole('button', { name: '切换为单件' }).click();
      await expect(matrix(page).getByText('服装 B · 裤装')).toHaveCount(0);
    } finally {
      await restarted.close();
    }
  } finally {
    await fixture.close();
  }
});

test('真实模式仍能打开正常任务，从顶栏恢复损坏任务并保留损坏文件', async ({}, info) => {
  const fixture = await isolatedApp();
  try {
    const seed = await fixture.launch();
    let affected: Project;
    try {
      const page = await seed.firstWindow();
      await expect(page.getByRole('heading', { name: '暂无任务' })).toBeVisible();
      affected = await page.evaluate(async () => {
        const { api } = window as unknown as { api: GarmentStudioApi };
        await api.projects.create({ name: '正常任务', outfitType: 'top' });
        return api.projects.create({ name: '待恢复任务', outfitType: 'top' });
      });
    } finally {
      await seed.close();
    }
    const directory = join(fixture.dataDir, 'projects', affected.id);
    const projectJson = join(directory, 'project.json');
    const damagedContent = '{"name":';
    await writeFile(projectJson + '.bak', JSON.stringify(affected));
    await writeFile(projectJson, damagedContent);

    const app = await fixture.launch();
    try {
      const page = await app.firstWindow();
      await expect(projectButton(page)).toHaveText('正常任务');
      await projectButton(page).click();
      await expect(page.getByTestId('project-count')).toHaveText('1');
      await expect(page.getByText('无法读取的任务（1）')).toBeVisible();
      await expect(page.getByText('待恢复任务', { exact: true })).toBeVisible();
      await expect(page.getByText('project.json 无法解析或校验')).toBeVisible();
      await capture(page, info, 'damaged-project.png');
      await page.getByRole('button', { name: '移到回收站' }).click();
      const confirm = page.getByRole('dialog', { name: '将损坏任务移到回收站' });
      await expect(confirm.getByText(/待恢复任务/)).toBeVisible();
      await confirm.getByRole('button', { name: '取消' }).click();
      expect(await readFile(projectJson, 'utf8')).toBe(damagedContent);

      await projectButton(page).click();
      await page.getByRole('button', { name: '从备份恢复' }).click();
      await expect(projectButton(page)).toHaveText('待恢复任务');
      await expect(page.getByText('任务已从备份恢复', { exact: true })).toBeVisible();
      await projectButton(page).click();
      await expect(page.getByTestId('project-count')).toHaveText('2');
      await expect(page.getByText('无法读取的任务（1）')).toHaveCount(0);
      await capture(page, info, 'restored-project.png');
      expect(await readProject(fixture.dataDir, affected.id)).toEqual(affected);
      const archive = (await readdir(directory)).find((file) => /^project\.json\.corrupt-\d{14}$/.test(file));
      expect(archive).toBeDefined();
      expect(await readFile(join(directory, archive!), 'utf8')).toBe(damagedContent);
    } finally {
      await app.close();
    }
  } finally {
    await fixture.close();
  }
});
