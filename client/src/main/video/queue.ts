/**
 * 云端图生视频任务队列（MiniMax-H3 on Colab PRO 6000）
 *
 * 完整闭环：
 * 有视频任务入队 → 取消空闲关机倒计时 → 自动唤醒并部署云端机器 →
 * 上传首帧图 → 提交 MiniMax-H3 图生视频工作流 → 轮询进度 →
 * 下载 MP4 到本地项目目录 → 队列彻底清空后触发空闲自动关机。
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ulid } from 'ulid';
import { makeError, StudioError } from '@shared/errors';
import { videoAssetUrl, type StudioEvents, type VideoEnqueueInput } from '@shared/ipc';
import type { AppSettings, Id, VideoJob } from '@shared/types';
import { ComfyClient, describeError, type ComfyImage, type ComfyWorkflow } from '../comfy/client';
import { toAppError } from '../ipc/channels';
import type { ProjectStore } from '../store';
import type { CloudMachineManager } from './machine';

type Publish = <E extends keyof StudioEvents>(event: E, payload: StudioEvents[E]) => void;

const LORA_8STEP = 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors';
const LORA_4STEP = 'minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors';
const POLL_INTERVAL_MS = 2500;
const VIDEO_TIMEOUT_MS = 25 * 60_000;

interface LiveJob {
  job: VideoJob;
  controller: AbortController;
  remotePromptId?: string;
}

interface PersistedJobs {
  version: 1;
  jobs: VideoJob[];
}

interface VideoHistoryOutput {
  videos?: ComfyImage[];
  gifs?: ComfyImage[];
  images?: ComfyImage[];
}

export interface CloudVideoQueueOptions {
  workflowTemplatePath: () => string;
  pollIntervalMs?: number;
}

export function buildVideoWorkflow(
  template: ComfyWorkflow,
  params: {
    uploadedImage: string;
    prompt: string;
    width: number;
    height: number;
    length: number;
    steps: number;
    seed: number;
    filenamePrefix: string;
  },
): ComfyWorkflow {
  const wf = structuredClone(template);
  for (const node of Object.values(wf)) {
    const type = node.class_type;
    if (type === 'LoadImage') {
      node.inputs['image'] = params.uploadedImage;
    } else if (type === 'MiniMaxH3ImageToVideo') {
      node.inputs['prompt'] = params.prompt;
      node.inputs['width'] = params.width;
      node.inputs['height'] = params.height;
      node.inputs['length'] = params.length;
    } else if (type === 'RandomNoise') {
      node.inputs['noise_seed'] = params.seed;
    } else if (type === 'BasicScheduler') {
      node.inputs['steps'] = params.steps;
    } else if (type === 'LoraLoaderModelOnly') {
      node.inputs['lora_name'] = params.steps <= 4 ? LORA_4STEP : LORA_8STEP;
    } else if (type === 'SaveVideo') {
      node.inputs['filename_prefix'] = params.filenamePrefix;
    }
  }
  return wf;
}

export function extractVideoFile(outputs: Record<string, VideoHistoryOutput> | undefined): ComfyImage | null {
  if (!outputs) return null;
  for (const out of Object.values(outputs)) {
    for (const key of ['videos', 'gifs', 'images'] as const) {
      const list = out?.[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item?.filename && /\.(mp4|webm|mov)$/i.test(item.filename)) {
          return {
            filename: item.filename,
            subfolder: item.subfolder ?? '',
            type: item.type ?? 'output',
          };
        }
      }
    }
  }
  return null;
}

function isActiveStatus(status: VideoJob['status']): boolean {
  return status === 'queued' || status === 'starting_machine' || status === 'uploading' ||
    status === 'running' || status === 'downloading';
}

export class CloudVideoQueue {
  private readonly jobs = new Map<Id, LiveJob>();
  private loaded = false;
  private draining: Promise<void> | undefined;
  private persistQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: ProjectStore,
    private readonly getSettings: () => Promise<AppSettings>,
    private readonly machine: CloudMachineManager,
    private readonly publish: Publish,
    private readonly options: CloudVideoQueueOptions,
  ) {}

  private async persistencePath(): Promise<string> {
    const { dataDir } = await this.getSettings();
    return join(dataDir, 'video-jobs.json');
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const file = await this.persistencePath();
      const raw = await readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as PersistedJobs;
      if (Array.isArray(parsed.jobs)) {
        for (const item of parsed.jobs) {
          // 上次软件退出时未跑完的视频任务标记为已中断，避免开机无意触发计费
          const normalized: VideoJob = isActiveStatus(item.status)
            ? {
                ...item,
                status: 'canceled',
                phaseText: '上次软件关闭时已中断',
                finishedAt: item.finishedAt ?? new Date().toISOString(),
              }
            : item;
          this.jobs.set(normalized.id, { job: normalized, controller: new AbortController() });
        }
      }
    } catch {
      // 首次无历史文件，忽略
    }
  }

  private snapshot(projectId?: Id): VideoJob[] {
    const list = [...this.jobs.values()].map((entry) => structuredClone(entry.job));
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return projectId ? list.filter((job) => job.projectId === projectId) : list;
  }

  private emitAndPersist(): void {
    const all = this.snapshot();
    this.publish('video:jobs', { jobs: all });
    const data: PersistedJobs = { version: 1, jobs: all.slice(0, 200) };
    this.persistQueue = this.persistQueue.then(async () => {
      try {
        const file = await this.persistencePath();
        await mkdir(dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
        await rename(tmp, file);
      } catch (err) {
        console.warn('[cloud-video] 持久化视频队列失败：', describeError(err));
      }
    });
  }

  async list(projectId?: Id): Promise<VideoJob[]> {
    await this.ensureLoaded();
    return this.snapshot(projectId);
  }

  async enqueue(input: VideoEnqueueInput): Promise<VideoJob> {
    await this.ensureLoaded();
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    if (!prompt) {
      throw new StudioError(makeError('INVALID_COMMAND', '请先输入视频动作与画面提示词'));
    }
    const project = await this.store.get(input.projectId);
    if (!input.sourceAssetId || !Object.hasOwn(project.assets, input.sourceAssetId)) {
      throw new StudioError(makeError('ASSET_READ_FAILED', '找不到用作视频首帧的图片素材'));
    }
    const { cloudVideo: cfg } = await this.getSettings();
    const width = input.width ?? cfg.defaultWidth;
    const height = input.height ?? cfg.defaultHeight;
    const length = input.length ?? cfg.defaultLength;
    const steps = input.steps ?? cfg.defaultSteps;
    const seed = input.seed ?? randomBytes(4).readUInt32BE(0);

    const job: VideoJob = {
      id: ulid(),
      projectId: project.id,
      projectName: project.name,
      angle: input.angle ?? null,
      sourceAssetId: input.sourceAssetId,
      sourceLabel: input.sourceLabel?.trim() || '试穿成片',
      prompt,
      width,
      height,
      length,
      steps,
      seed,
      status: 'queued',
      phaseText: '排队中，准备调度云端 GPU',
      progress: null,
      outputFile: null,
      videoUrl: null,
      durationMs: null,
      error: null,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
    };

    this.jobs.set(job.id, { job, controller: new AbortController() });
    // 有新任务进来，立刻取消空闲关机倒计时！
    this.machine.cancelIdleShutdown();
    this.emitAndPersist();
    this.startDrain();
    return structuredClone(job);
  }

  async cancel(jobId: Id): Promise<void> {
    await this.ensureLoaded();
    const entry = this.jobs.get(jobId);
    if (!entry || !isActiveStatus(entry.job.status)) return;
    entry.controller.abort(new StudioError(makeError('COMFY_INTERRUPTED', '已取消该云端视频任务')));
    if (entry.job.status === 'queued') {
      entry.job.status = 'canceled';
      entry.job.phaseText = '已取消';
      entry.job.finishedAt = new Date().toISOString();
      this.emitAndPersist();
      await this.maybeScheduleIdleShutdown();
      return;
    }
    const url = this.machine.snapshot().comfyUrl;
    if (url && entry.remotePromptId) {
      const client = new ComfyClient(url, 15_000);
      await client.deleteFromQueue(entry.remotePromptId).catch(() => undefined);
      await client.interrupt(entry.remotePromptId).catch(() => undefined);
    }
  }

  private nextQueued(): LiveJob | undefined {
    const queued = [...this.jobs.values()].filter((entry) => entry.job.status === 'queued');
    queued.sort((a, b) => a.job.createdAt.localeCompare(b.job.createdAt));
    return queued[0];
  }

  private hasActiveJobs(): boolean {
    return [...this.jobs.values()].some((entry) => isActiveStatus(entry.job.status));
  }

  private startDrain(): void {
    if (this.draining) return;
    this.draining = this.drain()
      .catch((err) => console.error('[cloud-video] 队列调度异常：', describeError(err)))
      .finally(() => {
        this.draining = undefined;
        if (this.nextQueued()) this.startDrain();
      });
  }

  private async maybeScheduleIdleShutdown(): Promise<void> {
    if (this.hasActiveJobs()) return;
    const { cloudVideo: cfg } = await this.getSettings();
    this.machine.scheduleIdleShutdown(cfg.idleShutdownMinutes);
  }

  private async drain(): Promise<void> {
    for (;;) {
      const entry = this.nextQueued();
      if (!entry) break;
      await this.runOne(entry);
    }
    // 队列彻底跑空后，立刻触发空闲自动关机调度（0 分钟秒关，否则按设定分钟数倒计时）
    await this.maybeScheduleIdleShutdown();
  }

  private async runOne(entry: LiveJob): Promise<void> {
    const { job, controller } = entry;
    const signal = controller.signal;
    const startedAtMs = Date.now();
    let markedBusy = false;

    const update = (patch: Partial<VideoJob>) => {
      Object.assign(job, patch);
      this.emitAndPersist();
    };

    try {
      const settings = await this.getSettings();
      const cfg = settings.cloudVideo;
      signal.throwIfAborted();

      // 1. 若云端机器未就绪，按设定自动开机并部署 ComfyUI
      let machineState = this.machine.snapshot();
      if (!machineState.comfyUrl || (machineState.phase !== 'ready' && machineState.phase !== 'busy')) {
        if (!cfg.autoStartOnTask && !cfg.manualComfyUrl) {
          throw new StudioError(
            makeError('CLOUD_MACHINE_START_FAILED', '当前云端机器未开机，且已关闭「有任务自动开机」。请先手动开机或在设置中开启自动开机。'),
          );
        }
        update({
          status: 'starting_machine',
          startedAt: new Date().toISOString(),
          phaseText: `正在自动开机 ${cfg.gpu} 并部署云端视频服务（冷启动约 4–6 分钟）…`,
        });
        machineState = await this.machine.ensureReady();
      }
      signal.throwIfAborted();

      const comfyUrl = machineState.comfyUrl;
      if (!comfyUrl) {
        throw new StudioError(makeError('CLOUD_MACHINE_START_FAILED', '云端机器未返回可用的 ComfyUI 隧道地址'));
      }

      this.machine.markBusy(true);
      markedBusy = true;

      // 2. 读取首帧图并上传到云端 ComfyUI
      update({
        status: 'uploading',
        startedAt: job.startedAt ?? new Date().toISOString(),
        phaseText: '正在上传首帧试穿图到云端…',
      });
      const assetPath = await this.store.assetPath(job.projectId, job.sourceAssetId!, 'full');
      const imageBytes = await readFile(assetPath, { signal });
      const project = await this.store.get(job.projectId);
      const mime = project.assets[job.sourceAssetId!]?.mime ?? 'image/png';
      const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';

      const client = new ComfyClient(comfyUrl, 60_000);
      const uploadedName = await client.uploadImage(`${job.id}.${ext}`, 'garment-video', imageBytes, mime, signal);
      signal.throwIfAborted();

      // 3. 构建并提交 MiniMax-H3 图生视频工作流
      const rawTemplate = await readFile(this.options.workflowTemplatePath(), 'utf8');
      const template = JSON.parse(rawTemplate) as ComfyWorkflow;
      const workflow = buildVideoWorkflow(template, {
        uploadedImage: uploadedName,
        prompt: job.prompt,
        width: job.width,
        height: job.height,
        length: job.length,
        steps: job.steps,
        seed: job.seed,
        filenamePrefix: `video/garment_${job.id}`,
      });

      const promptId = randomUUID();
      const clientId = randomUUID();
      update({ status: 'running', phaseText: '云端 PRO 6000 正在渲染有声视频…', progress: 0.1 });
      const acceptedId = await client.submitPrompt(workflow, clientId, promptId, signal);
      entry.remotePromptId = acceptedId;

      // 4. 轮询等待云端出片完成
      const pollMs = this.options.pollIntervalMs ?? POLL_INTERVAL_MS;
      const deadline = Date.now() + VIDEO_TIMEOUT_MS;
      let videoFile: ComfyImage | null = null;
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        await delay(pollMs, undefined, { signal });
        const history = await client.history(acceptedId, signal);
        if (history) {
          if (history.status?.status_str === 'error') {
            throw new StudioError(makeError('CLOUD_VIDEO_FAILED', JSON.stringify(history.status).slice(0, 1200)));
          }
          videoFile = extractVideoFile(history.outputs as Record<string, VideoHistoryOutput>);
          if (videoFile) break;
          if (history.status?.completed) {
            throw new StudioError(makeError('CLOUD_VIDEO_FAILED', '云端任务已结束，但输出中未找到 MP4 视频文件'));
          }
        }
        const elapsedSec = Math.max(1, Math.round((Date.now() - startedAtMs) / 1000));
        // 经验估算进度（冷加载首条约 90~180 秒，热机约 60~90 秒）
        const approx = Math.min(0.92, 0.12 + (elapsedSec / 140) * 0.8);
        update({
          phaseText: `云端 PRO 6000 渲染中（已耗时 ${elapsedSec} 秒）…`,
          progress: approx,
        });
      }
      if (!videoFile) {
        throw new StudioError(makeError('CLOUD_VIDEO_FAILED', '等待云端视频生成超时'));
      }

      // 5. 下载 MP4 成片到本地项目 videos/ 目录
      update({ status: 'downloading', phaseText: '正在将成品视频下载回本地…', progress: 0.95 });
      const videoBytes = await client.view(videoFile, signal);
      signal.throwIfAborted();

      const videosDir = join(settings.dataDir, 'projects', job.projectId, 'videos');
      await mkdir(videosDir, { recursive: true });
      const extMatch = /\.[a-z0-9]+$/i.exec(videoFile.filename);
      const localName = `${job.id}${extMatch ? extMatch[0].toLowerCase() : '.mp4'}`;
      const localPath = join(videosDir, localName);
      await writeFile(localPath, videoBytes);

      update({
        status: 'done',
        phaseText: '已完成并下载到本地',
        progress: 1,
        outputFile: localPath,
        videoUrl: videoAssetUrl(job.projectId, localName),
        durationMs: Date.now() - startedAtMs,
        finishedAt: new Date().toISOString(),
        error: null,
      });
    } catch (error) {
      if (signal.aborted) {
        update({
          status: 'canceled',
          phaseText: '已取消',
          progress: null,
          finishedAt: new Date().toISOString(),
          error: null,
        });
      } else {
        const appErr = toAppError(error);
        update({
          status: 'failed',
          phaseText: appErr.message,
          progress: null,
          finishedAt: new Date().toISOString(),
          error: appErr,
        });
      }
    } finally {
      if (markedBusy) this.machine.markBusy(false);
    }
  }
}
