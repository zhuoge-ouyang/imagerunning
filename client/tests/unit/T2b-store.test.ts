import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS } from '@shared/constants';
import type { Project } from '@shared/types';
import { FileProjectStore } from '../../src/main/store';
import { MemoryProjectStore } from '../../src/main/store/memory';
import { renameWithRetry } from '../../src/main/store/persistence';

const { trashItem } = vi.hoisted(() => ({ trashItem: vi.fn() }));
vi.mock('electron', () => ({ shell: { trashItem } }));

let root: string;
let store: FileProjectStore;
const broadcast = vi.fn();
const updateSettings = vi.fn();
const code = (value: string) => ({ appError: expect.objectContaining({ code: value }) });

beforeEach(async () => {
  vi.resetAllMocks();
  root = await mkdtemp(join(tmpdir(), 'garment-studio-t2b-'));
  const services = {
    getSettings: vi.fn(),
    updateSettings,
    broadcast,
  };
  store = new FileProjectStore(root, services);
});

afterEach(async () => {
  vi.useRealTimers();
  await store.flush();
  await rm(root, { recursive: true, force: true });
});

function jpeg(orientation = 1) {
  return sharp({ create: { width: 900, height: 360, channels: 3, background: 'steelblue' } })
    .withMetadata({ orientation }).jpeg().toBuffer();
}

function makeProject(name = '测试任务') {
  return store.create({ name, outfitType: 'top' });
}

function projectFile(id: string) {
  return join(store.projectDir(id), 'project.json');
}

async function disk(id: string): Promise<Project> {
  return JSON.parse(await readFile(projectFile(id), 'utf8'));
}

describe('T2b 保存前沿、后沿与退出', () => {
  it('空闲编辑在 150 毫秒内返回且落盘，后沿读取最新数据', async () => {
    const { id } = await makeProject();
    broadcast.mockClear();
    const started = performance.now();
    await store.rename(id, '前沿');
    expect(performance.now() - started).toBeLessThan(150);
    expect((await disk(id)).name).toBe('前沿');

    const next = store.rename(id, '后沿');
    expect((await store.get(id)).name).toBe('后沿');
    expect((await store.open(id)).name).toBe('后沿');
    expect((await store.list())[0]?.name).toBe('后沿');
    expect((await disk(id)).name).toBe('前沿');
    await next;
    expect((await disk(id)).name).toBe('后沿');
    expect(updateSettings).toHaveBeenCalledWith({ ui: { lastProjectId: id } });
  });

  it('一次前沿与 300 毫秒内的十次编辑合并为两次写入', async () => {
    const { id } = await makeProject();
    broadcast.mockClear();
    await store.rename(id, '前沿');
    const burst = Array.from({ length: 10 }, (_, i) => store.rename(id, `批次 ${i + 1}`));
    expect((await store.get(id)).name).toBe('批次 10');
    await Promise.all(burst);
    const updates = broadcast.mock.calls.filter(([name]) => name === 'project:changed');
    expect(updates.map(([, value]) => value.project.name)).toEqual(['前沿', '批次 10']);
    expect(JSON.parse(await readFile(`${projectFile(id)}.bak`, 'utf8')).name).toBe('前沿');
    expect((await disk(id)).name).toBe('批次 10');
  });

  it('退出取消后可以继续修改，下次退出仍会刷盘', async () => {
    const { id } = await makeProject();
    const app = new EventEmitter();
    const quitEvents: string[] = [];
    const quit = vi.fn(() => {
      const event = { preventDefault: vi.fn() };
      app.emit('before-quit', event);
      expect(event.preventDefault).not.toHaveBeenCalled();
      // 模拟窗口关闭被阻止，应用仍在运行。
      quitEvents.push('canceled');
    });
    const errorBox = vi.fn();
    store.registerQuitHandler(Object.assign(app, { quit }) as unknown as Electron.App,
      { showErrorBox: errorBox } as unknown as Electron.Dialog);
    await store.rename(id, '首写');
    for (const name of ['退出待写一', '退出待写二']) {
      const save = store.rename(id, name);
      const event = { preventDefault: vi.fn() };
      app.emit('before-quit', event);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      await save;
      await setImmediate();
      expect((await disk(id)).name).toBe(name);
    }
    expect(quitEvents).toEqual(['canceled', 'canceled']);
    expect(errorBox).not.toHaveBeenCalled();
  });

  it.each(['query-session-end', 'session-end'])('Windows %s 同步刷盘', async (name) => {
    const { id } = await makeProject();
    const app = new EventEmitter();
    const window = new EventEmitter();
    store.registerQuitHandler(app as unknown as Electron.App, { showErrorBox: vi.fn() } as unknown as Electron.Dialog);
    app.emit('browser-window-created', {}, window);
    await store.rename(id, '首写');
    const pending = store.rename(id, '关机前修改');
    expect((await store.get(id)).name).toBe('关机前修改');
    expect((await disk(id)).name).toBe('首写');
    window.emit(name, {});
    const { readFileSync } = await import('node:fs');
    expect(JSON.parse(readFileSync(projectFile(id), 'utf8')).name).toBe('关机前修改');
    await pending;
  });
});

