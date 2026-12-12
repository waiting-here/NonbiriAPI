import type { LunarRig } from './types';

// Samples are in the eye's own tilted frame. Interpolate between the painted
// corners, keeping a flat tip flat even when its neighbour is a steep curve.
function sample(points: readonly number[], x: number) {
  const i = Math.floor(x);
  const f = x - i;
  const a = points[i],
    b = points[i + 1];
  const m = (b - (points[i - 1] ?? a)) / 2;
  const n = ((points[i + 2] ?? b) - a) / 2;
  const y = a + f * (m + f * (3 * (b - a) - 2 * m - n + f * (m + n - 2 * (b - a))));
  return Math.max(Math.min(a, b), Math.min(Math.max(a, b), y));
}

/** One row per eye. RGB stores the upper rim, lower rim, and closed lash.
 * No image readback, feature detection or per-frame canvas work. */
export function lidStrip(lids: LunarRig['lids']) {
  const strip = document.createElement('canvas');
  strip.width = 72;
  strip.height = 2;
  const ctx = strip.getContext('2d');
  if (!ctx) throw new Error('renderer-unavailable');
  const data = ctx.createImageData(strip.width, 2);
  for (const [row, [, upper, lower, shut]] of lids.entries()) {
    for (let i = 0; i < strip.width; i++) {
      const x = ((i + 0.5) * 12) / strip.width;
      const start = (row * strip.width + i) * 4;
      const top = sample(upper, x);
      data.data[start] = 128 + top * 2;
      data.data[start + 1] = 128 + Math.max(top, sample(lower, x)) * 2;
      data.data[start + 2] = 128 + sample(shut, x) * 2;
      data.data[start + 3] = 255;
    }
  }
  ctx.putImageData(data, 0, 0);
  return strip;
}
