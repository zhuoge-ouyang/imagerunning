import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { ulid } from 'ulid';
import { refKey } from '@shared/constants';
import type { Angle, Job } from '@shared/types';
import { ComfyClient } from '../../src/main/comfy/client';
import { inspectConnection } from '../../src/main/comfy/connection';
import { recordedDuration } from '../../src/main/generation/execution';
import { GenerationQueue } from '../../src/main/generation/queue';
import { compileSpec } from '../../src/main/generation/spec';
import { defaultSettings } from '../../src/main/settings/pure';
import { FileProjectStore } from '../../src/main/store/file';
import front from '../fixtures/trial/dress-front.json';
import side from '../fixtures/trial/dress-side.json';
import back from '../fixtures/trial/dress-back-review.json';

// Manual GPU acceptance only. The caller acquires the main repository lock before enabling this case.
it.skipIf(process.env.T3_RUN_REAL !== '1')('T3 实机验收：三视图、候选缓存、一致性参考与超时', async () => {
  const repo = process.env.T3_PRIMARY_REPO;
  const references = process.env.T3_TRIAL_REFERENCES;
  if (!repo || !references) throw new Error('设置 T3_PRIMARY_REPO、T3_TRIAL_REFERENCES 后再启动验收');
  const lock = await readFile(join(repo, '.gpu.lock'), 'utf8');
  if (lock.trim() !== process.env.T3_GPU_LOCK || !lock.startsWith('T3 | ')) {
    throw new Error('主仓库 GPU 锁必须由当前 T3 验收持有');
  }

  const scratch = await mkdtemp(join(tmpdir(), 'T3-acceptance-'));
  const dir = resolve('../evidence/T3');
  const store = new FileProjectStore(scratch);
  const settings = defaultSettings({ dataDir: scratch, comfyInstallDir: '' });
  const client = new ComfyClient(settings.comfy.url);
  const queue = new GenerationQueue(store, async () => structuredClone(settings), () => undefined);
  try {
    const connection = await inspectConnection(settings.comfy.url, settings.comfy.model, false);
    expect(connection.ok, JSON.stringify(connection.checks)).toBe(true);
    const initialQueue = await client.queue();
    expect([...initialQueue.queue_pending, ...initialQueue.queue_running], '8189 上已有作业，请等其结束').toEqual([]);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'real-connection.json'), JSON.stringify(connection, null, 2) + '\n');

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

    const resume = process.env.T3_REAL_RESUME === '1';
    const timings = resume ? (await readFile(join(dir, 'real-timings.md'), 'utf8')).trimEnd().split('\n') : [
      '# T3 真机耗时',
      '',
      '尺寸跟随 Picture 1，固定种子从 5942031 开始。服务端耗时取历史事件，客户端耗时包含该候选提交和取回。',
      '',
      '| 样例 | 候选 | 种子 | 输出尺寸 | 服务端 (s) | 客户端 (s) | 节点 4 缓存 |',
      '|---|---:|---:|---|---:|---:|---|',
    ];
    const saveTimings = () => writeFile(join(dir, 'real-timings.md'), timings.join('\n') + '\n');
    const run = async (angle: Angle, candidates: number): Promise<Job> => {
      const [job] = await queue.enqueue(id, { kind: 'fitting', angles: [angle], candidates });
      const terminal = () => store.get(id).then((project) => project.jobs[job.id]);
      await vi.waitFor(async () => expect(['done', 'failed', 'canceled']).toContain((await terminal()).status), {
        timeout: 7 * 60_000, interval: 250,
      });
      return terminal();
    };
    const saveJob = async (job: Job, label: string, file: string) => {
      expect(job.error, JSON.stringify(job.error)).toBeNull();
      expect(job.resultIds).toHaveLength(job.spec.seeds.length);
      const project = await store.get(id);
      for (const [index, resultId] of job.resultIds.entries()) {
        const result = project.results[resultId];
        const asset = project.assets[result.assetId];
        const history = await client.history(job.comfyPromptIds[index]);
        if (!history) throw new Error('候选的 ComfyUI 历史被清空');
        const cached = history.status.messages.find(([event]) => event === 'execution_cached')?.[1].nodes;
        const encodeCached = Array.isArray(cached) && cached.includes('4');
        const serviceMs = recordedDuration(history);
        timings.push('| ' + label + ' | ' + (index + 1) + ' | ' + result.seed + ' | ' + asset.width + '×' + asset.height +
          ' | ' + (serviceMs / 1000).toFixed(2) + ' | ' + (result.durationMs / 1000).toFixed(2) + ' | ' + (encodeCached ? '是' : '否') + ' |');
        if (index > 0) expect(encodeCached).toBe(true);
        const suffix = index === 0 ? '' : '-c' + (index + 1);
        await copyFile(await store.assetPath(id, result.assetId, 'full'), join(dir, file + suffix + '.png'));
      }
      await saveTimings();
      return project.results[job.resultIds[0]].durationMs;
    };
    let backTime: number;
    if (resume) {
      // Resume the compare and timeout cases with the exact front image from the previous run.
      const timing = timings.find((line) => line.startsWith('| 背面 | 1 |'));
      const seconds = Number(timing?.split('|')[6]?.trim());
      expect(Number.isFinite(seconds) && seconds > 0, '缺少上轮真机背面耗时').toBe(true);
      backTime = seconds * 1000;
      const image = await readFile(join(dir, 'real-front.png'));
      await readFile(join(dir, 'real-back.png'));
      const snapshot = await store.get(id);
      const { spec } = compileSpec(snapshot, 'front', settings.comfy.model);
      const jobId = ulid();
      const resultId = ulid();
      const time = new Date().toISOString();
      spec.seeds = [snapshot.output.seed];
      const asset = await store.saveGeneratedAsset(id, image, { type: 'generated', jobId, resultId });
      await store.mutate(id, (project) => {
        project.jobs[jobId] = {
          id: jobId, projectId: id, spec, status: 'done', createdAt: time, startedAt: time, finishedAt: time,
          progress: null, comfyPromptIds: [], resultIds: [resultId], error: null,
        };
        project.results[resultId] = {
          id: resultId, jobId, kind: 'fitting', angle: 'front', target: null, assetId: asset.id, seed: snapshot.output.seed,
          candidateIndex: 0, hashes: spec.hashes, inferred: false, durationMs: 0, createdAt: time,
        };
        project.angles.front.selectedResultId = resultId;
        project.angles.front.review = 'pending';
      }, 'T3:resume-acceptance');
    } else {
      await saveJob(await run('front', 2), '正面', 'real-front');
      await saveJob(await run('side', 1), '侧面', 'real-side');
      backTime = await saveJob(await run('back', 1), '背面', 'real-back');
    }

    await store.applyEdit(id, { type: 'setReview', angle: 'front', review: 'approved' });
    await store.applyEdit(id, { type: 'setRefOverrides', angle: 'back', overrides: [{ op: 'include', key: refKey.result('front') }] });
    // T6 is pending. In this probe tell H3 what Picture 3 is through the test prompt.
    await store.applyEdit(id, {
      type: 'setPrompt',
      perAngle: { back: back.prompt['4'].inputs.prompt +
        ' Use <Picture 3> solely to match the dress colors to the approved front result. Keep the exact rear view from <Picture 1>.' },
    });
    const consistent = await run('back', 1);
    expect(consistent.spec.inputs.at(-1)).toMatchObject({ picture: 3, role: 'consistency' });
    const comparedTime = await saveJob(consistent, '背面加正面成片', 'real-back-consistency');
    timings.push('', '背面加正面成片的客户端耗时变化 ' + ((comparedTime - backTime) / 1000).toFixed(2) + ' 秒。');
    await saveTimings();

    const panels = await Promise.all(['real-back.png', 'real-back-consistency.png'].map((file) =>
      sharp(join(dir, file)).resize(512, 864, { fit: 'contain', background: '#ffffff' }).png().toBuffer(),
    ));
    await sharp({ create: { width: 1032, height: 864, channels: 3, background: '#e5e5e5' } })
      .composite([{ input: panels[0], top: 0, left: 0 }, { input: panels[1], top: 0, left: 520 }])
      .jpeg({ quality: 90 }).toFile(join(dir, 'real-back-comparison.jpg'));

    settings.comfy.jobTimeoutSec = 5;
    await store.applyEdit(id, { type: 'setOutput', patch: { seed: 5942444 } });
    const timedOut = await run('front', 1);
    const after = await client.queue();
    await writeFile(join(dir, 'real-timeout.json'), JSON.stringify({
      error: timedOut.error,
      pending: after.queue_pending.length,
      running: after.queue_running.length,
    }, null, 2) + '\n');
    expect(timedOut.error?.code).toBe('COMFY_TIMEOUT');
    expect([...after.queue_pending, ...after.queue_running]).toEqual([]);
  } finally {
    const { items } = await queue.snapshot();
    for (const { jobId } of items) await queue.cancel(jobId);
    await rm(scratch, { recursive: true });
  }
}, 30 * 60_000);
