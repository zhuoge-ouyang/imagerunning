/**
 * 总控真机检查：在真实模式下走完整生成链路（T2 存储 → T6 模板编译 → T3 队列 → 真实 ComfyUI），
 * 用试跑的连衣裙素材生成正、侧、背各 1 张，与 2026-11-14 的试跑成片并排对照。
 *
 * - 只有设置 STUDIO_REAL_COMFY=1 才运行；平时自动跳过。
 * - 运行时按协作规范第 4 节拿主仓库的 GPU 锁，结束后释放；不启动、不停止任何 ComfyUI。
 * - 可选环境变量：STUDIO_REAL_COMFY_URL（默认 http://127.0.0.1:8189）、STUDIO_TRIAL_DIR（试跑素材目录）、
 *   STUDIO_MAIN_REPO（主仓库，GPU 锁所在位置）。
 * - 结果写入 evidence/T6/real-template-check.jpg 与 .md。
 */
import { cp, mkdir, mkdtemp, open, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test } from '@playwright/test';
import sharp from 'sharp';
import type { GarmentStudioApi } from '../../src/shared/ipc';
import type { Project } from '../../src/shared/types';

const CLIENT_DIR = fileURLToPath(new URL('../..', import.meta.url));
const EVIDENCE_DIR = join(CLIENT_DIR, '..', 'evidence', 'T6');
const MAIN_REPO = process.env.STUDIO_MAIN_REPO ?? 'D:\\yunying_project\\aicg学习\\imagerunning';
const TRIAL_DIR = process.env.STUDIO_TRIAL_DIR ??
  'C:\\Users\\ouyan\\.codex\\visualizations\\2026\\11\\14\\01a1d8ce-f10b-7592-a4fa-de10b26b17c6\\dress-fitting';
const COMFY_URL = process.env.STUDIO_REAL_COMFY_URL ?? 'http://127.0.0.1:8189';
const ANGLES = ['front', 'side', 'back'] as const;
const TRIAL_RESULTS = { front: 'front.png', side: 'side.png', back: 'back-review.png' } as const;
const MODEL_WEARING = 'white tank top and black shorts';
const DRESS_NAME = 'blue-and-white short dress';
const DRESS_DESCRIPTION =
  'blue-and-white short dress: white high-neck floral lace upper panel with long fitted lace sleeves and rounded puff shoulders, ' +
  'ice-blue and white corset bodice with powder-blue boning, layered white ruffle skirt with lobed hem, ' +
  'powder-blue bows and long ribbon tails at the hips';

test.skip(process.env.STUDIO_REAL_COMFY !== '1', '需要真实 ComfyUI：设置 STUDIO_REAL_COMFY=1 才运行');
test.setTimeout(20 * 60_000);

async function tile(path: string, height: number): Promise<{ input: Buffer; width: number }> {
  const input = await sharp(path).resize({ height }).jpeg({ quality: 90 }).toBuffer();
  const { width } = await sharp(input).metadata();
  return { input, width: width ?? 0 };
}

