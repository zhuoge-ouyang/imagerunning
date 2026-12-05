/**
 * 全局设置（主进程）
 *
 * - 设置保存在 userData/config.json：先写临时文件再改名，避免写一半损坏；
 * - config.json 损坏时改名为 config.json.corrupt，并改用默认值；
 * - API Key 按服务配置分别用 Electron safeStorage 加密，存在 userData/secrets.json（决策 D13）；
 *   界面永远拿不到明文，设置里只有每个配置的 hasKey 标记。
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { app, BrowserWindow, dialog, safeStorage } from 'electron';
import { makeError, StudioError } from '@shared/errors';
import type { DeepPartial } from '@shared/ipc';
import type { AppSettings, Id } from '@shared/types';
import { defaultDataDir, isDev, repoRootDir } from '../paths';
import { defaultSettings, mergeSettings } from './pure';

const CONFIG_FILE = 'config.json';
const SECRETS_FILE = 'secrets.json';
/** secrets.json 中为 Nano Banana 自定义生图密钥保留的键名 */
const NANOBANANA_SECRET_KEY = '__nanobanana__';

export interface ResolvedNanoBananaKey {
  key: string;
  source: 'custom' | 'default_file';
}

function effectiveDefaultKeyFile(configuredPath: string): string {
  const envOverride = process.env['STUDIO_NANOBANANA_KEY_FILE'];
  if (envOverride !== undefined) return envOverride.trim();
  return configuredPath.trim();
}

function readKeyFromFileSync(filePath: string): string | null {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    const value = readFileSync(filePath, 'utf8').trim();
    return value || null;
  } catch {
    return null;
  }
}

/** secrets.json：服务配置 id → safeStorage 加密结果（base64） */
interface SecretsFile {
  version: 1;
  keys: Record<string, string>;
}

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

/* ------------------------------------------------------------------ */
/* 密钥文件                                                            */
/* ------------------------------------------------------------------ */

function emptySecrets(): SecretsFile {
  return { version: 1, keys: {} };
}

async function readSecrets(): Promise<SecretsFile> {
  const file = secretsPath();
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (isNotFound(err)) return emptySecrets();
    throw ioError('读取已保存的 API Key 失败。', file, err);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed) || !isRecord(parsed['keys'])) throw new Error('结构不符');
    const keys: Record<string, string> = {};
    for (const [id, value] of Object.entries(parsed['keys'])) {
      if (typeof value !== 'string') throw new Error(`配置 ${id} 的密钥不是字符串`);
      keys[id] = value;
    }
    return { version: 1, keys };
  } catch (err) {
    const corrupt = `${file}.corrupt`;
    try {
      await rename(file, corrupt);
    } catch (renameErr) {
      throw ioError('密钥文件已损坏，且无法改名备份。', file, renameErr);
    }
    console.warn(`[settings] ${file} 已损坏（${describe(err)}），已改名为 ${corrupt}；需要重新填写 API Key`);
    return emptySecrets();
  }
}

async function writeSecrets(secrets: SecretsFile): Promise<void> {
  const file = secretsPath();
  try {
    await writeFileAtomic(file, `${JSON.stringify(secrets, null, 2)}\n`);
  } catch (err) {
    throw ioError('保存 API Key 失败。', file, err);
  }
}

/** 每个服务配置的 hasKey 与 Nano Banana 密钥状态均以实际存储为准 */
function applyKeyFlags(settings: AppSettings, secrets: SecretsFile): void {
  for (const profile of settings.optimizer.profiles) {
    profile.hasKey = Object.hasOwn(secrets.keys, profile.id);
  }
  settings.imageGen.nanobanana.hasCustomKey = Object.hasOwn(secrets.keys, NANOBANANA_SECRET_KEY);
  const keyFile = effectiveDefaultKeyFile(settings.imageGen.nanobanana.defaultKeyFile);
  settings.imageGen.nanobanana.hasDefaultKeyFile = readKeyFromFileSync(keyFile) !== null;
}

/* ------------------------------------------------------------------ */
/* 设置读写                                                            */
/* ------------------------------------------------------------------ */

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
  applyKeyFlags(settings, await readSecrets());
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

/** 同步编译发生在生成链路读取设置之后，只读取当前的数据目录。 */
export function getLoadedDataDir(): string {
  if (!cached) throw new Error('模板目录尚未初始化：请先读取设置');
  return process.env['STUDIO_DATA_DIR'] || cached.dataDir;
}

/**
 * 合并保存设置。服务配置（optimizer.profiles）按整个数组替换；
 * 被删除的配置，其密钥同时从 secrets.json 删除；hasKey 一律按密钥文件重新计算，界面传什么都不算数。
 */
