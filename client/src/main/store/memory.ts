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
import { ANGLES, OUTFIT_LAYOUT } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { CreateProjectInput, DuplicateProjectInput, EditCommand, ImportResult } from '@shared/ipc';
import type {
  Angle,
  Asset,
  AssetOrigin,
  Id,
  ImageMime,
  OutfitType,
  Project,
  ProjectSummary,
  Sha256,
  ViewSlot,
} from '@shared/types';
import { toAppError } from '../ipc/channels';
import { applyEditCommand, invalidCommand } from './edit';
import { createEmptyProject, summarizeProject } from './factory';
import type { ProjectStore } from './index';

const MIME_EXT: Record<ImageMime, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};
const ASSET_ID_PATTERN = /^[0-9a-f]{64}$/;
const ASSET_FILE_PATTERN = /^assets\/[0-9a-f]{64}\.[a-z0-9]{2,5}$/;
const PROJECT_ID_PATTERN = /^[0-9A-Za-z_-]{1,64}$/;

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

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function emptyImportResult(): ImportResult {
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

function toBuffer(input: unknown, label: string): Buffer {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  throw invalidCommand(`${label}：图片数据必须是 Uint8Array`);
}

async function readImageSize(data: Buffer, label: string): Promise<{ width: number; height: number }> {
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

function validName(name: unknown): string {
  if (typeof name !== 'string' || name.trim() === '') throw invalidCommand('任务名不能为空');
  return name.trim();
}

function validOutfitType(value: unknown): OutfitType {
  if (typeof value !== 'string' || !Object.hasOwn(OUTFIT_LAYOUT, value)) {
    throw invalidCommand(`未知的品类组合：${String(value)}`);
  }
  return value as OutfitType;
}

/** 模特与服装（视角、辅助参考、特写）引用到的全部素材 */
function referencedAssets(project: Project): Set<Sha256> {
  const ids = new Set<Sha256>();
  const addViews = (views: Record<Angle, ViewSlot>): void => {
    for (const angle of ANGLES) {
      const assetId = views[angle].assetId;
      if (assetId) ids.add(assetId);
    }
  };
  addViews(project.model.views);
  for (const garment of project.garments) {
    addViews(garment.views);
    for (const aux of garment.aux) ids.add(aux.assetId);
    for (const detail of garment.details) ids.add(detail.assetId);
  }
  return ids;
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
    const { BrowserWindow, dialog } = await import('electron');
    const options: Electron.OpenDialogOptions = {
      title: '导入图片',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片（PNG、JPG、WebP）', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    };
    const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || picked.filePaths.length === 0) return emptyImportResult();
    return this.importFiles(id, picked.filePaths);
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
    const { clipboard } = await import('electron');
    const items = await clipboard.read();
    const item = items.find((entry) => entry.types.includes('image/png'));
    if (!item) throw new StudioError(makeError('CLIPBOARD_EMPTY'));
    const blob = await item.getType('image/png');
    const data = new Uint8Array(await blob.arrayBuffer());
    if (data.byteLength === 0) throw new StudioError(makeError('CLIPBOARD_EMPTY'));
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
