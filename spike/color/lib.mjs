// P0-5 颜色实验公用函数：sRGB(D65) ↔ 线性 ↔ Lab，取样、服装像素识别。
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

export const root = resolve(import.meta.dirname, '..', '..')
const require = createRequire(resolve(root, 'client', 'package.json'))
export const sharp = require('sharp')
sharp.cache(false)

export const toLin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
export const toSrgb = (v) => { v = Math.max(0, Math.min(1, v)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)) }
const WX = 0.95047, WZ = 1.08883
export function linToLab([r, g, b]) {
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / WX
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / WZ
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (841 / 108) * t + 4 / 29)
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))]
}
export function labToLin([L, a, b]) {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200
  const inv = (t) => (t > 6 / 29 ? t ** 3 : (108 / 841) * (t - 4 / 29))
  const X = inv(fx) * WX, Y = inv(fy), Z = inv(fz) * WZ
  return [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.204 * Y + 1.057 * Z]
}
export const lch = ([L, a, b]) => ({ L: +L.toFixed(1), C: +Math.hypot(a, b).toFixed(1), h: Math.round((Math.atan2(b, a) * 180) / Math.PI) })
export const dE = (p, q) => +Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]).toFixed(1)
export const hex = (lin) => '#' + lin.map(toSrgb).map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()
export const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b

export async function load(path, size) {
  let img = sharp(path).removeAlpha()
  if (size) img = img.resize(size.width, size.height, { fit: 'fill' })
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true })
  return { data, w: info.width, h: info.height, ch: info.channels }
}
export const px = (im, x, y) => { const i = (y * im.w + x) * im.ch; return [toLin(im.data[i]), toLin(im.data[i + 1]), toLin(im.data[i + 2])] }
export function regionMean(im, [x0, y0, w, h]) {
  const s = [0, 0, 0]; let n = 0
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const p = px(im, x, y); s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; n++ }
  return s.map((v) => v / n)
}
const median = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }

/** 服装像素判定：粉紫色相、有彩度、非深阴影；有底图时还要与底图差异明显（即被换装改动过的像素）。 */
export function isGarment(p, q) {
  if (q && Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) < 0.08) return false
  const { L, C, h } = lch(linToLab(p))
  return C >= 5 && h >= -60 && h <= 25 && L >= 30 && L <= 97
}

/** 服装代表色：服装像素里亮度处于 40%–90% 分位（去掉褶皱阴影与高光）的各通道中位数。 */
export function garmentColor(im, box, gain = [1, 1, 1], base = null) {
  const rs = [], gs = [], bs = []
  const [x0, y0, w, h] = box
  for (let y = y0; y < y0 + h; y += 2) for (let x = x0; x < x0 + w; x += 2) {
    const p = px(im, x, y).map((v, i) => v * gain[i])
    if (!isGarment(p, base ? px(base, x, y).map((v, i) => v * gain[i]) : null)) continue
    rs.push(p[0]); gs.push(p[1]); bs.push(p[2])
  }
  const Ls = rs.map((r, i) => lum([r, gs[i], bs[i]]))
  const sorted = [...Ls].sort((a, b) => a - b)
  const lo = sorted[Math.floor(sorted.length * 0.4)], hi = sorted[Math.floor(sorted.length * 0.9)]
  const keep = Ls.map((l) => l >= lo && l <= hi)
  const pick = (arr) => median(arr.filter((_, i) => keep[i]))
  const lin = [pick(rs), pick(gs), pick(bs)]
  return { lin, lab: linToLab(lin), n: keep.filter(Boolean).length }
}

/**
 * 背景增益。gain：背景 → 纯白 #FFFFFF，会整体提亮（P0-5 用户判定过曝、不像，不再用作目标色）；
 * neutralGain：只去掉背景的偏色，亮度不变。
 */
export function whiteGain(im, regions) {
  const bg = regions.map((r) => regionMean(im, r)).reduce((a, b) => a.map((v, i) => v + b[i] / regions.length), [0, 0, 0])
  // 只压低偏多的通道、不抬高任何通道（最大增益为 1），所以不会产生新的过曝
  const n = bg.map((v) => 1 / v); const top = Math.max(...n)
  return { bg, gain: bg.map((v) => 1 / v), neutralGain: n.map((v) => v / top) }
}

