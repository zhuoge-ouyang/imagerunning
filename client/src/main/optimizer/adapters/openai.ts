import { makeError, StudioError } from '@shared/errors';
import { badOutput, safeDetail } from '../errors';
import type { AdapterContext, OptimizerAdapter } from './index';

type Resource = 'models' | 'responses';

// 模型列表没有能力字段。只按已知的专用模型系列排除明显不适用的候选。
const UNSUITABLE_MODEL_ID = /^(?:text-embedding|tts|whisper|dall-e|gpt-image|sora|(?:(?:omni|text)-)?moderation|gpt-(?:audio|realtime)|gpt-4o(?:-mini)?-(?:audio|realtime|transcribe|tts))(?:-|$)/i;

const MODEL_ACCESS_ERROR = {
  message: '所选模型不存在，或当前项目无权使用。',
  recovery: '选择另一个支持图片输入的模型，或在服务商后台检查当前项目的模型访问权限。',
};

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function endpoint(baseUrl: string, resource: Resource): string {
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

function invalidAddress(detail: string | null = null): StudioError {
  return new StudioError(makeError('OPTIMIZER_NETWORK', detail, {
    message: '提示词优化服务的接口地址无效。',
    recovery: '检查设置中的服务地址是否以 /v1 结尾，例如 https://api.openai.com/v1。',
  }));
}

function httpError(resource: Resource, status: number, payload: unknown, raw: string, apiKey: string): StudioError {
  const error = record(record(payload)?.error);
  const message = typeof error?.message === 'string' ? error.message : raw;
  const detail = safeDetail('HTTP ' + status + ': ' + message, apiKey);

  if (resource === 'models' && status === 404) return invalidAddress(detail);
  if (error?.code === 'unsupported_country_region_territory' || error?.type === 'unsupported_country_region_territory') {
    return new StudioError(makeError('OPTIMIZER_NETWORK', detail, {
      message: '提示词优化服务不支持当前出口所在的国家或地区。',
      recovery: '检查网络出口所在地区。正在使用代理时，确认代理出口位于服务支持的地区。',
    }));
  }
  if (resource === 'responses' && (error?.code === 'model_not_found' || error?.type === 'model_not_found')) {
    return new StudioError(makeError('OPTIMIZER_MODEL', detail, MODEL_ACCESS_ERROR));
  }
  if (status === 404) return invalidAddress(detail);
  if (status === 401 || (status === 403 && (error?.code === 'invalid_api_key' || error?.type === 'invalid_api_key'))) {
    return new StudioError(makeError('OPTIMIZER_AUTH', detail));
  }
  if (status === 403 && resource === 'responses' && error?.param === 'model') {
    return new StudioError(makeError('OPTIMIZER_MODEL', detail, MODEL_ACCESS_ERROR));
  }
  if (status === 429) return new StudioError(makeError('OPTIMIZER_RATE_LIMIT', detail));
  if (status === 400 && (
    /\bmodel\b.*(?:does not exist|not found|not supported (?:in|on|with) (?:this |the )?(?:endpoint|responses))/i.test(message) ||
    /(?:does not support|only supports text|not supported|only supported|unsupported).{0,100}(?:image|vision)|(?:image[_ ](?:url|input)|input_image|vision).{0,100}(?:not supported|only supported|unsupported)/i.test(message) ||
    (typeof error?.param === 'string' && error.param.startsWith('text.format') && error.code === 'unsupported_value')
  )) {
    return new StudioError(makeError('OPTIMIZER_MODEL', detail));
  }
  return new StudioError(makeError('OPTIMIZER_HTTP', detail));
}

async function requestJson(ctx: AdapterContext, resource: Resource, body?: object) {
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
    if (resource === 'models') {
      throw invalidAddress(safeDetail('HTTP ' + response.status + ': ' + raw, ctx.apiKey));
    }
    if (response.ok) throw badOutput(raw, ctx.apiKey);
    // 部分代理以纯文本返回 HTTP 错误，状态码仍可用于分类。
    throw httpError(resource, response.status, undefined, raw, ctx.apiKey);
  }
  if (!response.ok) throw httpError(resource, response.status, payload, raw, ctx.apiKey);
  return { payload, raw, status: response.status };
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
    const ids: string[] = [];
    for (const item of data) {
      const id = record(item)?.id;
      if (typeof id !== 'string' || !id.trim()) continue;
      if (id.includes(ctx.apiKey)) throw badOutput(raw, ctx.apiKey);
      if (!UNSUITABLE_MODEL_ID.test(id)) ids.push(id);
    }
    if (ids.length === 0) {
      throw new StudioError(makeError('OPTIMIZER_MODEL', null, {
        message: '服务未返回可供提示词优化选择的模型。',
        recovery: '检查当前项目的模型访问权限，确认有支持图片输入和文字输出的模型后，再获取模型列表。',
      }));
    }
    return ids.sort();
  },

  async test(ctx) {
    const { payload, raw, status } = await requestJson(ctx, 'responses', {
      model: ctx.model,
      input: 'Reply with exactly OK.',
      max_output_tokens: 64,
      store: false,
    });
    const response = record(payload);
    // 推理 token 也计入上限。额度耗尽前可能没有生成可见文本。
    const reachedTokenLimit = response?.status === 'incomplete' &&
      record(response.incomplete_details)?.reason === 'max_output_tokens';
    if (status !== 200 || (response?.status !== 'completed' && !reachedTokenLimit)) {
      throw badOutput(raw, ctx.apiKey);
    }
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
