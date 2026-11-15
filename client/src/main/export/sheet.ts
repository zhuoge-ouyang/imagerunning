import { readFile } from 'node:fs/promises';
import sharp, { type OverlayOptions } from 'sharp';

const GUTTER = 16;

/** 正、侧、背由调用方按 ANGLES 传入。按最高成片等比缩放，白底便于分隔透明边缘。 */
export async function contactSheet(sources: string[]): Promise<Buffer> {
  const frames = await Promise.all(sources.map(async (source) => {
    const bytes = await readFile(source);
    return { bytes, height: (await sharp(bytes).metadata()).autoOrient.height };
  }));
  const height = Math.max(...frames.map((frame) => frame.height));
  const layers: OverlayOptions[] = [];
  let left = 0;
  for (const frame of frames) {
    const { data, info } = await sharp(frame.bytes).autoOrient().resize({ height }).png().toBuffer({ resolveWithObject: true });
    layers.push({ input: data, left, top: 0 });
    left += info.width + GUTTER;
  }
  return sharp({
    create: { width: left - GUTTER, height, channels: 3, background: '#fff' },
  }).composite(layers).png().toBuffer();
}
