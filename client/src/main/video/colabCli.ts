/**
 * Google Colab CLI（运行在 WSL2 中）的轻量封装与输出解析器。
 *
 * - 全部命令通过参数数组直接调用 `wsl.exe`，避免 shell 拼接与转义问题；
 * - 显式使用 `--auth=oauth2`（WSL 内已配好持久化 keyring），支持在工作台界面内无终端完成一次远程授权登录；
 * - 所有解析函数保持纯函数，方便单元测试。
 */
import { spawn } from 'node:child_process';
import { makeError, StudioError } from '@shared/errors';
import type { CloudAuthInfo, CloudUsageInfo, CloudVideoSettings } from '@shared/types';

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  timeoutMs?: number;
  onLine?: (line: string) => void;
  signal?: AbortSignal;
}

export interface ColabSessionSummary {
  name: string;
  rawLine: string;
}

export interface ColabRunner {
  whoami(settings: CloudVideoSettings): Promise<CloudAuthInfo>;
  usage(settings: CloudVideoSettings): Promise<CloudUsageInfo>;
  sessions(settings: CloudVideoSettings): Promise<ColabSessionSummary[]>;
  beginAuth(settings: CloudVideoSettings): Promise<string>;
  completeAuth(settings: CloudVideoSettings, code: string): Promise<void>;
  startSession(settings: CloudVideoSettings, onLine?: (line: string) => void): Promise<void>;
  stopSession(settings: CloudVideoSettings, onLine?: (line: string) => void): Promise<void>;
  restartKernel(settings: CloudVideoSettings, onLine?: (line: string) => void): Promise<void>;
  bootstrapComfy(
    settings: CloudVideoSettings,
    bootstrapScriptWinPath: string,
    onLine?: (line: string) => void,
  ): Promise<{ comfyUrl: string; gpuName: string | null; vramGB: number | null }>;
}

/** 将 Windows 路径（如 D:\foo\bar.py）转为 WSL 路径（/mnt/d/foo/bar.py） */
export function toWslPath(winPath: string): string {
  const normalized = winPath.replace(/\\/g, '/');
  const match = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  if (!match) return normalized;
  return `/mnt/${match[1]!.toLowerCase()}/${match[2]!}`;
}

/** 解析 `colab usage` 输出中的余额、每小时消耗与在线实例数 */
export function parseUsageOutput(text: string): CloudUsageInfo | null {
  const balanceMatch = /Current balance:\s*([0-9]+(?:\.[0-9]+)?)/i.exec(text);
  const rateMatch = /Usage rate:\s*([0-9]+(?:\.[0-9]+)?)/i.exec(text);
  const countMatch = /Active assignments:\s*([0-9]+)/i.exec(text);
  if (!balanceMatch) return null;
  return {
    balance: Number(balanceMatch[1]),
    rateHourly: rateMatch ? Number(rateMatch[1]) : 0,
    activeAssignments: countMatch ? Number(countMatch[1]) : 0,
    fetchedAt: new Date().toISOString(),
  };
}

/** 解析 `colab whoami` 输出 */
export function parseWhoamiOutput(text: string, exitCode: number): CloudAuthInfo {
  const emailMatch = /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(text);
  const missingCreds = /no valid|not authenticated|enter the authorization code|visit this url/i.test(text);
  if (exitCode === 0 && !missingCreds) {
    return {
      authenticated: true,
      email: emailMatch ? emailMatch[1]! : null,
      detail: text.trim().slice(0, 400) || null,
    };
  }
  return {
    authenticated: false,
    email: null,
    detail: text.trim().slice(0, 400) || null,
  };
}

/** 解析 `colab sessions` 输出中是否包含目标会话名 */
export function parseSessionsOutput(text: string): ColabSessionSummary[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const results: ColabSessionSummary[] = [];
  for (const line of lines) {
    if (/^(no active|active sessions|─|┌|└|│\s*session|session\s+gpu)/i.test(line)) continue;
    const cleaned = line.replace(/^[│|\s]+/, '').replace(/[│|\s]+$/, '');
    if (!cleaned) continue;
    const token = cleaned.split(/\s+|│|\|/)[0]?.trim();
    if (token && !/^[─╭╰┌└]+$/.test(token)) {
      results.push({ name: token, rawLine: cleaned });
    }
  }
  return results;
}

