import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type Page, type TestInfo } from '@playwright/test';
import sharp from 'sharp';
import { startMockComfy } from '../../mock-comfy/server.mjs';
import type { GarmentStudioApi } from '../../src/shared/ipc';

const CLIENT_DIR = fileURLToPath(new URL('../..', import.meta.url));
const EVIDENCE_DIR = join(CLIENT_DIR, '..', 'evidence', 'T3');
const UPDATE_EVIDENCE = process.env.UPDATE_EVIDENCE === '1';

async function capture(page: Page, testInfo: TestInfo, name: string) {
  if (UPDATE_EVIDENCE) await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: UPDATE_EVIDENCE ? join(EVIDENCE_DIR, name) : testInfo.outputPath(name) });
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'T3-ui-'));
  const appDir = join(root, 'app');
  const userData = join(appDir, '.dev-userdata');
  const dataDir = join(root, 'data');
  await cp(join(CLIENT_DIR, 'out'), join(appDir, 'out'), { recursive: true });
  await mkdir(userData);
  await symlink(join(CLIENT_DIR, 'node_modules'), join(appDir, 'node_modules'), 'junction');
  const manifest = JSON.parse(await readFile(join(CLIENT_DIR, 'package.json'), 'utf8'));
  await writeFile(join(appDir, 'package.json'), JSON.stringify({ ...manifest, main: './test-main.cjs' }));

  // Keep GPU utility responses inside the test process. Only the randomly bound mock port is reported.
  await writeFile(join(appDir, 'test-main.cjs'), [
    "const cp = require('node:child_process');",
    "const original = require('node:util').promisify(cp.execFile);",
    "globalThis.t3TaskkillCalls = [];",
    "cp.execFile[require('node:util').promisify.custom] = async (command, ...args) => {",
    "  if (command === 'taskkill.exe') {",
    "    globalThis.t3TaskkillCalls.push(args[0]);",
    "    return { stdout: '', stderr: '' };",
    "  }",
    "  if (command === 'netstat.exe' && process.env.T3_NETSTAT_FAILS === '1') throw new Error('netstat unavailable');",
    "  if (command === 'nvidia-smi.exe') return { stdout: '4242, python.exe, 1500\\n', stderr: '' };",
    "  if (command === 'netstat.exe') return { stdout: 'TCP 127.0.0.1:' + process.env.T3_MOCK_WATCH_PORT + ' 0.0.0.0:0 LISTENING 4242\\n', stderr: '' };",
    "  return original(command, ...args);",
    '};',
    "require('./out/main/index.js');",
  ].join('\n'));
  const mock = await startMockComfy({ port: 0, dir: join(root, 'comfy'), durationMs: 1500 });
  const external = await startMockComfy({ port: 0, dir: join(root, 'external') });
  const config = async (checkOnStartup: boolean) => {
    await writeFile(join(userData, 'config.json'), JSON.stringify({
      dataDir,
      imageGen: { engine: 'comfy' },
      comfy: { url: mock.url, autoStart: false },
      gpu: { checkOnStartup, watchPorts: [external.port] },
    }));
  };
  const launch = (netstatFails = false) => electron.launch({
    args: [appDir],
    env: {
      ...(process.env as Record<string, string>), STUDIO_DEMO: '0', STUDIO_DATA_DIR: dataDir,
      T3_MOCK_WATCH_PORT: String(external.port), T3_NETSTAT_FAILS: netstatFails ? '1' : '0',
    },
  });
  return {
    mock, external, config, launch,
    close: async () => {
      await Promise.all([mock.close(), external.close()]);
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function configure(url: string, fail: 'node_missing' | 'exec_error') {
  const response = await fetch(url + '/__mock/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fail }),
  });
  expect(response.ok).toBe(true);
}

test('真实模式保存连接设置，生成待审核结果，再显示执行失败的原因和恢复动作', async ({}, testInfo) => {
  const fixture = await setup();
  try {
    await fixture.config(false);
    await configure(fixture.external.url, 'node_missing');
    const app = await fixture.launch();
    try {
      const page = await app.firstWindow();
      await expect(page.getByTitle('ComfyUI · 已连接')).toBeVisible();
      await page.getByRole('button', { name: '全局设置' }).click();
      const settings = page.getByRole('dialog', { name: '全局设置' });
      await settings.getByLabel('服务地址').fill(fixture.external.url);
      await settings.getByRole('button', { name: '保存设置' }).click();
      await expect(settings.getByText('连接异常', { exact: true })).toBeVisible();
      await settings.getByText('连接检查', { exact: true }).click();
      await expect(settings.getByText('ComfyUI 缺少本软件需要的节点。')).toBeVisible();
      await settings.getByLabel('服务地址').fill(fixture.mock.url);
      await settings.getByRole('button', { name: '保存设置' }).click();
      await expect(settings.getByText('已连接', { exact: true })).toBeVisible();
      await capture(page, testInfo, 'T3R-settings.png');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '关闭提示' }).click();

      const model = await readFile(join(CLIENT_DIR, 'resources', 'demo', 'model-front.jpg'));
      const garment = await sharp({ create: { width: 768, height: 800, channels: 3, background: '#5b7090' } }).png().toBuffer();
      const projectId = await page.evaluate(async (images) => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        const { id } = await api.projects.create({ name: 'T3 真实模式模拟验收', outfitType: 'dress' });
        const model = (await api.assets.importBytes(id, new Uint8Array(images.model), 'model.jpg')).assets[0];
        const garment = (await api.assets.importBytes(id, new Uint8Array(images.garment), 'dress.png')).assets[0];
        await api.edit.apply(id, { type: 'assignSlot', angle: 'front', target: { type: 'model' }, assetId: model.id });
        await api.edit.apply(id, { type: 'assignSlot', angle: 'front', target: { type: 'garment', garmentId: 'g1' }, assetId: garment.id });
        await api.edit.apply(id, { type: 'setOutput', patch: { candidates: 1 } });
        return id;
      }, { model: [...model], garment: [...garment] });
      await page.getByRole('button', { name: '切换任务' }).click();
      await page.getByRole('button', { name: /T3 真实模式模拟验收/ }).click();
      const front = page.getByTestId('card-front');
      const generate = page.getByRole('button', { name: /生成已就绪/ });
      await generate.click();
      await page.mouse.move(20, 20);
      await expect(front.getByRole('progressbar')).toBeVisible();
      await capture(page, testInfo, 'T3R-progress.png');
      await expect(front.getByText('待审核', { exact: true })).toBeVisible();
      const result = page.getByTestId('result-front');
      await expect.poll(() => result.evaluate((image) => (image as unknown as { naturalWidth: number }).naturalWidth))
        .toBeGreaterThan(0);
      await capture(page, testInfo, 'T3R-pending.png');

      // A different seed invalidates the cached sampler, so this attempt reaches the failing node.
      await page.evaluate(async (id) => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        await api.edit.apply(id, { type: 'setOutput', patch: { seed: 7142 } });
      }, projectId);
      await configure(fixture.mock.url, 'exec_error');
      await front.getByRole('button', { name: '重做此图' }).click();
      const error = page.getByRole('alert').filter({ hasText: '生成过程中 ComfyUI 报错。' });
      await expect(error.getByText('查看技术细节；可以减少参考图数量或降低尺寸后重试。')).toBeVisible();
      await capture(page, testInfo, 'T3R-error.png');
    } finally {
      await app.close();
    }
  } finally {
    await fixture.close();
  }
});

