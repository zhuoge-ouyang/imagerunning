/**
 * T0 第 4 段单测：模拟 ComfyUI 的完整往返、执行缓存与故障模式。
 * 在随机端口启动，用试跑的 dress-front.json 作为工作流。
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startMockComfy, type MockComfy } from '../../mock-comfy/server.mjs';

type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
type HistoryMessage = [string, Record<string, unknown>];
interface HistoryEntry {
  outputs: Record<string, { images: Array<{ filename: string; subfolder: string; type: string }> }>;
  status: { status_str: string; completed: boolean; messages: HistoryMessage[] };
}
interface WsMessage {
  type: string;
  data: Record<string, unknown>;
}

const CLIENT_DIR = fileURLToPath(new URL('../../', import.meta.url));
const SUBFOLDER = 'fitting-probe/dress-c33552cee5';
const ALL_NODES = ['1', '2', '3', '4', '5', '6', '7', '8', '21', '22'];

let mock: MockComfy;
let dir: string;
let workflow: Workflow;
let modelBytes: Buffer;
let dressBytes: Buffer;

async function api<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${mock.url}${path}`, init);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
}

function post<T>(path: string, value: unknown): Promise<{ status: number; body: T }> {
  return api<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
}

async function upload(filename: string, data: Buffer) {
  const form = new FormData();
  form.append('image', new Blob([new Uint8Array(data)], { type: 'image/png' }), filename);
  form.append('subfolder', SUBFOLDER);
  form.append('type', 'input');
  form.append('overwrite', 'true');
  return api<{ name: string; subfolder: string; type: string }>('/upload/image', { method: 'POST', body: form });
}

function withSeed(seed: number): Workflow {
  const copy = structuredClone(workflow);
  copy['6']!.inputs['seed'] = seed;
  return copy;
}

async function submit(prompt: Workflow, clientId = randomUUID()) {
  return post<{ prompt_id: string; node_errors: Record<string, unknown>; error?: { type: string } }>('/prompt', {
    prompt,
    client_id: clientId,
  });
}

async function waitFor<T>(probe: () => Promise<T | undefined>, what: string, timeoutMs = 5000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await probe();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`等待超时：${what}`);
}

function waitForHistory(promptId: string): Promise<HistoryEntry> {
  return waitFor(async () => (await api<Record<string, HistoryEntry>>(`/history/${promptId}`)).body[promptId], `history ${promptId}`);
}

function message(entry: HistoryEntry, type: string): Record<string, unknown> | undefined {
  return entry.status.messages.find(([name]) => name === type)?.[1];
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mock-comfy-test-'));
  mock = await startMockComfy({ port: 0, dir, durationMs: 120 });
  workflow = JSON.parse(await readFile(join(CLIENT_DIR, 'tests/fixtures/trial/dress-front.json'), 'utf8')).prompt as Workflow;
  modelBytes = await readFile(join(CLIENT_DIR, 'resources/demo/model-front.jpg'));
  dressBytes = await readFile(join(CLIENT_DIR, 'resources/demo/dress-front.jpg'));
});

afterAll(async () => {
  await mock?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('模拟 ComfyUI：基础接口', () => {
  it('system_stats 返回模拟显卡与版本', async () => {
    const { status, body } = await api<{ system: { comfyui_version: string }; devices: Array<{ vram_total: number }> }>('/system_stats');
    expect(status).toBe(200);
    expect(body.system.comfyui_version).toContain('mock');
    expect(body.devices[0]!.vram_total).toBeGreaterThan(0);
  });

  it('object_info 含 H3 模型文件名，未知节点返回 {}', async () => {
    const unet = await api<Record<string, { input: { required: Record<string, unknown[]> } }>>('/object_info/UNETLoader');
    expect(unet.body['UNETLoader']!.input.required['unet_name']![0]).toContain('minimax_h3_image_pruned_w4a8.safetensors');
    const unknown = await api<Record<string, unknown>>('/object_info/NotARealNode');
    expect(unknown.body).toEqual({});
  });
});

describe('模拟 ComfyUI：上传 → 提交 → 进度 → 历史 → 取图', () => {
  it('取回的输出与 Picture 1 字节完全一致，并推送完整进度', async () => {
    const up1 = await upload('model-front.png', modelBytes);
    const up2 = await upload('dress-front.png', dressBytes);
    expect(up1.status).toBe(200);
    expect(up1.body).toEqual({ name: 'model-front.png', subfolder: SUBFOLDER, type: 'input' });
    expect(up2.status).toBe(200);

    const clientId = randomUUID();
    const received: WsMessage[] = [];
    const ws = new WebSocket(`${mock.url.replace('http://', 'ws://')}/ws?clientId=${clientId}`);
    ws.on('message', (data) => received.push(JSON.parse(String(data)) as WsMessage));
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    const submitted = await submit(workflow, clientId);
    expect(submitted.status).toBe(200);
    expect(submitted.body.node_errors).toEqual({});
    const entry = await waitForHistory(submitted.body.prompt_id);

    expect(entry.status.status_str).toBe('success');
    expect(entry.status.completed).toBe(true);
    expect(message(entry, 'execution_cached')?.['nodes']).toEqual([]);
    const image = entry.outputs['8']!.images[0]!;
    expect(image.filename).toMatch(/^front_00001_\.png$/);
    expect(image.subfolder).toBe(SUBFOLDER);

    const view = await fetch(
      `${mock.url}/view?filename=${encodeURIComponent(image.filename)}&subfolder=${encodeURIComponent(image.subfolder)}&type=output`,
    );
    expect(view.status).toBe(200);
    expect(Buffer.from(await view.arrayBuffer()).equals(modelBytes)).toBe(true);

    await waitFor(async () => (received.some((m) => m.type === 'execution_success') ? true : undefined), 'execution_success 消息');
    const types = received.map((m) => m.type);
    for (const type of ['status', 'execution_start', 'execution_cached', 'executing', 'progress', 'executed', 'execution_success']) {
      expect(types).toContain(type);
    }
    const progress = received.filter((m) => m.type === 'progress').map((m) => m.data);
    expect(progress).toHaveLength(6);
    expect(progress.at(-1)).toMatchObject({ value: 6, max: 6, node: '6' });
    ws.close();
  });

  it('只改种子时，条件节点 4 及上游被缓存，采样与保存重新执行', async () => {
    const submitted = await submit(withSeed(5942032));
    const entry = await waitForHistory(submitted.body.prompt_id);
    expect(entry.status.status_str).toBe('success');
    const nodes = message(entry, 'execution_cached')?.['nodes'] as string[];
    expect(nodes).toEqual(expect.arrayContaining(['1', '2', '3', '4', '5', '21', '22']));
    expect(nodes).not.toContain('6');
    expect(nodes).not.toContain('8');
    expect(entry.outputs['8']!.images[0]!.filename).toBe('front_00002_.png');
  });

  it('与之前完全相同的提交全部命中缓存，输出直接复用', async () => {
    const submitted = await submit(withSeed(5942032));
    const entry = await waitForHistory(submitted.body.prompt_id);
    expect(entry.status.status_str).toBe('success');
    expect([...(message(entry, 'execution_cached')?.['nodes'] as string[])].sort()).toEqual([...ALL_NODES].sort());
    expect(entry.outputs['8']!.images[0]!.filename).toBe('front_00002_.png');
  });
});

describe('模拟 ComfyUI：故障模式', () => {
  afterAll(async () => {
    await post('/__mock/config', { fail: 'none' });
  });

  it('LoadImage 文件不存在时 400 custom_validation_failed', async () => {
    const broken = structuredClone(workflow);
    broken['22']!.inputs['image'] = `${SUBFOLDER}/not-uploaded.png`;
    const res = await submit(broken);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.node_errors)).toContain('custom_validation_failed');
  });

  it('reject：提交返回 400 与 node_errors', async () => {
    await post('/__mock/config', { fail: 'reject' });
    const res = await submit(withSeed(1));
    expect(res.status).toBe(400);
    expect(res.body.error?.type).toBe('prompt_outputs_failed_validation');
    expect(JSON.stringify(res.body.node_errors)).toContain('MiniMaxH3ImageConditioning');
  });

  it('node_missing：object_info 返回 {}，提交返回 missing_node_type', async () => {
    await post('/__mock/config', { fail: 'node_missing' });
    const info = await api<Record<string, unknown>>('/object_info/MiniMaxH3ImageConditioning');
    expect(info.body).toEqual({});
    const res = await submit(withSeed(2));
    expect(res.status).toBe(400);
    expect(res.body.error?.type).toBe('missing_node_type');
  });

  it('model_missing：加载器列表为空，提交返回 value_not_in_list', async () => {
    await post('/__mock/config', { fail: 'model_missing' });
    const unet = await api<Record<string, { input: { required: Record<string, unknown[]> } }>>('/object_info/UNETLoader');
    expect(unet.body['UNETLoader']!.input.required['unet_name']![0]).toEqual([]);
    const res = await submit(withSeed(3));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.node_errors)).toContain('value_not_in_list');
  });

  it('oom：历史记录为 error，消息含 out of memory', async () => {
    await post('/__mock/config', { fail: 'oom' });
    const submitted = await submit(withSeed(4));
    expect(submitted.status).toBe(200);
    const entry = await waitForHistory(submitted.body.prompt_id);
    expect(entry.status.status_str).toBe('error');
    expect(String(message(entry, 'execution_error')?.['exception_message'])).toContain('out of memory');
  });

  it('timeout：任务不结束，/interrupt 后记为 execution_interrupted', async () => {
    await post('/__mock/config', { fail: 'timeout' });
    const submitted = await submit(withSeed(5));
    const promptId = submitted.body.prompt_id;
    await waitFor(
      async () => ((await api<{ running: string | null }>('/__mock/state')).body.running === promptId ? true : undefined),
      '任务进入执行',
    );
    const pending = await api<Record<string, HistoryEntry>>(`/history/${promptId}`);
    expect(pending.body).toEqual({});
    await post('/interrupt', {});
    const entry = await waitForHistory(promptId);
    expect(entry.status.status_str).toBe('error');
    expect(message(entry, 'execution_interrupted')).toBeDefined();
  });
});
