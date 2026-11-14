/**
 * T0 第 2 段单测：IPC 通道映射、错误转换、设置合并、空任务工厂、提示词拼接桩、内存存储。
 * 这里不 import electron：被测代码都在不依赖 electron 的文件里（内存存储只在剪贴板、文件框时才加载 electron）。
 */
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ANGLES, COMFY_DEFAULTS, EMPTY_CHECKLIST, LIMITS, OPTIMIZER_PRESETS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import { IPC } from '@shared/ipc';
import { CONTRACT_VERSION, type Angle, type OutfitType, type PromptCompileInput } from '@shared/types';
import { parseChannel, resolveHandlers, toAppError } from '../../src/main/ipc/channels';
import { compilePrompt } from '../../src/main/prompt/compile';
import { defaultSettings, mergeSettings } from '../../src/main/settings/pure';
import { createEmptyProject } from '../../src/main/store/factory';
import { MemoryProjectStore } from '../../src/main/store/memory';

const NOW = '2026-11-14T08:30:00.000Z';
const CHANNELS = Object.values(IPC);
/** 1×1 PNG */
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return err instanceof StudioError ? err.appError.code : `非 StudioError：${String(err)}`;
  }
  return '没有抛错';
}

describe('IPC 通道', () => {
  it('parseChannel 能解析 Object.values(IPC) 的全部通道，且「命名空间.方法」不重复', () => {
    const keys = CHANNELS.map((channel) => {
      const { namespace, method } = parseChannel(channel);
      expect(`studio:${namespace}.${method}`).toBe(channel);
      return `${namespace}.${method}`;
    });
    expect(new Set(keys).size).toBe(CHANNELS.length);
  });

  it('parseChannel 拒绝格式不对的通道', () => {
    expect(() => parseChannel('studio:app')).toThrow();
    expect(() => parseChannel('studio-event:app.info')).toThrow();
    expect(() => parseChannel('app.info')).toThrow();
  });

  it('resolveHandlers：函数齐全时逐个绑定；缺函数时直接抛错并指出通道', async () => {
    const backend: Record<string, Record<string, (...args: unknown[]) => unknown>> = {};
    for (const channel of CHANNELS) {
      const { namespace, method } = parseChannel(channel);
      (backend[namespace] ??= {})[method] = (...args: unknown[]) => `${channel}:${args.length}`;
    }
    const handlers = resolveHandlers(backend);
    expect(handlers.map((h) => h.channel)).toEqual(CHANNELS);
    expect(await handlers[0]!.fn(1, 2)).toBe(`${CHANNELS[0]}:2`);
    delete backend['gpu']!['release'];
    expect(() => resolveHandlers(backend)).toThrow(/studio:gpu\.release/);
  });
});

describe('toAppError', () => {
  it('StudioError → 取出 appError', () => {
    const appError = makeError('PROJECT_NOT_FOUND', 'id=1');
    expect(toAppError(new StudioError(appError))).toBe(appError);
  });

  it('AppError → 原样返回', () => {
    const appError = makeError('EXPORT_IO');
    expect(toAppError(appError)).toBe(appError);
  });

  it('其他异常 → UNKNOWN，detail 为堆栈或字符串', () => {
    const fromError = toAppError(new Error('磁盘满了'));
    expect(fromError.code).toBe('UNKNOWN');
    expect(fromError.detail).toContain('磁盘满了');
    expect(fromError.detail).toContain('at ');
    expect(toAppError('纯字符串')).toMatchObject({ code: 'UNKNOWN', detail: '纯字符串' });
  });
});

