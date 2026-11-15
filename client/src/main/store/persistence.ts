import { renameSync, writeFileSync } from 'node:fs';
import { access, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ANGLES, OUTFIT_LAYOUT } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import { CONTRACT_VERSION, type DamagedProject, type Id, type Project } from '@shared/types';
import { describe, invalidCommand } from './validation';

const PROJECT_FILE = 'project.json';
const FILE_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

export function projectIo(action: string, error: unknown): StudioError {
  return new StudioError(makeError('PROJECT_IO', `${action}：${describe(error)}`));
}

/** 同步操作可供关机会话复用；平时遇到短暂文件锁时异步退避。 */
export async function retryFileLock<T>(operation: () => T | Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      if (attempt >= 10 || !FILE_LOCK_CODES.has((err as NodeJS.ErrnoException | null)?.code ?? '')) throw err;
      await delay(Math.min(20 * 2 ** (attempt - 1), 500));
    }
  }
}

export function renameWithRetry(from: string, to: string, move = rename): Promise<void> {
  return retryFileLock(() => move(from, to));
}

export async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if (missing(err)) return undefined;
    throw projectIo(`读取 ${file} 失败`, err);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function views(value: unknown): boolean {
  return record(value) && ANGLES.every((angle) => record(value[angle]));
}

function slotViews(value: unknown): boolean {
  return record(value) && ANGLES.every((angle) => {
    const slot = value[angle];
    return record(slot) && ['empty', 'original', 'ai_fill', 'text_only'].includes(String(slot.source)) &&
      (slot.assetId === null || typeof slot.assetId === 'string') &&
      typeof slot.textDescription === 'string' && typeof slot.mirrored === 'boolean';
  });
}

function decodeProject(text: string, id: Id, file: string): Project {
  try {
    const project: unknown = JSON.parse(text);
    if (!record(project) || project.id !== id || project.contractVersion !== CONTRACT_VERSION ||
        typeof project.name !== 'string' || typeof project.updatedAt !== 'string' ||
        !Number.isFinite(Date.parse(project.updatedAt)) ||
        typeof project.createdAt !== 'string' || typeof project.outfitType !== 'string' ||
        !Object.hasOwn(OUTFIT_LAYOUT, project.outfitType) ||
        !record(project.model) || !slotViews(project.model.views) || !Array.isArray(project.garments) ||
        !project.garments.every((garment: unknown) => (
          record(garment) && slotViews(garment.views) && Array.isArray(garment.aux) && Array.isArray(garment.details)
        )) ||
        !record(project.prompt) || !record(project.output) || !views(project.angles) ||
        !record(project.assets) || !record(project.jobs) || !record(project.results) || !Array.isArray(project.exports)) {
      throw new Error('结构不符合当前任务契约，或任务 id 不匹配');
    }
    return project as unknown as Project;
  } catch (err) {
    throw new StudioError(makeError('PROJECT_CORRUPT', `${file}：${describe(err)}`));
  }
}

export async function loadProject(dir: string, id: Id): Promise<Project> {
  const file = join(dir, PROJECT_FILE);
  const data = await readOptional(file);
  if (data !== undefined) return decodeProject(data, id, file);
  // 中断的提交可能留下备份或临时文件。读取时保持现场，交给显式恢复流程。
  if (await readOptional(`${file}.bak`) !== undefined || await readOptional(`${file}.tmp`) !== undefined) {
    throw new StudioError(makeError('PROJECT_CORRUPT', `任务 ${id} 的 project.json 缺失，检测到未完成的写入`));
  }
  throw new StudioError(makeError('PROJECT_NOT_FOUND', `任务 id：${id}`));
}

/** JSON 切换不跨异步边界，Windows 会话结束不能与另一轮 .tmp/.bak 交换交错。 */
export function writeProjectSync(dir: string, project: Project): void {
  const file = join(dir, PROJECT_FILE);
  const tmp = `${file}.tmp`;
  const backup = `${file}.bak`;
  let backedUp = false;
  try {
    writeFileSync(tmp, `${JSON.stringify(project, null, 2)}\n`, { flush: true });
    try {
      renameSync(file, backup);
      backedUp = true;
    } catch (err) {
      if (!missing(err)) throw err;
    }
    renameSync(tmp, file);
  } catch (err) {
    if (backedUp) {
      try {
        renameSync(backup, file);
      } catch (rollbackError) {
        throw projectIo(`提交任务 ${project.id} 失败，原版本仍位于 .bak`,
          `${describe(err)}；回滚失败：${describe(rollbackError)}`);
      }
    }
    throw err;
  }
}

async function readBackup(dir: string, id: Id): Promise<{ project: Project; data: string }> {
  const backup = join(dir, `${PROJECT_FILE}.bak`);
  const data = await readOptional(backup);
  if (data === undefined) {
    throw new StudioError(makeError('PROJECT_CORRUPT', `任务 ${id} 没有可用的 project.json.bak`, {
      recovery: '检查数据目录是否保留了该任务的其他备份。',
    }));
  }
  return { project: decodeProject(data, id, backup), data };
}

export async function describeDamaged(dir: string, id: Id, failure: StudioError): Promise<DamagedProject> {
  const backup = await readBackup(dir, id).catch((err: unknown) => {
    if (!(err instanceof StudioError)) throw err;
    return null;
  });
  const file = join(dir, PROJECT_FILE);
  const mtime = async (path: string) => {
    try {
      return (await stat(path)).mtime;
    } catch (err) {
      if (missing(err) || FILE_LOCK_CODES.has((err as NodeJS.ErrnoException).code ?? '')) return undefined;
      throw projectIo('读取任务修改时间失败', err);
    }
  };
  const modified = await mtime(file) ?? (await stat(dir).catch((err: unknown) => {
    throw projectIo('读取任务目录修改时间失败', err);
  })).mtime;
  const reason = failure.appError.code === 'PROJECT_IO' ? '无法读取 project.json' :
    failure.appError.detail?.includes('检测到未完成的写入') ? '检测到未完成的写入' : 'project.json 无法解析或校验';
  return {
    id, name: backup?.project.name ?? null, reason, canRestore: backup !== null,
    updatedAt: modified.toISOString(),
  };
}

/** 显式恢复；先校验备份，再原子替换正式文件并保留备份。 */
export async function restoreProject(dir: string, id: Id): Promise<Project> {
  const file = join(dir, PROJECT_FILE);
  const { project, data } = await readBackup(dir, id);
  const current = await readOptional(file);
  if (current !== undefined) {
    try {
      decodeProject(current, id, file);
      throw invalidCommand('任务文件可正常读取，无需从备份恢复');
    } catch (err) {
      if (!(err instanceof StudioError) || err.appError.code !== 'PROJECT_CORRUPT') throw err;
    }
  }
  const tmp = `${file}.restore.tmp`;
  try {
    await writeFile(tmp, data, { flush: true });
    if (current !== undefined) {
      const timestamp = new Date().toISOString().slice(0, 19).replace(/\D/g, '');
      const prefix = `${file}.corrupt-${timestamp}`;
      let archived = prefix;
      for (let count = 2; ; count += 1) {
        try {
          await access(archived);
          archived = `${prefix}-${count}`;
        } catch (err) {
          if (!missing(err)) throw err;
          break;
        }
      }
      await renameWithRetry(file, archived);
    }
    await renameWithRetry(tmp, file);
  } catch (err) {
    throw projectIo(`恢复任务 ${id} 失败`, err);
  }
  return project;
}
