import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ulid } from 'ulid';
import { ANGLES } from '@shared/constants';
import { isAppError, makeError, StudioError, type AppError } from '@shared/errors';
import type { GenerateRequest, StudioEvents } from '@shared/ipc';
import type { AppSettings, Id, Job, JobProgress, JobStatus, Project, QueueItem, QueueSnapshot } from '@shared/types';
import { ComfyClient, describeError } from '../comfy/client';
import { ComfyProgress } from '../comfy/progress';
import type { ResolvedNanoBananaKey } from '../settings';
import type { ProjectStore } from '../store';
import { fetchResult, phaseForNode, recordedDuration, referenceBytes, saveCandidateBytes, stopPrompt } from './execution';
import {
  generateNanoBananaImage,
  NANOBANANA_WORKFLOW_ID,
  type FetchFn,
  type NanoBananaReference,
} from './nanobanana';
import { activeJob, readinessFor, requireReady } from './readiness';
import { buildSeeds, compileSpec, validateAngle } from './spec';
import { buildWorkflow, uploadFolder } from './workflow';

export interface GenerationQueueOptions {
  resolveNanoBananaKey?: (settings: AppSettings) => Promise<ResolvedNanoBananaKey | null>;
  fetchImpl?: FetchFn;
}

interface QueueEntry {
  job: Job;
  projectName: string;
  controller: AbortController;
  task?: Promise<void>;
  waitingForComfy?: boolean;
  recoveryTimer?: ReturnType<typeof setTimeout>;
  recoveryDeadline?: number;
  failedRecoveryCandidates?: Set<number>;
}

const RECOVERY_MS = 30 * 60_000;
const FINISH_RETRY_MS = [200, 1000, 3000];
type LiveQueueItem = QueueItem & { waitingForComfy?: boolean; error?: Job['error'] };

type Publish = <E extends keyof StudioEvents>(event: E, payload: StudioEvents[E]) => void;

function appError(error: unknown): AppError {
  if (error instanceof StudioError) return error.appError;
  if (isAppError(error)) return error;
  return makeError('UNKNOWN', describeError(error));
}

export class GenerationQueue {
  private readonly entries = new Map<Id, QueueEntry>();
  // Keep the disk record recoverable, but stop presenting it as active for this session.
  private readonly diskFailures = new Map<Id, Job>();
  private connectionRevision = 0;
  private initialized: Promise<void> | undefined;

  withLiveJobStatus(project: Project): Project {
    const failed = [...this.diskFailures.values()].filter((job) => job.projectId === project.id && project.jobs[job.id]);
    if (!failed.length) return project;
    return { ...project, jobs: { ...project.jobs, ...Object.fromEntries(failed.map((job) => [job.id, job])) } };
  }

  connectionAvailable(): void {
    this.connectionRevision += 1;
    for (const entry of this.entries.values()) entry.waitingForComfy = false;
    this.startDrain();
  }
  private draining: Promise<void> | undefined;

  constructor(
    private readonly store: ProjectStore,
    private readonly settings: () => Promise<AppSettings>,
    private readonly publish: Publish,
    private readonly options: GenerationQueueOptions = {},
  ) {}

  initialize(): Promise<void> {
    if (this.initialized) return this.initialized;
    this.initialized = this.load().catch((error: unknown) => {
      this.initialized = undefined;
      throw error;
    });
    return this.initialized;
  }

  private async load(): Promise<void> {
    const deadline = Date.now() + RECOVERY_MS;
    const summaries = await this.store.list();
    const projects = await Promise.all(summaries.map(({ id }) => this.store.get(id)));
    const pending = projects.flatMap((project) => Object.values(project.jobs)
      .filter(activeJob)
      .map((job) => ({ projectName: project.name, job, controller: new AbortController() })));
    const startedFirst = (status: JobStatus) => status === 'queued' ? 1 : 0;
    pending.sort((a, b) => startedFirst(a.job.status) - startedFirst(b.job.status) ||
      a.job.createdAt.localeCompare(b.job.createdAt) || a.job.id.localeCompare(b.job.id));
    for (const entry of pending) {
      this.entries.set(entry.job.id, {
        ...entry,
        recoveryDeadline: entry.job.status !== 'queued' && entry.job.comfyPromptIds.some(Boolean) ? deadline : undefined,
      });
    }
    if (pending.length) {
      this.changed();
      this.startDrain();
    }
  }

