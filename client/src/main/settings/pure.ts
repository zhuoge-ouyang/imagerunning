/**
 * 设置的纯函数部分（不依赖 electron，便于单测）
 */
import { win32 } from 'node:path';
import {
  CLOUD_GPU_TYPES,
  CLOUD_VIDEO_DEFAULTS,
  COMFY_DEFAULTS,
  DEFAULT_MODEL_CONFIG,
  GPU_WATCH_PORTS_DEFAULT,
  IMAGE_GEN_ENGINES,
  LIMITS,
  NANOBANANA_ASPECT_RATIOS,
  NANOBANANA_AUTH_MODES,
  NANOBANANA_DEFAULTS,
  NANOBANANA_IMAGE_SIZES,
  NANOBANANA_RESPONSE_MODES,
  NANOBANANA_THINKING_LEVELS,
  OPTIMIZER_API_KINDS,
} from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { DeepPartial } from '@shared/ipc';
import type {
  AppSettings,
  CloudGpuType,
  ImageGenEngine,
  NanoBananaAspectRatio,
  NanoBananaAuthMode,
  NanoBananaImageSize,
  NanoBananaResponseMode,
  NanoBananaThinkingLevel,
  OptimizerApiKind,
  OptimizerProfile,
  OptimizerProxy,
} from '@shared/types';

export interface SettingsContext {
  /** 任务数据目录默认值 */
  dataDir: string;
  /** ComfyUI 安装目录默认值；空字符串表示没找到 */
  comfyInstallDir: string;
}

/** ComfyUI 启动参数里永远不允许出现（会弹出浏览器） */
export const AUTO_LAUNCH_FLAG = '--auto-launch';

/** 云端提示词优化的默认超时（秒） */
export const OPTIMIZER_TIMEOUT_SEC_DEFAULT = 60;

/** 安装目录下的文件路径；安装目录为空时返回空字符串，避免拼出相对路径 */
export function comfyPath(installDir: string, relPath: string): string {
  const dir = installDir.trim();
  return dir ? win32.join(dir, relPath) : '';
}

export function defaultSettings(ctx: SettingsContext): AppSettings {
  const installDir = ctx.comfyInstallDir.trim();
  return {
    dataDir: ctx.dataDir,
    imageGen: {
      engine: NANOBANANA_DEFAULTS.engine,
      nanobanana: {
        baseUrl: NANOBANANA_DEFAULTS.baseUrl,
        model: NANOBANANA_DEFAULTS.model,
        authMode: NANOBANANA_DEFAULTS.authMode,
        imageSize: NANOBANANA_DEFAULTS.imageSize,
        aspectRatio: NANOBANANA_DEFAULTS.aspectRatio,
        thinkingLevel: NANOBANANA_DEFAULTS.thinkingLevel,
        responseMode: NANOBANANA_DEFAULTS.responseMode,
        googleSearch: NANOBANANA_DEFAULTS.googleSearch,
        defaultKeyFile: NANOBANANA_DEFAULTS.defaultKeyFile,
        timeoutSec: NANOBANANA_DEFAULTS.timeoutSec,
        hasCustomKey: false,
        hasDefaultKeyFile: false,
      },
    },
    cloudVideo: {
      wslDistro: CLOUD_VIDEO_DEFAULTS.wslDistro,
      colabBin: CLOUD_VIDEO_DEFAULTS.colabBin,
      sessionName: CLOUD_VIDEO_DEFAULTS.sessionName,
      gpu: CLOUD_VIDEO_DEFAULTS.gpu,
      highMem: CLOUD_VIDEO_DEFAULTS.highMem,
      idleShutdownMinutes: CLOUD_VIDEO_DEFAULTS.idleShutdownMinutes,
      autoStopOnExit: CLOUD_VIDEO_DEFAULTS.autoStopOnExit,
      autoStartOnTask: CLOUD_VIDEO_DEFAULTS.autoStartOnTask,
      defaultWidth: CLOUD_VIDEO_DEFAULTS.defaultWidth,
      defaultHeight: CLOUD_VIDEO_DEFAULTS.defaultHeight,
      defaultLength: CLOUD_VIDEO_DEFAULTS.defaultLength,
      defaultSteps: CLOUD_VIDEO_DEFAULTS.defaultSteps,
      manualComfyUrl: CLOUD_VIDEO_DEFAULTS.manualComfyUrl,
    },
    comfy: {
      url: COMFY_DEFAULTS.url,
      installDir,
      pythonExe: comfyPath(installDir, COMFY_DEFAULTS.relPythonExe),
      mainPy: comfyPath(installDir, COMFY_DEFAULTS.relMainPy),
      args: [...COMFY_DEFAULTS.args],
      autoStart: false,
      jobTimeoutSec: COMFY_DEFAULTS.jobTimeoutSec,
      model: { ...DEFAULT_MODEL_CONFIG },
    },
    gpu: {
      watchPorts: [...GPU_WATCH_PORTS_DEFAULT],
      checkOnStartup: true,
    },
    optimizer: {
      profiles: [],
      activeProfileId: null,
      proxy: { mode: 'system', url: '' },
      maxImageEdge: LIMITS.optimizerMaxImageEdge,
      timeoutSec: OPTIMIZER_TIMEOUT_SEC_DEFAULT,
    },
    export: {
      lastDir: null,
      naming: 'zh',
      keepMetadata: true,
    },
    ui: {
      lastProjectId: null,
      setupDone: false,
    },
  };
}

