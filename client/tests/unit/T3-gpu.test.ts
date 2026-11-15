import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startMockComfy, type MockComfy } from '../../mock-comfy/server.mjs';
import { defaultSettings } from '../../src/main/settings/pure';

const state = vi.hoisted(() => ({
  settings: vi.fn(),
  systemCommand: vi.fn(),
  taskkill: vi.fn(),
  broadcast: vi.fn(),
}));
vi.mock('../../src/main/settings', () => ({ getSettings: state.settings }));
vi.mock('../../src/main/ipc/events', () => ({ broadcast: state.broadcast }));
vi.mock('../../src/main/comfy/process', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/main/comfy/process')>(),
  systemCommand: state.systemCommand,
  taskkill: state.taskkill,
}));

import { gpuRelease, gpuScan } from '../../src/main/comfy';

let dir: string;
let mock: MockComfy;

function simulateGpu(pid: number) {
  state.systemCommand.mockImplementation(async (program: string) => {
    if (program === 'nvidia-smi.exe') return pid + ', python.exe, [N/A]\n';
    if (program === 'netstat.exe') return '  TCP  127.0.0.1:' + mock.port + '  0.0.0.0:0  LISTENING  ' + pid + '\n';
    throw new Error('Unexpected command ' + program);
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), 'T3-gpu-'));
  mock = await startMockComfy({ port: 0, dir });
  const settings = defaultSettings({ dataDir: dir, comfyInstallDir: '' });
  settings.comfy.url = 'http://127.0.0.1:1';
  settings.gpu.watchPorts = [mock.port];
  state.settings.mockResolvedValue(settings);
  simulateGpu(4242);
});

afterEach(async () => {
  await mock.close();
  await rm(dir, { recursive: true });
});

it('扫描合并 PID 和监听端口，确认后只调用 /free', async () => {
  const scan = await gpuScan();
  expect(scan.occupants).toEqual([expect.objectContaining({
    id: 'port:' + mock.port, kind: 'comfyui', port: mock.port, pid: 4242, canFree: true, vramUsedMB: null,
  })]);
  expect(state.broadcast).toHaveBeenCalledWith('gpu:occupied', scan);
  await expect(gpuRelease(scan.occupants[0].id, 'free', false as true)).rejects.toMatchObject({
    appError: { code: 'GPU_RELEASE_NOT_CONFIRMED' },
  });
  await gpuRelease(scan.occupants[0].id, 'free', true);
  const info = await (await fetch(mock.url + '/__mock/state')).json();
  expect(info).toMatchObject({ counters: { frees: 1 } });
  expect(state.taskkill).not.toHaveBeenCalled();
});

it('确认后的 PID 发生变化时拒绝关闭', async () => {
  const scan = await gpuScan();
  simulateGpu(4343);
  await expect(gpuRelease(scan.occupants[0].id, 'close', true)).rejects.toMatchObject({
    appError: { code: 'GPU_RELEASE_FAILED' },
  });
  expect(state.taskkill).not.toHaveBeenCalled();
});

it('已配置的 ComfyUI 即使由用户启动，也不会被列为可释放的其他进程', async () => {
  const settings = await state.settings();
  settings.comfy.url = mock.url;
  await expect(gpuScan()).resolves.toMatchObject({ occupants: [], device: { vramTotalMB: 12282 } });
  expect(state.broadcast).not.toHaveBeenCalled();
});
