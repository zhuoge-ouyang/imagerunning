import { randomUUID } from 'node:crypto';
import { ulid } from 'ulid';
import { ANGLES } from '@shared/constants';
import { isAppError, makeError, StudioError, type AppError } from '@shared/errors';
import type { GenerateRequest, StudioEvents } from '@shared/ipc';
import type { AppSettings, Id, Job, JobProgress, JobStatus, Project, QueueSnapshot } from '@shared/types';
import { ComfyClient, describeError } from '../comfy/client';
import { ComfyProgress } from '../comfy/progress';
import type { ProjectStore } from '../store';
import { fetchResult, phaseForNode, recordedDuration, referenceBytes, stopPrompt } from './execution';
import { activeJob, requireReady } from './readiness';
import { buildSeeds, compileSpec, validateAngle } from './spec';
import { buildWorkflow, uploadFolder } from './workflow';

interface QueueEntry {
  job: Job;
  projectName: string;
  controller: AbortController;
  task?: Promise<void>;
}

type Publish = <E extends keyof StudioEvents>(event: E, payload: StudioEvents[E]) => void;

function appError(error: unknown): AppError {
  if (error instanceof StudioError) return error.appError;
  if (isAppError(error)) return error;
  return makeError('UNKNOWN', describeError(error));
}

export class GenerationQueue {
  private readonly entries = new Map<Id, QueueEntry>();
  private initialized: Promise<void> | undefined;
  private draining: Promise<void> | undefined;

