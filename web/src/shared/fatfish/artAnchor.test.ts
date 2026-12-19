import { expect, it } from 'vitest';
import { artAnchor } from './artAnchor';
import { containsPolygon } from './engine/geometry';
import type { Polygon } from './engine/types';
const ring = (...points: number[][]) => points.map(([x, y]) => ({ x: x * 64, y: y * 64 }));
const samples: Record<string, Polygon> = {
  island: {
    outer: ring([0, 0], [180, 0], [180, 140], [0, 140]),
    holes: [ring([20, 22], [164, 22], [164, 134], [20, 134])],
  },
  notch: { outer: ring([0, 0], [24, 0], [24, 105], [140, 105], [140, 130], [0, 130]), holes: [] },
  diagonal: { outer: ring([8, 0], [150, 142], [142, 150], [0, 8]), holes: [] },
};
it.each(Object.entries(samples))('keeps grips and marks on the material of a %s', (_, polygon) => {
  for (const kind of ['grip', 'corner', 'center'] as const) {
    const mark = artAnchor(polygon, kind);
    expect(
      containsPolygon(polygon, { x: Math.round(mark.x * 64), y: Math.round(mark.y * 64) }),
    ).toBe(true);
    expect(mark.radius).toBeGreaterThan(4);
    expect(artAnchor(polygon, kind)).toBe(mark);
  }
});
it('centers a plain bowl and places its grip towards the far end', () => {
  const shape = { outer: ring([-50, -16], [50, -16], [50, 16], [-50, 16]), holes: [] };
  expect(artAnchor(shape)).toMatchObject({ x: 0, y: 0, radius: 16, patterned: false });
  expect(artAnchor(shape, 'grip')).toMatchObject({ x: 34, y: 0 });
});
