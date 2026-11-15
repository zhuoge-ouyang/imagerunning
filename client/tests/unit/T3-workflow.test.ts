import { describe, expect, it } from 'vitest';
import { DEFAULT_MODEL_CONFIG, refKey } from '@shared/constants';
import type { Angle, Project, ViewSlot } from '@shared/types';
import type { ComfyWorkflow } from '../../src/main/comfy/client';
import { createEmptyProject } from '../../src/main/store/factory';
import { allocateReferences, buildSeeds, compileSpec, hashSpec, specWarnings } from '../../src/main/generation/spec';
import { buildWorkflow, uploadFolder } from '../../src/main/generation/workflow';
import front from '../fixtures/trial/dress-front.json';
import side from '../fixtures/trial/dress-side.json';
import back from '../fixtures/trial/dress-back-review.json';

function image(project: Project, n: number): ViewSlot {
  const id = n.toString(16).padStart(64, '0');
  project.assets[id] = {
    id, file: 'assets/' + id + '.png', mime: 'image/png', width: 768, height: 1280, bytes: 12,
    origin: { type: 'import', fileName: '参考.png' }, createdAt: project.createdAt,
  };
  return { source: 'original', assetId: id, fillResultId: null, fillApproved: false, facing: 'unknown', mirrored: false, textDescription: '' };
}

function projectOf(outfitType: Project['outfitType'] = 'dress'): Project {
  const project = createEmptyProject({ name: '试穿', outfitType }, 'project', '2026-11-14T00:00:00.000Z');
  for (const [index, angle] of (['front', 'side', 'back'] as const).entries()) {
    project.model.views[angle] = image(project, index + 1);
    for (const [garmentIndex, garment] of project.garments.entries()) {
      garment.views[angle] = image(project, (garmentIndex + 1) * 10 + index);
    }
  }
  return project;
}

