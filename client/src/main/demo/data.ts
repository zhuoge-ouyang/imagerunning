/**
 * 演示模式的样例任务（T0 第 3 段）
 *
 * 全部通过 store 的 create / importBytes / saveGeneratedAsset / mutate 构建，
 * 所以素材都有真实的 sha256 与宽高。图片来自 client/resources/demo（scripts/make-demo-assets.mjs 生成）。
 *
 * - 任务 1「白蓝连衣裙（演示）」：正面、侧面各有一次已完成的生成与待审核结果；侧面用到 AI 补图；背面未补齐。
 * - 任务 2「丝绒上衣 + 牛仔短裤（演示）」：模特三视角齐全，两件服装只有正面，没有结果。
 *
 * 先建任务 2、后建任务 1：列表按更新时间倒序，任务 1 排在最前。
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ulid } from 'ulid';
import { DEFAULT_MODEL_CONFIG, emptySlot, refKey } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type {
  Angle,
  Asset,
  GarmentId,
  Id,
  Job,
  JobInput,
  JobSpec,
  PromptParts,
  RefRole,
  Result,
  SpecHashes,
  ViewSlot,
} from '@shared/types';
import type { MemoryProjectStore } from '../store/memory';

export const DEMO_PROJECT_NAMES = {
  dress: '白蓝连衣裙（演示）',
  topPants: '丝绒上衣 + 牛仔短裤（演示）',
} as const;

const MODEL_WEARING = 'white tank top and black shorts';
const DRESS_NAME = '白蓝束腰连衣裙';
const DRESS_DESCRIPTION =
  'blue-and-white short dress: white high-neck floral lace upper panel with long fitted lace sleeves and rounded puff shoulders, ice-blue and white corset bodice with powder-blue boning, layered white ruffle skirt with lobed hem, powder-blue bows and long ribbon tails at the hips';
const DEMO_SEED = 5942031;
const DEMO_WORKFLOW_ID = 'fitting.h3@1';
const DEMO_WIDTH = 768;
const DEMO_HEIGHT = 1280;
const DEMO_DURATION_MS = 41_000;

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function readDemoFile(demoDir: string, file: string): Promise<Buffer> {
  try {
    return await readFile(join(demoDir, file));
  } catch (err) {
    throw new StudioError(makeError('ASSET_READ_FAILED', `演示图片 ${file}：${describe(err)}`));
  }
}

async function importDemo(store: MemoryProjectStore, projectId: Id, demoDir: string, file: string): Promise<Asset> {
  const { assets } = await store.importBytes(projectId, await readDemoFile(demoDir, file), file);
  const asset = assets[0];
  if (!asset) throw new StudioError(makeError('ASSET_READ_FAILED', `演示图片 ${file} 导入后没有素材`));
  return asset;
}

function original(asset: Asset, patch: Partial<ViewSlot> = {}): ViewSlot {
  return { ...emptySlot(), source: 'original', assetId: asset.id, ...patch };
}

/** 补图作业属于 M2，演示数据没有对应的补图结果，所以 fillResultId 为 null */
function aiFill(asset: Asset, approved: boolean, patch: Partial<ViewSlot> = {}): ViewSlot {
  return { ...emptySlot(), source: 'ai_fill', assetId: asset.id, fillResultId: null, fillApproved: approved, ...patch };
}

function input(
  picture: number,
  key: string,
  asset: Asset,
  role: RefRole,
  garmentId: GarmentId | null,
  label: string,
): JobInput {
  return { picture, key, assetId: asset.id, role, garmentId, mirrored: false, label };
}

/** 64 位十六进制的假哈希（演示用，不是真实的规格哈希） */
function fakeHash(label: string): string {
  return createHash('sha256').update(`garment-studio-demo:${label}`).digest('hex');
}

interface DemoFitting {
  angle: Angle;
  inputs: JobInput[];
  angleSentence: string;
  inferred: boolean;
  resultFile: string;
  minutesAgo: number;
}

/** 一次已完成的试穿：结果图经 saveGeneratedAsset 入库，返回作业与结果（由调用方写进任务） */
async function makeDoneFitting(
  store: MemoryProjectStore,
  projectId: Id,
  demoDir: string,
  fitting: DemoFitting,
): Promise<{ job: Job; result: Result }> {
  const jobId = ulid();
  const resultId = ulid();
  const asset = await store.saveGeneratedAsset(projectId, await readDemoFile(demoDir, fitting.resultFile), {
    type: 'generated',
    jobId,
    resultId,
  });
  const parts: PromptParts = {
    template: `Replace the ${MODEL_WEARING} worn by the woman in Picture 1 with the dress shown in Picture 2. Keep her face, hairstyle, body shape and pose unchanged.`,
    garment: DRESS_DESCRIPTION,
    common: '',
    angle: fitting.angleSentence,
    output: 'Keep the original background and lighting.',
    fixes: '',
  };
  const prompt = [parts.template, parts.garment, parts.angle, parts.output].join('\n\n');
  const hashes: SpecHashes = {
    refs: fakeHash(`${fitting.angle}:refs`),
    prompt: fakeHash(`${fitting.angle}:prompt`),
    settings: fakeHash('settings'),
  };
  const spec: JobSpec = {
    kind: 'fitting',
    angle: fitting.angle,
    target: null,
    inputs: fitting.inputs,
    prompt,
    promptParts: parts,
    width: DEMO_WIDTH,
    height: DEMO_HEIGHT,
    seeds: [DEMO_SEED],
    workflowId: DEMO_WORKFLOW_ID,
    model: { ...DEFAULT_MODEL_CONFIG },
    hashes,
    inferred: fitting.inferred,
  };
  const created = Date.now() - fitting.minutesAgo * 60_000;
  const startedAt = new Date(created + 2_000).toISOString();
  const finishedAt = new Date(created + 2_000 + DEMO_DURATION_MS).toISOString();
  const job: Job = {
    id: jobId,
    projectId,
    spec,
    status: 'done',
    createdAt: new Date(created).toISOString(),
    startedAt,
    finishedAt,
    progress: null,
    comfyPromptIds: [randomUUID()],
    resultIds: [resultId],
    error: null,
  };
  const result: Result = {
    id: resultId,
    jobId,
    kind: 'fitting',
    angle: fitting.angle,
    target: null,
    assetId: asset.id,
    seed: DEMO_SEED,
    candidateIndex: 0,
    hashes,
    inferred: fitting.inferred,
    durationMs: DEMO_DURATION_MS,
    createdAt: finishedAt,
  };
  return { job, result };
}

