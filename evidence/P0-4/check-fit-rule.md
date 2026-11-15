# P0-4 新素材正面真机检查（fit 加人台规则）
通用补充：The dress reference is photographed on a mannequin. Reproduce the garment length relative to the wearer's legs and the skirt fullness exactly as described; do not lengthen the skirt, lower the waist, or reduce the fullness to fit the body.

运行时间 2026-11-15T16:32:29.225Z；ComfyUI http://127.0.0.1:8189。
素材：模特正面 1792×2400（data/samples/model-3x4/模特1正面.png），连衣裙正面 498×850（data/samples/dress-hd/全身/正面.jpg）。只送这两张参考，通用补充留空。
出片设置：1344×1792，每角度 2 张，种子模式 fixed。
作业状态：done；自入队起共 67.5 秒。

| 候选 | 种子 | 实际尺寸 | 原图（不入库） |
|---|---|---|---|
| 1 | 5942031 | 1344×1792 | D:\yunying_project\aicg学习\imagerunning\spike\outputs\p04\front-fit-rule-1.png |
| 2 | 5942032 | 1344×1792 | D:\yunying_project\aicg学习\imagerunning\spike\outputs\p04\front-fit-rule-2.png |

## 正面就绪检查的提醒

- `LOW_RES_REF`：正面：连衣裙（服装 A）正面（498×850）分辨率偏低，会影响面料和花纹还原。建议服装照片长边 ≥1500 像素，并补充领口、蕾丝等特写。

## 导入时的提醒

- dress-front.jpg（498×850）短边低于 768 像素。用作服装参考时建议长边 ≥1500 像素。

## 实际提交的提示词

```text
Edit <Picture 1> in place as a realistic e-commerce fitting photograph.
Use the exact same subject from <Picture 1>, including the face, hair, body proportions, stance, hands, and camera angle. Keep the original shoes, foot positions, and full-body head-to-toe framing.
Original clothing in <Picture 1>: white ribbed tank top and black shorts
<Picture 1> is the base photograph to edit, showing the model from the front.
<Picture 2> shows the dress (dusty-pink mini dress) from the front.

Replace the original upper and lower garments with the dress (dusty-pink mini dress) from <Picture 2>. Keep the original shoes and any exposed areas outside the dress. Match the dress neckline, bodice, waist, skirt length, and silhouette. Match the reference garment’s actual color, fit, fabric texture, opacity, and trim. Use the clothing references for garment construction only. Keep the subject, pose, and framing from <Picture 1>.

Preserve the straight-on front pose. Keep the actual placement and scale of front closures, waist details, and visible trims.

dress (dusty-pink mini dress): Dusty lilac-pink very short mini dress with a deeply cinched natural waist and a very full, stiff dome-shaped skirt that ends at upper-to-mid thigh, far above the knee.
Neckline & openings: wide square neckline with crisp straight edges.
Sleeves: short tulip puff sleeves with overlapping petal-shaped layers that wrap over the shoulders like a small cropped shrug.
Bodice: short fitted bodice that ends at the natural waist (not a dropped waist), with a curved, slightly V-shaped seam under the bust and curved princess seams; a narrow flat center-front panel runs from the bust seam down to the hem.
Skirt: very short; the hem sits at upper-to-mid thigh, about one hand-width below the crotch, with most of the thigh and the whole knee bare. The side panels are densely gathered at the high hip and puff out into a dome held up by a petticoat, about three times as wide at the hem as at the waist; the center-front panel stays flat.
Trims: seven small pink ribbon bows with a rhinestone center: one at each corner of the square neckline, one at center front just below the bust seam, one on each hip, one at center front on the lower skirt, and one near the hem on the wearer's left.
Fabric: smooth, opaque matte twill in a cool dusty lilac-pink (mauve) with a slight purple undertone, not a warm pink or peach; soft sheen; no lace.

The dress reference is photographed on a mannequin. Reproduce the garment length relative to the wearer's legs and the skirt fullness exactly as described; do not lengthen the skirt, lower the waist, or reduce the fullness to fit the body.

Keep the original background and studio lighting from <Picture 1>. Preserve the original camera angle, centered full-body head-to-toe framing, and visible shoes.
```

`overview.jpg`：从左到右为模特底图、连衣裙正面、各候选（统一缩放到 1200 像素高）。`face-neck-native.jpg`：各候选的脸部与领口原始像素裁切。
