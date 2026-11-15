# P0-3 画质与还原度实验（正面）

运行时间 2026-11-15T12:07:32.652Z；ComfyUI http://127.0.0.1:8189；每组 1 张，固定种子 5942031；模特底图 917×1536，连衣裙正面参考 475×605。
`face-neck-native.jpg` 从左到右：试跑成片（768×1280），然后按下表顺序排列；每块都是原始像素裁切，没有缩放。

| 组 | 请求尺寸 | 实际输出 | 状态 | 自入队起耗时 (s) |
|---|---|---|---|---:|
| A-1024-generic | 跟随 Picture 1 | 1024×1728 | done | 35.3 |
| B-2k-generic | 1216×2048 | 1216×2048 | done | 37.8 |
| C-2k-structured | 1216×2048 | 1216×2048 | done | 38.0 |
| D-2k-structured-priority | 1216×2048 | 1216×2048 | done | 37.6 |
| E-1536x2560-structured-priority | 1536×2560 | 1536×2560 | done | 40.6 |

## 实际提交的提示词

### A-1024-generic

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

### B-2k-generic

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

### C-2k-structured

```text
Edit <Picture 1> in place as a realistic e-commerce fitting photograph.
Use the exact same subject from <Picture 1>, including the face, hair, body proportions, stance, hands, and camera angle. Keep the original shoes, foot positions, and full-body head-to-toe framing.
Original clothing in <Picture 1>: white tank top and black shorts
<Picture 1> is the base photograph to edit, showing the model from the front.
<Picture 2> shows the dress (blue-and-white short dress) from the front.

Replace the original upper and lower garments with the dress (blue-and-white short dress) from <Picture 2>. Keep the original shoes and any exposed areas outside the dress. Match the dress neckline, bodice, waist, skirt length, and silhouette. Match the reference garment’s actual color, fit, fabric texture, opacity, and trim. Use the clothing references for garment construction only. Keep the subject, pose, and framing from <Picture 1>.

Preserve the straight-on front pose. Keep the actual placement and scale of front closures, waist details, and visible trims.

dress (blue-and-white short dress): blue-and-white short dress. Neckline: a high white floral-lace stand collar with a small oval cameo pendant at the front of the collar; directly below the collar a rounded keyhole cut-out shows bare skin down to the sweetheart top edge of the corset, framed by a narrow lace yoke that continues over the shoulders into the sleeves. Sleeves: rounded puff shoulders and long fitted floral-lace sleeves. Bodice: opaque white corset with powder-blue boning channels and a row of small center-front hooks. Skirt: layered white ruffles with a lobed hem. Trims: powder-blue satin bows at both hips with long ribbon tails.

Keep the original background and studio lighting from <Picture 1>. Preserve the original camera angle, centered full-body head-to-toe framing, and visible shoes.
```

### D-2k-structured-priority

```text
Edit <Picture 1> in place as a realistic e-commerce fitting photograph.
Use the exact same subject from <Picture 1>, including the face, hair, body proportions, stance, hands, and camera angle. Keep the original shoes, foot positions, and full-body head-to-toe framing.
Original clothing in <Picture 1>: white tank top and black shorts
<Picture 1> is the base photograph to edit, showing the model from the front.
<Picture 2> shows the dress (blue-and-white short dress) from the front.

Replace the original upper and lower garments with the dress (blue-and-white short dress) from <Picture 2>. Keep the original shoes and any exposed areas outside the dress. Match the dress neckline, bodice, waist, skirt length, and silhouette. Match the reference garment’s actual color, fit, fabric texture, opacity, and trim. Use the clothing references for garment construction only. Keep the subject, pose, and framing from <Picture 1>.

Preserve the straight-on front pose. Keep the actual placement and scale of front closures, waist details, and visible trims.

dress (blue-and-white short dress): blue-and-white short dress. Neckline: a high white floral-lace stand collar with a small oval cameo pendant at the front of the collar; directly below the collar a rounded keyhole cut-out shows bare skin down to the sweetheart top edge of the corset, framed by a narrow lace yoke that continues over the shoulders into the sleeves. Sleeves: rounded puff shoulders and long fitted floral-lace sleeves. Bodice: opaque white corset with powder-blue boning channels and a row of small center-front hooks. Skirt: layered white ruffles with a lobed hem. Trims: powder-blue satin bows at both hips with long ribbon tails.

Treat <Picture 2> as the authority for garment construction. Reproduce its exact neckline shape, openings and cut-outs, closures, seams and trim placement. Never fill an opening or cut-out with fabric, and never add panels that are not in <Picture 2>.

Keep the original background and studio lighting from <Picture 1>. Preserve the original camera angle, centered full-body head-to-toe framing, and visible shoes.
```

### E-1536x2560-structured-priority

```text
Edit <Picture 1> in place as a realistic e-commerce fitting photograph.
Use the exact same subject from <Picture 1>, including the face, hair, body proportions, stance, hands, and camera angle. Keep the original shoes, foot positions, and full-body head-to-toe framing.
Original clothing in <Picture 1>: white tank top and black shorts
<Picture 1> is the base photograph to edit, showing the model from the front.
<Picture 2> shows the dress (blue-and-white short dress) from the front.

Replace the original upper and lower garments with the dress (blue-and-white short dress) from <Picture 2>. Keep the original shoes and any exposed areas outside the dress. Match the dress neckline, bodice, waist, skirt length, and silhouette. Match the reference garment’s actual color, fit, fabric texture, opacity, and trim. Use the clothing references for garment construction only. Keep the subject, pose, and framing from <Picture 1>.

Preserve the straight-on front pose. Keep the actual placement and scale of front closures, waist details, and visible trims.

dress (blue-and-white short dress): blue-and-white short dress. Neckline: a high white floral-lace stand collar with a small oval cameo pendant at the front of the collar; directly below the collar a rounded keyhole cut-out shows bare skin down to the sweetheart top edge of the corset, framed by a narrow lace yoke that continues over the shoulders into the sleeves. Sleeves: rounded puff shoulders and long fitted floral-lace sleeves. Bodice: opaque white corset with powder-blue boning channels and a row of small center-front hooks. Skirt: layered white ruffles with a lobed hem. Trims: powder-blue satin bows at both hips with long ribbon tails.

Treat <Picture 2> as the authority for garment construction. Reproduce its exact neckline shape, openings and cut-outs, closures, seams and trim placement. Never fill an opening or cut-out with fabric, and never add panels that are not in <Picture 2>.

Keep the original background and studio lighting from <Picture 1>. Preserve the original camera angle, centered full-body head-to-toe framing, and visible shoes.
```