describe('T3 参考分配与哈希', () => {
  it('按角度选择单件服装，并保留侧面正图和背面文字替代规则', () => {
    const project = projectOf();
    const keys = (angle: Angle) => allocateReferences(project, angle).inputs.map((value) => value.key);
    expect(keys('front')).toEqual(['model:view:front', 'garment:g1:view:front']);
    expect(keys('side')).toEqual(['model:view:side', 'garment:g1:view:side', 'garment:g1:view:front']);
    expect(keys('back')).toEqual(['model:view:back', 'garment:g1:view:back']);
    project.garments[0].views.back = {
      ...project.garments[0].views.back, assetId: null, source: 'text_only', textDescription: '后背隐形拉链',
    };
    expect(keys('back')).toEqual(['model:view:back', 'garment:g1:view:front']);
    expect(compileSpec(project, 'back', DEFAULT_MODEL_CONFIG).spec.inferred).toBe(true);
  });

  it('双件服装按件排列，加入辅助和特写后应用覆盖并重新编号', () => {
    const project = projectOf('top+pants');
    const [upper, lower] = project.garments;
    upper.aux.push({ id: 'flat', assetId: image(project, 44).assetId!, label: '平铺', useIn: ['side'], mirrored: true });
    lower.details.push({ id: 'zip', assetId: image(project, 45).assetId!, label: '拉链', useIn: ['front'] });
    const inputs = (angle: Angle) => allocateReferences(project, angle).inputs;
    expect(inputs('side').map(({ key }) => key)).toEqual([
      'model:view:side', 'garment:g1:view:side', 'garment:g1:view:front', 'garment:g2:view:side', 'garment:g2:view:front',
      'garment:g1:aux:flat',
    ]);
    project.angles.side.refOverrides.push(
      { op: 'exclude', key: refKey.modelView('side') },
      { op: 'exclude', key: refKey.garmentView('g1', 'front') },
      { op: 'include', key: refKey.garmentDetail('g2', 'zip') },
      { op: 'include', key: refKey.garmentView('g1', 'front') },
    );
    const overridden = inputs('side');
    expect(overridden.map(({ picture }) => picture)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(overridden[0].role).toBe('model_base');
    expect(overridden[4]).toMatchObject({ role: 'garment_aux', mirrored: true, label: expect.stringContaining('镜像') });
    expect(overridden[5].role).toBe('detail');
    expect(overridden[6].key).toBe('garment:g1:view:front');
  });

  it('只把已通过的正面选中结果作为侧背的最后一张可选参考', () => {
    const project = projectOf();
    const resultAsset = image(project, 50).assetId!;
    const otherAsset = image(project, 51).assetId!;
    const jobSpec = compileSpec(project, 'front', DEFAULT_MODEL_CONFIG).spec;
    project.results.first = {
      id: 'first', jobId: 'j', kind: 'fitting', target: null, angle: 'front', assetId: resultAsset,
      seed: 1, candidateIndex: 0, hashes: jobSpec.hashes, inferred: false, durationMs: 0, createdAt: project.createdAt,
    };
    project.results.second = { ...project.results.first, id: 'second', assetId: otherAsset };
    expect(allocateReferences(project, 'back').inputs).toHaveLength(2);
    const include = { op: 'include', key: refKey.result('front') } as const;
    for (const angle of ['front', 'side', 'back'] as const) project.angles[angle].refOverrides.push(include);
    project.angles.front.selectedResultId = 'first';
    project.angles.front.review = 'pending';
    expect(allocateReferences(project, 'side').inputs).toHaveLength(3);
    project.angles.front.review = 'approved';
    expect(allocateReferences(project, 'front').inputs).toHaveLength(2);
    const before = compileSpec(project, 'back', DEFAULT_MODEL_CONFIG).spec;
    expect(before.inputs.at(-1)).toMatchObject({ picture: 3, assetId: resultAsset, role: 'consistency', label: '正面成片（已通过）' });
    project.angles.front.selectedResultId = 'second';
    expect(compileSpec(project, 'back', DEFAULT_MODEL_CONFIG).spec.hashes.refs).not.toBe(before.hashes.refs);
  });

  it('分项哈希稳定，保留文本原文，可单独检测参考顺序、镜像和设置变化', () => {
    const project = projectOf();
    const { spec } = compileSpec(project, 'side', DEFAULT_MODEL_CONFIG);
    const hashes = hashSpec(spec);
    expect(hashSpec({ ...spec, model: { ...spec.model } })).toEqual(hashes);
    const reordered = [spec.inputs[0], spec.inputs[2], spec.inputs[1]];
    const reorderedHashes = hashSpec({ ...spec, inputs: reordered });
    expect(reorderedHashes.refs).not.toBe(hashes.refs);
    expect(reorderedHashes).toMatchObject({ prompt: hashes.prompt, settings: hashes.settings });
    spec.inputs[1].mirrored = true;
    expect(hashSpec(spec).refs).not.toBe(hashes.refs);
    spec.inputs[1].mirrored = false;
    spec.seeds = [12, 13];
    expect(hashSpec(spec)).toEqual(hashes);
    expect(hashSpec({ ...spec, prompt: spec.prompt + ' ' }).prompt).not.toBe(hashes.prompt);
    expect(hashSpec({ ...spec, width: 768 }).settings).not.toBe(hashes.settings);
    expect(buildSeeds({ ...project.output, seed: 72 }, 3)).toEqual([72, 73, 74]);
    expect(() => buildSeeds({ ...project.output, seed: Number.MAX_SAFE_INTEGER }, 2)).toThrow('参数');
  });

  it('按当前输入提醒参考过多与已变更，不更新审核状态', () => {
    const project = projectOf('top+pants');
    const { spec } = compileSpec(project, 'side', DEFAULT_MODEL_CONFIG);
    project.angles.side.selectedResultId = 'r1';
    project.angles.side.review = 'approved';
    project.results.r1 = {
      id: 'r1', jobId: 'j1', assetId: spec.inputs[0].assetId, kind: 'fitting', angle: 'side', target: null,
      seed: 1, candidateIndex: 0, inferred: false, durationMs: 1, createdAt: project.createdAt,
      hashes: { ...spec.hashes, prompt: '旧提示词' },
    };
    expect(specWarnings(project, spec).map(({ code }) => code)).toEqual(['MANY_REFS', 'STALE_RESULT']);
    expect(project.angles.side.review).toBe('approved');
  });
});

describe('T3 H3 试跑工作流', () => {
  it.each([
    ['front', front], ['side', side], ['back', back],
  ] as const)('%s 生成相同的节点、连线和参数', (angle, trial) => {
    const graph = structuredClone(trial.prompt) as unknown as ComfyWorkflow;
    const project = projectOf();
    project.output.width = 768;
    project.output.height = 1280;
    const { spec } = compileSpec(project, angle, DEFAULT_MODEL_CONFIG);
    const inputNodes = Object.keys(graph).filter((id) => graph[id].class_type === 'LoadImage');
    // Use the trial's original Picture order and prompt. Back-review includes a front reference override.
    spec.inputs = inputNodes.map((id, index) => ({
      picture: index + 1, key: 'trial:' + id, assetId: id.padStart(64, '0'), mirrored: false,
      garmentId: index === 0 ? null : 'g1', role: index === 0 ? 'model_base' : 'garment_view', label: id,
    }));
    spec.prompt = graph['4'].inputs.prompt as string;
    spec.seeds = [5942031];
    const paths = spec.inputs.map((input) => uploadFolder(project.id) + '/' + input.assetId + '.png');
    for (const [index, id] of inputNodes.entries()) graph[id].inputs.image = paths[index];
    graph['8'].inputs.filename_prefix = 'garment-studio/' + project.id + '/job_c1';
    expect(buildWorkflow(project.id, 'job', spec, paths, 0)).toEqual(graph);
  });
});
