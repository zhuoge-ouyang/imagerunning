/**
 * 演示模式后端（T0 第 3 段）
 *
 * 以 createRealBackend() 为基础：程序信息、设置、任务、编辑、素材照常走 getStore()（演示模式下是内存存储）。
 * 生成、ComfyUI、显存、模板、云端优化改为本地模拟，不连接任何外部服务，供 T1 开发界面使用；
 * 导出仍由 T7 实现。
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ulid } from 'ulid';
import { ANGLE_LABEL, ANGLES, DEFAULT_MODEL_CONFIG, LIMITS, refKey } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { OptimizerSuggestion } from '@shared/ipc';
import type {
  Angle,
  CloudMachineStatus,
  ConnectionReport,
  Garment,
  GarmentCategory,
  GarmentId,
  GpuDevice,
  GpuOccupant,
  GpuScan,
  Id,
  Job,
  JobInput,
  JobPhase,
  JobProgress,
  JobSpec,
  Project,
  QueueItem,
  QueueSnapshot,
  Readiness,
  Result,
  Sha256,
  VideoJob,
  ViewSlot,
} from '@shared/types';
import { createRealBackend, type MainBackend } from '../backend';
import { toAppError } from '../ipc/channels';
import { broadcast } from '../ipc/events';
import { checkPromptLength, compilePrompt } from '../prompt/compile';
import { memoryTemplates, templateHandlers } from '../prompt';
import type { MemoryProjectStore } from '../store/memory';
import { readiness as slotReadiness } from '../store/readiness';
import { notImplemented } from '../util/notImplemented';

const WORKFLOW_ID = 'fitting.h3@1';
/** 一个作业的模拟总时长：平均分到每一步进度 */
const SIMULATED_RUN_MS = 3000;
const OPTIMIZER_DELAY_MS = 1000;
const OPTIMIZER_PROVIDER = '演示';
/** 演示模式的云端优化不读真实服务配置，统一用这个假 id */
const DEMO_PROFILE_ID = 'demo-profile';

const DEMO_DEVICE: GpuDevice = { name: 'NVIDIA GeForce RTX 4070 Ti（演示）', vramTotalMB: 12282, vramFreeMB: 9000 };

const DEMO_OCCUPANT: GpuOccupant = {
  id: 'port:8188',
  kind: 'comfyui',
  port: 8188,
  pid: 12345,
  name: 'ComfyUI（视频版，演示）',
  vramUsedMB: 6100,
  canFree: true,
};

const DEMO_LOG: readonly string[] = [
  '[演示] 这是模拟日志，没有真正启动 ComfyUI',
  'Total VRAM 12282 MB, total RAM 65277 MB',
  'Device: cuda:0 NVIDIA GeForce RTX 4070 Ti : cudaMallocAsync',
  'ComfyUI version: 0.45.0',
  'Starting server',
  'To see the GUI go to: http://127.0.0.1:8189',
  'got prompt',
  'Prompt executed in 41.27 seconds',
];

const SAMPLE_DESCRIPTIONS: Record<GarmentCategory, { text: string; summaryZh: string }> = {
  dress: {
    text: 'blue-and-white short dress: white high-neck floral lace upper panel with long fitted lace sleeves and rounded puff shoulders, ice-blue and white corset bodice with powder-blue boning, layered white ruffle skirt with lobed hem, powder-blue bows and long ribbon tails at the hips',
    summaryZh: '白蓝短款连衣裙：白色高领花朵蕾丝上身、修身蕾丝长袖与圆润泡泡肩，冰蓝白束腰胸衣配粉蓝骨线，多层白色荷叶边裙摆，臀侧粉蓝蝴蝶结与长飘带',
  },
  top: {
    text: 'deep blue velvet wrap top with a crossover V neckline, long fitted sleeves, a gathered tie at the left waist and a soft sheen on the fabric',
    summaryZh: '深蓝丝绒裹身上衣：交叠 V 领、修身长袖、左侧腰部抽褶系带，面料有柔和光泽',
  },
  pants: {
    text: 'light-wash blue denim shorts with a high waist, five-pocket design, button fly and frayed raw hems',
    summaryZh: '浅蓝牛仔短裤：高腰、五袋款、纽扣门襟、毛边裤脚',
  },
  skirt: {
    text: 'pleated A-line midi skirt in ivory chiffon with an elastic waistband and a soft flowing hem',
    summaryZh: '象牙白雪纺百褶 A 字中长裙：松紧腰头，裙摆轻盈垂坠',
  },
};

