/**
 * 总控画质与还原度实验（P0-3，2026-11-15）：真实模式 + 真实 ComfyUI，只做连衣裙正面，按顺序生成 A–E 五组，
 * 对比分辨率（1024 / 2K / 1536×2560）、服装描述准确度、「结构以参考图为准」规则对脸部清晰度和领口结构的影响。
 *
 * - 只有同时设置 STUDIO_REAL_COMFY=1 和 STUDIO_QUALITY_CHECK=1 才运行；平时自动跳过。
 * - 运行时持主仓库 GPU 锁；不启动、不停止任何 ComfyUI。
 * - 原尺寸 PNG 写到主仓库 spike/outputs/p03/（不入库）；对照图与说明写到 evidence/P0-3/。
 */
import { copyFile, cp, mkdir, mkdtemp, open, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test } from '@playwright/test';
import sharp from 'sharp';
import type { GarmentStudioApi } from '../../src/shared/ipc';
import type { Project } from '../../src/shared/types';

const CLIENT_DIR = fileURLToPath(new URL('../..', import.meta.url));
const EVIDENCE_DIR = join(CLIENT_DIR, '..', 'evidence', 'P0-3');
const MAIN_REPO = process.env.STUDIO_MAIN_REPO ?? 'D:\\yunying_project\\aicg学习\\imagerunning';
const RAW_DIR = join(MAIN_REPO, 'spike', 'outputs', 'p03');
const TRIAL_DIR = process.env.STUDIO_TRIAL_DIR ??
  'C:\\Users\\ouyan\\.codex\\visualizations\\2026\\11\\14\\01a1d8ce-f10b-7592-a4fa-de10b26b17c6\\dress-fitting';
const COMFY_URL = process.env.STUDIO_REAL_COMFY_URL ?? 'http://127.0.0.1:8189';

const GENERIC =
  'blue-and-white short dress: white high-neck floral lace upper panel with long fitted lace sleeves and rounded puff shoulders, ' +
  'ice-blue and white corset bodice with powder-blue boning, layered white ruffle skirt with lobed hem, ' +
  'powder-blue bows and long ribbon tails at the hips';
const STRUCTURED =
  'blue-and-white short dress. Neckline: a high white floral-lace stand collar with a small oval cameo pendant at the front of the collar; ' +
  'directly below the collar a rounded keyhole cut-out shows bare skin down to the sweetheart top edge of the corset, framed by a narrow ' +
  'lace yoke that continues over the shoulders into the sleeves. Sleeves: rounded puff shoulders and long fitted floral-lace sleeves. ' +
  'Bodice: opaque white corset with powder-blue boning channels and a row of small center-front hooks. Skirt: layered white ruffles ' +
  'with a lobed hem. Trims: powder-blue satin bows at both hips with long ribbon tails.';
const PRIORITY =
  'Treat <Picture 2> as the authority for garment construction. Reproduce its exact neckline shape, openings and cut-outs, closures, ' +
  'seams and trim placement. Never fill an opening or cut-out with fabric, and never add panels that are not in <Picture 2>.';

const VARIANTS = [
  { id: 'A-1024-generic', width: 0, height: 0, description: GENERIC, common: '' },
  { id: 'B-2k-generic', width: 1216, height: 2048, description: GENERIC, common: '' },
  { id: 'C-2k-structured', width: 1216, height: 2048, description: STRUCTURED, common: '' },
  { id: 'D-2k-structured-priority', width: 1216, height: 2048, description: STRUCTURED, common: PRIORITY },
  { id: 'E-1536x2560-structured-priority', width: 1536, height: 2560, description: STRUCTURED, common: PRIORITY },
] as const;

test.skip(process.env.STUDIO_REAL_COMFY !== '1' || process.env.STUDIO_QUALITY_CHECK !== '1',
  '需要真实 ComfyUI：设置 STUDIO_REAL_COMFY=1 和 STUDIO_QUALITY_CHECK=1 才运行');
test.setTimeout(30 * 60_000);