async function seedDressProject(store: MemoryProjectStore, demoDir: string): Promise<void> {
  const { id } = await store.create({ name: DEMO_PROJECT_NAMES.dress, outfitType: 'dress' });
  const modelFront = await importDemo(store, id, demoDir, 'model-front.jpg');
  const modelSide = await importDemo(store, id, demoDir, 'model-side.jpg');
  const dressFront = await importDemo(store, id, demoDir, 'dress-front.jpg');
  const dressSide = await importDemo(store, id, demoDir, 'dress-side.jpg');
  const pendant = await importDemo(store, id, demoDir, 'detail-pendant.jpg');
  const lace = await importDemo(store, id, demoDir, 'detail-lace.jpg');

  const garmentFront = input(2, refKey.garmentView('g1', 'front'), dressFront, 'garment_view', 'g1', `${DRESS_NAME}正面`);
  const front = await makeDoneFitting(store, id, demoDir, {
    angle: 'front',
    inputs: [input(1, refKey.modelView('front'), modelFront, 'model_base', null, '模特正面'), garmentFront],
    angleSentence: 'Front view, full body, facing the camera.',
    inferred: false,
    resultFile: 'result-front.jpg',
    minutesAgo: 30,
  });
  // 侧面：模特侧面是已确认的 AI 补图（含推断）；服装侧面补图未确认，所以 Picture 2 用服装正面
  const side = await makeDoneFitting(store, id, demoDir, {
    angle: 'side',
    inputs: [input(1, refKey.modelView('side'), modelSide, 'model_base', null, '模特侧面（AI 补图）'), garmentFront],
    angleSentence: 'Side view, full body, facing right.',
    inferred: true,
    resultFile: 'result-side.jpg',
    minutesAgo: 20,
  });

  await store.mutate(
    id,
    (draft) => {
      draft.model.wearing = MODEL_WEARING;
      draft.model.views.front = original(modelFront);
      draft.model.views.side = aiFill(modelSide, true, { facing: 'right' });
      draft.model.views.back = emptySlot();

      const garment = draft.garments[0];
      if (!garment) throw new Error('连衣裙任务缺少服装 g1');
      garment.name = DRESS_NAME;
      garment.description = DRESS_DESCRIPTION;
      garment.views.front = original(dressFront);
      garment.views.side = aiFill(dressSide, false);
      garment.views.back = emptySlot();
      garment.details = [
        { id: ulid(), assetId: pendant.id, label: '领口吊坠', useIn: ['front'] },
        { id: ulid(), assetId: lace.id, label: '袖口蕾丝', useIn: ['front', 'side'] },
      ];

      // 与样例作业的规格一致：768×1280、每次 1 张候选
      draft.output = { ...draft.output, width: DEMO_WIDTH, height: DEMO_HEIGHT, candidates: 1 };

      for (const { job, result } of [front, side]) {
        draft.jobs[job.id] = job;
        draft.results[result.id] = result;
        const angle = draft.angles[result.angle];
        angle.selectedResultId = result.id;
        angle.review = 'pending';
      }
      draft.angles.back.selectedResultId = null;
      draft.angles.back.review = 'none';
    },
    'demo:seed',
  );
}

async function seedTopPantsProject(store: MemoryProjectStore, demoDir: string): Promise<void> {
  const { id } = await store.create({ name: DEMO_PROJECT_NAMES.topPants, outfitType: 'top+pants' });
  const modelFront = await importDemo(store, id, demoDir, 'model-front.jpg');
  const modelSide = await importDemo(store, id, demoDir, 'model-side.jpg');
  const modelBack = await importDemo(store, id, demoDir, 'model-back.jpg');
  const top = await importDemo(store, id, demoDir, 'top.jpg');
  const shorts = await importDemo(store, id, demoDir, 'shorts.jpg');

  await store.mutate(
    id,
    (draft) => {
      draft.model.wearing = MODEL_WEARING;
      draft.model.views.front = original(modelFront);
      draft.model.views.side = original(modelSide, { facing: 'right' });
      draft.model.views.back = original(modelBack);

      const [upper, lower] = draft.garments;
      if (!upper || !lower) throw new Error('上衣 + 裤装任务缺少服装 g1 / g2');
      upper.name = '蓝色丝绒裹身上衣';
      upper.views.front = original(top);
      lower.name = '牛仔短裤';
      lower.views.front = original(shorts);
    },
    'demo:seed',
  );
}

/** 往（空的）内存存储里写入两个演示任务；demoDir 为 resources/demo */
export async function seedDemoProjects(store: MemoryProjectStore, demoDir: string): Promise<void> {
  await seedTopPantsProject(store, demoDir);
  await seedDressProject(store, demoDir);
}
