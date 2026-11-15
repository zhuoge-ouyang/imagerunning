/**
 * 任务存储接口（正式的文件存储由 T2 实现）
 *
 * 主进程里对任务的所有读写都经过 getStore()。演示模式与各工作包单测使用 MemoryProjectStore（./memory）。
 */
import type { CreateProjectInput, DuplicateProjectInput, EditCommand, ImportResult } from '@shared/ipc';
import type { Asset, AssetOrigin, DamagedProject, Id, Project, ProjectSummary, Sha256 } from '@shared/types';
import { FileProjectStore } from './file';

export { FileProjectStore } from './file';

export interface ProjectStore {
  /** 任务列表，按更新时间倒序；跳过读不出来的任务，不因单个任务损坏而整体失败 */
  list(): Promise<ProjectSummary[]>;
  /** 读不出来的任务（契约见 DamagedProject） */
  listDamaged(): Promise<DamagedProject[]>;
  /** 用 project.json.bak 恢复损坏的任务（契约见 GarmentStudioApi.projects.restoreBackup） */
  restoreFromBackup(id: Id): Promise<Project>;
  create(input: CreateProjectInput): Promise<Project>;
  /** 界面打开任务（可做最近打开记录、数据迁移等） */
  open(id: Id): Promise<Project>;
  /** 主进程内部读取任务，不产生副作用 */
  get(id: Id): Promise<Project>;
  duplicate(id: Id, input: DuplicateProjectInput): Promise<Project>;
  rename(id: Id, name: string): Promise<Project>;
  remove(id: Id): Promise<void>;
  /** 执行界面发来的编辑命令：校验 → 修改 → 保存 */
  applyEdit(id: Id, command: EditCommand): Promise<Project>;
  /** 主进程内部修改（例如生成队列写入作业和结果）：fn 在草稿上修改，抛错时任务不变；reason 用于日志 */
  mutate(id: Id, fn: (draft: Project) => void, reason: string): Promise<Project>;
  pickAndImport(id: Id): Promise<ImportResult>;
  importFiles(id: Id, paths: string[]): Promise<ImportResult>;
  importClipboard(id: Id): Promise<ImportResult>;
  importBytes(id: Id, data: Uint8Array, fileName: string): Promise<ImportResult>;
  /** 保存生成结果图片（内容寻址，同一张图只存一份） */
  saveGeneratedAsset(id: Id, data: Uint8Array, origin: AssetOrigin): Promise<Asset>;
  /** 素材文件的绝对路径（素材协议、上传 ComfyUI 用） */
  assetPath(id: Id, assetId: Sha256, variant: 'thumb' | 'full'): Promise<string>;
  /** 任务目录的绝对路径 */
  projectDir(id: Id): string;
}

const fileStore = new FileProjectStore();
let current: ProjectStore = fileStore;

if (process.versions.electron) {
  void Promise.all([import('electron'), import('../paths')]).then(([{ app, dialog }, { isDemo }]) => {
    if (!isDemo()) fileStore.registerQuitHandler(app, dialog);
  }).catch((err: unknown) => console.error('[file-store] 注册退出刷盘失败：', err));
}

export function getStore(): ProjectStore {
  return current;
}

/** 替换当前存储：演示模式与单测使用 */
export function setStore(store: ProjectStore): void {
  current = store;
}
