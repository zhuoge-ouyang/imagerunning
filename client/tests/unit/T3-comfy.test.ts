import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODEL_CONFIG } from '@shared/constants';
import { startMockComfy, type MockComfy } from '../../mock-comfy/server.mjs';
import { ComfyClient, executionError } from '../../src/main/comfy/client';
import { inspectConnection } from '../../src/main/comfy/connection';
import { parseComputeProcesses, parseListeningPorts } from '../../src/main/comfy/gpu';

describe('T3 ComfyUI 连接检查', () => {
  let dir: string;
  let mock: MockComfy;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'T3-comfy-'));
    mock = await startMockComfy({ port: 0, dir });
  });
  afterAll(async () => {
    await mock?.close();
    if (dir) await rm(dir, { recursive: true });
  });

  it('从真实 HTTP 响应读取设备、节点和模型，并报告缺失项', async () => {
    const setFault = (fail: string) => fetch(mock.url + '/__mock/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fail }),
    });
    const report = await inspectConnection(mock.url, DEFAULT_MODEL_CONFIG, false);
    expect(report).toMatchObject({
      ok: true, managedByApp: false, comfyVersion: '0.45.0-mock', device: { vramTotalMB: 12282 },
    });
    expect(report.checks.map(({ id }) => id)).toEqual(['service', 'nodes', 'models']);

    await setFault('node_missing');
    expect((await inspectConnection(mock.url, DEFAULT_MODEL_CONFIG, false)).checks[1]).toMatchObject({
      ok: false, detail: expect.stringMatching(/COMFY_NODE_MISSING.*MiniMaxH3ImageConditioning/),
    });
    await setFault('model_missing');
    expect((await inspectConnection(mock.url, DEFAULT_MODEL_CONFIG, false)).checks[2]).toMatchObject({
      ok: false, detail: expect.stringMatching(/COMFY_MODEL_MISSING[\s\S]+shared-models\.yaml/),
    });
  });

  it('区分提交请求的自身超时与外层作业中断', async () => {
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    }));
    try {
      const deadline = new AbortController();
      const first = new ComfyClient(mock.url, 30).submitPrompt({}, 'c', 'p', deadline.signal);
      await expect(first).rejects.toMatchObject({
        appError: { code: 'COMFY_UNREACHABLE', detail: expect.stringContaining('提交超时') },
      });
      const second = new ComfyClient(mock.url, 1000).submitPrompt({}, 'c', 'p', deadline.signal);
      const reason = new Error('candidate deadline');
      deadline.abort(reason);
      await expect(second).rejects.toBe(reason);
    } finally {
      request.mockRestore();
    }
  });

  it('调用 /free 并接受真实接口的空成功响应', async () => {
    const fetchRequest = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 200 }));
    try {
      await new ComfyClient(mock.url).free();
      expect(fetchRequest.mock.calls[0][1]?.body).toBe('{"unload_models":true,"free_memory":true}');
    } finally {
      fetchRequest.mockRestore();
    }
  });

  it('把无效地址映射为服务不可达，单独识别 OOM', async () => {
    const report = await inspectConnection('invalid-url', DEFAULT_MODEL_CONFIG, false);
    expect(report.checks[0]).toMatchObject({ ok: false, detail: expect.stringContaining('COMFY_UNREACHABLE') });
    expect(executionError({ exception_message: 'CUDA Out of memory' }).appError.code).toBe('COMFY_OOM');
    expect(executionError({ exception_message: 'input invalid' }).appError.code).toBe('COMFY_EXECUTION_ERROR');
  });
});

describe('T3 Windows 显存扫描解析', () => {
  it('识别显存数值、[N/A] 和包含逗号的进程路径', () => {
    expect(parseComputeProcesses(' 42, "C:\\a,b\\python.exe", [N/A]\r\n18, Other.exe, 1240\n')).toEqual([
      { pid: 42, name: 'python.exe', vramUsedMB: null }, { pid: 18, name: 'Other.exe', vramUsedMB: 1240 },
    ]);
    expect(parseComputeProcesses('No running processes found')).toEqual([]);
    expect(() => parseComputeProcesses('NVIDIA 驱动错误')).toThrow('nvidia-smi');
  });

  it('合并 IPv4 与 IPv6 监听行并忽略已建立连接和 UDP', () => {
    const netstat = [
      '  TCP    127.0.0.1:8188    0.0.0.0:0    LISTENING   42',
      '  TCP    [::1]:8188        [::]:0       LISTENING   42',
      '  TCP    127.0.0.1:8188    127.0.0.1:43 ESTABLISHED 73',
      '  UDP    0.0.0.0:8189      *:*          50',
    ].join('\r\n');
    expect(parseListeningPorts(netstat)).toEqual(new Map([[8188, new Set([42])]]));
  });
});
