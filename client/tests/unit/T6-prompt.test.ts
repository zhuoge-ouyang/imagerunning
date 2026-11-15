import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ANGLES, LIMITS, OUTFIT_LAYOUT, refKey } from '../../src/shared/constants';
import type { Angle, GarmentId, JobInput, OutfitType, PromptCompileInput } from '../../src/shared/types';
import { checkPromptLength, compilePrompt } from '../../src/main/prompt/compile';
import { createEmptyProject } from '../../src/main/store/factory';
import trialFront from '../fixtures/trial/dress-front.json';
import trialSide from '../fixtures/trial/dress-side.json';
import trialBack from '../fixtures/trial/dress-back.json';
import reviewBack from '../fixtures/trial/dress-back-review.json';

const combinations = Object.keys(OUTFIT_LAYOUT) as OutfitType[];
const trial = { front: trialFront, side: trialSide, back: trialBack };
const names = { top: 'blue wrap top', pants: 'denim shorts', skirt: 'black pleated skirt', dress: 'blue-and-white short dress' };
const descriptions = {
  top: 'Royal blue velvet, crossover V neckline, short sleeves, overlapping front, side tie on image right.',
  pants: 'Medium blue denim shorts with five pockets, contrast stitching, and a lightly frayed hem.',
  skirt: '黑色高腰百褶及踝半身裙，宽腰头，正面倒褶，保留腰头正中小扣襻及侧腰腰襟。',
  dress: trialFront.prompt[4].inputs.prompt.match(/, including its (.*?)\. Match the reference garment/)![1] + '.',
};

function ref(picture: number, role: JobInput['role'], key: string, garmentId: GarmentId | null, label: string): JobInput {
  return { picture, role, key, garmentId, label, assetId: String(picture).padStart(64, '0'), mirrored: false };
}

function request(outfitType: OutfitType, angle: Angle): PromptCompileInput {
  const { prompt, garments } = createEmptyProject({ name: 'T6 fixture', outfitType }, 'test', '');
  const inputs = [ref(1, 'model_base', refKey.modelView(angle), null, '模特底图')];
  for (const garment of garments) {
    inputs.push(ref(inputs.length + 1, 'garment_view', refKey.garmentView(garment.id, angle), garment.id, garment.category));
    if (angle === 'side') {
      inputs.push(ref(inputs.length + 1, 'garment_view', refKey.garmentView(garment.id, 'front'), garment.id, garment.category + ' 正面'));
    }
  }
  return {
    kind: 'fitting', angle, outfitType,
    model: { wearing: 'white tank top and black shorts', facing: 'right' },
    garments: garments.map(({ id, role, category }) => ({
      id, role, category, name: names[category], description: descriptions[category],
    })),
    textOnly: [], inputs, prompt,
  };
}

function backWithExtras(): PromptCompileInput {
  const input = request('dress', 'back');
  input.inputs.push(ref(3, 'detail', refKey.garmentDetail('g1', 'waist'), 'g1', '腰结与飘带'));
  input.inputs.push(ref(4, 'consistency', refKey.result('front'), null, '正面成片（已通过）'));
  input.prompt.perAngle.back = 'Keep the thin powder-blue piping on the white corset panels and the original white crisscross lacing.';
  return input;
}

