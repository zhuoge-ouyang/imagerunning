/**
 * 导出门面：导出成片由 T7 实现；打开文件夹在 T0 已可用
 */
import { stat } from 'node:fs/promises';
import { shell } from 'electron';
import { makeError, StudioError } from '@shared/errors';
import type { ExportRequest } from '@shared/ipc';
import type { ExportRecord, Id } from '@shared/types';
import { notImplemented } from '../util/notImplemented';

export async function run(_projectId: Id, _request: ExportRequest): Promise<ExportRecord> {
  return notImplemented('exporter.run', 'T7');
}

/** 在资源管理器里打开文件夹。只接受已存在的文件夹，避免把可执行文件路径交给 shell.openPath */
export async function openFolder(dir: string): Promise<void> {
  if (typeof dir !== 'string' || dir.trim() === '') {
    throw new StudioError(makeError('EXPORT_IO', '没有指定要打开的文件夹'));
  }
  const info = await stat(dir).catch((err: unknown) => {
    throw new StudioError(makeError('EXPORT_IO', `无法访问 ${dir}：${err instanceof Error ? err.message : String(err)}`));
  });
  if (!info.isDirectory()) throw new StudioError(makeError('EXPORT_IO', `不是文件夹：${dir}`));
  const message = await shell.openPath(dir);
  if (message) throw new StudioError(makeError('EXPORT_IO', `无法打开文件夹 ${dir}：${message}`));
}
