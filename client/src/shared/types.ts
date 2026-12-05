/**
 * 数据契约 v1（服装换装工作台）
 *
 * 这里定义主进程、预加载脚本和界面之间共享的全部数据结构。
 * 只有总控（架构负责人）可以修改本目录；执行者需要改动时，在任务报告里提出「契约变更请求」。
 * 任何修改都要同步 docs/03-数据契约.md，并在 docs/01-决策记录.md 登记。
 */

export const CONTRACT_VERSION = 1 as const;

/* ------------------------------------------------------------------ */
/* 基础类型                                                            */
/* ------------------------------------------------------------------ */

/** ISO 8601 时间字符串，例如 2026-11-14T08:30:00.000Z */
export type IsoTime = string;
/** ULID：26 位 ASCII，按时间排序。任务、作业、结果等都用它做 id */
export type Id = string;
/** 64 位小写十六进制 sha256 */
export type Sha256 = string;

/** 角度。首版固定正/侧/背；代码里一律遍历 ANGLES 常量，不要写死三个分支 */
export type Angle = 'front' | 'side' | 'back';

/** 品类组合：单件四种 + 双件两种 */
export type OutfitType = 'top' | 'pants' | 'skirt' | 'dress' | 'top+pants' | 'top+skirt';
export type GarmentCategory = 'top' | 'pants' | 'skirt' | 'dress';
/** 单件为 single；双件时 g1 = upper（上衣），g2 = lower（裤装/半身裙） */
export type GarmentRole = 'single' | 'upper' | 'lower';
export type GarmentId = 'g1' | 'g2';

/** 人物或衣服在画面中的朝向（仅侧面使用） */
export type Facing = 'left' | 'right' | 'unknown';

/* ------------------------------------------------------------------ */
/* 素材                                                                */
/* ------------------------------------------------------------------ */

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

export type AssetOrigin =
  /** 从文件导入。只记录文件名，不记录完整路径 */
  | { type: 'import'; fileName: string }
  /** 从剪贴板粘贴 */
  | { type: 'paste' }
  /** 由生成作业产出 */
  | { type: 'generated'; jobId: Id; resultId: Id };

/** 内容寻址：id 就是文件内容的 sha256，同一张图重复导入只存一份 */
export interface Asset {
  id: Sha256;
  /** 相对任务目录的路径，例如 assets/<sha256>.png */
  file: string;
  mime: ImageMime;
  width: number;
  height: number;
  bytes: number;
  origin: AssetOrigin;
  createdAt: IsoTime;
}

/* ------------------------------------------------------------------ */
/* 视角槽位：模特 × 角度、服装 × 角度                                    */
/* ------------------------------------------------------------------ */

/**
 * empty     待补齐
 * original  原图（用户导入）
 * ai_fill   AI 补图（M2）。fillApproved 为 true 才能用于出图
 * text_only 无图，用文字描述代替（仅服装的侧面/背面可用）
 */
export type SlotSource = 'empty' | 'original' | 'ai_fill' | 'text_only';

export interface ViewSlot {
  source: SlotSource;
  /** empty / text_only 时为 null */
  assetId: Sha256 | null;
  /** source = ai_fill 时：对应的补图结果 id */
  fillResultId: Id | null;
  /** source = ai_fill 时：是否已人工确认 */
  fillApproved: boolean;
  /** 仅侧面有意义 */
  facing: Facing;
  /** 送入模型前是否水平翻转（原文件不变，生成时派生翻转图） */
  mirrored: boolean;
  /** source = text_only 时必填 */
  textDescription: string;
}

export type SlotTarget = { type: 'model' } | { type: 'garment'; garmentId: GarmentId };

export interface ModelSet {
  /** M2 模特库来源；M1 恒为 null */
  libraryId: Id | null;
  /** 显示名，例如「模特 A」 */
  name: string;
  /** 底图上模特当前的穿着（英文最佳），提示词用，例如 white tank top and black shorts */
  wearing: string;
  views: Record<Angle, ViewSlot>;
}

/** 辅助参考：斜侧、平铺、挂拍等无法归到正/侧/背的图 */
export interface AuxRef {
  id: Id;
  assetId: Sha256;
  label: string;
  /** 用于哪些角度的生成 */
  useIn: Angle[];
  mirrored: boolean;
}