/** 从远端 bootstrap 脚本输出中提取就绪地址与显卡信息 */
export function parseBootstrapOutput(text: string): {
  comfyUrl: string | null;
  gpuName: string | null;
  vramGB: number | null;
} {
  const urlMatch = /READY_COMFY_URL=(https:\/\/[^\s]+)/.exec(text) ??
    /(https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com)/.exec(text);
  const gpuMatch = /CLOUD_GPU_NAME=(.+)/.exec(text);
  const vramMatch = /CLOUD_GPU_VRAM_GB=([0-9]+(?:\.[0-9]+)?)/.exec(text);
  return {
    comfyUrl: urlMatch ? urlMatch[1]!.trim() : null,
    gpuName: gpuMatch ? gpuMatch[1]!.trim() : null,
    vramGB: vramMatch ? Number(vramMatch[1]) : null,
  };
}

function execWsl(distro: string, program: string, args: string[], options: RunOptions = {}): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('wsl.exe', ['-d', distro, '--', program, ...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let lineBuf = '';
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const flushLines = (chunk: string) => {
      if (!options.onLine) return;
      lineBuf += chunk;
      const parts = lineBuf.split(/\r?\n/);
      lineBuf = parts.pop() ?? '';
      for (const line of parts) {
        const trimmed = line.trim();
        if (trimmed) options.onLine(trimmed);
      }
    };

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (finished) return;
      finished = true;
      cleanup();
      child.kill();
      reject(new StudioError(makeError('CLOUD_CLI_ERROR', '操作已取消')));
    };

    if (options.signal) {
      if (options.signal.aborted) {
        child.kill();
        reject(new StudioError(makeError('CLOUD_CLI_ERROR', '操作已取消')));
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        cleanup();
        child.kill();
        reject(new StudioError(makeError('CLOUD_CLI_ERROR', `执行超时（超过 ${Math.round(options.timeoutMs! / 1000)} 秒）`)));
      }, options.timeoutMs);
    }

    child.stdout.on('data', (buf: Buffer) => {
      const text = buf.toString('utf8');
      stdout += text;
      flushLines(text);
    });
    child.stderr.on('data', (buf: Buffer) => {
      const text = buf.toString('utf8');
      stderr += text;
      flushLines(text);
    });
    child.once('error', (err) => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(new StudioError(makeError('CLOUD_CLI_ERROR', `无法调用 wsl.exe：${err.message}`)));
    });
    child.once('close', (code) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (lineBuf.trim() && options.onLine) options.onLine(lineBuf.trim());
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function colabPythonBin(colabBin: string): string {
  // uv tool 安装路径固定在 ~/.local/share/uv/tools/google-colab-cli/bin/python
  if (colabBin.includes('/.local/bin/colab')) {
    return colabBin.replace('/.local/bin/colab', '/.local/share/uv/tools/google-colab-cli/bin/python');
  }
  return '/root/.local/share/uv/tools/google-colab-cli/bin/python';
}

function ensureNoAuthPrompt(res: CliResult): void {
  const combined = `${res.stdout}\n${res.stderr}`;
  if (/visit this url|enter the authorization code|no valid default credentials|401|403/i.test(combined) && res.code !== 0) {
    throw new StudioError(makeError('CLOUD_AUTH_REQUIRED', combined.trim().slice(0, 600)));
  }
}

export function createWslColabRunner(): ColabRunner {
  const AUTH_STATE_FILE = '/root/.config/colab-cli/.pending_oauth_flow.json';

  return {
    async whoami(settings) {
      // 直接检查本地已存凭证并验证有效邮箱，避免触发交互式登录卡住 stdin
      const py = colabPythonBin(settings.colabBin);
      const script = [
        'import json, keyring',
        'from google.oauth2.credentials import Credentials',
        'from google.auth.transport.requests import Request',
        'import requests',
        'from colab_cli.auth import KEYRING_SERVICE_NAME, KEYRING_USERNAME, PUBLIC_SCOPES',
        'raw = keyring.get_password(KEYRING_SERVICE_NAME, KEYRING_USERNAME)',
        'if not raw: print(json.dumps({"authenticated": False, "email": None, "detail": "未登录"})); raise SystemExit(0)',
        'creds = Credentials.from_authorized_user_info(json.loads(raw), PUBLIC_SCOPES)',
        'if creds.expired and creds.refresh_token:',
        '    creds.refresh(Request())',
        '    keyring.set_password(KEYRING_SERVICE_NAME, KEYRING_USERNAME, creds.to_json())',
        'if not creds.valid: print(json.dumps({"authenticated": False, "email": None, "detail": "凭证已过期"})); raise SystemExit(0)',
        'email = None',
        'try:',
        '    r = requests.get("https://www.googleapis.com/oauth2/v3/userinfo", headers={"Authorization": "Bearer " + creds.token}, timeout=10)',
        '    if r.ok: email = r.json().get("email")',
        'except Exception: pass',
        'print(json.dumps({"authenticated": True, "email": email, "detail": None}))',
      ].join('\n');
      const res = await execWsl(settings.wslDistro, py, ['-c', script], { timeoutMs: 20_000 });
      if (res.code !== 0) {
        return { authenticated: false, email: null, detail: (res.stderr || res.stdout).trim().slice(0, 400) || null };
      }
      try {
        return JSON.parse(res.stdout.trim()) as CloudAuthInfo;
      } catch {
        return parseWhoamiOutput(res.stdout + '\n' + res.stderr, res.code);
      }
    },

    async usage(settings) {
      const res = await execWsl(settings.wslDistro, settings.colabBin, ['--auth=oauth2', 'usage'], { timeoutMs: 25_000 });
      ensureNoAuthPrompt(res);
      if (res.code !== 0) {
        throw new StudioError(makeError('CLOUD_CLI_ERROR', (res.stderr || res.stdout).trim().slice(0, 600)));
      }
      const parsed = parseUsageOutput(res.stdout + '\n' + res.stderr);
      if (!parsed) {
        throw new StudioError(makeError('CLOUD_CLI_ERROR', '无法解析 colab usage 输出：' + res.stdout.slice(0, 300)));
      }
      return parsed;
    },

    async sessions(settings) {
      const res = await execWsl(settings.wslDistro, settings.colabBin, ['--auth=oauth2', 'sessions'], { timeoutMs: 25_000 });
      ensureNoAuthPrompt(res);
      if (res.code !== 0) {
        throw new StudioError(makeError('CLOUD_CLI_ERROR', (res.stderr || res.stdout).trim().slice(0, 600)));
      }
      return parseSessionsOutput(res.stdout);
    },

    async beginAuth(settings) {
      const py = colabPythonBin(settings.colabBin);
      const script = [
        'import json, os',
        'from importlib import resources',
        'from google_auth_oauthlib.flow import InstalledAppFlow',
        'from colab_cli.auth import PUBLIC_SCOPES, REMOTE_REDIRECT_URI',
        'cfg = json.loads(resources.files("colab_cli").joinpath("oauth_config.json").read_text())',
        'flow = InstalledAppFlow.from_client_config(cfg, PUBLIC_SCOPES)',
        'flow.redirect_uri = REMOTE_REDIRECT_URI',
        'auth_url, state = flow.authorization_url(prompt="consent", token_usage="remote")',
        `os.makedirs(os.path.dirname("${AUTH_STATE_FILE}"), exist_ok=True)`,
        `with open("${AUTH_STATE_FILE}", "w", encoding="utf-8") as f: json.dump({"state": state, "code_verifier": getattr(flow, "code_verifier", None)}, f)`,
        'print(auth_url)',
      ].join('\n');
      const res = await execWsl(settings.wslDistro, py, ['-c', script], { timeoutMs: 15_000 });
      if (res.code !== 0 || !res.stdout.trim().startsWith('https://')) {
        throw new StudioError(makeError('CLOUD_CLI_ERROR', (res.stderr || res.stdout).trim().slice(0, 600)));
      }
      return res.stdout.trim().split(/\r?\n/).pop()!.trim();
    },

    async completeAuth(settings, code) {
      const cleaned = code.trim();
      if (!cleaned) {
        throw new StudioError(makeError('INVALID_COMMAND', '授权码不能为空'));
      }
      const py = colabPythonBin(settings.colabBin);
      const script = [
        'import json, os, sys, keyring',
        'from importlib import resources',
        'from google_auth_oauthlib.flow import InstalledAppFlow',
        'from colab_cli.auth import KEYRING_SERVICE_NAME, KEYRING_USERNAME, PUBLIC_SCOPES, REMOTE_REDIRECT_URI',
        'code = sys.argv[1]',
        'cfg = json.loads(resources.files("colab_cli").joinpath("oauth_config.json").read_text())',
        'flow = InstalledAppFlow.from_client_config(cfg, PUBLIC_SCOPES)',
        'flow.redirect_uri = REMOTE_REDIRECT_URI',
        `if os.path.exists("${AUTH_STATE_FILE}"):`,
        `    saved = json.load(open("${AUTH_STATE_FILE}", "r", encoding="utf-8"))`,
        '    if saved.get("code_verifier"): flow.code_verifier = saved["code_verifier"]',
        'flow.fetch_token(code=code)',
        'keyring.set_password(KEYRING_SERVICE_NAME, KEYRING_USERNAME, flow.credentials.to_json())',
        `if os.path.exists("${AUTH_STATE_FILE}"): os.remove("${AUTH_STATE_FILE}")`,
        'print("AUTH_OK")',
      ].join('\n');
      const res = await execWsl(settings.wslDistro, py, ['-c', script, cleaned], { timeoutMs: 25_000 });
      if (res.code !== 0 || !res.stdout.includes('AUTH_OK')) {
        throw new StudioError(makeError('CLOUD_AUTH_REQUIRED', '换取谷歌授权令牌失败：' + (res.stderr || res.stdout).trim().slice(0, 500)));
      }
    },

    async startSession(settings, onLine) {
      const args = ['--auth=oauth2', 'new', '-s', settings.sessionName, '--gpu', settings.gpu];
      if (settings.highMem) args.push('--high-mem');
      const res = await execWsl(settings.wslDistro, settings.colabBin, args, {
        timeoutMs: 180_000,
        onLine,
      });
      ensureNoAuthPrompt(res);
      if (res.code !== 0) {
        throw new StudioError(makeError('CLOUD_MACHINE_START_FAILED', (res.stderr || res.stdout).trim().slice(0, 1200)));
      }
    },

    async stopSession(settings, onLine) {
      const args = ['--auth=oauth2', 'stop', '-s', settings.sessionName];
      const res = await execWsl(settings.wslDistro, settings.colabBin, args, {
        timeoutMs: 60_000,
        onLine,
      });
      ensureNoAuthPrompt(res);
      // 如果会话本来就已经不存在，不视作关机失败
      const combined = `${res.stdout}\n${res.stderr}`;
      if (res.code !== 0 && !/not found|no active session|does not exist/i.test(combined)) {
        throw new StudioError(makeError('CLOUD_MACHINE_STOP_FAILED', combined.trim().slice(0, 1000)));
      }
    },

    async restartKernel(settings, onLine) {
      const args = ['--auth=oauth2', 'restart-kernel', '-s', settings.sessionName];
      const res = await execWsl(settings.wslDistro, settings.colabBin, args, {
        timeoutMs: 60_000,
        onLine,
      });
      ensureNoAuthPrompt(res);
      if (res.code !== 0) {
        throw new StudioError(makeError('CLOUD_MACHINE_START_FAILED', (res.stderr || res.stdout).trim().slice(0, 1000)));
      }
    },

    async bootstrapComfy(settings, bootstrapScriptWinPath, onLine) {
      const wslScript = toWslPath(bootstrapScriptWinPath);
      const args = ['--auth=oauth2', 'exec', '-s', settings.sessionName, '-f', wslScript, '--timeout', '0'];
      const res = await execWsl(settings.wslDistro, settings.colabBin, args, {
        timeoutMs: 25 * 60_000, // 首次冷启动含下载约 4~8 分钟，留足裕量
        onLine,
      });
      ensureNoAuthPrompt(res);
      const combined = `${res.stdout}\n${res.stderr}`;
      if (res.code !== 0) {
        throw new StudioError(makeError('CLOUD_MACHINE_START_FAILED', combined.trim().slice(-1500)));
      }
      const parsed = parseBootstrapOutput(combined);
      if (!parsed.comfyUrl) {
        throw new StudioError(makeError('CLOUD_MACHINE_START_FAILED', '远端部署未返回 ComfyUI 隧道地址。\n' + combined.slice(-800)));
      }
      return { comfyUrl: parsed.comfyUrl, gpuName: parsed.gpuName, vramGB: parsed.vramGB };
    },
  };
}