const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function invalidSetting(path: string, expected: string): StudioError {
  return new StudioError(makeError('INVALID_COMMAND', `设置项 ${path || '（根）'} 应为${expected}`));
}

function deepMerge(base: unknown, patch: unknown, path: string): unknown {
  if (patch === undefined) return base;
  if (Array.isArray(base) && !Array.isArray(patch)) throw invalidSetting(path, '数组');
  if (isPlainObject(base) && !isPlainObject(patch)) throw invalidSetting(path, '对象');
  // 数组整体替换
  if (Array.isArray(patch)) return structuredClone(patch);
  if (!isPlainObject(patch)) return patch;
  const merged: Record<string, unknown> = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || UNSAFE_KEYS.has(key)) continue;
    const current = Object.hasOwn(merged, key) ? merged[key] : undefined;
    merged[key] = deepMerge(current, value, path ? `${path}.${key}` : key);
  }
  return merged;
}

/** 剔除 --auto-launch（含 --auto-launch=xxx 写法） */
export function stripAutoLaunch(args: readonly string[]): string[] {
  return args.filter((arg) => {
    const trimmed = arg.trim();
    return trimmed !== AUTO_LAUNCH_FLAG && !trimmed.startsWith(`${AUTO_LAUNCH_FLAG}=`);
  });
}

const PROXY_MODES: ReadonlyArray<OptimizerProxy['mode']> = ['system', 'direct', 'manual'];

/** 未提供时用 fallback；提供了但不是正数时报错（不静默改值） */
function positiveNumber(value: unknown, fallback: number, path: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw invalidSetting(path, '正数');
  return value;
}

function normalizeProfile(raw: unknown, path: string, seen: Set<string>): OptimizerProfile {
  if (!isPlainObject(raw)) throw invalidSetting(path, '对象');
  const id = typeof raw['id'] === 'string' ? raw['id'].trim() : '';
  if (!id) throw invalidSetting(`${path}.id`, '非空字符串');
  if (seen.has(id)) throw invalidSetting(`${path}.id`, `不重复的 id（${id} 重复）`);
  seen.add(id);
  const name = typeof raw['name'] === 'string' ? raw['name'].trim() : '';
  if (!name) throw invalidSetting(`${path}.name`, '非空字符串');
  const kind = raw['kind'];
  if (typeof kind !== 'string' || !OPTIMIZER_API_KINDS.includes(kind as OptimizerApiKind)) {
    throw invalidSetting(`${path}.kind`, OPTIMIZER_API_KINDS.join(' / ') + ' 之一');
  }
  for (const key of ['baseUrl', 'model'] as const) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') throw invalidSetting(`${path}.${key}`, '字符串');
  }
  return {
    id,
    name,
    kind: kind as OptimizerApiKind,
    baseUrl: typeof raw['baseUrl'] === 'string' ? raw['baseUrl'].trim() : '',
    model: typeof raw['model'] === 'string' ? raw['model'].trim() : '',
    // hasKey 由主进程按密钥文件重新计算（settings/index.ts），这里只保留传入值
    hasKey: raw['hasKey'] === true,
    uploadConsented: raw['uploadConsented'] === true,
  };
}

/**
 * 规范化云端优化设置：只保留已知字段（旧版单服务字段 provider/baseUrl/model/hasKey/uploadConsented 会被丢弃），
 * 校验服务配置；activeProfileId 指向不存在的配置时置为 null。
 */
