import { makeError, StudioError, type ErrorCode } from '@shared/errors';

export interface ComfyNode {
  class_type: string;
  inputs: Record<string, string | number | [string, number]>;
}
export type ComfyWorkflow = Record<string, ComfyNode>;

export interface ComfyStats {
  system: { comfyui_version?: string };
  devices: Array<{ name: string; vram_total: number; vram_free: number }>;
}

export interface ObjectInfo {
  input?: { required?: Record<string, unknown>; optional?: Record<string, unknown> };
}

export interface ComfyImage {
  filename: string;
  subfolder: string;
  type: 'input' | 'output' | 'temp';
}

export interface ComfyHistory {
  outputs: Record<string, { images?: ComfyImage[] }>;
  status: { status_str: string; completed: boolean; messages: Array<[string, Record<string, unknown>]> };
}

export interface ComfyQueue {
  queue_pending: Array<[number, string, ...unknown[]]>;
  queue_running: Array<[number, string, ...unknown[]]>;
}

export function describeError(error: unknown): string {
  if (error instanceof StudioError) return error.appError.detail ?? error.message;
  return error instanceof Error ? error.message : String(error);
}

export function executionError(data: Record<string, unknown>): StudioError {
  const detail = typeof data.exception_message === 'string'
    ? data.exception_message
    : String(data.exception_type ?? 'ComfyUI 未返回执行错误信息');
  const code = /out of memory/i.test(detail) ? 'COMFY_OOM' : 'COMFY_EXECUTION_ERROR';
  const context = data.node_id == null ? detail : '节点 ' + String(data.node_id) + '：' + detail;
  return new StudioError(makeError(code, context));
}

export class ComfyClient {
  private readonly base: URL;

  constructor(url: string, private readonly requestTimeoutMs = 10_000) {
    try {
      this.base = new URL(url);
      if (!['http:', 'https:'].includes(this.base.protocol) || this.base.username || this.base.password) {
        throw new Error('请使用不含凭据的 HTTP 或 HTTPS 地址');
      }
      this.base.hash = '';
      this.base.search = '';
      if (!this.base.pathname.endsWith('/')) this.base.pathname += '/';
    } catch {
      throw new StudioError(makeError('COMFY_UNREACHABLE', 'ComfyUI 服务地址无效'));
    }
  }

  websocketUrl(clientId: string): URL {
    const url = new URL('ws', this.base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('clientId', clientId);
    return url;
  }

  async systemStats(): Promise<ComfyStats> {
    const stats = await this.json<ComfyStats>('system_stats', 'COMFY_UNREACHABLE');
    if (!stats?.system || !Array.isArray(stats.devices)) {
      throw new StudioError(makeError('COMFY_UNREACHABLE', '/system_stats 未返回 ComfyUI 服务信息'));
    }
    return stats;
  }

  objectInfo(node: string): Promise<Record<string, ObjectInfo>> {
    return this.json('object_info/' + encodeURIComponent(node), 'COMFY_UNREACHABLE');
  }

  async uploadImage(name: string, subfolder: string, bytes: Uint8Array, mime: string, signal: AbortSignal): Promise<string> {
    const form = new FormData();
    form.set('image', new Blob([Uint8Array.from(bytes)], { type: mime }), name);
    form.set('subfolder', subfolder);
    form.set('type', 'input');
    form.set('overwrite', 'true');
    const result = await this.json<{ name: string; subfolder: string; type: string }>(
      'upload/image', 'UPLOAD_FAILED', { method: 'POST', body: form, signal },
    );
    if (!result?.name || typeof result.subfolder !== 'string' || result.type !== 'input') {
      throw new StudioError(makeError('UPLOAD_FAILED', '上传响应中缺少输入文件信息'));
    }
    return result.subfolder.replace(/\\/g, '/') + '/' + result.name;
  }

  async submitPrompt(prompt: ComfyWorkflow, clientId: string, promptId: string, signal: AbortSignal): Promise<string> {
    const result = await this.json<{ prompt_id: string }>(
      'prompt', 'COMFY_EXECUTION_ERROR', this.post({ prompt, client_id: clientId, prompt_id: promptId }, signal),
    );
    if (typeof result?.prompt_id !== 'string' || !result.prompt_id) {
      throw new StudioError(makeError('COMFY_EXECUTION_ERROR', '/prompt 未返回作业 id'));
    }
    return result.prompt_id;
  }

  async history(promptId: string, signal?: AbortSignal): Promise<ComfyHistory | null> {
    const result = await this.json<Record<string, ComfyHistory>>(
      'history/' + encodeURIComponent(promptId), 'COMFY_EXECUTION_ERROR', { signal },
    );
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      throw new StudioError(makeError('COMFY_EXECUTION_ERROR', '/history 未返回作业记录'));
    }
    return result[promptId] ?? null;
  }

