/**
 * 内存版任务存储（演示模式与各工作包单测使用）
 *
 * - 任务只保存在内存里，进程退出即丢失；
 * - 素材文件写到 <系统临时目录>/garment-studio-memory/<projectId>/assets/<sha256>.<ext>（rootDir 可改根目录）；
 * - electron 与 sharp 都在用到时才加载：单测里只要不调用剪贴板和文件选择框，就不需要 electron；
 * - 可选的变更回调（onProjectChange / onListChange）供演示模式向界面广播 project:changed 与 projects:listChanged。
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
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
import { toAppError } from '../ipc/channels';
import { notImplemented } from '../util/notImplemented';
import {
  emptyImportResult, MIME_EXT, pickImageFiles, readClipboardImage, readImageSize, sniffImageMime, toBuffer,
} from './assets';
import { applyEditCommand } from './edit';
import { createEmptyProject, referencedAssets, summarizeProject } from './factory';
import type { ProjectStore } from './index';
import { ASSET_ID_PATTERN, describe, invalidCommand, PROJECT_ID_PATTERN, validName, validOutfitType } from './validation';

export { sniffImageMime } from './assets';

const ASSET_FILE_PATTERN = /^assets\/[0-9a-f]{64}\.[a-z0-9]{2,5}$/;

const DEMO_PENDING_EDITS = new Set<EditCommand['type']>([
  'setOutfitType', 'setSlotTextOnly', 'addAux', 'updateAux', 'removeAux',
  'addDetail', 'updateDetail', 'removeDetail', 'setRefOverrides',
]);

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
    const source = this.mustGet(id);
    const keep = new Set(Array.isArray(input?.keep) ? input.keep : []);
    const copy = createEmptyProject({ name: validName(input?.name), outfitType: source.outfitType }, ulid(), nowIso());
    if (keep.has('model')) copy.model = structuredClone(source.model);
    if (keep.has('garments')) copy.garments = structuredClone(source.garments);
    if (keep.has('prompt')) copy.prompt = structuredClone(source.prompt);
    if (keep.has('output')) copy.output = structuredClone(source.output);
    // 只复制保留内容引用到的素材；作业、结果、导出记录不复制
    for (const assetId of referencedAssets(copy)) {
      const asset = source.assets[assetId];
      if (!asset) {
        throw new StudioError(makeError('PROJECT_CORRUPT', `任务 ${source.id} 引用了不存在的素材 ${assetId}`));
      }
      await this.copyAssetFile(source.id, copy.id, asset);
      copy.assets[assetId] = structuredClone(asset);
    }
    this.projects.set(copy.id, copy);
    this.notify(copy.id);
    return structuredClone(copy);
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
    this.mustGet(id);
    const dir = this.projectDir(id);
    try {
      await rm(dir, { recursive: true, force: true });
    } catch (err) {
      throw new StudioError(makeError('PROJECT_IO', `删除 ${dir} 失败：${describe(err)}`));
    }
    this.projects.delete(id);
    this.notify(null);
  }

  async applyEdit(id: Id, command: EditCommand): Promise<Project> {
    // 演示模式沿用 T0 的编辑子集。真实模式由文件存储启用完整命令。
    if (command && DEMO_PENDING_EDITS.has(command.type)) {
      this.mustGet(id);
      return notImplemented(`applyEdit.${command.type}`, 'T2');
    }
    return this.mutate(id, (draft) => applyEditCommand(draft, command), `edit:${String(command?.type)}`);
  }

  /** 在草稿上修改，fn 抛错时任务保持不变；内存版不记录 reason（T2 的文件存储用它写日志） */
  async mutate(id: Id, fn: (draft: Project) => void, _reason: string): Promise<Project> {
    const draft = structuredClone(this.mustGet(id));
    fn(draft);
    if (draft.id !== id) throw invalidCommand('不能修改任务 id');
    draft.updatedAt = nowIso();
    this.projects.set(id, draft);
    // rename 与 applyEdit 都经过这里，各通知一次
    this.notify(id);
    return structuredClone(draft);
  }

  async pickAndImport(id: Id): Promise<ImportResult> {
    this.mustGet(id);
    return this.importFiles(id, await pickImageFiles());
  }

  /** 逐个导入；单个文件失败记入 errors，不影响其他文件 */
  async importFiles(id: Id, paths: string[]): Promise<ImportResult> {
    this.mustGet(id);
    if (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string')) {
      throw invalidCommand('importFiles 需要文件路径数组');
    }
    const result = emptyImportResult();
    for (const filePath of paths) {
      const fileName = basename(filePath);
      try {
        const data = await readFile(filePath).catch((err: unknown) => {
          throw new StudioError(makeError('ASSET_READ_FAILED', `${fileName}：${describe(err)}`));
        });
        const asset = await this.storeAsset(id, data, { type: 'import', fileName }, fileName);
        if (!result.assets.some((a) => a.id === asset.id)) result.assets.push(asset);
      } catch (err) {
        result.errors.push(toAppError(err));
      }
    }
    if (result.assets.length > 0) this.notify(id);
    return result;
  }

  /** Electron 45 的 clipboard 是 W3C 风格的异步接口（已没有 readImage）：取第一个带 image/png 的条目 */
  async importClipboard(id: Id): Promise<ImportResult> {
    this.mustGet(id);
    const data = await readClipboardImage();
    const asset = await this.storeAsset(id, data, { type: 'paste' }, '剪贴板图片');
    this.notify(id);
    return { assets: [asset], warnings: [], errors: [] };
  }

  async importBytes(id: Id, data: Uint8Array, fileName: string): Promise<ImportResult> {
    this.mustGet(id);
    const name = typeof fileName === 'string' && fileName.trim() ? basename(fileName.trim()) : '未命名图片';
    const asset = await this.storeAsset(id, data, { type: 'import', fileName: name }, name);
    this.notify(id);
    return { assets: [asset], warnings: [], errors: [] };
  }

  async saveGeneratedAsset(id: Id, data: Uint8Array, origin: AssetOrigin): Promise<Asset> {
    const asset = await this.storeAsset(id, data, origin, '生成结果');
    this.notify(id);
    return asset;
  }

  /** 内存版没有缩略图：thumb 也直接返回原图路径 */
  async assetPath(id: Id, assetId: Sha256, _variant: 'thumb' | 'full'): Promise<string> {
    const project = this.mustGet(id);
    const asset = typeof assetId === 'string' && ASSET_ID_PATTERN.test(assetId) ? project.assets[assetId] : undefined;
    if (!asset) throw new StudioError(makeError('ASSET_READ_FAILED', `任务 ${id} 里没有素材 ${String(assetId)}`));
    return this.assetFile(id, asset);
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

  private assetFile(projectId: Id, asset: Asset): string {
    if (!ASSET_FILE_PATTERN.test(asset.file)) {
      throw new StudioError(makeError('PROJECT_CORRUPT', `素材路径不合法：${asset.file}`));
    }
    return join(this.projectDir(projectId), ...asset.file.split('/'));
  }

  private async copyAssetFile(fromId: Id, toId: Id, asset: Asset): Promise<void> {
    const from = this.assetFile(fromId, asset);
    const to = this.assetFile(toId, asset);
    try {
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to);
    } catch (err) {
      throw new StudioError(makeError('PROJECT_IO', `复制素材 ${from} 失败：${describe(err)}`));
    }
  }

  /** 识别格式 → sha256 去重 → 取宽高 → 写文件 → 登记到任务 */
  private async storeAsset(projectId: Id, input: unknown, origin: AssetOrigin, label: string): Promise<Asset> {
    this.mustGet(projectId);
    const data = toBuffer(input, label);
    const mime = sniffImageMime(data);
    if (!mime) throw new StudioError(makeError('ASSET_UNSUPPORTED', `${label}：文件头不是 PNG、JPEG 或 WebP`));
    const id = createHash('sha256').update(data).digest('hex');
    const existing = this.mustGet(projectId).assets[id];
    if (existing) return structuredClone(existing);
    const { width, height } = await readImageSize(data, label);
    const fileName = `${id}.${MIME_EXT[mime]}`;
    const absolute = join(this.projectDir(projectId), 'assets', fileName);
    try {
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, data);
    } catch (err) {
      throw new StudioError(makeError('PROJECT_IO', `写入素材 ${absolute} 失败：${describe(err)}`));
    }
    // await 期间任务可能已被 mutate 替换：重新取当前对象再登记
    const project = this.mustGet(projectId);
    const asset: Asset = project.assets[id] ?? {
      id,
      file: `assets/${fileName}`,
      mime,
      width,
      height,
      bytes: data.byteLength,
      origin: structuredClone(origin),
      createdAt: nowIso(),
    };
    project.assets[id] = asset;
    project.updatedAt = nowIso();
    return structuredClone(asset);
  }
}