export function normalizeOptimizer(raw: unknown, defaults: AppSettings['optimizer']): AppSettings['optimizer'] {
  const source = isPlainObject(raw) ? raw : {};
  const profilesRaw = source['profiles'];
  if (profilesRaw !== undefined && !Array.isArray(profilesRaw)) throw invalidSetting('optimizer.profiles', '数组');
  const seen = new Set<string>();
  const profiles = (profilesRaw ?? []).map((profile, index) => normalizeProfile(profile, `optimizer.profiles[${index}]`, seen));
  const activeRaw = source['activeProfileId'];
  const activeProfileId = typeof activeRaw === 'string' && profiles.some((p) => p.id === activeRaw) ? activeRaw : null;
  if (source['proxy'] !== undefined && !isPlainObject(source['proxy'])) throw invalidSetting('optimizer.proxy', '对象');
  const proxyRaw = isPlainObject(source['proxy']) ? source['proxy'] : {};
  const modeRaw = proxyRaw['mode'] ?? defaults.proxy.mode;
  if (!PROXY_MODES.includes(modeRaw as OptimizerProxy['mode'])) {
    throw invalidSetting('optimizer.proxy.mode', PROXY_MODES.join(' / ') + ' 之一');
  }
  if (proxyRaw['url'] !== undefined && typeof proxyRaw['url'] !== 'string') throw invalidSetting('optimizer.proxy.url', '字符串');
  return {
    profiles,
    activeProfileId,
    proxy: { mode: modeRaw as OptimizerProxy['mode'], url: typeof proxyRaw['url'] === 'string' ? proxyRaw['url'].trim() : '' },
    maxImageEdge: positiveNumber(source['maxImageEdge'], defaults.maxImageEdge, 'optimizer.maxImageEdge'),
    timeoutSec: positiveNumber(source['timeoutSec'], defaults.timeoutSec, 'optimizer.timeoutSec'),
  };
}

export function normalizeImageGen(raw: unknown, defaults: AppSettings['imageGen']): AppSettings['imageGen'] {
  const source = isPlainObject(raw) ? raw : {};
  const engineRaw = source['engine'] ?? defaults.engine;
  if (typeof engineRaw !== 'string' || !IMAGE_GEN_ENGINES.includes(engineRaw as ImageGenEngine)) {
    throw invalidSetting('imageGen.engine', IMAGE_GEN_ENGINES.join(' / ') + ' 之一');
  }
  if (source['nanobanana'] !== undefined && !isPlainObject(source['nanobanana'])) {
    throw invalidSetting('imageGen.nanobanana', '对象');
  }
  const nb = isPlainObject(source['nanobanana']) ? source['nanobanana'] : {};
  const def = defaults.nanobanana;
  const baseUrlRaw = nb['baseUrl'] ?? def.baseUrl;
  if (typeof baseUrlRaw !== 'string' || !baseUrlRaw.trim()) {
    throw invalidSetting('imageGen.nanobanana.baseUrl', '非空字符串');
  }
  const modelRaw = nb['model'] ?? def.model;
  if (typeof modelRaw !== 'string' || !modelRaw.trim()) {
    throw invalidSetting('imageGen.nanobanana.model', '非空字符串');
  }
  const authModeRaw = nb['authMode'] ?? def.authMode;
  if (typeof authModeRaw !== 'string' || !NANOBANANA_AUTH_MODES.includes(authModeRaw as NanoBananaAuthMode)) {
    throw invalidSetting('imageGen.nanobanana.authMode', NANOBANANA_AUTH_MODES.join(' / ') + ' 之一');
  }
  const imageSizeRaw = nb['imageSize'] ?? def.imageSize;
  if (typeof imageSizeRaw !== 'string' || !NANOBANANA_IMAGE_SIZES.includes(imageSizeRaw as NanoBananaImageSize)) {
    throw invalidSetting('imageGen.nanobanana.imageSize', NANOBANANA_IMAGE_SIZES.join(' / ') + ' 之一');
  }
  const aspectRatioRaw = nb['aspectRatio'] ?? def.aspectRatio;
  if (typeof aspectRatioRaw !== 'string' || !NANOBANANA_ASPECT_RATIOS.includes(aspectRatioRaw as NanoBananaAspectRatio)) {
    throw invalidSetting('imageGen.nanobanana.aspectRatio', NANOBANANA_ASPECT_RATIOS.join(' / ') + ' 之一');
  }
  const thinkingRaw = nb['thinkingLevel'] ?? def.thinkingLevel;
  if (typeof thinkingRaw !== 'string' || !NANOBANANA_THINKING_LEVELS.includes(thinkingRaw as NanoBananaThinkingLevel)) {
    throw invalidSetting('imageGen.nanobanana.thinkingLevel', NANOBANANA_THINKING_LEVELS.join(' / ') + ' 之一');
  }
  const responseModeRaw = nb['responseMode'] ?? def.responseMode;
  if (typeof responseModeRaw !== 'string' || !NANOBANANA_RESPONSE_MODES.includes(responseModeRaw as NanoBananaResponseMode)) {
    throw invalidSetting('imageGen.nanobanana.responseMode', NANOBANANA_RESPONSE_MODES.join(' / ') + ' 之一');
  }
  const googleSearchRaw = nb['googleSearch'] ?? def.googleSearch;
  if (typeof googleSearchRaw !== 'boolean') {
    throw invalidSetting('imageGen.nanobanana.googleSearch', '布尔值');
  }
  const defaultKeyFileRaw = nb['defaultKeyFile'] ?? def.defaultKeyFile;
  if (typeof defaultKeyFileRaw !== 'string') {
    throw invalidSetting('imageGen.nanobanana.defaultKeyFile', '字符串');
  }
  return {
    engine: engineRaw as ImageGenEngine,
    nanobanana: {
      baseUrl: baseUrlRaw.trim(),
      model: modelRaw.trim(),
      authMode: authModeRaw as NanoBananaAuthMode,
      imageSize: imageSizeRaw as NanoBananaImageSize,
      aspectRatio: aspectRatioRaw as NanoBananaAspectRatio,
      thinkingLevel: thinkingRaw as NanoBananaThinkingLevel,
      responseMode: responseModeRaw as NanoBananaResponseMode,
      googleSearch: googleSearchRaw,
      defaultKeyFile: defaultKeyFileRaw.trim(),
      timeoutSec: positiveNumber(nb['timeoutSec'], def.timeoutSec, 'imageGen.nanobanana.timeoutSec'),
      hasCustomKey: nb['hasCustomKey'] === true,
      hasDefaultKeyFile: nb['hasDefaultKeyFile'] === true,
    },
  };
}

