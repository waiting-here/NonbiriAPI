import type { Layout } from './layout';
import { localTurn } from './actor';
import { beat, clamp, moved, ramp, tau, type Pose } from './performance';
import type { Stamp } from './sprites';
import type { LunarRig, Point } from './types';

const pearl = 0xfff4d4;
const gold = 0xffc86b;
const moon = 0xc6ecff;
const { sin, cos } = Math;

export function glint(
  draw: Stamp,
  x: number,
  y: number,
  d: number,
  a: number,
  angle: number,
  color = gold,
) {
  draw('glow', x, y, d * 2.35, d * 2.35, 0, color, a * 0.48);
  draw('star', x, y, d * 0.81, d, angle, 0xfffaf3, a);
}

export function echoes(draw: Stamp, p: Point, r: number, t: number, color = gold) {
  for (let i = 0; i < 3; i++) {
    const u = (t - i * 0.33) / 1.34;
    const a = 0.83 * beat(u, 0, 0.15, 0.28, 1);
    if (a <= 0) continue;
    const d = r * (0.52 + 1.68 * u);
    draw('arc', ...p, d, d * 0.76, -0.19, color, a);
    draw('arc', ...p, d, d * 0.76, Math.PI - 0.19, color, a);
    glint(draw, p[0] + d * (0.4 - 0.12 * u), p[1] - d * (0.17 + 0.16 * u), d * 0.111, a, 0.3 + u);
  }
}

// A flower tumbles edge-on as it falls, so the apparent width passes through
// zero. The irregular timings make separate branches release at different times.
export function petals(draw: Stamp, origin: Point, wind: number, seconds: number, night: boolean) {
  for (let i = 0; i < 8; i++) {
    const drift = i * 1.37,
      period = 6 + 1.58 * sin(drift);
    const u = (seconds / period + i * 0.619) % 1;
    const x = origin[0] + 43 * i + 72 * sin(u * 7.88 + drift) + 83 * u + 20 * wind;
    const y = origin[1] + u * (462 + 57 * sin(drift)) + 18 * sin(u * 11.3 + drift);
    const h = 13 + 4.44 * cos(drift * 1.76);
    const w = h * cos(6 * u + drift);
    const opacity = 0.95 * beat(u, 0.04, 0.15, 0.73, 1);
    const color = i % 3 === 0 ? 0xffd7bc : i % 3 === 1 ? 0xef766a : 0xfdada3;
    if (night) draw('glow', x, y, 36, 36, 0, 0xffcca3, opacity * 0.27);
    draw('petal', x, y, w, h, sin(11 * u + drift) * 2.47 + drift, color, opacity);
  }
}

export function shimmer(
  draw: Stamp,
  x: number,
  y: number,
  w: number,
  h: number,
  t: number,
  color: number,
  alpha: number,
) {
  draw('glow', x, y + 0.33 * h, w, h * 1.45, 0, color, 0.22 * alpha);
  for (let i = 0; i < 13; i++) {
    const u = (i + 0.5) / 13;
    const q = t * (1.82 + u * 0.45) + i * 2.271;
    const xx = x + w * (0.21 * sin(q * 1.41) + 0.11 * sin(i * 1.05));
    const yy = y + u * h + 2.13 * sin(q * 0.91);
    const d = w * (0.34 + 0.23 * cos(q + 0.43)) * (1 - 0.41 * u);
    const fade = 0.74 * alpha * (1 - u ** 2) * (0.56 + 0.44 * sin(q - 0.52));
    draw('glow', xx, yy, d * 1.51, h * 0.117, 0.04 * sin(q), color, fade);
    draw('streak', xx, yy, d, h * 0.097, sin(q) * 0.053, pearl, fade);
  }
}