describe('设置', () => {
  const base = defaultSettings({ dataDir: 'D:\\数据', comfyInstallDir: 'D:\\tools\\MiniMax-H3-Image' });

  it('defaultSettings', () => {
    expect(base.comfy.pythonExe).toBe('D:\\tools\\MiniMax-H3-Image\\.venv\\Scripts\\python.exe');
    expect(base.comfy.mainPy).toBe('D:\\tools\\MiniMax-H3-Image\\ComfyUI-0.45.0\\main.py');
    expect(base.comfy.args).toEqual([...COMFY_DEFAULTS.args]);
    expect(base.comfy.autoStart).toBe(false);
    expect(base.gpu).toEqual({ watchPorts: [8188], checkOnStartup: true });
    expect(base.optimizer).toEqual({
      profiles: [],
      activeProfileId: null,
      proxy: { mode: 'system', url: '' },
      maxImageEdge: LIMITS.optimizerMaxImageEdge,
      timeoutSec: 60,
    });
    expect(base.export).toEqual({ lastDir: null, naming: 'zh', keepMetadata: true });
    expect(defaultSettings({ dataDir: 'x', comfyInstallDir: '' }).comfy.pythonExe).toBe('');
  });

  it('mergeSettings：深合并、数组整体替换、忽略 undefined、剔除 --auto-launch、不改 base', () => {
    const merged = mergeSettings(base, {
      comfy: {
        url: 'http://127.0.0.1:9000',
        args: ['--auto-launch', '--port', '9000', '--auto-launch=true'],
        model: { steps: 8 },
      },
      gpu: { watchPorts: [8191] },
      optimizer: { proxy: { mode: 'manual', url: ' http://127.0.0.1:7890 ' }, timeoutSec: undefined },
    });
    expect(merged.comfy.url).toBe('http://127.0.0.1:9000');
    expect(merged.comfy.installDir).toBe(base.comfy.installDir);
    expect(merged.comfy.args).toEqual(['--port', '9000']);
    expect(merged.comfy.model).toEqual({ ...base.comfy.model, steps: 8 });
    expect(merged.gpu).toEqual({ watchPorts: [8191], checkOnStartup: true });
    expect(merged.optimizer.proxy).toEqual({ mode: 'manual', url: 'http://127.0.0.1:7890' });
    expect(merged.optimizer.timeoutSec).toBe(60);
    expect(base.optimizer.proxy).toEqual({ mode: 'system', url: '' });
    expect(base.comfy.url).toBe(COMFY_DEFAULTS.url);
    expect(base.gpu.watchPorts).toEqual([8188]);
    expect(mergeSettings(base, {}).comfy.args).not.toContain('--auto-launch');
  });

  it('mergeSettings：结构不符时抛 StudioError', () => {
    expect(() => mergeSettings(base, { comfy: 'oops' } as never)).toThrow(StudioError);
  });

  it('多服务配置（D13）：保存配置、当前配置必须存在、丢弃旧版字段、非法值报错', () => {
    const preset = OPTIMIZER_PRESETS[0]!;
    expect(preset.kind).toBe('openai');
    const chatgpt = { id: 'p1', name: preset.name, kind: preset.kind, baseUrl: preset.baseUrl, model: ' gpt-x ', hasKey: false, uploadConsented: false };
    const merged = mergeSettings(base, { optimizer: { profiles: [chatgpt], activeProfileId: 'p1' } });
    expect(merged.optimizer.profiles).toEqual([{ ...chatgpt, model: 'gpt-x' }]);
    expect(merged.optimizer.activeProfileId).toBe('p1');

    // 当前配置指向不存在的配置时置为 null；删除配置后同理
    expect(mergeSettings(base, { optimizer: { profiles: [chatgpt], activeProfileId: 'nope' } }).optimizer.activeProfileId).toBeNull();
    expect(mergeSettings(merged, { optimizer: { profiles: [] } }).optimizer.activeProfileId).toBeNull();

    // 旧版单服务字段被丢弃，不报错
    const legacy = mergeSettings(base, {
      optimizer: { provider: 'none', baseUrl: '', model: '', hasKey: false, uploadConsented: false },
    } as never);
    expect(Object.keys(legacy.optimizer).sort()).toEqual(['activeProfileId', 'maxImageEdge', 'profiles', 'proxy', 'timeoutSec']);

    // 非法值一律报错，不静默改值
    const bad = (optimizer: unknown) => () => mergeSettings(base, { optimizer } as never);
    expect(bad({ profiles: [{ ...chatgpt, kind: 'foo' }] })).toThrow(StudioError);
    expect(bad({ profiles: [chatgpt, { ...chatgpt }] })).toThrow(StudioError);
    expect(bad({ profiles: [{ ...chatgpt, name: ' ' }] })).toThrow(StudioError);
    expect(bad({ profiles: 'p1' })).toThrow(StudioError);
    expect(bad({ proxy: { mode: 'bogus' } })).toThrow(StudioError);
    expect(bad({ timeoutSec: -1 })).toThrow(StudioError);
  });
});

