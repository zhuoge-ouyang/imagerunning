import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startMockComfy, type MockComfy } from '../../mock-comfy/server.mjs';
import { defaultSettings } from '../../src/main/settings/pure';

const state = vi.hoisted(() => ({
  settings: vi.fn(),
  systemCommand: vi.fn(),
  managedPid: vi.fn<() => number | null>(),
  taskkill: vi.fn(),
  broadcast: vi.fn(),
}));
vi.mock('../../src/main/settings', () => ({ getSettings: state.settings }));
vi.mock('../../src/main/ipc/events', () => ({ broadcast: state.broadcast }));
vi.mock('../../src/main/comfy/process', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/main/comfy/process')>(),
  systemCommand: state.systemCommand,
  managedPid: state.managedPid,
  taskkill: state.taskkill,
}));

import { gpuRelease, gpuScan } from '../../src/main/comfy';
import { releaseOccupant } from '../../src/main/comfy/gpu';

let dir: string;
let mock: MockComfy;

function simulateGpu(pid: number, failures: string[] = []) {
  state.systemCommand.mockImplementation(async (program: string) => {
    if (program === 'nvidia-smi.exe') {
      if (failures.includes(program)) throw new Error('Failed to initialize NVML: Unknown Error');
      return pid + ', python.exe, 1500\n';
    }
    if (program === 'netstat.exe') {
      if (failures.includes(program)) throw new Error('netstat 执行失败');
      return '  TCP  127.0.0.1:' + mock.port + '  0.0.0.0:0  LISTENING  ' + pid + '\n';
    }
    throw new Error('Unexpected command ' + program);
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  state.managedPid.mockReturnValue(null);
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
    id: 'port:' + mock.port, kind: 'comfyui', port: mock.port, pid: 4242, canFree: true, vramUsedMB: 1500,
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

it('nvidia-smi 失败时保留端口占用，显存数值未知', async () => {
  simulateGpu(4242, ['nvidia-smi.exe']);
  const scan = await gpuScan();
  expect(scan.occupants).toEqual([expect.objectContaining({
    id: 'port:' + mock.port, pid: 4242, vramUsedMB: null, canFree: true,
  })]);
});

it('netstat 失败时保留占用信息并禁用关闭，仍可对 ComfyUI 调用 /free', async () => {
  simulateGpu(4242, ['netstat.exe']);
  const scan = await gpuScan();
  expect(scan.occupants).toEqual([
    expect.objectContaining({ id: 'port:' + mock.port, pid: null, vramUsedMB: null, canFree: true }),
    expect.objectContaining({ id: 'pid:4242', pid: null, vramUsedMB: 1500, canFree: false }),
  ]);
  for (const { id } of scan.occupants) {
    await expect(gpuRelease(id, 'close', true)).rejects.toMatchObject({ appError: { code: 'GPU_RELEASE_FAILED' } });
  }
  await gpuRelease(scan.occupants[0].id, 'free', true);
  expect(await (await fetch(mock.url + '/__mock/state')).json()).toMatchObject({ counters: { frees: 1 } });
  expect(state.taskkill).not.toHaveBeenCalled();
});

it('两条命令都失败时仍返回可达的 ComfyUI', async () => {
  simulateGpu(4242, ['nvidia-smi.exe', 'netstat.exe']);
  await expect(gpuScan()).resolves.toMatchObject({
    occupants: [expect.objectContaining({ id: 'port:' + mock.port, pid: null, vramUsedMB: null, canFree: true })],
    device: { vramTotalMB: 12282 },
  });
});

it('两条命令都失败且监测端口不可达时报告 GPU_SCAN_FAILED', async () => {
  simulateGpu(4242, ['nvidia-smi.exe', 'netstat.exe']);
  const settings = await state.settings();
  settings.gpu.watchPorts = [1];
  await expect(gpuScan()).rejects.toMatchObject({
    appError: {
      code: 'GPU_SCAN_FAILED',
      detail: expect.stringMatching(/nvidia-smi.*NVML[\s\S]*netstat[\s\S]*监测端口未检测到 ComfyUI/),
    },
  });
  expect(state.broadcast).not.toHaveBeenCalled();
});

it('关闭前校验确认、占用者和操作，随后将已核实的 PID 交给 taskkill', async () => {
  const scan = await gpuScan();
  const { id } = scan.occupants[0];
  await expect(gpuRelease(id, 'close', false as true)).rejects.toMatchObject({
    appError: { code: 'GPU_RELEASE_NOT_CONFIRMED' },
  });
  await expect(gpuRelease('pid:1234', 'close', true)).rejects.toMatchObject({
    appError: { code: 'GPU_RELEASE_FAILED' },
  });
  await expect(gpuRelease(id, 'invalid' as 'close', true)).rejects.toMatchObject({
    appError: { code: 'GPU_RELEASE_FAILED' },
  });
  expect(state.taskkill).not.toHaveBeenCalled();
  await gpuRelease(id, 'close', true);
  expect(state.taskkill).toHaveBeenCalledExactlyOnceWith(4242);
});

it.each(['工作台自身', '工作台启动的 ComfyUI'])('既不列出也拒绝关闭%s', async (target) => {
  const pid = target === '工作台自身' ? process.pid : 4343;
  if (target === '工作台启动的 ComfyUI') state.managedPid.mockReturnValue(pid);
  const scan = await gpuScan();
  simulateGpu(pid);
  const occupant = { ...scan.occupants[0], pid };
  await expect(gpuScan()).resolves.toMatchObject({ occupants: [] });
  await expect(releaseOccupant(occupant, 'close')).rejects.toMatchObject({
    appError: { code: 'GPU_RELEASE_FAILED' },
  });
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
