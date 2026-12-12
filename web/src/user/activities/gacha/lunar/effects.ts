import { attachedPoint, propPoint } from './actor';
import type { Device } from './device';
import { echoes, fireworks, glint, petals, riverWater, shimmer } from './festival';
import type { Layout } from './layout';
import { beat, clamp, moved, ramp, type Pose } from './performance';
import { sprites, type Stamp } from './sprites';
import type { LunarRig, Point } from './types';

const warm = 0xffda90;
const { sin, cos } = Math;
const hoofprints: Point[] = [
  [629, 1001],
  [654, 942],
  [640, 869],
  [666, 811],
  [660, 742],
  [681, 688],
];

function inkAndGold(draw: Stamp, rig: LunarRig, pose: Pose, p: Point) {
  const { t, time } = pose;
  const scroll = rig.layers?.find((l) => l.name === 'scroll');
  if (scroll)
    for (const [i, point] of hoofprints.entries()) {
      const a = beat(t, 2.64 + 0.23 * i, 2.91 + 0.23 * i, 3.4 + 0.21 * i, 4.9 + 0.16 * i);
      if (a === 0) continue;
      const [x, y] = attachedPoint(point, scroll, rig, pose);
      draw('glow', x, y, 56, 50, 0, warm, 0.44 * a);
      draw('hoof', x, y, 19, 18, 0.38, 0xffdca0, a * 0.96);
    }
  const sheep = rig.layers?.find((l) => l.name === 'sheep');
  if (sheep) {
    const [x, y] = attachedPoint([79, 681], sheep, rig, pose);
    for (let i = 0; i < 12; i++) {
      const u = (time * 1.15 + i * 0.412) % 1;
      const a = beat(t, 0.11, 0.87, 1.68, 2.61) * beat(u, 0, 0.12, 0.35, 1);
      const d = 5 + 6 * sin(3.13 * u);
      draw(
        'fleck',
        x - u * (112 + 49 * sin(i * 3.22)),
        y + u * (94 + 15 * cos(i)),
        d,
        d * 1.27,
        0.72,
        0x281d20,
        0.86 * a,
      );
    }
  }
  const flash = beat(t, 1.42, 1.78, 2.17, 2.87);
  glint(draw, ...p, 37, flash, 0.2 * t);
  const bell = moved([609, 290], pose.head);
  glint(draw, ...bell, 33, beat(t, 2.77, 3.11, 3.23, 3.81), time * 0.42);
}

function sillBell(draw: Stamp, rig: LunarRig, pose: Pose) {
  const { t, time } = pose;
  const bell = rig.layers?.find((layer) => layer.name === 'bell');
  if (bell) {
    const pos = attachedPoint([245, 416], bell, rig, pose);
    // The bell belongs to the sill in plate coordinates, not the hand.
    glint(draw, ...pos, 35, beat(t, 0.11, 0.56, 0.79, 1.85), time * 0.64);
  }
}

function twinHorns(draw: Stamp, pose: Pose, p: Point) {
  const { t } = pose;
  // Both heads are cut out of one piece of paper. Follow this exact hand
  // transform so the travelling pinpricks meet inside the negative space.
  const u = ramp(1.14, 2.94, t);
  const a = beat(t, 0.93, 1.58, 3.07, 3.69);
  for (const sign of [-1, 1]) {
    const x = 527 + sign * (93 - 88 * u);
    const y = 412 - 48 * sin(u * 2.89) - 17 * u;
    const point = moved([x, y], pose.hand);
    glint(draw, ...point, 27, a * 0.98, sign * 2.54 * u);
  }
  const flash = beat(t, 2.61, 2.99, 3.63, 5.47);
  draw('glow', ...p, 196, 132, 0, 0xffc44b, 0.32 * flash);
  glint(draw, p[0], p[1] - 27, 58, flash, 0.64 * t);
}

// The house bells are already painted into both plates. Light runs along
// those rims, converging at the small bell on the raised wrist.
const copper: Point[] = [
  [254, 47],
  [305, 104],
  [366, 144],
  [418, 178],
  [471, 214],
  [519, 231],
  [562, 261],
  [628, 284],
  [713, 300],
  [776, 305],
  [835, 304],
  [886, 295],
  [955, 280],
  [999, 268],
  [1050, 246],
  [1098, 220],
  [1140, 190],
  [1180, 154],
  [1207, 127],
  [1240, 90],
];
function houseBells(draw: Stamp, pose: Pose) {
  for (const [i, [x, y]] of copper.entries()) {
    const u = pose.t - 0.42 + Math.abs(i - 9) * 0.126;
    const a = beat(u, -0.22, 0, 0.052, 0.42);
    if (a > 0) glint(draw, x, y, 24 + 9 * sin(i * 0.37), a * 0.86, 0.47 * sin(i) * u);
  }
}