describe('createEmptyProject', () => {
  const cases: Array<[OutfitType, Array<[string, string, string, string]>]> = [
    ['top', [['g1', 'single', 'top', '上衣']]],
    ['pants', [['g1', 'single', 'pants', '裤装']]],
    ['skirt', [['g1', 'single', 'skirt', '半身裙']]],
    ['dress', [['g1', 'single', 'dress', '连衣裙']]],
    [
      'top+pants',
      [
        ['g1', 'upper', 'top', '上衣'],
        ['g2', 'lower', 'pants', '裤装'],
      ],
    ],
    [
      'top+skirt',
      [
        ['g1', 'upper', 'top', '上衣'],
        ['g2', 'lower', 'skirt', '半身裙'],
      ],
    ],
  ];

  for (const [outfitType, expected] of cases) {
    it(`${outfitType}：服装数量、角色与默认值正确`, () => {
      const project = createEmptyProject({ name: '测试', outfitType }, 'P1', NOW);
      expect(project.garments.map((g) => [g.id, g.role, g.category, g.name])).toEqual(expected);
      expect(project.contractVersion).toBe(CONTRACT_VERSION);
      expect(project.prompt.fittingTemplateId).toBe(`fitting/${outfitType}@1`);
      expect(project.prompt.outputPresetId).toBe('output/keep-background@1');
      expect(project.output).toEqual({
        width: 0,
        height: 0,
        candidates: LIMITS.defaultCandidates,
        seedMode: 'fixed',
        seed: 5942031,
      });
      expect(project.model).toMatchObject({ name: '模特', wearing: '', libraryId: null });
      for (const angle of ANGLES) {
        expect(project.model.views[angle].source).toBe('empty');
        for (const garment of project.garments) expect(garment.views[angle].source).toBe('empty');
        expect(project.angles[angle]).toMatchObject({ enabled: true, selectedResultId: null, review: 'none', reviewNote: '' });
        expect(project.angles[angle].checklist).toEqual(EMPTY_CHECKLIST);
        expect(project.angles[angle].checklist).not.toBe(EMPTY_CHECKLIST);
        expect(project.prompt.perAngle[angle]).toBe('');
        expect(project.prompt.fixTags[angle]).toEqual([]);
      }
      expect([project.assets, project.jobs, project.results, project.exports]).toEqual([{}, {}, {}, []]);
    });
  }
});

