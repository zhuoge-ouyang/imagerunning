// P0-5 颜色实验：以参考图背景为纯白做白平衡，识别服装色值；并量出各组成片服装色与目标色的差。
// 用法：node spike/color/measure.mjs
// 只读素材与成片，结果写到 evidence/P0-5/color.json。口径与 correct.mjs 相同（lib.mjs）。
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { root, load, linToLab, lch, dE, hex, garmentColor, whiteGain } from './lib.mjs'

const ref = await load(resolve(root, 'data/samples/dress-hd/全身/正面.jpg'))
const refW = whiteGain(ref, [[30, 80, 50, 200], [410, 60, 45, 150]])
const REF_BOX = [20, 130, 460, 560]
const asShot = garmentColor(ref, REF_BOX)
const target = garmentColor(ref, REF_BOX, refW.gain)
const out = {
  reference: {
    background: { hex: hex(refW.bg), ...lch(linToLab(refW.bg)) },
    asShot: { hex: hex(asShot.lin), ...lch(asShot.lab) },
    targetBackgroundAsWhite: { hex: hex(target.lin), ...lch(target.lab) },
  },
  outputs: {},
}
const outDir = resolve(root, 'spike/outputs/p04')
const basePath = resolve(root, 'data/samples/model-3x4/模特1正面.png')
for (const f of ['front-1', 'front-2', 'front-split-1', 'front-split-2', 'front-fit-1', 'front-fit-2', 'front-fit-rule-1', 'front-fit-rule-2']) {
  const im = await load(resolve(outDir, f + '.png'))
  const base = await load(basePath, { width: im.w, height: im.h })
  const outW = whiteGain(base, [[40, 200, 120, 300], [im.w - 160, 200, 120, 300]])
  const box = [Math.round(im.w * 0.1), Math.round(im.h * 0.12), Math.round(im.w * 0.8), Math.round(im.h * 0.66)]
  const g = garmentColor(im, box, [1, 1, 1], base)
  const gW = garmentColor(im, box, outW.gain, base) // 成片也以自己的背景为纯白
  out.outputs[f] = { hex: hex(g.lin), ...lch(g.lab), dEToTarget: dE(gW.lab, target.lab), dEToAsShot: dE(g.lab, asShot.lab) }
}
mkdirSync(resolve(root, 'evidence/P0-5'), { recursive: true })
writeFileSync(resolve(root, 'evidence/P0-5/color.json'), JSON.stringify(out, null, 2))
console.log(JSON.stringify(out, null, 2))