test('真实模式重开后出现显存确认，跳过不释放，确认后仅调用模拟服务的 /free', async ({}, testInfo) => {
  const fixture = await setup();
  try {
    await fixture.config(false);
    const initial = await fixture.launch();
    try {
      const page = await initial.firstWindow();
      await expect(page.getByTitle('ComfyUI · 已连接')).toBeVisible();
      const scan = page.getByRole('dialog', { name: '检测到显存占用' });
      await expect(scan).toHaveCount(0);
      await page.getByRole('button', { name: '全局设置' }).click();
      const settings = page.getByRole('dialog', { name: '全局设置' });
      await settings.getByText('显存', { exact: true }).click();
      await settings.getByRole('checkbox', { name: '启动时检查显存占用' }).check();
      await settings.getByRole('button', { name: '保存设置' }).click();
      await expect.poll(() => page.evaluate(async () => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        return (await api.settings.get()).gpu.checkOnStartup;
      })).toBe(true);
    } finally {
      await initial.close();
    }

    const freeCount = async () => {
      const state = await (await fetch(fixture.external.url + '/__mock/state')).json() as { counters: { frees: number } };
      return state.counters.frees;
    };
    const app = await fixture.launch();
    try {
      const page = await app.firstWindow();
      const gpu = page.getByRole('dialog', { name: '检测到显存占用' });
      await expect(gpu.getByText(new RegExp('端口 ' + fixture.external.port + ' .*4242'))).toBeVisible();
      await gpu.getByRole('checkbox').check();
      await gpu.getByRole('button', { name: '只释放显存' }).click();
      await expect(gpu.getByRole('button', { name: '确认释放所选显存' })).toBeVisible();
      await expect(gpu.getByRole('button', { name: '关闭所选进程' })).toBeEnabled();
      await capture(page, testInfo, 'T3R-gpu-confirm.png');
      await gpu.getByRole('button', { name: '跳过' }).click();
      expect(await freeCount()).toBe(0);

      await page.getByRole('button', { name: '全局设置' }).click();
      const settings = page.getByRole('dialog', { name: '全局设置' });
      await settings.getByText('显存', { exact: true }).click();
      await settings.getByRole('button', { name: '检查显存占用' }).click();
      await gpu.getByRole('checkbox').check();
      await gpu.getByRole('button', { name: '只释放显存' }).click();
      expect(await freeCount()).toBe(0);
      await gpu.getByRole('button', { name: '确认释放所选显存' }).click();
      await expect.poll(freeCount).toBe(1);
    } finally {
      await app.close();
    }
  } finally {
    await fixture.close();
  }
});

