/**
 * 任务存储接口（正式的文件存储由 T2 实现）
 *
 * 主进程里对任务的所有读写都经过 getStore()。演示模式与各工作包单测使用 MemoryProjectStore（./memory）。
 */
import type { CreateProjectInput, DuplicateProjectInput, EditCommand, ImportResult } from '@shared/ipc';
import type { Asset, AssetOrigin, Id, Project, ProjectSummary, Sha256 } from '@shared/types';
import { notImplemented } from '../util/notImplemented';

export interface ProjectStore {
  /** 任务列表，按更新时间倒序 */
  list(): Promise<ProjectSummary[]>;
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

function todo(method: string): never {
  return notImplemented(`store.${method}`, 'T2');
}

/** 正式的文件存储（T2 实现）。T0 只占位：每个方法都抛 NOT_IMPLEMENTED */
export class FileProjectStore implements ProjectStore {
  async list(): Promise<ProjectSummary[]> {
    return todo('list');
  }
  async create(_input: CreateProjectInput): Promise<Project> {
    return todo('create');
  }
  async open(_id: Id): Promise<Project> {
    return todo('open');
  }
  async get(_id: Id): Promise<Project> {
    return todo('get');
  }
  async duplicate(_id: Id, _input: DuplicateProjectInput): Promise<Project> {
    return todo('duplicate');
  }
  async rename(_id: Id, _name: string): Promise<Project> {
    return todo('rename');
  }
  async remove(_id: Id): Promise<void> {
    return todo('remove');
  }
  async applyEdit(_id: Id, _command: EditCommand): Promise<Project> {
    return todo('applyEdit');
  }
  async mutate(_id: Id, _fn: (draft: Project) => void, _reason: string): Promise<Project> {
    return todo('mutate');
  }
  async pickAndImport(_id: Id): Promise<ImportResult> {
    return todo('pickAndImport');
  }
  async importFiles(_id: Id, _paths: string[]): Promise<ImportResult> {
    return todo('importFiles');
  }
  async importClipboard(_id: Id): Promise<ImportResult> {
    return todo('importClipboard');
  }
  async importBytes(_id: Id, _data: Uint8Array, _fileName: string): Promise<ImportResult> {
    return todo('importBytes');
  }
  async saveGeneratedAsset(_id: Id, _data: Uint8Array, _origin: AssetOrigin): Promise<Asset> {
    return todo('saveGeneratedAsset');
  }
  async assetPath(_id: Id, _assetId: Sha256, _variant: 'thumb' | 'full'): Promise<string> {
    return todo('assetPath');
  }
  projectDir(_id: Id): string {
    return todo('projectDir');
  }
}

let current: ProjectStore = new FileProjectStore();

export function getStore(): ProjectStore {
  return current;
}

/** 替换当前存储：演示模式与单测使用 */
export function setStore(store: ProjectStore): void {
  current = store;
}
