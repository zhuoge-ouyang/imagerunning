import { makeError, StudioError } from '@shared/errors';

/** 服务端可能回显请求内容。先脱敏，再截断，避免把凭据的前缀留在错误里。 */
export function safeDetail(text: string, apiKey: string): string {
  return text
    .replaceAll(apiKey, '[已脱敏]')
    .replace(/sk-[a-z0-9_-]+/gi, '[已脱敏]')
    .replace(/data:image\/[^;\s]+;base64,[a-z0-9+/=]+/gi, '[图片数据已省略]')
    .slice(0, 500);
}

export function badOutput(raw: string, apiKey: string): StudioError {
  return new StudioError(makeError('OPTIMIZER_BAD_OUTPUT', safeDetail(raw, apiKey)));
}
