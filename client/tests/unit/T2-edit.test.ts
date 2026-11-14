import { beforeEach, describe, expect, it } from 'vitest';
import { emptySlot, refKey } from '@shared/constants';
import type { EditCommand } from '@shared/ipc';
import type { Asset, Project, Result } from '@shared/types';
import { applyEditCommand } from '../../src/main/store/edit';
import { createEmptyProject } from '../../src/main/store/factory';

const now = '2026-11-14T00:00:00.000Z';
const assetId = 'a'.repeat(64);
const model = { type: 'model' } as const;
const garment = { type: 'garment', garmentId: 'g1' } as const;
let project: Project;

function edit(command: EditCommand): void {
  applyEditCommand(project, command);
}

beforeEach(() => {
  project = createEmptyProject({ name: '工作台', outfitType: 'top+pants' }, 'project', now);
  const asset: Asset = {
    id: assetId, file: `assets/${assetId}.png`, mime: 'image/png', width: 800, height: 1200, bytes: 2000,
    origin: { type: 'import', fileName: 'model.png' }, createdAt: now,
  };
  project.assets[assetId] = asset;
});

describe('T2 编辑命令', () => {
  it('按服装 id 切换品类，保留 g1 并移除 g2 参考调整', () => {
    edit({ type: 'assignSlot', target: garment, angle: 'side', assetId });
    edit({ type: 'assignSlot', target: { ...garment, garmentId: 'g2' }, angle: 'front', assetId });
    edit({ type: 'setGarmentInfo', garmentId: 'g1', name: '蓝衫', description: 'cotton shirt' });
    edit({ type: 'setRefOverrides', angle: 'back', overrides: [
      { op: 'include', key: refKey.garmentView('g2', 'side') },
      { op: 'include', key: refKey.garmentView('g1', 'side') },
    ] });
    edit({ type: 'setOutfitType', outfitType: 'top+skirt' });
    expect(project.garments[1]).toMatchObject({ category: 'skirt', views: { front: { assetId } } });
    edit({ type: 'setOutfitType', outfitType: 'dress' });
    expect(project.garments).toHaveLength(1);
    expect(project.garments[0]).toMatchObject({
      id: 'g1', role: 'single', category: 'dress', name: '蓝衫', description: 'cotton shirt',
      views: { side: { assetId } },
    });
    expect(project.prompt.fittingTemplateId).toBe('fitting/dress@1');
    expect(project.angles.back.refOverrides).toEqual([{ op: 'include', key: refKey.garmentView('g1', 'side') }]);
    expect(project.assets[assetId]).toBeDefined();
    edit({ type: 'setPrompt', fittingTemplateId: 'custom' });
    edit({ type: 'setOutfitType', outfitType: 'top+pants' });
    expect(project.garments[1]!.views.front).toEqual(emptySlot());
    expect(project.prompt.fittingTemplateId).toBe('custom');
  });

  it('编辑模特、槽位选项、侧背文字描述和清空', () => {
    edit({ type: 'setModelInfo', name: '模特甲', wearing: 'tank top' });
    expect(project.model).toMatchObject({ name: '模特甲', wearing: 'tank top' });
    edit({ type: 'assignSlot', target: garment, angle: 'side', assetId });
    edit({ type: 'setSlotOptions', target: garment, angle: 'side', mirrored: true, facing: 'left' });
    expect(project.garments[0]!.views.side).toMatchObject({ mirrored: true, facing: 'left' });
    edit({ type: 'setSlotTextOnly', garmentId: 'g1', angle: 'side', text: 'side seams' });
    expect(project.garments[0]!.views.side).toEqual({
      ...emptySlot(), source: 'text_only', textDescription: 'side seams', facing: 'left',
    });
    edit({ type: 'assignSlot', target: garment, angle: 'side', assetId });
    expect(project.garments[0]!.views.side).toMatchObject({ source: 'original', assetId, textDescription: '' });
    edit({ type: 'clearSlot', target: garment, angle: 'side' });
    expect(project.garments[0]!.views.side).toEqual(emptySlot());
  });

  it('新增、修改与移除辅助参考和特写，引用顺序稳定', () => {
    edit({ type: 'addAux', garmentId: 'g1', assetId, label: '挂拍', useIn: ['front', 'back'] });
    edit({ type: 'addDetail', garmentId: 'g1', assetId, label: '纽扣', useIn: ['side'] });
    const g1 = project.garments[0]!;
    const auxId = g1.aux[0]!.id;
    const detailId = g1.details[0]!.id;
    edit({ type: 'updateAux', garmentId: 'g1', auxId, label: '斜侧', useIn: ['back', 'back'], mirrored: true });
    edit({ type: 'updateDetail', garmentId: 'g1', detailId, label: '暗扣', useIn: ['front'] });
    expect(g1.aux).toEqual([{ id: auxId, assetId, label: '斜侧', useIn: ['back'], mirrored: true }]);
    expect(g1.details).toEqual([{ id: detailId, assetId, label: '暗扣', useIn: ['front'] }]);
    const overrides = [
      { op: 'exclude', key: refKey.garmentDetail('g1', detailId) },
      { op: 'include', key: refKey.garmentAux('g1', auxId) },
      { op: 'include', key: refKey.garmentDetail('g1', detailId) },
    ] satisfies Project['angles']['front']['refOverrides'];
    edit({ type: 'setRefOverrides', angle: 'front', overrides });
    expect(project.angles.front.refOverrides).toEqual(overrides);
    edit({ type: 'removeAux', garmentId: 'g1', auxId });
    edit({ type: 'removeDetail', garmentId: 'g1', detailId });
    expect(g1.aux).toEqual([]);
    expect(g1.details).toEqual([]);
    expect(project.angles.front.refOverrides).toEqual([]);
    expect(project.assets[assetId]).toBeDefined();
  });

  it('编辑提示词、输出与角度，已通过的结果被改选后回到待审核', () => {
    edit({
      type: 'setPrompt', common: 'keep lighting', perAngle: { front: 'collar' },
      fixTags: { back: ['edge'] }, outputPresetId: 'studio',
    });
    edit({ type: 'setOutput', patch: { width: 1280, height: 0, candidates: 3, seedMode: 'random', seed: 2 } });
    edit({ type: 'setAngleEnabled', angle: 'back', enabled: false });
    expect(project.prompt).toMatchObject({
      common: 'keep lighting', perAngle: { front: 'collar' }, fixTags: { back: ['edge'] }, outputPresetId: 'studio',
    });
    expect(project.output).toEqual({ width: 1280, height: 0, candidates: 3, seedMode: 'random', seed: 2 });
    expect(project.angles.back.enabled).toBe(false);
    const result: Result = {
      id: 'r1', jobId: 'job', kind: 'fitting', angle: 'front', target: null, assetId,
      seed: 2, candidateIndex: 0, hashes: { refs: '', prompt: '', settings: '' }, inferred: false,
      durationMs: 0, createdAt: now,
    };
    project.results = { r1: result, r2: { ...result, id: 'r2' } };
    edit({ type: 'selectResult', angle: 'front', resultId: 'r1' });
    expect(project.angles.front.review).toBe('pending');
    edit({ type: 'setReview', angle: 'front', review: 'needs_fix', note: '修衣领', checklist: { garment: false } });
    expect(project.angles.front).toMatchObject({ review: 'needs_fix', reviewNote: '修衣领', checklist: { garment: false } });
    edit({ type: 'setReview', angle: 'front', review: 'approved', note: '', checklist: { garment: true } });
    edit({ type: 'selectResult', angle: 'front', resultId: 'r1' });
    expect(project.angles.front.review).toBe('approved');
    edit({ type: 'selectResult', angle: 'front', resultId: 'r2' });
    expect(project.angles.front).toMatchObject({ review: 'pending', selectedResultId: 'r2' });
    expect(() => edit({ type: 'selectResult', angle: 'side', resultId: 'r1' }))
      .toThrow(expect.objectContaining({ appError: expect.objectContaining({ code: 'INVALID_COMMAND' }) }));
  });

  it.each([
    { type: 'setOutfitType', outfitType: 'other' },
    { type: 'setSlotTextOnly', garmentId: 'g1', angle: 'front', text: 'no' },
    { type: 'addAux', garmentId: 'g1', assetId, label: '', useIn: ['detail'] },
    { type: 'addDetail', garmentId: 'g1', assetId: '__proto__', label: '', useIn: [] },
    { type: 'updateAux', garmentId: 'g1', auxId: 'missing' },
    { type: 'updateDetail', garmentId: 'g1', detailId: 'missing' },
    { type: 'removeAux', garmentId: 'g1', auxId: 'missing' },
    { type: 'removeDetail', garmentId: 'g1', detailId: 'missing' },
    { type: 'setRefOverrides', angle: 'front', overrides: [{ op: 'exclude', key: refKey.modelView('front') }] },
    { type: 'setRefOverrides', angle: 'front', overrides: [{ op: 'include', key: 'unknown' }] },
    { type: 'setReview', angle: 'side', review: 'approved' },
    { type: 'setOutput', patch: { candidates: 0 } },
  ])('拒绝无效命令 $type 并给出原因', (command) => {
    expect(() => edit(command as EditCommand)).toThrow(expect.objectContaining({
      appError: expect.objectContaining({ code: 'INVALID_COMMAND', detail: expect.any(String) }),
    }));
  });

  it.each(['approveFill', 'rejectFill'] as const)('%s 归 M2', (type) => {
    expect(() => edit({ type, target: model, angle: 'front', resultId: 'missing' })).toThrow(expect.objectContaining({
      appError: expect.objectContaining({ code: 'NOT_IMPLEMENTED', detail: expect.stringContaining('M2') }),
    }));
  });
});
