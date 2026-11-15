import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ANGLES } from '@shared/constants';
import type { ExportRequest } from '@shared/ipc';
import type { Angle, AppSettings, Result } from '@shared/types';
import { run } from '../../src/main/export';
import { getSettings, updateSettings } from '../../src/main/settings';
import { defaultSettings } from '../../src/main/settings/pure';
import { getStore, setStore } from '../../src/main/store';
import { MemoryProjectStore } from '../../src/main/store/memory';

vi.mock('electron', () => ({ shell: {} }));
vi.mock('../../src/main/settings', () => ({ getSettings: vi.fn(), updateSettings: vi.fn() }));

const originalStore = getStore();
const request: ExportRequest = { angles: [...ANGLES], dir: null, contactSheet: false, allowUnapproved: false };
const parameters = Buffer.from('parameters\0test prompt and seed', 'utf8');
const time = '2026-11-15T08:00:00.000Z';
let root: string;
let store: MemoryProjectStore;
let settings: AppSettings;

function pngTextChunk() {
  const typeAndData = Buffer.concat([Buffer.from('tEXt', 'ascii'), parameters]);
  const bytes = Buffer.alloc(12 + parameters.length);
  bytes.writeUInt32BE(parameters.length);
  typeAndData.copy(bytes, 4);
  bytes.writeUInt32BE(crc32(typeAndData), bytes.length - 4);
  return bytes;
}

function pngChunks(png: Buffer): Array<{ type: string; data: Buffer }> {
  const chunks = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    chunks.push({ type: png.toString('ascii', offset + 4, offset + 8), data: png.subarray(offset + 8, offset + 8 + length) });
    offset += length + 12;
  }
  return chunks;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-T7-export-'));
  store = new MemoryProjectStore([], { rootDir: root });
  setStore(store);
  settings = defaultSettings({ dataDir: root, comfyInstallDir: '' });
  vi.mocked(getSettings).mockImplementation(async () => structuredClone(settings));
  vi.mocked(updateSettings).mockImplementation(async (patch) => {
    settings = { ...settings, export: { ...settings.export, ...patch.export } };
    return structuredClone(settings);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  setStore(originalStore);
  await rm(root, { recursive: true, force: true });
});

async function seed(name = '连衣裙') {
  const { id } = await store.create({ name, outfitType: 'dress' });
  const frames = {
    front: [20, 40, '#ff0000'],
    side: [30, 30, '#00ff00'],
    back: [10, 20, '#0000ff'],
  } as const;
  const images = {} as Record<Angle, Buffer>;
  const results = {} as Record<Angle, Result>;
  for (const angle of ANGLES) {
    const [width, height, background] = frames[angle];
    const plain = await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
    images[angle] = Buffer.concat([plain.subarray(0, -12), pngTextChunk(), plain.subarray(-12)]);
    const asset = await store.saveGeneratedAsset(id, images[angle], {
      type: 'generated', resultId: angle, jobId: 'job-' + angle,
    });
    results[angle] = {
      id: angle, jobId: 'job-' + angle, kind: 'fitting', angle, target: null, assetId: asset.id,
      seed: 42, candidateIndex: 0, hashes: { refs: 'r', prompt: 'p', settings: 's' },
      inferred: false, durationMs: 100, createdAt: time,
    };
  }
  await store.mutate(id, (project) => {
    project.results = { ...results, older: { ...results.front, id: 'older', assetId: results.side.assetId } };
    for (const angle of ANGLES) {
      project.angles[angle].selectedResultId = angle;
      project.angles[angle].review = 'approved';
    }
  }, 'test:seed');
  return { id, images, results };
}

it('转义 Windows 文件名、按角度命名、导出所选结果并保存记录', async () => {
  const { id, images } = await seed('试:穿/换\\装<1>|*?"');
  const exported = await run(id, { ...request, angles: ['back', 'front', 'front'] });
  expect(exported.dir).toBe(join(root, id, 'exports'));
  expect(exported.files).toEqual([
    { angle: 'front', fileName: '试_穿_换_装_1______正面.png', resultId: 'front' },
    { angle: 'back', fileName: '试_穿_换_装_1______背面.png', resultId: 'back' },
  ]);
  expect(await readFile(join(exported.dir, exported.files[0].fileName))).toEqual(images.front);
  expect((await store.get(id)).exports).toEqual([exported]);
  expect(settings.export.lastDir).toBe(exported.dir);
});

