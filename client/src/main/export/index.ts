import { constants } from 'node:fs';
import { copyFile, mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { shell } from 'electron';
import sharp from 'sharp';
import { ulid } from 'ulid';
import { ANGLES, ANGLE_FILE_SUFFIX } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { ExportRequest } from '@shared/ipc';
import type { Angle, ExportRecord, Id, Project, Result } from '@shared/types';
import { getSettings, updateSettings } from '../settings';
import { getStore } from '../store';
import { contactSheet } from './sheet';

function describe(error: unknown): string {
  if (error instanceof StudioError && error.appError.detail) return error.message + '\n' + error.appError.detail;
  return error instanceof Error ? error.message : String(error);
}

function selectedResult(project: Project, angle: Angle, allowUnapproved: boolean): Result | undefined {
  const { enabled, review, selectedResultId } = project.angles[angle];
  if (!enabled || !selectedResultId || (!allowUnapproved && review !== 'approved')) return;
  const result = project.results[selectedResultId];
  if (result?.angle === angle && result.kind === 'fitting') return result;
}

function safeStem(name: string): string {
  const cleaned = name.replace(/[\x00-\x1f\\/:*?"<>|]/g, '_');
  // Windows 也保留设备名后接扩展名（例如 CON.png_正面）。
  return /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*\./i.test(cleaned) ? '_' + cleaned : cleaned;
}

async function writeUnique(
  dir: string, stem: string, content: string | Buffer, created: string[],
): Promise<string> {
  for (let index = 1; ; index += 1) {
    const fileName = stem + (index === 1 ? '' : '_' + index) + '.png';
    const target = join(dir, fileName);
    try {
      // 以排他方式写入，两个导出请求同时遇到相同文件名时也不会覆盖。
      if (typeof content === 'string') {
        await copyFile(content, target, constants.COPYFILE_EXCL);
        created.push(target);
      } else {
        const file = await open(target, 'wx');
        created.push(target);
        try {
          await file.writeFile(content);
        } finally {
          await file.close();
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    return fileName;
  }
}

export async function run(projectId: Id, request: ExportRequest): Promise<ExportRecord> {
  if (!request || !Array.isArray(request.angles) || request.angles.some((angle) => !ANGLES.includes(angle)) ||
      typeof request.allowUnapproved !== 'boolean' || typeof request.contactSheet !== 'boolean' ||
      (request.dir !== null && (typeof request.dir !== 'string' || !isAbsolute(request.dir)))) {
    throw new StudioError(makeError('INVALID_COMMAND', '导出需要有效的角度、选项和绝对目录。'));
  }

  const store = getStore();
  const project = await store.get(projectId);
  const chosen = ANGLES.flatMap((angle) => {
    const result = request.angles.includes(angle) && selectedResult(project, angle, request.allowUnapproved);
    return result ? [result] : [];
  });
  if (!chosen.length) throw new StudioError(makeError('EXPORT_NOTHING'));
  if (request.contactSheet && chosen.length !== ANGLES.length) {
    throw new StudioError(makeError('EXPORT_NOTHING', '三视图拼板需要三个可导出的角度。', {
      message: '无法生成三视图拼板。',
      recovery: '选中三个可导出的角度，或取消三视图拼板。',
    }));
  }

  const { export: prefs } = await getSettings();
  const dir = request.dir === null ? join(store.projectDir(projectId), 'exports') : resolve(request.dir);
  const record: ExportRecord = { id: ulid(), at: new Date().toISOString(), dir, files: [] };
  const stem = safeStem(project.name);
  const created: string[] = [];
  let action = '准备导出目录';

  try {
    await mkdir(dir, { recursive: true });
    const sources: string[] = [];
    for (const { angle, assetId, id } of chosen) {
      action = '导出' + ANGLE_FILE_SUFFIX.zh[angle];
      const source = await store.assetPath(projectId, assetId, 'full');
      sources.push(source);
      // PNG 原样复制以保留 ComfyUI 文本块；其他历史素材必须编码成真实 PNG。
      const keepOriginal = prefs.keepMetadata && project.assets[assetId]?.mime === 'image/png';
      const content = keepOriginal ? source : await sharp(await readFile(source)).autoOrient().png().toBuffer();
      const fileName = await writeUnique(dir, stem + '_' + ANGLE_FILE_SUFFIX[prefs.naming][angle], content, created);
      record.files.push({ angle, resultId: id, fileName });
    }
    if (request.contactSheet) {
      action = '生成三视图拼板';
      const fileName = await writeUnique(dir, stem + '_三视图', await contactSheet(sources), created);
      record.files.push({ angle: 'sheet', resultId: null, fileName });
    }

    action = '保存导出记录';
    await store.mutate(projectId, (draft) => {
      if (chosen.some(({ angle, id }) => selectedResult(draft, angle, request.allowUnapproved)?.id !== id)) {
        throw new Error('导出期间选中的成片或审核状态发生变化，请重新选择后再导出。');
      }
      draft.exports.push(record);
    }, 'export');
  } catch (error) {
    // 失败时清理本次排他创建的文件，保留此前的导出。
    const cleanup = await Promise.allSettled(created.map((file) => unlink(file)));
    const cleanupErrors = cleanup.flatMap((item, index) => item.status === 'rejected'
      ? ['无法清理 ' + created[index] + '：' + describe(item.reason)] : []);
    throw new StudioError(makeError('EXPORT_IO', [action + '：' + describe(error), ...cleanupErrors].join('\n')));
  }

  try {
    await updateSettings({ export: { lastDir: dir } });
  } catch (error) {
    throw new StudioError(makeError('EXPORT_IO', describe(error), {
      message: 'PNG 和导出记录已保存，但无法记住导出目录。',
      recovery: '可在「' + dir + '」查看本次文件。检查设置目录的写入权限。',
    }));
  }
  return record;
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
