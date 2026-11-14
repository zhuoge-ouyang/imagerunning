/**
 * 提示词编译（正式版由 T6 实现；不依赖 electron，便于单测）
 *
 * T0 桩：按 服装描述 → 通用补充 → 角度补充 的顺序拼接，跳过空段，段与段之间空一行；
 * 模板、出片、返修三层留空。
 */
import type { CompiledPrompt, PromptCompileInput, PromptParts } from '@shared/types';

export function compilePrompt(input: PromptCompileInput): CompiledPrompt {
  const garment = input.garments
    .map((g) => g.description.trim())
    .filter((text) => text.length > 0)
    .join('\n');
  const parts: PromptParts = {
    template: '',
    garment,
    common: input.prompt.common.trim(),
    angle: (input.prompt.perAngle[input.angle] ?? '').trim(),
    output: '',
    fixes: '',
  };
  const prompt = [parts.garment, parts.common, parts.angle].filter((text) => text.length > 0).join('\n\n');
  return { prompt, parts, warnings: [] };
}
