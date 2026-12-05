/**
 * 主进程 ↔ 界面的接口（契约 v1）
 *
 * - 界面只通过 window.api（GarmentStudioApi）访问主进程，不直接用 ipcRenderer。
 * - 主进程每个处理函数都返回 IpcResult 信封。预加载脚本只暴露底层通道 window.studioBridge；
 *   界面进程启动时由 renderer/src/api.ts 的 createApi() 生成 window.api，在界面进程内拆信封，失败时抛出 StudioError
 *   （contextBridge 跨界传递错误对象会丢失自定义属性，所以不在预加载里抛错，见决策 D11）。
 * - 对任务的所有修改都走 edit.apply(EditCommand)，主进程校验、落盘后广播 project:changed。
 */
import type { AppError } from './errors';
import type {
  Angle,
  AppInfo,
  AppSettings,
  Asset,
  CloudMachineStatus,
  ConnectionReport,
  DamagedProject,
  ExportRecord,
  Facing,
  GarmentId,
  GpuScan,
  Id,
  Job,
  JobProgress,
  JobSpec,
  OutfitType,
  OutputSettings,
  Project,
  ProjectSummary,
  QueueSnapshot,
  Readiness,
  RefOverride,
  ReviewChecklist,
  ReviewStatus,
  Sha256,
  SlotTarget,
  TemplatePreview,
  TemplateSummary,
  VideoJob,
  Warning,
} from './types';

/* ------------------------------------------------------------------ */
/* 信封与工具类型                                                       */
/* ------------------------------------------------------------------ */

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: AppError };

export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/* ------------------------------------------------------------------ */
/* 编辑命令                                                            */
/* ------------------------------------------------------------------ */

export type EditCommand =
  /** 切换品类组合。从双件切到单件会移除服装 B 的槽位设置（素材文件保留），界面需先确认 */
  | { type: 'setOutfitType'; outfitType: OutfitType }
  | { type: 'setModelInfo'; name?: string; wearing?: string }
  | { type: 'setGarmentInfo'; garmentId: GarmentId; name?: string; description?: string }
  | { type: 'assignSlot'; target: SlotTarget; angle: Angle; assetId: Sha256 }
  | { type: 'clearSlot'; target: SlotTarget; angle: Angle }
  | { type: 'setSlotOptions'; target: SlotTarget; angle: Angle; mirrored?: boolean; facing?: Facing }
  /** 服装侧面/背面没有图时，用文字描述代替 */
  | { type: 'setSlotTextOnly'; garmentId: GarmentId; angle: Angle; text: string }
  | { type: 'addAux'; garmentId: GarmentId; assetId: Sha256; label: string; useIn: Angle[] }
  | { type: 'updateAux'; garmentId: GarmentId; auxId: Id; label?: string; useIn?: Angle[]; mirrored?: boolean }
  | { type: 'removeAux'; garmentId: GarmentId; auxId: Id }
  | { type: 'addDetail'; garmentId: GarmentId; assetId: Sha256; label: string; useIn: Angle[] }
  | { type: 'updateDetail'; garmentId: GarmentId; detailId: Id; label?: string; useIn?: Angle[] }
  | { type: 'removeDetail'; garmentId: GarmentId; detailId: Id }
  | {
      type: 'setPrompt';
      fittingTemplateId?: string;
      outputPresetId?: string;
      common?: string;
      perAngle?: Partial<Record<Angle, string>>;
      fixTags?: Partial<Record<Angle, string[]>>;
    }
  | { type: 'setOutput'; patch: Partial<OutputSettings> }
  | { type: 'setAngleEnabled'; angle: Angle; enabled: boolean }
  | { type: 'setRefOverrides'; angle: Angle; overrides: RefOverride[] }
  | { type: 'selectResult'; angle: Angle; resultId: Id }
  | { type: 'setReview'; angle: Angle; review: ReviewStatus; note?: string; checklist?: Partial<ReviewChecklist> }
  /** M2：确认或驳回 AI 补图 */
  | { type: 'approveFill'; target: SlotTarget; angle: Angle; resultId: Id }
  | { type: 'rejectFill'; target: SlotTarget; angle: Angle; resultId: Id };

/* ------------------------------------------------------------------ */
/* 请求与返回                                                          */
/* ------------------------------------------------------------------ */

