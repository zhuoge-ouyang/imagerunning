import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudioEvents } from '@shared/ipc';
import type { Angle, Id, Job, JobProgress } from '@shared/types';
import { startMockComfy, type MockComfy, type MockFailMode } from '../../mock-comfy/server.mjs';
import { ComfyClient } from '../../src/main/comfy/client';
import { GenerationQueue } from '../../src/main/generation/queue';
import { compileSpec } from '../../src/main/generation/spec';
import { buildWorkflow, uploadFolder } from '../../src/main/generation/workflow';
import { defaultSettings } from '../../src/main/settings/pure';
import { MemoryProjectStore } from '../../src/main/store/memory';

interface MockState {
  counters: { prompts: number; uploads: number; interrupts: number };
  websocketConnections: number;
  historyReads: number;
  running: string | null;
  pending: string[];
}

describe('T3 全局串行队列 × 模拟 ComfyUI', () => {
  let mock: MockComfy;
  let dir: string;
  let store: MemoryProjectStore;
  let settings: ReturnType<typeof defaultSettings>;
  let queue: GenerationQueue;
  let input: Buffer;
  let progress: JobProgress[];
  let queueEvents: StudioEvents['queue:changed'][];

  function createQueue(): GenerationQueue {
    return new GenerationQueue(store, async () => settings, <E extends keyof StudioEvents>(event: E, payload: StudioEvents[E]) => {
      if (event === 'queue:changed') queueEvents.push(payload as StudioEvents['queue:changed']);
      if (event === 'job:progress') progress.push((payload as StudioEvents['job:progress']).progress);
    });
  }

  async function project(name: string, angles: Angle[] = ['front']): Promise<Id> {
    const { id } = await store.create({ name, outfitType: 'dress' });
    const imported = await store.importBytes(id, input, '模特.png');
    const assetId = imported.assets[0].id;
    for (const angle of angles) {
      await store.applyEdit(id, { type: 'assignSlot', angle, assetId, target: { type: 'model' } });
      await store.applyEdit(id, { type: 'assignSlot', angle, assetId, target: { type: 'garment', garmentId: 'g1' } });
    }
    return id;
  }

  async function configure(fail: MockFailMode, extra: Record<string, unknown> = {}): Promise<void> {
    const response = await fetch(mock.url + '/__mock/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fail, ...extra }),
    });
    expect(response.ok).toBe(true);
  }

  async function state(): Promise<MockState> {
    return (await fetch(mock.url + '/__mock/state')).json() as Promise<MockState>;
  }

  async function waitForJob(job: Job, status: Job['status']): Promise<Job> {
    const get = async () => (await store.get(job.projectId)).jobs[job.id];
    await vi.waitFor(async () => expect((await get()).status).toBe(status), { timeout: 5000 });
    return get();
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'T3-queue-'));
    mock = await startMockComfy({ port: 0, dir: join(dir, 'comfy'), durationMs: 100 });
    store = new MemoryProjectStore([], { rootDir: join(dir, 'projects') });
    settings = defaultSettings({ dataDir: dir, comfyInstallDir: '' });
    settings.imageGen.engine = 'comfy';
    settings.comfy.url = mock.url;
    settings.comfy.jobTimeoutSec = 5;
    progress = [];
    queueEvents = [];
    queue = createQueue();
    input = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), { raw: { width: 2, height: 1, channels: 3 } }).png().toBuffer();
  });

  afterEach(async () => {
    if (queue) {
      const snapshot = await queue.snapshot();
      for (const { jobId } of snapshot.items) await queue.cancel(jobId);
    }
    await mock?.close();
    if (dir) await rm(dir, { recursive: true });
  });

  it('镜像派生图使用 ASCII 哈希名，多候选复用节点 4，第一张新结果入库待审核', async () => {
    const id = await project('镜像');
    await store.applyEdit(id, { type: 'setSlotOptions', angle: 'front', mirrored: true, target: { type: 'model' } });
    const [job] = await queue.enqueue(id, { kind: 'fitting', angles: ['front'], candidates: 2 });
    const finished = await waitForJob(job, 'done');
    const snapshot = await store.get(id);
    expect(finished.error).toBeNull();
    expect(finished.resultIds).toHaveLength(2);
    const [first, second] = finished.resultIds.map((resultId) => snapshot.results[resultId]);
    expect(second.seed).toBe(first.seed + 1);
    expect(snapshot.angles.front).toMatchObject({ selectedResultId: first.id, review: 'pending' });
    const bytes = await readFile(await store.assetPath(id, first.assetId, 'full'));
    const { data } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    expect([...data]).toEqual([0, 0, 255, 255, 0, 0]);
    const client = new ComfyClient(mock.url);
    const history = await client.history(finished.comfyPromptIds[1]);
    expect(history?.status.messages.find(([event]) => event === 'execution_cached')?.[1].nodes).toContain('4');
    expect(history?.outputs['8'].images?.[0].filename).toContain(job.id + '_c2');
    expect(progress.map(({ phase }) => phase)).toEqual(expect.arrayContaining(['upload', 'queued', 'encode', 'sample', 'decode', 'fetch']));
    expect(progress.some(({ phase, step, steps }) => phase === 'sample' && step > 0 && steps === 6)).toBe(true);
    expect((await state()).counters).toMatchObject({ prompts: 2, uploads: 2 });
  });

  it('跨任务串行，活动角度不能重复排队，取消等待中的作业不发送额外请求', async () => {
    await configure('timeout');
    const first = await project('第一个');
    const second = await project('第二个');
    const [a] = await queue.enqueue(first, { kind: 'fitting', angles: ['front'], candidates: 1 });
    const [b] = await queue.enqueue(second, { kind: 'fitting', angles: ['front'], candidates: 1 });
    await expect(queue.enqueue(first, { kind: 'fitting', angles: ['front'] })).rejects.toMatchObject({
      appError: { code: 'NOT_READY' },
    });
    await vi.waitFor(async () => expect((await state()).running).not.toBeNull());
    expect((await state()).counters.prompts).toBe(1);
    await queue.cancel(b.id);
    await waitForJob(b, 'canceled');
    await queue.cancel(a.id);
    await waitForJob(a, 'canceled');
    expect((await state()).counters).toMatchObject({ prompts: 1, interrupts: 1 });
  });

  it('候选独立超时并中断服务端作业', async () => {
    await configure('timeout');
    settings.comfy.jobTimeoutSec = 0.35;
    const id = await project('超时');
    const [job] = await queue.enqueue(id, { kind: 'fitting', angles: ['front'], candidates: 2 });
    const ended = await waitForJob(job, 'failed');
    expect(ended.error).toMatchObject({ code: 'COMFY_TIMEOUT', detail: expect.stringMatching(/候选 1[\s\S]+候选 2/) });
    expect((await state()).counters).toMatchObject({ prompts: 2, interrupts: 2 });
  });

  it.each([
    ['reject', 'COMFY_PROMPT_REJECTED'],
    ['exec_error', 'COMFY_EXECUTION_ERROR'],
    ['oom', 'COMFY_OOM'],
  ] as const)('映射 %s 并保存可诊断错误', async (mode, code) => {
    await configure(mode);
    const id = await project('故障');
    const [job] = await queue.enqueue(id, { kind: 'fitting', angles: ['front'], candidates: 1 });
    const ended = await waitForJob(job, 'failed');
    expect(ended.error?.code).toBe(code);
    if (mode === 'reject') expect(ended.error?.detail).toContain('node_errors');
    expect(ended.resultIds).toEqual([]);
  });

  it('第二候选被拒绝时保留第一张结果并将错误写入已完成作业', async () => {
    const id = await project('部分成功');
    const send = globalThis.fetch;
    let prompts = 0;
    const traffic = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (String(url) === mock.url + '/prompt' && ++prompts === 2) {
        return Promise.resolve(new Response('{"node_errors":{"6":{"errors":["test rejection"]}}}', { status: 400 }));
      }
      return send(url, init);
    });
    try {
      const [job] = await queue.enqueue(id, { kind: 'fitting', angles: ['front'], candidates: 2 });
      const ended = await waitForJob(job, 'done');
      expect(ended.error).toMatchObject({ code: 'COMFY_PROMPT_REJECTED', detail: expect.stringContaining('候选 2') });
      expect(ended.resultIds).toHaveLength(1);
      expect((await store.get(id)).angles.front.selectedResultId).toBe(ended.resultIds[0]);
    } finally {
      traffic.mockRestore();
    }
  });

  it('EXIF 方向为 6 的 JPEG 先转正再镜像，上传图的宽高对调', async () => {
    input = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#505070' } })
      .jpeg().withMetadata({ orientation: 6 }).toBuffer();
    expect((await sharp(input).metadata()).orientation).toBe(6);
    const id = await project('竖拍镜像');
    await store.applyEdit(id, { type: 'setSlotOptions', angle: 'front', mirrored: true, target: { type: 'model' } });
    const [job] = await queue.enqueue(id, { kind: 'fitting', angles: ['front'], candidates: 1 });
    const complete = await waitForJob(job, 'done');
    const snapshot = await store.get(id);
    const path = await store.assetPath(id, snapshot.results[complete.resultIds[0]].assetId, 'full');
    expect(await sharp(await readFile(path)).metadata()).toMatchObject({ width: 40, height: 60, format: 'png' });
  });

  it.each([2, 4])('最终写盘失败 %s 次后保留结果，并解除角度锁', async (failures) => {
    const id = await project('写盘测试');
    const mutate = store.mutate.bind(store);
    let attempts = 0;
    const spy = vi.spyOn(store, 'mutate').mockImplementation((projectId, callback, reason) => {
      if (reason === 'generation:finish' && ++attempts <= failures) {
        return Promise.reject(new Error('模拟写盘权限错误'));
      }
      return mutate(projectId, callback, reason);
    });
    try {
      const [job] = await queue.enqueue(id, { kind: 'fitting', angles: ['front'], candidates: 1 });
      if (failures === 2) {
        expect((await waitForJob(job, 'done')).resultIds).toHaveLength(1);
        expect(attempts).toBe(3);
      } else {
        await vi.waitFor(() => expect(queueEvents.flatMap(({ items }) => items)).toContainEqual(expect.objectContaining({
          jobId: job.id, status: 'failed', error: expect.objectContaining({ code: 'PROJECT_IO' }),
        })), { timeout: 6000 });
        expect(attempts).toBe(4);
        const saved = await store.get(id);
        expect(saved.jobs[job.id].status).toBe('running');
        expect(saved.jobs[job.id].resultIds).toHaveLength(1);
        expect(queue.withLiveJobStatus(saved).jobs[job.id].status).toBe('failed');
        spy.mockRestore();
        const [retry] = await queue.enqueue(id, { kind: 'fitting', angles: ['front'], candidates: 1 });
        await waitForJob(retry, 'done');
      }
    } finally {
      spy.mockRestore();
    }
  }, 9000);

  it.each(['retry', 'cancel', 'expire'])('启动时服务离线，保留恢复任务直到重查、取消或到期（%s）', async (action) => {
    const id = await project('延迟恢复');
    const snapshot = await store.get(id);
    const spec = { ...compileSpec(snapshot, 'front', settings.comfy.model).spec, seeds: [42] };
    const promptId = 'e2ee4109-a4cd-4f4f-b8d0-466b885f9a31';
    const job: Job = {
      id: 'stalled', projectId: id, spec, status: 'running', createdAt: snapshot.createdAt, startedAt: snapshot.createdAt,
      finishedAt: null, comfyPromptIds: [promptId], resultIds: [], progress: null, error: null,
    };
    const url = mock.url;
    const client = new ComfyClient(url);
    const signal = AbortSignal.timeout(5000);
    const path = await client.uploadImage(spec.inputs[0].assetId + '.png', uploadFolder(id), input, 'image/png', signal);
    await client.submitPrompt(buildWorkflow(id, job.id, spec, [path, path], 0), 'recovery-test', promptId, signal);
    await vi.waitFor(async () => expect((await client.history(promptId))?.status.completed).toBe(true));
    await store.mutate(id, (draft) => { draft.jobs[job.id] = job; }, 'test');
    settings.comfy.url = 'http://127.0.0.1:1';
    await queue.initialize();
    await vi.waitFor(async () => expect((await queue.snapshot()).items[0])
      .toMatchObject({ jobId: job.id, status: 'running', waitingForComfy: true }));
    expect((await store.get(id)).jobs[job.id].status).toBe('running');
    if (action === 'cancel') {
      await queue.cancel(job.id);
      await waitForJob(job, 'canceled');
    } else if (action === 'expire') {
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 60_000);
      try {
        queue.connectionAvailable();
        expect((await waitForJob(job, 'failed')).error?.code).toBe('COMFY_UNREACHABLE');
      } finally {
        clock.mockRestore();
      }
    } else {
      settings.comfy.url = url;
      queue.connectionAvailable();
      expect((await waitForJob(job, 'done')).resultIds).toHaveLength(1);
      expect((await state()).counters.prompts).toBe(1);
    }
  });

  it('同端口模拟 ComfyUI 停止再启动后重试历史，确认服务已恢复才标记历史缺失', async () => {
    const id = await project('同端口恢复');
    const snapshot = await store.get(id);
    const spec = { ...compileSpec(snapshot, 'front', settings.comfy.model).spec, seeds: [42] };
    const job: Job = {
      id: 'restarted', projectId: id, spec, status: 'running', createdAt: snapshot.createdAt, startedAt: snapshot.createdAt,
      finishedAt: null, comfyPromptIds: ['missing-server-history'], resultIds: [], progress: null, error: null,
    };
    await store.mutate(id, (draft) => { draft.jobs[job.id] = job; }, 'test');
    const { port } = mock;
    await mock.close();
    await queue.initialize();
    await vi.waitFor(async () => expect((await queue.snapshot()).items[0])
      .toMatchObject({ jobId: job.id, waitingForComfy: true }));
    mock = await startMockComfy({ port, dir: join(dir, 'restarted') });
    await new ComfyClient(mock.url).systemStats();
    queue.connectionAvailable();
    expect((await waitForJob(job, 'failed')).error?.code).toBe('COMFY_INTERRUPTED');
    expect((await state()).counters.prompts).toBe(0);
  });

  it('WebSocket 断线后轮询历史；重开后使用同一个客户端重连', async () => {
    await configure('none', { durationMs: 3000 });
    const id = await project('断线');
    const [job] = await queue.enqueue(id, { kind: 'fitting', angles: ['front'], candidates: 1 });
    await vi.waitFor(async () => {
      expect((await state()).websocketConnections).toBe(1);
      expect((await state()).running).not.toBeNull();
    });
    await configure('none', { websocketEnabled: false });
    await vi.waitFor(async () => expect((await state()).historyReads).toBeGreaterThan(0), { timeout: 1600 });
    await configure('none', { websocketEnabled: true });
    await vi.waitFor(async () => expect((await state()).websocketConnections).toBeGreaterThan(1), { timeout: 2600 });
    await waitForJob(job, 'done');
  }, 8000);

  it('重启恢复已记录的历史结果，缺失候选不重发，排队作业继续处理', async () => {
    const id = await project('恢复', ['front', 'back']);
    const snapshot = await store.get(id);
    const { spec } = compileSpec(snapshot, 'front', settings.comfy.model);
    spec.seeds = [20, 21];
    const signal = AbortSignal.timeout(5000);
    const client = new ComfyClient(mock.url);
    const path = await client.uploadImage(spec.inputs[0].assetId + '.png', uploadFolder(id), input, 'image/png', signal);
    const promptId = '2af5d695-f220-47de-9d36-edbcd9cf58a0';
    const counterBefore = (await state()).counters.prompts;
    const recovered: Job = {
      id: 'recover', projectId: id, spec, status: 'running', createdAt: snapshot.createdAt, startedAt: snapshot.createdAt,
      finishedAt: null, comfyPromptIds: [promptId], resultIds: [], progress: null, error: null,
    };
    const queued: Job = {
      ...recovered, id: 'queued', spec: { ...compileSpec(snapshot, 'back', settings.comfy.model).spec, seeds: [25] },
      status: 'queued', startedAt: null, comfyPromptIds: [],
    };
    await client.submitPrompt(buildWorkflow(id, recovered.id, spec, [path, path], 0), 'recovery-test', promptId, signal);
    await vi.waitFor(async () => expect((await client.history(promptId))?.status.completed).toBe(true));
    await store.mutate(id, (draft) => { draft.jobs[recovered.id] = recovered; draft.jobs[queued.id] = queued; }, 'test');
    queue = createQueue();
    await queue.initialize();
    const done = await waitForJob(recovered, 'done');
    expect(done.resultIds).toHaveLength(1);
    expect(done.error).toMatchObject({ code: 'COMFY_INTERRUPTED', detail: expect.stringContaining('候选 2') });
    await waitForJob(queued, 'done');
    expect((await state()).counters.prompts).toBe(counterBefore + 2);
  });
});
