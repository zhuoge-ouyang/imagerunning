/**
 * 云端提示词优化门面。API Key 由 settings 的内部函数提供，不经过 IPC。
 */
import { GARMENT_CATEGORY_LABEL } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { OptimizerSuggestion, OptimizerTestResult } from '@shared/ipc';
import type { GarmentId, Id } from '@shared/types';
import { getOptimizerKey, getSettings } from '../settings';
import { getStore } from '../store';
import { getAdapter, type AdapterContext, type OptimizerAdapter, type OptimizerImage } from './adapters';
import { prepareImages } from './images';
import { withOptimizerFetch } from './network';
import { GARMENT_SCHEMA, garmentInstructions, parseSuggestion } from './prompts';
import { garmentImageReferences } from '@shared/rules';

async function selectProfile(profileId: Id | undefined, needsModel: boolean) {
  const { optimizer } = await getSettings();
  const profile = optimizer.profiles.find(({ id }) => id === (profileId ?? optimizer.activeProfileId));
  if (!profile) throw new StudioError(makeError('OPTIMIZER_NOT_CONFIGURED'));

  const adapter = getAdapter(profile.kind);
  if (needsModel && !profile.model.trim()) {
    throw new StudioError(makeError('OPTIMIZER_MODEL', null, {
      message: '服务配置「' + profile.name + '」还没有选择模型。',
    }));
  }
  return { profile, adapter, optimizer };
}

type Selection = Awaited<ReturnType<typeof selectProfile>>;

function runRequest<T>(selection: Selection, run: (adapter: OptimizerAdapter, ctx: AdapterContext) => Promise<T>) {
  const { profile, optimizer, adapter } = selection;
  return withOptimizerFetch(optimizer.proxy, async (fetch) => {
    const apiKey = await getOptimizerKey(profile.id);
    if (!apiKey) {
      throw new StudioError(makeError('OPTIMIZER_NOT_CONFIGURED', null, {
        message: '服务配置「' + profile.name + '」还没有设置 API Key。',
        recovery: '在「全局设置 › 提示词优化」中为这个服务配置填写 API Key。',
      }));
    }
    return run(adapter, {
      baseUrl: profile.baseUrl,
      model: profile.model,
      apiKey,
      // Node 定时器的最大延迟约为 24 天，避免超限后变成 1 ms。
      timeoutMs: Math.min(2_147_483_647, Math.max(1, Math.ceil(optimizer.timeoutSec * 1_000))),
      fetch,
    });
  });
}

function resultInfo({ profile }: Selection, started: number) {
  return {
    profileId: profile.id,
    provider: profile.name,
    model: profile.model,
    tookMs: Math.round(performance.now() - started),
  };
}

async function loadGarment(projectId: Id, garmentId: GarmentId) {
  const store = getStore();
  const project = await store.get(projectId);
  const garment = project.garments.find(({ id }) => id === garmentId);
  if (!garment) {
    throw new StudioError(makeError('INVALID_COMMAND', null, {
      message: '任务里找不到要描述的服装。',
      recovery: '重新选择要描述的服装后再试。',
    }));
  }
  return { store, garment };
}

async function generate(
  selection: Selection,
  system: string,
  userText: string,
  images: OptimizerImage[],
  started: number,
): Promise<OptimizerSuggestion> {
  const suggestion = await runRequest(selection, async (adapter, ctx) => {
    const raw = await adapter.generate(ctx, { system, userText, images, jsonSchema: GARMENT_SCHEMA });
    return parseSuggestion(raw, ctx.apiKey);
  });
  return { ...suggestion, ...resultInfo(selection, started) };
}

/** 不传 profileId 时测试当前配置。 */
export async function test(profileId?: Id): Promise<OptimizerTestResult> {
  const started = performance.now();
  const selection = await selectProfile(profileId, true);
  await runRequest(selection, (adapter, ctx) => adapter.test(ctx));
  return { ok: true, ...resultInfo(selection, started) };
}

export async function listModels(profileId: Id): Promise<string[]> {
  const selection = await selectProfile(profileId, false);
  return runRequest(selection, (adapter, ctx) => adapter.listModels(ctx));
}

export async function describeGarment(projectId: Id, garmentId: GarmentId, hint: string): Promise<OptimizerSuggestion> {
  const started = performance.now();
  const selection = await selectProfile(undefined, true);
  const { store, garment } = await loadGarment(projectId, garmentId);
  const references = garmentImageReferences(garment);
  if (references.length === 0) {
    throw new StudioError(makeError('NOT_READY', null, {
      message: '这件服装没有可用于描述的图片。',
      recovery: '为这件服装补充参考图后重试，也可以输入要点后使用「润色」。',
    }));
  }
  if (!selection.profile.uploadConsented) {
    throw new StudioError(makeError('OPTIMIZER_NOT_CONSENTED', null, {
      message: '本次将上传 ' + references.length + ' 张服装参考图到服务配置「' + selection.profile.name + '」。',
    }));
  }
  const images = await prepareImages(store, projectId, references, selection.optimizer.maxImageEdge);
  const userText = '服装品类：' + GARMENT_CATEGORY_LABEL[garment.category] + (hint.trim() ? '\n用户要点：\n' + hint : '');
  return generate(selection, garmentInstructions(garment.category, 'describe'), userText, images, started);
}

export async function refineText(projectId: Id, garmentId: GarmentId, text: string): Promise<OptimizerSuggestion> {
  const started = performance.now();
  const selection = await selectProfile(undefined, true);
  if (!text.trim()) {
    throw new StudioError(makeError('INVALID_COMMAND', null, {
      message: '没有可润色的服装描述。',
      recovery: '先输入服装要点，再点击「润色」。',
    }));
  }
  const { garment } = await loadGarment(projectId, garmentId);
  const userText = '服装品类：' + GARMENT_CATEGORY_LABEL[garment.category] + '\n用户原文：\n' + text;
  return generate(selection, garmentInstructions(garment.category, 'refine'), userText, [], started);
}
