/**
 * 内存版任务存储（演示模式与各工作包单测使用）
 *
 * - 任务只保存在内存里，进程退出即丢失；
 * - 素材文件写到 <系统临时目录>/garment-studio-memory/<projectId>/assets/<sha256>.<ext>（rootDir 可改根目录）；
 * - electron 与 sharp 都在用到时才加载：单测里只要不调用剪贴板和文件选择框，就不需要 electron；
 * - 可选的变更回调（onProjectChange / onListChange）供演示模式向界面广播 project:changed 与 projects:listChanged。
 */
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ulid } from 'ulid';
import { makeError, StudioError } from '@shared/errors';
import type { CreateProjectInput, DuplicateProjectInput, EditCommand, ImportResult } from '@shared/ipc';
import type {
  Asset,
  AssetOrigin,
  DamagedProject,
  Id,
  Project,
  ProjectSummary,
  Sha256,
} from '@shared/types';
import {
  assetFile, copyAssetFiles, generatedOrigin, importFileName, importImage, importImageFiles,
  pickImageFiles, readClipboardImage, storeAsset,
} from './assets';
import { applyEditCommand } from './edit';
import { createEmptyProject, createProjectCopy, summarizeProject } from './factory';
import type { ProjectStore } from './index';
import { ASSET_ID_PATTERN, describe, invalidCommand, PROJECT_ID_PATTERN, validName, validOutfitType } from './validation';

export interface MemoryStoreOptions {
  /** 素材文件根目录，默认 <系统临时目录>/garment-studio-memory */
  rootDir?: string;
  /** 任务内容变化之后调用（新建、改名、复制、编辑、mutate、导入、保存生成结果），收到的是深拷贝 */
  onProjectChange?(project: Project): void;
  /** 任务列表可能变化之后调用（上述操作与删除任务） */
  onListChange?(): void;
}

function nowIso(): string {
  return new Date().toISOString();
}

export class MemoryProjectStore implements ProjectStore {
  private writes = Promise.resolve();
  private readonly projects = new Map<Id, Project>();
  private readonly rootDir: string;
  private readonly onProjectChange: ((project: Project) => void) | undefined;
  private readonly onListChange: (() => void) | undefined;

  /** initial：初始任务（演示数据），会被深拷贝 */
  constructor(initial: Project[] = [], options: MemoryStoreOptions = {}) {
    this.rootDir = options.rootDir ?? join(tmpdir(), 'garment-studio-memory');
    this.onProjectChange = options.onProjectChange;
    this.onListChange = options.onListChange;
    for (const project of initial) this.projects.set(project.id, structuredClone(project));
  }

  /** 变更通知：projectId 为 null 表示只有列表变化（删除任务）；回调出错只记日志，不影响存储操作本身 */
  private notify(projectId: Id | null): void {
    try {
      const project = projectId === null ? undefined : this.projects.get(projectId);
      if (project) this.onProjectChange?.(structuredClone(project));
      this.onListChange?.();
    } catch (err) {
      console.warn('[memory-store] 变更回调出错：', describe(err));
    }
  }