test('P0-3 画质与还原度实验（正面 A–E）', async () => {
  const queue = await (await fetch(COMFY_URL + '/queue')).json() as { queue_running: unknown[]; queue_pending: unknown[] };
  expect(queue.queue_running.length + queue.queue_pending.length, 'ComfyUI 队列里还有其他任务').toBe(0);

  const lockPath = join(MAIN_REPO, '.gpu.lock');
  const lock = await open(lockPath, 'wx');
  await lock.write(`P0-3-quality | 总控 | ${new Date().toISOString()}\n`);
  await lock.close();

  const root = await mkdtemp(join(tmpdir(), 'P03-'));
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
      dataDir, comfy: { url: COMFY_URL, autoStart: false }, gpu: { checkOnStartup: false },
    }));
    const modelFront = (await readFile(join(TRIAL_DIR, 'references', 'model-front.png'))).toString('base64');
    const dressFront = (await readFile(join(TRIAL_DIR, 'references', 'dress-front.png'))).toString('base64');

    app = await electron.launch({
      args: [appDir],
      env: { ...(process.env as Record<string, string>), STUDIO_DEMO: '0', STUDIO_DATA_DIR: dataDir },
    });
    const page = await app.firstWindow();
    await expect(page.getByTitle('ComfyUI · 已连接')).toBeVisible({ timeout: 30_000 });

    const projectId = await page.evaluate(async (args) => {
      const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
      const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const project = await api.projects.create({ name: 'P0-3 画质实验', outfitType: 'dress' });
      const id = project.id;
      const model = (await api.assets.importBytes(id, bytes(args.modelFront), 'model-front.png')).assets[0]!.id;
      const dress = (await api.assets.importBytes(id, bytes(args.dressFront), 'dress-front.png')).assets[0]!.id;
      await api.edit.apply(id, { type: 'setModelInfo', wearing: 'white tank top and black shorts' });
      await api.edit.apply(id, { type: 'setGarmentInfo', garmentId: 'g1', name: 'blue-and-white short dress' });
      await api.edit.apply(id, { type: 'assignSlot', target: { type: 'model' }, angle: 'front', assetId: model });
      await api.edit.apply(id, { type: 'assignSlot', target: { type: 'garment', garmentId: 'g1' }, angle: 'front', assetId: dress });
      for (const angle of ['side', 'back'] as const) await api.edit.apply(id, { type: 'setAngleEnabled', angle, enabled: false });
      return id;
    }, { modelFront, dressFront });

    await mkdir(RAW_DIR, { recursive: true });
    await mkdir(EVIDENCE_DIR, { recursive: true });
    const rows: string[] = [];
    const prompts: string[] = [];
    const outputs: Array<{ id: string; path: string }> = [];
    for (const variant of VARIANTS) {
      const started = Date.now();
      const jobId = await page.evaluate(async (args) => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        await api.edit.apply(args.id, { type: 'setGarmentInfo', garmentId: 'g1', description: args.variant.description });
        await api.edit.apply(args.id, { type: 'setPrompt', common: args.variant.common });
        await api.edit.apply(args.id, {
          type: 'setOutput',
          patch: { width: args.variant.width, height: args.variant.height, candidates: 1, seedMode: 'fixed', seed: 5942031 },
        });
        const [job] = await api.generation.enqueue(args.id, { kind: 'fitting', angles: ['front'] });
        return job!.id;
      }, { id: projectId, variant });

      let project!: Project;
      await expect.poll(async () => {
        project = await page.evaluate(async (id) =>
          (globalThis as unknown as { api: GarmentStudioApi }).api.projects.open(id), projectId);
        const status = project.jobs[jobId]?.status;
        return status === 'done' || status === 'failed' || status === 'canceled';
      }, { timeout: 8 * 60_000, intervals: [3000] }).toBe(true);

      const job = project.jobs[jobId]!;
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const result = job.resultIds.map((id) => project.results[id]).find(Boolean);
      let size = '—';
      if (result) {
        const source = join(dataDir, 'projects', projectId, project.assets[result.assetId]!.file);
        const target = join(RAW_DIR, variant.id + '.png');
        await copyFile(source, target);
        const meta = await sharp(target).metadata();
        size = `${meta.width}×${meta.height}`;
        outputs.push({ id: variant.id, path: target });
        await sharp(target).jpeg({ quality: 92 }).toFile(join(EVIDENCE_DIR, variant.id + '.jpg'));
      }
      rows.push(`| ${variant.id} | ${variant.width ? `${variant.width}×${variant.height}` : '跟随 Picture 1'} | ${size} | ${job.status}${job.error ? '：' + job.error.message : ''} | ${seconds} |`);
      prompts.push(`### ${variant.id}`, '', '```text', job.spec.prompt, '```', '');
    }

    // 脸部与领口：按相对位置裁切，各自保持原始像素，不缩小
    const box = { left: 0.30, top: 0.05, width: 0.40, height: 0.28 };
    const crops: Array<{ input: Buffer; width: number; height: number }> = [];
    for (const { path } of [{ path: join(TRIAL_DIR, 'front.png') }, ...outputs]) {
      const meta = await sharp(path).metadata();
      const w = meta.width ?? 0;
      const h = meta.height ?? 0;
      const region = {
        left: Math.round(box.left * w), top: Math.round(box.top * h),
        width: Math.round(box.width * w), height: Math.round(box.height * h),
      };
      const input = await sharp(path).extract(region).png().toBuffer();
      crops.push({ input, width: region.width, height: region.height });
    }
    const boardHeight = Math.max(...crops.map(({ height }) => height));
    const boardWidth = crops.reduce((sum, { width }) => sum + width + 12, 12);
    let x = 12;
    const composites = crops.map(({ input, width }) => {
      const item = { input, top: 0, left: x };
      x += width + 12;
      return item;
    });
    await sharp({ create: { width: boardWidth, height: boardHeight, channels: 3, background: '#ffffff' } })
      .composite(composites).jpeg({ quality: 92 }).toFile(join(EVIDENCE_DIR, 'face-neck-native.jpg'));

    await writeFile(join(EVIDENCE_DIR, 'experiment.md'), [
      '# P0-3 画质与还原度实验（正面）',
      '',
      `运行时间 ${new Date().toISOString()}；ComfyUI ${COMFY_URL}；每组 1 张，固定种子 5942031；模特底图 917×1536，连衣裙正面参考 475×605。`,
      '`face-neck-native.jpg` 从左到右：试跑成片（768×1280），然后按下表顺序排列；每块都是原始像素裁切，没有缩放。',
      '',
      '| 组 | 请求尺寸 | 实际输出 | 状态 | 自入队起耗时 (s) |',
      '|---|---|---|---|---:|',
      ...rows,
      '',
      '## 实际提交的提示词',
      '',
      ...prompts,
    ].join('\n') + '\n');

    expect(outputs.length, '至少 A–D 四组成功').toBeGreaterThanOrEqual(4);
  } finally {
    await app?.close().catch(() => undefined);
    // 先拆掉目录联接再删临时目录，绝不顺着联接删到 node_modules
    await unlink(junction).catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
    await rm(lockPath, { force: true });
  }
});
