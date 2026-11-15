import { describe, expect, it } from 'vitest';
import { ANGLES, ANGLE_LABEL, DEFAULT_MODEL_CONFIG, emptySlot } from '@shared/constants';
import type { Angle, Asset, BlockerCode, Job, JobStatus, Project, ViewSlot } from '@shared/types';
import { createEmptyProject } from '../../src/main/store/factory';
import { readiness } from '../../src/main/store/readiness';

const now = '2026-11-14T00:00:00.000Z';
const assetId = 'a'.repeat(64);
const picture = (): ViewSlot => ({ ...emptySlot(), source: 'original', assetId });
const text = (textDescription: string): ViewSlot => ({ ...emptySlot(), source: 'text_only', textDescription });
const fill = (fillApproved: boolean): ViewSlot => ({ ...picture(), source: 'ai_fill', fillApproved });

function readyProject(outfitType: Project['outfitType'] = 'top'): Project {
  const project = createEmptyProject({ name: '任务', outfitType }, 'project', now);
  const asset: Asset = {
    id: assetId, file: `assets/${assetId}.png`, mime: 'image/png', width: 1024, height: 768, bytes: 99,
    origin: { type: 'import', fileName: 'example.png' }, createdAt: now,
  };
  project.assets[assetId] = asset;
  for (const angle of ANGLES) {
    project.model.views[angle] = picture();
    for (const garment of project.garments) garment.views[angle] = picture();
  }
  return project;
}

function job(status: JobStatus, kind: Job['spec']['kind'] = 'fitting'): Job {
  return {
    id: 'job', projectId: 'project', status, createdAt: now, startedAt: null, finishedAt: null,
    progress: null, comfyPromptIds: [], resultIds: [], error: null,
    spec: {
      kind, angle: 'front', target: kind === 'fitting' ? null : { type: 'model' },
      inputs: [], prompt: '',
      promptParts: { template: '', garment: '', common: '', angle: '', output: '', fixes: '' },
      width: 0, height: 0, seeds: [], workflowId: 'test', model: DEFAULT_MODEL_CONFIG,
      hashes: { refs: '', prompt: '', settings: '' }, inferred: false,
    },
  };
}

describe('T2 槽位就绪检查', () => {
  it.each(['top', 'top+pants'] as const)('%s 的素材齐备时按角度顺序就绪', (outfitType) => {
    const ready = readiness(readyProject(outfitType));
    expect(ready.readyAngles).toEqual(ANGLES);
    expect(ready.angles.side.warnings.map(({ code }) => code)).toEqual(['ASPECT_MISMATCH']);
  });

  const cases: Array<[string, Angle, (project: Project) => void, BlockerCode[]]> = [
    ['缺模特', 'front', (p) => { p.model.views.front = emptySlot(); }, ['MODEL_VIEW_EMPTY']],
    ['模特不能用文字替代', 'back', (p) => { p.model.views.back = text('back'); }, ['MODEL_VIEW_EMPTY']],
    ['缺服装 B', 'side', (p) => { p.garments[1]!.views.side = emptySlot(); }, ['GARMENT_VIEW_EMPTY']],
    ['模特补图待确认', 'side', (p) => { p.model.views.side = fill(false); }, ['MODEL_FILL_UNAPPROVED']],
    ['服装补图待确认', 'back', (p) => { p.garments[0]!.views.back = fill(false); }, ['GARMENT_FILL_UNAPPROVED']],
    ['空白文字', 'side', (p) => { p.garments[0]!.views.side = text('  '); }, ['GARMENT_TEXT_EMPTY']],
    ['正面不能用文字替代', 'front', (p) => { p.garments[0]!.views.front = text('front'); }, ['GARMENT_FRONT_REQUIRED']],
    ['侧面文字需要已确认的正面', 'side', (p) => {
      p.garments[0]!.views.side = text('side');
      p.garments[0]!.views.front = fill(false);
    }, ['GARMENT_FRONT_REQUIRED']],
    ['背面文字需要存在的正面素材', 'back', (p) => {
      p.garments[0]!.views.back = text('back');
      p.garments[0]!.views.front.assetId = 'b'.repeat(64);
    }, ['GARMENT_FRONT_REQUIRED']],
    ['背面文字有可用正面', 'back', (p) => { p.garments[0]!.views.back = text('back'); }, []],
    ['关闭角度优先于缺图', 'front', (p) => {
      p.angles.front.enabled = false;
      p.model.views.front = emptySlot();
    }, ['ANGLE_DISABLED']],
    ['同角度排队', 'front', (p) => { p.jobs.job = job('queued'); }, ['JOB_ACTIVE']],
    ['同角度准备', 'front', (p) => { p.jobs.job = job('preparing'); }, ['JOB_ACTIVE']],
    ['同角度运行', 'front', (p) => { p.jobs.job = job('running'); }, ['JOB_ACTIVE']],
    ['他角度运行', 'back', (p) => { p.jobs.job = job('running'); }, []],
    ['补图作业', 'front', (p) => { p.jobs.job = job('running', 'model_fill'); }, []],
    ['已完成的作业', 'front', (p) => { p.jobs.job = job('done'); }, []],
  ];

  it.each(cases)('%s', (_name, angle, change, expected) => {
    const project = readyProject('top+pants');
    change(project);
    const result = readiness(project);
    expect(result.angles[angle].blockers.map(({ code }) => code)).toEqual(expected);
    expect(result.readyAngles.includes(angle)).toBe(!expected.length);
    for (const blocker of result.angles[angle].blockers) {
      expect(blocker.message).toMatch(new RegExp(`^${ANGLE_LABEL[angle]}：`));
      expect(blocker.angle).toBe(angle);
      if (blocker.code === 'GARMENT_VIEW_EMPTY') expect(blocker.garmentId).toBe('g2');
    }
  });

  it('提示低清、已确认补图、文字与服装镜像，不阻塞', () => {
    const project = readyProject();
    const low = { ...project.assets[assetId]!, id: 'b'.repeat(64), height: 767 };
    project.assets[low.id] = low;
    project.model.views.side = fill(true);
    const garment = project.garments[0]!;
    garment.views.side = text('side seams');
    garment.views.front.mirrored = true;
    garment.aux = [{ id: 'aux', label: '平铺', assetId: low.id, useIn: ['side'], mirrored: true }];
    garment.details = [{ id: 'detail', label: '纽扣', assetId: low.id, useIn: ['back'] }];
    const result = readiness(project);
    expect(result.readyAngles).toEqual(ANGLES);
    expect(result.angles.side.warnings.map(({ code }) => code))
      .toEqual(['LOW_RES_REF', 'INFERRED_INPUT', 'MIRROR_ASYMMETRIC', 'ASPECT_MISMATCH']);
    expect(result.angles.back.warnings.map(({ code }) => code)).toEqual(['LOW_RES_REF', 'ASPECT_MISMATCH']);
    expect(result.angles.front.warnings.map(({ code }) => code)).toEqual(['MIRROR_ASYMMETRIC', 'ASPECT_MISMATCH']);
  });
});
