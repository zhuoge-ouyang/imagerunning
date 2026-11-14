import { OUTFIT_LAYOUT } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { OutfitType } from '@shared/types';

export const PROJECT_ID_PATTERN = /^[0-9A-Za-z_-]{1,64}$/;
export const ASSET_ID_PATTERN = /^[0-9a-f]{64}$/;

export function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function invalidCommand(detail: string): StudioError {
  return new StudioError(makeError('INVALID_COMMAND', detail));
}

export function validName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim()) throw invalidCommand('任务名不能为空');
  return name.trim();
}

export function validOutfitType(value: unknown): OutfitType {
  if (typeof value !== 'string' || !Object.hasOwn(OUTFIT_LAYOUT, value)) {
    throw invalidCommand(`未知的品类组合：${String(value)}`);
  }
  return value as OutfitType;
}
