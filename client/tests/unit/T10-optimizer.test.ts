import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, Id, OptimizerProfile } from '@shared/types';
import { OPTIMIZER_PRESETS } from '@shared/constants';
import * as optimizer from '../../src/main/optimizer';
import { proxyConfig } from '../../src/main/optimizer/network';
import { getOptimizerKey, getSettings } from '../../src/main/settings';
import { defaultSettings } from '../../src/main/settings/pure';
import { getStore, setStore } from '../../src/main/store';
import { MemoryProjectStore } from '../../src/main/store/memory';

const electron = vi.hoisted(() => ({
  fromPartition: vi.fn(),
  setProxy: vi.fn(async (_config: Electron.ProxyConfig) => {}),
  closeAllConnections: vi.fn(async () => {}),
  fetch: vi.fn<typeof fetch>(),
}));

vi.mock('electron', () => ({ session: { fromPartition: electron.fromPartition } }));
vi.mock('../../src/main/settings', () => ({ getOptimizerKey: vi.fn(), getSettings: vi.fn() }));

const SYNTHETIC_BEARER = 't10-fixture-only';
const OTHER_SYNTHETIC_BEARER = 't10-other-profile';
const MOCK_MODEL = 'fixture-vision';
const projectStore = getStore();

interface RecordedRequest {
  path: string | undefined;
  method: string | undefined;
  authorization: string | undefined;
  contentType: string | undefined;
  body: {
    model?: string;
    input?: string | Array<{ role: string; content: Array<{ type: string; text?: string; image_url?: string }> }>;
    instructions?: string;
    text?: { format: { type: string; name: string; strict: boolean; schema: object } };
    store?: boolean;
    max_output_tokens?: number;
  };
}

const requests: RecordedRequest[] = [];
const server = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  const recorded: RecordedRequest = {
    path: request.url,
    method: request.method,
    authorization: request.headers.authorization,
    contentType: request.headers['content-type'],
    body: raw ? JSON.parse(raw) : {},
  };
  requests.push(recorded);
  respond(recorded, response);
});

function json(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

function modelOutput(text: string) {
  return {
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
    ],
  };
}

const output = { description_en: 'A fitted dress with a square neckline.', summary_zh: '方领修身连衣裙。' };
let respond: (request: RecordedRequest, response: ServerResponse) => void;
let tempDir: string;
let origin: string;
let settings: AppSettings;
let profile: OptimizerProfile;
let store: MemoryProjectStore;
let projectId: Id;
let large: Awaited<ReturnType<MemoryProjectStore['saveGeneratedAsset']>>;
let small: typeof large;

beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('需要本地 TCP 监听地址');
  origin = 'http://127.0.0.1:' + address.port;
  tempDir = await mkdtemp(join(tmpdir(), 'studio-t10-'));

  store = new MemoryProjectStore([], { rootDir: tempDir });
  const project = await store.create({ name: 'T10 合成服装', outfitType: 'dress' });
  projectId = project.id;
  const buffers = await Promise.all([
    sharp({ create: { width: 800, height: 400, channels: 3, background: '#5c3366' } }).png().toBuffer(),
    sharp({ create: { width: 80, height: 120, channels: 3, background: '#336655' } }).png().toBuffer(),
  ]);
  const imported = await Promise.all(buffers.map((bytes, index) => store.importBytes(projectId, bytes, 'synthetic-' + index + '.png')));
  [large, small] = imported.map(({ assets }) => assets[0]!);
  await store.mutate(projectId, (draft) => {
    const garment = draft.garments[0]!;
    for (const angle of ['front', 'side', 'back'] as const) {
      Object.assign(garment.views[angle], { source: 'original', assetId: large.id });
    }
    garment.aux = [{ id: 'aux', assetId: small.id, label: '平铺', useIn: ['front'], mirrored: false }];
    garment.details = [{ id: 'detail', assetId: small.id, label: '纽扣', useIn: ['front'] }];
    Object.assign(draft.model.views.front, { source: 'original', assetId: large.id });
  }, 'synthetic T10 project');
  setStore(store);
});

