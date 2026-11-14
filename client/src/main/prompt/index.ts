/**
 * 提示词与模板门面（T6 实现）
 */
import type { TemplateSummary } from '@shared/types';

export { compilePrompt } from './compile';

/** 模板列表。T0 先返回空数组 */
export async function listTemplates(): Promise<TemplateSummary[]> {
  return [];
}