  async enqueue(projectId: Id, request: GenerateRequest): Promise<Job[]> {
    if (!request || request.kind !== 'fitting' || !Array.isArray(request.angles) || request.angles.length === 0) {
      throw new StudioError(makeError('INVALID_COMMAND', '试穿生成至少需要选择一个角度'));
    }
    const requested = new Set(request.angles.map(validateAngle));
    await this.initialize();
    const currentSettings = await this.settings();
    const { comfy, imageGen } = currentSettings;
    const jobs: Job[] = [];
    // Recheck on the same draft that receives the jobs, so concurrent enqueue calls cannot duplicate an angle.
    const project = await this.store.mutate(projectId, (draft) => {
      const readiness = readinessFor(this.withLiveJobStatus(draft), comfy.model, imageGen);
      const createdAt = new Date().toISOString();
      for (const angle of ANGLES.filter((value) => requested.has(value))) {
        const { spec } = compileSpec(draft, angle, comfy.model, imageGen);
        requireReady(readiness, spec);
        spec.seeds = buildSeeds(draft.output, request.candidates ?? draft.output.candidates);
        jobs.push({
          id: ulid(), projectId, spec, status: 'queued', createdAt, startedAt: null, finishedAt: null,
          comfyPromptIds: [], resultIds: [], progress: null, error: null,
        });
      }
      for (const job of jobs) draft.jobs[job.id] = structuredClone(job);
    }, 'generation:enqueue');

    for (const job of jobs) this.entries.set(job.id, { job, projectName: project.name, controller: new AbortController() });
    this.changed();
    this.startDrain();
    return jobs;
  }

  async cancel(jobId: Id): Promise<void> {
    await this.initialize();
    const entry = this.entries.get(jobId);
    if (!entry) return;
    entry.controller.abort(new StudioError(makeError('COMFY_INTERRUPTED')));
    if (entry.task) {
      await entry.task;
      if (entry.job.error && entry.job.error.recovery === CLEANUP_RECOVERY) {
        throw new StudioError(appError(entry.job.error));
      }
    } else {
      clearTimeout(entry.recoveryTimer);
      entry.task = this.finish(entry, 'canceled');
      await entry.task;
      this.remove(entry);
    }
    if (this.diskFailures.has(jobId) && entry.job.error) throw new StudioError(appError(entry.job.error));
  }

  async snapshot(): Promise<QueueSnapshot> {
    await this.initialize();
    return this.currentSnapshot();
  }

  private currentSnapshot(): QueueSnapshot {
    const items: LiveQueueItem[] = Array.from(this.entries.values(), ({ job, projectName, waitingForComfy }) => ({
      jobId: job.id, projectId: job.projectId, projectName, kind: job.spec.kind,
      angle: job.spec.angle, status: job.status, progress: job.progress,
      ...(waitingForComfy && { waitingForComfy }),
      ...(!activeJob(job) && job.error && { error: job.error }),
    }));
    return { items };
  }

  private remove(entry: QueueEntry): void {
    clearTimeout(entry.recoveryTimer);
    if (entry.job.error) this.changed();
    this.entries.delete(entry.job.id);
    this.changed();
  }

  private changed(): void {
    this.publish('queue:changed', this.currentSnapshot());
  }

  private async update(entry: QueueEntry, change: (job: Job) => void, reason = 'generation:job'): Promise<void> {
    const { id, projectId } = entry.job;
    const project = await this.store.mutate(projectId, (draft) => change(draft.jobs[id]), reason);
    entry.job = { ...project.jobs[id], progress: entry.job.progress, error: entry.job.error };
  }

  private progress(entry: QueueEntry, candidateIndex: number, phase: JobProgress['phase'], step = 0, steps = 0): void {
    const { id, projectId, spec } = entry.job;
    const progress = { candidate: candidateIndex + 1, candidates: spec.seeds.length, phase, step, steps };
    entry.job.progress = progress;
    this.publish('job:progress', { jobId: id, projectId, progress });
    this.changed();
  }

