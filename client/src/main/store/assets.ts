import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, open, writeFile } from 'node:fs/promises';
import { dirname, join, win32 } from 'node:path';
import { LIMITS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { ImportResult } from '@shared/ipc';
import type { Asset, AssetOrigin, ImageMime, Project } from '@shared/types';
import { toAppError } from '../ipc/channels';
import { missing, projectIo, renameWithRetry } from './persistence';
import { referenceResolutionWarning } from '@shared/rules';
import { ASSET_ID_PATTERN, describe, invalidCommand } from './validation';

const MIME_EXT: Record<ImageMime, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

export function emptyImportResult(): ImportResult {
  return { assets: [], warnings: [], errors: [] };
}

function matchesAt(data: Uint8Array, offset: number, bytes: readonly number[]): boolean {
  if (data.length < offset + bytes.length) return false;
  return bytes.every((byte, i) => data[offset + i] === byte);
}

/** 按文件头识别图片格式；不是 PNG / JPEG / WebP 时返回 null */
function sniffImageMime(data: Uint8Array): ImageMime | null {
  if (matchesAt(data, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (matchesAt(data, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // RIFF....WEBP
  if (matchesAt(data, 0, [0x52, 0x49, 0x46, 0x46]) && matchesAt(data, 8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

function toBuffer(input: unknown, label: string): Buffer {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  throw invalidCommand(`${label}：图片数据必须是 Uint8Array`);
}

function enforceImportBytes(bytes: number, label: string): void {
  if (bytes > LIMITS.maxImportBytes) {
    throw new StudioError(makeError('ASSET_UNSUPPORTED', label, { message: '图片文件不能超过 64 MB。' }));
  }
}

async function readImageSize(data: Buffer, label: string, imported: boolean): Promise<{ width: number; height: number }> {
  try {
    const { default: sharp } = await import('sharp');
    // 只读元数据，先取尺寸再返回明确的产品上限错误。
    const meta = await sharp(data, { limitInputPixels: false }).metadata();
    if (!meta.width || !meta.height) throw new Error('读不到图片尺寸');
    if (imported && meta.width * meta.height > LIMITS.maxImportPixels) {
      throw new StudioError(makeError('ASSET_UNSUPPORTED', label, { message: '图片不能超过 1 亿像素。' }));
    }
    return { width: meta.autoOrient.width, height: meta.autoOrient.height };
  } catch (err) {
    if (err instanceof StudioError) throw err;
    throw new StudioError(makeError('ASSET_READ_FAILED', `${label}：${describe(err)}`));
  }
}

export function importFileName(fileName: unknown): string {
  if (typeof fileName !== 'string') throw invalidCommand('fileName 必须包含文件名');
  const name = win32.basename(fileName.trim());
  if (!name) throw invalidCommand('fileName 必须包含文件名');
  return name;
}

export function generatedOrigin(origin: AssetOrigin): Extract<AssetOrigin, { type: 'generated' }> {
  if (origin?.type !== 'generated' || typeof origin.jobId !== 'string' || !origin.jobId ||
      typeof origin.resultId !== 'string' || !origin.resultId) {
    throw invalidCommand('生成素材需要作业 id 和结果 id');
  }
  return { type: 'generated', jobId: origin.jobId, resultId: origin.resultId };
}

export function assetFile(dir: string, asset: Asset): string {
  if (!asset || typeof asset.id !== 'string' || !ASSET_ID_PATTERN.test(asset.id) ||
      !Object.hasOwn(MIME_EXT, asset.mime) || asset.file !== `assets/${asset.id}.${MIME_EXT[asset.mime]}`) {
    throw new StudioError(makeError('PROJECT_CORRUPT', '素材记录的文件名、哈希或类型无效'));
  }
  return join(dir, asset.file);
}

export async function copyAssetFiles(source: string, destination: string, assets: Record<string, Asset>): Promise<void> {
  try {
    await mkdir(join(destination, 'assets'), { recursive: true });
    for (const asset of Object.values(assets)) {
      await copyFile(assetFile(source, asset), assetFile(destination, asset));
    }
  } catch (err) {
    if (err instanceof StudioError) throw err;
    throw projectIo('复制任务素材失败', err);
  }
}

function appendAsset(result: ImportResult, asset: Asset, label: string): void {
  if (result.assets.some(({ id }) => id === asset.id)) return;
  result.assets.push(asset);
  const message = referenceResolutionWarning(asset, label, 'unassigned');
  if (message) result.warnings.push({ code: 'LOW_RES_REF', angle: null, message });
}

export async function storeAsset(project: Project, dir: string, input: unknown, origin: AssetOrigin, label: string) {
  const buffer = toBuffer(input, label);
  const imported = origin.type !== 'generated';
  if (imported) enforceImportBytes(buffer.byteLength, label);
  const data = Buffer.from(buffer);
  const mime = sniffImageMime(data);
  if (!mime) throw new StudioError(makeError('ASSET_UNSUPPORTED', `${label}：文件头不是 PNG、JPEG 或 WebP`));
  const id = createHash('sha256').update(data).digest('hex');
  const existing = project.assets[id];
  if (existing) {
    try {
      await access(assetFile(dir, existing));
    } catch (err) {
      if (!missing(err)) throw err;
      throw new StudioError(makeError('ASSET_READ_FAILED', `任务已登记素材 ${id}，但找不到原图`));
    }
    return { value: existing, changed: false };
  }
  const { width, height } = await readImageSize(data, label, imported);
  const asset: Asset = {
    id, file: `assets/${id}.${MIME_EXT[mime]}`, mime, width, height, bytes: data.byteLength, origin,
    createdAt: new Date().toISOString(),
  };
  const path = assetFile(dir, asset);
  try {
    const tmp = `${path}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(tmp, data, { flush: true });
    await renameWithRetry(tmp, path);
  } catch (err) {
    throw projectIo(`写入素材 ${id} 失败`, err);
  }
  project.assets[id] = asset;
  return { value: asset, changed: true };
}

export async function importImage(project: Project, dir: string, input: Uint8Array, origin: AssetOrigin, label: string) {
  const { value: asset, changed } = await storeAsset(project, dir, input, origin, label);
  const result = emptyImportResult();
  appendAsset(result, asset, label);
  return { value: result, changed };
}

export async function importImageFiles(project: Project, dir: string, paths: string[]) {
  if (!Array.isArray(paths) || !paths.every((file) => typeof file === 'string')) {
    throw invalidCommand('importFiles 需要文件路径数组');
  }
  const result = emptyImportResult();
  let changed = false;
  for (const path of paths) {
    const name = win32.basename(path);
    try {
      const data = await readImportFile(path, name);
      const stored = await storeAsset(project, dir, data, { type: 'import', fileName: name }, name);
      changed ||= stored.changed;
      appendAsset(result, stored.value, name);
    } catch (err) {
      result.errors.push(toAppError(err));
    }
  }
  return { value: result, changed };
}

async function readImportFile(path: string, label: string): Promise<Buffer> {
  try {
    const handle = await open(path, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new StudioError(makeError('ASSET_READ_FAILED', `${label}：不是普通文件`));
      enforceImportBytes(info.size, label);
      // 最多读到已检查的文件长度，再探测一个字节，避免文件增长后失控分配。
      const data = Buffer.allocUnsafe(info.size + 1);
      let length = 0;
      while (length < data.length) {
        const { bytesRead } = await handle.read(data, length, data.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      enforceImportBytes(length, label);
      if (length !== info.size) throw new StudioError(makeError('ASSET_READ_FAILED', `${label}：文件在读取时发生变化`));
      return data.subarray(0, length);
    } finally {
      await handle.close();
    }
  } catch (err) {
    if (err instanceof StudioError) throw err;
    // 仅记录文件名，系统错误消息可能包含原始路径。
    throw new StudioError(makeError('ASSET_READ_FAILED', `${label}：${(err as NodeJS.ErrnoException).code ?? 'READ'}`));
  }
}

export async function pickImageFiles(): Promise<string[]> {
  const { BrowserWindow, dialog } = await import('electron');
  const options: Electron.OpenDialogOptions = {
    title: '导入图片',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '图片（PNG、JPG、WebP）', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  };
  const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  return picked.canceled ? [] : picked.filePaths;
}

// Electron 45 使用异步 ClipboardItem 接口。
export async function readClipboardImage(): Promise<Uint8Array> {
  const { clipboard } = await import('electron');
  const items = await clipboard.read();
  const item = items.find((entry) => entry.types.includes('image/png'));
  if (!item) throw new StudioError(makeError('CLIPBOARD_EMPTY'));
  const blob = await item.getType('image/png');
  enforceImportBytes(blob.size, '剪贴板图片');
  const data = new Uint8Array(await blob.arrayBuffer());
  if (data.byteLength === 0) throw new StudioError(makeError('CLIPBOARD_EMPTY'));
  return data;
}