function nonNegativeNumber(value: unknown, fallback: number, path: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw invalidSetting(path, '非负数');
  return value;
}

export function normalizeCloudVideo(raw: unknown, defaults: AppSettings['cloudVideo']): AppSettings['cloudVideo'] {
  const source = isPlainObject(raw) ? raw : {};
  const str = (key: keyof AppSettings['cloudVideo'], fallback: string, allowEmpty = false): string => {
    const val = source[key];
    if (val === undefined) return fallback;
    if (typeof val !== 'string') throw invalidSetting(`cloudVideo.${key}`, '字符串');
    const trimmed = val.trim();
    if (!allowEmpty && !trimmed) throw invalidSetting(`cloudVideo.${key}`, '非空字符串');
    return trimmed;
  };
  const gpuRaw = source['gpu'] ?? defaults.gpu;
  if (typeof gpuRaw !== 'string' || !CLOUD_GPU_TYPES.includes(gpuRaw as CloudGpuType)) {
    throw invalidSetting('cloudVideo.gpu', CLOUD_GPU_TYPES.join(' / ') + ' 之一');
  }
  const bool = (key: keyof AppSettings['cloudVideo'], fallback: boolean): boolean => {
    const val = source[key];
    if (val === undefined) return fallback;
    if (typeof val !== 'boolean') throw invalidSetting(`cloudVideo.${key}`, '布尔值');
    return val;
  };
  return {
    wslDistro: str('wslDistro', defaults.wslDistro),
    colabBin: str('colabBin', defaults.colabBin),
    sessionName: str('sessionName', defaults.sessionName),
    gpu: gpuRaw as CloudGpuType,
    highMem: bool('highMem', defaults.highMem),
    idleShutdownMinutes: nonNegativeNumber(source['idleShutdownMinutes'], defaults.idleShutdownMinutes, 'cloudVideo.idleShutdownMinutes'),
    autoStopOnExit: bool('autoStopOnExit', defaults.autoStopOnExit),
    autoStartOnTask: bool('autoStartOnTask', defaults.autoStartOnTask),
    defaultWidth: positiveNumber(source['defaultWidth'], defaults.defaultWidth, 'cloudVideo.defaultWidth'),
    defaultHeight: positiveNumber(source['defaultHeight'], defaults.defaultHeight, 'cloudVideo.defaultHeight'),
    defaultLength: positiveNumber(source['defaultLength'], defaults.defaultLength, 'cloudVideo.defaultLength'),
    defaultSteps: positiveNumber(source['defaultSteps'], defaults.defaultSteps, 'cloudVideo.defaultSteps'),
    manualComfyUrl: str('manualComfyUrl', defaults.manualComfyUrl, true),
  };
}

/**
 * 深合并设置：对象逐层合并，数组整体替换，undefined 忽略；不修改 base。
 * 合并后从 comfy.args 里剔除 --auto-launch，并规范化 imageGen、cloudVideo 与 optimizer。
 * patch 的结构与设置不符（例如把对象写成字符串）时抛 INVALID_COMMAND。
 */
export function mergeSettings(base: AppSettings, patch: DeepPartial<AppSettings> | null | undefined): AppSettings {
  const merged = deepMerge(structuredClone(base), patch ?? undefined, '') as AppSettings;
  merged.comfy.args = stripAutoLaunch(merged.comfy.args.map((arg) => String(arg)));
  merged.imageGen = normalizeImageGen(merged.imageGen, base.imageGen);
  merged.cloudVideo = normalizeCloudVideo(merged.cloudVideo, base.cloudVideo);
  merged.optimizer = normalizeOptimizer(merged.optimizer, base.optimizer);
  return merged;
}