  async list(): Promise<ProjectSummary[]> {
    return [...this.projects.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((project) => summarizeProject(project));
  }

  /** 内存里的任务不会损坏 */
  async listDamaged(): Promise<DamagedProject[]> {
    return [];
  }

  /** 内存存储没有备份可恢复 */
  async restoreFromBackup(id: Id): Promise<Project> {
    this.mustGet(id);
    throw new StudioError(makeError('PROJECT_CORRUPT', `任务 ${id} 只保存在内存里，没有可用的备份`));
  }

  async create(input: CreateProjectInput): Promise<Project> {
    const project = createEmptyProject(
      { name: validName(input?.name), outfitType: validOutfitType(input?.outfitType) },
      ulid(),
      nowIso(),
    );
    this.projects.set(project.id, project);
    this.notify(project.id);
    return structuredClone(project);
  }

  async open(id: Id): Promise<Project> {
    return structuredClone(this.mustGet(id));
  }

  async get(id: Id): Promise<Project> {
    return structuredClone(this.mustGet(id));
  }

  async duplicate(id: Id, input: DuplicateProjectInput): Promise<Project> {
    return this.run(async () => {
      const copy = createProjectCopy(this.mustGet(id), input, ulid(), nowIso());
      if (Object.keys(copy.assets).length) {
        await copyAssetFiles(this.projectDir(id), this.projectDir(copy.id), copy.assets);
      }
      this.projects.set(copy.id, copy);
      this.notify(copy.id);
      return structuredClone(copy);
    });
  }

  async rename(id: Id, name: string): Promise<Project> {
    const valid = validName(name);
    return this.mutate(
      id,
      (draft) => {
        draft.name = valid;
      },
      'rename',
    );
  }

  async remove(id: Id): Promise<void> {
    await this.run(async () => {
      this.mustGet(id);
      const dir = this.projectDir(id);
      try {
        await rm(dir, { recursive: true, force: true });
      } catch (err) {
        throw new StudioError(makeError('PROJECT_IO', '删除任务目录失败：' + describe(err)));
      }
      this.projects.delete(id);
      this.notify(null);
    });
  }

  async applyEdit(id: Id, command: EditCommand): Promise<Project> {
    return this.mutate(id, (draft) => applyEditCommand(draft, command), `edit:${String(command?.type)}`);
  }

  /** 在草稿上修改，fn 抛错时任务保持不变；内存版不记录 reason（T2 的文件存储用它写日志） */
  async mutate(id: Id, fn: (draft: Project) => void, _reason: string): Promise<Project> {
    return this.change(id, (draft) => {
      fn(draft);
      if (draft.id !== id) throw invalidCommand('不能修改任务 id');
      return { value: draft, changed: true };
    });
  }

  async pickAndImport(id: Id): Promise<ImportResult> {
    this.mustGet(id);
    return this.importFiles(id, await pickImageFiles());
  }

  async importFiles(id: Id, paths: string[]): Promise<ImportResult> {
    return this.change(id, (draft, dir) => importImageFiles(draft, dir, paths));
  }

  async importClipboard(id: Id): Promise<ImportResult> {
    this.mustGet(id);
    const data = await readClipboardImage();
    return this.change(id, (draft, dir) => importImage(draft, dir, data, { type: 'paste' }, '剪贴板图片'));
  }

  async importBytes(id: Id, data: Uint8Array, fileName: string): Promise<ImportResult> {
    const name = importFileName(fileName);
    return this.change(id, (draft, dir) => importImage(draft, dir, data, { type: 'import', fileName: name }, name));
  }

  async saveGeneratedAsset(id: Id, data: Uint8Array, origin: AssetOrigin): Promise<Asset> {
    const source = generatedOrigin(origin);
    return this.change(id, (draft, dir) => storeAsset(draft, dir, data, source, '生成结果'));
  }

  /** 内存版没有缩略图：thumb 也直接返回原图路径 */
  async assetPath(id: Id, assetId: Sha256, _variant: 'thumb' | 'full'): Promise<string> {
    const project = this.mustGet(id);
    const asset = typeof assetId === 'string' && ASSET_ID_PATTERN.test(assetId) ? project.assets[assetId] : undefined;
    if (!asset) throw new StudioError(makeError('ASSET_READ_FAILED', `任务 ${id} 里没有素材 ${String(assetId)}`));
    return assetFile(this.projectDir(id), asset);
  }

  projectDir(id: Id): string {
    if (typeof id !== 'string' || !PROJECT_ID_PATTERN.test(id)) throw invalidCommand(`任务 id 不合法：${String(id)}`);
    return join(this.rootDir, id);
  }

  private mustGet(id: Id): Project {
    const project = typeof id === 'string' ? this.projects.get(id) : undefined;
    if (!project) throw new StudioError(makeError('PROJECT_NOT_FOUND', `任务 id：${String(id)}`));
    return project;
  }

  private run<T>(action: () => Promise<T>): Promise<T> {
    const next = this.writes.then(action);
    this.writes = next.then(() => undefined, () => undefined);
    return next;
  }

  private async change<T>(
    id: Id,
    apply: (draft: Project, dir: string) => { value: T; changed: boolean } | Promise<{ value: T; changed: boolean }>,
  ): Promise<T> {
    return this.run(async () => {
      const draft = structuredClone(this.mustGet(id));
      const { value, changed } = await apply(draft, this.projectDir(id));
      if (changed) {
        draft.updatedAt = nowIso();
        this.projects.set(id, structuredClone(draft));
        this.notify(id);
      }
      return structuredClone(value);
    });
  }
}