test('真实模式关闭前二次确认，并把已选 PID 交给模拟 taskkill', async ({}, testInfo) => {
  const fixture = await setup();
  try {
    await fixture.config(true);
    const app = await fixture.launch();
    try {
      const page = await app.firstWindow();
      const gpu = page.getByRole('dialog', { name: '检测到显存占用' });
      const close = gpu.getByRole('button', { name: '关闭所选进程', exact: true });
      const confirm = gpu.getByRole('button', { name: '确认关闭所选进程' });
      const warning = gpu.getByText('关闭进程会中断该进程正在执行的作业。');
      const checkbox = gpu.getByRole('checkbox');
      const closeCalls = () => app.evaluate(() =>
        (globalThis as unknown as { t3TaskkillCalls: string[][] }).t3TaskkillCalls);

      await expect(close).toBeDisabled();
      await checkbox.check();
      await close.click();
      await expect(confirm).toBeEnabled();
      await expect(warning).toBeVisible();
      expect(await closeCalls()).toEqual([]);
      await checkbox.uncheck();
      await expect(confirm).toHaveCount(0);
      await checkbox.check();
      await close.click();
      await capture(page, testInfo, 'T3c-close-confirm.png');
      await confirm.click();
      await expect.poll(closeCalls).toEqual([['/PID', '4242', '/T', '/F']]);
    } finally {
      await app.close();
    }
  } finally {
    await fixture.close();
  }
});

test('真实模式识别不到 PID 时提示关闭原因并保留释放入口', async ({}, testInfo) => {
  const fixture = await setup();
  try {
    await fixture.config(true);
    const app = await fixture.launch(true);
    try {
      const page = await app.firstWindow();
      const gpu = page.getByRole('dialog', { name: '检测到显存占用' });
      await gpu.getByRole('checkbox', { name: /^ComfyUI/ }).check();
      await expect(gpu.getByText(new RegExp('端口 ' + fixture.external.port + ' · PID 未知'))).toBeVisible();
      await expect(gpu.getByRole('button', { name: '只释放显存' })).toBeEnabled();
      const closeReason = gpu.getByTitle('无法确定所选占用者的 PID，不能关闭进程。');
      await expect(closeReason.getByRole('button', { name: '关闭所选进程' })).toBeDisabled();
      await closeReason.hover();
      await capture(page, testInfo, 'T3c-unknown-pid.png');
    } finally {
      await app.close();
    }
  } finally {
    await fixture.close();
  }
});