export interface CreateProjectInput {
  name: string;
  outfitType: OutfitType;
}

export interface DuplicateProjectInput {
  name: string;
  /** 新任务保留哪些内容。最常见：只保留模特（同一模特换下一件衣服） */
  keep: Array<'model' | 'garments' | 'prompt' | 'output'>;
}

export interface ImportResult {
  assets: Asset[];
  warnings: Warning[];
  errors: AppError[];
}

export interface GenerateRequest {
  /** M1 只有 fitting；补图在 M2 增加 */
  kind: 'fitting';
  angles: Angle[];
  /** 不填则用任务的 output.candidates */
  candidates?: number;
}

export interface ExportRequest {
  angles: Angle[];
  /** null 表示任务默认导出目录（任务目录下 exports/） */
  dir: string | null;
  /** 同时导出三视图拼板 */
  contactSheet: boolean;
  /** 允许导出未通过审核的角度（界面必须先让用户确认） */
  allowUnapproved: boolean;
}

export interface OptimizerSuggestion {
  /** 建议写入「服装描述」的英文文本 */
  text: string;
  /** 给用户核对的中文摘要 */
  summaryZh: string;
  /** 使用的服务配置 */
  profileId: Id;
  /** 服务配置的显示名，例如「ChatGPT（OpenAI 官方）」 */
  provider: string;
  model: string;
  tookMs: number;
}

export interface OptimizerTestResult {
  ok: true;
  profileId: Id;
  provider: string;
  model: string;
  tookMs: number;
}

export interface VideoEnqueueInput {
  projectId: Id;
  /** 首帧来源：任务素材 id（如试穿结果图的 assetId） */
  sourceAssetId: Sha256;
  angle?: Angle | null;
  sourceLabel?: string;
  prompt: string;
  width?: number;
  height?: number;
  length?: number;
  steps?: number;
  seed?: number;
}

export interface CloudAuthStartResult {
  authUrl: string;
}

/* ------------------------------------------------------------------ */
/* window.api                                                          */
/* ------------------------------------------------------------------ */

