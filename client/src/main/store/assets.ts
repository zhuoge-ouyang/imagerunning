import { makeError, StudioError } from '@shared/errors';
import type { ImportResult } from '@shared/ipc';
import type { ImageMime } from '@shared/types';
import { describe, invalidCommand } from './validation';

export const MIME_EXT: Record<ImageMime, string> = {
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
export function sniffImageMime(data: Uint8Array): ImageMime | null {
  if (matchesAt(data, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (matchesAt(data, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // RIFF....WEBP
  if (matchesAt(data, 0, [0x52, 0x49, 0x46, 0x46]) && matchesAt(data, 8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

export function toBuffer(input: unknown, label: string): Buffer {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  throw invalidCommand(`${label}：图片数据必须是 Uint8Array`);
}

export async function readImageSize(data: Buffer, label: string): Promise<{ width: number; height: number }> {
  try {
    const { default: sharp } = await import('sharp');
    const meta = await sharp(data).metadata();
    if (!meta.width || !meta.height) throw new Error('读不到图片尺寸');
    // EXIF 方向 5–8 需要旋转 90°：显示尺寸要交换宽高
    return (meta.orientation ?? 1) >= 5
      ? { width: meta.height, height: meta.width }
      : { width: meta.width, height: meta.height };
  } catch (err) {
    throw new StudioError(makeError('ASSET_READ_FAILED', `${label}：${describe(err)}`));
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
  const data = new Uint8Array(await blob.arrayBuffer());
  if (data.byteLength === 0) throw new StudioError(makeError('CLIPBOARD_EMPTY'));
  return data;
}