export const rawToSharp = (data, w, h, ch = 3) => sharp(data, { raw: { width: w, height: h, channels: ch } })

/** 只保留主体：4 连通标记，面积不到最大块 2% 的零散块去掉。 */
export function keepMainComponents(m, w, h) {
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
  const max = areas.reduce((a, b) => Math.max(a, b), 0)
  return Buffer.from(label.map((id) => (id && areas[id] >= max * 0.02 ? 255 : 0)))
}

/** 填洞：从图像边缘出发连不到的非区域像素（被服装包住的高光、缝隙）并入区域。 */
export function fillHoles(m, w, h) {
  const seen = new Uint8Array(w * h); const stack = []
  const push = (i) => { if (!m[i] && !seen[i]) { seen[i] = 1; stack.push(i) } }
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x) }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1) }
  while (stack.length) {
    const i = stack.pop(); const x = i % w
    if (i >= w) push(i - w)
    if (i < w * (h - 1)) push(i + w)
    if (x > 0) push(i - 1)
    if (x < w - 1) push(i + 1)
  }
  return Buffer.from(m.map((v, i) => (v || !seen[i] ? 255 : 0)))
}

/** 区域清理：模糊去噪 → 阈值 → 开运算（去掉贴边细条）→ 只留主体 → 填洞。radius 按图像尺寸给。 */
export async function cleanMask(mask, w, h, radius = 4) {
  let m = await rawToSharp(mask, w, h, 1).blur(radius).extractChannel(0).raw().toBuffer()
  m = Buffer.from(m.map((v) => (v > 110 ? 255 : 0)))
  const r2 = Math.max(1, radius * 0.75)
  const erode = await rawToSharp(m, w, h, 1).blur(r2).extractChannel(0).raw().toBuffer()
  const eroded = Buffer.from(erode.map((v) => (v > 245 ? 255 : 0)))
  const dilate = await rawToSharp(eroded, w, h, 1).blur(r2).extractChannel(0).raw().toBuffer()
  m = Buffer.from(dilate.map((v, i) => (v > 10 && m[i] ? 255 : 0)))
  return fillHoles(keepMainComponents(m, w, h), w, h)
}

/** 参考图（没有底图可比）的服装区域：按颜色判定后清理。 */
export async function referenceMask(im, radius = 2) {
  // 参考图的亮面（缎面反光）彩度很低，阈值放宽到 2.5；米色墙色相约 84°，不在范围内
  const isRef = (p) => { const { L, C, h } = lch(linToLab(p)); return C >= 2.5 && h >= -60 && h <= 45 && L >= 25 && L <= 98 }
  const mask = Buffer.alloc(im.w * im.h)
  for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) if (isRef(px(im, x, y))) mask[y * im.w + x] = 255
  return cleanMask(mask, im.w, im.h, radius)
}

/** 背景换成纯白：区域内像素按 gain 处理（传 [1,1,1] 即保持原样），区域外一律 #FFFFFF，边缘羽化 1 像素。 */
export async function whiteBackground(im, m, gain = [1, 1, 1]) {
  const wgt = await rawToSharp(m, im.w, im.h, 1).blur(1).extractChannel(0).raw().toBuffer()
  const out = Buffer.alloc(im.w * im.h * 3)
  for (let i = 0; i < im.w * im.h; i++) {
    const x = i % im.w, y = (i - x) / im.w
    const p = px(im, x, y); const a = wgt[i] / 255
    for (let c = 0; c < 3; c++) out[i * 3 + c] = toSrgb(a * p[c] * gain[c] + (1 - a))
  }
  return out
}

/** 区域内接近过曝的像素占比（任一通道 ≥ 250），用来确认校色没有把亮面推过曝。 */
export function clippedRatio(data, m, ch = 3) {
  let n = 0, c = 0
  for (let i = 0; i < m.length; i++) {
    if (!m[i]) continue
    n++
    if (data[i * ch] >= 250 || data[i * ch + 1] >= 250 || data[i * ch + 2] >= 250) c++
  }
  return n ? +(c / n * 100).toFixed(2) : 0
}
