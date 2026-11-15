import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ulid } from 'ulid';
import { makeError, StudioError } from '@shared/errors';
import type { CreateProjectInput, DuplicateProjectInput, EditCommand, ImportResult, StudioEvents } from '@shared/ipc';
import type { Asset, AssetOrigin, DamagedProject, Id, Project, ProjectSummary, Sha256 } from '@shared/types';
import {
  assetFile, copyAssetFiles, emptyImportResult, generatedOrigin, importFileName, importImage,
  importImageFiles, pickImageFiles, readClipboardImage, storeAsset,
} from './assets';
import { applyEditCommand } from './edit';
import { createEmptyProject, createProjectCopy, summarizeProject } from './factory';
import type { ProjectStore } from './index';
import {
  describeDamaged, loadProject, missing, projectIo, renameWithRetry, restoreProject, retryFileLock, writeProjectSync,
} from './persistence';
import { ASSET_ID_PATTERN, describe, invalidCommand, PROJECT_ID_PATTERN, validName, validOutfitType } from './validation';

const SAVE_WINDOW_MS = 300;
const THUMB_EDGE = 320;

type Operation = typeof import('./settingsAccess');

interface StoreServices extends Pick<Operation, 'getSettings' | 'updateSettings'> {
  broadcast?<E extends keyof StudioEvents>(event: E, payload: StudioEvents[E]): void;
}

interface SaveBatch {
  project: Project;
  reasons: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
  committed: Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
}

export class FileProjectStore implements ProjectStore {
  private root: string | undefined;
  private operations = Promise.resolve();
  private readonly pending = new Map<string, SaveBatch>();
  private readonly recentWrites = new Map<string, number>();
  private services: StoreServices | undefined;

  /** rootDir 用于节点测试。真实模式每次操作读取当前数据目录设置。 */
  constructor(private readonly rootDir?: string, services?: StoreServices) {
    this.root = this.overrideRoot();
    this.services = services;
  }

  configure(services: StoreServices): void {
    this.services = services;
  }

  private async settings() {
    return this.services ?? import('./settingsAccess');
  }

  async list(): Promise<ProjectSummary[]> {
    return this.run(async () => this.listAt(await this.projectsRoot()));
  }

  async listDamaged(): Promise<DamagedProject[]> {
    return this.run(async () => {
      const root = await this.projectsRoot();
      const damaged: DamagedProject[] = [];
      for (const id of await this.projectIds(root)) {
        try {
          await this.read(root, id);
        } catch (err) {
          if (!(err instanceof StudioError)) throw err;
          if (err.appError.code === 'PROJECT_NOT_FOUND') continue;
          if (err.appError.code !== 'PROJECT_CORRUPT' && err.appError.code !== 'PROJECT_IO') throw err;
          damaged.push(await describeDamaged(this.dirAt(root, id), id, err));
        }
      }
      return damaged.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
    });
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
      const { updateSettings } = await this.settings();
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
      const copy = createProjectCopy(source, input, ulid(), new Date().toISOString());
      return this.publishNew(root, copy, (stage) => copyAssetFiles(join(root, id), stage, copy.assets));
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
      this.recentWrites.delete(dir);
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
    return this.change(id, 'importFiles', (draft, dir) => importImageFiles(draft, dir, paths));
  }

  async importClipboard(id: Id): Promise<ImportResult> {
    await this.get(id);
    const data = await readClipboardImage();
    return this.change(id, 'importClipboard', (draft, dir) =>
      importImage(draft, dir, data, { type: 'paste' }, '剪贴板图片'));
  }

  async importBytes(id: Id, data: Uint8Array, fileName: string): Promise<ImportResult> {
    const name = importFileName(fileName);
    return this.change(id, 'importBytes', (draft, dir) =>
      importImage(draft, dir, data, { type: 'import', fileName: name }, name));
  }

  async saveGeneratedAsset(id: Id, data: Uint8Array, origin: AssetOrigin): Promise<Asset> {
    const source = generatedOrigin(origin);
    return this.change(id, 'saveGeneratedAsset', (draft, dir) =>
      storeAsset(draft, dir, data, source, '生成结果'));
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
          await renameWithRetry(tmp, thumb);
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
    let flushing = false;
    let resuming = false;
    const reportFailure = (error: unknown) => {
      console.error('[file-store] 退出前写入失败', error);
      dialog.showErrorBox('任务保存失败', '检测到任务写入失败。请检查数据目录和磁盘空间。');
    };
    app.on('before-quit', (event) => {
      if (resuming) return;
      event.preventDefault();
      if (flushing) return;
      flushing = true;
      void this.flush().then(
        () => {
          resuming = true;
          try {
            app.quit();
          } finally {
            // 其他 before-quit / close 监听器可能取消退出，下次退出重新刷盘。
            resuming = false;
            flushing = false;
          }
        },
        (error: unknown) => {
          flushing = false;
          reportFailure(error);
        },
      );
    });
    const flushForSession = () => {
      const failures: unknown[] = [];
      for (const [dir, batch] of this.pending) {
        try {
          writeProjectSync(dir, batch.project);
          this.finishWrite(dir, batch);
          batch.resolve();
          void this.run(() => this.notify(resolve(dir, '..'), batch.project));
        } catch (error) {
          failures.push(projectIo(`写入任务 ${batch.project.id} 失败`, error));
        }
      }
      if (failures.length) reportFailure(new AggregateError(failures, '写入待保存任务失败'));
    };
    app.on('browser-window-created', (_event, window) => {
      window.on('query-session-end', flushForSession);
      window.on('session-end', flushForSession);
    });
    app.on('will-quit', flushForSession);
  }

