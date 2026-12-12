import { beat, clamp, tau } from './performance';
import type { Layout } from './layout';
import type { Stamp } from './sprites';
import type { Point } from './types';

type Sky = 'after-midnight' | 'star-embrace';
type Shell = {
  launch: Point;
  centre: Point;
  radius: number;
  color: number;
  count: number;
};
const { sin, cos } = Math;
const ivory = 0xfff5d9;
const copper = 0xffbd70;
const rose = 0xff879f;

// All positions use the original plate grid. Keep the trails as well as
// the sparks between the roof line and the branch inside the round window.
const courtyard: Shell = {
  launch: [713, 330],
  centre: [732, 246],
  radius: 46,
  color: rose,
  count: 34,
};
const farBank: Shell = {
  launch: [830, 310],
  centre: [859, 272],
  radius: 24,
  color: copper,
  count: 19,
};
const lowerWindow: Shell = {
  launch: [703, 332],
  centre: [719, 290],
  radius: 26,
  color: rose,
  count: 26,
};

const horizon: Shell = {
  launch: [1564, 409],
  centre: [1603, 179],
  radius: 65,
  color: copper,
  count: 28,
};
const overRiver: Shell = {
  launch: [1493, 416],
  centre: [1504, 309],
  radius: 47,
  color: rose,
  count: 24,
};
const nearBank: Shell = {
  launch: [1295, 418],
  centre: [1320, 250],
  radius: 46,
  color: copper,
  count: 23,
};
const byTower: Shell = {
  launch: [466, 308],
  centre: [467, 175],
  radius: 32,
  color: copper,
  count: 17,
};

function burst(draw: Stamp, shell: Shell, age: number, alpha: number) {
  if (age < -0.88 || age >= 2.04) return;
  const {
    launch: [sx, sy],
    centre: [x, y],
    radius: r,
    color,
    count,
  } = shell;
  if (age < 0) {
    // The tail starts at the roof line. Shorten it as the rocket slows.
    const t = 1 + age / 0.88;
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
      8,
      Math.atan2(dy, dx),
      color,
      a,
    );
    draw('glow', px, py, 9, 9, 0, color, a);
    draw('glow', px, py, 3.8, 3.8, 0, ivory, a);
    return;
  }

  const flash = alpha * (1 - clamp(age / 0.57)) ** 2;
  const ember = alpha * (1 - clamp(age / 1.16));
  draw('glow', x, y, r * 2, r * 2, 0, color, flash * 0.87 + ember * 0.24);
  draw('star', x, y, r * 0.31, r * 0.39, 0.31, ivory, flash + 0.48 * ember);
  const speed = 1 - Math.exp(-age * 3.13);
  const past = Math.max(0, age - 0.31);
  const tail = 1 - Math.exp(-past * 3.13);
  const fall = r * 0.092;
  for (let i = 0; i < count; i++) {
    const phase = i * 2.214;
    const angle = (tau * (i + 0.22 * sin(phase))) / count;
    const range = r * (0.816 + 0.136 * sin(phase * 1.78) + 0.045 * cos(phase));
    const vx = range * cos(angle),
      vy = range * 0.86 * sin(angle);
    const glow = color === rose ? copper : ivory;
    const a = alpha * beat(age, 0, 0.078, 0.52 + 0.15 * sin(phase), 1.6 + 0.44 * cos(phase * 0.92));
    if (a < 0.01) continue;
    const px = x + vx * speed + age * 1.85;
    const py = y + vy * speed + age * age * fall;
    const dx = vx * (speed - tail) + (age - past) * 1.85;
    const dy = vy * (speed - tail) + (age * age - past * past) * fall;
    const twinkle = 0.74 + 0.26 * cos(phase + 12 * age);
    draw(
      'streak',
      px - dx * 0.5,
      py - dy * 0.5,
      Math.hypot(dx, dy),
      8.4,
      Math.atan2(dy, dx),
      color,
      a * 0.91,
    );
    draw('glow', px, py, 10, 10, 0, color, a * twinkle * 0.9);
    draw('glow', px, py, 4.9, 4.9, 0, i % 3 === 0 ? glow : ivory, a * twinkle);
  }
}

/** The still is a moment of the preceding burst. The next one does
 * not launch until the whole window has been quiet for several seconds. */
export function windowFireworks(
  draw: Stamp,
  theme: Sky,
  layout: Layout,
  plate: Point,
  time: number,
  dark: boolean,
) {
  const { scene, width } = layout;
  const top = (-scene.top * plate[1]) / scene.height;
  const right = ((width - scene.left) * plate[0]) / scene.width;
  const midnight = theme === 'after-midnight';
  const period = midnight ? 13.6 : 14.9;
  const age = ((time + 1.28) % period) - 0.88;
  if (midnight) {
    burst(draw, top > 203 ? lowerWindow : courtyard, age, dark ? 0.84 : 1);
    if (right > 894 && top < 236) burst(draw, farBank, age - 1.07, dark ? 0.73 : 0.85);
  } else {
    // One distant, quieter shell. Leave room for the two passing meteors.
    const shell = right < 900 ? byTower : right < 1690 ? nearBank : top > 113 ? overRiver : horizon;
    burst(draw, shell, age, dark ? 0.45 : 0.62);
  }
}