async function label(text: string, width: number, height: number): Promise<Buffer> {
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
    `<rect width="100%" height="100%" fill="#ffffff"/>` +
    `<text x="12" y="${Math.round(height * 0.68)}" font-family="Arial, sans-serif" font-size="22" fill="#222">${text}</text></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

test('T6 模板真机三视图对照', async () => {
  const queue = await (await fetch(COMFY_URL + '/queue')).json() as { queue_running: unknown[]; queue_pending: unknown[] };
  expect(queue.queue_running.length + queue.queue_pending.length, 'ComfyUI 队列里还有其他任务').toBe(0);

  const lockPath = join(MAIN_REPO, '.gpu.lock');
  const lock = await open(lockPath, 'wx');
  await lock.write(`T6-real-check | 总控 | ${new Date().toISOString()}\n`);
  await lock.close();

  const root = await mkdtemp(join(tmpdir(), 'T6-real-'));
  const appDir = join(root, 'app');
  const junction = join(appDir, 'node_modules');
  const dataDir = join(root, 'data');
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await cp(join(CLIENT_DIR, 'out'), join(appDir, 'out'), { recursive: true });
    await cp(join(CLIENT_DIR, 'package.json'), join(appDir, 'package.json'));
    await symlink(join(CLIENT_DIR, 'node_modules'), junction, 'junction');
    await mkdir(join(appDir, '.dev-userdata'));
    await writeFile(join(appDir, '.dev-userdata', 'config.json'), JSON.stringify({
      dataDir,
      comfy: { url: COMFY_URL, autoStart: false },
      gpu: { checkOnStartup: false },
    }));

    const images: Record<string, string> = {};
    for (const name of ['model-front', 'model-side', 'model-back', 'dress-front', 'dress-side', 'dress-back']) {
      images[name] = (await readFile(join(TRIAL_DIR, 'references', name + '.png'))).toString('base64');
    }

    app = await electron.launch({
      args: [appDir],
      env: { ...(process.env as Record<string, string>), STUDIO_DEMO: '0', STUDIO_DATA_DIR: dataDir },
    });
    const page = await app.firstWindow();
    await expect(page.getByTitle('ComfyUI · 已连接')).toBeVisible({ timeout: 30_000 });

    const started = Date.now();
    const { projectId, jobIds } = await page.evaluate(async (args) => {
      const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
      const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const project = await api.projects.create({ name: 'T6 真机模板检查', outfitType: 'dress' });
      const id = project.id;
      const asset = async (name: string) =>
        (await api.assets.importBytes(id, bytes(args.images[name]!), name + '.png')).assets[0]!.id;
      await api.edit.apply(id, { type: 'setModelInfo', wearing: args.wearing });
      await api.edit.apply(id, { type: 'setGarmentInfo', garmentId: 'g1', name: args.name, description: args.description });
      for (const angle of args.angles) {
        await api.edit.apply(id, { type: 'assignSlot', target: { type: 'model' }, angle, assetId: await asset('model-' + angle) });
        await api.edit.apply(id, {
          type: 'assignSlot', target: { type: 'garment', garmentId: 'g1' }, angle, assetId: await asset('dress-' + angle),
        });
      }
      await api.edit.apply(id, { type: 'setSlotOptions', target: { type: 'model' }, angle: 'side', facing: 'right' });
      await api.edit.apply(id, { type: 'setOutput', patch: { candidates: 1, seedMode: 'fixed', seed: 5942031 } });
      const jobs = await api.generation.enqueue(id, { kind: 'fitting', angles: [...args.angles] });
      return { projectId: id, jobIds: jobs.map((job) => job.id) };
    }, { images, wearing: MODEL_WEARING, name: DRESS_NAME, description: DRESS_DESCRIPTION, angles: ANGLES });

    const finishedAt: Record<string, number> = {};
    let project!: Project;
    await expect.poll(async () => {
      project = await page.evaluate(async (id) =>
        (globalThis as unknown as { api: GarmentStudioApi }).api.projects.open(id), projectId);
      for (const jobId of jobIds) {
        const job = project.jobs[jobId];
        if (job && ['done', 'failed', 'canceled'].includes(job.status) && !(jobId in finishedAt)) {
          finishedAt[jobId] = Date.now();
        }
      }
      return jobIds.every((jobId) => jobId in finishedAt);
    }, { timeout: 15 * 60_000, intervals: [3000] }).toBe(true);

    const lines = [
      '# T6 模板真机检查',
      '',
      `运行时间 ${new Date().toISOString()}；ComfyUI ${COMFY_URL}；尺寸跟随 Picture 1；每角度 1 张，固定种子 5942031。`,
      '上排为 2026-11-14 试跑成片（背面为审核修订版），下排为 T6 模板经真实生成链路得到的结果。',
      '',
      '| 角度 | 作业状态 | 自入队起的完成时间 (s) |',
      '|---|---|---:|',
    ];
    const generated: Partial<Record<(typeof ANGLES)[number], string>> = {};
    for (const jobId of jobIds) {
      const job = project.jobs[jobId]!;
      const angle = job.spec.angle as (typeof ANGLES)[number];
      lines.push(`| ${angle} | ${job.status}${job.error ? '：' + job.error.message : ''} | ${((finishedAt[jobId]! - started) / 1000).toFixed(1)} |`);
      const result = job.resultIds.map((id) => project.results[id]).find(Boolean);
      if (result) generated[angle] = join(dataDir, 'projects', projectId, project.assets[result.assetId]!.file);
    }
    lines.push('', '## 实际提交的提示词', '');
    for (const jobId of jobIds) {
      const job = project.jobs[jobId]!;
      lines.push(`### ${job.spec.angle}`, '', '```text', job.spec.prompt, '```', '');
    }

    const height = 560;
    const rows: Array<{ title: string; paths: string[] }> = [
      { title: 'Trial 2026-11-14 (front / side / back-review)', paths: ANGLES.map((angle) => join(TRIAL_DIR, TRIAL_RESULTS[angle])) },
      { title: 'T6 templates via real pipeline (front / side / back)', paths: ANGLES.map((angle) => generated[angle] ?? '') },
    ];
    const composites: Array<{ input: Buffer; top: number; left: number }> = [];
    let y = 0;
    let boardWidth = 0;
    for (const row of rows) {
      const tiles = [];
      for (const path of row.paths) tiles.push(path ? await tile(path, height) : null);
      const rowWidth = tiles.reduce((sum, item) => sum + (item?.width ?? Math.round(height * 0.6)) + 12, 12);
      boardWidth = Math.max(boardWidth, rowWidth);
      composites.push({ input: await label(row.title, rowWidth, 40), top: y, left: 0 });
      let x = 12;
      for (const item of tiles) {
        if (item) composites.push({ input: item.input, top: y + 40, left: x });
        x += (item?.width ?? Math.round(height * 0.6)) + 12;
      }
      y += 40 + height + 12;
    }
    await mkdir(EVIDENCE_DIR, { recursive: true });
    await sharp({ create: { width: boardWidth, height: y, channels: 3, background: '#f4f5f7' } })
      .composite(composites).jpeg({ quality: 85 }).toFile(join(EVIDENCE_DIR, 'real-template-check.jpg'));
    await writeFile(join(EVIDENCE_DIR, 'real-template-check.md'), lines.join('\n') + '\n');

    for (const jobId of jobIds) expect(project.jobs[jobId]!.status, `作业 ${jobId}`).toBe('done');
  } finally {
    await app?.close().catch(() => undefined);
    // 先拆掉目录联接再删临时目录，绝不顺着联接删到 node_modules
    await unlink(junction).catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
    await rm(lockPath, { force: true });
  }
});
