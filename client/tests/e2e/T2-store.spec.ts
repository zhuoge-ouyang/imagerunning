import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Page, type TestInfo } from '@playwright/test';
import sharp from 'sharp';
import type { GarmentStudioApi } from '../../src/shared/ipc';

const CLIENT_DIR = resolve(__dirname, '..', '..');
const EVIDENCE_DIR = resolve(CLIENT_DIR, '..', 'evidence', 'T2');
/** 只有 UPDATE_EVIDENCE=1 时才改写 evidence/T2，平时写到 Playwright 的输出目录，避免每次运行弄脏工作区 */
const UPDATE_EVIDENCE = process.env['UPDATE_EVIDENCE'] === '1';
const evidencePath = (testInfo: TestInfo, name: string) =>
  UPDATE_EVIDENCE ? join(EVIDENCE_DIR, name) : testInfo.outputPath(name);

/** T1 界面把任务列表放在「切换任务」弹层里：打开弹层核对数量（及任务名），再用 Esc 关闭 */
const switcher = (target: Page) => target.getByRole('button', { name: '切换任务' });
async function expectProjectCount(target: Page, count: number, name?: string) {
  await switcher(target).click();
  await expect(target.getByTestId('project-count')).toHaveText(String(count));
  if (name) await expect(target.getByRole('button', { name: new RegExp(name) })).toBeVisible();
  await target.keyboard.press('Escape');
  await expect(target.getByTestId('project-count')).toHaveCount(0);
}

test('真实模式导入、分配、编辑，退出后重开状态一致', async ({}, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'garment-studio-t2-e2e-'));
  const env: NodeJS.ProcessEnv = { ...process.env, STUDIO_DATA_DIR: root };
  delete env['STUDIO_DEMO'];
  const launch = () => electron.launch({ args: [CLIENT_DIR], env: env as Record<string, string> });
  const createPng = (background: string) => sharp({
    create: { width: 800, height: 900, channels: 3, background },
  }).png().toBuffer();

  try {
    const first = await launch();
    const page = await first.firstWindow();
    if (UPDATE_EVIDENCE) await mkdir(EVIDENCE_DIR, { recursive: true });
    let saved;
    try {
      await expect(page).toHaveTitle('服装换装工作台');
      await expectProjectCount(page, 0);
      const [model, garment] = await Promise.all([createPng('#a6afba'), createPng('#6985a3')]);
      saved = await page.evaluate(async (images) => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        const created = await api.projects.create({ name: 'T2 重启验收', outfitType: 'top' });
        const id = created.id;
        const model = (await api.assets.importBytes(id, new Uint8Array(images.model), 'model.png')).assets[0]!;
        const garment = (await api.assets.importBytes(id, new Uint8Array(images.garment), 'garment.png')).assets[0]!;
        const received: string[] = [];
        const offProject = api.on('project:changed', ({ project }) => {
          if (project.id === id) received.push(project.prompt.common);
        });
        const listEvents: string[][] = [];
        const offList = api.on('projects:listChanged', ({ projects }) => listEvents.push(projects.map(({ id }) => id)));
        try {
          await Promise.all([
            api.edit.apply(id, { type: 'assignSlot', angle: 'front', target: { type: 'model' }, assetId: model.id }),
            api.edit.apply(id, {
              type: 'assignSlot', angle: 'front', target: { type: 'garment', garmentId: 'g1' }, assetId: garment.id,
            }),
            api.edit.apply(id, { type: 'setPrompt', common: '保留背景' }),
          ]);
        } finally {
          offProject();
          offList();
        }
        return { project: await api.projects.open(id), list: await api.projects.list(), received, listEvents };
      }, { model: [...model], garment: [...garment] });
      expect(saved.project.model.views.front.assetId).toBeTruthy();
      expect(saved.project.garments[0]!.views.front.assetId).toBeTruthy();
      expect(saved.project.prompt.common).toBe('保留背景');
      expect(saved.received).toContain('保留背景');
      expect(saved.listEvents).toContainEqual([saved.project.id]);
      await expectProjectCount(page, 1, 'T2 重启验收');
      await page.reload();
      await expect(switcher(page)).toHaveText('T2 重启验收');
      await expect.poll(() => page.getByTestId('demo-thumb')
        .evaluate((element) => (element as unknown as { naturalHeight: number }).naturalHeight)).toBe(320);
      await page.screenshot({ path: evidencePath(testInfo, 'before-restart.png') });
    } finally {
      await first.close();
    }

    const second = await launch();
    try {
      const reopened = await second.firstWindow();
      await expect(switcher(reopened)).toHaveText('T2 重启验收');
      await expectProjectCount(reopened, 1, 'T2 重启验收');
      const thumb = reopened.getByTestId('demo-thumb');
      await expect.poll(() => thumb.evaluate((element) => (element as unknown as { naturalHeight: number }).naturalHeight))
        .toBe(320);
      const actual = await reopened.evaluate(async (id) => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        return {
          list: await api.projects.list(),
          project: await api.projects.open(id),
          lastProjectId: (await api.settings.get()).ui.lastProjectId,
          demo: (await api.app.info()).demo,
        };
      }, saved.project.id);
      expect(actual).toEqual({ list: saved.list, project: saved.project, lastProjectId: saved.project.id, demo: false });
      await reopened.screenshot({ path: evidencePath(testInfo, 'after-restart.png') });

      const file = join(root, 'projects', saved.project.id, 'project.json');
      const project: typeof saved.project = JSON.parse(await readFile(file, 'utf8'));
      expect(project).toEqual(saved.project);
      const { id, name, outfitType, model, garments, prompt, assets } = project;
      await writeFile(evidencePath(testInfo, 'project.example.json'), JSON.stringify({
        id, name, outfitType,
        model: { front: model.views.front },
        garments: garments.map((item) => ({ id: item.id, front: item.views.front })),
        prompt: { common: prompt.common }, assets,
      }, null, 2) + '\n');
    } finally {
      await second.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
