import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTPUT_SIZE, LIMITS, emptySlot } from '@shared/constants';
import type { Asset, Project, ViewSlot } from '@shared/types';
import { createEmptyProject } from '../../src/main/store/factory';
import { aspectMismatchWarning, referenceResolutionWarning } from '@shared/rules';
import { readiness } from '../../src/main/store/readiness';
import { checkDescription } from '../../src/renderer/src/features/prompt/descriptionGuide';
import { GENERIC, STRUCTURED } from './T6b-descriptionSamples';

describe('服装描述分节检查', () => {
  it('空白描述使用填写提示', () => {
    expect(checkDescription('dress', ' \n\t')).toEqual({ short: false, missing: [] });
  });

  it('按品类识别中英文节名和结构同义词', () => {
    expect(checkDescription('top', '立领，暗拉链，无袖，衣长至腰线，刺绣，棉面料。')).toEqual({ short: true, missing: [] });
    expect(checkDescription('pants', 'WaIstBanD & CLoSuReS: side. LEGS: tapered. TRIMS: none. FABRIC: twill.').missing).toEqual([]);
    expect(checkDescription('skirt', 'A side zipper, flared hem and embroidery in cotton.').missing).toEqual([]);
    expect(checkDescription('dress', '领口与开口：钥匙孔。袖：泡泡袖。衣身：束腰。裙身：多层。面料：雪纺。').missing)
      .toEqual(['闭合件', '饰件']);
  });

  it('检测完整英文词，蕾丝面料不会误算为系带', () => {
    expect(checkDescription('top', 'keyhole cut-out, lace sleeves, fitted panel and ribbon').missing).toEqual(['闭合件']);
    expect(checkDescription('top', 'collar, lace-up, short sleeves, fitted panel and ribbon in cotton').missing).toEqual([]);
    expect(checkDescription('top', 'collar, buttonwood tonal print, sleeves, fitted panel and cotton').missing).toEqual(['闭合件']);
  });

  it('严格低于 200 英文等效字符才提醒', () => {
    expect(checkDescription('top', 'x'.repeat(199)).short).toBe(true);
    expect(checkDescription('top', 'x'.repeat(200)).short).toBe(false);
    expect(checkDescription('top', '衣'.repeat(48)).short).toBe(true);
    expect(checkDescription('top', '衣'.repeat(49)).short).toBe(false);
    expect(checkDescription('top', '衣'.repeat(10) + 'x'.repeat(159)).short).toBe(false);
  });

  it('P0-3 的通用描述只缺闭合件，结构化描述通过', () => {
    expect(checkDescription('dress', GENERIC)).toEqual({ short: false, missing: ['闭合件'] });
    expect(checkDescription('dress', STRUCTURED)).toEqual({ short: false, missing: [] });
  });
});

function fixture(): Project {
  return createEmptyProject({ name: '画质测试', outfitType: 'dress' }, 'quality', '2026-11-15T00:00:00.000Z');
}

function picture(project: Project, index: string, width: number, height: number): ViewSlot & { assetId: string } {
  const id = index.repeat(64);
  const asset: Asset = {
    id, width, height, bytes: 10, file: 'assets/' + id + '.png', mime: 'image/png',
    origin: { type: 'import', fileName: 'sample.png' }, createdAt: project.createdAt,
  };
  project.assets[id] = asset;
  return { ...emptySlot(), assetId: asset.id, source: 'original' };
}

