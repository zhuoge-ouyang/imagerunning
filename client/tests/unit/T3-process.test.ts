import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { startMockComfy, type MockComfy } from '../../mock-comfy/server.mjs';
import { defaultSettings } from '../../src/main/settings/pure';
import { ensureService, launchArgs, managedPid, readLogTail } from '../../src/main/comfy/process';

let dir: string;
let mock: MockComfy;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'T3-process-'));
  mock = await startMockComfy({ port: 0, dir: join(dir, 'mock') });
});
afterEach(async () => {
  await mock.close();
  await rm(dir, { recursive: true });
});

it('启动参数明确禁用自动开浏览器，剔除自动启动项并保留原有禁用项', () => {
  expect(launchArgs(['--port', '8189', '--auto-launch', '--auto-launch=yes']))
    .toEqual(['--port', '8189', '--disable-auto-launch']);
  expect(launchArgs(['--disable-auto-launch'])).toEqual(['--disable-auto-launch']);
});

it('复用监听端口上的 ComfyUI，安装路径为空时也无需创建进程', async () => {
  const { comfy } = defaultSettings({ dataDir: dir, comfyInstallDir: '' });
  comfy.url = mock.url;
  await ensureService(comfy, dir);
  expect(managedPid()).toBeNull();
});

it('返回日志最后 N 行，能读取启动失败附带的日志', async () => {
  const logs = join(dir, 'logs');
  await mkdir(logs);
  await writeFile(join(logs, 'comfy-20261114.log'), '旧日志\n');
  await writeFile(join(logs, 'comfy-20261115.log'), '加载模型\r\n启动失败\r\n');
  expect(await readLogTail(dir, 1)).toBe('启动失败');
  expect(await readLogTail(dir, 2)).toBe('加载模型\n启动失败');
  const { comfy } = defaultSettings({ dataDir: dir, comfyInstallDir: '' });
  comfy.url = 'invalid-address';
  await expect(ensureService(comfy, dir)).rejects.toMatchObject({
    appError: { code: 'COMFY_START_FAILED', detail: expect.stringContaining('启动失败') },
  });
});
