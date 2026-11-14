/**
 * 云端提示词优化门面（T10 实现）。API Key 由 settings 的 getOptimizerKey() 提供，不经过 IPC
 */
import type { OptimizerSuggestion, OptimizerTestResult } from '@shared/ipc';
import type { GarmentId, Id } from '@shared/types';
import { notImplemented } from '../util/notImplemented';

const OWNER = 'T10';

export async function test(): Promise<OptimizerTestResult> {
  return notImplemented('optimizer.test', OWNER);
}

export async function describeGarment(_projectId: Id, _garmentId: GarmentId, _hint: string): Promise<OptimizerSuggestion> {
  return notImplemented('optimizer.describeGarment', OWNER);
}

export async function refineText(_projectId: Id, _garmentId: GarmentId, _text: string): Promise<OptimizerSuggestion> {
  return notImplemented('optimizer.refineText', OWNER);
}