beforeEach(() => {
  vi.clearAllMocks();
  requests.length = 0;
  respond = (request, response) => {
    if (request.path === '/v1/models') {
      json(response, { data: [{ id: 'z-fixture' }, { id: 'a-fixture' }] });
    } else if (request.path === '/v1/responses') {
      json(response, modelOutput(typeof request.body.input === 'string' ? 'OK' : JSON.stringify(output)));
    } else {
      json(response, { error: { message: 'unknown fake route' } }, 404);
    }
  };

  profile = {
    ...OPTIMIZER_PRESETS[0]!,
    baseUrl: origin + '/v1/',
    id: 'fixture-profile',
    name: '测试配置 A',
    model: MOCK_MODEL,
    hasKey: true,
    uploadConsented: true,
  };
  settings = defaultSettings({ dataDir: tempDir, comfyInstallDir: '' });
  settings.optimizer.profiles = [profile];
  settings.optimizer.activeProfileId = profile.id;
  settings.optimizer.proxy = { mode: 'direct', url: '' };
  settings.optimizer.maxImageEdge = 320;
  vi.mocked(getSettings).mockImplementation(async () => structuredClone(settings));
  vi.mocked(getOptimizerKey).mockImplementation(async (id) => id === profile.id ? SYNTHETIC_BEARER : OTHER_SYNTHETIC_BEARER);
  electron.fromPartition.mockReturnValue(electron);
  electron.fetch.mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (new URL(url).origin !== origin) throw new Error('T10 测试只允许连接本地假服务器');
    return fetch(input, init);
  });
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  setStore(projectStore);
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