export function riverWater(draw: Stamp, pose: Pose, rig: LunarRig, prop: Point, front: boolean) {
  const { time, t } = pose;
  const line = rig.waterline!;
  const [x, y] = moved([rig.anchor[0], line], pose.hull);
  if (!front) {
    if (rig.layers?.some((x) => x.name === 'lantern'))
      shimmer(draw, prop[0], prop[1] + 173, 210, 257, time, gold, 0.94);
    draw('glow', x, y + 6, 534, 132, 0, 0x172e65, 0.71);
    const whale = rig.layers?.find((x) => x.name === 'whale');
    if (whale) {
      const [sx, sy] = moved([167, 1375], localTurn(whale, pose, rig));
      draw('glow', sx, 1375, 186, 65, 0, 0x112759, 0.74 - 0.41 * pose.nudge);
      draw('wake', sx, 1375, 167 + pose.nudge * 136, 61, 0, moon, 0.7 - 0.5 * pose.nudge);
      for (let i = 0; i < 10; i++) {
        const u = t - 0.05 * i;
        if (u < 0 || u > 1.2) continue;
        const gx = sx + (i % 2 === 0 ? -1 : 1) * (39 + 11 * i + 21 * u);
        const gy = sy + 13 + 98 * u * u - (94 - 28 * sin(i)) * u;
        const d = 6.6 + 3.2 * cos(i * 3.62);
        draw('droplet', gx, gy, d, d * 1.73, sin(i) * 0.59, moon, beat(u, 0, 0.11, 0.48, 1.2));
      }
    }
    return;
  }
  for (let i = 0; i < 3; i++) {
    const u = (time * 0.42 + i / 3) % 1;
    const d = 254 + u * 280;
    const alpha = beat(u, 0, 0.15, 0.4, 1);
    draw('wake', x, y + u * 16, d, 45 + u * 63, 0, moon, 0.76 * alpha);
    draw('wake', x - 12, y + u * 14, d * 0.76, 33 + u * 42, 0, pearl, 0.52 * alpha);
  }
  for (const dir of [-1, 1]) {
    const px = x + 117 * dir + 6 * sin(time * 1.48);
    draw('glow', px, y - 1, 152, 23, 0.097 * dir, 0xb6e3ff, 0.36);
    draw('wake', px, y - 8, 117, 26 + 8 * sin(time * 2.1), dir * -0.12, moon, 0.72);
  }
}

/** Fireworks start at the visible skyline. Their trailing sparks cannot
 * extend below that point as they emerge from behind a roof. */
export function ascent(
  draw: Stamp,
  [sx, sy]: Point,
  [x, y]: Point,
  t: number,
  color: number,
  alpha: number,
  size = 1,
) {
  const u = t * (1.53 - 0.53 * t);
  const tail = Math.min(u, 0.27 - 0.16 * t);
  const dx = x - sx,
    dy = y - sy;
  const px = sx + dx * u,
    py = sy + dy * u;
  const a = alpha * beat(t, 0, 0.13, 0.87, 1.02);
  draw(
    'streak',
    px - dx * tail * 0.5,
    py - dy * tail * 0.5,
    Math.hypot(dx, dy) * tail,
    8 * size,
    Math.atan2(dy, dx),
    color,
    a,
  );
  draw('glow', px, py, 9 * size, 9 * size, 0, color, a);
  draw('glow', px, py, 3.8 * size, 3.8 * size, 0, pearl, a);
}

// The left eaves and suspended lantern occupy the corner of the terrace.
// Falling embers disappear on the far side of the houses and mountain ridge.
function terraceRidge(x: number) {
  return 356 + 34 * ramp(263, 327, x) + 28 * ramp(465, 553, x);
}
function terraceSky(x: number, y: number) {
  const eaves = 172 - 51 * ramp(205, 305, x) - 86 * ramp(303, 372, x) - 36 * ramp(376, 454, x);
  const ridge = terraceRidge(x);
  return ramp(184, 209, x) * ramp(eaves + 8, eaves + 32, y) * (1 - ramp(ridge - 18, ridge, y));
}

