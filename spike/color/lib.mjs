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

/** 以背景为纯白：背景各通道线性值的倒数即增益（背景 → #FFFFFF）。 */
export function whiteGain(im, regions) {
  const bg = regions.map((r) => regionMean(im, r)).reduce((a, b) => a.map((v, i) => v + b[i] / regions.length), [0, 0, 0])
  return { bg, gain: bg.map((v) => 1 / v) }
}
