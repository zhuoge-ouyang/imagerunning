import { describe, expect, it } from 'vitest';
import { emptySlot } from '@shared/constants';
import type { Asset, Project } from '@shared/types';
import { createEmptyProject } from '../../src/main/store/factory';
import { orderedSlots, placeAssets, referenceCommand } from '../../src/renderer/src/features/assets/placement';

const now = '2026-11-15T06:00:00.000Z';
function project(outfitType: Project['outfitType'] = 'top') {
  return createEmptyProject({ name: '素材排布', outfitType }, 'project', now);
}
function assets(count: number): Asset[] {
  return Array.from({ length: count }, (_, index) => {
    const id = index.toString(16).padStart(64, '0');
    return { id, file: `assets/${id}.png`, mime: 'image/png', width: 800, height: 900, bytes: 500,
      origin: { type: 'import', fileName: `photo-${index}.png` }, createdAt: now };
  });
}

describe('T2b 素材排布', () => {
  it('双件任务按模特、服装 A、服装 B 的正侧背填槽，剩余加入辅助参考', () => {
    const work = project('top+pants');
    const images = assets(10);
    const commands = placeAssets(work, images);
    expect(commands.slice(0, 9)).toEqual(orderedSlots(work).map(({ target, angle }, index) =>
      ({ type: 'assignSlot', target, angle, assetId: images[index]!.id })));
    expect(commands[9]).toEqual(referenceCommand('aux', 'g1', images[9]!));
  });

  it('自动填空保留已分配图片和文字描述', () => {
    const work = project();
    work.model.views.front = { ...emptySlot(), source: 'original', assetId: 'prior' };
    work.garments[0]!.views.side = { ...emptySlot(), source: 'text_only', textDescription: '侧缝' };
    const commands = placeAssets(work, assets(6));
    expect(commands.map((command) => command.type === 'assignSlot'
      ? [command.target.type, command.angle] : command.type))
      .toEqual([['model', 'side'], ['model', 'back'], ['garment', 'front'], ['garment', 'back'], 'addAux', 'addAux']);
  });

  it('指定槽位优先替换，后续图片仍按顺序填空', () => {
    const work = project();
    const modelBack = orderedSlots(work).find(({ key }) => key === 'model:view:back')!;
    const [first, second] = assets(2);
    expect(placeAssets(work, [first!, second!], modelBack)).toEqual([
      { type: 'assignSlot', target: { type: 'model' }, angle: 'back', assetId: first!.id },
      { type: 'assignSlot', target: { type: 'model' }, angle: 'front', assetId: second!.id },
    ]);
  });

  it('按服装行导入时不挤占其他行，特写遵循 D14 的默认不参与约定', () => {
    const work = project('top+pants');
    const row = { type: 'garment', garmentId: 'g2' } as const;
    const images = assets(4);
    expect(placeAssets(work, images, undefined, row)).toEqual([
      ...(['front', 'side', 'back'] as const).map((angle, index) =>
        ({ type: 'assignSlot', target: row, angle, assetId: images[index]!.id })),
      referenceCommand('aux', 'g2', images[3]!),
    ]);
    expect(referenceCommand('detail', 'g2', images[0]!)).toMatchObject({ type: 'addDetail', useIn: [] });
  });
});
