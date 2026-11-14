import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { FileProjectStore, getStore } from '../../src/main/store';

const { settings, clipboard, dialog, trashItem } = vi.hoisted(() => ({
  settings: { getSettings: vi.fn(), updateSettings: vi.fn() },
  clipboard: { read: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  trashItem: vi.fn(),
}));
vi.mock('../../src/main/settings', () => settings);
vi.mock('electron', () => ({
  clipboard, dialog, shell: { trashItem },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
}));

const code = (value: string) => ({ appError: expect.objectContaining({ code: value }) });
let root: string;
let store: FileProjectStore;

function image(format: 'png' | 'jpeg' | 'webp', width = 800, height = 600, background = 'steelblue') {
  return sharp({ create: { width, height, channels: 3, background } }).toFormat(format).toBuffer();
}

beforeEach(async () => {
  vi.resetAllMocks();
  root = await mkdtemp(join(tmpdir(), 'garment-studio-t2-'));
  settings.getSettings.mockResolvedValue({ dataDir: root });
  store = new FileProjectStore(root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await store.flush();
  await rm(root, { recursive: true, force: true });
});

describe('T2 任务持久化', () => {
  it('真实模式门面、默认设置目录、环境变量覆盖与最近打开记录', async () => {
    expect(getStore()).toBeInstanceOf(FileProjectStore);
    const configured = new FileProjectStore();
    expect(await configured.list()).toEqual([]);
    const original = await configured.create({ name: ' 设置目录 ', outfitType: 'dress' });
    expect(original.name).toBe('设置目录');
    expect(await readdir(configured.projectDir(original.id))).toEqual(['assets', 'exports', 'project.json', 'thumbs']);
    expect(await configured.open(original.id)).toEqual(original);
    expect(settings.updateSettings).toHaveBeenCalledWith({ ui: { lastProjectId: original.id } });

    vi.stubEnv('STUDIO_DATA_DIR', join(root, 'override'));
    const overridden = new FileProjectStore();
    expect(await overridden.list()).toEqual([]);
    const project = await overridden.create({ name: '测试目录', outfitType: 'top' });
    expect(overridden.projectDir(project.id)).toBe(join(root, 'override', 'projects', project.id));
    expect(await store.list()).toEqual([expect.objectContaining({ id: original.id })]);
  });

  it('两条并发编辑合并写入，回滚抛错草稿，退出刷盘后重开一致', async () => {
    const original = await store.create({ name: '原任务', outfitType: 'top' });
    const failed = store.mutate(original.id, (draft) => {
      draft.model.name = '不能保存';
      throw new Error('作业取消');
    }, 'test abort');
    const first = store.rename(original.id, '新任务名');
    const second = store.applyEdit(original.id, { type: 'setPrompt', common: '保留原背景' });
    await expect(failed).rejects.toThrow('作业取消');
    await store.flush();
    const [, edited] = await Promise.all([first, second]);
    const file = join(store.projectDir(original.id), 'project.json');
    expect(JSON.parse(await readFile(`${file}.bak`, 'utf8'))).toEqual(original);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(edited);
    await expect(access(`${file}.tmp`)).rejects.toMatchObject({ code: 'ENOENT' });
    const reopen = new FileProjectStore(root);
    expect(await reopen.get(original.id)).toEqual(edited);
    expect(edited).toMatchObject({ name: '新任务名', model: { name: '模特' }, prompt: { common: '保留原背景' } });
  });

  it('用 300ms 窗口合并连续修改并在返回前保存', async () => {
    const original = await store.create({ name: '原任务', outfitType: 'top' });
    const first = store.rename(original.id, '新名称');
    const second = store.applyEdit(original.id, { type: 'setOutput', patch: { candidates: 3 } });
    const [, edited] = await Promise.all([first, second]);
    expect(edited).toMatchObject({ name: '新名称', output: { candidates: 3 } });
    expect(await store.get(original.id)).toEqual(edited);
    const file = join(store.projectDir(original.id), 'project.json');
    expect(JSON.parse(await readFile(`${file}.bak`, 'utf8'))).toEqual(original);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(edited);
  });

  it('退出事件等待正在排队的修改，刷盘完成后才继续退出', async () => {
    const original = await store.create({ name: '原任务', outfitType: 'top' });
    const events: Array<(event: { preventDefault(): void }) => void> = [];
    const quit = vi.fn(() => {
      const second = { preventDefault: vi.fn() };
      events[0]!(second);
      expect(second.preventDefault).not.toHaveBeenCalled();
    });
    const app = {
      on: (_name: string, listener: typeof events[number]) => events.push(listener),
      quit,
    } as unknown as Electron.App;
    const dialog = { showErrorBox: vi.fn() };
    store.registerQuitHandler(app, dialog as unknown as Electron.Dialog);
    const pending = store.rename(original.id, '退出前修改');
    const first = { preventDefault: vi.fn() };
    events[0]!(first);
    expect(first.preventDefault).toHaveBeenCalledOnce();
    expect(quit).not.toHaveBeenCalled();
    const edited = await pending;
    await setImmediate();
    expect(quit).toHaveBeenCalledOnce();
    expect(dialog.showErrorBox).not.toHaveBeenCalled();
    expect(await new FileProjectStore(root).get(original.id)).toEqual(edited);
  });

  it('模拟只写了 .tmp、移走正式文件、以及正式 JSON 损坏，备份由显式恢复', async () => {
    const original = await store.create({ name: '原任务', outfitType: 'top' });
    const edited = await store.rename(original.id, '已提交的任务');
    const file = join(store.projectDir(original.id), 'project.json');
    const reopen = new FileProjectStore(root);
    await writeFile(`${file}.tmp`, '{ "name": "未提交"');
    expect(await reopen.get(original.id)).toEqual(edited);
    // 模拟写入器已经把正式文件移走，尚未来得及提交 .tmp。
    await rename(file, `${file}.bak`);
    await expect(reopen.get(original.id)).rejects.toMatchObject(code('PROJECT_CORRUPT'));
    expect(await reopen.restoreFromBackup(original.id)).toEqual(edited);

    await writeFile(file, '{}');
    await expect(reopen.open(original.id)).rejects.toMatchObject({
      appError: { code: 'PROJECT_CORRUPT', recovery: expect.stringContaining('project.json.bak') },
    });
    expect(await reopen.restoreFromBackup(original.id)).toEqual(edited);
    expect(await reopen.get(original.id)).toEqual(edited);
    expect(JSON.parse(await readFile(`${file}.bak`, 'utf8'))).toEqual(edited);
  });

  it('只有未提交的 .tmp 时返回损坏，不采用临时内容', async () => {
    const dir = store.projectDir('crash');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'project.json.tmp'), '{');
    await expect(store.get('crash')).rejects.toMatchObject(code('PROJECT_CORRUPT'));
    await expect(store.restoreFromBackup('crash')).rejects.toMatchObject(code('PROJECT_CORRUPT'));
    await expect(store.get('missing')).rejects.toMatchObject(code('PROJECT_NOT_FOUND'));
  });

  it('保存失败报告 PROJECT_IO，正式文件保持上次成功状态', async () => {
    const original = await store.create({ name: '原任务', outfitType: 'top' });
    const file = join(store.projectDir(original.id), 'project.json');
    await mkdir(`${file}.tmp`);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(store.rename(original.id, '不能保存')).rejects.toMatchObject(code('PROJECT_IO'));
      expect(await store.get(original.id)).toEqual(original);
    } finally {
      log.mockRestore();
    }
  });

  it('更新列表排序，调用 Electron 回收站接口且失败时保留任务', async () => {
    const first = await store.create({ name: '甲', outfitType: 'dress' });
    const second = await store.create({ name: '乙', outfitType: 'top' });
    await store.rename(first.id, '更新后的甲');
    expect((await store.list()).map(({ id }) => id)).toEqual([first.id, second.id]);
    trashItem.mockRejectedValueOnce(new Error('回收站不可用'));
    await expect(store.remove(first.id)).rejects.toMatchObject(code('PROJECT_IO'));
    expect((await store.list()).some(({ id }) => id === first.id)).toBe(true);
    trashItem.mockImplementation(async (path: string) => rename(path, join(root, 'test-trash')));
    await store.remove(first.id);
    expect(trashItem).toHaveBeenLastCalledWith(store.projectDir(first.id));
    expect((await store.list()).map(({ id }) => id)).toEqual([second.id]);
    await expect(store.get(first.id)).rejects.toMatchObject(code('PROJECT_NOT_FOUND'));
  });
});

