import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve, win32 } from 'node:path';
import { ulid } from 'ulid';
import { LIMITS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { CreateProjectInput, DuplicateProjectInput, EditCommand, ImportResult } from '@shared/ipc';
import type { Asset, AssetOrigin, DamagedProject, Id, Project, ProjectSummary, Sha256 } from '@shared/types';
import { toAppError } from '../ipc/channels';
import { notImplemented } from '../util/notImplemented';
import {
  emptyImportResult, MIME_EXT, pickImageFiles, readClipboardImage, readImageSize, sniffImageMime, toBuffer,
} from './assets';
import { applyEditCommand } from './edit';
import { createEmptyProject, referencedAssets, summarizeProject } from './factory';
import type { ProjectStore } from './index';
import { loadProject, missing, projectIo, restoreProject, writeProject } from './persistence';
import { ASSET_ID_PATTERN, describe, invalidCommand, PROJECT_ID_PATTERN, validName, validOutfitType } from './validation';

const SAVE_WINDOW_MS = 300;
const THUMB_EDGE = 320;

type GeneratedOrigin = Extract<AssetOrigin, { type: 'generated' }>;

interface SaveBatch {
  project: Project;
  reasons: Set<string>;
  timer: ReturnType<typeof setTimeout>;
  committed: Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
}

function assetFile(dir: string, asset: Asset): string {
  if (!asset || typeof asset.id !== 'string' || !ASSET_ID_PATTERN.test(asset.id) ||
      !Object.hasOwn(MIME_EXT, asset.mime) || asset.file !== `assets/${asset.id}.${MIME_EXT[asset.mime]}`) {
    throw new StudioError(makeError('PROJECT_CORRUPT', '素材记录的文件名、哈希或类型无效'));
  }
  return join(dir, asset.file);
}

function addImportedAsset(result: ImportResult, asset: Asset, label: string): void {
  if (result.assets.some(({ id }) => id === asset.id)) return;
  result.assets.push(asset);
  if (Math.min(asset.width, asset.height) < LIMITS.lowResShortEdge) {
    result.warnings.push({
      code: 'LOW_RES_REF', angle: null,
      message: `${label}短边低于 ${LIMITS.lowResShortEdge} 像素。`,
    });
  }
}

export class FileProjectStore implements ProjectStore {
  private root: string | undefined;
  private operations = Promise.resolve();
  private readonly pending = new Map<string, SaveBatch>();
  private closing = false;

  /** rootDir 用于节点测试。真实模式每次操作读取当前数据目录设置。 */
  constructor(private readonly rootDir?: string) {
    this.root = this.overrideRoot();
  }

  async list(): Promise<ProjectSummary[]> {
    return this.run(async () => this.listAt(await this.projectsRoot()));
  }

  /** 契约见 DamagedProject；由 T2 返修实现（同时让 listAt 跳过损坏任务而不是整体报错） */
  async listDamaged(): Promise<DamagedProject[]> {
    return notImplemented('projects.listDamaged', 'T2');
  }

  async create(input: CreateProjectInput): Promise<Project> {
    return this.run(async () => {
      const root = await this.projectsRoot();
      const project = createEmptyProject(
        { name: validName(input?.name), outfitType: validOutfitType(input?.outfitType) },
        ulid(), new Date().toISOString(),
      );
      return this.publishNew(root, project);
    });
  }

  async open(id: Id): Promise<Project> {
    return this.run(async () => {
      const project = await this.read(await this.projectsRoot(), id);
      const { updateSettings } = await import('../settings');
      await updateSettings({ ui: { lastProjectId: id } });
      return project;
    });
  }

  async get(id: Id): Promise<Project> {
    return this.run(async () => this.read(await this.projectsRoot(), id));
  }

  async duplicate(id: Id, input: DuplicateProjectInput): Promise<Project> {
    return this.run(async () => {
      const root = await this.projectsRoot();
      const source = await this.read(root, id);
      const keep = input?.keep;
      if (!Array.isArray(keep) || !keep.every((key) => ['model', 'garments', 'prompt', 'output'].includes(key))) {
        throw invalidCommand('keep 必须列出要保留的模特、服装、提示词或出片设置');
      }
      const copy = createEmptyProject(
        { name: validName(input.name), outfitType: source.outfitType }, ulid(), new Date().toISOString(),
      );
      for (const key of keep) Object.assign(copy, { [key]: structuredClone(source[key]) });
      // 作业和结果不复制，槽位仍保留已确认状态，清除对旧任务结果记录的引用。
      for (const subject of [copy.model, ...copy.garments]) {
        for (const slot of Object.values(subject.views)) slot.fillResultId = null;
      }
      return this.publishNew(root, copy, async (stage) => {
        for (const assetId of referencedAssets(copy)) {
          const asset = source.assets[assetId];
          if (!asset) {
            throw new StudioError(makeError('PROJECT_CORRUPT', `任务 ${id} 引用了不存在的素材 ${assetId}`));
          }
          await copyFile(assetFile(join(root, id), asset), assetFile(stage, asset));
          copy.assets[assetId] = asset;
        }
      });
    });
  }

  async rename(id: Id, name: string): Promise<Project> {
    const trimmed = validName(name);
    return this.mutate(id, (draft) => { draft.name = trimmed; }, 'rename');
  }

  async remove(id: Id): Promise<void> {
    await this.run(async () => {
      const root = await this.projectsRoot();
      const dir = this.dirAt(root, id);
      await this.commit(root, dir);
      try {
        // 已损坏的任务也允许经回收站移走；存在性检查不解析其内容。
        await access(dir);
        const { shell } = await import('electron');
        await shell.trashItem(dir);
      } catch (err) {
        if (missing(err)) throw new StudioError(makeError('PROJECT_NOT_FOUND', `任务 id：${id}`));
        throw projectIo(`将任务 ${id} 移到回收站失败`, err);
      }
      await this.notify(root);
    });
  }

  async applyEdit(id: Id, command: EditCommand): Promise<Project> {
    return this.mutate(id, (draft) => applyEditCommand(draft, command), `edit:${String(command?.type)}`);
  }

  async mutate(id: Id, fn: (draft: Project) => void, reason: string): Promise<Project> {
    return this.change(id, reason, (draft) => {
      fn(draft);
      if (draft.id !== id) throw invalidCommand('不能修改任务 id');
      return { value: draft, changed: true };
    });
  }

  async pickAndImport(id: Id): Promise<ImportResult> {
    await this.get(id);
    const paths = await pickImageFiles();
    return paths.length ? this.importFiles(id, paths) : emptyImportResult();
  }

  async importFiles(id: Id, paths: string[]): Promise<ImportResult> {
    if (!Array.isArray(paths) || !paths.every((file) => typeof file === 'string')) {
      throw invalidCommand('importFiles 需要文件路径数组');
    }
    return this.change(id, 'importFiles', async (draft, dir) => {
      const result = emptyImportResult();
      let changed = false;
      for (const path of paths) {
        const name = win32.basename(path);
        try {
          const data = await readFile(path).catch((err: unknown) => {
            // 不把来源路径写入任务或错误细节。
            const code = (err as NodeJS.ErrnoException).code ?? 'READ';
            throw new StudioError(makeError('ASSET_READ_FAILED', `${name}：${code}`));
          });
          const { value: asset, changed: added } = await this.addAsset(
            draft, dir, data, { type: 'import', fileName: name }, name,
          );
          changed ||= added;
          addImportedAsset(result, asset, name);
        } catch (err) {
          result.errors.push(toAppError(err));
        }
      }
      return { value: result, changed };
    });
  }

  async importClipboard(id: Id): Promise<ImportResult> {
    await this.get(id);
    return this.importImage(id, await readClipboardImage(), { type: 'paste' }, '剪贴板图片');
  }

  async importBytes(id: Id, data: Uint8Array, fileName: string): Promise<ImportResult> {
    if (typeof fileName !== 'string' || !win32.basename(fileName.trim())) {
      throw invalidCommand('fileName 必须包含文件名');
    }
    const name = win32.basename(fileName.trim());
    return this.importImage(id, data, { type: 'import', fileName: name }, name);
  }

  async saveGeneratedAsset(id: Id, data: Uint8Array, origin: AssetOrigin): Promise<Asset> {
    if (origin?.type !== 'generated' || typeof origin.jobId !== 'string' || !origin.jobId ||
        typeof origin.resultId !== 'string' || !origin.resultId) {
      throw invalidCommand('生成素材需要作业 id 和结果 id');
    }
    const source: GeneratedOrigin = { type: 'generated', jobId: origin.jobId, resultId: origin.resultId };
    return this.change(id, 'saveGeneratedAsset', (draft, dir) =>
      this.addAsset(draft, dir, data, source, '生成结果'));
  }

  async assetPath(id: Id, assetId: Sha256, variant: 'thumb' | 'full'): Promise<string> {
    if (variant !== 'thumb' && variant !== 'full') throw invalidCommand('未知的素材尺寸');
    return this.run(async () => {
      const root = await this.projectsRoot();
      const dir = this.dirAt(root, id);
      const project = await this.read(root, id);
      const asset = typeof assetId === 'string' && ASSET_ID_PATTERN.test(assetId) ? project.assets[assetId] : undefined;
      if (!asset) throw new StudioError(makeError('ASSET_READ_FAILED', `任务 ${id} 里没有素材 ${String(assetId)}`));
      const source = assetFile(dir, asset);
      try {
        await access(source);
        if (variant === 'full') return source;
        const thumbDir = join(dir, 'thumbs');
        const thumb = join(thumbDir, `${assetId}.webp`);
        try {
          await access(thumb);
        } catch (err) {
          if (!missing(err)) throw err;
          const { default: sharp } = await import('sharp');
          await mkdir(thumbDir, { recursive: true });
          const tmp = `${thumb}.tmp`;
          // 用字节读取，避免 libvips 保留原图的文件句柄而影响 Windows 回收站操作。
          const bytes = await sharp(await readFile(source)).autoOrient().resize(THUMB_EDGE, THUMB_EDGE, {
            fit: 'inside', withoutEnlargement: true,
          }).webp().toBuffer();
          await writeFile(tmp, bytes);
          await rename(tmp, thumb);
        }
        return thumb;
      } catch (err) {
        throw new StudioError(makeError('ASSET_READ_FAILED', `读取素材 ${assetId} 或生成缩略图失败：${describe(err)}`));
      }
    });
  }

  projectDir(id: Id): string {
    const root = this.overrideRoot() ?? this.root;
    if (!root) throw projectIo('任务目录尚未初始化', '请先读取或打开任务');
    return this.dirAt(root, id);
  }

  /** 界面经 projects.restoreBackup 显式调用；读取时不自动替换损坏的正式文件。 */
  async restoreFromBackup(id: Id): Promise<Project> {
    return this.run(async () => {
      const root = await this.projectsRoot();
      const dir = this.dirAt(root, id);
      await this.commit(root, dir);
      const project = await restoreProject(dir, id);
      await this.notify(root, project);
      return project;
    });
  }

  async flush(): Promise<void> {
    return this.run(async () => {
      const failures: unknown[] = [];
      for (const dir of this.pending.keys()) {
        try {
          await this.commit(resolve(dir, '..'), dir);
        } catch (err) {
          failures.push(err);
        }
      }
      if (failures.length) throw new AggregateError(failures, '写入待保存任务失败');
    });
  }

  registerQuitHandler(app: Electron.App, dialog: Electron.Dialog): void {
    let saved = false;
    app.on('before-quit', (event) => {
      if (saved) return;
      event.preventDefault();
      if (this.closing) return;
      this.closing = true;
      void this.flush().then(
        () => {
          saved = true;
          app.quit();
        },
        (error: unknown) => {
          this.closing = false;
          console.error('[file-store] 退出前写入失败', error);
          dialog.showErrorBox('任务保存失败', '检测到任务写入失败。请检查数据目录和磁盘空间。');
        },
      );
    });
  }

  private overrideRoot(): string | undefined {
    const dir = this.rootDir ?? process.env['STUDIO_DATA_DIR'];
    return dir ? resolve(dir, 'projects') : undefined;
  }

  private async projectsRoot(): Promise<string> {
    const override = this.overrideRoot();
    if (override) return (this.root = override);
    const { getSettings } = await import('../settings');
    return (this.root = resolve((await getSettings()).dataDir, 'projects'));
  }

  private dirAt(root: string, id: Id): string {
    if (typeof id !== 'string' || !PROJECT_ID_PATTERN.test(id) ||
        /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id)) {
      throw invalidCommand(`任务 id 不合法：${String(id)}`);
    }
    return join(root, id);
  }

  /** 串行化同一进程内的读写、目录提交及素材生成。等待合并写入放在队列外。 */
  private run<T>(action: () => Promise<T>): Promise<T> {
    const next = this.operations.then(action);
    this.operations = next.then(() => undefined, () => undefined);
    return next;
  }

  private async read(root: string, id: Id): Promise<Project> {
    const dir = this.dirAt(root, id);
    return loadProject(dir, id);
  }

  private async listAt(root: string): Promise<ProjectSummary[]> {
    const entries = await readdir(root, { withFileTypes: true }).catch((err: unknown) => {
      if (missing(err)) return [];
      throw projectIo('读取任务目录失败', err);
    });
    const projects = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !PROJECT_ID_PATTERN.test(entry.name)) continue;
      try {
        projects.push(summarizeProject(await this.read(root, entry.name)));
      } catch (err) {
        // 目录里允许有尚无 project.json 的空目录。真实损坏继续报告给调用方。
        if (!(err instanceof StudioError) || err.appError.code !== 'PROJECT_NOT_FOUND') throw err;
      }
    }
    return projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
  }

  private async notify(root: string, project?: Project): Promise<void> {
    if (!process.versions.electron) return;
    try {
      const { broadcast } = await import('../ipc/events');
      if (project) broadcast('project:changed', { project });
      broadcast('projects:listChanged', { projects: await this.listAt(root) });
    } catch (err) {
      // 提交已经完成，通知失败不能让调用方误以为修改也失败了。
      console.warn('[file-store] 广播任务变化失败：', describe(err));
    }
  }

  private async publishNew(
    root: string,
    project: Project,
    prepare?: (stage: string) => Promise<void>,
  ): Promise<Project> {
    let stage: string | undefined;
    try {
      await mkdir(root, { recursive: true });
      stage = await mkdtemp(join(root, '.creating-'));
      await Promise.all(['assets', 'thumbs', 'exports'].map((name) => mkdir(join(stage!, name))));
      await prepare?.(stage);
      await writeProject(stage, project);
      await rename(stage, this.dirAt(root, project.id));
    } catch (err) {
      if (stage) {
        await rm(stage, { recursive: true, force: true }).catch((cleanup: unknown) => {
          console.warn('[file-store] 清理未提交的任务目录失败：', describe(cleanup));
        });
      }
      if (err instanceof StudioError) throw err;
      throw projectIo(`创建任务 ${project.id} 失败`, err);
    }
    await this.notify(root, project);
    return project;
  }

  private async change<T>(
    id: Id,
    reason: string,
    apply: (draft: Project, dir: string) => { value: T; changed: boolean } | Promise<{ value: T; changed: boolean }>,
  ): Promise<T> {
    if (this.closing) throw projectIo('应用正在退出', '无法接受新的任务修改');
    const { value, committed } = await this.run(async () => {
      const root = await this.projectsRoot();
      const dir = this.dirAt(root, id);
      const current = this.pending.get(dir);
      const draft = current ? structuredClone(current.project) : await this.read(root, id);
      const result = await apply(draft, dir);
      if (!result.changed) return { value: result.value, committed: current?.committed };
      draft.updatedAt = new Date(Math.max(Date.now(), Date.parse(draft.updatedAt) + 1)).toISOString();
      const batch = this.stage(root, dir, structuredClone(draft), reason);
      return { value: result.value, committed: batch.committed };
    });
    await committed;
    return structuredClone(value);
  }

  private stage(root: string, dir: string, project: Project, reason: string): SaveBatch {
    const existing = this.pending.get(dir);
    if (existing) {
      existing.project = project;
      existing.reasons.add(reason);
      return existing;
    }
    let resolveCommit!: () => void;
    let rejectCommit!: (error: unknown) => void;
    const committed = new Promise<void>((resolve, reject) => {
      resolveCommit = resolve;
      rejectCommit = reject;
    });
    const timer = setTimeout(() => {
      void this.run(() => this.commit(root, dir)).catch((err: unknown) => {
        console.error('[file-store] 自动保存失败：', describe(err));
      });
    }, SAVE_WINDOW_MS);
    const batch = {
      committed, project, reasons: new Set([reason]), timer, resolve: resolveCommit, reject: rejectCommit,
    };
    this.pending.set(dir, batch);
    return batch;
  }

  private async commit(root: string, dir: string): Promise<void> {
    const batch = this.pending.get(dir);
    if (!batch) return;
    clearTimeout(batch.timer);
    this.pending.delete(dir);
    try {
      await writeProject(dir, batch.project);
    } catch (err) {
      const error = err instanceof StudioError
        ? new StudioError(makeError('PROJECT_IO', `${[...batch.reasons].join(', ')}：${err.appError.detail}`))
        : err;
      batch.reject(error);
      throw error;
    }
    await this.notify(root, batch.project);
    batch.resolve();
  }

  private async importImage(id: Id, input: Uint8Array, origin: AssetOrigin, label: string): Promise<ImportResult> {
    return this.change(id, 'importImage', async (draft, dir) => {
      const { value: asset, changed } = await this.addAsset(draft, dir, input, origin, label);
      const result = emptyImportResult();
      addImportedAsset(result, asset, label);
      return { value: result, changed };
    });
  }

  private async addAsset(draft: Project, dir: string, input: Uint8Array, origin: AssetOrigin, label: string) {
    // 持有独立的字节快照，哈希与异步写盘读取同一份内容。
    const data = Buffer.from(toBuffer(input, label));
    const mime = sniffImageMime(data);
    if (!mime) throw new StudioError(makeError('ASSET_UNSUPPORTED', `${label}：文件头不是 PNG、JPEG 或 WebP`));
    const id = createHash('sha256').update(data).digest('hex');
    const existing = draft.assets[id];
    if (existing) {
      try {
        await access(assetFile(dir, existing));
      } catch (err) {
        if (!missing(err)) throw err;
        throw new StudioError(makeError('ASSET_READ_FAILED', `任务已登记素材 ${id}，但找不到原图`));
      }
      return { value: existing, changed: false };
    }
    const { width, height } = await readImageSize(data, label);
    const asset: Asset = {
      id, file: `assets/${id}.${MIME_EXT[mime]}`, mime, width, height, bytes: data.byteLength, origin,
      createdAt: new Date().toISOString(),
    };
    try {
      const path = assetFile(dir, asset);
      const tmp = `${path}.tmp`;
      await mkdir(join(dir, 'assets'), { recursive: true });
      await writeFile(tmp, data, { flush: true });
      await rename(tmp, path);
    } catch (err) {
      throw projectIo(`写入素材 ${id} 失败`, err);
    }
    draft.assets[id] = asset;
    return { value: asset, changed: true };
  }
}