function starWindow(draw: Stamp, rig: LunarRig, active: Set<string>, pose: Pose, dark: boolean) {
  const { t, time } = pose;
  // The two meteors travel to the left, away from the curtain. Light on the
  // distant tower then runs towards the bedside lantern and down to the bell.
  for (let i = 0; i < 2; i++) {
    const u = (t + 0.81 - i * 0.43) / 1.42;
    if (u < 0 || u > 1) continue;
    const a = beat(u, 0, 0.15, 0.73, 1);
    const x = 1492 + i * 147 - 602 * u;
    const y = 44 + 67 * i + 167 * u - 29 * sin(u * Math.PI);
    const angle = Math.atan2(167 - 91 * cos(u * Math.PI), -602);
    draw('streak', x - 56 * cos(angle), y - 56 * sin(angle), 143, 13, angle, 0xffdeaa, a);
    glint(draw, x, y, 18, 0.91 * a, 0.62 + u);
  }
  for (const [i, [x, y]] of [
    [821, 387],
    [678, 362],
    [534, 385],
    [672, 476],
    [492, 485],
  ].entries()) {
    const u = t - i * 0.128;
    const a = beat(u, 0.24, 0.53, 0.67, 1.46);
    draw('glow', x, y, 88, 73, 0, 0xffb952, a * 0.47);
    glint(draw, x, y, 23, a, 0.33 * time);
  }
  const lamp = rig.layers?.find((l) => l.name === 'star-lamp');
  if (lamp && active.has(lamp.name)) {
    const [x, y] = attachedPoint([218, 372], lamp, rig, pose);
    const a = beat(t, 0.81, 1.59, 2.06, 3.17);
    const k = 0.68 + 0.16 * sin(time * 1.31) + 0.16 * sin(time * 2.38);
    draw(
      'glow',
      x,
      y,
      327 + 96 * a,
      319 + 106 * a,
      0,
      0xffbc55,
      (dark ? 0.52 : 0.4) * k + 0.43 * a,
    );
    glint(draw, x + 68, y, 34, a, 0.43 * t);
    glint(draw, x - 69, y, 34, a, -0.44 * t);
  }
  const sheep = rig.layers?.find((l) => l.name === 'lamb');
  if (sheep && active.has(sheep.name)) {
    const [x, y] = attachedPoint([219, 549], sheep, rig, pose);
    const a = beat(t, 1.49, 1.93, 2.31, 3.3);
    glint(draw, x, y, 38, a, 0.17 * t);
    echoes(draw, [x, y], 72, t - 1.83, 0xffdc98);
  }
}

function nearStars(draw: Stamp, p: Point, t: number) {
  const [x, y] = p;
  for (let i = 0; i < 3; i++) {
    const u = clamp((t - 1.63 - 0.34 * i) / 1.18);
    const a = beat(u, 0, 0.15, 0.68, 1);
    const xx = x + (1 - u) * (116 + 48 * i) + 37 * sin(u * 3.14);
    const yy = y - (1 - u) * (62 + 21 * i) - 33 * sin(u * 3.14);
    draw('streak', xx + 12, yy - 8, 45, 5, Math.PI - 0.59, 0xffe5bc, a * 0.76);
    glint(draw, xx, yy, 13 + i, a, 0.53 * u, 0xffe5bc);
  }
  glint(draw, x, y, 52, beat(t, 2.54, 3.21, 4.33, 6.55), t * 0.66);
}

