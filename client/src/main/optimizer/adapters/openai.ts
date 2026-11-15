import { makeError, StudioError, type ErrorCode } from '@shared/errors';
import { badOutput, safeDetail } from '../errors';
import type { AdapterContext, OptimizerAdapter } from './index';

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function endpoint(baseUrl: string, resource: 'models' | 'responses'): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw invalidAddress();
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw invalidAddress();
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/' + resource;
  return url.href;
}

function invalidAddress(): StudioError {
  return new StudioError(makeError('OPTIMIZER_NETWORK', null, {
    message: '提示词优化服务的接口地址无效。',
    recovery: '在设置中填写有效的 HTTP 或 HTTPS 接口地址，例如 https://api.openai.com/v1。',
  }));
}

function httpError(status: number, payload: unknown, raw: string, apiKey: string): StudioError {
  const error = record(record(payload)?.error);
  const message = typeof error?.message === 'string' ? error.message : raw;
  let code: ErrorCode = 'OPTIMIZER_HTTP';
  if (status === 401 || status === 403) {
    code = 'OPTIMIZER_AUTH';
  } else if (status === 429) {
    code = 'OPTIMIZER_RATE_LIMIT';
  } else if (
    status === 404 ||
    error?.code === 'model_not_found' ||
    (status === 400 && (
      /\bmodel\b.*(?:does not exist|not found|not supported (?:in|on|with) (?:this |the )?(?:endpoint|responses))/i.test(message) ||
      /(?:does not support|only supports text|not supported|only supported|unsupported).{0,100}(?:image|vision)|(?:image[_ ](?:url|input)|input_image|vision).{0,100}(?:not supported|only supported|unsupported)/i.test(message) ||
      (typeof error?.param === 'string' && error.param.startsWith('text.format') && error.code === 'unsupported_value')
    ))
  ) {
    code = 'OPTIMIZER_MODEL';
  }
  return new StudioError(makeError(code, safeDetail('HTTP ' + status + ': ' + message, apiKey)));
}

async function requestJson(ctx: AdapterContext, resource: 'models' | 'responses', body?: object) {
  const url = endpoint(ctx.baseUrl, resource);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
  const headers: Record<string, string> = { Authorization: 'Bearer ' + ctx.apiKey };
  let response: Response;
  let raw: string;
  try {
    const init: RequestInit = {
      method: 'GET',
      headers,
      signal: controller.signal,
      credentials: 'omit',
      // 跳转可能把服装图片送到其他地址，必须在重发请求前中止。
      redirect: 'error',
    };
    if (body) {
      init.method = 'POST';
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    response = await ctx.fetch(url, init);
    raw = await response.text();
  } catch (error) {
    const code = controller.signal.aborted ? 'OPTIMIZER_TIMEOUT' : 'OPTIMIZER_NETWORK';
    const detail = error instanceof Error ? safeDetail(error.message, ctx.apiKey) : null;
    throw new StudioError(makeError(code, detail));
  } finally {
    clearTimeout(timer);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    if (response.ok) throw badOutput(raw, ctx.apiKey);
    // 部分代理以纯文本返回 HTTP 错误，状态码仍可用于分类。
    throw httpError(response.status, undefined, raw, ctx.apiKey);
  }
  if (!response.ok) throw httpError(response.status, payload, raw, ctx.apiKey);
  return { payload, raw };
}

function outputText(payload: unknown, raw: string, apiKey: string): string {
  const response = record(payload);
  if (
    !Array.isArray(response?.output) ||
    (response.status !== undefined && response.status !== 'completed')
  ) {
    throw badOutput(raw, apiKey);
  }
  const texts: string[] = [];
  for (const item of response.output) {
    const message = record(item);
    if (message?.type !== 'message' || message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      const content = record(part);
      if (content?.type === 'refusal') {
        throw badOutput(typeof content.refusal === 'string' ? content.refusal : raw, apiKey);
      }
      if (content?.type === 'output_text' && typeof content.text === 'string') texts.push(content.text);
    }
  }
  const text = texts.join('');
  if (!text.trim()) throw badOutput(raw, apiKey);
  return text;
}

export const openaiAdapter: OptimizerAdapter = {
  async listModels(ctx) {
    const { payload, raw } = await requestJson(ctx, 'models');
    const data = record(payload)?.data;
    if (!Array.isArray(data)) throw badOutput(raw, ctx.apiKey);
    const ids = data.map((item) => record(item)?.id);
    if (!ids.every((id): id is string => typeof id === 'string' && !!id.trim() && !id.includes(ctx.apiKey))) {
      throw badOutput(raw, ctx.apiKey);
    }
    return ids.sort();
  },

  async test(ctx) {
    const { payload, raw } = await requestJson(ctx, 'responses', {
      model: ctx.model,
      input: 'Reply with exactly OK.',
      max_output_tokens: 64,
      store: false,
    });
    outputText(payload, raw, ctx.apiKey);
  },

  async generate(ctx, { system, userText, images, jsonSchema }) {
    const { payload, raw } = await requestJson(ctx, 'responses', {
      model: ctx.model,
      instructions: system,
      store: false,
      input: [{
        role: 'user',
        content: [
          { type: 'input_text', text: userText },
          ...images.flatMap(({ label, mime, base64 }) => [
            { type: 'input_text', text: label },
            { type: 'input_image', image_url: 'data:' + mime + ';base64,' + base64, detail: 'auto' },
          ]),
        ],
      }],
      text: { format: { type: 'json_schema', name: 'garment_description', strict: true, schema: jsonSchema } },
    });
    return outputText(payload, raw, ctx.apiKey);
  },
};
