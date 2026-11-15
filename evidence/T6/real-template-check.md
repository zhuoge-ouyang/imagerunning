# T6 模板真机检查

运行时间 2026-11-15T09:23:02.674Z；ComfyUI http://127.0.0.1:8189；尺寸跟随 Picture 1；每角度 1 张，固定种子 5942031。
上排为 2026-11-14 试跑成片（背面为审核修订版），下排为 T6 模板经真实生成链路得到的结果。

| 角度 | 作业状态 | 自入队起的完成时间 (s) |
|---|---|---:|
| front | done | 40.6 |
| side | done | 89.5 |
| back | done | 123.3 |

## 实际提交的提示词

### front

```text
Edit <Picture 1> in place as a realistic e-commerce fitting photograph.
Use the exact same subject from <Picture 1>, including the face, hair, body proportions, stance, hands, and camera angle. Keep the original shoes, foot positions, and full-body head-to-toe framing.
Original clothing in <Picture 1>: white tank top and black shorts
<Picture 1> is the base photograph to edit, showing the model from the front.
<Picture 2> shows the dress (blue-and-white short dress) from the front.

Replace the original upper and lower garments with the dress (blue-and-white short dress) from <Picture 2>. Keep the original shoes and any exposed areas outside the dress. Match the dress neckline, bodice, waist, skirt length, and silhouette. Match the reference garment’s actual color, fit, fabric texture, opacity, and trim. Use the clothing references for garment construction only. Keep the subject, pose, and framing from <Picture 1>.

Preserve the straight-on front pose. Keep the actual placement and scale of front closures, waist details, and visible trims.

dress (blue-and-white short dress): blue-and-white short dress: white high-neck floral lace upper panel with long fitted lace sleeves and rounded puff shoulders, ice-blue and white corset bodice with powder-blue boning, layered white ruffle skirt with lobed hem, powder-blue bows and long ribbon tails at the hips

Keep the original background and studio lighting from <Picture 1>. Preserve the original camera angle, centered full-body head-to-toe framing, and visible shoes.
```

### side

```text
Edit <Picture 1> in place as a realistic e-commerce fitting photograph.
Use the exact same subject from <Picture 1>, including the face, hair, body proportions, stance, hands, and camera angle. Keep the original shoes, foot positions, and full-body head-to-toe framing.
Original clothing in <Picture 1>: white tank top and black shorts
<Picture 1> is the base photograph to edit, showing the model from the side.
<Picture 2> shows the dress (blue-and-white short dress) from the side.
<Picture 3> shows the dress (blue-and-white short dress) from the front. Use this front view for trim, color, and fabric.

Replace the original upper and lower garments with the dress (blue-and-white short dress) from <Picture 2>. Keep the original shoes and any exposed areas outside the dress. Match the dress neckline, bodice, waist, skirt length, and silhouette. Match the reference garment’s actual color, fit, fabric texture, opacity, and trim. Use the clothing references for garment construction only. Keep the subject, pose, and framing from <Picture 1>.

Preserve the exact right-facing 90-degree side profile from <Picture 1>. Use angled garment references only to gauge volume, silhouette projection, and drape. Keep the natural overlap of the near arm and waist.

dress (blue-and-white short dress): blue-and-white short dress: white high-neck floral lace upper panel with long fitted lace sleeves and rounded puff shoulders, ice-blue and white corset bodice with powder-blue boning, layered white ruffle skirt with lobed hem, powder-blue bows and long ribbon tails at the hips

Keep the original background and studio lighting from <Picture 1>. Preserve the original camera angle, centered full-body head-to-toe framing, and visible shoes.
```

### back

```text
Edit <Picture 1> in place as a realistic e-commerce fitting photograph.
Use the exact same subject from <Picture 1>, including the face, hair, body proportions, stance, hands, and camera angle. Keep the original shoes, foot positions, and full-body head-to-toe framing.
Original clothing in <Picture 1>: white tank top and black shorts
<Picture 1> is the base photograph to edit, showing the model from the back.
<Picture 2> shows the dress (blue-and-white short dress) from the back.

Replace the original upper and lower garments with the dress (blue-and-white short dress) from <Picture 2>. Keep the original shoes and any exposed areas outside the dress. Match the dress neckline, bodice, waist, skirt length, and silhouette. Match the reference garment’s actual color, fit, fabric texture, opacity, and trim. Use the clothing references for garment construction only. Keep the subject, pose, and framing from <Picture 1>.

Preserve the straight-on rear view and the original loose hair. Treat the original hair as a protected foreground layer: preserve its placement, spread, ends, and natural overlap with the garment. Render rear construction only where visible under the original hair and pose.

dress (blue-and-white short dress): blue-and-white short dress: white high-neck floral lace upper panel with long fitted lace sleeves and rounded puff shoulders, ice-blue and white corset bodice with powder-blue boning, layered white ruffle skirt with lobed hem, powder-blue bows and long ribbon tails at the hips

Keep the original background and studio lighting from <Picture 1>. Preserve the original camera angle, centered full-body head-to-toe framing, and visible shoes.
```

