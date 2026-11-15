import { describe, expect, it } from 'vitest';
import { emptySlot } from '@shared/constants';
import type { Garment } from '@shared/types';
import { garmentInstructions, parseSuggestion } from '../../src/main/optimizer/prompts';
import { garmentImageReferences } from '../../src/main/optimizer/references';

describe('T10c 分节描述和上传确认', () => {
  it.each([
    ['dress', 'describe', [
      'Neckline & openings', 'Closures', 'Sleeves', 'Bodice', 'Skirt', 'Trims', 'Fabric',
    ]],
    ['pants', 'refine', ['Waistband & closures', 'Legs', 'Trims', 'Fabric']],
  ] as const)('将 %s 分节按顺序写入 %s 指令', (category, action, labels) => {
    const instructions = garmentInstructions(category, action);
    const sections = instructions.split('\n').filter((line) => line.includes(' / '));
    expect(sections.map((line) => line.split(' / ')[0])).toEqual(labels);
    for (const line of sections) expect(line).toMatch(/ \/ [^：]+：.+/);
    expect(instructions).toContain('第一行用已有信息概括品类、主色、长度和廓形');
    expect(instructions).toContain('开口、镂空、钥匙孔明确描述为露空及其边界');
    expect(instructions).toContain('只在背面或侧面可见的细节注明视角');
    if (category === 'dress') {
      expect(sections[0]).toContain('领口与开口：领型和领高');
    } else {
      expect(sections[0]).toContain('腰头与闭合件：腰头高低和宽度');
      expect(instructions).toContain('原文没提到的细节和分节直接省略');
    }
  });

  it('保留两种语言的分节换行', () => {
    const text = 'Blue silk dress.\nNeckline & openings: front keyhole.\nFabric: silk.';
    const summaryZh = '蓝色连衣裙。\n领口与开口：前中钥匙孔。\n面料：丝绸。';
    expect(parseSuggestion(JSON.stringify({ description_en: text, summary_zh: summaryZh }), 'synthetic-only'))
      .toEqual({ text, summaryZh });
  });

  it('上传确认按实际请求的视角、辅助图和特写计数', () => {
    const garment: Garment = {
      id: 'g1', role: 'single', category: 'dress', name: '', description: '',
      views: {
        front: { ...emptySlot(), source: 'original', assetId: 'front' },
        side: { ...emptySlot(), source: 'ai_fill', assetId: 'unapproved' },
        back: { ...emptySlot(), source: 'ai_fill', assetId: 'approved', fillApproved: true },
      },
      aux: [{ id: 'aux', assetId: 'aux-pic', label: '平铺', useIn: ['side'], mirrored: true }],
      details: [{ id: 'detail', assetId: 'detail-pic', label: '领口', useIn: ['back'] }],
    };
    expect(garmentImageReferences(garment).map(({ label }) => label)).toEqual(['正面', '背面', '辅助参考：平铺', '特写：领口']);
  });
});
