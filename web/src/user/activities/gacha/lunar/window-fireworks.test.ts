import { expect, it } from 'vitest';
import { lunarRig } from './assets';
import { lunarLayout, place } from './layout';
import type { Point, Rect } from './types';
import { windowFireworks } from './window-fireworks';

// The clear sky bounded by the upper lattice, plum blossom and roof tiles
// in Claude's window, and by the lamp, tower and curtain in Gemini's.
const clearSky: Record<'after-midnight' | 'star-embrace', Rect[]> = {
  'after-midnight': [
    [650, 190, 139, 151],
    [811, 240, 86, 79],
    [790, 228, 63, 100],
  ],
  'star-embrace': [
    [414, 116, 93, 206],
    [1220, 89, 484, 348],
  ],
};

for (const theme of ['after-midnight', 'star-embrace'] as const) {
  it('launches, blooms and leaves a clear sky between bursts in ' + theme, () => {
    const rig = lunarRig(theme);
    for (const [variant, width, height] of [
      ['card', 1024, 1536],
      ['illustration', 1920, 1080],
      ['cover', 1920, 640],
      ['appearance', 390, 844],
    ] as const) {
      const layout = lunarLayout(rig, width, height, variant);
      const stray: Point[] = [];
      const sequence = [];
      for (let frame = 0; frame < 16 * 20; frame++) {
        const seconds = frame / 20;
        let rays = 0,
          light = 0;
        windowFireworks(
          (shape, x, y, w, h, angle, _color, alpha) => {
            if (alpha < 0.01) return;
            const u = Math.abs(Math.cos(angle)),
              v = Math.abs(Math.sin(angle));
            const dx = (u * w + v * h) * 0.5,
              dy = (v * w + u * h) * 0.5;
            if (
              !clearSky[theme].some(
                ([left, top, sw, sh]) =>
                  x - dx >= left && y - dy >= top && x + dx <= left + sw && y + dy <= top + sh,
              )
            )
              stray.push([x, y]);
            const [px, py] = place([x, y], layout.scene, rig.plate);
            if (px < 0 || py < 0 || px > width || py > height) return;
            if (shape === 'streak') {
              if (theme === 'after-midnight' && variant === 'card' && px < width * 0.9)
                stray.push([x, y]);
              rays++;
            }
            light += alpha;
          },
          theme,
          layout,
          rig.plate,
          seconds,
          false,
        );
        sequence.push({ rays, light });
      }
      expect(stray.slice(0, 2), variant).toEqual([]);
      expect(sequence[0].rays, variant).toBeGreaterThan(10);
      expect(
        sequence.slice(60, 240).every((frame) => frame.light === 0),
        variant,
      ).toBe(true);
      const rising = sequence.findIndex((frame, index) => index >= 240 && frame.rays === 1);
      expect(rising, variant).toBeGreaterThan(240);
      expect(
        sequence.slice(rising + 1).some((frame) => frame.rays > 10),
        variant,
      ).toBe(true);
    }
  });
}