describe('T2b 损坏隔离与文件重试', () => {
  it('只隔离损坏任务，检查备份并恢复后广播，同时保留损坏原文件', async () => {
    const healthy = await makeProject('正常');
    const affected = await makeProject('可恢复');
    const interrupted = await makeProject('中断');
    const invalid = await makeProject('备份无效');
    const damagedBytes = '{ "incomplete": ';
    const affectedFile = projectFile(affected.id);
    await writeFile(`${affectedFile}.bak`, JSON.stringify(affected));
    await writeFile(affectedFile, damagedBytes);
    await writeFile(`${projectFile(invalid.id)}.bak`, JSON.stringify({ name: '坏备份' }));
    await writeFile(projectFile(invalid.id), '{}');
    const { rename } = await import('node:fs/promises');
    await rename(projectFile(interrupted.id), `${projectFile(interrupted.id)}.bak`);
    await writeFile(`${projectFile(interrupted.id)}.tmp`, '{');
    const onlyTmp = store.projectDir('only-tmp');
    await mkdir(onlyTmp);
    await writeFile(join(onlyTmp, 'project.json.tmp'), '{');

    expect((await store.list()).map(({ id }) => id)).toEqual([healthy.id]);
    expect(await store.listDamaged()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: affected.id, name: affected.name, canRestore: true, updatedAt: expect.any(String) }),
      expect.objectContaining({ id: interrupted.id, reason: '检测到未完成的写入', canRestore: true }),
      expect.objectContaining({ id: invalid.id, canRestore: false }),
      expect.objectContaining({ id: 'only-tmp', name: null, canRestore: false }),
    ]));
    await expect(store.restoreFromBackup(invalid.id)).rejects.toMatchObject(code('PROJECT_CORRUPT'));
    broadcast.mockClear();
    expect(await store.restoreFromBackup(affected.id)).toEqual(affected);
    const archive = (await readdir(store.projectDir(affected.id))).find((name) =>
      /^project\.json\.corrupt-\d{14}$/.test(name));
    expect(archive).toBeDefined();
    expect(await readFile(join(store.projectDir(affected.id), archive!), 'utf8')).toBe(damagedBytes);
    expect(await store.listDamaged()).not.toContainEqual(expect.objectContaining({ id: affected.id }));
    expect(broadcast).toHaveBeenCalledWith('project:changed', { project: affected });
    expect(broadcast).toHaveBeenCalledWith('projects:listChanged', {
      projects: expect.arrayContaining([expect.objectContaining({ id: affected.id }), expect.objectContaining({ id: healthy.id })]),
    });
    expect(await store.restoreFromBackup(interrupted.id)).toEqual(interrupted);
    trashItem.mockImplementation((path: string) => rename(path, join(root, 'test-trash')));
    await store.remove(invalid.id);
    expect(trashItem).toHaveBeenCalledWith(store.projectDir(invalid.id));
    expect((await store.listDamaged()).map(({ id }) => id)).toEqual(['only-tmp']);
  });

  it('对三种 Windows 临时文件锁退避，其他错误立即传播', async () => {
    const error = (code: string) => Object.assign(new Error(code), { code });
    const move = vi.fn<typeof import('node:fs/promises').rename>().mockRejectedValueOnce(error('EPERM'))
      .mockRejectedValueOnce(error('EBUSY')).mockRejectedValueOnce(error('EACCES')).mockResolvedValueOnce();
    await renameWithRetry('from', 'to', move);
    expect(move.mock.calls).toEqual(Array.from({ length: 4 }, () => ['from', 'to']));
    move.mockReset().mockRejectedValue(error('ENOENT'));
    await expect(renameWithRetry('from', 'to', move)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(move).toHaveBeenCalledOnce();
    vi.useFakeTimers();
    move.mockReset().mockRejectedValue(error('EBUSY'));
    const retry = expect(renameWithRetry('from', 'to', move)).rejects.toMatchObject({ code: 'EBUSY' });
    await vi.runAllTimersAsync();
    await retry;
    expect(move).toHaveBeenCalledTimes(10);
  });
});

