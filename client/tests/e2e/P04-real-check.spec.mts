/**
 * 总控真机检查（P0-4，2026-11-15）：T8 开工前，用用户新上传的 3:4 模特底图和新连衣裙素材，
 * 按 D17、D18 的默认出片设置（1344×1792、每角度 2 张候选、固定种子）走完整的真实生成链路，只出正面。
 * 目的：确认新尺寸下的清晰度、结构还原，以及新素材在就绪检查里的提醒是否符合预期。
 *
 * - 只有同时设置 STUDIO_REAL_COMFY=1 和 STUDIO_P04_CHECK=1 才运行；平时自动跳过。
 * - 运行时持主仓库 GPU 锁；不启动、不停止任何 ComfyUI。
 * - 素材读自主仓库 data/samples/（不入库）；原尺寸 PNG 写到 spike/outputs/p04/（不入库）；对照图与说明写到 evidence/P0-4/。
 * - 通用补充故意留空，观察默认设置下模型是否会自己加项链（服装正面图里人台戴着珍珠项链）或给光脚的模特加鞋。
 * - STUDIO_P04_VARIANT=split：把只在背面可见的「Closures」一行移出服装描述（实际使用时应写进「背面补充」），
 *   其余完全相同。用来验证「描述里写了后中拉链，正面就画出拉链」。产物文件名带 -split。
 * - STUDIO_P04_VARIANT=fit：在 split 基础上，把长度（按身体部位）、腰线、裙摆蓬度和颜色冷暖写成可量化的说法。
 * - STUDIO_P04_VARIANT=fit-rule：在 fit 基础上，通用补充加一条「参考是人台照，长度和蓬度按描述还原」的规则。
 *   这两组来自用户反馈：成片裙长到膝、蓬度不足、颜色偏暖（P0-5）。
 */
import { copyFile, cp, mkdir, mkdtemp, open, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test } from '@playwright/test';
import sharp from 'sharp';
import type { GarmentStudioApi } from '../../src/shared/ipc';
import type { Project, Readiness } from '../../src/shared/types';

const CLIENT_DIR = fileURLToPath(new URL('../..', import.meta.url));
const EVIDENCE_DIR = join(CLIENT_DIR, '..', 'evidence', 'P0-4');
const MAIN_REPO = process.env.STUDIO_MAIN_REPO ?? 'D:\\yunying_project\\aicg学习\\imagerunning';
const RAW_DIR = join(MAIN_REPO, 'spike', 'outputs', 'p04');
const SAMPLES = join(MAIN_REPO, 'data', 'samples');
const MODEL_FRONT = join(SAMPLES, 'model-3x4', '模特1正面.png');
const DRESS_FRONT = join(SAMPLES, 'dress-hd', '全身', '正面.jpg');
const COMFY_URL = process.env.STUDIO_REAL_COMFY_URL ?? 'http://127.0.0.1:8189';

const VARIANTS = ['base', 'split', 'fit', 'fit-rule'] as const;
const VARIANT = VARIANTS.find((name) => name === process.env.STUDIO_P04_VARIANT) ?? 'base';
const SUFFIX = VARIANT === 'base' ? '' : '-' + VARIANT;

