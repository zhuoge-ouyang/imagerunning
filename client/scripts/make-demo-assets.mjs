/**
 * 生成演示模式用的样例图片（输出到 client/resources/demo，产物入库）
 *
 * 用法：node scripts/make-demo-assets.mjs <源目录>
 *   源目录是试跑留下的可视化目录（只读），需包含 dress-fitting\ 与 fitting-proof\ 两个子目录。
 *   源目录不写进脚本：它是本机路径，不进仓库。
 *
 * 规则：JPG 质量 82；默认高度不超过 768（小图不放大）；透明背景铺白；每张不超过 200KB
 *（超过时逐级降低质量并打印提示）。注意：不要使用 fitting-proof\model-alt.jpg。
 *
 * 例外（避免演示模式里出现与真实情况不符的「低清」提醒）：
 *   - 模特三张缩到高 1300（宽约 776，短边 ≥ 768）；
 *   - 成片两张保持原尺寸 768×1280；top.jpg 保持原尺寸 768×1024。
 */
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const QUALITY = 82;
const MIN_QUALITY = 60;
const MAX_HEIGHT = 768;
/** 模特底图：高 1300 时宽约 776，短边不低于 LIMITS.lowResShortEdge（768） */
const MODEL_HEIGHT = 1300;
const MAX_BYTES = 200 * 1024;

const OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'resources', 'demo');

/** crop：在自动转正后的原图上裁剪；'bottom' 表示从 fromTop 一直裁到底部、全宽 */
const ITEMS = [
  { out: 'model-front.jpg', src: 'dress-fitting/references/model-front.png', maxHeight: MODEL_HEIGHT },
  { out: 'model-side.jpg', src: 'dress-fitting/references/model-side.png', maxHeight: MODEL_HEIGHT },
  { out: 'model-back.jpg', src: 'dress-fitting/references/model-back.png', maxHeight: MODEL_HEIGHT },
  { out: 'dress-front.jpg', src: 'dress-fitting/references/dress-front.png' },
  // 原图只有 188×250：保持原尺寸，用来演示「参考图分辨率过低」提醒
  { out: 'dress-side.jpg', src: 'dress-fitting/references/dress-side.png' },
  // 成片保持原尺寸（768×1280），与样例作业的宽高一致
  { out: 'result-front.jpg', src: 'dress-fitting/front.png', maxHeight: null },
  { out: 'result-side.jpg', src: 'dress-fitting/side.png', maxHeight: null },
  {
    out: 'detail-pendant.jpg',
    src: 'dress-fitting/references/dress-front.png',
    crop: { left: 175, top: 30, width: 140, height: 110 },
  },
  {
    out: 'detail-lace.jpg',
    src: 'dress-fitting/references/dress-front.png',
    crop: { left: 60, top: 230, width: 120, height: 150 },
  },
  // 原图 768×1024，保持原尺寸（缩小后短边会低于 768，误报低清）
  { out: 'top.jpg', src: 'fitting-proof/top.jpg', maxHeight: null },
  // 只保留下半身的牛仔短裤
  { out: 'shorts.jpg', src: 'fitting-proof/model-alt2.jpg', crop: { bottom: true, fromTop: 680 } },
];

function fail(message) {
  console.error(`[make-demo-assets] ${message}`);
  process.exit(1);
}

/** 读取并按 EXIF 转正，返回无损的中间结果与真实宽高 */
async function loadUpright(file) {
  const { data, info } = await sharp(file).rotate().png().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function cropRect(crop, width, height) {
  if (!crop) return null;
  if (crop.bottom) {
    if (crop.fromTop >= height) throw new Error(`裁剪起点 ${crop.fromTop} 超出图片高度 ${height}`);
    return { left: 0, top: crop.fromTop, width, height: height - crop.fromTop };
  }
  if (crop.left + crop.width > width || crop.top + crop.height > height) {
    throw new Error(`裁剪区域 ${JSON.stringify(crop)} 超出图片 ${width}×${height}`);
  }
  return crop;
}

/** maxHeight 为 null 表示保持原尺寸 */
async function encode(input, rect, quality, maxHeight) {
  let pipeline = sharp(input);
  if (rect) pipeline = pipeline.extract(rect);
  if (maxHeight !== null) pipeline = pipeline.resize({ height: maxHeight, withoutEnlargement: true });
  return pipeline
    .flatten({ background: '#ffffff' })
    .jpeg({ quality })
    .toBuffer({ resolveWithObject: true });
}

async function main() {
  const sourceDir = process.argv[2];
  if (!sourceDir) fail('用法：node scripts/make-demo-assets.mjs <源目录>');
  const sourceStat = await stat(sourceDir).catch(() => null);
  if (!sourceStat?.isDirectory()) fail(`源目录不存在：${sourceDir}`);

  // 先清掉旧的 jpg，保证目录里只有本脚本的产物
  await mkdir(OUT_DIR, { recursive: true });
  for (const name of await readdir(OUT_DIR)) {
    if (name.endsWith('.jpg')) await rm(join(OUT_DIR, name));
  }

  const rows = [];
  for (const item of ITEMS) {
    const file = join(sourceDir, ...item.src.split('/'));
    const upright = await loadUpright(file).catch((err) => fail(`读取 ${item.src} 失败：${err.message}`));
    const rect = cropRect(item.crop, upright.width, upright.height);
    const maxHeight = item.maxHeight === undefined ? MAX_HEIGHT : item.maxHeight;
    let quality = QUALITY;
    let encoded = await encode(upright.data, rect, quality, maxHeight);
    while (encoded.data.byteLength > MAX_BYTES && quality > MIN_QUALITY) {
      quality -= 4;
      console.warn(`[make-demo-assets] ${item.out} 超过 200KB，质量降到 ${quality}`);
      encoded = await encode(upright.data, rect, quality, maxHeight);
    }
    if (encoded.data.byteLength > MAX_BYTES) fail(`${item.out} 在质量 ${quality} 时仍超过 200KB`);
    await writeFile(join(OUT_DIR, item.out), encoded.data);
    rows.push({
      file: item.out,
      source: `${item.src}（${upright.width}×${upright.height}）`,
      size: `${encoded.info.width}×${encoded.info.height}`,
      KB: Number((encoded.data.byteLength / 1024).toFixed(1)),
      quality,
    });
  }
  console.table(rows);
  console.log(`[make-demo-assets] 已写入 ${rows.length} 张到 ${OUT_DIR}`);
}

main().catch((err) => fail(err instanceof Error ? err.stack ?? err.message : String(err)));