/** 特写：面料、印花、蕾丝、走线、拉链、纽扣、五金 */
export interface DetailRef {
  id: Id;
  assetId: Sha256;
  label: string;
  useIn: Angle[];
}

export interface Garment {
  id: GarmentId;
  role: GarmentRole;
  category: GarmentCategory;
  /** 显示名，例如「蓝色衬衫」 */
  name: string;
  /** 服装描述：提示词正文的一部分。可以手写，也可以由云端优化生成 */
  description: string;
  views: Record<Angle, ViewSlot>;
  aux: AuxRef[];
  details: DetailRef[];
}

/* ------------------------------------------------------------------ */
/* 提示词与输出                                                         */
/* ------------------------------------------------------------------ */

export interface PromptState {
  /** 换装模板 id，例如 fitting/dress@1 */
  fittingTemplateId: string;
  /** 出片模板 id，例如 output/keep-background@1 */
  outputPresetId: string;
  /** 通用补充：对所有角度生效 */
  common: string;
  /** 角度补充 */
  perAngle: Record<Angle, string>;
  /** 返修标签 id（M2/T9；M1 恒为空数组） */
  fixTags: Record<Angle, string[]>;
}

export interface OutputSettings {
  /** 0 表示跟随 Picture 1（H3 节点默认行为，短边约 1024） */
  width: number;
  height: number;
  /** 每个角度一次出几张候选，1–4 */
  candidates: number;
  /** fixed：第 k 张种子 = seed + k；random：每次随机 */
  seedMode: 'fixed' | 'random';
  seed: number;
}

/* ------------------------------------------------------------------ */
/* 角度工作状态与审核                                                   */
/* ------------------------------------------------------------------ */

/** none 尚无结果；pending 待审核；approved 已通过；needs_fix 需返修 */
export type ReviewStatus = 'none' | 'pending' | 'approved' | 'needs_fix';

/**
 * 参考的稳定键（RefKey）：
 *   model:view:<angle>
 *   garment:<gid>:view:<angle>
 *   garment:<gid>:aux:<auxId>
 *   garment:<gid>:detail:<detailId>
 *   result:<angle>            已通过的成片作为一致性参考：M1 只用于侧面/背面手动加入 result:front（决策 D14），
 *                             解析为该角度选中且已通过的结果，参考角色 consistency；该结果未通过时跳过
 */
export type RefKey = string;

/** 用户对某角度「自动参考列表」的手动调整 */
export type RefOverride = { op: 'exclude'; key: RefKey } | { op: 'include'; key: RefKey };

export interface ReviewChecklist {
  /** 人物一致：脸、发型、体型、站姿 */
  person: boolean | null;
  /** 服装还原：轮廓、腰线、衣长、颜色、面料纹理、五金 */
  garment: boolean | null;
  /** 三视角一致 */
  consistency: boolean | null;
  /** 瑕疵：手部、背景、伪影 */
  artifacts: boolean | null;
}

export interface AngleState {
  /** 是否输出这个角度（可选输出角度） */
  enabled: boolean;
  /** 当前选中的结果（候选或历史版本之一） */
  selectedResultId: Id | null;
  review: ReviewStatus;
  reviewNote: string;
  checklist: ReviewChecklist;
  refOverrides: RefOverride[];
}

/* ------------------------------------------------------------------ */
/* 生成作业                                                             */
/* ------------------------------------------------------------------ */

/** fitting 试穿；model_fill 模特补图（M2）；garment_fill 服装补图（M2） */
export type JobKind = 'fitting' | 'model_fill' | 'garment_fill';
export type JobStatus = 'queued' | 'preparing' | 'running' | 'done' | 'failed' | 'canceled';
export type JobTarget = { type: 'model' } | { type: 'garment'; garmentId: GarmentId };

/**
 * model_base   Picture 1：被编辑的模特底图
 * garment_view 服装某角度的图
 * garment_aux  服装辅助参考
 * detail       特写
 * consistency  已通过成片作一致性参考（决策 D14：M1 只支持侧面/背面手动加入正面成片）
 * fill_source  补图时的来源图（M2）
 */
export type RefRole = 'model_base' | 'garment_view' | 'garment_aux' | 'detail' | 'consistency' | 'fill_source';