export interface GarmentStudioApi {
  app: {
    info(): Promise<AppInfo>;
    /** 在资源管理器里打开日志目录（AppInfo.logDir），不存在时先创建。T8 实现，此前报 NOT_IMPLEMENTED */
    openLogDir(): Promise<void>;
  };
  settings: {
    get(): Promise<AppSettings>;
    update(patch: DeepPartial<AppSettings>): Promise<AppSettings>;
    /**
     * 只写不读：给指定服务配置保存 API Key（safeStorage 加密，界面永远拿不到明文）。传 null 表示清除。
     * 配置本身（名称、地址、模型）用 update({ optimizer: { profiles } }) 增删改；删除配置时主进程同时删掉它的密钥。
     */
    setOptimizerKey(profileId: Id, key: string | null): Promise<AppSettings>;
    /** 只写不读：为 Nano Banana 生图保存自定义加密 API Key；传 null 清除并回退到默认密钥文件 */
    setNanoBananaKey(key: string | null): Promise<AppSettings>;
    pickDirectory(title: string, defaultPath?: string): Promise<string | null>;
  };
  projects: {
    /** 按更新时间倒序。单个任务损坏不影响其他任务：损坏的不在这里，见 listDamaged() */
    list(): Promise<ProjectSummary[]>;
    /** 读不出来的任务，没有时返回空数组。界面在启动时以及恢复、删除之后调用 */
    listDamaged(): Promise<DamagedProject[]>;
    /**
     * 用 project.json.bak 恢复损坏的任务：先校验备份，再把损坏文件改名保留现场，然后原子替换。
     * 成功后广播 projects:listChanged 与 project:changed；没有可用备份时报 PROJECT_CORRUPT。
     */
    restoreBackup(id: Id): Promise<Project>;
    create(input: CreateProjectInput): Promise<Project>;
    open(id: Id): Promise<Project>;
    duplicate(id: Id, input: DuplicateProjectInput): Promise<Project>;
    rename(id: Id, name: string): Promise<Project>;
    /** 移到系统回收站；对损坏的任务同样有效 */
    remove(id: Id): Promise<void>;
  };
  edit: {
    apply(projectId: Id, command: EditCommand): Promise<Project>;
  };
  assets: {
    /** 打开系统文件选择框 */
    pickAndImport(projectId: Id): Promise<ImportResult>;
    /** 拖拽进来的文件路径 */
    importFiles(projectId: Id, paths: string[]): Promise<ImportResult>;
    importClipboard(projectId: Id): Promise<ImportResult>;
    importBytes(projectId: Id, data: Uint8Array, fileName: string): Promise<ImportResult>;
  };
  templates: {
    list(): Promise<TemplateSummary[]>;
    preview(projectId: Id, angle: Angle, templateId: string): Promise<TemplatePreview>;
    saveAs(templateId: string, name: string): Promise<TemplateSummary>;
    remove(templateId: string): Promise<void>;
  };
  generation: {
    readiness(projectId: Id): Promise<Readiness>;
    /** 预览某角度将要提交的内容：参考列表、Picture 编号、最终提示词、尺寸、哈希 */
    preview(projectId: Id, angle: Angle): Promise<JobSpec>;
    enqueue(projectId: Id, request: GenerateRequest): Promise<Job[]>;
    cancel(jobId: Id): Promise<void>;
    queue(): Promise<QueueSnapshot>;
  };
  exporter: {
    run(projectId: Id, request: ExportRequest): Promise<ExportRecord>;
    openFolder(dir: string): Promise<void>;
  };
  comfy: {
    check(): Promise<ConnectionReport>;
    start(): Promise<ConnectionReport>;
    /** 只能停止由本软件启动的 ComfyUI */
    stop(): Promise<void>;
    logTail(lines: number): Promise<string>;
  };
  gpu: {
    scan(): Promise<GpuScan>;
    /**
     * free：调用对方 ComfyUI 的 /free，只释放显存不关闭；close：结束进程。
     * confirmed 必须为 true，表示界面已经让用户确认过（决策 D7）。
     */
    release(occupantId: string, mode: 'free' | 'close', confirmed: true): Promise<GpuScan>;
  };
  optimizer: {
    /** 用一个极小的请求测试指定配置（不传则测试当前配置）：地址、密钥、模型、网络与代理是否可用 */
    test(profileId?: Id): Promise<OptimizerTestResult>;
    /** 从服务商获取可用的模型 id 列表，供界面选择 */
    listModels(profileId: Id): Promise<string[]>;
    /** 看图写服装描述；hint 是用户写的中文要点，可为空 */
    describeGarment(projectId: Id, garmentId: GarmentId, hint: string): Promise<OptimizerSuggestion>;
    /** 把用户写的中文/零散描述润色成英文描述（不上传图片） */
    refineText(projectId: Id, garmentId: GarmentId, text: string): Promise<OptimizerSuggestion>;
  };
  /** 云端图生视频与 PRO 6000 自动开关机管家 */
  video: {
    status(): Promise<CloudMachineStatus>;
    refresh(): Promise<CloudMachineStatus>;
    beginAuth(): Promise<CloudAuthStartResult>;
    completeAuth(code: string): Promise<CloudMachineStatus>;
    startMachine(): Promise<CloudMachineStatus>;
    stopMachine(): Promise<CloudMachineStatus>;
    restartMachine(mode: 'kernel' | 'vm'): Promise<CloudMachineStatus>;
    listJobs(projectId?: Id): Promise<VideoJob[]>;
    enqueue(input: VideoEnqueueInput): Promise<VideoJob>;
    cancelJob(jobId: Id): Promise<void>;
    openVideoFolder(projectId: Id): Promise<void>;
  };
  /** 订阅主进程事件，返回取消订阅函数 */
  on<E extends keyof StudioEvents>(event: E, listener: (payload: StudioEvents[E]) => void): () => void;
}

/* ------------------------------------------------------------------ */
/* 主进程 → 界面事件                                                    */
/* ------------------------------------------------------------------ */

export interface StudioEvents {
  'project:changed': { project: Project };
  'projects:listChanged': { projects: ProjectSummary[] };
  'queue:changed': QueueSnapshot;
  'job:progress': { jobId: Id; projectId: Id; progress: JobProgress };
  'comfy:status': ConnectionReport;
  /** 启动检查发现其他程序占用显存时推送，界面弹确认框（决策 D7） */
  'gpu:occupied': GpuScan;
  'video:machine': CloudMachineStatus;
  'video:jobs': { jobs: VideoJob[] };
}