  private overrideRoot(): string | undefined {
    const dir = this.rootDir ?? process.env['STUDIO_DATA_DIR'];
    return dir ? resolve(dir, 'projects') : undefined;
  }

  private async projectsRoot(): Promise<string> {
    const override = this.overrideRoot();
    if (override) return (this.root = override);
    const { getSettings } = await this.settings();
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
    const staged = this.pending.get(dir);
    return staged ? structuredClone(staged.project) : loadProject(dir, id);
  }

  private async projectIds(root: string): Promise<Id[]> {
    const entries = await readdir(root, { withFileTypes: true }).catch((err: unknown) => {
      if (missing(err)) return [];
      throw projectIo('读取任务目录失败', err);
    });
    return entries.filter((entry) => entry.isDirectory() && PROJECT_ID_PATTERN.test(entry.name))
      .map((entry) => entry.name);
  }

  private async listAt(root: string): Promise<ProjectSummary[]> {
    const projects: ProjectSummary[] = [];
    for (const id of await this.projectIds(root)) {
      try {
        projects.push(summarizeProject(await this.read(root, id)));
      } catch (err) {
        if (!(err instanceof StudioError) ||
            !['PROJECT_NOT_FOUND', 'PROJECT_CORRUPT', 'PROJECT_IO'].includes(err.appError.code)) throw err;
      }
    }
    return projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
  }

  private async notify(root: string, project?: Project): Promise<void> {
    const broadcast = this.services?.broadcast;
    if (!broadcast) return;
    try {
      if (project) broadcast('project:changed', { project: structuredClone(project) });
      broadcast('projects:listChanged', { projects: await this.listAt(root) });
    } catch (err) {
      // 提交已经完成，通知出错单独记录，避免把已经保存的数据报告为保存失败。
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
      await retryFileLock(() => writeProjectSync(stage!, project));
      await renameWithRetry(stage, this.dirAt(root, project.id));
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
    const batch: SaveBatch = {
      committed, project, reasons: new Set([reason]), resolve: resolveCommit, reject: rejectCommit,
    };
    this.pending.set(dir, batch);
    const now = performance.now();
    for (const [key, writtenAt] of this.recentWrites) {
      if (now - writtenAt >= SAVE_WINDOW_MS) this.recentWrites.delete(key);
    }
    const lastWrite = this.recentWrites.get(dir);
    const scheduleCommit = () => {
      void this.run(() => this.commit(root, dir, batch)).catch((err: unknown) => {
        console.error('[file-store] 自动保存失败：', describe(err));
      });
    };
    // 排在已接收的操作之后立即提交。此后以首次写入完成为准合并后沿。
    if (lastWrite === undefined) scheduleCommit();
    else batch.timer = setTimeout(scheduleCommit, SAVE_WINDOW_MS - (now - lastWrite));
    return batch;
  }

  private finishWrite(dir: string, batch: SaveBatch): void {
    clearTimeout(batch.timer);
    this.pending.delete(dir);
    this.recentWrites.set(dir, performance.now());
  }

  private async commit(root: string, dir: string, expected = this.pending.get(dir)): Promise<void> {
    const batch = this.pending.get(dir);
    if (!batch || batch !== expected) return;
    clearTimeout(batch.timer);
    try {
      const written = await retryFileLock(() => {
        // 会话结束事件可能在退避期间同步保存了同一个批次。
        if (this.pending.get(dir) !== batch) return false;
        writeProjectSync(dir, batch.project);
        this.finishWrite(dir, batch);
        return true;
      });
      if (!written) return;
    } catch (err) {
      this.pending.delete(dir);
      const error = projectIo(`写入任务 ${batch.project.id} 失败（${[...batch.reasons].join(', ')}）`,
        err instanceof StudioError ? err.appError.detail ?? err.message : err);
      batch.reject(error);
      throw error;
    }
    await this.notify(root, batch.project);
    batch.resolve();
  }
}