export interface JobInput {
  /** <Picture n> 的 n，从 1 开始；1 永远是被编辑的图 */
  picture: number;
  key: RefKey;
  assetId: Sha256;
  role: RefRole;
  garmentId: GarmentId | null;
  mirrored: boolean;
  /** 中文说明，例如「模特正面」「衬衫侧面（镜像）」 */
  label: string;
}

/** 最终提示词的各层来源，便于复查和撤销 */
export interface PromptParts {
  /** 换装模板渲染出的框架（含 Picture 角色说明、保留项、角度句） */
  template: string;
  /** 服装描述 */
  garment: string;
  /** 通用补充 */
  common: string;
  /** 角度补充 */
  angle: string;
  /** 出片模板句 */
  output: string;
  /** 返修标签句（M2） */
  fixes: string;
}

export interface ModelConfig {
  unet: string;
  clip: string;
  /** CLIPLoader 的 type，H3 为 minimax */
  clipType: string;
  vae: string;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
}

/** 分项哈希：用来判断某个结果是否「参考已变更 / 提示词已改 / 设置已改」。都不含种子 */
export interface SpecHashes {
  refs: Sha256;
  prompt: Sha256;
  settings: Sha256;
}

export interface JobSpec {
  kind: JobKind;
  angle: Angle;
  /** fitting 为 null；补图时为补图对象 */
  target: JobTarget | null;
  inputs: JobInput[];
  /** 发给 ComfyUI 的最终提示词原文 */
  prompt: string;
  promptParts: PromptParts;
  /** 0 表示跟随 Picture 1 */
  width: number;
  height: number;
  /** 每个候选一个种子，长度即候选数 */
  seeds: number[];
  /** 工作流模板 id，例如 fitting.h3@1 */
  workflowId: string;
  model: ModelConfig;
  hashes: SpecHashes;
  /** 输入中含 AI 补图或文字描述替代时为 true，结果会带「含推断」标记 */
  inferred: boolean;
}

export type JobPhase = 'upload' | 'queued' | 'encode' | 'sample' | 'decode' | 'fetch';

export interface JobProgress {
  /** 当前第几个候选，从 1 开始 */
  candidate: number;
  candidates: number;
  phase: JobPhase;
  /** 采样步数进度；非采样阶段为 0 */
  step: number;
  steps: number;
}

export interface Job {
  id: Id;
  projectId: Id;
  spec: JobSpec;
  status: JobStatus;
  createdAt: IsoTime;
  startedAt: IsoTime | null;
  finishedAt: IsoTime | null;
  progress: JobProgress | null;
  /** 每个候选一次 ComfyUI 提交 */
  comfyPromptIds: string[];
  resultIds: Id[];
  error: AppErrorShape | null;
}

export interface Result {
  id: Id;
  jobId: Id;
  kind: JobKind;
  angle: Angle;
  target: JobTarget | null;
  assetId: Sha256;
  seed: number;
  /** 从 0 开始 */
  candidateIndex: number;
  hashes: SpecHashes;
  inferred: boolean;
  durationMs: number;
  createdAt: IsoTime;
}

export type StaleReason = 'refs' | 'prompt' | 'settings';

/* ------------------------------------------------------------------ */
/* 导出                                                                */
/* ------------------------------------------------------------------ */

export interface ExportedFile {
  /** sheet 表示三视图拼板 */
  angle: Angle | 'sheet';
  resultId: Id | null;
  fileName: string;
}

export interface ExportRecord {
  id: Id;
  at: IsoTime;
  dir: string;
  files: ExportedFile[];
}

/* ------------------------------------------------------------------ */
/* 任务（Project）                                                      */
/* ------------------------------------------------------------------ */

export interface Project {
  contractVersion: typeof CONTRACT_VERSION;
  id: Id;
  /** 任务名，例如「蓝色衬衫」 */
  name: string;
  createdAt: IsoTime;
  updatedAt: IsoTime;
  outfitType: OutfitType;
  model: ModelSet;
  /** 单件 1 件；双件 2 件（g1 = upper，g2 = lower） */
  garments: Garment[];
  prompt: PromptState;
  output: OutputSettings;
  angles: Record<Angle, AngleState>;
  assets: Record<Sha256, Asset>;
  jobs: Record<Id, Job>;
  results: Record<Id, Result>;
  exports: ExportRecord[];
}

