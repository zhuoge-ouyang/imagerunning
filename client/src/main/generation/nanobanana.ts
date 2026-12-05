/**
 * Nano Banana 云端生图适配器（Gemini 原生 /v1beta/models/{model}:generateContent 协议）
 *
 * - 支持官方接口（x-goog-api-key）与兼容 Gemini 原生格式的中转地址（Bearer）；
 * - 复用工作台云端代理配置（withOptimizerFetch），支持系统代理 / 直连 / 手动代理；
 * - 绝不在日志、报错或界面里暴露 API Key。
 */
import sharp from 'sharp';
import { getNanoBananaModelSpec, NANOBANANA_STANDARD_RATIOS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type {
  ConnectionCheck,
  ConnectionReport,
  NanoBananaAspectRatio,
  NanoBananaImageSize,
  NanoBananaSettings,
  OptimizerProxy,
} from '@shared/types';
import { describeError } from '../comfy/client';
import { withOptimizerFetch } from '../optimizer/network';
import type { ResolvedNanoBananaKey } from '../settings';

export const NANOBANANA_WORKFLOW_ID = 'fitting.nanobanana@1';

const MAX_REF_EDGE = 2048;
const CHECK_TIMEOUT_MS = 15_000;

export type FetchFn = typeof globalThis.fetch;

export interface NanoBananaReference {
  picture: number;
  label: string;
  data: Uint8Array;
  mime: string;
}

export interface NanoBananaGenerateInput {
  settings: NanoBananaSettings;
  key: string;
  proxy: OptimizerProxy;
  prompt: string;
  references: NanoBananaReference[];
  width: number;
  height: number;
  signal: AbortSignal;
  fetchImpl?: FetchFn;
}

interface GeminiPart {
  text?: string;
  inline_data?: { mime_type: string; data: string };
  inlineData?: { mimeType?: string; mime_type?: string; data?: string };
}

interface GeminiResponse {
  error?: { code?: number; message?: string; status?: string };
  promptFeedback?: { blockReason?: string; blockReasonMessage?: string };
  candidates?: Array<{
    finishReason?: string;
    finishMessage?: string;
    content?: { parts?: GeminiPart[] };
  }>;
}

interface GeminiModelListResponse {
  models?: Array<{
    name?: string;
    displayName?: string;
    supportedGenerationMethods?: string[];
  }>;
  error?: { message?: string };
}

function normalizeBaseUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error('请使用不含凭据的 HTTP 或 HTTPS 地址');
    }
  } catch {
    throw new StudioError(makeError('NANOBANANA_NETWORK', 'Nano Banana 接口地址无效：' + raw));
  }
  return raw.trim().replace(/\/+$/, '');
}

function authHeaders(settings: NanoBananaSettings, key: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (settings.authMode === 'bearer') headers['Authorization'] = `Bearer ${key}`;
  else headers['x-goog-api-key'] = key;
  return headers;
}

/** 在给定比例集合中匹配最接近目标宽高的比例 */
export function matchAspectRatio(
  width: number,
  height: number,
  allowed: readonly Exclude<NanoBananaAspectRatio, 'auto'>[] = NANOBANANA_STANDARD_RATIOS,
): Exclude<NanoBananaAspectRatio, 'auto'> {
  const candidates = allowed.length > 0 ? allowed : NANOBANANA_STANDARD_RATIOS;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return candidates.includes('3:4') ? '3:4' : candidates[0]!;
  }
  const target = width / height;
  let best: Exclude<NanoBananaAspectRatio, 'auto'> = candidates[0]!;
  let bestDiff = Infinity;
  for (const ratio of candidates) {
    const [a, b] = ratio.split(':').map(Number);
    const diff = Math.abs(Math.log(a / b / target));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = ratio;
    }
  }
  return best;
}