/** 按 D17 分节写法写的描述：第一行概括，之后每节一行；看不准的地方写成「likely」，不当成事实 */
const DESCRIPTION_LINES = [
  'Dusty-pink mini dress with a fitted bodice and a full, rounded flared skirt that ends above the knee.',
  'Neckline & openings: wide square neckline with crisp straight edges.',
  'Closures: a straight center-back seam, likely a concealed zipper (visible only from the back).',
  'Sleeves: short tulip puff sleeves with overlapping petal-shaped layers that wrap over the shoulders like a small cropped shrug.',
  'Bodice: fitted bodice with a curved, slightly V-shaped seam under the bust and curved princess seams; a narrow flat center-front panel runs from the bust seam down to the hem.',
  'Skirt: the side panels are gathered at the hips and flare out into a full, rounded skirt; the center-front panel stays flat.',
  "Trims: seven small pink ribbon bows with a rhinestone center: one at each corner of the square neckline, one at center front just below the bust seam, one on each hip, one at center front on the lower skirt, and one near the hem on the wearer's left.",
  'Fabric: smooth, opaque matte pink twill with a soft sheen; no lace.',
];
/** 长度按身体部位写、蓬度给出比例、颜色写明冷暖（用户反馈：「膝盖以上」被画成到膝，蓬度不足，颜色偏暖） */
const FIT_LINES = [
  'Dusty lilac-pink very short mini dress with a deeply cinched natural waist and a very full, stiff dome-shaped skirt that ends at upper-to-mid thigh, far above the knee.',
  'Neckline & openings: wide square neckline with crisp straight edges.',
  DESCRIPTION_LINES[3]!,
  'Bodice: short fitted bodice that ends at the natural waist (not a dropped waist), with a curved, slightly V-shaped seam under the bust and curved princess seams; a narrow flat center-front panel runs from the bust seam down to the hem.',
  'Skirt: very short; the hem sits at upper-to-mid thigh, about one hand-width below the crotch, with most of the thigh and the whole knee bare. The side panels are densely gathered at the high hip and puff out into a dome held up by a petticoat, about three times as wide at the hem as at the waist; the center-front panel stays flat.',
  DESCRIPTION_LINES[6]!,
  'Fabric: smooth, opaque matte twill in a cool dusty lilac-pink (mauve) with a slight purple undertone, not a warm pink or peach; soft sheen; no lace.',
];
const RULE = 'The dress reference is photographed on a mannequin. Reproduce the garment length relative to the wearer\'s legs and the skirt fullness exactly as described; do not lengthen the skirt, lower the waist, or reduce the fullness to fit the body.';
const DESCRIPTION = (VARIANT === 'fit' || VARIANT === 'fit-rule' ? FIT_LINES : DESCRIPTION_LINES)
  .filter((line) => VARIANT === 'base' || !line.startsWith('Closures:'))
  .join('\n');
const COMMON = VARIANT === 'fit-rule' ? RULE : '';

test.skip(process.env.STUDIO_REAL_COMFY !== '1' || process.env.STUDIO_P04_CHECK !== '1',
  '需要真实 ComfyUI：设置 STUDIO_REAL_COMFY=1 和 STUDIO_P04_CHECK=1 才运行');
test.setTimeout(20 * 60_000);