export interface ProjectSummary {
  id: Id;
  name: string;
  outfitType: OutfitType;
  updatedAt: IsoTime;
  /** 列表缩略图：优先用已通过的正面成片，其次模特正面 */
  thumb: { projectId: Id; assetId: Sha256 } | null;
  progress: Record<Angle, ReviewStatus | 'disabled'>;
}

/**
 * 读不出来的任务（project.json 损坏、缺失但留有 .bak/.tmp 等）。
 * projects.list() 跳过它们、照常返回其他任务；界面用 projects.listDamaged() 单独提示，并可从备份恢复或删除。
 */
export interface DamagedProject {
  id: Id;
  /** 从 project.json.bak 读到的任务名；备份也读不出时为 null（界面显示 id） */
  name: string | null;
  /** 中文原因，例如「project.json 无法解析」「检测到未完成的写入」 */
  reason: string;
  /** project.json.bak 存在、能解析且通过校验，可以用 projects.restoreBackup() 恢复 */
  canRestore: boolean;
  /** 任务目录或文件的最后修改时间，列表按它倒序 */
  updatedAt: IsoTime;
}

/* ------------------------------------------------------------------ */
/* 就绪检查（生成门槛）                                                 */
/* ------------------------------------------------------------------ */

export type BlockerCode =
  | 'ANGLE_DISABLED'
  | 'MODEL_VIEW_EMPTY'
  | 'MODEL_FILL_UNAPPROVED'
  | 'GARMENT_VIEW_EMPTY'
  | 'GARMENT_FILL_UNAPPROVED'
  | 'GARMENT_TEXT_EMPTY'
  | 'GARMENT_FRONT_REQUIRED'
  | 'JOB_ACTIVE';

export interface Blocker {
  code: BlockerCode;
  angle: Angle;
  garmentId: GarmentId | null;
  /** 中文，直接显示给用户，例如「背面：缺少模特背面底图」 */
  message: string;
}

/** ASPECT_MISMATCH：该角度的模特底图与出片尺寸宽高比不一致，模型要自己补背景或裁边（决策 D18） */
export type WarningCode =
  'LOW_RES_REF' | 'MANY_REFS' | 'INFERRED_INPUT' | 'STALE_RESULT' | 'MIRROR_ASYMMETRIC' | 'PROMPT_SOFT_LENGTH' | 'ASPECT_MISMATCH';

export interface Warning {
  code: WarningCode;
  angle: Angle | null;
  message: string;
}

export interface AngleReadiness {
  angle: Angle;
  ready: boolean;
  blockers: Blocker[];
  warnings: Warning[];
}

export interface Readiness {
  angles: Record<Angle, AngleReadiness>;
  /** 已启用且就绪的角度，按 ANGLES 顺序 */
  readyAngles: Angle[];
}

/* ------------------------------------------------------------------ */
/* 队列                                                                */
/* ------------------------------------------------------------------ */

export interface QueueItem {
  jobId: Id;
  projectId: Id;
  projectName: string;
  kind: JobKind;
  angle: Angle;
  status: JobStatus;
  progress: JobProgress | null;
}

export interface QueueSnapshot {
  items: QueueItem[];
}

/* ------------------------------------------------------------------ */
/* ComfyUI 连接与显存占用                                               */
/* ------------------------------------------------------------------ */

export interface GpuDevice {
  name: string;
  vramTotalMB: number;
  vramFreeMB: number;
}

export interface ConnectionCheck {
  /** service 服务可达；nodes 节点齐全；models 权重文件齐全 */
  id: 'service' | 'nodes' | 'models';
  ok: boolean;
  message: string;
  detail: string | null;
}

export interface ConnectionReport {
  at: IsoTime;
  ok: boolean;
  checks: ConnectionCheck[];
  device: GpuDevice | null;
  comfyVersion: string | null;
  /** ComfyUI 是否由本软件启动（只有本软件启动的才允许由本软件停止） */
  managedByApp: boolean;
  /** 此次检查对应的生图引擎 */
  engine?: ImageGenEngine;
  /** 此次检查对应的模型名称 */
  model?: string | null;
}