export function makeEffects(
  gpu: Device,
  registration: LunarRig,
  images: Map<string, HTMLImageElement>,
  dark: boolean,
) {
  const active = new Set(images.keys());
  const supported = active.has('scene');
  const figure = active.has('hero');
  const rig = {
    ...registration,
    layers: registration.layers?.filter((layer) => active.has(layer.name)),
  };
  const batch = sprites(gpu, images.get('ram'));
  return (layout: Layout, pose: Pose, front: boolean) => {
    const scene = batch.plane(layout, layout.scene, rig.plate);
    const actor = batch.plane(layout, layout.actor, rig.actor);
    const { time, t, theme } = pose;
    const p = propPoint(rig, pose);
    const [ex, ey] = rig.event;
    if (!front && supported) {
      if (theme === 'paper-pair') {
        sillBell(scene, rig, pose);
        petals(scene, [286, 67], pose.wind, time, dark);
      }
      if (theme === 'bell-call') petals(scene, [1262, 68], -pose.wind, time, dark);
      if (theme === 'hush-bell') houseBells(scene, pose);
      if (theme === 'palm-seal') {
        const a = beat(t, 0.23, 0.87, 1.35, 2.63);
        glint(scene, ex, ey, 32, a, time * 0.61);
        scene('glow', ex, ey + 33, 103, 74, 0, 0xff8442, 0.27 * a);
      }
      if (theme === 'first-spring') fireworks(scene, pose, rig, batch.firework, layout);
      if (theme === 'after-midnight') {
        const a = 0.34 + 0.143 * sin(time * 1.42) + 0.12 * cos(time * 3.71);
        const u = (time * 0.17) % 1;
        const r = 62 + 53 * ramp(0.06, 0.73, u);
        for (let i = 0; i < 24; i++) {
          const angle = i * 2.3999;
          const x = 859 + cos(angle) * r;
          const y = 254 + sin(angle) * r * 0.76 + u * u * 52;
          const fade = beat(u, 0.02, 0.13, 0.19, 0.64) * (0.5 + 0.46 * cos(i * 2.2 + time * 5));
          scene('streak', x, y, 14, 9, angle, 0xffaf90, fade);
          scene('glow', x, y, 13, 13, 0, 0xff9d76, fade * 0.87);
        }
        scene('glow', ex, ey, 287, 316, 0, 0xff9737, a * (dark ? 0.94 : 0.61));
        for (let i = 0; i < 6; i++) {
          const u = (time * 0.19 + i * 0.313) % 1;
          scene(
            'fleck',
            ex + 34 * sin(i) - 19 * sin(6 * u),
            ey - 126 * u,
            4,
            6,
            u,
            warm,
            beat(u, 0, 0.2, 0.49, 1) * 0.6,
          );
        }
      }
      if (theme === 'spring-tide') {
        // Follow each of the three reflections between the balcony posts.
        // The nearest crest reaches the lamp, then the next two catch it.
        for (const [i, [x, y, h]] of [
          [-166, 17, 96],
          [0, 6, 108],
          [215, -25, 112],
        ].entries()) {
          const rise = beat(t, 0.13 + i * 0.55, 0.89 + i * 0.55, 1.53 + i * 0.55, 3.45 + i * 0.55);
          shimmer(scene, ex + x, ey + y, 75, h, time + i * 0.63, 0xffcc78, 0.62 + 0.38 * rise);
          scene('wake', ex + x, ey + y + 7, 59 + 20 * rise, 9 + 7 * rise, 0, 0xffefa8, 0.74 * rise);
        }
      }
      if (theme === 'star-embrace') starWindow(scene, registration, active, pose, dark);
    } else if (front && figure) {
      switch (theme) {
        case 'ink-spring':
          inkAndGold(actor, rig, pose, p);
          break;
        case 'paper-pair':
          if (active.has('paper')) twinHorns(actor, pose, p);
          break;
        case 'bell-call': {
          const sheep = rig.layers?.find((l) => l.name === 'sheep');
          if (sheep) {
            const bell = attachedPoint([741, 626], sheep, rig, pose);
            echoes(actor, bell, 78, t - 0.64);
            glint(actor, ...bell, 31, beat(t, 0.64, 0.91, 1.26, 1.84), -0.16 * t);
          }
          if (active.has('forearm')) {
            echoes(actor, p, 105, t - 2.29);
            glint(actor, ...p, 44, beat(t, 2.15, 2.74, 3.37, 4.86), t * 0.36);
          }
          break;
        }
        case 'first-spring': {
          const pin = moved([630, 97], pose.head);
          const a = beat(t, 1.47, 1.64, 1.87, 2.24) + beat(t, 3.14, 3.53, 3.86, 4.69);
          glint(actor, ...pin, 43, a, -0.34 * t);
          glint(actor, ...p, 29, beat(t, 0.73, 1.24, 1.34, 2.2), 0.54 * t);
          break;
        }
        case 'palm-seal': {
          const a = beat(t, 1.54, 2.27, 3.58, 4.23),
            u = ramp(1.64, 3.89, t);
          const relief = moved([rig.prop[0] - 22 + u * 46, rig.prop[1] + 16 - 29 * u], pose.hand);
          actor('glow', ...p, 97, 93, 0, 0xffb55e, 0.28 * a);
          glint(actor, ...relief, 27, a, t * 0.46);
          break;
        }
        case 'after-midnight':
          if (active.has('pendant'))
            glint(actor, ...p, 32, 0.94 * beat(t, 3.37, 4.08, 5.78, 7.47), t * 0.27);
          break;
        case 'hush-bell':
          if (active.has('pendant')) {
            echoes(actor, p, 63, t - 0.21);
            glint(actor, ...p, 38, beat(t, 0.34, 1.25, 1.81, 3.71), -0.42 * t);
          }
          break;
        case 'spring-tide':
          glint(actor, ...p, 38, beat(t, 0.4, 1.27, 2.17, 4.37), -0.47 * t, 0xade4ff);
          break;
        case 'star-embrace': {
          const earring = rig.layers?.find((layer) => layer.name === 'ear-star');
          nearStars(actor, p, t);
          const pin = moved([934, 291], pose.head);
          glint(actor, ...pin, 43, beat(t, 1.71, 2.39, 2.63, 3.39), -0.7 * t, 0xc4ebff);
          if (earring) {
            const star = attachedPoint([643, 413], earring, rig, pose);
            glint(actor, ...star, 38, beat(t, 3.28, 3.83, 4.03, 5.12), t * 0.53, 0xcafff9);
          }
          break;
        }
      }
    }
    if (theme === 'star-river' && supported && figure) riverWater(actor, pose, rig, p, front);
    batch.draw();
  };
}