  private async finish(entry: QueueEntry, outcome?: 'canceled'): Promise<void> {
    const finishedAt = new Date().toISOString();
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.update(entry, (job) => {
          job.status = outcome ?? (job.resultIds.length ? 'done' : 'failed');
          job.finishedAt = finishedAt;
          job.progress = null;
          job.error = entry.job.error;
        }, 'generation:finish');
        entry.job.progress = null;
        return;
      } catch (error) {
        const wait = FINISH_RETRY_MS[attempt];
        if (wait !== undefined) {
          await delay(wait);
          continue;
        }
        const reason = makeError('PROJECT_IO', describeError(error), {
          message: '无法保存生成作业的最终状态。',
          recovery: '检查任务数据目录的写入权限和剩余空间，再重启工作台找回已生成的结果。',
        });
        console.warn('[generation] 作业 ' + entry.job.id + ' 写入失败：' + describeError(error));
        entry.job = { ...entry.job, status: 'failed', error: reason, finishedAt, progress: null };
        this.diskFailures.set(entry.job.id, entry.job);
        return;
      }
    }
  }

  private startDrain(): void {
    if (this.draining) return;
    this.draining = this.drain().catch((error: unknown) => {
      console.error('[generation] 队列调度失败：' + describeError(error));
    }).finally(() => {
      this.draining = undefined;
      if (this.nextEntry()) this.startDrain();
    });
  }

  private nextEntry(): QueueEntry | undefined {
    return [...this.entries.values()].find((entry) => !entry.waitingForComfy && !entry.task && !entry.controller.signal.aborted);
  }

  private async drain(): Promise<void> {
    for (;;) {
      const entry = this.nextEntry();
      if (!entry) return;
      entry.task = this.run(entry);
      await entry.task;
      entry.task = undefined;
      if (!activeJob(entry.job)) this.remove(entry);
    }
  }

  private waitForComfy(entry: QueueEntry, deadline: number, revision: number): void {
    // A successful check may have arrived while the earlier /history request was failing.
    if (this.connectionRevision !== revision) return;
    entry.waitingForComfy = true;
    entry.job.progress = null;
    if (!entry.recoveryTimer) {
      entry.recoveryTimer = setTimeout(() => {
        entry.waitingForComfy = false;
        this.startDrain();
      }, Math.max(0, deadline - Date.now())).unref();
    }
    this.changed();
  }

  private async run(entry: QueueEntry): Promise<void> {
    const signal = entry.controller.signal;
    const revision = this.connectionRevision;
    const recoveryDeadline = entry.recoveryDeadline;
    try {
      if (recoveryDeadline !== undefined && Date.now() >= recoveryDeadline) {
        throw new StudioError(makeError('COMFY_UNREACHABLE', '启动后已等待 ComfyUI 恢复 30 分钟'));
      }
      const currentSettings = await this.settings();
      const { comfy } = currentSettings;
      signal.throwIfAborted();
      if (entry.job.spec.workflowId === NANOBANANA_WORKFLOW_ID) {
        if (entry.job.status === 'queued') {
          await this.executeNanoBanana(entry, currentSettings);
        } else {
          throw new StudioError(makeError('COMFY_INTERRUPTED', '程序重启后，之前的云端 Nano Banana 生图任务已中断，请重新生成。'));
        }
      } else {
        const client = new ComfyClient(comfy.url);
        if (entry.job.status === 'queued') {
          await this.execute(entry, client, comfy.jobTimeoutSec);
        } else {
          await this.recover(entry, client);
        }
      }
    } catch (error) {
      if (!signal.aborted && recoveryDeadline !== undefined && appError(error).code === 'COMFY_UNREACHABLE' &&
          Date.now() < recoveryDeadline) {
        this.waitForComfy(entry, recoveryDeadline, revision);
        return;
      }
      if (!signal.aborted || error !== signal.reason) this.recordFailure(entry, null, error);
    }
    await this.finish(entry, signal.aborted ? 'canceled' : undefined);
  }

  private async executeNanoBanana(entry: QueueEntry, currentSettings: AppSettings): Promise<void> {
    const { id, projectId, spec } = entry.job;
    const signal = entry.controller.signal;
    const keyInfo = this.options.resolveNanoBananaKey ? await this.options.resolveNanoBananaKey(currentSettings) : null;
    if (!keyInfo) {
      throw new StudioError(makeError('NANOBANANA_NOT_CONFIGURED'));
    }

    await this.update(entry, (job) => {
      job.status = 'preparing';
      job.startedAt = new Date().toISOString();
    });
    this.progress(entry, 0, 'upload');
    const project = await this.store.get(projectId);
    const references: NanoBananaReference[] = [];
    for (const input of spec.inputs) {
      signal.throwIfAborted();
      const { data, mime } = await referenceBytes(this.store, project, input, signal);
      references.push({ picture: input.picture, label: input.label, data, mime });
    }

    await this.update(entry, (job) => { job.status = 'running'; });
    for (const candidateIndex of spec.seeds.keys()) {
      signal.throwIfAborted();
      const started = Date.now();
      try {
        this.progress(entry, candidateIndex, 'sample', 1, 1);
        const bytes = await generateNanoBananaImage({
          settings: currentSettings.imageGen.nanobanana,
          key: keyInfo.key,
          proxy: currentSettings.optimizer.proxy,
          prompt: spec.prompt,
          references,
          width: spec.width,
          height: spec.height,
          signal,
          fetchImpl: this.options.fetchImpl,
        });
        signal.throwIfAborted();
        this.progress(entry, candidateIndex, 'fetch');
        await saveCandidateBytes(this.store, projectId, id, candidateIndex, bytes, Date.now() - started, signal);
      } catch (error) {
        if (signal.aborted && error === signal.reason) throw error;
        this.recordFailure(entry, candidateIndex, error);
      }
    }
  }

  private async execute(entry: QueueEntry, client: ComfyClient, timeoutSec: number): Promise<void> {
    if (!Number.isFinite(timeoutSec) || timeoutSec <= 0 || timeoutSec * 1000 > 2 ** 31 - 1) {
      throw new StudioError(makeError('INVALID_COMMAND', 'ComfyUI 作业超时必须是有效的正秒数'));
    }
    const { id, projectId, spec } = entry.job;
    const signal = entry.controller.signal;
    await this.update(entry, (job) => {
      job.status = 'preparing';
      job.startedAt = new Date().toISOString();
    });
    this.progress(entry, 0, 'upload');
    const project = await this.store.get(projectId);
    const uploaded: string[] = [];
    const byInput = new Map<string, string>();
    for (const input of spec.inputs) {
      signal.throwIfAborted();
      const key = input.assetId + (input.mirrored ? '-m' : '');
      let path = byInput.get(key);
      if (!path) {
        const { name, data, mime } = await referenceBytes(this.store, project, input, signal);
        path = await client.uploadImage(name, uploadFolder(projectId), data, mime, signal);
        byInput.set(key, path);
      }
      uploaded.push(path);
    }

    await this.update(entry, (job) => { job.status = 'running'; });
    const progress = new ComfyProgress(client);
    try {
      for (const candidateIndex of spec.seeds.keys()) {
        signal.throwIfAborted();
        try {
          await this.runCandidate(entry, client, progress, uploaded, candidateIndex, timeoutSec);
        } catch (error) {
          if (signal.aborted && error === signal.reason) throw error;
          this.recordFailure(entry, candidateIndex, error);
          if (error instanceof PromptCleanupError) break;
        }
      }
    } finally {
      progress.close();
    }
  }

  private async runCandidate(
    entry: QueueEntry,
    client: ComfyClient,
    progress: ComfyProgress,
    uploaded: string[],
    candidateIndex: number,
    timeoutSec: number,
  ): Promise<void> {
    const { id, projectId, spec } = entry.job;
    const prompt = buildWorkflow(projectId, id, spec, uploaded, candidateIndex);
    const controller = entry.controller;
    const started = Date.now();
    const deadline = AbortSignal.timeout(Math.ceil(timeoutSec * 1000));
    const signal = AbortSignal.any([controller.signal, deadline]);
    let promptId: string = randomUUID();
    // Persist the client-assigned id before sending so a crash between submit and response can be recovered.
    await this.update(entry, (job) => { job.comfyPromptIds[candidateIndex] = promptId; });
    controller.signal.throwIfAborted();
    if (deadline.aborted) throw new StudioError(makeError('COMFY_TIMEOUT'));
    this.progress(entry, candidateIndex, 'queued');
    const watch = () => progress.watch(promptId, ({ type, data }) => {
      if (signal.aborted) return;
      const phase = type === 'executing' ? phaseForNode(data.node) : null;
      if (phase) this.progress(entry, candidateIndex, phase);
      if (type === 'progress' && (data.node === undefined || phaseForNode(data.node) === 'sample') &&
          typeof data.value === 'number' && typeof data.max === 'number') {
        this.progress(entry, candidateIndex, 'sample', data.value, data.max);
      }
    });
    let observer = watch();
    let terminal = false;
    try {
      const accepted = await client.submitPrompt(prompt, progress.clientId, promptId, signal);
      if (accepted !== promptId) {
        observer.stop();
        promptId = accepted;
        observer = watch();
        await this.update(entry, (job) => { job.comfyPromptIds[candidateIndex] = accepted; });
      }
      signal.throwIfAborted();
      const entryHistory = await observer.history(signal);
      terminal = true;
      this.progress(entry, candidateIndex, 'fetch');
      await fetchResult(client, this.store, projectId, id, candidateIndex, entryHistory, Date.now() - started, signal);
    } catch (error) {
      const rejected = error instanceof StudioError && error.appError.code === 'COMFY_PROMPT_REJECTED';
      const reason = controller.signal.aborted ? controller.signal.reason :
        error === deadline.reason && deadline.aborted ? new StudioError(makeError('COMFY_TIMEOUT')) : error;
      if (!terminal && !rejected) {
        try {
          await stopPrompt(client, promptId);
        } catch (stopError) {
          const mapped = appError(reason);
          console.warn('[generation] ComfyUI 作业未确认中断：' + describeError(stopError));
          throw new PromptCleanupError(makeError(mapped.code, [
            mapped.detail ?? mapped.message, '无法确认 ComfyUI 作业已停止：' + describeError(stopError),
          ].join('\n'), { recovery: CLEANUP_RECOVERY }));
        }
      }
      throw reason;
    } finally {
      observer.stop();
    }
  }

  private async recover(entry: QueueEntry, client: ComfyClient): Promise<void> {
    const { id, projectId, comfyPromptIds, spec } = entry.job;
    const signal = entry.controller.signal;
    // Results are unique by candidate. The store separately deduplicates asset bytes by content.
    const project = await this.store.get(projectId);
    const saved = new Set(project.jobs[id].resultIds.map((resultId) => project.results[resultId]?.candidateIndex));
    const failed = entry.failedRecoveryCandidates ??= new Set();
    for (const candidateIndex of spec.seeds.keys()) {
      signal.throwIfAborted();
      if (saved.has(candidateIndex) || failed.has(candidateIndex)) continue;
      try {
        const promptId = comfyPromptIds[candidateIndex];
        const history = promptId ? await client.history(promptId, signal) : null;
        if (!history) {
          throw new StudioError(makeError('COMFY_INTERRUPTED', '重启后找不到候选的 ComfyUI 历史结果'));
        }
        this.progress(entry, candidateIndex, 'fetch');
        await fetchResult(client, this.store, projectId, id, candidateIndex, history, recordedDuration(history), signal);
      } catch (error) {
        signal.throwIfAborted();
        if (appError(error).code === 'COMFY_UNREACHABLE') throw error;
        failed.add(candidateIndex);
        this.recordFailure(entry, candidateIndex, error);
      }
    }
  }

  private recordFailure(entry: QueueEntry, index: number | null, error: unknown): void {
    const next = appError(error);
    const detail = (index === null ? '' : '候选 ' + (index + 1) + '：') + (next.detail ?? next.message);
    entry.job.error = { ...next, detail: [entry.job.error?.detail, detail].filter(Boolean).join('\n') };
  }
}

class PromptCleanupError extends StudioError {}

const CLEANUP_RECOVERY = '在 ComfyUI 中确认该作业已停止，再重新生成。';
