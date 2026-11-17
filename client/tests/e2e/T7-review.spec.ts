/// <reference lib="dom" />
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Page, type TestInfo } from '@playwright/test';
import sharp from 'sharp';
import { ANGLES, refKey } from '../../src/shared/constants';
import type { GarmentStudioApi } from '../../src/shared/ipc';

declare global {
  interface Window { api: GarmentStudioApi }
}

const client = resolve(__dirname, '..', '..');
const evidenceDir = resolve(client, '..', 'evidence', 'T7');
const saveEvidence = process.env.UPDATE_EVIDENCE === '1';
const capturePath = (info: TestInfo, name: string) => saveEvidence ? join(evidenceDir, name) : info.outputPath(name);
const dialogOf = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });

async function capture(page: Page, info: TestInfo, name: string) {
  if (saveEvidence) await mkdir(evidenceDir, { recursive: true });
  await page.screenshot({ path: capturePath(info, name + '.png'), animations: 'disabled' });
}

test('演示模式操作候选、键盘审核、返修备注、历史、一致性参考与对照', async ({}, info) => {
  const app = await electron.launch({
    args: [client],
    env: { ...process.env, STUDIO_DEMO: '1' } as Record<string, string>,
  });
  try {
    const page = await app.firstWindow();
    const front = page.getByTestId('card-front');
    const side = page.getByTestId('card-side');
    const toggle = side.getByRole('switch', { name: '加入已通过的正面成片' });
    await expect(front.getByText('待审核', { exact: true })).toBeVisible();
    await expect(toggle).toBeDisabled();
    await expect(toggle).not.toBeChecked();
    await capture(page, info, 'cards-initial');

    const initial = await page.evaluate(async () => {
      const summary = (await window.api.projects.list()).find(({ name }) => name === '白蓝连衣裙（演示）')!;
      return window.api.projects.open(summary.id);
    });
    const unrelated = { op: 'exclude', key: refKey.garmentView('g1', 'front') } as const;
    await page.evaluate(async ({ id, unrelated }) => {
      await window.api.edit.apply(id, { type: 'setOutput', patch: { candidates: 2 } });
      await window.api.edit.apply(id, { type: 'setRefOverrides', angle: 'side', overrides: [unrelated] });
    }, { id: initial.id, unrelated });
    await expect(front.getByRole('button', { name: '重做此图' })).toBeEnabled();
    await front.getByRole('button', { name: '选中正面' }).click();
    await page.keyboard.press('r');
    await expect(front.getByRole('progressbar')).toBeVisible();
    await expect(front.getByRole('button', { name: '取消', exact: true })).toBeVisible();
    await capture(page, info, 'cards-generating');
    const candidate = front.getByRole('button', { name: '候选 2', exact: true });
    await expect(candidate).toBeVisible({ timeout: 15_000 });
    await candidate.click();
    await expect(candidate).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('a');
    await expect(front.getByText('已通过', { exact: true })).toBeVisible();
    await expect(toggle).toBeEnabled();

    await side.getByRole('button', { name: '需返修', exact: true }).click();
    const repair = dialogOf(page, '侧面 · 标记需返修');
    const note = repair.getByRole('textbox', { name: /返修备注/ });
    await note.fill('腰线偏高，检查侧面色差');
    await note.press('a');
    await note.press('r');
    await expect(repair).toBeVisible();
    await expect(note).toHaveValue('腰线偏高，检查侧面色差ar');
    await note.fill('腰线偏高，检查侧面色差');
    await repair.getByRole('button', { name: '标记需返修', exact: true }).click();
    await expect(side.getByText('腰线偏高，检查侧面色差')).toBeVisible();
    await expect(side.getByText('含推断')).toBeVisible();

    await toggle.click();
    await expect(toggle).toBeChecked();
    const overrides = () => page.evaluate(async (id) => (await window.api.projects.open(id)).angles.side.refOverrides, initial.id);
    await expect.poll(overrides).toEqual([unrelated, { op: 'include', key: 'result:front' }]);
    await toggle.click();
    await expect.poll(overrides).toEqual([unrelated]);
    await toggle.click();
    await expect(toggle).toBeChecked();
    await capture(page, info, 'cards-consistency-enabled');

    await front.getByRole('button', { name: '正面版本历史' }).click();
    const history = dialogOf(page, '正面版本历史');
    await expect(history.getByRole('listitem')).toHaveCount(3);
    await expect(history.getByRole('button').filter({ hasText: '当前选中' })).toHaveAttribute('aria-pressed', 'true');
    await expect(history.getByText(/种子.*秒/)).toHaveCount(3);
    await capture(page, info, 'version-history');
    await history.getByRole('button').filter({ hasText: /候选 1/ }).last().click();
    await expect(history).toBeHidden();
    await expect(front.getByText('待审核', { exact: true })).toBeVisible();
    await expect(toggle).toBeDisabled();
    await expect(toggle).toBeChecked();
    await expect(side.getByText('正面未通过，暂不生效')).toBeVisible();
    await capture(page, info, 'cards-consistency-paused');

    await front.getByRole('button', { name: '选中正面' }).click();
    await page.keyboard.press('Space');
    const compare = dialogOf(page, '全屏对照');
    const panes = compare.getByTestId('comparison-pane');
    await expect(panes).toHaveCount(3);
    await compare.getByRole('button', { name: '4 栏', exact: true }).click();
    await expect(panes).toHaveCount(4);
    await compare.getByRole('button', { name: '第 4 栏内容' }).click();
    await compare.getByRole('button', { name: '模特底图', exact: true }).click();
    await expect(panes.last().getByRole('img', { name: '模特底图' })).toBeVisible();
    await compare.getByRole('button', { name: '3 栏', exact: true }).click();
    await compare.getByRole('button', { name: '放大', exact: true }).click();
    await expect(panes.nth(1)).toHaveAttribute('data-zoom', '1.25');
    const frame = (await panes.first().boundingBox())!;
    await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);
    await page.mouse.down();
    await page.mouse.move(frame.x + frame.width / 2 + 38, frame.y + frame.height / 2 + 29);
    await page.mouse.up();
    await expect(panes.nth(1)).toHaveAttribute('data-pan-x', '38');
    await expect(panes.nth(2)).toHaveAttribute('data-pan-y', '29');

    await compare.getByRole('button', { name: '审核清单' }).click();
    const garment = compare.getByRole('checkbox', { name: /服装还原/ });
    await garment.click();
    await expect(garment).toBeChecked();
    await expect.poll(() => page.evaluate(async (id) =>
      (await window.api.projects.open(id)).angles.front.checklist.garment, initial.id)).toBe(true);
    await capture(page, info, 'comparison-synced');
    await compare.getByRole('button', { name: '同步缩放与平移' }).click();
    await panes.first().press('+');
    await expect(panes.first()).toHaveAttribute('data-zoom', '1.56');
    await expect(panes.nth(1)).toHaveAttribute('data-zoom', '1.25');
    await compare.getByRole('button', { name: '2 栏', exact: true }).click();
    await expect(panes).toHaveCount(2);

    await compare.getByRole('button', { name: '滑块对比' }).click();
    const range = compare.getByRole('slider', { name: /分隔位置/ });
    await range.press('End');
    await range.press('ArrowLeft');
    await expect(range).toHaveValue('99');
    const sliderImage = (await compare.getByRole('img', { name: '模特底图', exact: true }).boundingBox())!;
    const y = sliderImage.y + sliderImage.height / 2;
    await page.mouse.move(sliderImage.x + sliderImage.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(sliderImage.x + sliderImage.width * 0.56, y);
    await page.mouse.up();
    await expect.poll(async () => Number(await range.inputValue())).toBeCloseTo(56, 0);
    await capture(page, info, 'comparison-slider');
    await compare.getByRole('button', { name: '滑块对比' }).press('ArrowRight');
    await expect(compare.getByRole('button', { name: '侧面', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: '导出 PNG', exact: true }).click();
    const exportDialog = dialogOf(page, '导出 PNG');
    await expect(exportDialog.getByText('任务目录下的 exports')).toBeVisible();
    await expect(exportDialog.getByRole('checkbox', { name: '正面', exact: true })).not.toBeChecked();
    await expect(exportDialog.getByRole('checkbox', { name: '背面', exact: true })).toBeDisabled();
    await expect(exportDialog.getByRole('button', { name: '导出', exact: true })).toBeDisabled();
  } finally {
    await app.close();
  }
});

test('真实模式与模拟 ComfyUI 完成生成、审核、返修重做及不覆盖导出', async ({}, info) => {
  test.setTimeout(90_000);
  const { startMockComfy } = await import('../../mock-comfy/server.mjs');
  const root = await mkdtemp(join(tmpdir(), 'studio-T7-workflow-'));
  const appDir = join(root, 'app');
  const dataDir = join(root, 'data');
  const exportDir = info.outputPath('exported');
  const mock = await startMockComfy({ port: 0, dir: join(root, 'comfy'), durationMs: 650 });
  try {
    await cp(join(client, 'out'), join(appDir, 'out'), { recursive: true });
    // 临时测试应用复用 T7 本工作树真实安装的依赖；工作树本身的 node_modules 是实体目录。
    await symlink(join(client, 'node_modules'), join(appDir, 'node_modules'), 'junction');
    await mkdir(join(appDir, '.dev-userdata'));
    await writeFile(join(appDir, '.dev-userdata', 'config.json'), JSON.stringify({
      dataDir, comfy: { url: mock.url, autoStart: false }, gpu: { checkOnStartup: false },
    }));
    await writeFile(join(appDir, 'package.json'), JSON.stringify({
      name: 'garment-studio-t7-e2e', version: '0.1.0', main: './out/main/index.js',
    }));
    await mkdir(exportDir, { recursive: true });
    const app = await electron.launch({
      args: [appDir],
      env: { ...process.env, STUDIO_DEMO: '0', STUDIO_DATA_DIR: dataDir } as Record<string, string>,
    });
    try {
      const page = await app.firstWindow();
      await expect(page.getByText('暂无任务', { exact: true })).toBeVisible();
      await app.evaluate(({ dialog }, path) => {
        // 替换原生选择框的返回值，保留真实 IPC、导出器与磁盘。
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, exportDir);
      const inputs = await Promise.all(ANGLES.map(async (angle) => {
        const variant = angle === 'front' ? 'front' : 'side';
        const readPicture = async (name: string) => [...await sharp(join(client, 'resources', 'demo', name))
          .resize({ height: 960 }).png().toBuffer()];
        return { angle, model: await readPicture('model-' + angle + '.jpg'), garment: await readPicture('dress-' + variant + '.jpg') };
      }));
      const name = 'T7 试穿?验收';
      const id = await page.evaluate(async ({ name, inputs }) => {
        const { id } = await window.api.projects.create({ name, outfitType: 'dress' });
        for (const { angle, model, garment } of inputs) {
          const first = (await window.api.assets.importBytes(id, new Uint8Array(model), 'model-' + angle + '.png')).assets[0];
          const second = (await window.api.assets.importBytes(id, new Uint8Array(garment), 'garment-' + angle + '.png')).assets[0];
          await window.api.edit.apply(id, { type: 'assignSlot', angle, assetId: first.id, target: { type: 'model' } });
          await window.api.edit.apply(id, { type: 'assignSlot', angle, assetId: second.id, target: { type: 'garment', garmentId: 'g1' } });
        }
        await window.api.projects.open(id);
        return id;
      }, { name, inputs });
      await page.reload();

      const loadProject = () => page.evaluate((id) => window.api.projects.open(id), id);
      const front = page.getByTestId('card-front');
      const side = page.getByTestId('card-side');
      const back = page.getByTestId('card-back');
      await page.getByRole('button', { name: '生成试穿三视图' }).click();
      for (const card of [front, side, back]) {
        await expect(card.getByRole('button', { name: '候选 2', exact: true })).toBeVisible({ timeout: 25_000 });
      }
      const first = await loadProject();
      expect(Object.values(first.jobs).map(({ resultIds }) => resultIds.length)).toEqual([2, 2, 2]);
      await front.getByRole('button', { name: '候选 2', exact: true }).click();
      await front.getByRole('button', { name: '通过', exact: true }).click();
      const approved = await loadProject();
      const firstFrontJob = Object.values(first.jobs).find(({ spec }) => spec.angle === 'front')!;
      expect(approved.angles.front).toMatchObject({ review: 'approved', selectedResultId: firstFrontJob.resultIds[1] });
      await side.getByRole('button', { name: '需返修', exact: true }).click();
      const repair = dialogOf(page, '侧面 · 标记需返修');
      await repair.getByRole('textbox').fill('对照正面修正色差');
      await repair.getByRole('button', { name: '标记需返修', exact: true }).click();
      await expect(side.getByText('对照正面修正色差')).toBeVisible();
      const frontReference = side.getByRole('switch', { name: '加入已通过的正面成片' });
      await frontReference.click();
      await expect(frontReference).toBeChecked();
      await expect.poll(() => page.evaluate(async (id) =>
        (await window.api.generation.preview(id, 'side')).inputs.some(({ key, role }) =>
          key === 'result:front' && role === 'consistency'), id)).toBe(true);
      await expect(side.getByText('参考已变更', { exact: true })).toBeVisible();
      await expect(side.getByRole('button', { name: '重做此图' })).toBeEnabled();

      // 模拟窗口失去焦点，捕获 HTML5 Notification 调用，避免在测试桌面弹出系统通知。
      await page.evaluate(() => {
        const calls: Array<{ title: string; body?: string }> = [];
        Object.defineProperty(window, '__t7Notifications', { value: calls });
        Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
        Object.defineProperty(window, 'Notification', {
          configurable: true,
          value: class {
            static permission = 'granted';
            constructor(title: string, options: NotificationOptions) { calls.push({ title, body: options.body }); }
          },
        });
      });
      await side.getByRole('button', { name: '选中侧面' }).click();
      await page.keyboard.press('r');
      await expect.poll(async () => Object.values((await loadProject()).jobs)
        .filter((job) => job.spec.angle === 'side' && job.status === 'done').length).toBe(2);
      await expect(side.getByText('待审核', { exact: true })).toBeVisible();
      const redone = await loadProject();
      const redo = Object.values(redone.jobs).find((job) => !first.jobs[job.id])!;
      expect(redo.resultIds).toHaveLength(2);
      expect(redo.spec.inputs).toContainEqual(expect.objectContaining({ key: 'result:front', role: 'consistency' }));
      expect(redone.angles.side.selectedResultId).toBe(redo.resultIds[0]);
      await expect.poll(() => page.evaluate(() => Reflect.get(window, '__t7Notifications'))).toEqual([
        { title: '侧面生成完成', body: name },
      ]);

      await side.getByRole('button', { name: '通过', exact: true }).click();
      await expect(side.getByText('已通过', { exact: true })).toBeVisible();
      await page.evaluate(async (id) => {
        await window.api.edit.apply(id, { type: 'setPrompt', common: '保留背景' });
        await window.api.edit.apply(id, { type: 'setOutput', patch: { width: 768, height: 1280 } });
      }, id);
      await expect(front.getByText('提示词已改', { exact: true })).toBeVisible();
      await expect(front.getByText('设置已改', { exact: true })).toBeVisible();
      await expect(front.getByText('已通过', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '导出 PNG', exact: true }).click();
      const options = dialogOf(page, '导出 PNG');
      await expect(options.getByRole('checkbox', { name: '正面', exact: true })).toBeChecked();
      await expect(options.getByRole('checkbox', { name: '侧面', exact: true })).toBeChecked();
      const backOption = options.getByRole('checkbox', { name: '背面', exact: true });
      await expect(backOption).not.toBeChecked();
      await backOption.check();
      await options.getByRole('checkbox', { name: '同时导出三视图拼板' }).check();
      await options.getByRole('button', { name: '选择目录…', exact: true }).click();
      await expect(options.getByText(exportDir, { exact: true })).toBeVisible();
      await expect(options.getByText(/生成条件已变更/)).toBeVisible();
      await capture(page, info, 'export-options');
      await options.getByRole('button', { name: '导出', exact: true }).click();
      const confirm = dialogOf(page, '确认导出未通过的图片');
      await expect(confirm.getByText(/背面将按当前/)).toBeVisible();
      await capture(page, info, 'export-confirm');
      await confirm.getByRole('button', { name: '仍然导出' }).click();
      const done = dialogOf(page, '导出完成');
      const names = ['正面', '侧面', '背面', '三视图'].map((suffix) => 'T7 试穿_验收_' + suffix + '.png');
      await expect(done.getByRole('listitem')).toHaveText(names);
      expect((await readdir(exportDir)).sort()).toEqual([...names].sort());
      const before = await readFile(join(exportDir, names[0]));
      expect((await sharp(before).metadata()).format).toBe('png');
      await capture(page, info, 'export-complete');

      await done.getByRole('button', { name: '完成', exact: true }).click();
      await page.getByRole('button', { name: '导出 PNG', exact: true }).click();
      await options.getByRole('button', { name: '使用上次目录', exact: true }).click();
      await options.getByRole('button', { name: '导出', exact: true }).click();
      const duplicates = names.slice(0, 2).map((file) => file.replace(/\.png$/, '_2.png'));
      await expect(done.getByRole('listitem')).toHaveText(duplicates);
      await expect(done.getByRole('button', { name: '打开文件夹' })).toBeVisible();
      expect(await readFile(join(exportDir, names[0]))).toEqual(before);
      expect((await loadProject()).exports.map(({ files }) => files.map(({ fileName }) => fileName))).toEqual([names, duplicates]);
      expect(await page.evaluate(async () => (await window.api.settings.get()).export.lastDir)).toBe(exportDir);
      const listing = (await readdir(exportDir)).sort();
      expect(listing).toEqual([...names, ...duplicates].sort());
      await writeFile(capturePath(info, 'export-files.txt'), listing.join('\n') + '\n', 'utf8');
      await capture(page, info, 'export-duplicates');
    } finally {
      await app.close();
    }
  } finally {
    await mock.close();
    await rm(root, { recursive: true, force: true });
  }
});