  async view(file: ComfyImage, signal?: AbortSignal): Promise<Uint8Array> {
    const params = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type });
    return this.request('view?' + params, 'RESULT_FETCH_FAILED', { signal }, async (response) => {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length) throw new Error('ComfyUI 返回空图片');
      return bytes;
    });
  }

  queue(): Promise<ComfyQueue> {
    return this.json('queue', 'COMFY_EXECUTION_ERROR');
  }

  async deleteFromQueue(promptId: string): Promise<void> {
    await this.request('queue', 'COMFY_EXECUTION_ERROR', this.post({ delete: [promptId] }), async () => undefined);
  }

  async interrupt(promptId: string): Promise<void> {
    await this.request('interrupt', 'COMFY_EXECUTION_ERROR', this.post({ prompt_id: promptId }), async () => undefined);
  }

  async free(): Promise<void> {
    await this.request('free', 'GPU_RELEASE_FAILED', this.post({ unload_models: true, free_memory: true }), async () => undefined);
  }

  private post(body: unknown, signal?: AbortSignal): RequestInit {
    return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal };
  }

  private json<T>(path: string, code: ErrorCode, options: RequestInit = {}): Promise<T> {
    return this.request(path, code, options, (response) => response.json() as Promise<T>);
  }

  private async request<T>(
    path: string,
    code: ErrorCode,
    options: RequestInit,
    parse: (response: Response) => Promise<T>,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    let response: Response;
    try {
      response = await fetch(new URL(path, this.base), { ...options, signal, redirect: 'error' });
    } catch (error) {
      options.signal?.throwIfAborted();
      if (path === 'prompt' && timeout.aborted) {
        throw new StudioError(makeError('COMFY_UNREACHABLE', '提交超时：/prompt 未在请求时限内响应'));
      }
      const networkCode = code === 'GPU_RELEASE_FAILED' ? code : 'COMFY_UNREACHABLE';
      throw new StudioError(makeError(networkCode, '/' + path.split('?')[0] + '：' + describeError(error)));
    }

    try {
      if (!response.ok) {
        const body = (await response.text()).slice(0, 4000);
        const httpCode = path === 'prompt' && response.status === 400 ? 'COMFY_PROMPT_REJECTED' : code;
        throw new StudioError(makeError(httpCode, 'HTTP ' + response.status + ' /' + path.split('?')[0] + '\n' + body));
      }
      return await parse(response);
    } catch (error) {
      options.signal?.throwIfAborted();
      if (path === 'prompt' && timeout.aborted) {
        throw new StudioError(makeError('COMFY_UNREACHABLE', '提交超时：/prompt 未在请求时限内响应'));
      }
      if (error instanceof StudioError) throw error;
      throw new StudioError(makeError(code, '/' + path.split('?')[0] + '：' + describeError(error)));
    }
  }
}

export const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

export async function probeStats(url: string, timeoutMs = 1500): Promise<ComfyStats | null> {
  const client = new ComfyClient(url, timeoutMs);
  try {
    return await client.systemStats();
  } catch (error) {
    if (error instanceof StudioError && error.appError.code === 'COMFY_UNREACHABLE') return null;
    throw error;
  }
}
