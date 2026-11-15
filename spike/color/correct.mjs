// P0-5 颜色实验（T11 前置），第二版：不提亮。
// 第一版把参考图背景提亮成纯白，整张图跟着提亮约 1.6 倍，衣服亮面过曝，用户判定「不像」。
// 这一版：
// 1. 参考图：按颜色找出衣服区域，背景换成纯白。衣服有两种处理，供用户对照：
//    A「衣服原样」：衣服像素不动；
//    B「只去偏色」：按背景去掉环境色偏，亮度不变。
//    两种都从衣服的受光平整处取代表色，作为目标色。
// 2. 成片：与模特底图比对，找出衣服区域；只在区域内把代表色挪到目标色，保留褶皱明暗；
//    统计区域内接近过曝的像素比例，确认校色没有把亮面推过曝。
// 用法：node spike/color/correct.mjs [成片名…]，环境变量 COLOR_TARGET=asShot（默认）或 neutral。
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  root, sharp, load, px, linToLab, labToLin, toSrgb, lch, dE, hex, isGarment, garmentColor, whiteGain,
  rawToSharp, cleanMask, referenceMask, whiteBackground, clippedRatio,
} from './lib.mjs'

const REF = resolve(root, 'data/samples/dress-hd/全身/正面.jpg')
const REF_BG = [[30, 80, 50, 200], [410, 60, 45, 150]]
const REF_BOX = [20, 130, 460, 560]
const BASE = resolve(root, 'data/samples/model-3x4/模特1正面.png')
const OUT_DIR = resolve(root, 'spike/outputs/p04')
const SAVE_DIR = resolve(root, 'spike/outputs/p05')
const EVIDENCE = resolve(root, 'evidence/P0-5')
const MODE = process.env.COLOR_TARGET === 'neutral' ? 'neutral' : 'asShot'
const FILES = process.argv.slice(2).length ? process.argv.slice(2) : ['front-fit-1', 'front-fit-2', 'front-split-2']
mkdirSync(SAVE_DIR, { recursive: true }); mkdirSync(EVIDENCE, { recursive: true })

const swatch = (lin, w = 240, h = 160) => rawToSharp(Buffer.from(Array.from({ length: w * h }, () => lin.map(toSrgb)).flat()), w, h).png().toBuffer()
const tileOf = async (input, H) => sharp(await input.png().toBuffer()).resize({ height: H }).png().toBuffer()
async function board(tiles, swatches, file, H = 1000) {
  const metas = await Promise.all(tiles.map((t) => sharp(t).metadata()))
  const comps = []; let x = 10
  const lefts = tiles.map((t, k) => { const l = x; comps.push({ input: t, left: x, top: 10 }); x += metas[k].width + 10; return l })
  for (const [k, s] of swatches) comps.push({ input: s, left: lefts[k], top: H + 20 })
  await sharp({ create: { width: x, height: H + 190, channels: 3, background: '#ffffff' } }).composite(comps).jpeg({ quality: 88 }).toFile(file)
}

// ---------- 1. 参考图：背景换纯白，衣服两种处理 ----------
const ref = await load(REF)
const refW = whiteGain(ref, REF_BG)
const refMask = await referenceMask(ref)
const refA = await whiteBackground(ref, refMask, [1, 1, 1])
const refB = await whiteBackground(ref, refMask, refW.neutralGain)
const targets = {
  asShot: garmentColor(ref, REF_BOX),
  neutral: garmentColor(ref, REF_BOX, refW.neutralGain),
}
const target = targets[MODE]
await rawToSharp(refMask, ref.w, ref.h, 1).png().toFile(resolve(SAVE_DIR, 'reference-mask.png'))
await rawToSharp(refA, ref.w, ref.h).png().toFile(resolve(SAVE_DIR, 'reference-A-white-bg.png'))
await rawToSharp(refB, ref.w, ref.h).png().toFile(resolve(SAVE_DIR, 'reference-B-neutral.png'))
// 对照图：原图 | A 背景纯白、衣服原样 | B 背景纯白、只去偏色；色块分别在 A、B 下方
await board(
  [await tileOf(sharp(REF), 1000), await tileOf(rawToSharp(refA, ref.w, ref.h), 1000), await tileOf(rawToSharp(refB, ref.w, ref.h), 1000)],
  [[1, await swatch(targets.asShot.lin)], [2, await swatch(targets.neutral.lin)]],
  resolve(EVIDENCE, 'reference-options.jpg'),
)
const report = {
  version: 2,
  rule: '背景换成纯白，衣服不提亮。A：衣服像素不动；B：按背景去掉环境色偏，亮度不变。目标色取衣服受光平整处的代表色。',
  mode: MODE,
  reference: {
    background: hex(refW.bg),
    A_asShot: { hex: hex(targets.asShot.lin), ...lch(targets.asShot.lab) },
    B_neutral: { hex: hex(targets.neutral.lin), ...lch(targets.neutral.lab) },
    clippedPercent: { original: clippedRatio(ref.data, refMask, ref.ch), A: clippedRatio(refA, refMask), B: clippedRatio(refB, refMask) },
  },
  outputs: {},
}