/* ------------------------------------------------------------------ */
/* 通道名                                                              */
/* ------------------------------------------------------------------ */

/** invoke 通道：studio:<命名空间>.<方法>，与 GarmentStudioApi 一一对应 */
export const IPC = {
  appInfo: 'studio:app.info',
  appOpenLogDir: 'studio:app.openLogDir',
  settingsGet: 'studio:settings.get',
  settingsUpdate: 'studio:settings.update',
  settingsSetOptimizerKey: 'studio:settings.setOptimizerKey',
  settingsSetNanoBananaKey: 'studio:settings.setNanoBananaKey',
  settingsPickDirectory: 'studio:settings.pickDirectory',
  projectsList: 'studio:projects.list',
  projectsListDamaged: 'studio:projects.listDamaged',
  projectsRestoreBackup: 'studio:projects.restoreBackup',
  projectsCreate: 'studio:projects.create',
  projectsOpen: 'studio:projects.open',
  projectsDuplicate: 'studio:projects.duplicate',
  projectsRename: 'studio:projects.rename',
  projectsRemove: 'studio:projects.remove',
  editApply: 'studio:edit.apply',
  assetsPickAndImport: 'studio:assets.pickAndImport',
  assetsImportFiles: 'studio:assets.importFiles',
  assetsImportClipboard: 'studio:assets.importClipboard',
  assetsImportBytes: 'studio:assets.importBytes',
  templatesList: 'studio:templates.list',
  templatesPreview: 'studio:templates.preview',
  templatesSaveAs: 'studio:templates.saveAs',
  templatesRemove: 'studio:templates.remove',
  generationReadiness: 'studio:generation.readiness',
  generationPreview: 'studio:generation.preview',
  generationEnqueue: 'studio:generation.enqueue',
  generationCancel: 'studio:generation.cancel',
  generationQueue: 'studio:generation.queue',
  exporterRun: 'studio:exporter.run',
  exporterOpenFolder: 'studio:exporter.openFolder',
  comfyCheck: 'studio:comfy.check',
  comfyStart: 'studio:comfy.start',
  comfyStop: 'studio:comfy.stop',
  comfyLogTail: 'studio:comfy.logTail',
  gpuScan: 'studio:gpu.scan',
  gpuRelease: 'studio:gpu.release',
  optimizerTest: 'studio:optimizer.test',
  optimizerListModels: 'studio:optimizer.listModels',
  optimizerDescribeGarment: 'studio:optimizer.describeGarment',
  optimizerRefineText: 'studio:optimizer.refineText',
  videoStatus: 'studio:video.status',
  videoRefresh: 'studio:video.refresh',
  videoBeginAuth: 'studio:video.beginAuth',
  videoCompleteAuth: 'studio:video.completeAuth',
  videoStartMachine: 'studio:video.startMachine',
  videoStopMachine: 'studio:video.stopMachine',
  videoRestartMachine: 'studio:video.restartMachine',
  videoListJobs: 'studio:video.listJobs',
  videoEnqueue: 'studio:video.enqueue',
  videoCancelJob: 'studio:video.cancelJob',
  videoOpenVideoFolder: 'studio:video.openVideoFolder',
} as const;

/** 事件通道：studio-event:<事件名> */
export function eventChannel(event: keyof StudioEvents): string {
  return `studio-event:${event}`;
}

/* ------------------------------------------------------------------ */
/* 素材访问协议                                                         */
/* ------------------------------------------------------------------ */

/** 自定义协议：界面用它显示图片，不暴露真实磁盘路径 */
export const ASSET_PROTOCOL = 'studio-asset';

/**
 * 生成图片地址：studio-asset://local/<projectId>/<assetId>/<variant>
 * thumb 为缩略图（长边约 320），full 为原图
 */
export function assetUrl(projectId: Id, assetId: Sha256, variant: 'thumb' | 'full' = 'thumb'): string {
  return `${ASSET_PROTOCOL}://local/${encodeURIComponent(projectId)}/${assetId}/${variant}`;
}

/** 生成云端视频成片播放地址：studio-asset://video/<projectId>/<fileName> */
export function videoAssetUrl(projectId: Id, fileName: string): string {
  return `${ASSET_PROTOCOL}://video/${encodeURIComponent(projectId)}/${encodeURIComponent(fileName)}`;
}
