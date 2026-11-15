/**
 * 共享常量（契约 v1）
 */
import type {
  Angle,
  GarmentCategory,
  GarmentId,
  GarmentRole,
  ModelConfig,
  OptimizerApiKind,
  OptimizerPreset,
  OutfitType,
  ReviewChecklist,
  ViewSlot,
} from './types';

/** 角度顺序。界面和逻辑都按这个顺序遍历 */
export const ANGLES: readonly Angle[] = ['front', 'side', 'back'] as const;

export const ANGLE_LABEL: Record<Angle, string> = {
  front: '正面',
  side: '侧面',
  back: '背面',
};

export const ANGLE_FILE_SUFFIX: Record<'zh' | 'en', Record<Angle, string>> = {
  zh: { front: '正面', side: '侧面', back: '背面' },
  en: { front: 'front', side: 'side', back: 'back' },
};

export const GARMENT_CATEGORY_LABEL: Record<GarmentCategory, string> = {
  top: '上衣',
  pants: '裤装',
  skirt: '半身裙',
  dress: '连衣裙',
};

export interface OutfitLayoutItem {
  id: GarmentId;
  role: GarmentRole;
  category: GarmentCategory;
}

/** 品类组合 → 服装槽位布局 */
export const OUTFIT_LAYOUT: Record<OutfitType, readonly OutfitLayoutItem[]> = {
  top: [{ id: 'g1', role: 'single', category: 'top' }],
  pants: [{ id: 'g1', role: 'single', category: 'pants' }],
  skirt: [{ id: 'g1', role: 'single', category: 'skirt' }],
  dress: [{ id: 'g1', role: 'single', category: 'dress' }],
  'top+pants': [
    { id: 'g1', role: 'upper', category: 'top' },
    { id: 'g2', role: 'lower', category: 'pants' },
  ],
  'top+skirt': [
    { id: 'g1', role: 'upper', category: 'top' },
    { id: 'g2', role: 'lower', category: 'skirt' },
  ],
};

export const OUTFIT_LABEL: Record<OutfitType, string> = {
  top: '上衣',
  pants: '裤装',
  skirt: '半身裙',
  dress: '连衣裙',
  'top+pants': '上衣 + 裤装',
  'top+skirt': '上衣 + 半身裙',
};

export const SINGLE_OUTFITS: readonly OutfitType[] = ['top', 'pants', 'skirt', 'dress'];
export const DOUBLE_OUTFITS: readonly OutfitType[] = ['top+pants', 'top+skirt'];

/** H3 Image 本机实测配置（见交接文档第 4 节与试跑 JSON） */
export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  unet: 'minimax_h3_image_pruned_w4a8.safetensors',
  clip: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  clipType: 'minimax',
  vae: 'minimax_h3_image_vae_fp16.safetensors',
  steps: 6,
  cfg: 1,
  sampler: 'euler',
  scheduler: 'simple',
};

/** ComfyUI 默认值。启动参数故意不含 --auto-launch，避免弹出浏览器 */
export const COMFY_DEFAULTS = {
  url: 'http://127.0.0.1:8189',
  relPythonExe: '.venv\\Scripts\\python.exe',
  relMainPy: 'ComfyUI-0.45.0\\main.py',
  args: [
    '--base-directory',
    '.',
    '--extra-model-paths-config',
    'shared-models.yaml',
    '--listen',
    '127.0.0.1',
    '--port',
    '8189',
    '--offline',
  ],
  env: { HF_HUB_OFFLINE: '1', PYTHONUTF8: '1' },
  jobTimeoutSec: 300,
  /** 「测试连接」逐个检查这些节点是否存在 */
  requiredNodes: [
    'LoadImage',
    'UNETLoader',
    'CLIPLoader',
    'VAELoader',
    'MiniMaxH3ImageConditioning',
    'ConditioningZeroOut',
    'KSampler',
    'VAEDecode',
    'SaveImage',
  ],
  /** 上传到 ComfyUI 时使用的子目录（ASCII） */
  uploadSubfolder: 'garment-studio',
} as const;