// ---------- 2. 成片校色 ----------
const T = lch(target.lab)
for (const name of FILES) {
  const src = resolve(OUT_DIR, name + '.png')
  const im = await load(src)
  const { w, h } = im
  const base = await load(BASE, { width: w, height: h })
  const box = [Math.round(w * 0.1), Math.round(h * 0.12), Math.round(w * 0.8), Math.round(h * 0.66)]
  const mask = Buffer.alloc(w * h)
  for (let y = box[1]; y < box[1] + box[3]; y++) for (let x = box[0]; x < box[0] + box[2]; x++) {
    if (isGarment(px(im, x, y), px(base, x, y))) mask[y * w + x] = 255
  }
  const m = await cleanMask(mask, w, h, 4)
  const weight = await rawToSharp(m, w, h, 1).blur(2).extractChannel(0).raw().toBuffer()
  await rawToSharp(m, w, h, 1).png().toFile(resolve(SAVE_DIR, name + '-mask.png'))

  const before = garmentColor(im, box, [1, 1, 1], base)
  const M = lch(before.lab)
  const dL = T.L - M.L, cScale = T.C / M.C, dH = ((T.h - M.h) * Math.PI) / 180
  const out = Buffer.from(im.data)
  for (let i = 0; i < w * h; i++) {
    const wt = weight[i] / 255
    if (wt < 0.01) continue
    const x = i % w, y = (i - x) / w
    const lab = linToLab(px(im, x, y))
    // 亮度平移在高光处逐渐收小，避免把亮面推过曝
    const shift = dL > 0 ? dL * Math.max(0, (100 - lab[0]) / (100 - M.L)) : dL
    const C = Math.hypot(lab[1], lab[2]) * cScale, hh = Math.atan2(lab[2], lab[1]) + dH
    const nl = [Math.min(100, lab[0] + shift), C * Math.cos(hh), C * Math.sin(hh)]
    const fin = labToLin(lab.map((v, k) => v + wt * (nl[k] - v)))
    for (let c = 0; c < 3; c++) out[i * 3 + c] = toSrgb(fin[c])
  }
  const corrPath = resolve(SAVE_DIR, `${name}-corrected-${MODE}.png`)
  await rawToSharp(out, w, h).png().toFile(corrPath)
  const corr = await load(corrPath)
  const after = garmentColor(corr, box, [1, 1, 1], base)
  report.outputs[name] = {
    before: { hex: hex(before.lin), ...M, dE: dE(before.lab, target.lab), clippedPercent: clippedRatio(im.data, m) },
    after: { hex: hex(after.lin), ...lch(after.lab), dE: dE(after.lab, target.lab), clippedPercent: clippedRatio(corr.data, m) },
    maskPixels: m.reduce((s, v) => s + (v ? 1 : 0), 0),
  }
  // 对照图：参考原图 | 参考（背景纯白，按目标处理）| 校正前 | 校正后 | 衣服区域；色块：目标色、校正前、校正后
  await board(
    [
      await tileOf(sharp(REF), 1000), await tileOf(rawToSharp(MODE === 'asShot' ? refA : refB, ref.w, ref.h), 1000),
      await tileOf(sharp(src), 1000), await tileOf(sharp(corrPath), 1000), await tileOf(rawToSharp(m, w, h, 1), 1000),
    ],
    [[1, await swatch(target.lin)], [2, await swatch(before.lin)], [3, await swatch(after.lin)]],
    resolve(EVIDENCE, `correction-${name}.jpg`),
  )
  // 原始像素裁切（上身到裙摆）：校正前 | 校正后
  const crop = { left: Math.round(w * 0.27), top: Math.round(h * 0.17), width: Math.round(w * 0.46), height: Math.round(h * 0.42) }
  const c1 = await sharp(src).extract(crop).png().toBuffer()
  const c2 = await sharp(corrPath).extract(crop).png().toBuffer()
  await sharp({ create: { width: crop.width * 2 + 30, height: crop.height + 20, channels: 3, background: '#ffffff' } })
    .composite([{ input: c1, left: 10, top: 10 }, { input: c2, left: crop.width + 20, top: 10 }])
    .jpeg({ quality: 90 }).toFile(resolve(EVIDENCE, `correction-${name}-native.jpg`))
}
writeFileSync(resolve(EVIDENCE, 'correction.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
