import { containsPolygon } from './engine/geometry';
import type { Polygon, Point } from './engine/types';

interface Interior extends Point {
  radius: number;
  patterned: boolean;
}
const cache = new WeakMap<Polygon, Map<string, Interior>>();

// Find a spot for an icon, grip or label on the solid part of a shape. All
// calculations here are decorative. Collision and picking use the contours.
export function artAnchor(
  polygon: Polygon,
  kind: 'center' | 'grip' | 'corner' = 'center',
): Interior {
  const cached = cache.get(polygon)?.get(kind);
  if (cached) return cached;
  const rings = [polygon.outer, ...polygon.holes];
  const xs = polygon.outer.map((p) => p.x),
    ys = polygon.outer.map((p) => p.y);
  const x0 = Math.min(...xs),
    y0 = Math.min(...ys),
    w = Math.max(...xs) - x0,
    h = Math.max(...ys) - y0;
  const x = x0 + w * (kind === 'corner' ? 0.9 : kind === 'grip' && w >= h ? 0.84 : 0.5);
  const y = y0 + h * (kind === 'corner' ? 0.1 : kind === 'grip' && w < h ? 0.16 : 0.5);
  const clear = (x: number, y: number) => {
    let nearest = Infinity;
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i],
          b = ring[(i + 1) % ring.length],
          vx = b.x - a.x,
          vy = b.y - a.y;
        const t = Math.max(
          0,
          Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / (vx * vx + vy * vy || 1)),
        );
        const dx = x - a.x - t * vx,
          dy = y - a.y - t * vy;
        nearest = Math.min(nearest, dx * dx + dy * dy);
      }
    return Math.sqrt(nearest);
  };
  const outer = polygon.outer;
  const turns = outer.map((a, i) => {
    const b = outer[(i + 1) % outer.length],
      c = outer[(i + 2) % outer.length];
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  });
  const patterned =
    !!polygon.holes.length || (turns.some((v) => v > 0) && turns.some((v) => v < 0));
  const valid = containsPolygon(polygon, { x, y });
  let best = { x, y, radius: valid ? clear(x, y) : 0 };
  const desired = kind === 'center' ? Math.min(w / 2, h / 2, 38 * 64) : 10 * 64;
  if (!valid || best.radius < desired * 0.85) {
    let score = valid ? best.radius : -Infinity;
    // The even/odd intervals handle holes, oblique slivers and concavities.
    for (let row = 0; row < 17; row++) {
      const py = y0 + (h * (row + 0.5)) / 17;
      const hits: number[] = [];
      for (const ring of rings)
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i],
            b = ring[(i + 1) % ring.length];
          if (a.y <= py === b.y <= py) continue;
          hits.push(a.x + ((py - a.y) * (b.x - a.x)) / (b.y - a.y));
        }
      hits.sort((a, b) => a - b);
      for (let n = 0; n + 1 < hits.length; n += 2) {
        const a = hits[n],
          b = hits[n + 1];
        if (b <= a) continue;
        const px = (a + b) / 2,
          radius = clear(px, py);
        const value = Math.min(radius, desired) - 0.07 * Math.hypot(px - x, py - y);
        if (value > score) {
          score = value;
          best = { x: px, y: py, radius };
        }
      }
    }
  }
  const result = { x: best.x / 64, y: best.y / 64, radius: best.radius / 64, patterned };
  const entries = cache.get(polygon) ?? new Map<string, Interior>();
  entries.set(kind, result);
  cache.set(polygon, entries);
  return result;
}