describe('compilePrompt（T0 桩）', () => {
  it('按 服装描述 → 通用补充 → 角度补充 拼接，跳过空段', () => {
    const project = createEmptyProject({ name: '测试', outfitType: 'top+skirt' }, 'P1', NOW);
    project.garments[0]!.description = 'a blue oxford shirt';
    project.garments[1]!.description = ' a black pleated skirt ';
    project.prompt.common = 'keep the face unchanged';
    project.prompt.perAngle.side = 'the model faces left';
    const input = (angle: Angle): PromptCompileInput => ({
      kind: 'fitting',
      angle,
      outfitType: project.outfitType,
      model: { wearing: project.model.wearing, facing: 'unknown' },
      garments: project.garments,
      textOnly: [],
      inputs: [],
      prompt: project.prompt,
    });
    const side = compilePrompt(input('side'));
    expect(side.prompt).toBe(
      'a blue oxford shirt\na black pleated skirt\n\nkeep the face unchanged\n\nthe model faces left',
    );
    expect(side.parts).toEqual({
      template: '',
      garment: 'a blue oxford shirt\na black pleated skirt',
      common: 'keep the face unchanged',
      angle: 'the model faces left',
      output: '',
      fixes: '',
    });
    expect(side.warnings).toEqual([]);
    expect(compilePrompt(input('front')).prompt).toBe('a blue oxford shirt\na black pleated skirt\n\nkeep the face unchanged');
  });
});

describe('MemoryProjectStore', () => {
  let root = '';
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('新建、导入去重、编辑、列表、复制、删除', async () => {
    root = await mkdtemp(join(tmpdir(), 'garment-studio-t0-'));
    const store = new MemoryProjectStore([], { rootDir: root });
    const project = await store.create({ name: ' 蓝色衬衫 ', outfitType: 'top+pants' });
    expect(project.name).toBe('蓝色衬衫');
    expect(project.id).toMatch(/^[0-9A-Z]{26}$/);

    const png = new Uint8Array(Buffer.from(PNG_1X1, 'base64'));
    const first = await store.importBytes(project.id, png, 'front.png');
    const asset = first.assets[0]!;
    expect(asset.id).toMatch(/^[0-9a-f]{64}$/);
    expect(asset).toMatchObject({
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: png.byteLength,
      file: `assets/${asset.id}.png`,
      origin: { type: 'import', fileName: 'front.png' },
    });
    const again = await store.importBytes(project.id, png, 'copy.png');
    expect(again.assets[0]!.id).toBe(asset.id);
    expect(Object.keys((await store.get(project.id)).assets)).toEqual([asset.id]);
    expect(await errorCode(store.importBytes(project.id, new Uint8Array([1, 2, 3]), 'a.txt'))).toBe('ASSET_UNSUPPORTED');

    await store.applyEdit(project.id, { type: 'assignSlot', target: { type: 'model' }, angle: 'front', assetId: asset.id });
    const edited = await store.applyEdit(project.id, { type: 'setOutput', patch: { candidates: 4 } });
    expect(edited.model.views.front).toMatchObject({ source: 'original', assetId: asset.id });
    expect(edited.output.candidates).toBe(4);
    expect(await errorCode(store.applyEdit(project.id, { type: 'setOutput', patch: { candidates: 9 } }))).toBe(
      'INVALID_COMMAND',
    );
    expect(await errorCode(store.applyEdit(project.id, { type: 'removeAux', garmentId: 'g1', auxId: 'x' }))).toBe(
      'NOT_IMPLEMENTED',
    );
    expect((await store.get(project.id)).output.candidates).toBe(4);

    const [summary] = await store.list();
    expect(summary).toMatchObject({
      id: project.id,
      thumb: { projectId: project.id, assetId: asset.id },
      progress: { front: 'none', side: 'none', back: 'none' },
    });

    const copy = await store.duplicate(project.id, { name: '黑色裤子', keep: ['model'] });
    expect(copy.model.views.front.assetId).toBe(asset.id);
    expect(Object.keys(copy.assets)).toEqual([asset.id]);
    expect(copy.output.candidates).toBe(LIMITS.defaultCandidates);
    const copiedFile = await store.assetPath(copy.id, asset.id, 'thumb');
    expect(copiedFile).toBe(join(root, copy.id, 'assets', `${asset.id}.png`));
    expect((await stat(copiedFile)).size).toBe(png.byteLength);

    await store.remove(project.id);
    expect((await store.list()).map((s) => s.id)).toEqual([copy.id]);
    expect(await errorCode(store.open(project.id))).toBe('PROJECT_NOT_FOUND');
  });
});