/** 按当前所选模型的能力矩阵，防呆解析最终生效的画幅比例、画质、思考深度与联网工具 */
export function resolveEffectiveNanoBananaParams(
  settings: NanoBananaSettings,
  fallbackWidth: number,
  fallbackHeight: number,
): {
  aspectRatio: Exclude<NanoBananaAspectRatio, 'auto'>;
  imageSize?: NanoBananaImageSize;
  thinkingLevel?: 'MINIMAL' | 'MEDIUM' | 'HIGH';
  responseModalities: ['IMAGE'] | ['TEXT', 'IMAGE'];
  googleSearch: boolean;
} {
  const spec = getNanoBananaModelSpec(settings.model);

  let aspectRatio: Exclude<NanoBananaAspectRatio, 'auto'>;
  if (settings.aspectRatio !== 'auto' && spec.aspectRatios.includes(settings.aspectRatio)) {
    aspectRatio = settings.aspectRatio;
  } else if (settings.aspectRatio !== 'auto') {
    const [a, b] = settings.aspectRatio.split(':').map(Number);
    aspectRatio = matchAspectRatio(a, b, spec.aspectRatios);
  } else {
    aspectRatio = matchAspectRatio(fallbackWidth, fallbackHeight, spec.aspectRatios);
  }

  let imageSize: NanoBananaImageSize | undefined;
  if (spec.imageSizes.length > 0) {
    imageSize = spec.imageSizes.includes(settings.imageSize)
      ? settings.imageSize
      : (spec.imageSizes.includes('1K') ? '1K' : spec.imageSizes[0]!);
  }

  const thinkingLevel =
    settings.thinkingLevel !== 'auto' && spec.thinkingLevels.includes(settings.thinkingLevel)
      ? settings.thinkingLevel
      : undefined;

  const responseModalities: ['IMAGE'] | ['TEXT', 'IMAGE'] =
    settings.responseMode === 'text_and_image' ? ['TEXT', 'IMAGE'] : ['IMAGE'];

  const googleSearch = Boolean(settings.googleSearch && spec.supportsGoogleSearch);

  return { aspectRatio, imageSize, thinkingLevel, responseModalities, googleSearch };
}

/** 构造发往 Gemini v1beta generateContent 的完整 JSON 请求体（纯函数，便于单测验证各型号防呆） */
export function buildNanoBananaRequestBody(
  settings: NanoBananaSettings,
  parts: GeminiPart[],
  fallbackWidth: number,
  fallbackHeight: number,
): Record<string, unknown> {
  const effective = resolveEffectiveNanoBananaParams(settings, fallbackWidth, fallbackHeight);
  const imageConfig: Record<string, string> = { aspectRatio: effective.aspectRatio };
  if (effective.imageSize) imageConfig['imageSize'] = effective.imageSize;

  const generationConfig: Record<string, unknown> = {
    responseModalities: effective.responseModalities,
    imageConfig,
  };
  if (effective.thinkingLevel) {
    generationConfig['thinkingConfig'] = { thinkingLevel: effective.thinkingLevel };
  }

  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts }],
    generationConfig,
  };
  if (effective.googleSearch) {
    body['tools'] = [{ google_search: {} }];
  }
  return body;
}

async function encodeReferencePart(ref: NanoBananaReference): Promise<{ mime_type: string; data: string }> {
  const pipeline = sharp(Buffer.from(ref.data)).autoOrient();
  const meta = await pipeline.metadata();
  const maxEdge = Math.max(meta.width ?? 0, meta.height ?? 0);
  const resized = maxEdge > MAX_REF_EDGE
    ? pipeline.resize({ width: MAX_REF_EDGE, height: MAX_REF_EDGE, fit: 'inside', withoutEnlargement: true })
    : pipeline;
  // 转白底 JPEG 兼顾画质与体积，防止多张高清 PNG 触发接口体积限制
  const out = await resized.flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
  return { mime_type: 'image/jpeg', data: out.toString('base64') };
}

async function resolveFallbackDimensions(
  width: number,
  height: number,
  references: NanoBananaReference[],
): Promise<{ width: number; height: number }> {
  if (width > 0 && height > 0) return { width, height };
  const primary = references.find((ref) => ref.picture === 1) ?? references[0];
  if (!primary) return { width: 3, height: 4 };
  try {
    const meta = await sharp(Buffer.from(primary.data)).metadata();
    const w = meta.autoOrient.width || meta.width || 3;
    const h = meta.autoOrient.height || meta.height || 4;
    return { width: w, height: h };
  } catch {
    return { width: 3, height: 4 };
  }
}