test(`P0-4 新素材正面真机检查（默认 1344×1792，${VARIANT}）`, async () => {
  const queue = await (await fetch(COMFY_URL + '/queue')).json() as { queue_running: unknown[]; queue_pending: unknown[] };
  expect(queue.queue_running.length + queue.queue_pending.length, 'ComfyUI 队列里还有其他任务').toBe(0);

  const lockPath = join(MAIN_REPO, '.gpu.lock');
  const lock = await open(lockPath, 'wx');
  await lock.write(`P0-4-real-check-${VARIANT} | 总控 | ${new Date().toISOString()}\n`);
  await lock.close();

  const root = await mkdtemp(join(tmpdir(), 'P04-'));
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
    const modelFront = (await readFile(MODEL_FRONT)).toString('base64');
    const dressFront = (await readFile(DRESS_FRONT)).toString('base64');

    app = await electron.launch({
      args: [appDir],
      env: { ...(process.env as Record<string, string>), STUDIO_DEMO: '0', STUDIO_DATA_DIR: dataDir },
    });
    const page = await app.firstWindow();
    await expect(page.getByTitle('ComfyUI · 已连接')).toBeVisible({ timeout: 30_000 });

    const setup = await page.evaluate(async (args) => {
      const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
      const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const project = await api.projects.create({ name: 'P0-4 新素材正面', outfitType: 'dress' });
      const id = project.id;
      const modelImport = await api.assets.importBytes(id, bytes(args.modelFront), 'model-front.png');
      const dressImport = await api.assets.importBytes(id, bytes(args.dressFront), 'dress-front.jpg');
      const model = modelImport.assets[0]!.id;
      const dress = dressImport.assets[0]!.id;
      await api.edit.apply(id, { type: 'setModelInfo', wearing: 'white ribbed tank top and black shorts' });
      await api.edit.apply(id, { type: 'setGarmentInfo', garmentId: 'g1', name: 'dusty-pink mini dress', description: args.description });
      if (args.common) await api.edit.apply(id, { type: 'setPrompt', common: args.common });
      await api.edit.apply(id, { type: 'assignSlot', target: { type: 'model' }, angle: 'front', assetId: model });
      await api.edit.apply(id, { type: 'assignSlot', target: { type: 'garment', garmentId: 'g1' }, angle: 'front', assetId: dress });
      for (const angle of ['side', 'back'] as const) await api.edit.apply(id, { type: 'setAngleEnabled', angle, enabled: false });
      const readiness = await api.generation.readiness(id);
      const opened = await api.projects.open(id);
      return {
        id, readiness, output: opened.output,
        importWarnings: [...modelImport.warnings, ...dressImport.warnings].map(({ message }) => message),
      };
    }, { modelFront, dressFront, description: DESCRIPTION, common: COMMON }) as {
      id: string; readiness: Readiness; output: Project['output']; importWarnings: string[];
    };

    const front = setup.readiness.angles.front;
    expect(front.blockers, '正面应当就绪').toEqual([]);
    expect(setup.output, '新任务应当用 D17 的默认出片设置').toMatchObject({ width: 1344, height: 1792, candidates: 2 });

    const started = Date.now();
    const jobId = await page.evaluate(async (id) => {
      const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
      const [job] = await api.generation.enqueue(id, { kind: 'fitting', angles: ['front'] });
      return job!.id;
    }, setup.id);

    let project!: Project;
    await expect.poll(async () => {
      project = await page.evaluate(async (id) =>
        (globalThis as unknown as { api: GarmentStudioApi }).api.projects.open(id), setup.id);
      const status = project.jobs[jobId]?.status;
      return status === 'done' || status === 'failed' || status === 'canceled';
    }, { timeout: 10 * 60_000, intervals: [3000] }).toBe(true);
    const seconds = ((Date.now() - started) / 1000).toFixed(1);

    const job = project.jobs[jobId]!;
    await mkdir(RAW_DIR, { recursive: true });
    await mkdir(EVIDENCE_DIR, { recursive: true });
    const outputs: Array<{ path: string; seed: number | string; size: string }> = [];
    for (const [index, resultId] of job.resultIds.entries()) {
      const result = project.results[resultId];
      if (!result) continue;
      const source = join(dataDir, 'projects', setup.id, project.assets[result.assetId]!.file);
      const target = join(RAW_DIR, `front${SUFFIX}-${index + 1}.png`);
      await copyFile(source, target);
      const meta = await sharp(target).metadata();
      outputs.push({ path: target, seed: job.spec.seeds[index] ?? '—', size: `${meta.width}×${meta.height}` });
    }

    // 总览：模特底图 | 连衣裙正面 | 各候选，统一缩放到 1200 像素高
    const height = 1200;
    const panels = await Promise.all([MODEL_FRONT, DRESS_FRONT, ...outputs.map(({ path }) => path)].map(async (path) => {
      const { data, info } = await sharp(path).resize({ height }).png().toBuffer({ resolveWithObject: true });
      return { input: data, width: info.width };
    }));
    let x = 16;
    const overview = panels.map(({ input, width }) => {
      const item = { input, top: 16, left: x };
      x += width + 16;
      return item;
    });
    await sharp({ create: { width: x, height: height + 32, channels: 3, background: '#ffffff' } })
      .composite(overview).jpeg({ quality: 90 }).toFile(join(EVIDENCE_DIR, `overview${SUFFIX}.jpg`));

    // 脸部与领口：按相对位置裁切，保持原始像素，不缩放
    const box = { left: 0.28, top: 0.03, width: 0.44, height: 0.33 };
    const crops = await Promise.all(outputs.map(async ({ path }) => {
      const meta = await sharp(path).metadata();
      const region = {
        left: Math.round(box.left * meta.width!), top: Math.round(box.top * meta.height!),
        width: Math.round(box.width * meta.width!), height: Math.round(box.height * meta.height!),
      };
      return { input: await sharp(path).extract(region).png().toBuffer(), ...region };
    }));
    if (crops.length) {
      let cx = 12;
      const items = crops.map(({ input, width }) => {
        const item = { input, top: 12, left: cx };
        cx += width + 12;
        return item;
      });
      await sharp({ create: { width: cx, height: Math.max(...crops.map((c) => c.height)) + 24, channels: 3, background: '#ffffff' } })
        .composite(items).jpeg({ quality: 92 }).toFile(join(EVIDENCE_DIR, `face-neck-native${SUFFIX}.jpg`));
    }

    const modelMeta = await sharp(MODEL_FRONT).metadata();
    const dressMeta = await sharp(DRESS_FRONT).metadata();
    await writeFile(join(EVIDENCE_DIR, `check${SUFFIX}.md`), [
      `# P0-4 新素材正面真机检查（${{ base: '完整描述', split: '描述里去掉背面才可见的闭合件', fit: '长度、蓬度、颜色写成可量化的说法', 'fit-rule': 'fit 加人台规则' }[VARIANT]}）`,
      `通用补充：${COMMON || '（空）'}`,
      '',
      `运行时间 ${new Date().toISOString()}；ComfyUI ${COMFY_URL}。`,
      `素材：模特正面 ${modelMeta.width}×${modelMeta.height}（data/samples/model-3x4/模特1正面.png），连衣裙正面 ${dressMeta.width}×${dressMeta.height}（data/samples/dress-hd/全身/正面.jpg）。只送这两张参考，通用补充留空。`,
      `出片设置：${setup.output.width}×${setup.output.height}，每角度 ${setup.output.candidates} 张，种子模式 ${setup.output.seedMode}。`,
      `作业状态：${job.status}${job.error ? '：' + job.error.message : ''}；自入队起共 ${seconds} 秒。`,
      '',
      '| 候选 | 种子 | 实际尺寸 | 原图（不入库） |',
      '|---|---|---|---|',
      ...outputs.map(({ path, seed, size }, index) => `| ${index + 1} | ${seed} | ${size} | ${path} |`),
      '',
      '## 正面就绪检查的提醒',
      '',
      ...(front.warnings.length ? front.warnings.map(({ code, message }) => `- \`${code}\`：${message}`) : ['- 无']),
      '',
      '## 导入时的提醒',
      '',
      ...(setup.importWarnings.length ? setup.importWarnings.map((message) => `- ${message}`) : ['- 无']),
      '',
      '## 实际提交的提示词',
      '',
      '```text',
      job.spec.prompt,
      '```',
      '',
      '`overview.jpg`：从左到右为模特底图、连衣裙正面、各候选（统一缩放到 1200 像素高）。`face-neck-native.jpg`：各候选的脸部与领口原始像素裁切。',
    ].join('\n') + '\n');

    expect(outputs.length, '至少一张候选成功').toBeGreaterThanOrEqual(1);
    for (const { size } of outputs) expect(size).toBe('1344×1792');
  } finally {
    await app?.close().catch(() => undefined);
    // 先拆掉目录联接再删临时目录，绝不顺着联接删到 node_modules
    await unlink(junction).catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
    await rm(lockPath, { force: true });
  }
});
