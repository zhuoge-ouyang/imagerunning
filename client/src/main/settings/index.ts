/**
 * 全局设置（主进程）
 *
 * - 设置保存在 userData/config.json：先写临时文件再改名，避免写一半损坏；
 * - config.json 损坏时改名为 config.json.corrupt，并改用默认值；
 * - API Key 用 Electron safeStorage 加密后单独存 userData/secrets.bin，界面永远拿不到明文。
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { app, BrowserWindow, dialog, safeStorage } from 'electron';
import { makeError, StudioError } from '@shared/errors';
import type { DeepPartial } from '@shared/ipc';
import type { AppSettings } from '@shared/types';
import { defaultDataDir, isDev, repoRootDir } from '../paths';
import { defaultSettings, mergeSettings } from './pure';

const CONFIG_FILE = 'config.json';
const SECRETS_FILE = 'secrets.bin';

function configPath(): string {
  return join(app.getPath('userData'), CONFIG_FILE);
}

function secretsPath(): string {
  return join(app.getPath('userData'), SECRETS_FILE);
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT';
}

function ioError(message: string, file: string, err: unknown): StudioError {
  return new StudioError(
    makeError('UNKNOWN', `${file}\n${describe(err)}`, {
      message,
      recovery: '检查用户数据目录是否存在、可写，磁盘空间是否充足，然后重试。',
    }),
  );
}

function encryptionUnavailable(): StudioError {
  return new StudioError(
    makeError('UNKNOWN', 'safeStorage.isEncryptionAvailable() 返回 false', {
      message: '系统加密服务不可用，无法安全保存或读取 API Key。',
      recovery: '请用当前 Windows 用户正常登录后重启软件再试；在此之前无法使用云端提示词优化。',
    }),
  );
}

async function writeFileAtomic(file: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${file}.tmp`;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(tmp, data);
  await rename(tmp, file);
}

/** ComfyUI 安装目录默认值：STUDIO_COMFY_DIR 优先；开发时其次用仓库里的 tools/MiniMax-H3-Image；否则为空 */
export function defaultComfyInstallDir(): string {
  const fromEnv = process.env['STUDIO_COMFY_DIR']?.trim();
  if (fromEnv) return fromEnv;
  const repoRoot = repoRootDir();
  if (isDev && repoRoot) {
    const candidate = join(repoRoot, 'tools', 'MiniMax-H3-Image');
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

export function currentDefaults(): AppSettings {
  return defaultSettings({ dataDir: defaultDataDir(), comfyInstallDir: defaultComfyInstallDir() });
}

let cached: AppSettings | null = null;
let loading: Promise<AppSettings> | null = null;
/** 写操作串行执行，避免并发写同一个文件 */
let writeQueue: Promise<unknown> = Promise.resolve();

function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task, task);
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function loadFromDisk(): Promise<AppSettings> {
  const defaults = currentDefaults();
  const file = configPath();
  let text: string | null = null;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (!isNotFound(err)) throw ioError('读取设置失败。', file, err);
  }
  let settings = defaults;
  if (text !== null) {
    try {
      settings = mergeSettings(defaults, JSON.parse(text) as DeepPartial<AppSettings>);
    } catch (err) {
      const corrupt = `${file}.corrupt`;
      try {
        await rename(file, corrupt);
      } catch (renameErr) {
        throw ioError('设置文件已损坏，且无法改名备份。', file, renameErr);
      }
      console.warn(`[settings] ${file} 已损坏（${describe(err)}），已改名为 ${corrupt}，改用默认设置`);
      settings = currentDefaults();
    }
  }
  // 是否已保存密钥以 secrets.bin 是否存在为准
  settings.optimizer.hasKey = existsSync(secretsPath());
  return settings;
}

function ensureLoaded(): Promise<AppSettings> {
  if (cached) return Promise.resolve(cached);
  if (!loading) {
    loading = loadFromDisk().then(
      (settings) => {
        cached = settings;
        loading = null;
        return settings;
      },
      (err: unknown) => {
        loading = null;
        throw err;
      },
    );
  }
  return loading;
}

async function persist(settings: AppSettings): Promise<void> {
  const file = configPath();
  try {
    await writeFileAtomic(file, `${JSON.stringify(settings, null, 2)}\n`);
  } catch (err) {
    throw ioError('保存设置失败。', file, err);
  }
}

export async function getSettings(): Promise<AppSettings> {
  return structuredClone(await ensureLoaded());
}

export function updateSettings(patch: DeepPartial<AppSettings>): Promise<AppSettings> {
  return serialized(async () => {
    const current = await ensureLoaded();
    const next = mergeSettings(current, patch);
    // hasKey 只由 setOptimizerKey 维护，界面不能直接改
    next.optimizer.hasKey = current.optimizer.hasKey;
    await persist(next);
    cached = next;
    return structuredClone(next);
  });
}

/** 只写不读：加密保存 API Key；null 表示清除 */
export function setOptimizerKey(key: string | null): Promise<AppSettings> {
  return serialized(async () => {
    const file = secretsPath();
    if (key === null) {
      try {
        await rm(file, { force: true });
      } catch (err) {
        throw ioError('清除 API Key 失败。', file, err);
      }
    } else {
      if (typeof key !== 'string' || key.trim() === '') {
        throw new StudioError(
          makeError('INVALID_COMMAND', 'setOptimizerKey 收到空的 API Key', {
            message: 'API Key 不能为空。',
            recovery: '填写 API Key 后再保存；要清除已保存的密钥请使用「清除」。',
          }),
        );
      }
      if (!safeStorage.isEncryptionAvailable()) throw encryptionUnavailable();
      try {
        await writeFileAtomic(file, safeStorage.encryptString(key.trim()));
      } catch (err) {
        throw ioError('保存 API Key 失败。', file, err);
      }
    }
    const next = structuredClone(await ensureLoaded());
    next.optimizer.hasKey = key !== null;
    await persist(next);
    cached = next;
    return structuredClone(next);
  });
}

/** 内部函数（给 T10 用）：解密已保存的 API Key；没有保存时返回 null。不要暴露到 IPC */
export async function getOptimizerKey(): Promise<string | null> {
  const file = secretsPath();
  let data: Buffer;
  try {
    data = await readFile(file);
  } catch (err) {
    if (isNotFound(err)) return null;
    throw ioError('读取已保存的 API Key 失败。', file, err);
  }
  if (!safeStorage.isEncryptionAvailable()) throw encryptionUnavailable();
  try {
    return safeStorage.decryptString(data);
  } catch (err) {
    throw new StudioError(
      makeError('UNKNOWN', `${file}\n${describe(err)}`, {
        message: '已保存的 API Key 无法解密。',
        recovery: '在「全局设置 › 提示词优化」里重新填写 API Key。',
      }),
    );
  }
}

/** 系统文件夹选择框；取消时返回 null */
export async function pickDirectory(title: string, defaultPath?: string): Promise<string | null> {
  const options: Electron.OpenDialogOptions = {
    title,
    properties: ['openDirectory', 'createDirectory'],
  };
  if (defaultPath) options.defaultPath = defaultPath;
  const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  if (picked.canceled || picked.filePaths.length === 0) return null;
  return picked.filePaths[0] ?? null;
}