function rocket(
  draw: Stamp,
  path: Point[],
  x: number,
  y: number,
  w: number,
  h: number,
  t: number,
  flip: number,
  color: number,
) {
  if (t < -0.94 || t > 3.6) return;
  if (t <= 0) {
    const sx = x - 19 * flip;
    ascent(draw, [sx, terraceRidge(sx) - 15], [x, y], clamp(1 + t / 0.94), color, 0.98, 2.1);
    return;
  }
  const burst = ramp(0, 0.72, t),
    fade = beat(t, 0.03, 0.43, 1.71, 3.42);
  const s = 0.42 + 0.58 * burst + 0.063 * ramp(0.83, 3.43, t);
  const cy = y - t * 7.7;
  draw('glow', x, cy, w * 1.34, h * 1.34, 0, color, 0.63 * beat(t, 0, 0.11, 0.16, 1.24));
  for (let i = 0; i < 33; i++) {
    const angle = (i * tau) / 33 + 0.23 * sin(i * 8.13);
    const radius = w * (0.34 + 0.19 * sin(i * 2.22) ** 2 + 0.04 * cos(i * 3.15));
    const speed = 1 - Math.exp(-2.51 * t);
    const dx = radius * cos(angle),
      dy = radius * sin(angle) * 0.83;
    const xx = x + speed * dx,
      yy = y + speed * dy + t * t * 13;
    const a = terraceSky(xx, yy) * beat(t, 0, 0.07, 0.45 + 0.17 * sin(i), 2 + 0.53 * cos(i));
    draw('streak', xx, yy, 58 * (1 - speed) + 12, 8, Math.atan2(dy + 47 * t * t, dx), color, a);
    draw('glow', xx, yy, 9, 9, 0, pearl, a);
  }
  draw('ram', x, cy, w * s * flip, h * s, 0, 0xffffff, fade);
  for (const [i, p] of path.entries()) {
    const q = i * 2.11;
    const lag = ramp(1.28 + 0.29 * sin(q), 3.44, t);
    const xx = x + w * s * flip * p[0] + lag * 33 * sin(q);
    const yy = cy + h * s * p[1] + lag * lag * (79 + 42 * cos(q));
    const a = terraceSky(xx, yy) * fade * (0.52 + 0.45 * cos(q + 8.4 * t));
    draw('glow', xx, yy, 13, 13, 0, color, a);
    if (i % 7 === 0) draw('star', xx, yy, 11, 14, q + 0.3 * t, pearl, Math.max(0, a - 0.14));
  }
}

export function fireworks(draw: Stamp, pose: Pose, rig: LunarRig, path: Point[], layout: Layout) {
  const { time, t } = pose;
  const boat = rig.layers?.find((layer) => layer.name === 'boat');
  if (boat) {
    const [x, y, w, h] = boat.rect;
    const [px, py] = moved([x + w * 0.64, y + h * 0.879], localTurn(boat, pose, rig));
    shimmer(draw, px, py, 77, 28, time, gold, 0.84);
    draw('wake', px - 24, py, w * 0.82, 19, 0, 0xaddfff, 0.64);
  }
  const ram = rig.layers?.find((layer) => layer.name === 'ram');
  if (!ram) return;
  const [left, top, w, h] = ram.rect;
  const x = left + w * 0.5,
    y = top + h * 0.5;
  const { width, height, scene } = layout;
  const portrait = width < height;
  const edge = (-scene.left * rig.plate[0]) / scene.width;
  const span = (width * rig.plate[0]) / scene.width;
  const sky = (-scene.top * rig.plate[1]) / scene.height;
  const size = Math.min(1, span / (2 * w));
  const inset = 0.52 * w * size;
  const inView = (px: number) => Math.min(edge + span - inset, Math.max(edge + inset, px));
  const opening = 1 - ramp(0.09, 1.66, time);
  draw('ram', inView(x), Math.max(y, sky + 84), w * size, h * size, 0, 0xffffff, opening);
  const groups = portrait
    ? [
        [397, 121, 0.91],
        [839, 240, 0.87],
        [817, 94, 0.91],
      ]
    : [
        [x - 92, y + 164 + sky * 0.04, 0.85],
        [x + 267, y + 116 + sky * 0.56, 1.04],
        [x + 59, Math.max(y + 21, sky + 111), 1.24],
      ];
  for (const [i, [px, py, scale]] of groups.entries()) {
    rocket(
      draw,
      path,
      inView(px),
      py,
      w * scale * size,
      h * scale * size,
      t - 1.37 - i * 0.924,
      i === 1 ? -1 : 1,
      [0xffd36a, 0xffa2ba, 0xffdc86][i],
    );
  }
}
