// P0-5 颜色校正可行性实验（T11 前置）
// 1. 参考图以背景为纯白做白平衡，识别服装色值（目标色）；
// 2. 成片：与模特底图比对找出被换装改动、且是粉紫色的像素作为服装区域；
// 3. 只在服装区域内把代表色挪到目标色：亮度平移、彩度按比例缩放、色相平移，保留褶皱明暗；
// 4. 量前后色差，输出对照图。
// 用法：node spike/color/correct.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { root, sharp, load, px, linToLab, labToLin, toSrgb, lch, dE, hex, isGarment, garmentColor, whiteGain } from './lib.mjs'

const REF = resolve(root, 'data/samples/dress-hd/全身/正面.jpg')
const REF_BG = [[30, 80, 50, 200], [410, 60, 45, 150]]
const REF_BOX = [20, 130, 460, 560]
const BASE = resolve(root, 'data/samples/model-3x4/模特1正面.png')
const OUT_DIR = resolve(root, 'spike/outputs/p04')
const SAVE_DIR = resolve(root, 'spike/outputs/p05')
const EVIDENCE = resolve(root, 'evidence/P0-5')
const FILES = process.argv.slice(2).length ? process.argv.slice(2) : ['front-fit-1', 'front-fit-2', 'front-split-2']
mkdirSync(SAVE_DIR, { recursive: true }); mkdirSync(EVIDENCE, { recursive: true })

const rawToSharp = (data, w, h, ch = 3) => sharp(data, { raw: { width: w, height: h, channels: ch } })
function applyGain(im, gain) {
  const out = Buffer.alloc(im.w * im.h * 3)
  for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) {
    const p = px(im, x, y); const o = (y * im.w + x) * 3
    for (let c = 0; c < 3; c++) out[o + c] = toSrgb(p[c] * gain[c])
  }
  return out
}
/** 只保留服装主体：4 连通标记，面积不到最大块 2% 的零散块（嘴唇、手臂和腿的边缘细线）去掉。 */
function keepMainComponents(m, w, h) {
  const label = new Int32Array(w * h); const areas = [0]; const stack = []
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || label[s]) continue
    const id = areas.length; let area = 0
    label[s] = id; stack.push(s)
    while (stack.length) {
      const i = stack.pop(); area++
      const x = i % w
      for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
        if (j >= 0 && j < w * h && m[j] && !label[j]) { label[j] = id; stack.push(j) }
      }
    }
    areas.push(area)
  }
  const keep = areas.map((a) => a >= Math.max(...areas) * 0.02)
  return Buffer.from(label.map((id) => (id && keep[id] ? 255 : 0)))
}
const swatch = (lin, w = 240, h = 160) => rawToSharp(Buffer.from(Array.from({ length: w * h }, () => lin.map(toSrgb)).flat()), w, h).png().toBuffer()

// ---------- 目标色 ----------
const ref = await load(REF)
const refW = whiteGain(ref, REF_BG)
const refAsShot = garmentColor(ref, REF_BOX)
const target = garmentColor(ref, REF_BOX, refW.gain)
const refBalanced = applyGain(ref, refW.gain)
const report = {
  rule: '参考图背景视为纯白 #FFFFFF，按背景各通道线性值做增益后取服装代表色',
  reference: { background: hex(refW.bg), asShot: { hex: hex(refAsShot.lin), ...lch(refAsShot.lab) }, target: { hex: hex(target.lin), ...lch(target.lab) } },
  outputs: {},
}

