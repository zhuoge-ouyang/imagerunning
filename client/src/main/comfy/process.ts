import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, open, readdir } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { COMFY_DEFAULTS } from '@shared/constants';
import { makeError, StudioError, type ErrorCode } from '@shared/errors';
import type { AppSettings } from '@shared/types';
import { ComfyClient, describeError } from './client';

const exec = promisify(execFile);
const START_TIMEOUT_MS = 120_000;
const LOG_CHUNK_SIZE = 64 * 1024;
type LaunchSettings = AppSettings['comfy'];

interface ManagedProcess {
  child: ChildProcess;
  url: string;
  failure: string | null;
}

let managed: ManagedProcess | null = null;
let operation: Promise<unknown> = Promise.resolve();

export function serializeProcessAction<T>(action: () => Promise<T>): Promise<T> {
  const next = operation.then(action, action);
  operation = next;
  return next;
}

export function managedPid(): number | null {
  return managed && managed.failure === null ? managed.child.pid ?? null : null;
}

export function managesUrl(url: string): boolean {
  if (!managed || managedPid() === null) return false;
  return new ComfyClient(url).websocketUrl('').href === new ComfyClient(managed.url).websocketUrl('').href;
}

export async function systemCommand(program: string, args: string[]): Promise<string> {
  const { stdout } = await exec(program, args, { windowsHide: true, encoding: 'utf8', timeout: 10_000 });
  return stdout;
}

export function taskkill(pid: number): Promise<string> {
  return systemCommand('taskkill.exe', ['/PID', String(pid), '/T', '/F']);
}

export function probeService(url: string): Promise<boolean> {
  return new ComfyClient(url, 1500).systemStats().then(() => true, (error: unknown) => {
    if (error instanceof StudioError && error.appError.code === 'COMFY_UNREACHABLE') return false;
    throw error;
  });
}

function occupiedPort(host: string, port: number): Promise<boolean> {
  return new Promise((resolvePort, reject) => {
    const socket = createConnection({ host, port, timeout: 1500 });
    socket.once('connect', () => { socket.destroy(); resolvePort(true); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('等待端口探测超时')); });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') resolvePort(false);
      else reject(error);
    });
  });
}

function dailyLog(dataDir: string): string {
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('');
  return join(dataDir, 'logs', 'comfy-' + date + '.log');
}

async function tailFile(path: string, lines: number): Promise<string> {
  const file = await open(path, 'r');
  try {
    let remaining = (await file.stat()).size;
    const chunks: Buffer[] = [];
    let newlines = 0;
    while (remaining > 0 && newlines <= lines) {
      const size = Math.min(remaining, LOG_CHUNK_SIZE);
      remaining -= size;
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await file.read(buffer, 0, size, remaining);
      const chunk = buffer.subarray(0, bytesRead);
      chunks.unshift(chunk);
      for (const byte of chunk) if (byte === 10) newlines += 1;
    }
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/).slice(-lines).join('\n');
  } finally {
    await file.close();
  }
}

export async function readLogTail(dataDir: string, lines: number): Promise<string> {
  if (!Number.isInteger(lines) || lines < 0) {
    throw new StudioError(makeError('INVALID_COMMAND', '日志行数必须是非负整数'));
  }
  if (lines === 0) return '';
  const dir = join(dataDir, 'logs');
  try {
    const names = await readdir(dir);
    const latest = names.filter((name) => /^comfy-\d{8}\.log$/.test(name)).sort().at(-1);
    return latest ? await tailFile(join(dir, latest), lines) : '';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw new StudioError(makeError('PROJECT_IO', '读取 ComfyUI 日志：' + describeError(error)));
  }
}

export async function ensureService(settings: LaunchSettings, dataDir: string): Promise<void> {
  let logPath: string | undefined;
  try {
    if (await probeService(settings.url)) return;
    if (!settings.installDir || !settings.pythonExe || !settings.mainPy) {
      throw new Error('请在全局设置中填写 ComfyUI 安装目录、Python 路径和 main.py 路径');
    }
    if (managedPid() !== null && !managesUrl(settings.url)) {
      throw new Error('已有本软件启动的 ComfyUI，正在使用其他地址，请先在设置中停止它');
    }

    const deadline = Date.now() + START_TIMEOUT_MS;
    if (managedPid() === null) {
      const server = new URL(settings.url);
      if (server.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(server.hostname)) {
        throw new Error('启动本地 ComfyUI 需要本机 HTTP 地址');
      }
      if (await occupiedPort(server.hostname.replace(/^\[|\]$/g, ''), Number(server.port || 80))) {
        throw new Error('配置的端口已被占用，但未返回 ComfyUI 服务信息');
      }
      const args = settings.args.filter((arg) => !/^--auto-launch(?:=|$)/i.test(arg.trim()));
      await mkdir(join(dataDir, 'logs'), { recursive: true });
      logPath = dailyLog(dataDir);
      const log = await open(logPath, 'a');
      try {
        await log.write('\n[' + new Date().toISOString() + '] 启动 ComfyUI\n');
        const child = spawn(resolve(settings.installDir, settings.pythonExe), ['-s', settings.mainPy, ...args], {
          cwd: settings.installDir,
          env: { ...process.env, ...COMFY_DEFAULTS.env },
          windowsHide: true,
          stdio: ['ignore', log.fd, log.fd],
        });
        const started: ManagedProcess = { child, url: settings.url, failure: null };
        managed = started;
        child.once('error', (error) => { started.failure = describeError(error); });
        child.once('exit', (code, signal) => { started.failure = 'ComfyUI 已退出：' + String(code ?? signal); });
      } finally {
        await log.close();
      }
    }

    const started = managed;
    while (Date.now() < deadline) {
      if (!started || started.failure !== null) throw new Error(started?.failure ?? '未找到启动记录');
      if (await probeService(settings.url)) {
        if (started.failure !== null) throw new Error(started.failure);
        return;
      }
      await delay(500);
    }
    throw new Error('等待 /system_stats 超过 120 秒');
  } catch (error) {
    const logText = await (logPath ? tailFile(logPath, 50) : readLogTail(dataDir, 50))
      .catch((logError: unknown) => '读取启动日志失败：' + describeError(logError));
    throw new StudioError(makeError('COMFY_START_FAILED', [describeError(error), logText].filter(Boolean).join('\n')));
  }
}

export async function stopManagedService(): Promise<void> {
  const pid = managedPid();
  if (pid === null) return;
  try {
    await taskkill(pid);
    managed = null;
  } catch (error) {
    if (managedPid() !== null) {
      const code: ErrorCode = 'COMFY_INTERRUPTED';
      throw new StudioError(makeError(code, describeError(error), {
        message: '停止本软件启动的 ComfyUI 失败。',
        recovery: '查看启动日志后重试。',
      }));
    }
  }
}