/** 模拟 ComfyUI 的端口：开发和测试用，避开 8188（视频版）和 8189（图像版） */
export const MOCK_COMFY_PORT = 8190;

/** 启动时检查的其他显存占用端口（决策 D7） */
export const GPU_WATCH_PORTS_DEFAULT: readonly number[] = [8188];

export const LIMITS = {
  /** 参考图短边低于这个值时提示「分辨率过低」 */
  lowResShortEdge: 768,
  /** 单个角度参考图超过这个数量时提示「会明显变慢」 */
  manyRefs: 4,
  /** 导入上限：单个文件字节数、图像像素数；超出返回 ASSET_UNSUPPORTED（message 写明上限） */
  maxImportBytes: 64 * 1024 * 1024,
  maxImportPixels: 100_000_000,
  minCandidates: 1,
  maxCandidates: 4,
  defaultCandidates: 2,
  /** 云端优化上传前的图片长边上限 */
  optimizerMaxImageEdge: 1536,
  /**
   * 提示词长度软提醒（决策 D14，取 P0-2 S10 实测最大样例的 80%）。
   * 按「英文等效字符」计：中日韩字符每个算 promptCjkWeight 个，其余字符每个算 1 个；
   * 超过 promptSoftLength 只在 warnings 里提醒，不阻止提交（约等于纯英文 13,100 字符、纯中文 3,200 字符）。
   */
  promptSoftLength: 13_100,
  promptCjkWeight: 4.1,
} as const;

/** 出片尺寸预设（决策 D14，依据 P0-2 S1）：宽高为 0 表示跟随 Picture 1（模特底图） */
export const OUTPUT_SIZE_PRESETS: readonly { id: string; label: string; width: number; height: number }[] = [
  { id: 'follow', label: '跟随模特底图（推荐）', width: 0, height: 0 },
  { id: 'preview', label: '快速预览 768×1280', width: 768, height: 1280 },
  { id: 'detail', label: '看细节 1216×2048', width: 1216, height: 2048 },
];

/**
 * 内置的云端服务预设（决策 D13）。首版只有 ChatGPT（OpenAI 官方）；
 * 以后增加服务商：在这里加预设，并把对应的接口类型加进 OPTIMIZER_ENABLED_KINDS。
 */
export const OPTIMIZER_PRESETS: readonly OptimizerPreset[] = [
  { kind: 'openai', name: 'ChatGPT（OpenAI 官方）', baseUrl: 'https://api.openai.com/v1' },
];

/** 已接入的接口类型；其余类型的配置可以保存，但调用时返回 OPTIMIZER_KIND_UNSUPPORTED */
export const OPTIMIZER_ENABLED_KINDS: readonly OptimizerApiKind[] = ['openai'];

export const OPTIMIZER_API_KINDS: readonly OptimizerApiKind[] = ['openai', 'openai_compatible', 'anthropic'];

export const EMPTY_CHECKLIST: ReviewChecklist = {
  person: null,
  garment: null,
  consistency: null,
  artifacts: null,
};

export function emptySlot(): ViewSlot {
  return {
    source: 'empty',
    assetId: null,
    fillResultId: null,
    fillApproved: false,
    facing: 'unknown',
    mirrored: false,
    textDescription: '',
  };
}

/** 参考稳定键的构造函数，避免各处手拼字符串 */
export const refKey = {
  modelView: (angle: Angle) => `model:view:${angle}`,
  garmentView: (garmentId: GarmentId, angle: Angle) => `garment:${garmentId}:view:${angle}`,
  garmentAux: (garmentId: GarmentId, auxId: string) => `garment:${garmentId}:aux:${auxId}`,
  garmentDetail: (garmentId: GarmentId, detailId: string) => `garment:${garmentId}:detail:${detailId}`,
  result: (angle: Angle) => `result:${angle}`,
} as const;