for (const name of FILES) {
  const im = await load(resolve(OUT_DIR, name + '.png'))
  const { w, h } = im
  const base = await load(BASE, { width: w, height: h })
  const outW = whiteGain(base, [[40, 200, 120, 300], [w - 160, 200, 120, 300]])
  // 目标色换到成片的光照下：目标(背景为白) × 成片背景
  const tLin = target.lin.map((v, i) => v * outW.bg[i])
  const T = lch(linToLab(tLin))
  const box = [Math.round(w * 0.1), Math.round(h * 0.12), Math.round(w * 0.8), Math.round(h * 0.66)]

  // 服装区域：逐像素判定 → 模糊去噪 → 阈值 → 羽化
  const mask = Buffer.alloc(w * h)
  for (let y = box[1]; y < box[1] + box[3]; y++) for (let x = box[0]; x < box[0] + box[2]; x++) {
    if (isGarment(px(im, x, y), px(base, x, y))) mask[y * w + x] = 255
  }
  let m = await rawToSharp(mask, w, h, 1).blur(4).extractChannel(0).raw().toBuffer()
  m = Buffer.from(m.map((v) => (v > 110 ? 255 : 0)))
  // 开运算（先腐蚀后膨胀，约 6 像素）去掉贴着裙子的手臂、腿和头发边缘细条，再只留主体
  const erode = await rawToSharp(m, w, h, 1).blur(3).extractChannel(0).raw().toBuffer()
  const eroded = Buffer.from(erode.map((v) => (v > 245 ? 255 : 0)))
  const dilate = await rawToSharp(eroded, w, h, 1).blur(3).extractChannel(0).raw().toBuffer()
  m = Buffer.from(dilate.map((v, i) => (v > 10 && m[i] ? 255 : 0)))
  m = keepMainComponents(m, w, h)
  const weight = await rawToSharp(m, w, h, 1).blur(2).extractChannel(0).raw().toBuffer()
  await rawToSharp(m, w, h, 1).png().toFile(resolve(SAVE_DIR, name + '-mask.png'))

  const before = garmentColor(im, box, [1, 1, 1], base)
  const M = lch(before.lab)
  const dL = T.L - M.L, cScale = T.C / M.C, dH = ((T.h - M.h) * Math.PI) / 180

  const out = Buffer.from(im.data.length === w * h * 3 ? im.data : applyGain(im, [1, 1, 1]))
  for (let i = 0; i < w * h; i++) {
    const wt = weight[i] / 255
    if (wt < 0.01) continue
    const x = i % w, y = (i - x) / w
    const lab = linToLab(px(im, x, y))
    const C = Math.hypot(lab[1], lab[2]) * cScale, hh = Math.atan2(lab[2], lab[1]) + dH
    const nl = [lab[0] + dL, C * Math.cos(hh), C * Math.sin(hh)]
    const fin = labToLin(lab.map((v, k) => v + wt * (nl[k] - v)))
    for (let c = 0; c < 3; c++) out[i * 3 + c] = toSrgb(fin[c])
  }
  if (weight.length !== w * h || m.length !== w * h) throw new Error('mask channels')
  const corrPath = resolve(SAVE_DIR, name + '-corrected.png')
  await rawToSharp(out, w, h).png().toFile(corrPath)
  const corr = await load(corrPath)
  const after = garmentColor(corr, box, [1, 1, 1], base)
  // 统一口径：两边都以各自背景为纯白后再比
  const beforeW = garmentColor(im, box, outW.gain, base)
  const afterW = garmentColor(corr, box, outW.gain, base)
  report.outputs[name] = {
    targetInScene: { hex: hex(tLin), ...T },
    before: { hex: hex(before.lin), ...M, dE: dE(before.lab, linToLab(tLin)), dEWhiteBalanced: dE(beforeW.lab, target.lab) },
    after: { hex: hex(after.lin), ...lch(after.lab), dE: dE(after.lab, linToLab(tLin)), dEWhiteBalanced: dE(afterW.lab, target.lab) },
    maskPixels: m.reduce((s, v) => s + (v ? 1 : 0), 0),
  }

  // 对照图：参考原图 | 参考（背景为白） | 校正前 | 校正后 | 服装区域；下方色块：原图色、目标色、校正前、校正后
  const H = 1000
  const tile = async (input) => sharp(await input.png().toBuffer()).resize({ height: H }).png().toBuffer()
  const tiles = [
    await tile(sharp(REF)), await tile(rawToSharp(refBalanced, ref.w, ref.h)),
    await tile(sharp(resolve(OUT_DIR, name + '.png'))), await tile(sharp(corrPath)), await tile(rawToSharp(m, w, h, 1)),
  ]
  const metas = await Promise.all(tiles.map((t) => sharp(t).metadata()))
  const sw = await Promise.all([refAsShot.lin, target.lin, before.lin, after.lin].map((c) => swatch(c)))
  const totalW = metas.reduce((s, mm) => s + mm.width + 10, 10)
  const comps = []; let x = 10
  tiles.forEach((t, k) => { comps.push({ input: t, left: x, top: 10 }); x += metas[k].width + 10 })
  sw.forEach((s, k) => comps.push({ input: s, left: 10 + k * 250, top: H + 20 }))
  await sharp({ create: { width: Math.max(totalW, 1010), height: H + 190, channels: 3, background: '#ffffff' } })
    .composite(comps).jpeg({ quality: 88 }).toFile(resolve(EVIDENCE, `correction-${name}.jpg`))
  // 原始像素裁切（上身到裙摆）：校正前 | 校正后
  const crop = { left: Math.round(w * 0.27), top: Math.round(h * 0.17), width: Math.round(w * 0.46), height: Math.round(h * 0.42) }
  const c1 = await sharp(resolve(OUT_DIR, name + '.png')).extract(crop).png().toBuffer()
  const c2 = await sharp(corrPath).extract(crop).png().toBuffer()
  await sharp({ create: { width: crop.width * 2 + 30, height: crop.height + 20, channels: 3, background: '#ffffff' } })
    .composite([{ input: c1, left: 10, top: 10 }, { input: c2, left: crop.width + 20, top: 10 }])
    .jpeg({ quality: 90 }).toFile(resolve(EVIDENCE, `correction-${name}-native.jpg`))
  // 边缘检查：右肩到腰侧、手臂与裙摆交界（原始像素）
  const edge = { left: Math.round(w * 0.55), top: Math.round(h * 0.15), width: Math.round(w * 0.2), height: Math.round(h * 0.42) }
  const e1 = await sharp(resolve(OUT_DIR, name + '.png')).extract(edge).png().toBuffer()
  const e2 = await sharp(corrPath).extract(edge).png().toBuffer()
  await sharp({ create: { width: edge.width * 2 + 30, height: edge.height + 20, channels: 3, background: '#ffffff' } })
    .composite([{ input: e1, left: 10, top: 10 }, { input: e2, left: edge.width + 20, top: 10 }])
    .jpeg({ quality: 90 }).toFile(resolve(SAVE_DIR, `edge-${name}.jpg`))
}
writeFileSync(resolve(EVIDENCE, 'correction.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
