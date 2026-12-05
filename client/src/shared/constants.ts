/**
 * 共享常量（契约 v1）
 */
import type {
  Angle,
  CloudGpuType,
  GarmentCategory,
  GarmentId,
  GarmentRole,
  ImageGenEngine,
  ModelConfig,
  NanoBananaAspectRatio,
  NanoBananaAuthMode,
  NanoBananaImageSize,
  NanoBananaModelSpec,
  NanoBananaResponseMode,
  NanoBananaThinkingLevel,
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

/** 服装描述里的一节（决策 D17） */
export interface DescriptionSection {
  id: string;
  /** 中文节名：描述框提示、中文摘要用 */
  zh: string;
  /** 英文标签：英文描述里这一节以 `<en>: ` 开头 */
  en: string;
  /** 这一节要写清什么（中文）：描述框的填写提示和云端优化的指令都用它 */
  hint: string;
}

type DescriptionSectionKey =
  'neckline' | 'closures' | 'sleeves' | 'body' | 'bodice' | 'skirt' | 'waist' | 'legs' | 'trims' | 'fabric';

const DESCRIPTION_SECTION: Record<DescriptionSectionKey, DescriptionSection> = {
  neckline: { id: 'neckline', zh: '领口与开口', en: 'Neckline & openings', hint: '领型和领高；开口、镂空、钥匙孔的形状、位置和大小' },
  closures: { id: 'closures', zh: '闭合件', en: 'Closures', hint: '只写正面看得到的拉链、纽扣、挂钩、系带（类型和位置）；只在背面或侧面看得到的（如后中拉链）写进对应角度补充' },
  sleeves: { id: 'sleeves', zh: '袖', en: 'Sleeves', hint: '袖型；袖长写到手臂部位（盖住肩头、上臂中部、手肘、前臂中部、手腕）；袖口和肩部（泡泡肩、落肩、无袖、吊带）' },
  body: { id: 'body', zh: '衣身', en: 'Body', hint: '衣长写到身体部位（腰线、胯骨、臀下、大腿中部）；廓形（修身、直身、宽松，下摆比胸围宽多少）；分割线、下摆形状' },
  bodice: { id: 'bodice', zh: '衣身', en: 'Bodice', hint: '腰线位置（自然腰、高腰、低腰）和上身长短；胸型、合体程度、骨线或分割线' },
  skirt: { id: 'skirt', zh: '裙身', en: 'Skirt', hint: '裙长写到身体部位（大腿上部或中部、膝上几指、膝下、小腿中部、脚踝），不要只写「膝盖以上」；廓形和蓬度（下摆宽约为腰宽几倍，有没有衬裙撑起）；层次、褶皱、下摆形状' },
  waist: { id: 'waist', zh: '腰头与闭合件', en: 'Waistband & closures', hint: '腰头位置（高腰、自然腰、低腰）和宽度；正面看得到的拉链、纽扣、系带的类型和位置' },
  legs: { id: 'legs', zh: '裤身', en: 'Legs', hint: '裤型（直筒、阔腿、紧身等）；裤长写到身体部位（大腿中部、膝上、小腿中部、脚踝、拖地）；裤脚宽窄和口袋' },
  trims: { id: 'trims', zh: '饰件', en: 'Trims', hint: '蝴蝶结、吊坠、刺绣、印花、珠片等饰件及其位置' },
  fabric: { id: 'fabric', zh: '面料', en: 'Fabric', hint: '各部位的面料、透明度、光泽和花纹（如蕾丝花型）；颜色写冷暖、深浅和饱和度（如「冷调、低饱和的灰紫粉」），不要只写「粉色」' },
};

/**
 * 服装描述的分节（决策 D17，依据 P0-3：描述写清开口、闭合件、饰件的位置后，领口结构才画对）。
 * - 量化要求（决策 D24 ①，依据 P0-5）：长度写到身体部位，写明腰线位置和蓬度比例，颜色写冷暖、深浅和饱和度；
 *   只在背面或侧面可见的细节不写进描述，写进对应角度补充（D19 ⑤、D22 ③）。
 * - 写法：第一行概括品类、主色、长度（写到身体部位）和廓形；之后按顺序每节一行，英文以 `<en>: ` 开头、中文以 `<zh>：` 开头；不适用的节省略。
 * - 「AI 写描述」「润色」按它输出；描述框按它给填写提示，并提醒还没写到的节（只提醒，不阻止生成）。
 */
export const GARMENT_DESCRIPTION_SECTIONS: Record<GarmentCategory, readonly DescriptionSection[]> = {
  top: [DESCRIPTION_SECTION.neckline, DESCRIPTION_SECTION.closures, DESCRIPTION_SECTION.sleeves, DESCRIPTION_SECTION.body,
    DESCRIPTION_SECTION.trims, DESCRIPTION_SECTION.fabric],
  pants: [DESCRIPTION_SECTION.waist, DESCRIPTION_SECTION.legs, DESCRIPTION_SECTION.trims, DESCRIPTION_SECTION.fabric],
  skirt: [DESCRIPTION_SECTION.waist, DESCRIPTION_SECTION.skirt, DESCRIPTION_SECTION.trims, DESCRIPTION_SECTION.fabric],
  dress: [DESCRIPTION_SECTION.neckline, DESCRIPTION_SECTION.closures, DESCRIPTION_SECTION.sleeves, DESCRIPTION_SECTION.bodice,
    DESCRIPTION_SECTION.skirt, DESCRIPTION_SECTION.trims, DESCRIPTION_SECTION.fabric],
};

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

/** Nano Banana 云端生图默认值与 5 款官方模型能力矩阵（依据 Gemini v1beta 官方文档） */
export const IMAGE_GEN_ENGINES: readonly ImageGenEngine[] = ['nanobanana', 'comfy'];
export const NANOBANANA_AUTH_MODES: readonly NanoBananaAuthMode[] = ['google', 'bearer'];
export const NANOBANANA_IMAGE_SIZES: readonly NanoBananaImageSize[] = ['512', '1K', '2K', '4K'];
export const NANOBANANA_STANDARD_RATIOS: readonly Exclude<NanoBananaAspectRatio, 'auto'>[] = [
  '1:1', '3:4', '4:3', '2:3', '3:2', '4:5', '5:4', '9:16', '16:9', '21:9',
];
export const NANOBANANA_EXTENDED_RATIOS: readonly Exclude<NanoBananaAspectRatio, 'auto'>[] = [
  ...NANOBANANA_STANDARD_RATIOS, '1:4', '4:1', '1:8', '8:1',
];
export const NANOBANANA_ASPECT_RATIOS: readonly NanoBananaAspectRatio[] = ['auto', ...NANOBANANA_EXTENDED_RATIOS];
export const NANOBANANA_THINKING_LEVELS: readonly NanoBananaThinkingLevel[] = ['auto', 'MINIMAL', 'MEDIUM', 'HIGH'];
export const NANOBANANA_RESPONSE_MODES: readonly NanoBananaResponseMode[] = ['image_only', 'text_and_image'];

export const NANOBANANA_MODELS: readonly NanoBananaModelSpec[] = [
  {
    id: 'gemini-nano-banana-2.1',
    label: 'Nano Banana 2.1（主力推荐）',
    shortLabel: 'NB 2.1',
    summary: '最新主力，速度/画质/细节还原最均衡；最多 14 张参考图（10 物品 + 4 人物）',
    imageSizes: ['1K', '2K', '4K'],
    aspectRatios: NANOBANANA_EXTENDED_RATIOS,
    thinkingLevels: ['MINIMAL', 'MEDIUM', 'HIGH'],
    supportsGoogleSearch: true,
    maxRefImages: 14,
  },
  {
    id: 'gemini-3-pro-image',
    label: 'Nano Banana Pro（精修顶配）',
    shortLabel: 'NB Pro',
    summary: '复杂构图、高难度细节与品牌一致性旗舰（内置深度思考，速度较慢、单价更高）',
    imageSizes: ['1K', '2K', '4K'],
    aspectRatios: NANOBANANA_STANDARD_RATIOS,
    thinkingLevels: [],
    supportsGoogleSearch: false,
    maxRefImages: 14,
  },
  {
    id: 'gemini-3.1-flash-image',
    label: 'Nano Banana 2（支持 512 试稿）',
    shortLabel: 'NB 2',
    summary: '2.1 前代主力，支持 512px 低成本试稿与 14 种比例；最多 14 张参考图',
    imageSizes: ['512', '1K', '2K', '4K'],
    aspectRatios: NANOBANANA_EXTENDED_RATIOS,
    thinkingLevels: ['MINIMAL', 'HIGH'],
    supportsGoogleSearch: true,
    maxRefImages: 14,
  },
  {
    id: 'gemini-3.1-flash-lite-image',
    label: 'Nano Banana 2 Lite（极速最便宜）',
    shortLabel: 'NB 2 Lite',
    summary: '速度最快、费用最低，支持 512px；注意：官方未针对多参考图换装优化',
    imageSizes: ['512', '1K', '2K', '4K'],
    aspectRatios: NANOBANANA_EXTENDED_RATIOS,
    thinkingLevels: ['MINIMAL', 'HIGH'],
    supportsGoogleSearch: false,
    maxRefImages: 4,
  },
  {
    id: 'gemini-2.5-flash-image',
    label: 'Nano Banana 1（老版固定 1K）',
    shortLabel: 'NB 1',
    summary: '上一代老模型，仅固定约 1K 输出、不支持思考与画质档位，建议 ≤ 3 张参考图',
    imageSizes: [],
    aspectRatios: NANOBANANA_STANDARD_RATIOS,
    thinkingLevels: [],
    supportsGoogleSearch: false,
    maxRefImages: 3,
  },
];

const CUSTOM_FALLBACK_SPEC: NanoBananaModelSpec = {
  id: 'custom',
  label: '自定义模型',
  shortLabel: '自定义',
  summary: '自定义模型 ID：开放全部官方参数项，请确保对应接口与模型支持所选参数',
  imageSizes: ['512', '1K', '2K', '4K'],
  aspectRatios: NANOBANANA_EXTENDED_RATIOS,
  thinkingLevels: ['MINIMAL', 'MEDIUM', 'HIGH'],
  supportsGoogleSearch: true,
  maxRefImages: 14,
};

/** 按模型 ID 查询能力规格（兼容 -preview 别名；未知自定义模型返回宽松能力表） */
export function getNanoBananaModelSpec(modelId: string): NanoBananaModelSpec {
  const id = modelId.trim().replace(/^models\//, '');
  const exact = NANOBANANA_MODELS.find((item) => item.id === id);
  if (exact) return exact;
  if (id === 'gemini-3-pro-image-preview' || id === 'nano-banana-pro-preview') {
    return NANOBANANA_MODELS[1]!;
  }
  if (id === 'gemini-3.1-flash-image-preview') {
    return NANOBANANA_MODELS[2]!;
  }
  return { ...CUSTOM_FALLBACK_SPEC, id: id || 'custom', shortLabel: id || '自定义' };
}

export const NANOBANANA_DEFAULTS = {
  engine: 'nanobanana' as ImageGenEngine,
  baseUrl: 'https://generativelanguage.googleapis.com',
  model: 'gemini-nano-banana-2.1',
  authMode: 'google' as NanoBananaAuthMode,
  imageSize: '2K' as NanoBananaImageSize,
  aspectRatio: 'auto' as NanoBananaAspectRatio,
  thinkingLevel: 'auto' as NanoBananaThinkingLevel,
  responseMode: 'image_only' as NanoBananaResponseMode,
  googleSearch: false,
  defaultKeyFile: 'D:\\project\\chaichai\\key\\nanobanana_key.txt',
  timeoutSec: 180,
} as const;

/** 云端视频机器默认值（Google Colab CLI + RTX PRO 6000 96GB） */
export const CLOUD_GPU_TYPES: readonly CloudGpuType[] = ['G4', 'H100', 'A100', 'L4', 'T4'];

export const CLOUD_GPU_OPTIONS: readonly { id: CloudGpuType; label: string }[] = [
  { id: 'G4', label: 'G4 · RTX PRO 6000（96GB 显存，推荐）' },
  { id: 'H100', label: 'H100（80GB 显存）' },
  { id: 'A100', label: 'A100（40/80GB 显存）' },
  { id: 'L4', label: 'L4（24GB 显存）' },
  { id: 'T4', label: 'T4（16GB 显存）' },
];

export const CLOUD_VIDEO_DEFAULTS = {
  wslDistro: 'Ubuntu-24.04',
  colabBin: '/root/.local/bin/colab',
  sessionName: 'garment-video',
  gpu: 'G4' as CloudGpuType,
  highMem: true,
  idleShutdownMinutes: 5,
  autoStopOnExit: true,
  autoStartOnTask: true,
  defaultWidth: 768,
  defaultHeight: 1152,
  defaultLength: 124,
  defaultSteps: 8,
  manualComfyUrl: '',
} as const;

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
  /**
   * 出片像素软上限（决策 D17，依据 P0-3）：= 1216×2048，是 P0-3 验证过的最大尺寸。宽×高超过它时只提醒
   * 「可能出现小腿和鞋子发糊、重影，身形被拉长」（实测 1536×2560），不阻止保存。
   */
  outputSoftPixels: 2_490_368,
  /**
   * 服装参考清晰度（决策 D17，依据 P0-3）：服装的视角图、辅助参考、特写长边低于 garmentLowResLongEdge 时也算低清（LOW_RES_REF），
   * 提醒里写明会影响面料和花纹还原，并建议服装照片长边不低于 garmentRecommendedLongEdge。模特底图仍只看 lowResShortEdge。
   */
  garmentLowResLongEdge: 1000,
  garmentRecommendedLongEdge: 1500,
  /**
   * 模特底图与出片尺寸的宽高比容差（决策 D18）：两者宽高比的相对差超过它时提醒 ASPECT_MISMATCH，
   * 因为模型要自己补背景或裁边，人物可能被拉伸、压扁或裁掉脚。出片尺寸为「跟随模特底图」时不检查。
   */
  aspectTolerance: 0.03,
} as const;

/**
 * 新任务和内置出片模板的默认出片尺寸（决策 D17）：3:4，约 241 万像素。
 * 依据 P0-3：约 250 万像素（1216×2048）是 H3 Image 的最佳点，比跟随底图明显清晰；用户选定通用比例 3:4，
 * 模特底图也按 1344×1792 准备，输出与底图同比例，模型不用补背景或裁边。
 */
export const DEFAULT_OUTPUT_SIZE = { width: 1344, height: 1792 } as const;

/** 出片尺寸预设（决策 D14、D17）：宽高为 0 表示跟随 Picture 1（模特底图）。第一项是推荐的默认值；宽高都是 64 的倍数 */
export const OUTPUT_SIZE_PRESETS: readonly { id: string; label: string; width: number; height: number }[] = [
  { id: 'standard', label: '3:4 · 1344×1792（推荐）', width: DEFAULT_OUTPUT_SIZE.width, height: DEFAULT_OUTPUT_SIZE.height },
  { id: 'preview', label: '3:4 快速预览 · 768×1024', width: 768, height: 1024 },
  { id: 'follow', label: '跟随模特底图', width: 0, height: 0 },
];

/**
 * 内置的云端服务预设（决策 D13、D20）。
 * 以后增加服务商：在这里加预设，并把对应的接口类型加进 OPTIMIZER_ENABLED_KINDS。
 * DeepSeek 官方 API 兼容 OpenAI Responses 接口（地址不带 /v1，text.format 结构化输出完整支持），
 * 所以和 ChatGPT 共用 openai 接口类型；看图写描述要选支持图片输入的 deepseek-flash，deepseek-v4-pro 只支持文字。
 */
export const OPTIMIZER_PRESETS: readonly OptimizerPreset[] = [
  { kind: 'openai', name: 'ChatGPT（OpenAI 官方）', baseUrl: 'https://api.openai.com/v1' },
  { kind: 'openai', name: 'DeepSeek（官方）', baseUrl: 'https://api.deepseek.com' },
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
