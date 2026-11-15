import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ANGLES, OUTFIT_LAYOUT } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import { CONTRACT_VERSION, type Id, type Project } from '@shared/types';
import { describe } from './validation';

const PROJECT_FILE = 'project.json';

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

export function projectIo(action: string, error: unknown): StudioError {
  return new StudioError(makeError('PROJECT_IO', `${action}：${describe(error)}`));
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

function decodeProject(text: string, id: Id, file: string): Project {
  try {
    const project: unknown = JSON.parse(text);
    if (!record(project) || project.id !== id || project.contractVersion !== CONTRACT_VERSION ||
        typeof project.name !== 'string' || typeof project.updatedAt !== 'string' ||
        !Number.isFinite(Date.parse(project.updatedAt)) ||
        typeof project.createdAt !== 'string' || typeof project.outfitType !== 'string' ||
        !Object.hasOwn(OUTFIT_LAYOUT, project.outfitType) ||
        !record(project.model) || !views(project.model.views) || !Array.isArray(project.garments) ||
        !project.garments.every((garment: unknown) => (
          record(garment) && views(garment.views) && Array.isArray(garment.aux) && Array.isArray(garment.details)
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

export async function writeProject(dir: string, project: Project): Promise<void> {
  const file = join(dir, PROJECT_FILE);
  const tmp = `${file}.tmp`;
  const backup = `${file}.bak`;
  let backedUp = false;
  try {
    await writeFile(tmp, `${JSON.stringify(project, null, 2)}\n`, { flush: true });
    try {
      await rename(file, backup);
      backedUp = true;
    } catch (err) {
      if (!missing(err)) throw err;
    }
    await rename(tmp, file);
  } catch (err) {
    if (backedUp) {
      try {
        await rename(backup, file);
      } catch (rollbackError) {
        throw projectIo(`提交任务 ${project.id} 失败，原版本仍应位于 .bak`,
          `${describe(err)}；回滚失败：${describe(rollbackError)}`);
      }
    }
    throw projectIo(`写入任务 ${project.id} 失败`, err);
  }
}

/** 显式恢复；先校验备份，再原子替换正式文件并保留备份。 */
export async function restoreProject(dir: string, id: Id): Promise<Project> {
  const file = join(dir, PROJECT_FILE);
  const backup = `${file}.bak`;
  const data = await readOptional(backup);
  if (data === undefined) {
    throw new StudioError(makeError('PROJECT_CORRUPT', `任务 ${id} 没有可用的 project.json.bak`, {
      recovery: '检查数据目录是否保留了该任务的其他备份。',
    }));
  }
  const project = decodeProject(data, id, backup);
  const tmp = `${file}.tmp`;
  try {
    await writeFile(tmp, data, { flush: true });
    await rename(tmp, file);
  } catch (err) {
    throw projectIo(`恢复任务 ${id} 失败`, err);
  }
  return project;
}