describe('T6 换装提示词', () => {
  it.each(combinations.flatMap((outfitType) => ANGLES.map((angle) => [outfitType, angle] as const)))('%s / %s 快照', async (outfitType, angle) => {
    const input = request(outfitType, angle);
    const compiled = compilePrompt(input);
    expect(compilePrompt(structuredClone(input))).toEqual(compiled);
    await expect(compiled.prompt + '\n').toMatchFileSnapshot('./T6-snapshots/' + outfitType.replace('+', '-') + '-' + angle + '.txt');
  });

  it.each(ANGLES)('连衣裙 %s 沿用试跑的构图、角色与角度约束', (angle) => {
    const original: string = trial[angle].prompt[4].inputs.prompt;
    const input = request('dress', angle);
    const angleInstruction = {
      front: 'Preserve the straight-on front pose.',
      side: 'Preserve the exact right-facing 90-degree side profile from <Picture 1>.',
      back: 'Preserve the straight-on rear view and the original loose hair.',
    }[angle];
    const compiled = compilePrompt(input);
    for (const phrase of [
      'Edit <Picture 1> in place',
      'Use the exact same subject from <Picture 1>',
      'full-body head-to-toe framing',
      'Use the clothing references for garment construction only.',
      angleInstruction,
    ]) {
      expect(original).toContain(phrase);
      expect(compiled.prompt).toContain(phrase);
    }
    expect(compiled.parts.template).toContain('Replace the original upper and lower garments with the dress (blue-and-white short dress) from <Picture 2>.');
    expect(compiled.parts.garment).toContain(descriptions.dress);
    expect(original).toContain(descriptions.dress);
    if (angle === 'side') {
      expect(compiled.prompt).toContain('only to gauge volume');
      expect(compiled.prompt).toContain('<Picture 3> shows the dress (blue-and-white short dress) from the front. Use this front view for trim, color, and fabric.');
    }
    if (angle === 'back') {
      expect(reviewBack.prompt[4].inputs.prompt).toContain('a protected foreground layer');
      expect(compiled.prompt).toContain('a protected foreground layer');
    }
  });

  it('按 garmentId 而不是固定位置分配双件参考，并保留镜像与文字替代说明', () => {
    const input = request('top+skirt', 'side');
    input.model.facing = 'left';
    input.inputs = [
      input.inputs[0],
      { ...input.inputs[4], picture: 2 },
      { ...input.inputs[2], picture: 3, mirrored: true },
    ];
    input.textOnly = [{ garmentId: 'g2', text: '侧腰扣襻保留原有位置。' }];
    input.prompt.common = '通用 Model constraints.';
    input.prompt.perAngle.side = '侧面 only.';
    const compiled = compilePrompt(input);
    const { template, garment, common, angle, output, fixes } = compiled.parts;
    expect(template).toContain('upper garment (blue wrap top) from <Picture 3>');
    expect(template).toContain('skirt (black pleated skirt) from <Picture 2>');
    expect(template).toContain('This reference has been flipped horizontally');
    expect(template).toContain('left-facing 90-degree side profile');
    expect(template).toContain('written side construction for the skirt (black pleated skirt) where that view has no image: 侧腰扣襻保留原有位置。');
    expect(garment).toContain(descriptions.skirt);
    expect(fixes).toBe('');
    expect(compiled.prompt).toBe([template, garment, common, angle, output].join('\n\n'));
  });

  it('特写与一致性参考各自只用于对应角色', () => {
    const { template } = compilePrompt(backWithExtras()).parts;
    expect(template).toContain('<Picture 3> is a close-up for the dress');
    expect(template).toContain('腰结与飘带');
    expect(template).toContain('<Picture 4> is the approved front fitting of the same outfit on this model');
    expect(template).toContain('preserving the pose, camera angle, and composition of <Picture 1>');
  });

  it('最终原文超过软阈值才提醒，提示仍然完整返回', () => {
    expect(checkPromptLength('x'.repeat(13_100), 'front')).toEqual([]);
    expect(checkPromptLength('x'.repeat(13_101), 'front')).toMatchObject([{ code: 'PROMPT_SOFT_LENGTH', angle: 'front' }]);
    expect(checkPromptLength('衣'.repeat(3195), 'side')).toEqual([]);
    expect(checkPromptLength('衣'.repeat(3196), 'side')).toHaveLength(1);
    expect(checkPromptLength('𠮷'.repeat(3190) + 'x'.repeat(21), 'back')).toEqual([]);
    expect(checkPromptLength('한'.repeat(3190) + 'x'.repeat(22), 'back')).toHaveLength(1);
    const input = request('dress', 'back');
    input.prompt.common = '衣'.repeat(LIMITS.promptSoftLength);
    const compiled = compilePrompt(input);
    expect(compiled.prompt).toContain(input.prompt.common);
    expect(compiled.warnings).toMatchObject([{ code: 'PROMPT_SOFT_LENGTH', angle: 'back' }]);
  });

  it('只在明确更新证据时写入六类与一致性参考样例', async () => {
    const result = Object.fromEntries(combinations.map((outfitType) => [
      outfitType.replace('+', '-') + '-front.txt', compilePrompt(request(outfitType, 'front')).prompt,
    ]));
    result['dress-back-consistency.txt'] = compilePrompt(backWithExtras()).prompt;
    expect(Object.keys(result)).toHaveLength(7);
    if (process.env['UPDATE_EVIDENCE'] !== '1') return;
    const evidence = new URL('../../../evidence/T6/', import.meta.url);
    await mkdir(fileURLToPath(evidence), { recursive: true });
    await Promise.all(Object.entries(result).map(([name, prompt]) => writeFile(new URL(name, evidence), prompt + '\n', 'utf8')));
  });
});