/** 其他占用显存的服务或进程（决策 D7） */
export interface GpuOccupant {
  /** port:8188 或 pid:1234 */
  id: string;
  kind: 'comfyui' | 'process';
  port: number | null;
  pid: number | null;
  name: string;
  /** Windows WDDM 下常拿不到单进程显存，此时为 null */
  vramUsedMB: number | null;
  /** ComfyUI 可以调用 /free 只释放显存、不关闭进程 */
  canFree: boolean;
}

export interface GpuScan {
  at: IsoTime;
  device: GpuDevice | null;
  occupants: GpuOccupant[];
}

/* ------------------------------------------------------------------ */
/* 模板（T6）                                                          */
/* ------------------------------------------------------------------ */

export interface TemplateSummary {
  id: string;
  kind: 'fitting' | 'output';
  name: string;
  /** 换装模板适用的品类组合；出片模板为 null */
  outfitTypes: OutfitType[] | null;
  builtin: boolean;
  /** 出片模板提供的默认设置；换装模板为 null */
  defaultOutput: OutputSettings | null;
}

/** 使用当前任务素材与描述预览模板，不保存任务 */
export interface TemplatePreview {
  prompt: string;
  inputs: JobInput[];
  warnings: Warning[];
}

/** 提示词编译器（T6 实现）的输入，由生成构建器（T3）组装 */
export interface PromptCompileInput {
  kind: JobKind;
  angle: Angle;
  outfitType: OutfitType;
  model: { wearing: string; facing: Facing };
  garments: Array<Pick<Garment, 'id' | 'role' | 'category' | 'name' | 'description'>>;
  /** 无图角度的文字描述 */
  textOnly: Array<{ garmentId: GarmentId; text: string }>;
  inputs: JobInput[];
  prompt: PromptState;
}

export interface CompiledPrompt {
  prompt: string;
  parts: PromptParts;
  warnings: Warning[];
}

/* ------------------------------------------------------------------ */
/* 设置                                                                */
/* ------------------------------------------------------------------ */

/**
 * 云端提示词优化的接口类型（决策 D13）
 * openai             OpenAI Responses API 协议：OpenAI 官方（ChatGPT），以及兼容该协议的 DeepSeek 官方 API（D20）
 * openai_compatible  兼容 OpenAI Chat Completions 的其他服务商（通义、豆包、Gemini 兼容接口、OpenRouter 等），之后按需启用
 * anthropic          Anthropic Messages API（Claude），之后按需启用
 */
export type OptimizerApiKind = 'openai' | 'openai_compatible' | 'anthropic';

/** 一个云端服务配置：可以保存多个、随时切换 */
export interface OptimizerProfile {
  id: Id;
  /** 显示名，例如「ChatGPT（OpenAI 官方）」 */
  name: string;
  kind: OptimizerApiKind;
  /** 接口地址，例如 https://api.openai.com/v1 */
  baseUrl: string;
  /** 模型 id：从「获取模型列表」里选，或手填 */
  model: string;
  /** 是否已保存密钥。密钥按配置分别用 safeStorage 加密保存；这里只是标记，由主进程维护，界面改不了 */
  hasKey: boolean;
  /** 第一次向这个服务商上传图片前是否已征得用户同意 */
  uploadConsented: boolean;
}

/** 内置的服务预设（见 constants.ts 的 OPTIMIZER_PRESETS） */
export interface OptimizerPreset {
  kind: OptimizerApiKind;
  name: string;
  baseUrl: string;
}

/** 云端请求的代理设置：只影响云端提示词优化，不影响本机 ComfyUI */
export interface OptimizerProxy {
  /** system 跟随系统代理（默认）；direct 不走代理；manual 使用 url */
  mode: 'system' | 'direct' | 'manual';
  /** manual 时的代理地址，例如 http://127.0.0.1:7890 */
  url: string;
}

/** 生图引擎：nanobanana 云端生图（默认）；comfy 本机 ComfyUI */
export type ImageGenEngine = 'nanobanana' | 'comfy';
export type NanoBananaAuthMode = 'google' | 'bearer';
export type NanoBananaImageSize = '512' | '1K' | '2K' | '4K';
export type NanoBananaAspectRatio =
  | 'auto'
  | '1:1'
  | '3:4'
  | '4:3'
  | '2:3'
  | '3:2'
  | '4:5'
  | '5:4'
  | '9:16'
  | '16:9'
  | '21:9'
  | '1:4'
  | '4:1'
  | '1:8'
  | '8:1';