describe('参考清晰度', () => {
  it('按参考用途应用短边和长边阈值', () => {
    const size = { width: 800, height: 900 };
    const warning = referenceResolutionWarning(size, '服装正面', 'garment');
    expect(warning).toContain('800×900');
    expect(warning).toContain('面料和花纹还原');
    expect(warning).toContain('≥' + LIMITS.garmentRecommendedLongEdge + ' 像素');
    expect(referenceResolutionWarning(size, '模特正面', 'model')).toBeUndefined();
    expect(referenceResolutionWarning(size, '待分配素材', 'unassigned')).toBeUndefined();
    expect(referenceResolutionWarning({ width: 1200, height: 1600 }, '服装正面', 'garment')).toBeUndefined();
    expect(referenceResolutionWarning({ width: 768, height: 1000 }, '服装正面', 'garment')).toBeUndefined();
    expect(referenceResolutionWarning({ width: 1600, height: 767 }, '服装正面', 'garment')).toBeDefined();
  });

  it('用途未确定的低清图片提示服装推荐长边', () => {
    expect(referenceResolutionWarning({ width: 475, height: 605 }, '正面.jpg', 'unassigned'))
      .toContain('用作服装参考时建议长边 ≥' + LIMITS.garmentRecommendedLongEdge + ' 像素');
  });

  it('就绪检查覆盖视角图、辅助和特写，低清仍可生成', () => {
    const project = fixture();
    project.output.width = 0;
    project.output.height = 0;
    project.model.views.front = picture(project, 'a', 800, 900);
    const garment = project.garments[0];
    garment.views.front = picture(project, 'b', 800, 900);
    garment.aux = [{ id: 'aux', label: '平铺', useIn: ['front'], mirrored: false, assetId: picture(project, 'c', 800, 900).assetId }];
    garment.details = [{ id: 'detail', label: '领口特写', useIn: ['front'], assetId: picture(project, 'd', 800, 900).assetId }];
    const front = readiness(project).angles.front;
    expect(front.ready).toBe(true);
    expect(front.warnings.map(({ code }) => code)).toEqual(['LOW_RES_REF']);
    expect(front.warnings[0].message).toContain('连衣裙（服装 A）正面（800×900）');
    expect(front.warnings[0].message).toContain('平铺（800×900）');
    expect(front.warnings[0].message).toContain('领口特写（800×900）');
    expect(front.warnings[0].message).not.toContain('模特正面');
  });
});

describe('模特底图与出片比例', () => {
  it('3:5 对 3:4 提醒，说明后果与恢复动作', () => {
    const message = aspectMismatchWarning({ width: 917, height: 1536 }, DEFAULT_OUTPUT_SIZE);
    expect(message).toContain('917×1536（约 3:5）');
    expect(message).toContain('1344×1792（3:4）');
    expect(message).toContain('补背景或裁边');
    expect(message).toContain('拉伸、压扁或裁掉脚');
    expect(message).toContain('跟随模特底图');
  });

  it.each([
    { width: 1344, height: 1792 },
    { width: 3024, height: 4032 },
  ])('%j 与标准出片比例一致', (size) => {
    expect(aspectMismatchWarning(size, DEFAULT_OUTPUT_SIZE)).toBeUndefined();
  });

  it('允许 3% 容差并支持常用比例外的小数表示', () => {
    const square = { width: 100, height: 100 };
    expect(aspectMismatchWarning({ width: 103, height: 100 }, square)).toBeUndefined();
    expect(aspectMismatchWarning({ width: 104, height: 100 }, square)).toContain('约 1.04:1');
    expect(aspectMismatchWarning({ width: 103, height: 100 }, { width: 0, height: 100 })).toBeUndefined();
    expect(aspectMismatchWarning({ width: 103, height: 100 }, { width: 0, height: 0 })).toBeUndefined();
  });

  it('只提醒启用且比例不同的角度，仍可生成', () => {
    const project = fixture();
    project.model.views.front = picture(project, 'a', 917, 1536);
    project.model.views.side = picture(project, 'b', 1344, 1792);
    project.model.views.back = picture(project, 'c', 3024, 4032);
    project.garments[0].views.front = picture(project, 'd', 1200, 1600);
    const result = readiness(project);
    expect(result.angles.front.ready).toBe(true);
    expect(result.angles.front.warnings).toEqual([expect.objectContaining({
      code: 'ASPECT_MISMATCH', angle: 'front', message: expect.stringMatching(/^正面：模特底图/),
    })]);
    expect(result.angles.side.warnings).toEqual([]);
    expect(result.angles.back.warnings).toEqual([]);
  });

  it('禁用角度、待确认补图及缺底图沿用阻塞条目', () => {
    const project = fixture();
    const slot = picture(project, 'a', 917, 1536);
    project.model.views.front = { ...slot, source: 'ai_fill', fillApproved: false };
    project.model.views.side = { ...slot };
    project.angles.side.enabled = false;
    for (const item of Object.values(readiness(project).angles)) {
      expect(item.warnings).toEqual([]);
    }
    project.model.views.front.fillApproved = true;
    expect(readiness(project).angles.front.warnings.map(({ code }) => code)).toContain('ASPECT_MISMATCH');
  });
});