describe('T10 服务配置与请求', () => {
  it('从指定配置获取排序后的模型列表，允许模型为空且未同意上传', async () => {
    const draft = { ...profile, id: 'other', model: '', uploadConsented: false };
    settings.optimizer.profiles.push(draft);
    expect(await optimizer.listModels(draft.id)).toEqual(['a-fixture', 'z-fixture']);
    expect(getOptimizerKey).toHaveBeenCalledExactlyOnceWith(draft.id);
    expect(requests).toEqual([expect.objectContaining({
      path: '/v1/models',
      method: 'GET',
      authorization: 'Bearer ' + OTHER_SYNTHETIC_BEARER,
      body: {},
    })]);
    expect(electron.fromPartition).toHaveBeenCalledExactlyOnceWith('persist:optimizer');
  });

  it('连通测试使用极小的纯文本请求，返回当前配置的元数据', async () => {
    profile.uploadConsented = false;
    expect(await optimizer.test()).toMatchObject({
      ok: true,
      profileId: profile.id,
      provider: profile.name,
      model: MOCK_MODEL,
      tookMs: expect.any(Number),
    });
    expect(requests).toEqual([expect.objectContaining({
      path: '/v1/responses',
      method: 'POST',
      authorization: 'Bearer ' + SYNTHETIC_BEARER,
      contentType: 'application/json',
      body: { model: MOCK_MODEL, input: expect.any(String), max_output_tokens: 64, store: false },
    })]);
  });

  it('显式测试另一配置时读取自己的凭据和模型', async () => {
    const other = { ...profile, id: 'other', name: '测试配置 B', model: 'other-vision' };
    settings.optimizer.profiles.push(other);
    expect(await optimizer.test(other.id)).toMatchObject({ profileId: other.id, provider: other.name, model: other.model });
    expect(requests[0]).toMatchObject({ authorization: 'Bearer ' + OTHER_SYNTHETIC_BEARER, body: { model: other.model } });
  });

  it('拒绝未设置当前配置或找不到指定配置的调用', async () => {
    settings.optimizer.activeProfileId = null;
    await expect(optimizer.test()).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_NOT_CONFIGURED' } });
    await expect(optimizer.listModels('missing')).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_NOT_CONFIGURED' } });
    expect(getOptimizerKey).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it('缺少密钥时指出配置名称', async () => {
    vi.mocked(getOptimizerKey).mockResolvedValue(null);
    await expect(optimizer.test()).rejects.toMatchObject({
      appError: { code: 'OPTIMIZER_NOT_CONFIGURED', message: expect.stringContaining(profile.name) },
    });
    expect(requests).toHaveLength(0);
  });

  it('模型为空时拒绝测试', async () => {
    profile.model = '';
    await expect(optimizer.test()).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_MODEL' } });
    expect(getOptimizerKey).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it.each(['anthropic', 'openai_compatible'] as const)('拒绝未接入的接口类型 %s', async (kind) => {
    profile.kind = kind;
    await expect(optimizer.listModels(profile.id)).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_KIND_UNSUPPORTED' } });
    expect(getOptimizerKey).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it('接口地址非法时不发请求', async () => {
    profile.baseUrl = 'file:///not-a-service';
    await expect(optimizer.test()).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_NETWORK' } });
    expect(electron.fetch).not.toHaveBeenCalled();
  });
});

describe('T10 服装描述', () => {
  it('未同意时报告准确张数和配置名，且不读图、不读密钥、不联网', async () => {
    profile.uploadConsented = false;
    const assetPath = vi.spyOn(store, 'assetPath');
    await expect(optimizer.describeGarment(projectId, 'g1', '')).rejects.toMatchObject({
      appError: { code: 'OPTIMIZER_NOT_CONSENTED', message: '本次将上传 5 张服装参考图到服务配置「测试配置 A」。' },
    });
    expect(assetPath).not.toHaveBeenCalled();
    expect(getOptimizerKey).not.toHaveBeenCalled();
    expect(electron.fetch).not.toHaveBeenCalled();
  });

  it('按标签发送五张 JPEG，只缩放超过上限的素材，并要求严格的双语 JSON', async () => {
    const assetPath = vi.spyOn(store, 'assetPath');
    const hint = '强调腰间褶量';
    const suggestion = await optimizer.describeGarment(projectId, 'g1', hint);
    expect(suggestion).toMatchObject({
      text: output.description_en,
      summaryZh: output.summary_zh,
      profileId: profile.id,
      provider: profile.name,
      model: MOCK_MODEL,
      tookMs: expect.any(Number),
    });

    expect(assetPath.mock.calls).toEqual([large.id, large.id, large.id, small.id, small.id].map(id => [projectId, id, 'full']));
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.authorization).toBe('Bearer ' + SYNTHETIC_BEARER);
    expect(request.body).toMatchObject({
      model: MOCK_MODEL,
      store: false,
      text: { format: {
        type: 'json_schema',
        name: 'garment_description',
        strict: true,
        schema: {
          type: 'object',
          properties: { description_en: { type: 'string' }, summary_zh: { type: 'string' } },
          required: ['description_en', 'summary_zh'],
          additionalProperties: false,
        },
      } },
    });
    expect(request.body.instructions).toContain('只描述目标服装本身');
    const messages = request.body.input as Exclude<RecordedRequest['body']['input'], string | undefined>;
    expect(messages.map(({ role }) => role)).toEqual(['user']);
    const { content } = messages[0]!;
    expect(content[0]).toMatchObject({ type: 'input_text', text: expect.stringContaining(hint) });
    expect(content.length).toBe(11);
    const labels = ['正面', '侧面', '背面', '辅助参考：平铺', '特写：纽扣'];
    for (const [index, label] of labels.entries()) {
      expect(content[1 + 2 * index]).toEqual({ type: 'input_text', text: label });
      const image = content[2 + 2 * index]!;
      expect(image.type).toBe('input_image');
      const data = image.image_url!.match(/^data:image\/jpeg;base64,(.+)$/);
      expect(data).not.toBeNull();
      const metadata = await sharp(Buffer.from(data![1]!, 'base64')).metadata();
      expect(metadata).toMatchObject(index < 3
        ? { format: 'jpeg', width: 320, height: 160 }
        : { format: 'jpeg', width: 80, height: 120 });
    }
  });

  it('文字润色不读图片、不要求上传同意', async () => {
    profile.uploadConsented = false;
    const assetPath = vi.spyOn(store, 'assetPath');
    await expect(optimizer.refineText(projectId, 'g1', '方领、收腰')).resolves.toMatchObject({ text: output.description_en });
    expect(assetPath).not.toHaveBeenCalled();
    expect(requests[0]!.body.input).toEqual([{
      role: 'user',
      content: [{ type: 'input_text', text: expect.stringContaining('方领、收腰') }],
    }]);
  });

  it('没有图片、目标服装不存在或文字为空时明确失败', async () => {
    const empty = await store.create({ name: '空服装任务', outfitType: 'dress' });
    await expect(optimizer.describeGarment(empty.id, 'g1', '')).rejects.toMatchObject({ appError: { code: 'NOT_READY' } });
    await expect(optimizer.describeGarment(empty.id, 'g2', '')).rejects.toMatchObject({ appError: { code: 'INVALID_COMMAND' } });
    await expect(optimizer.refineText(projectId, 'g1', '  ')).rejects.toMatchObject({ appError: { code: 'INVALID_COMMAND' } });
    expect(requests).toHaveLength(0);
  });

  it('图片解码失败时中止整次请求', async () => {
    vi.spyOn(store, 'assetPath').mockResolvedValueOnce(join(tempDir, 'not-an-image.png'));
    await expect(optimizer.describeGarment(projectId, 'g1', '')).rejects.toMatchObject({ appError: { code: 'ASSET_READ_FAILED' } });
    expect(requests).toHaveLength(0);
  });
});

describe('T10 响应错误', () => {
  it.each([
    [401, 'OPTIMIZER_AUTH'],
    [403, 'OPTIMIZER_AUTH'],
    [404, 'OPTIMIZER_MODEL'],
    [429, 'OPTIMIZER_RATE_LIMIT'],
    [500, 'OPTIMIZER_HTTP'],
  ])('HTTP %i → %s，detail 先脱敏再截断', async (status, code) => {
    const prefixLikeKey = 'sk-' + 'fake_for_T10';
    respond = (_request, response) => json(response, {
      error: { message: 'echo ' + SYNTHETIC_BEARER + ' ' + prefixLikeKey + ' ' + 'x'.repeat(800) },
    }, status);
    try {
      await optimizer.test();
      expect.unreachable('HTTP 错误没有被拦截');
    } catch (error) {
      expect(error).toMatchObject({ appError: { code, detail: expect.stringContaining('HTTP ' + status) } });
      const detail = (error as { appError: { detail: string } }).appError.detail;
      expect(detail).toContain('[已脱敏]');
      expect(detail).not.toContain(SYNTHETIC_BEARER);
      expect(detail).not.toContain(prefixLikeKey);
      expect(detail.length).toBeLessThanOrEqual(500);
    }
  });

  it('将图片输入能力不兼容映射为模型错误', async () => {
    respond = (_request, response) => json(response, {
      error: { message: 'Invalid content type. image_url is only supported by certain models.' },
    }, 400);
    await expect(optimizer.describeGarment(projectId, 'g1', '')).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_MODEL' } });
  });

  it('模型列表中的纯文本 HTTP 错误保留状态与原因', async () => {
    respond = (_request, response) => response.writeHead(502).end('local mock gateway error');
    await expect(optimizer.listModels(profile.id)).rejects.toMatchObject({
      appError: { code: 'OPTIMIZER_HTTP', detail: 'HTTP 502: local mock gateway error' },
    });
  });

  it('拒绝 2xx 非 JSON、无效模型列表和未完成的模型输出', async () => {
    respond = (_request, response) => response.writeHead(200).end('invalid JSON');
    await expect(optimizer.test()).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_BAD_OUTPUT', detail: 'invalid JSON' } });
    respond = (_request, response) => json(response, { data: [{ name: 'missing id' }] });
    await expect(optimizer.listModels(profile.id)).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_BAD_OUTPUT' } });
    respond = (_request, response) => json(response, { ...modelOutput('partial'), status: 'incomplete' });
    await expect(optimizer.test()).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_BAD_OUTPUT' } });
  });

  it.each([
    'non JSON output',
    '{"description_en":"missing summary"}',
    '{"description_en":12,"summary_zh":"错误类型"}',
    '{"description_en":" ","summary_zh":"空内容"}',
    JSON.stringify({ ...output, extra: true }),
  ])('拒绝不可用的结构化输出 %s', async (raw) => {
    respond = (_request, response) => json(response, modelOutput(raw));
    await expect(optimizer.refineText(projectId, 'g1', '方领')).rejects.toMatchObject({
      appError: { code: 'OPTIMIZER_BAD_OUTPUT', detail: raw },
    });
  });

  it('模型拒绝中回显的凭据不进入 IPC', async () => {
    respond = (_request, response) => json(response, { status: 'completed', output: [{
      type: 'message', role: 'assistant',
      content: [{ type: 'refusal', refusal: 'fixture refusal ' + SYNTHETIC_BEARER }],
    }] });
    await expect(optimizer.refineText(projectId, 'g1', '方领')).rejects.toMatchObject({
      appError: { code: 'OPTIMIZER_BAD_OUTPUT', detail: 'fixture refusal [已脱敏]' },
    });
  });

  it('拒绝服务端把凭据回填进结构化描述', async () => {
    respond = (_request, response) => json(response, modelOutput(JSON.stringify({ ...output, description_en: SYNTHETIC_BEARER })));
    await expect(optimizer.refineText(projectId, 'g1', '方领')).rejects.toMatchObject({
      appError: { code: 'OPTIMIZER_BAD_OUTPUT', detail: '服务返回的描述包含当前请求的凭据。' },
    });
  });

  it('收到响应头后，读取正文也受到超时限制', async () => {
    settings.optimizer.timeoutSec = 0.2;
    respond = (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.write('{');
    };
    await expect(optimizer.test()).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_TIMEOUT' } });
    expect(requests).toHaveLength(1);
  });

  it('连接中断映射为网络错误', async () => {
    respond = (_request, response) => response.destroy();
    await expect(optimizer.test()).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_NETWORK' } });
  });

  it('不把请求重新发送到 HTTP 重定向指向的地址', async () => {
    respond = (_request, response) => response.writeHead(307, { Location: origin + '/redirect-target' }).end();
    await expect(optimizer.describeGarment(projectId, 'g1', '')).rejects.toMatchObject({ appError: { code: 'OPTIMIZER_NETWORK' } });
    expect(requests.map(({ path }) => path)).toEqual(['/v1/responses']);
  });
});

describe('T10 专用代理', () => {
  it('按系统、直连和手动模式生成 Electron 参数，并拒绝空手动地址', () => {
    expect(proxyConfig({ mode: 'system', url: 'ignored' })).toEqual({ mode: 'system' });
    expect(proxyConfig({ mode: 'direct', url: 'ignored' })).toEqual({ mode: 'direct' });
    expect(proxyConfig({ mode: 'manual', url: ' http://127.0.0.1:7890 ' })).toEqual({ proxyRules: 'http://127.0.0.1:7890' });
    expect(() => proxyConfig({ mode: 'manual', url: '  ' })).toThrow(expect.objectContaining({
      appError: { code: 'OPTIMIZER_NETWORK', message: expect.stringContaining('代理地址'), detail: null, recovery: expect.any(String) },
    }));
  });

  it('等正在读正文的请求结束再切换代理，相同配置不会重复设置', async () => {
    settings.optimizer.proxy = { mode: 'system', url: '' };
    let finish!: () => void;
    const firstBodyReady = new Promise<void>((resolve) => {
      respond = (_request, response) => {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.flushHeaders();
        finish = () => response.end(JSON.stringify(modelOutput('OK')));
        resolve();
      };
    });
    const first = optimizer.test();
    await firstBodyReady;

    respond = (_request, response) => json(response, { data: [{ id: 'next' }] });
    settings.optimizer.proxy = { mode: 'manual', url: 'http://127.0.0.1:7890' };
    const second = optimizer.listModels(profile.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(electron.setProxy.mock.calls).toEqual([[{ mode: 'system' }]]);
    finish();
    await expect(first).resolves.toMatchObject({ ok: true });
    await expect(second).resolves.toEqual(['next']);
    await expect(optimizer.listModels(profile.id)).resolves.toEqual(['next']);
    expect(electron.setProxy.mock.calls).toEqual([[{ mode: 'system' }], [{ proxyRules: 'http://127.0.0.1:7890' }]]);
    expect(electron.closeAllConnections).toHaveBeenCalledTimes(2);
  });
});