export type NanoBananaThinkingLevel = 'auto' | 'MINIMAL' | 'MEDIUM' | 'HIGH';
export type NanoBananaResponseMode = 'image_only' | 'text_and_image';

export interface NanoBananaModelSpec {
  id: string;
  label: string;
  shortLabel: string;
  summary: string;
  /** 空数组表示该模型仅输出固定 ~1K，不支持传 imageSize 字段 */
  imageSizes: readonly NanoBananaImageSize[];
  aspectRatios: readonly Exclude<NanoBananaAspectRatio, 'auto'>[];
  /** 空数组表示该模型不支持手动传 thinkingLevel */
  thinkingLevels: readonly Exclude<NanoBananaThinkingLevel, 'auto'>[];
  supportsGoogleSearch: boolean;
  maxRefImages: number;
}

/** Nano Banana 云端生图配置 */
export interface NanoBananaSettings {
  /** 接口地址，默认 https://generativelanguage.googleapis.com，也可填兼容 Gemini 原生格式的中转地址 */
  baseUrl: string;
  /** 生图模型 id，默认 gemini-nano-banana-2.1 */
  model: string;
  /** 鉴权方式：google 用 x-goog-api-key，bearer 用 Authorization: Bearer */
  authMode: NanoBananaAuthMode;
  /** 分辨率档位：512 / 1K / 2K / 4K（不支持的型号会自动省略或对齐） */
  imageSize: NanoBananaImageSize;
  /** 画幅比例：auto 跟随出片尺寸或模特底图，也可手选官方支持的 10/14 种比例 */
  aspectRatio: NanoBananaAspectRatio;
  /** 思考深度：auto 使用模型默认；MINIMAL 极速 / MEDIUM 均衡 / HIGH 深度 */
  thinkingLevel: NanoBananaThinkingLevel;
  /** 返回模式：image_only 仅返回图片（省文字输出费）；text_and_image 图文混合 */
  responseMode: NanoBananaResponseMode;
  /** 是否开启谷歌搜索增强参考（仅 2.1 / 2 支持，默认关闭） */
  googleSearch: boolean;
  /** 默认密钥文件路径（未保存自定义密钥时自动从此文件读取，不将密钥硬编码进源码） */
  defaultKeyFile: string;
  /** 单张生图超时（秒） */
  timeoutSec: number;
  /** 是否已保存自定义加密密钥（由主进程维护，界面改不了） */
  hasCustomKey: boolean;
  /** 默认密钥文件当前是否存在可读（由主进程维护，界面改不了） */
  hasDefaultKeyFile: boolean;
}

export type CloudGpuType = 'G4' | 'H100' | 'A100' | 'L4' | 'T4';

/** 云端视频机器配置（Google Colab CLI + PRO 6000 自动开关机管家） */
export interface CloudVideoSettings {
  /** WSL 发行版名称，默认 Ubuntu-24.04 */
  wslDistro: string;
  /** WSL 内 colab 可执行文件路径 */
  colabBin: string;
  /** 云端会话名 */
  sessionName: string;
  /** 显卡类型，默认 G4（NVIDIA RTX PRO 6000 96GB） */
  gpu: CloudGpuType;
  /** 是否申请高内存机型 */
  highMem: boolean;
  /** 队列清空后空闲多少分钟自动关机（0 表示跑完立即关机） */
  idleShutdownMinutes: number;
  /** 退出工作台时是否自动停机释放算力 */
  autoStopOnExit: boolean;
  /** 有视频任务入队时是否自动开机并部署 */
  autoStartOnTask: boolean;
  /** 默认图生视频分辨率与帧数（124 帧 ≈ 5 秒 @ 24fps） */
  defaultWidth: number;
  defaultHeight: number;
  defaultLength: number;
  defaultSteps: number;
  /** 可选手动填写已有远程 ComfyUI 地址（留空则由管家自动通过 Colab 开机拉起） */
  manualComfyUrl: string;
}

export type CloudMachinePhase =
  | 'stopped'
  | 'starting'
  | 'bootstrapping'
  | 'ready'
  | 'busy'
  | 'stopping'
  | 'restarting'
  | 'error';