export function updateSettings(patch: DeepPartial<AppSettings>): Promise<AppSettings> {
  return serialized(async () => {
    const current = await ensureLoaded();
    const next = mergeSettings(current, patch);
    const secrets = await readSecrets();
    const liveIds = new Set(next.optimizer.profiles.map((profile) => profile.id));
    liveIds.add(NANOBANANA_SECRET_KEY);
    const staleIds = Object.keys(secrets.keys).filter((id) => !liveIds.has(id));
    if (staleIds.length > 0) {
      for (const id of staleIds) delete secrets.keys[id];
      await writeSecrets(secrets);
    }
    applyKeyFlags(next, secrets);
    await persist(next);
    cached = next;
    return structuredClone(next);
  });
}

/** 只写不读：给指定服务配置加密保存 API Key；null 表示清除 */
export function setOptimizerKey(profileId: Id, key: string | null): Promise<AppSettings> {
  return serialized(async () => {
    const current = await ensureLoaded();
    if (typeof profileId !== 'string' || !current.optimizer.profiles.some((profile) => profile.id === profileId)) {
      throw new StudioError(
        makeError('INVALID_COMMAND', `setOptimizerKey 找不到服务配置：${String(profileId)}`, {
          message: '找不到这个服务配置。',
          recovery: '先保存服务配置，再填写 API Key。',
        }),
      );
    }
    const secrets = await readSecrets();
    if (key === null) {
      delete secrets.keys[profileId];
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
      secrets.keys[profileId] = safeStorage.encryptString(key.trim()).toString('base64');
    }
    await writeSecrets(secrets);
    const next = structuredClone(current);
    applyKeyFlags(next, secrets);
    await persist(next);
    cached = next;
    return structuredClone(next);
  });
}

/** 内部函数（给 T10 用）：解密指定服务配置的 API Key；没有保存时返回 null。不要暴露到 IPC，不要写日志 */
export async function getOptimizerKey(profileId: Id): Promise<string | null> {
  const secrets = await readSecrets();
  const entry = secrets.keys[profileId];
  if (!entry) return null;
  if (!safeStorage.isEncryptionAvailable()) throw encryptionUnavailable();
  try {
    return safeStorage.decryptString(Buffer.from(entry, 'base64'));
  } catch (err) {
    throw new StudioError(
      makeError('UNKNOWN', `${secretsPath()}（配置 ${profileId}）\n${describe(err)}`, {
        message: '已保存的 API Key 无法解密。',
        recovery: '在「全局设置 › 提示词优化」里给这个服务配置重新填写 API Key。',
      }),
    );
  }
}

/** 只写不读：为 Nano Banana 生图保存自定义加密 API Key；传 null 清除自定义密钥并回退默认密钥文件 */
export function setNanoBananaKey(key: string | null): Promise<AppSettings> {
  return serialized(async () => {
    const current = await ensureLoaded();
    const secrets = await readSecrets();
    if (key === null) {
      delete secrets.keys[NANOBANANA_SECRET_KEY];
    } else {
      if (typeof key !== 'string' || key.trim() === '') {
        throw new StudioError(
          makeError('INVALID_COMMAND', 'setNanoBananaKey 收到空的 API Key', {
            message: 'API Key 不能为空。',
            recovery: '填写 API Key 后再保存；要清除自定义密钥并恢复默认密钥文件，请点击「清除自定义密钥」。',
          }),
        );
      }
      if (!safeStorage.isEncryptionAvailable()) throw encryptionUnavailable();
      secrets.keys[NANOBANANA_SECRET_KEY] = safeStorage.encryptString(key.trim()).toString('base64');
    }
    await writeSecrets(secrets);
    const next = structuredClone(current);
    applyKeyFlags(next, secrets);
    await persist(next);
    cached = next;
    return structuredClone(next);
  });
}

/**
 * 内部函数：解析当前生效的 Nano Banana API Key（优先自定义加密密钥，其次默认密钥文件）。
 * 严禁暴露给 IPC 或写入日志。
 */
export async function resolveNanoBananaKey(settings?: AppSettings): Promise<ResolvedNanoBananaKey | null> {
  const current = settings ?? (await ensureLoaded());
  const secrets = await readSecrets();
  const custom = secrets.keys[NANOBANANA_SECRET_KEY];
  if (custom) {
    if (!safeStorage.isEncryptionAvailable()) throw encryptionUnavailable();
    try {
      const decrypted = safeStorage.decryptString(Buffer.from(custom, 'base64')).trim();
      if (decrypted) return { key: decrypted, source: 'custom' };
    } catch (err) {
      throw new StudioError(
        makeError('NANOBANANA_AUTH', `${secretsPath()}（Nano Banana）\n${describe(err)}`, {
          message: '已保存的 Nano Banana 自定义 API Key 无法解密。',
          recovery: '在「全局设置 › 生图模型」里重新填写 API Key 或清除后使用默认密钥文件。',
        }),
      );
    }
  }
  const keyFile = effectiveDefaultKeyFile(current.imageGen.nanobanana.defaultKeyFile);
  if (!keyFile) return null;
  try {
    const text = (await readFile(keyFile, 'utf8')).trim();
    return text ? { key: text, source: 'default_file' } : null;
  } catch {
    return null;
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
