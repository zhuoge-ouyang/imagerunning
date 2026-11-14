/**
 * 云端提示词优化门面（T10 实现，决策 D13：多服务配置，首版只接 ChatGPT / OpenAI 官方）。
 * 当前配置取 settings.optimizer.activeProfileId；API Key 由 settings 的内部函数 getOptimizerKey(profileId) 提供，不经过 IPC。
 */
import type { OptimizerSuggestion, OptimizerTestResult } from '@shared/ipc';
import type { GarmentId, Id } from '@shared/types';
import { notImplemented } from '../util/notImplemented';

const OWNER = 'T10';

/** 不传 profileId 时测试当前配置 */
export async function test(_profileId?: Id): Promise<OptimizerTestResult> {
  return notImplemented('optimizer.test', OWNER);
}

export async function listModels(_profileId: Id): Promise<string[]> {
  return notImplemented('optimizer.listModels', OWNER);
}

export async function describeGarment(_projectId: Id, _garmentId: GarmentId, _hint: string): Promise<OptimizerSuggestion> {
  return notImplemented('optimizer.describeGarment', OWNER);
}

export async function refineText(_projectId: Id, _garmentId: GarmentId, _text: string): Promise<OptimizerSuggestion> {
  return notImplemented('optimizer.refineText', OWNER);
}