export interface CloudUsageInfo {
  balance: number;
  rateHourly: number;
  activeAssignments: number;
  fetchedAt: IsoTime;
}

export interface CloudAuthInfo {
  authenticated: boolean;
  email: string | null;
  detail: string | null;
}

export interface CloudMachineStatus {
  phase: CloudMachinePhase;
  sessionName: string;
  gpu: CloudGpuType;
  highMem: boolean;
  comfyUrl: string | null;
  gpuDeviceName: string | null;
  gpuVramGB: number | null;
  usage: CloudUsageInfo | null;
  auth: CloudAuthInfo | null;
  /** 空闲自动关机倒计时目标时间（ISO）；null 表示未倒计时 */
  idleShutdownAt: IsoTime | null;
  message: string;
  lastError: AppErrorShape | null;
  logs: string[];
  updatedAt: IsoTime;
}

export type VideoJobStatus =
  | 'queued'
  | 'starting_machine'
  | 'uploading'
  | 'running'
  | 'downloading'
  | 'done'
  | 'failed'
  | 'canceled';

export interface VideoJob {
  id: Id;
  projectId: Id;
  projectName: string;
  angle: Angle | null;
  sourceAssetId: Sha256 | null;
  sourceLabel: string;
  prompt: string;
  width: number;
  height: number;
  length: number;
  steps: number;
  seed: number;
  status: VideoJobStatus;
  phaseText: string;
  progress: number | null;
  outputFile: string | null;
  videoUrl: string | null;
  durationMs: number | null;
  error: AppErrorShape | null;
  createdAt: IsoTime;
  startedAt: IsoTime | null;
  finishedAt: IsoTime | null;
}

export interface AppSettings {
  /** 任务数据目录 */
  dataDir: string;
  imageGen: {
    engine: ImageGenEngine;
    nanobanana: NanoBananaSettings;
  };
  cloudVideo: CloudVideoSettings;
  comfy: {
    url: string;
    /** ComfyUI 安装目录（含 .venv） */
    installDir: string;
    pythonExe: string;
    mainPy: string;
    /** 启动参数。永远不包含 --auto-launch（不弹浏览器） */
    args: string[];
    autoStart: boolean;
    /** 单个候选的超时秒数 */
    jobTimeoutSec: number;
    model: ModelConfig;
  };
  gpu: {
    /** 启动时检查这些端口上的其他 ComfyUI，例如视频版 8188 */
    watchPorts: number[];
    checkOnStartup: boolean;
  };
  optimizer: {
    /** 已保存的云端服务配置 */
    profiles: OptimizerProfile[];
    /** 当前使用的配置；null 表示不使用提示词优化 */
    activeProfileId: Id | null;
    proxy: OptimizerProxy;
    /** 上传前把图片长边缩到这个尺寸以内 */
    maxImageEdge: number;
    timeoutSec: number;
  };
  export: {
    lastDir: string | null;
    /** 文件名角度后缀：zh 为 正面/侧面/背面，en 为 front/side/back */
    naming: 'zh' | 'en';
    /** 保留 ComfyUI 写在 PNG 里的生成参数（可拖回 ComfyUI 复现） */
    keepMetadata: boolean;
  };
  ui: {
    lastProjectId: Id | null;
    /**
     * 首次启动向导是否已完成（T8）。缺省 false。安装版在 false 时自动弹出向导；
     * 未打包运行（开发、e2e、演示）不自动弹出，免得挡住已有测试；强制显示的办法由 T8 定。
     */
    setupDone: boolean;
  };
}

export interface AppInfo {
  version: string;
  contractVersion: number;
  dataDir: string;
  /** 日志目录：<数据目录>/logs（T8 写 app-YYYYMMDD.log，不得包含 API Key） */
  logDir: string;
  isPackaged: boolean;
  /** 演示模式：界面使用内置样例数据，不读写真实任务（供 T1 开发） */
  demo: boolean;
}

/* ------------------------------------------------------------------ */
/* 错误（具体码表见 errors.ts）                                          */
/* ------------------------------------------------------------------ */

export interface AppErrorShape {
  code: string;
  /** 中文，面向用户：发生了什么 */
  message: string;
  /** 中文，面向用户：怎么恢复 */
  recovery: string;
  /** 技术细节，可折叠显示 */
  detail: string | null;
}