async function runWithFetch<T>(proxy: OptimizerProxy, fetchImpl: FetchFn | undefined, fn: (fetch: FetchFn) => Promise<T>): Promise<T> {
  if (fetchImpl) return fn(fetchImpl);
  return withOptimizerFetch(proxy, fn);
}

function mapHttpError(status: number, bodyText: string): StudioError {
  let message = bodyText.slice(0, 800);
  try {
    const parsed = JSON.parse(bodyText) as GeminiResponse;
    if (parsed.error?.message) message = parsed.error.message;
  } catch {
    // 保留原始文本片段
  }
  const detail = `HTTP ${status}：${message}`;
  if (status === 401 || status === 403) return new StudioError(makeError('NANOBANANA_AUTH', detail));
  if (status === 429) return new StudioError(makeError('NANOBANANA_RATE_LIMIT', detail));
  return new StudioError(makeError('NANOBANANA_HTTP', detail));
}

export async function generateNanoBananaImage(input: NanoBananaGenerateInput): Promise<Uint8Array> {
  const { settings, key, proxy, prompt, references, width, height, signal, fetchImpl } = input;
  const base = normalizeBaseUrl(settings.baseUrl);
  const url = `${base}/v1beta/models/${encodeURIComponent(settings.model)}:generateContent`;
  const dims = await resolveFallbackDimensions(width, height, references);

  const parts: GeminiPart[] = [];
  for (const ref of references) {
    signal.throwIfAborted();
    const encoded = await encodeReferencePart(ref);
    parts.push({ text: `Picture ${ref.picture} (${ref.label}):` });
    parts.push({ inline_data: encoded });
  }
  parts.push({ text: prompt });

  const body = buildNanoBananaRequestBody(settings, parts, dims.width, dims.height);

  const timeoutMs = Math.ceil(settings.timeoutSec * 1000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2 ** 31 - 1) {
    throw new StudioError(makeError('INVALID_COMMAND', 'Nano Banana 生图超时必须是有效的正秒数'));
  }

  return runWithFetch(proxy, fetchImpl, async (doFetch) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    let response: Response;
    try {
      response = await doFetch(url, {
        method: 'POST',
        headers: authHeaders(settings, key),
        body: JSON.stringify(body),
        signal: combined,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (timeout.aborted) throw new StudioError(makeError('NANOBANANA_TIMEOUT', `生图请求超过 ${settings.timeoutSec} 秒未返回`));
      throw new StudioError(makeError('NANOBANANA_NETWORK', describeError(error)));
    }

    const text = await response.text().catch((err: unknown) => {
      signal.throwIfAborted();
      if (timeout.aborted) throw new StudioError(makeError('NANOBANANA_TIMEOUT', `读取生图响应超过 ${settings.timeoutSec} 秒`));
      throw new StudioError(makeError('NANOBANANA_NETWORK', describeError(err)));
    });
    if (!response.ok) throw mapHttpError(response.status, text);

    let parsed: GeminiResponse;
    try {
      parsed = JSON.parse(text) as GeminiResponse;
    } catch {
      throw new StudioError(makeError('NANOBANANA_HTTP', '接口返回的不是有效 JSON：' + text.slice(0, 300)));
    }
    if (parsed.promptFeedback?.blockReason) {
      const reason = [parsed.promptFeedback.blockReason, parsed.promptFeedback.blockReasonMessage].filter(Boolean).join(' · ');
      throw new StudioError(makeError('NANOBANANA_BLOCKED', '请求被拦截：' + reason));
    }
    const candidate = parsed.candidates?.[0];
    const outParts = candidate?.content?.parts ?? [];
    for (const part of outParts) {
      const inline = part.inlineData ?? part.inline_data;
      if (inline?.data) {
        const bytes = new Uint8Array(Buffer.from(inline.data, 'base64'));
        if (bytes.byteLength > 0) return bytes;
      }
    }
    const returnedText = outParts.map((part) => part.text).filter(Boolean).join(' ').slice(0, 300);
    const detail = [
      candidate?.finishReason ? `结束原因：${candidate.finishReason}` : '',
      candidate?.finishMessage ?? '',
      returnedText ? `模型文字返回：${returnedText}` : '响应中未包含图片数据',
    ].filter(Boolean).join('\n');
    throw new StudioError(makeError('NANOBANANA_BLOCKED', detail));
  });
}

function checkOk(id: ConnectionCheck['id'], message: string): ConnectionCheck {
  return { id, ok: true, message, detail: null };
}

function checkFail(id: ConnectionCheck['id'], message: string, detail: string | null): ConnectionCheck {
  return { id, ok: false, message, detail };
}

/** 轻量只读连通性检查（拉取模型列表，不触发任何生图扣费） */
export async function inspectNanoBananaConnection(
  settings: NanoBananaSettings,
  keyInfo: ResolvedNanoBananaKey | null,
  proxy: OptimizerProxy,
  fetchImpl?: FetchFn,
): Promise<ConnectionReport> {
  const report: ConnectionReport = {
    at: new Date().toISOString(),
    ok: false,
    checks: [],
    device: null,
    comfyVersion: null,
    managedByApp: false,
    engine: 'nanobanana',
    model: settings.model,
  };

  let base: string;
  try {
    base = normalizeBaseUrl(settings.baseUrl);
  } catch (error) {
    report.checks.push(
      checkFail('service', 'Nano Banana 接口地址无效。', describeError(error)),
      checkFail('nodes', '地址无效，未检查密钥。', null),
      checkFail('models', '地址无效，未检查模型。', null),
    );
    return report;
  }

  if (!keyInfo) {
    report.checks.push(
      checkFail('service', '尚未检测到可用的 API Key。', settings.defaultKeyFile
        ? `未配置自定义密钥，且默认密钥文件不可读：${settings.defaultKeyFile}`
        : '未配置自定义密钥，也未设置默认密钥文件路径。'),
      checkFail('nodes', '缺少 API Key，无法验证鉴权。', null),
      checkFail('models', '缺少 API Key，无法检查生图模型。', null),
    );
    return report;
  }

  const sourceLabel = keyInfo.source === 'custom' ? '自定义加密密钥' : '默认密钥文件';
  try {
    await runWithFetch(proxy, fetchImpl, async (doFetch) => {
      const url = `${base}/v1beta/models?pageSize=200`;
      const response = await doFetch(url, {
        method: 'GET',
        headers: authHeaders(settings, keyInfo.key),
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      const text = await response.text();
      if (response.status === 401 || response.status === 403) {
        report.checks.push(
          checkOk('service', 'Nano Banana 接口可达。'),
          checkFail('nodes', `鉴权失败（当前使用${sourceLabel}）。`, `HTTP ${response.status}：${text.slice(0, 300)}`),
          checkFail('models', '鉴权未通过，未检查模型。', null),
        );
        return;
      }
      if (!response.ok) {
        report.checks.push(
          checkOk('service', 'Nano Banana 接口可达。'),
          checkFail('nodes', `接口返回 HTTP ${response.status}。`, text.slice(0, 300)),
          checkFail('models', '未能核实模型列表。', null),
        );
        return;
      }

      report.checks.push(
        checkOk('service', 'Nano Banana 接口可达。'),
        checkOk('nodes', `密钥校验通过（当前使用${sourceLabel}）。`),
      );

      let list: GeminiModelListResponse = {};
      try {
        list = JSON.parse(text) as GeminiModelListResponse;
      } catch {
        // 某些中转返回非标准列表结构
      }
      const models = list.models ?? [];
      const targetFull = `models/${settings.model}`;
      const matched = models.find((m) => m.name === targetFull || m.name === settings.model);
      if (matched) {
        report.checks.push(checkOk('models', `生图模型 ${settings.model} 可用（${settings.imageSize}）。`));
      } else if (models.length === 0) {
        report.checks.push(checkOk('models', `接口未返回完整模型目录，将直接使用 ${settings.model}（${settings.imageSize}）。`));
      } else {
        report.checks.push(checkFail(
          'models',
          `模型列表中未找到 ${settings.model}。`,
          '请核对模型名，或在设置中切换为可用模型（如 gemini-nano-banana-2.1）。',
        ));
      }
    });
  } catch (error) {
    report.checks.push(
      checkFail('service', '无法连接到 Nano Banana 接口。', describeError(error)),
      checkFail('nodes', '接口不可达，未验证密钥。', null),
      checkFail('models', '接口不可达，未检查模型。', null),
    );
    return report;
  }

  report.ok = report.checks.every((check) => check.ok);
  return report;
}