it('英文后缀并发导出时分配 _2、_3，原文件内容不变', async () => {
  const { id, images } = await seed('CON.黑裙');
  settings.export.naming = 'en';
  const dir = join(root, 'custom');
  const target = { ...request, angles: ['front'] as Angle[], dir };
  const first = await run(id, target);
  const both = await Promise.all([run(id, target), run(id, target)]);
  expect(first.files[0].fileName).toBe('_CON.黑裙_front.png');
  expect(both.map((record) => record.files[0].fileName).sort()).toEqual(['_CON.黑裙_front_2.png', '_CON.黑裙_front_3.png']);
  expect(await readFile(join(dir, first.files[0].fileName))).toEqual(images.front);
  expect((await store.get(id)).exports).toHaveLength(3);
  expect(settings.export.lastDir).toBe(dir);
});

it('仅导出启用角度的已通过成片，显式允许时可导出待审核和需返修', async () => {
  const { id } = await seed();
  await store.applyEdit(id, { type: 'setReview', angle: 'side', review: 'pending' });
  await store.applyEdit(id, { type: 'setReview', angle: 'back', review: 'needs_fix', note: '核对衣长' });
  expect((await run(id, request)).files.map(({ angle }) => angle)).toEqual(['front']);
  expect((await run(id, { ...request, allowUnapproved: true })).files.map(({ angle }) => angle)).toEqual(ANGLES);
  await store.applyEdit(id, { type: 'selectResult', angle: 'front', resultId: 'older' });
  await store.applyEdit(id, { type: 'setAngleEnabled', angle: 'side', enabled: false });
  expect((await run(id, { ...request, allowUnapproved: true })).files.map(({ resultId }) => resultId)).toEqual(['older', 'back']);
  await expect(run(id, request)).rejects.toMatchObject({ appError: { code: 'EXPORT_NOTHING' } });
});

it('保留原 PNG 文本块，关闭后重编码且像素不变', async () => {
  const { id, images } = await seed();
  const target = { ...request, angles: ['front'] as Angle[] };
  const kept = await run(id, target);
  const raw = await readFile(join(kept.dir, kept.files[0].fileName));
  expect(raw).toEqual(images.front);
  expect(pngChunks(raw)).toContainEqual({ type: 'tEXt', data: parameters });
  settings.export.keepMetadata = false;
  const cleaned = await run(id, target);
  const encoded = await readFile(join(cleaned.dir, cleaned.files[0].fileName));
  expect(pngChunks(encoded).filter(({ type }) => /^(tEXt|zTXt|iTXt)$/.test(type))).toEqual([]);
  expect(await sharp(encoded).raw().toBuffer()).toEqual(await sharp(raw).raw().toBuffer());
});

it('按正侧背输出等高白色间隔拼板，少于三张时明确报错', async () => {
  const { id } = await seed();
  const exported = await run(id, { ...request, angles: ['back', 'front', 'side'], contactSheet: true });
  expect(exported.files.map(({ angle }) => angle)).toEqual(['front', 'side', 'back', 'sheet']);
  const name = exported.files[3].fileName;
  expect(name).toBe('连衣裙_三视图.png');
  const { data, info } = await sharp(await readFile(join(exported.dir, name))).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  expect(info).toMatchObject({ width: 112, height: 40, channels: 3 });
  const pixel = (x: number) => [...data.subarray(x * 3, (x + 1) * 3)];
  expect([pixel(0), pixel(20), pixel(36), pixel(76), pixel(92)]).toEqual([
    [255, 0, 0], [255, 255, 255], [0, 255, 0], [255, 255, 255], [0, 0, 255],
  ]);
  await expect(run(id, { ...request, angles: ['front'], contactSheet: true }))
    .rejects.toMatchObject({ appError: { code: 'EXPORT_NOTHING' } });
});

it('目录或素材读写失败返回 EXPORT_IO 并清理本次已写文件', async () => {
  const { id, results } = await seed();
  const blocked = join(root, 'file');
  await writeFile(blocked, 'regular file');
  await expect(run(id, { ...request, dir: blocked })).rejects.toMatchObject({ appError: { code: 'EXPORT_IO' } });
  await unlink(await store.assetPath(id, results.side.assetId, 'full'));
  await expect(run(id, request)).rejects.toMatchObject({ appError: { code: 'EXPORT_IO' } });
  expect(await readdir(join(root, id, 'exports'))).toEqual([]);
  expect((await store.get(id)).exports).toEqual([]);
});

it('任务记录保存失败时回收本次文件并保留已有重名文件', async () => {
  const { id, images } = await seed();
  const first = await run(id, { ...request, angles: ['front'] });
  vi.spyOn(store, 'mutate').mockRejectedValueOnce(new Error('project write failed'));
  await expect(run(id, request)).rejects.toMatchObject({ appError: { code: 'EXPORT_IO' } });
  expect(await readdir(first.dir)).toEqual(['连衣裙_正面.png']);
  expect(await readFile(join(first.dir, '连衣裙_正面.png'))).toEqual(images.front);
  expect((await store.get(id)).exports).toEqual([first]);
});