describe('T2b 图片约束与演示一致性', () => {
  it('按 EXIF 6 在登记和 WebP 缩略图中摆正图片', async () => {
    const { id } = await makeProject();
    const image = await jpeg(6);
    const { assets, warnings } = await store.importBytes(id, image, 'phone.jpg');
    expect(assets[0]).toMatchObject({ width: 360, height: 900 });
    expect(warnings[0]?.code).toBe('LOW_RES_REF');
    const thumb = await store.assetPath(id, assets[0]!.id, 'thumb');
    expect(await sharp(await readFile(thumb)).metadata()).toMatchObject({ width: 128, height: 320, format: 'webp' });
  });

  it('限制字节和像素，超限文件不影响同批合法素材', async () => {
    const { id } = await makeProject();
    const files = ['bytes.jpg', 'pixels.png', 'good.jpg'].map((name) => join(root, name));
    await writeFile(files[0]!, '');
    await truncate(files[0]!, LIMITS.maxImportBytes + 1);
    const pixels = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'white' } }).png().toBuffer();
    pixels.writeUInt32BE(10_001, 16);
    pixels.writeUInt32BE(10_000, 20);
    pixels.writeUInt32BE(crc32(pixels.subarray(12, 29)), 29);
    await writeFile(files[1]!, pixels);
    await writeFile(files[2]!, await jpeg());
    const result = await store.importFiles(id, files);
    expect(result.assets).toHaveLength(1);
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'ASSET_UNSUPPORTED', message: expect.stringContaining('64 MB') }),
      expect.objectContaining({ code: 'ASSET_UNSUPPORTED', message: expect.stringContaining('1 亿像素') }),
    ]);
    await expect(store.importBytes(id, new Uint8Array(LIMITS.maxImportBytes + 1), 'bytes.jpg'))
      .rejects.toMatchObject(code('ASSET_UNSUPPORTED'));
  });

  it('演示模式可新增和删除合法辅助参考，同时保留源图片', async () => {
    const demo = new MemoryProjectStore([], { rootDir: join(root, 'demo') });
    const { id } = await demo.create({ name: '演示', outfitType: 'top' });
    const [asset] = (await demo.importBytes(id, await jpeg(), 'ref.jpg')).assets;
    const added = await demo.applyEdit(id, {
      type: 'addAux', garmentId: 'g1', assetId: asset!.id, label: '参考', useIn: ['side'],
    });
    const auxId = added.garments[0]!.aux[0]!.id;
    const updated = await demo.applyEdit(id, { type: 'removeAux', garmentId: 'g1', auxId });
    expect(updated.garments[0]!.aux).toEqual([]);
    expect(updated.assets[asset!.id]).toEqual(asset);
  });
});
