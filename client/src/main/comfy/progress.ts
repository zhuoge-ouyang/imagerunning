import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { makeError, StudioError } from '@shared/errors';
import { ComfyClient, describeError, executionError, type ComfyHistory } from './client';

interface ComfyEvent {
  type: string;
  data: Record<string, unknown>;
}

function decodeEvent(raw: WebSocket.RawData): ComfyEvent | null {
  const text = Array.isArray(raw) ? Buffer.concat(raw).toString() : Buffer.from(raw as Uint8Array).toString();
  try {
    const value = JSON.parse(text) as Partial<ComfyEvent> | null;
    return value && typeof value.type === 'string' && value.data && typeof value.data === 'object'
      ? { type: value.type, data: value.data }
      : null;
  } catch (error) {
    console.warn('[ComfyUI] 无法解析进度事件：' + describeError(error));
    return null;
  }
}

export function completedHistory(entry: ComfyHistory): void {
  if (!entry?.status || !Array.isArray(entry.status.messages)) {
    throw new StudioError(makeError('COMFY_EXECUTION_ERROR', '/history 返回了无效的作业状态'));
  }
  const terminal = entry.status.messages.find(([event]) => event === 'execution_error' || event === 'execution_interrupted');
  if (terminal?.[0] === 'execution_interrupted') throw new StudioError(makeError('COMFY_INTERRUPTED'));
  if (terminal) throw executionError(terminal[1]);
  if (entry.status.status_str !== 'success' || entry.status.completed !== true) {
    throw new StudioError(makeError('COMFY_EXECUTION_ERROR', 'ComfyUI 历史状态：' + entry.status.status_str));
  }
}

/** One socket per job, with one prompt observer at a time. History owns the final result. */
export class ComfyProgress {
  readonly clientId = randomUUID();
  private socket: WebSocket | null = null;
  private reconnect: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private listener: ((event: ComfyEvent) => void) | undefined;

  constructor(private readonly client: ComfyClient) {
    this.connect();
  }

  private connect(): void {
    if (this.closed) return;
    const socket = new WebSocket(this.client.websocketUrl(this.clientId), { handshakeTimeout: 1000, followRedirects: false });
    this.socket = socket;
    socket.on('message', (raw, binary) => {
      if (binary || this.closed || this.socket !== socket) return;
      const event = decodeEvent(raw);
      if (event) this.listener?.(event);
    });
    socket.on('error', (error) => {
      if (!this.closed && this.socket === socket) {
        console.warn('[ComfyUI] WebSocket 不可用，继续通过 /history 检查作业：' + describeError(error));
      }
    });
    socket.once('close', () => {
      if (this.closed || this.socket !== socket) return;
      this.socket = null;
      this.reconnect = setTimeout(() => this.connect(), 1000);
    });
  }

  watch(promptId: string, onEvent: (event: ComfyEvent) => void) {
    let ended = false;
    let wake: (() => void) | undefined;
    const listener = (event: ComfyEvent) => {
      if (event.data.prompt_id !== promptId) return;
      onEvent(event);
      if (['execution_success', 'execution_error', 'execution_interrupted'].includes(event.type) ||
          (event.type === 'executing' && event.data.node === null)) {
        ended = true;
        wake?.();
      }
    };
    this.listener = listener;

    const waitForUpdate = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        wake = undefined;
        signal.removeEventListener('abort', abort);
      };
      const update = () => { finish(); resolve(); };
      const abort = () => { finish(); reject(signal.reason); };
      const timer = setTimeout(update, 1000);
      if (!ended) wake = update;
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });

    return {
      // The completion event can arrive before ComfyUI commits its history entry.
      history: async (signal: AbortSignal) => {
        if (!ended && this.socket?.readyState === WebSocket.OPEN) await waitForUpdate(signal);
        for (;;) {
          const entry = await this.client.history(promptId, signal);
          if (entry) return entry;
          await waitForUpdate(signal);
        }
      },
      stop: () => {
        if (this.listener === listener) this.listener = undefined;
      },
    };
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.reconnect);
    this.socket?.terminate();
    this.listener = undefined;
  }
}
