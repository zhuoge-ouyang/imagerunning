import { OPTIMIZER_ENABLED_KINDS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { OptimizerApiKind } from '@shared/types';
import { openaiAdapter } from './openai';

export interface AdapterContext {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  fetch: typeof fetch;
}

export interface OptimizerImage {
  label: string;
  mime: 'image/jpeg';
  base64: string;
}

export interface GenerateRequest {
  system: string;
  userText: string;
  images: OptimizerImage[];
  jsonSchema: object;
}

export interface OptimizerAdapter {
  listModels(ctx: AdapterContext): Promise<string[]>;
  test(ctx: AdapterContext): Promise<void>;
  generate(ctx: AdapterContext, request: GenerateRequest): Promise<string>;
}

const adapters: Partial<Record<OptimizerApiKind, OptimizerAdapter>> = {
  openai: openaiAdapter,
};

export function getAdapter(kind: OptimizerApiKind): OptimizerAdapter {
  const adapter = adapters[kind];
  if (!OPTIMIZER_ENABLED_KINDS.includes(kind) || !adapter) {
    throw new StudioError(makeError('OPTIMIZER_KIND_UNSUPPORTED'));
  }
  return adapter;
}