  constructor(
    private readonly store: ProjectStore,
    private readonly settings: () => Promise<AppSettings>,
    private readonly publish: Publish,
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
    const summaries = await this.store.list();
    const projects = await Promise.all(summaries.map(({ id }) => this.store.get(id)));
    const pending = projects.flatMap((project) => Object.values(project.jobs)
      .filter(activeJob)
      .map((job) => ({ projectName: project.name, job, controller: new AbortController() })));
    const startedFirst = (status: JobStatus) => status === 'queued' ? 1 : 0;
    pending.sort((a, b) => startedFirst(a.job.status) - startedFirst(b.job.status) ||
      a.job.createdAt.localeCompare(b.job.createdAt) || a.job.id.localeCompare(b.job.id));
    for (const entry of pending) this.entries.set(entry.job.id, entry);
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
    const { comfy } = await this.settings();
    const jobs: Job[] = [];
    // Recheck on the same draft that receives the jobs, so concurrent enqueue calls cannot duplicate an angle.
    const project = await this.store.mutate(projectId, (draft) => {
      const createdAt = new Date().toISOString();
      for (const angle of ANGLES.filter((value) => requested.has(value))) {
        const { spec } = compileSpec(draft, angle, comfy.model);
        requireReady(draft, spec);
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
      await this.finish(entry, 'canceled');
      this.entries.delete(jobId);
      this.changed();
    }
  }

  async snapshot(): Promise<QueueSnapshot> {
    await this.initialize();
    return this.currentSnapshot();
  }

  private currentSnapshot(): QueueSnapshot {
    return {
      items: Array.from(this.entries.values(), ({ job, projectName }) => ({
        jobId: job.id, projectId: job.projectId, projectName, kind: job.spec.kind,
        angle: job.spec.angle, status: job.status, progress: job.progress,
      })),
    };
  }

  private changed(): void {
    this.publish('queue:changed', this.currentSnapshot());
  }

  private async update(entry: QueueEntry, change: (job: Job, draft: Project) => void): Promise<void> {
    const { id, projectId } = entry.job;
    const project = await this.store.mutate(projectId, (draft) => change(draft.jobs[id], draft), 'generation:job');
    entry.job = { ...project.jobs[id], progress: entry.job.progress };
  }

  private progress(entry: QueueEntry, candidateIndex: number, phase: JobProgress['phase'], step = 0, steps = 0): void {
    const { id, projectId, spec } = entry.job;
    const progress = { candidate: candidateIndex + 1, candidates: spec.seeds.length, phase, step, steps };
    entry.job.progress = progress;
    this.publish('job:progress', { jobId: id, projectId, progress });
    this.changed();
  }

  private async finish(entry: QueueEntry, outcome?: 'canceled'): Promise<void> {
    await this.update(entry, (job) => {
      job.status = outcome ?? (job.resultIds.length ? 'done' : 'failed');
      job.finishedAt = new Date().toISOString();
      job.progress = null;
    });
    entry.job.progress = null;
  }

  private startDrain(): void {
    if (this.draining) return;
    this.draining = this.drain().catch((error: unknown) => {
      console.error('[generation] 队列调度失败：' + describeError(error));
    }).finally(() => {
      this.draining = undefined;
      if ([...this.entries.values()].some((entry) => !entry.controller.signal.aborted || entry.task)) this.startDrain();
    });
  }

  private async drain(): Promise<void> {
    for (;;) {
      const entry = [...this.entries.values()].find((item) => !item.controller.signal.aborted);
      if (!entry) return;
      entry.task = this.run(entry).catch((error: unknown) => {
        console.error('[generation] 无法保存作业 ' + entry.job.id + ' 的最终状态：' + describeError(error));
      });
      await entry.task;
      this.entries.delete(entry.job.id);
      this.changed();
    }
  }

  private async run(entry: QueueEntry): Promise<void> {
    const signal = entry.controller.signal;
    try {
      const { comfy } = await this.settings();
      signal.throwIfAborted();
      const client = new ComfyClient(comfy.url);
      if (entry.job.status === 'queued') {
        await this.execute(entry, client, comfy.jobTimeoutSec);
      } else {
        await this.recover(entry, client);
      }
    } catch (error) {
      if (!signal.aborted || error !== signal.reason) await this.recordFailure(entry, null, error);
    }
    await this.finish(entry, signal.aborted ? 'canceled' : undefined);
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
          await this.recordFailure(entry, candidateIndex, error);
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
    const deadline = AbortSignal.timeout(Math.ceil(timeoutSec * 1000));
    const signal = AbortSignal.any([controller.signal, deadline]);
    let promptId: string = randomUUID();
    // Persist the client-assigned id before sending so a crash between submit and response can be recovered.
    await this.update(entry, (job) => { job.comfyPromptIds[candidateIndex] = promptId; });
    signal.throwIfAborted();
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
    const started = Date.now();
    let terminal = false;
    try {
      // Let the bounded POST settle before canceling. A response can arrive just after a cancellation.
      const accepted = await client.submitPrompt(prompt, progress.clientId, promptId, AbortSignal.timeout(10_000));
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
        deadline.aborted ? new StudioError(makeError('COMFY_TIMEOUT')) : error;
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
    const project = await this.store.get(projectId);
    const saved = new Set(entry.job.resultIds.map((resultId) => project.results[resultId]?.candidateIndex));
    for (const candidateIndex of spec.seeds.keys()) {
      signal.throwIfAborted();
      if (saved.has(candidateIndex)) continue;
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
        const failed = appError(error);
        await this.recordFailure(entry, candidateIndex, failed.code === 'COMFY_UNREACHABLE'
          ? new StudioError(makeError('COMFY_INTERRUPTED', describeError(error)))
          : error);
      }
    }
  }

  private async recordFailure(entry: QueueEntry, index: number | null, error: unknown): Promise<void> {
    const next = appError(error);
    const detail = (index === null ? '' : '候选 ' + (index + 1) + '：') + (next.detail ?? next.message);
    await this.update(entry, (job) => {
      job.error = { ...next, detail: [job.error?.detail, detail].filter(Boolean).join('\n') };
    });
  }
}

class PromptCleanupError extends StudioError {}

const CLEANUP_RECOVERY = '在 ComfyUI 中确认该作业已停止，再重新生成。';
