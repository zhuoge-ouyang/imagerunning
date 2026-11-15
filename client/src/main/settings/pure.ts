/**
 * 设置的纯函数部分（不依赖 electron，便于单测）
 */
import { win32 } from 'node:path';
import { COMFY_DEFAULTS, DEFAULT_MODEL_CONFIG, GPU_WATCH_PORTS_DEFAULT, LIMITS, OPTIMIZER_API_KINDS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { DeepPartial } from '@shared/ipc';
import type { AppSettings, OptimizerApiKind, OptimizerProfile, OptimizerProxy } from '@shared/types';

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

/**
 * 深合并设置：对象逐层合并，数组整体替换，undefined 忽略；不修改 base。
 * 合并后从 comfy.args 里剔除 --auto-launch，并规范化 optimizer（见 normalizeOptimizer）。
 * patch 的结构与设置不符（例如把对象写成字符串）时抛 INVALID_COMMAND。
 */
export function mergeSettings(base: AppSettings, patch: DeepPartial<AppSettings> | null | undefined): AppSettings {
  const merged = deepMerge(structuredClone(base), patch ?? undefined, '') as AppSettings;
  merged.comfy.args = stripAutoLaunch(merged.comfy.args.map((arg) => String(arg)));
  merged.optimizer = normalizeOptimizer(merged.optimizer, base.optimizer);
  return merged;
}
