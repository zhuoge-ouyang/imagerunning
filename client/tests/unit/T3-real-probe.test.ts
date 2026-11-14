import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { refKey } from '@shared/constants';
import type { Angle, Job } from '@shared/types';
import { ComfyClient } from '../../src/main/comfy/client';
import { inspectConnection } from '../../src/main/comfy/connection';
import { GenerationQueue } from '../../src/main/generation/queue';
import { defaultSettings } from '../../src/main/settings/pure';
import { MemoryProjectStore } from '../../src/main/store/memory';
import front from '../fixtures/trial/dress-front.json';
import side from '../fixtures/trial/dress-side.json';
import back from '../fixtures/trial/dress-back-review.json';

// Manual GPU acceptance only. A lock is acquired by the caller before enabling this case.
it.skipIf(process.env.T3_RUN_REAL !== '1')('T3 实机验收：三视图、三候选缓存及错误码', async () => {
  const repo = process.env.T3_PRIMARY_REPO;
  const references = process.env.T3_TRIAL_REFERENCES;
  if (!repo || !references) throw new Error('设置 T3_PRIMARY_REPO、T3_TRIAL_REFERENCES 后再启动验收');
  const lock = await readFile(join(repo, '.gpu.lock'), 'utf8');
  if (lock.trim() !== process.env.T3_GPU_LOCK || !lock.startsWith('T3 | ')) {
    throw new Error('主仓库 GPU 锁必须由当前 T3 验收持有');
  }

  const scratch = await mkdtemp(join(tmpdir(), 'T3-acceptance-'));
  const dir = resolve('../evidence/T3');
  const store = new MemoryProjectStore([], { rootDir: scratch });
  const settings = defaultSettings({ dataDir: scratch, comfyInstallDir: '' });
  const client = new ComfyClient(settings.comfy.url);
  const queue = new GenerationQueue(store, async () => structuredClone(settings), () => undefined);
  try {
    const connection = await inspectConnection(settings.comfy.url, settings.comfy.model, false);
    expect(connection.ok, JSON.stringify(connection.checks)).toBe(true);
    const { id } = await store.create({ name: '连衣裙试穿验收', outfitType: 'dress' });
    const angles = ['front', 'side', 'back'] as const;
    for (const angle of angles) {
      for (const prefix of ['model', 'dress'] as const) {
        const file = prefix + '-' + angle + '.png';
        const imported = await store.importBytes(id, await readFile(join(references, file)), file);
        await store.applyEdit(id, {
          type: 'assignSlot', angle, assetId: imported.assets[0].id,
          target: prefix === 'model' ? { type: 'model' } : { type: 'garment', garmentId: 'g1' },
        });
      }
    }
    await store.applyEdit(id, {
      type: 'setPrompt',
      perAngle: { front: front.prompt['4'].inputs.prompt, side: side.prompt['4'].inputs.prompt, back: back.prompt['4'].inputs.prompt },
    });
    await store.applyEdit(id, { type: 'setOutput', patch: { width: 768, height: 1280, seed: 5942031 } });
    const backOrder = Object.values(back.prompt)
      .flatMap((node) => 'image' in node.inputs ? [basename(String(node.inputs.image))] : []);
    if (backOrder.includes('dress-front.png')) {
      await store.mutate(id, (project) => {
        project.angles.back.refOverrides = [{ op: 'include', key: refKey.garmentView('g1', 'front') }];
      }, 'T3:acceptance');
    }
    await mkdir(dir, { recursive: true });
    const timing: string[] = [];

    const wait = async (job: Job) => {
      const terminal = () => store.get(id).then((project) => project.jobs[job.id]);
      await vi.waitFor(async () => expect(['done', 'failed', 'canceled']).toContain((await terminal()).status), {
        timeout: 7 * 60_000, interval: 250,
      });
      return terminal();
    };
    const run = async (angle: Angle, candidates: number) => {
      const [job] = await queue.enqueue(id, { kind: 'fitting', angles: [angle], candidates });
      return wait(job);
    };
    for (const angle of angles) {
      const job = await run(angle, angle === 'front' ? 3 : 1);
      expect(job.error, JSON.stringify(job.error)).toBeNull();
      const project = await store.get(id);
      for (const [index, resultId] of job.resultIds.entries()) {
        const result = project.results[resultId];
        const history = await client.history(job.comfyPromptIds[index]);
        const cached = history?.status.messages.find(([event]) => event === 'execution_cached')?.[1].nodes;
        const encodeCached = Array.isArray(cached) && cached.includes('4');
        if (index > 0) expect(encodeCached).toBe(true);
        timing.push(angle + '\t' + (index + 1) + '\t' + result.seed + '\t' + result.durationMs + '\t' + encodeCached);
        if (index === 0) await copyFile(await store.assetPath(id, result.assetId, 'full'), join(dir, angle + '.png'));
      }
      expect(job.resultIds).toHaveLength(job.spec.seeds.length);
      await writeFile(join(dir, '真实耗时.tsv'), ['角度\t候选\t种子\t队列耗时(ms)\t节点4缓存', ...timing, ''].join('\n'));
    }

    const incorrectModel = await inspectConnection(settings.comfy.url, { ...settings.comfy.model, unet: 't3-invalid-model.safetensors' }, false);
    expect(incorrectModel.checks[2].detail).toContain('COMFY_MODEL_MISSING');
    const signal = AbortSignal.timeout(5000);
    const rejected = client.submitPrompt(
      { '8': { class_type: 'T3NodeDoesNotExist', inputs: {} } },
      't3-fault-probe', 'd71974e6-c842-4418-83c4-91ccdad86cef', signal,
    );
    await expect(rejected).rejects.toMatchObject({ appError: { code: 'COMFY_PROMPT_REJECTED' } });

    await delay(100);
    settings.comfy.url = 'http://127.0.0.1:1';
    const disconnected = await run('front', 1);
    expect(disconnected.error?.code).toBe('COMFY_UNREACHABLE');
    const offline = await inspectConnection(settings.comfy.url, settings.comfy.model, false);
    expect(offline.checks[0].detail).toContain('COMFY_UNREACHABLE');

    settings.comfy.url = 'http://127.0.0.1:8189';
    settings.comfy.jobTimeoutSec = 5;
    await store.applyEdit(id, { type: 'setOutput', patch: { seed: 5942444 } });
    const timedOut = await run('front', 1);
    expect(timedOut.error?.code).toBe('COMFY_TIMEOUT');
    await writeFile(join(dir, '真实连接与故障.json'), JSON.stringify({
      connection, incorrectModel, missingNode: 'COMFY_PROMPT_REJECTED',
      disconnected: disconnected.error?.code,
      offline: offline.checks[0],
      timeout: timedOut.error?.code,
    }, null, 2) + '\n');
  } finally {
    const { items } = await queue.snapshot();
    for (const { jobId } of items) await queue.cancel(jobId);
    await rm(scratch, { recursive: true });
  }
}, 30 * 60_000);