describe('T2 素材存储', () => {
  it('按文件头识别 PNG/JPEG/WebP，sha256 去重，并按需生成 WebP 缩略图', async () => {
    const project = await store.create({ name: '图片', outfitType: 'top' });
    const png = await image('png');
    const [one, repeated, jpeg, webp] = await Promise.all([
      store.importBytes(project.id, png, 'C:\\Example\\素材.bin'),
      store.importBytes(project.id, png, 'duplicate.png'),
      store.importBytes(project.id, await image('jpeg', 768, 800), 'jpg.png'),
      store.importBytes(project.id, await image('webp'), 'webp.png'),
    ]);
    const asset = one.assets[0]!;
    expect(asset).toMatchObject({
      id: expect.stringMatching(/^[a-f0-9]{64}$/), mime: 'image/png', width: 800, height: 600,
      origin: { type: 'import', fileName: '素材.bin' },
    });
    expect(one.warnings).toEqual([expect.objectContaining({ code: 'LOW_RES_REF' })]);
    expect(repeated.assets).toEqual(one.assets);
    expect(jpeg.assets[0]!.mime).toBe('image/jpeg');
    expect(jpeg.warnings).toEqual([]);
    expect(webp.assets[0]!.mime).toBe('image/webp');
    const dir = store.projectDir(project.id);
    expect(await readdir(join(dir, 'assets'))).toHaveLength(3);
    expect(await readdir(join(dir, 'thumbs'))).toEqual([]);
    expect(await readFile(await store.assetPath(project.id, asset.id, 'full'))).toEqual(png);
    const paths = await Promise.all([
      store.assetPath(project.id, asset.id, 'thumb'), store.assetPath(project.id, asset.id, 'thumb'),
    ]);
    expect(paths).toEqual([join(dir, 'thumbs', `${asset.id}.webp`), join(dir, 'thumbs', `${asset.id}.webp`)]);
    expect(await sharp(await readFile(paths[0])).metadata()).toMatchObject({ format: 'webp', width: 320, height: 240 });
    await expect(store.importBytes(project.id, new Uint8Array([1, 2, 3]), 'fake.jpg'))
      .rejects.toMatchObject(code('ASSET_UNSUPPORTED'));
    await expect(store.importBytes(project.id, png.subarray(0, 10), 'broken.png'))
      .rejects.toMatchObject(code('ASSET_READ_FAILED'));
    await expect(store.get('..')).rejects.toMatchObject(code('INVALID_COMMAND'));
  });

  it('系统文件选择支持多选，批量错误逐项返回，剪贴板使用异步 PNG', async () => {
    const project = await store.create({ name: '批量图片', outfitType: 'top' });
    const data = await image('png', 12, 12);
    const file = join(root, 'example.tmp');
    await writeFile(file, data);
    await writeFile(join(root, 'bad.gif'), 'GIF89a');
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await store.pickAndImport(project.id)).toEqual({ assets: [], warnings: [], errors: [] });
    dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: false, filePaths: [file, file, join(root, 'bad.gif'), join(root, 'absent.png')],
    });
    const result = await store.pickAndImport(project.id);
    expect(dialog.showOpenDialog).toHaveBeenCalledWith(expect.objectContaining({
      properties: ['openFile', 'multiSelections'],
    }));
    expect(result.assets).toHaveLength(1);
    expect(result.warnings).toHaveLength(1);
    expect(result.errors.map(({ code: errorCode }) => errorCode)).toEqual(['ASSET_UNSUPPORTED', 'ASSET_READ_FAILED']);
    expect(result.errors[1]!.detail).toBe('absent.png：ENOENT');
    clipboard.read.mockResolvedValueOnce([]);
    await expect(store.importClipboard(project.id)).rejects.toMatchObject(code('CLIPBOARD_EMPTY'));
    clipboard.read.mockResolvedValueOnce([{
      types: ['image/png'], getType: () => new Blob([Buffer.from(data)]),
    }]);
    expect((await store.importClipboard(project.id)).assets).toEqual(result.assets);
    const newData = await image('png', 19, 21);
    clipboard.read.mockResolvedValueOnce([{
      types: ['image/png'], getType: () => new Blob([Buffer.from(newData)]),
    }]);
    expect((await store.importClipboard(project.id)).assets[0]).toMatchObject({ origin: { type: 'paste' } });
  });

  it('复制仅保存保留对象引用的素材，生成图记录来源，作业、结果和导出不复制', async () => {
    const source = await store.create({ name: '源', outfitType: 'top+pants' });
    const bytes = await image('png', 768, 800);
    const jobId = 'demo-job';
    const [model, garment, discarded, generated] = await Promise.all([
      store.importBytes(source.id, bytes, 'model.png').then((result) => result.assets[0]!),
      store.importBytes(source.id, await image('jpeg', 768, 800), 'garment.jpg').then((result) => result.assets[0]!),
      store.importBytes(source.id, await image('webp', 40, 50), 'unused.webp').then((result) => result.assets[0]!),
      store.saveGeneratedAsset(source.id, await image('png', 20, 35), { type: 'generated', jobId, resultId: 'result' }),
    ]);
    expect(generated.origin).toEqual({ type: 'generated', jobId, resultId: 'result' });
    await Promise.all([
      store.applyEdit(source.id, { type: 'assignSlot', target: { type: 'model' }, angle: 'front', assetId: model.id }),
      store.applyEdit(source.id, { type: 'addDetail', garmentId: 'g2', assetId: garment.id, label: '纽扣', useIn: ['side'] }),
      store.applyEdit(source.id, { type: 'setOutput', patch: { width: 1024 } }),
      store.applyEdit(source.id, { type: 'setPrompt', common: 'neutral background' }),
      store.mutate(source.id, (draft) => {
        draft.results.result = {
          id: 'result', jobId, kind: 'fitting', angle: 'front', target: null, assetId: generated.id,
          seed: 1, candidateIndex: 0, hashes: { refs: '', prompt: '', settings: '' }, inferred: false,
          durationMs: 1, createdAt: source.createdAt,
        };
        draft.angles.front.selectedResultId = 'result';
        draft.angles.front.review = 'approved';
        draft.exports.push({ id: 'export', at: source.createdAt, dir: 'example', files: [] });
      }, 'record result'),
    ]);
    const one = await store.duplicate(source.id, { name: '仅模特', keep: ['model'] });
    expect(Object.keys(one.assets)).toEqual([model.id]);
    expect(await readdir(join(store.projectDir(one.id), 'assets'))).toEqual([`${model.id}.png`]);
    const all = await store.duplicate(source.id, { name: '保留参考', keep: ['model', 'garments', 'prompt', 'output'] });
    expect(Object.keys(all.assets)).toEqual([model.id, garment.id]);
    expect(all).toMatchObject({ jobs: {}, results: {}, exports: [], prompt: { common: 'neutral background' }, output: { width: 1024 } });
    expect(all.angles.front).toMatchObject({ selectedResultId: null, review: 'none' });
    expect(all.assets[discarded.id]).toBeUndefined();
    expect(all.assets[generated.id]).toBeUndefined();
    expect(await readFile(await store.assetPath(all.id, model.id, 'full'))).toEqual(bytes);
  });
});
