import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NANOBANANA_DEFAULTS } from '@shared/constants';
import { StudioError } from '@shared/errors';
import type { Id, Job } from '@shared/types';
import {
  buildNanoBananaRequestBody,
  inspectNanoBananaConnection,
  matchAspectRatio,
  NANOBANANA_WORKFLOW_ID,
} from '../../src/main/generation/nanobanana';
import { GenerationQueue } from '../../src/main/generation/queue';
import { defaultSettings, mergeSettings } from '../../src/main/settings/pure';
import { MemoryProjectStore } from '../../src/main/store/memory';

describe('Nano Banana 生图配置与执行链路', () => {
  let dir: string;
  let store: MemoryProjectStore;
  let settings: ReturnType<typeof defaultSettings>;
  let inputPng: Buffer;
  let outputPng: Buffer;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nanobanana-unit-'));
    store = new MemoryProjectStore([], { rootDir: join(dir, 'projects') });
    settings = defaultSettings({ dataDir: dir, comfyInstallDir: '' });
    inputPng = await sharp({ create: { width: 120, height: 160, channels: 3, background: '#336699' } }).png().toBuffer();
    outputPng = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#99cc66' } }).png().toBuffer();
  });

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function seedProject(): Promise<Id> {
    const { id } = await store.create({ name: 'NB测试', outfitType: 'dress' });
    const imported = await store.importBytes(id, inputPng, 'model.png');
    const assetId = imported.assets[0]!.id;
    await store.applyEdit(id, { type: 'assignSlot', angle: 'front', assetId, target: { type: 'model' } });
    await store.applyEdit(id, { type: 'assignSlot', angle: 'front', assetId, target: { type: 'garment', garmentId: 'g1' } });
    return id;
  }

  async function waitForJob(job: Job, status: Job['status']): Promise<Job> {
    const get = async () => (await store.get(job.projectId)).jobs[job.id]!;
    await vi.waitFor(async () => expect((await get()).status).toBe(status), { timeout: 5000 });
    return get();
  }

  it('默认配置启用 Nano Banana 2.1（2K）并校验非法配置项', () => {
    expect(settings.imageGen.engine).toBe('nanobanana');
    expect(settings.imageGen.nanobanana).toMatchObject({
      baseUrl: NANOBANANA_DEFAULTS.baseUrl,
      model: 'gemini-nano-banana-2.1',
      authMode: 'google',
      imageSize: '2K',
      defaultKeyFile: NANOBANANA_DEFAULTS.defaultKeyFile,
    });
    const updated = mergeSettings(settings, {
      imageGen: {
        engine: 'comfy',
        nanobanana: {
          baseUrl: ' https://proxy.example.com ',
          model: ' gemini-3.1-flash-image ',
          authMode: 'bearer',
          imageSize: '4K',
        },
      },
    });
    expect(updated.imageGen.engine).toBe('comfy');
    expect(updated.imageGen.nanobanana).toMatchObject({
      baseUrl: 'https://proxy.example.com',
      model: 'gemini-3.1-flash-image',
      authMode: 'bearer',
      imageSize: '4K',
    });
    expect(() => mergeSettings(settings, { imageGen: { engine: 'bad' } } as never)).toThrow(StudioError);
    expect(() => mergeSettings(settings, { imageGen: { nanobanana: { imageSize: '8K' } } } as never)).toThrow(StudioError);
    expect(() => mergeSettings(settings, { imageGen: { nanobanana: { timeoutSec: 0 } } } as never)).toThrow(StudioError);
  });

  it('matchAspectRatio 按尺寸映射到最接近的 Gemini 比例', () => {
    expect(matchAspectRatio(1344, 1792)).toBe('3:4');
    expect(matchAspectRatio(1024, 1024)).toBe('1:1');
    expect(matchAspectRatio(1080, 1920)).toBe('9:16');
    expect(matchAspectRatio(1920, 1080)).toBe('16:9');
  });

  it('队列通过 Nano Banana 接口生成 2 张候选并保存结果', async () => {
    const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const mockFetch: typeof globalThis.fetch = async (url, init) => {
      requests.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { text: 'ok' },
                  { inlineData: { mimeType: 'image/png', data: outputPng.toString('base64') } },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const queue = new GenerationQueue(store, async () => settings, () => undefined, {
      resolveNanoBananaKey: async () => ({ key: 'test-key-secret', source: 'default_file' }),
      fetchImpl: mockFetch,
    });

    const projectId = await seedProject();
    const [job] = await queue.enqueue(projectId, { kind: 'fitting', angles: ['front'], candidates: 2 });
    expect(job.spec.workflowId).toBe(NANOBANANA_WORKFLOW_ID);

    const finished = await waitForJob(job, 'done');
    expect(finished.error).toBeNull();
    expect(finished.resultIds).toHaveLength(2);
    expect(requests).toHaveLength(2);
    expect(requests[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-2.1:generateContent');
    expect(requests[0]!.headers['x-goog-api-key']).toBe('test-key-secret');
    expect(requests[0]!.body['generationConfig']).toEqual({
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio: '3:4', imageSize: '2K' },
    });

    const snapshot = await store.get(projectId);
    const firstResult = snapshot.results[finished.resultIds[0]!]!;
    const saved = await readFile(await store.assetPath(projectId, firstResult.assetId, 'full'));
    expect(saved.equals(outputPng)).toBe(true);
    expect(snapshot.angles.front.review).toBe('pending');
  });

  it('缺少密钥、401 鉴权失败与内容拦截均返回明确错误码', async () => {
    const projectId = await seedProject();
    const noKeyQueue = new GenerationQueue(store, async () => settings, () => undefined, {
      resolveNanoBananaKey: async () => null,
    });
    const [noKeyJob] = await noKeyQueue.enqueue(projectId, { kind: 'fitting', angles: ['front'], candidates: 1 });
    expect((await waitForJob(noKeyJob, 'failed')).error?.code).toBe('NANOBANANA_NOT_CONFIGURED');

    const authFailQueue = new GenerationQueue(store, async () => settings, () => undefined, {
      resolveNanoBananaKey: async () => ({ key: 'bad', source: 'custom' }),
      fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'API key invalid' } }), { status: 403 }),
    });
    const [authJob] = await authFailQueue.enqueue(projectId, { kind: 'fitting', angles: ['front'], candidates: 1 });
    expect((await waitForJob(authJob, 'failed')).error?.code).toBe('NANOBANANA_AUTH');

    const blockedQueue = new GenerationQueue(store, async () => settings, () => undefined, {
      resolveNanoBananaKey: async () => ({ key: 'ok', source: 'custom' }),
      fetchImpl: async () => new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), { status: 200 }),
    });
    const [blockedJob] = await blockedQueue.enqueue(projectId, { kind: 'fitting', angles: ['front'], candidates: 1 });
    expect((await waitForJob(blockedJob, 'failed')).error?.code).toBe('NANOBANANA_BLOCKED');
  });

  it('inspectNanoBananaConnection 检查接口可达性、密钥与所选模型', async () => {
    const report = await inspectNanoBananaConnection(
      settings.imageGen.nanobanana,
      { key: 'test-key', source: 'default_file' },
      settings.optimizer.proxy,
      async () => new Response(
        JSON.stringify({
          models: [{ name: 'models/gemini-nano-banana-2.1', displayName: 'Nano Banana 2.1' }],
        }),
        { status: 200 },
      ),
    );
    expect(report.ok).toBe(true);
    expect(report.engine).toBe('nanobanana');
    expect(report.checks.map((c) => [c.id, c.ok])).toEqual([
      ['service', true],
      ['nodes', true],
      ['models', true],
    ]);

    const missingModel = await inspectNanoBananaConnection(
      { ...settings.imageGen.nanobanana, model: 'non-existent-model' },
      { key: 'test-key', source: 'custom' },
      settings.optimizer.proxy,
      async () => new Response(
        JSON.stringify({
          models: [{ name: 'models/gemini-nano-banana-2.1' }],
        }),
        { status: 200 },
      ),
    );
    expect(missingModel.ok).toBe(false);
    expect(missingModel.checks.find((c) => c.id === 'models')?.ok).toBe(false);
  });

  it('不同型号自动防呆：2.1 / 2 / Pro / 1 代只发送官方合法参数', () => {
    const base = settings.imageGen.nanobanana;

    // 1) Nano Banana 2.1：支持 1:8、HIGH 思考与联网搜索；误传 512 自动回正 1K
    const nb21 = buildNanoBananaRequestBody(
      {
        ...base,
        model: 'gemini-nano-banana-2.1',
        imageSize: '512',
        aspectRatio: '1:8',
        thinkingLevel: 'HIGH',
        responseMode: 'text_and_image',
        googleSearch: true,
      },
      [{ text: 'prompt' }],
      1344,
      1792,
    );
    expect(nb21['generationConfig']).toEqual({
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio: '1:8', imageSize: '1K' },
      thinkingConfig: { thinkingLevel: 'HIGH' },
    });
    expect(nb21['tools']).toEqual([{ google_search: {} }]);

    // 2) Nano Banana 2：支持 512 试稿；不支持 MEDIUM 思考（自动省略）
    const nb2 = buildNanoBananaRequestBody(
      {
        ...base,
        model: 'gemini-3.1-flash-image',
        imageSize: '512',
        aspectRatio: '3:4',
        thinkingLevel: 'MEDIUM',
        responseMode: 'image_only',
        googleSearch: false,
      },
      [{ text: 'prompt' }],
      1344,
      1792,
    );
    expect(nb2['generationConfig']).toEqual({
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio: '3:4', imageSize: '512' },
    });
    expect(nb2['tools']).toBeUndefined();

    // 3) Nano Banana Pro：仅支持 10 种标准比例（1:8 自动对齐 9:16），不发 thinkingConfig 与 google_search
    const nbPro = buildNanoBananaRequestBody(
      {
        ...base,
        model: 'gemini-3-pro-image',
        imageSize: '4K',
        aspectRatio: '1:8',
        thinkingLevel: 'HIGH',
        googleSearch: true,
      },
      [{ text: 'prompt' }],
      1344,
      1792,
    );
    expect(nbPro['generationConfig']).toEqual({
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio: '9:16', imageSize: '4K' },
    });
    expect(nbPro['tools']).toBeUndefined();

    // 4) Nano Banana 1（2.5 Flash Image）：完全省略 imageSize 与 thinkingConfig，防 API 报错
    const nb1 = buildNanoBananaRequestBody(
      {
        ...base,
        model: 'gemini-2.5-flash-image',
        imageSize: '2K',
        aspectRatio: 'auto',
        thinkingLevel: 'HIGH',
        googleSearch: true,
      },
      [{ text: 'prompt' }],
      1344,
      1792,
    );
    expect(nb1['generationConfig']).toEqual({
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio: '3:4' },
    });
    expect(nb1['tools']).toBeUndefined();
  });
});