const PHASES_BEFORE_SAMPLING: readonly JobPhase[] = ['upload', 'encode'];
const PHASES_AFTER_SAMPLING: readonly JobPhase[] = ['decode', 'fetch'];

function nowIso(): string {
  return new Date().toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(value: unknown): Sha256 {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function invalid(message: string): StudioError {
  return new StudioError(makeError('INVALID_COMMAND', message, { message }));
}

function validAngle(value: unknown): Angle {
  if (!ANGLES.includes(value as Angle)) throw invalid(`未知角度：${String(value)}`);
  return value as Angle;
}

/** 能送进模型的槽位：原图，或已确认的 AI 补图 */
function usable(slot: ViewSlot): slot is ViewSlot & { assetId: Sha256 } {
  return slot.assetId !== null && (slot.source === 'original' || (slot.source === 'ai_fill' && slot.fillApproved));
}

function mirrorNote(mirrored: boolean): string {
  return mirrored ? '（镜像）' : '';
}

/**
 * 简化版参考列表：Picture 1 = 模特该视角；每件服装：该视角有图就加；侧/背再加该服装正面。
 * 模特该视角不可用时没有 Picture 1，服装仍从 Picture 2 开始编号。
 */
function buildInputs(project: Project, angle: Angle): { inputs: JobInput[]; inferred: boolean } {
  const inputs: JobInput[] = [];
  let inferred = false;
  const model = project.model.views[angle];
  if (usable(model)) {
    inputs.push({
      picture: 1,
      key: refKey.modelView(angle),
      assetId: model.assetId,
      role: 'model_base',
      garmentId: null,
      mirrored: model.mirrored,
      label: `模特${ANGLE_LABEL[angle]}${mirrorNote(model.mirrored)}`,
    });
    inferred ||= model.source === 'ai_fill';
  }
  let picture = 2;
  const addGarmentView = (garment: Garment, viewAngle: Angle): void => {
    const view = garment.views[viewAngle];
    if (!usable(view)) return;
    inputs.push({
      picture: picture++,
      key: refKey.garmentView(garment.id, viewAngle),
      assetId: view.assetId,
      role: 'garment_view',
      garmentId: garment.id,
      mirrored: view.mirrored,
      label: `${garment.name}${ANGLE_LABEL[viewAngle]}${mirrorNote(view.mirrored)}`,
    });
    inferred ||= view.source === 'ai_fill';
  };
  for (const garment of project.garments) {
    addGarmentView(garment, angle);
    if (angle !== 'front') addGarmentView(garment, 'front');
    inferred ||= garment.views[angle].source === 'text_only';
  }
  return { inputs, inferred };
}

function buildSpec(project: Project, angle: Angle, candidates: number): JobSpec {
  const { inputs, inferred } = buildInputs(project, angle);
  const textOnly = project.garments.flatMap((garment) => {
    const view = garment.views[angle];
    return view.source === 'text_only' ? [{ garmentId: garment.id, text: view.textDescription }] : [];
  });
  const compiled = compilePrompt({
    kind: 'fitting',
    angle,
    outfitType: project.outfitType,
    model: { wearing: project.model.wearing, facing: project.model.views[angle].facing },
    garments: project.garments.map(({ id, role, category, name, description }) => ({
      id,
      role,
      category,
      name,
      description,
    })),
    textOnly,
    inputs,
    prompt: project.prompt,
  });
  const { output } = project;
  const seeds = Array.from({ length: candidates }, (_, k) =>
    output.seedMode === 'fixed' ? output.seed + k : Math.floor(Math.random() * 2 ** 31),
  );
  const model = { ...DEFAULT_MODEL_CONFIG };
  return {
    kind: 'fitting',
    angle,
    target: null,
    inputs,
    prompt: compiled.prompt,
    promptParts: compiled.parts,
    width: output.width,
    height: output.height,
    seeds,
    workflowId: WORKFLOW_ID,
    model,
    hashes: {
      refs: sha256(inputs.map((i) => [i.picture, i.key, i.assetId, i.mirrored])),
      prompt: sha256(compiled.prompt),
      settings: sha256({ width: output.width, height: output.height, workflowId: WORKFLOW_ID, model }),
    },
    inferred,
  };
}

/**
 * 演示模式的就绪检查：直接用 T2 的槽位检查（与真实模式同一套规则），
 * 再补上演示队列里尚未写进 project.jobs 的作业。
 */
function demoReadiness(project: Project, isActive: (angle: Angle) => boolean): Readiness {
  const { angles } = slotReadiness(project);
  for (const angle of ANGLES) {
    const item = angles[angle];
    if (!isActive(angle) || item.blockers.some(({ code }) => code === 'JOB_ACTIVE')) continue;
    item.blockers.push({ code: 'JOB_ACTIVE', angle, garmentId: null, message: `${ANGLE_LABEL[angle]}：已有作业在排队或生成中` });
    item.ready = false;
  }
  return { angles, readyAngles: ANGLES.filter((angle) => angles[angle].ready) };
}

/** 一个作业的进度序列：每个候选 upload → encode → sample 1..N → decode → fetch */
function progressPlan(candidates: number, steps: number): JobProgress[] {
  const plan: JobProgress[] = [];
  for (let candidate = 1; candidate <= candidates; candidate++) {
    for (const phase of PHASES_BEFORE_SAMPLING) plan.push({ candidate, candidates, phase, step: 0, steps });
    for (let step = 1; step <= steps; step++) plan.push({ candidate, candidates, phase: 'sample', step, steps });
    for (const phase of PHASES_AFTER_SAMPLING) plan.push({ candidate, candidates, phase, step: 0, steps });
  }
  return plan;
}

function demoReport(): ConnectionReport {
  return {
    at: nowIso(),
    ok: true,
    checks: [
      { id: 'service', ok: true, message: 'ComfyUI 服务可以连接（演示）', detail: null },
      { id: 'nodes', ok: true, message: '所需节点齐全（演示）', detail: null },
      { id: 'models', ok: true, message: '模型文件齐全（演示）', detail: null },
    ],
    device: { ...DEMO_DEVICE },
    comfyVersion: '0.45.0',
    managedByApp: false,
  };
}

interface QueueEntry {
  item: QueueItem;
  canceled: boolean;
}

export function createDemoBackend(store: MemoryProjectStore): MainBackend {
  const real = createRealBackend();

  /* ---------------- 生成队列：全局串行的内存模拟 ---------------- */

  /** 排队中与生成中的作业（Map 保持插入顺序） */
  const entries = new Map<Id, QueueEntry>();
  let chain: Promise<void> = Promise.resolve();

  const snapshot = (): QueueSnapshot => ({ items: [...entries.values()].map((entry) => structuredClone(entry.item)) });
  const publishQueue = (): void => broadcast('queue:changed', snapshot());
  const isActive = (projectId: Id, angle: Angle): boolean =>
    [...entries.values()].some((entry) => entry.item.projectId === projectId && entry.item.angle === angle);

  const updateJob = (projectId: Id, jobId: Id, fn: (job: Job, draft: Project) => void, reason: string) =>
    store.mutate(
      projectId,
      (draft) => {
        const job = draft.jobs[jobId];
        if (job) fn(job, draft);
      },
      reason,
    );

  const markCanceled = (item: QueueItem) =>
    updateJob(
      item.projectId,
      item.jobId,
      (job) => {
        job.status = 'canceled';
        job.finishedAt = nowIso();
        job.progress = null;
      },
      'demo:job-canceled',
    );

  /** 模拟结果复制 Picture 1；没有 Picture 1（模特该视角为空）时用模特任一视角，再不行用第一张参考 */
  const sourceAssetFor = (project: Project, spec: JobSpec): Sha256 | null =>
    spec.inputs.find((i) => i.picture === 1)?.assetId ??
    ANGLES.map((angle) => project.model.views[angle].assetId).find((id): id is Sha256 => id !== null) ??
    spec.inputs[0]?.assetId ??
    null;

  async function runJob(jobId: Id): Promise<void> {
    const entry = entries.get(jobId);
    if (!entry || entry.canceled) return;
    const { item } = entry;
    const started = Date.now();
    try {
      item.status = 'running';
      await updateJob(
        item.projectId,
        jobId,
        (job) => {
          job.status = 'running';
          job.startedAt = nowIso();
        },
        'demo:job-start',
      );
      publishQueue();

      const project = await store.get(item.projectId);
      const job = project.jobs[jobId];
      if (!job) throw new Error(`任务里没有作业 ${jobId}`);
      const { spec } = job;
      const plan = progressPlan(spec.seeds.length, spec.model.steps);
      const delay = Math.max(20, Math.round(SIMULATED_RUN_MS / plan.length));
      for (const progress of plan) {
        if (entry.canceled) break;
        item.progress = progress;
        broadcast('job:progress', { jobId, projectId: item.projectId, progress });
        await sleep(delay);
      }
      if (entry.canceled) {
        await markCanceled(item);
        return;
      }

      const sourceId = sourceAssetFor(project, spec);
      if (!sourceId) {
        throw new StudioError(makeError('ASSET_READ_FAILED', '演示生成：任务里没有可以复制的图片'));
      }
      const data = await readFile(await store.assetPath(item.projectId, sourceId, 'full'));
      const results: Result[] = [];
      for (const [candidateIndex, seed] of spec.seeds.entries()) {
        const resultId = ulid();
        // 内容寻址：字节与 Picture 1 相同，所以结果直接复用 Picture 1 的素材
        const asset = await store.saveGeneratedAsset(item.projectId, data, { type: 'generated', jobId, resultId });
        results.push({
          id: resultId,
          jobId,
          kind: spec.kind,
          angle: spec.angle,
          target: spec.target,
          assetId: asset.id,
          seed,
          candidateIndex,
          hashes: spec.hashes,
          inferred: spec.inferred,
          durationMs: Date.now() - started,
          createdAt: nowIso(),
        });
      }
      await updateJob(
        item.projectId,
        jobId,
        (doneJob, draft) => {
          doneJob.status = 'done';
          doneJob.finishedAt = nowIso();
          doneJob.progress = null;
          doneJob.comfyPromptIds = results.map((_, k) => `demo-${jobId}-${k + 1}`);
          doneJob.resultIds = results.map((result) => result.id);
          for (const result of results) draft.results[result.id] = result;
          const first = results[0];
          if (first) {
            draft.angles[spec.angle].selectedResultId = first.id;
            draft.angles[spec.angle].review = 'pending';
          }
        },
        'demo:job-done',
      );
    } catch (err) {
      console.warn(`[demo] 作业 ${jobId} 模拟失败：`, err instanceof Error ? err.message : err);
      await updateJob(
        item.projectId,
        jobId,
        (job) => {
          job.status = 'failed';
          job.finishedAt = nowIso();
          job.progress = null;
          job.error = toAppError(err);
        },
        'demo:job-failed',
      ).catch(() => undefined);
    } finally {
      entries.delete(jobId);
      publishQueue();
    }
  }

  /* ---------------- 显存占用 ---------------- */

  let occupants: GpuOccupant[] = [{ ...DEMO_OCCUPANT }];
  const gpuScan = (): GpuScan => ({
    at: nowIso(),
    device: { ...DEMO_DEVICE },
    occupants: occupants.map((occupant) => ({ ...occupant })),
  });

  /* ---------------- 云端优化 ---------------- */

  async function findGarment(projectId: Id, garmentId: GarmentId): Promise<Garment> {
    const project = await store.get(projectId);
    const garment = project.garments.find((g) => g.id === garmentId);
    if (!garment) throw invalid(`任务里没有服装 ${String(garmentId)}`);
    return garment;
  }

  async function suggestion(text: string, summaryZh: string, model: string): Promise<OptimizerSuggestion> {
    const started = Date.now();
    await sleep(OPTIMIZER_DELAY_MS);
    return { text, summaryZh, profileId: DEMO_PROFILE_ID, provider: OPTIMIZER_PROVIDER, model, tookMs: Date.now() - started };
  }

  return {
    ...real,
    templates: templateHandlers(memoryTemplates(), () => store, async (project, angle) => {
      const { prompt, inputs } = buildSpec(project, angle, project.output.candidates);
      return { prompt, inputs, warnings: checkPromptLength(prompt, angle) };
    }),
    generation: {
      readiness: async (projectId): Promise<Readiness> => {
        const project = await store.get(projectId);
        return demoReadiness(project, (angle) => isActive(project.id, angle));
      },
      preview: async (projectId, angle) => {
        const valid = validAngle(angle);
        const project = await store.get(projectId);
        return buildSpec(project, valid, project.output.candidates);
      },
      /** 演示模式不拦截未就绪的角度（只拦截已在队列中的角度），方便在界面上演示进度 */
      enqueue: async (projectId, request) => {
        if (typeof request !== 'object' || request === null || request.kind !== 'fitting') {
          throw invalid('演示模式只支持试穿生成（kind = fitting）');
        }
        if (!Array.isArray(request.angles) || request.angles.length === 0) throw invalid('至少选择一个角度');
        const requested = request.angles.map(validAngle);
        const project = await store.get(projectId);
        const candidates = request.candidates ?? project.output.candidates;
        if (!Number.isInteger(candidates) || candidates < LIMITS.minCandidates || candidates > LIMITS.maxCandidates) {
          throw invalid(`候选数量必须是 ${LIMITS.minCandidates}–${LIMITS.maxCandidates} 的整数：${String(candidates)}`);
        }
        const angles = ANGLES.filter((angle) => requested.includes(angle));
        for (const angle of angles) {
          if (isActive(project.id, angle)) throw invalid(`${ANGLE_LABEL[angle]}：已有作业在排队或生成中`);
        }
        const createdAt = nowIso();
        const jobs: Job[] = angles.map((angle) => ({
          id: ulid(),
          projectId: project.id,
          spec: buildSpec(project, angle, candidates),
          status: 'queued',
          createdAt,
          startedAt: null,
          finishedAt: null,
          progress: null,
          comfyPromptIds: [],
          resultIds: [],
          error: null,
        }));
        await store.mutate(
          project.id,
          (draft) => {
            for (const job of jobs) draft.jobs[job.id] = structuredClone(job);
          },
          'demo:enqueue',
        );
        for (const job of jobs) {
          entries.set(job.id, {
            item: {
              jobId: job.id,
              projectId: project.id,
              projectName: project.name,
              kind: job.spec.kind,
              angle: job.spec.angle,
              status: 'queued',
              progress: null,
            },
            canceled: false,
          });
          chain = chain
            .then(() => runJob(job.id))
            .catch((err: unknown) => console.warn('[demo] 生成队列出错：', err));
        }
        publishQueue();
        return jobs;
      },
      cancel: async (jobId) => {
        const entry = entries.get(jobId);
        if (!entry) return; // 已结束或不存在：无操作
        entry.canceled = true;
        if (entry.item.status === 'queued') {
          entries.delete(jobId);
          await markCanceled(entry.item);
          publishQueue();
        }
        // 生成中的作业由 runJob 在下一步进度前结束
      },
      queue: async () => snapshot(),
    },
    exporter: {
      ...real.exporter,
      run: async () => notImplemented('exporter.run', 'T7'),
    },
    comfy: {
      check: async () => demoReport(),
      start: async () => {
        const report = demoReport();
        broadcast('comfy:status', report);
        return report;
      },
      stop: async () => undefined,
      logTail: async (lines) => {
        const count = Number.isInteger(lines) && lines > 0 ? lines : DEMO_LOG.length;
        return DEMO_LOG.slice(-count).join('\n');
      },
    },
    gpu: {
      scan: async () => gpuScan(),
      release: async (occupantId, mode, confirmed) => {
        if (confirmed !== true) throw new StudioError(makeError('GPU_RELEASE_NOT_CONFIRMED'));
        if (mode !== 'free' && mode !== 'close') throw invalid(`未知的释放方式：${String(mode)}`);
        occupants = occupants.filter((occupant) => occupant.id !== occupantId);
        return gpuScan();
      },
    },
    optimizer: {
      test: async (profileId) => {
        const started = Date.now();
        await sleep(OPTIMIZER_DELAY_MS);
        return {
          ok: true,
          profileId: profileId ?? DEMO_PROFILE_ID,
          provider: OPTIMIZER_PROVIDER,
          model: 'demo-vision',
          tookMs: Date.now() - started,
        };
      },
      listModels: async () => {
        await sleep(OPTIMIZER_DELAY_MS);
        return ['demo-vision', 'demo-vision-mini', 'demo-text'];
      },
      describeGarment: async (projectId, garmentId, hint) => {
        const garment = await findGarment(projectId, garmentId);
        const sample = SAMPLE_DESCRIPTIONS[garment.category];
        const note = typeof hint === 'string' && hint.trim() ? `（已参考你的要点：${hint.trim()}）` : '';
        return suggestion(sample.text, `${sample.summaryZh}${note}`, 'demo-vision');
      },
      refineText: async (projectId, garmentId, text) => {
        if (typeof text !== 'string' || !text.trim()) throw invalid('请先填写要润色的服装描述');
        const garment = await findGarment(projectId, garmentId);
        const sample = SAMPLE_DESCRIPTIONS[garment.category];
        return suggestion(sample.text, `根据「${text.trim()}」润色：${sample.summaryZh}（演示，未调用云端）`, 'demo-text');
      },
    },
    video: (() => {
      let demoMachine: CloudMachineStatus = {
        phase: 'stopped',
        sessionName: 'garment-video',
        gpu: 'G4',
        highMem: true,
        comfyUrl: null,
        gpuDeviceName: null,
        gpuVramGB: null,
        usage: { balance: 1000, rateHourly: 0, activeAssignments: 0, fetchedAt: nowIso() },
        auth: { authenticated: true, email: 'demo@example.com', detail: null },
        idleShutdownAt: null,
        message: '已关机（演示，0 计费）',
        lastError: null,
        logs: [],
        updatedAt: nowIso(),
      };
      const demoJobs: VideoJob[] = [];
      const emit = () => {
        demoMachine = { ...demoMachine, updatedAt: nowIso() };
        broadcast('video:machine', structuredClone(demoMachine));
        return structuredClone(demoMachine);
      };
      return {
        status: async () => structuredClone(demoMachine),
        refresh: async () => emit(),
        beginAuth: async () => ({ authUrl: 'https://accounts.google.com/o/oauth2/auth?demo=1' }),
        completeAuth: async () => emit(),
        startMachine: async () => {
          demoMachine = {
            ...demoMachine,
            phase: 'ready',
            comfyUrl: 'https://demo-h3.trycloudflare.com',
            gpuDeviceName: 'NVIDIA RTX PRO 6000 (演示)',
            gpuVramGB: 96,
            message: '云端机器已开机就绪（演示）',
          };
          return emit();
        },
        stopMachine: async () => {
          demoMachine = {
            ...demoMachine,
            phase: 'stopped',
            comfyUrl: null,
            gpuDeviceName: null,
            gpuVramGB: null,
            idleShutdownAt: null,
            message: '已关机（演示，0 计费）',
          };
          return emit();
        },
        restartMachine: async () => emit(),
        listJobs: async (projectId) =>
          structuredClone(projectId ? demoJobs.filter((j) => j.projectId === projectId) : demoJobs),
        enqueue: async (input) => {
          const project = await store.get(input.projectId);
          const job: VideoJob = {
            id: ulid(),
            projectId: project.id,
            projectName: project.name,
            angle: input.angle ?? null,
            sourceAssetId: input.sourceAssetId,
            sourceLabel: input.sourceLabel ?? '试穿成片',
            prompt: input.prompt,
            width: input.width ?? 768,
            height: input.height ?? 1152,
            length: input.length ?? 124,
            steps: input.steps ?? 8,
            seed: input.seed ?? 20261205,
            status: 'done',
            phaseText: '已完成（演示）',
            progress: 1,
            outputFile: null,
            videoUrl: null,
            durationMs: 1200,
            error: null,
            createdAt: nowIso(),
            startedAt: nowIso(),
            finishedAt: nowIso(),
          };
          demoJobs.unshift(job);
          broadcast('video:jobs', { jobs: structuredClone(demoJobs) });
          return structuredClone(job);
        },
        cancelJob: async () => undefined,
        openVideoFolder: async () => undefined,
      };
    })(),
  };
}
