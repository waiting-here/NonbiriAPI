import { blinkAt } from '@shared/animation/illustration';
import { lunarCards, type LunarTheme } from '../special-scenes';
import type { Arm, LunarRig, Point } from './types';

export const tau = 2 * Math.PI;
export const clamp = (x: number) => Math.max(0, Math.min(1, x));
export function ramp(lo: number, hi: number, x: number) {
  const u = clamp((x - lo) / (hi - lo));
  return u * u * (3 - 2 * u);
}
export function beat(t: number, start: number, rise: number, hold: number, end: number) {
  return ramp(start, rise, t) - ramp(hold, end, t);
}

const cues: Record<
  LunarTheme,
  {
    period: number;
    lead: number;
    tilt: number;
    glance: Point;
    lift: Point;
    nudge: Point;
  }
> = {
  'ink-spring': {
    period: 13.7,
    lead: 1.36,
    tilt: 3.8,
    glance: [-1.7, 2.3],
    lift: [-6, -13],
    nudge: [-14, 9],
  },
  'paper-pair': {
    period: 11.8,
    lead: 0.65,
    tilt: -3.4,
    glance: [0.7, 1.9],
    lift: [1, 19],
    nudge: [0, 0],
  },
  'bell-call': {
    period: 10.9,
    lead: 0.94,
    tilt: 3.6,
    glance: [2.5, 1.5],
    lift: [-8, -17],
    nudge: [-21, -37],
  },
  'star-river': {
    period: 13.3,
    lead: 1.02,
    tilt: -3.1,
    glance: [-2.0, 1.8],
    lift: [-7, -12],
    nudge: [6, -76],
  },
  'first-spring': {
    period: 14.9,
    lead: 0.67,
    tilt: 4.3,
    glance: [-2.4, -1.9],
    lift: [-9, -10],
    nudge: [26, -12],
  },
  'palm-seal': {
    period: 11.7,
    lead: 1.41,
    tilt: 2.2,
    glance: [-1.3, 1.6],
    lift: [-4, -10],
    nudge: [0, 0],
  },
  'after-midnight': {
    period: 14.6,
    lead: 1.52,
    tilt: -2.5,
    glance: [-1.6, 0.7],
    lift: [6, 11],
    nudge: [0, 0],
  },
  'hush-bell': {
    period: 12.7,
    lead: 0.96,
    tilt: 3.1,
    glance: [1.8, 1.2],
    lift: [-4, -12],
    nudge: [0, 0],
  },
  'spring-tide': {
    period: 16.4,
    lead: 1.64,
    tilt: -3.8,
    glance: [-1.8, 0.5],
    lift: [8, -9],
    nudge: [0, 0],
  },
  'star-embrace': {
    period: 13.9,
    lead: 1.3,
    tilt: 2.7,
    glance: [-1.1, -1.3],
    lift: [3, 11],
    nudge: [0, 0],
  },
};

type Timing = readonly [start: number, rise: number, hold: number, end: number];
// Sight, posture, hand, smile. Each phrase has its own anticipation and release.
const acting: Record<LunarTheme, readonly [Timing, Timing, Timing, Timing]> = {
  'ink-spring': [
    [0.15, 0.53, 1.75, 2.19],
    [0.61, 1.36, 2.92, 4.03],
    [1.93, 2.44, 3.62, 5.2],
    [2.08, 2.97, 4.47, 5.53],
  ],
  'paper-pair': [
    [0, 0.56, 1.48, 2.33],
    [1.44, 2.53, 4.12, 5.67],
    [0.45, 2.13, 4.47, 6.61],
    [1.91, 2.72, 5.06, 6.99],
  ],
  'bell-call': [
    [0.26, 0.67, 1.36, 1.82],
    [0.73, 1.36, 1.97, 3.31],
    [1.46, 2.71, 4.41, 5.84],
    [1.62, 2.74, 5.2, 6.92],
  ],
  'star-river': [
    [0.31, 0.65, 1.45, 2.33],
    [0.87, 1.73, 2.55, 4.29],
    [0.72, 1.59, 2.73, 4.21],
    [1.33, 2.36, 4.42, 5.9],
  ],
  'first-spring': [
    [2.05, 2.42, 4.32, 4.87],
    [2.26, 3.22, 4.7, 6.07],
    [0, 0.93, 3.28, 5.32],
    [0.67, 1.51, 5.84, 7.42],
  ],
  'palm-seal': [
    [0.32, 0.87, 1.73, 2.12],
    [1.42, 2.7, 4.52, 6.81],
    [0.93, 2.73, 4.09, 6.19],
    [2.26, 3.35, 5.27, 8.14],
  ],
  'after-midnight': [
    [0, 0.72, 1.45, 2.25],
    [0.44, 2.09, 4.97, 7.48],
    [2.86, 4.79, 6.15, 8.73],
    [2.22, 3.76, 6.18, 8.36],
  ],
  'hush-bell': [
    [0.62, 1.05, 1.65, 2.27],
    [1.02, 2.03, 4.31, 6.32],
    [0, 1.41, 3.46, 5.3],
    [1.67, 2.57, 4.74, 6.97],
  ],
  'spring-tide': [
    [1.29, 1.8, 3.77, 4.47],
    [1.72, 2.92, 4.83, 7.72],
    [0.11, 2.16, 4.34, 6.21],
    [4.15, 5.61, 6.94, 9.72],
  ],
  'star-embrace': [
    [0.8, 1.28, 2.26, 3.37],
    [0, 1.49, 4.26, 7.13],
    [1.36, 3.06, 5.15, 7.7],
    [2.54, 3.96, 5.58, 8.39],
  ],
};

/** Rigid delta. Adding this to a posed vertex is neutral at the origin of the timeline. */
export type Turn = readonly [cosMinusOne: number, sin: number, tx: number, ty: number];
export const identity: Turn = [0, 0, 0, 0];
export function turn([px, py]: Point, radians: number, dx = 0, dy = 0): Turn {
  const c = Math.cos(radians) - 1,
    s = Math.sin(radians);
  return [c, s, dx - c * px + s * py, dy - s * px - c * py];
}
export function moved([x, y]: Point, [c, s, tx, ty]: Turn): Point {
  return [x + c * x - s * y + tx, y + s * x + c * y + ty];
}

function elbow(arm: Arm, shoulder: Point, wrist: Point): Point {
  const [sx, sy] = arm.shoulder,
    [ex, ey] = arm.elbow;
  const [ux, uy] = [arm.wrist[0] - sx, arm.wrist[1] - sy];
  const length = Math.max(1, Math.hypot(ux, uy));
  const along = ((ex - sx) * ux + (ey - sy) * uy) / length;
  const normal = ((ey - sy) * ux - (ex - sx) * uy) / length;
  const dx = wrist[0] - sx - shoulder[0],
    dy = wrist[1] - sy - shoulder[1];
  const next = Math.max(1, Math.hypot(dx, dy));
  // Keep the bend on its original side. At a nearly straight elbow, blend
  // towards the projected pose before the two-bone solution hits a cusp.
  const a = along ** 2 + normal ** 2;
  const b = (length - along) ** 2 + normal ** 2;
  const reach = (next * next + a - b) / (2 * next);
  const bend = Math.sign(normal) * Math.sqrt(Math.max(0, a - reach * reach));
  const fit = ramp(0.04, 0.23, Math.min(Math.abs(normal), Math.abs(bend)) / length);
  const x = (along * next) / length + fit * (reach - (along * next) / length);
  const y = normal + fit * (bend - normal);
  // A foreshortened arm in a portrait can move out of the image plane.
  // Soften that part of the bend before it pulls the sleeve across itself.
  const exShift = sx + shoulder[0] + (x * dx - y * dy) / next - ex;
  const eyShift = sy + shoulder[1] + (x * dy + y * dx) / next - ey;
  const amount = Math.hypot(exShift, eyShift) / (0.49 * arm.radius);
  const limit = 1 / Math.sqrt(1 + amount * amount);
  return [exShift * limit, eyShift * limit];
}

function bendArm(
  arm: Arm | undefined,
  shoulder: Point,
  shift: Point,
  angle: number,
  head: Turn,
  leading?: Turn,
  contact?: Point,
) {
  if (!arm) return { elbow: [0, 0] as Point, hand: identity };
  let hand =
    arm.follow === 'head'
      ? head
      : arm.follow === 'hand'
        ? (leading ?? identity)
        : arm.follow === 'fixed'
          ? identity
          : turn(arm.wrist, angle, ...shift);
  if (contact) {
    // One fingertip rests on her lip. Rotate the wrist about that moving
    // contact so a gesture cannot fold the cheek or compress the smile.
    const [x, y] = moved(contact, head);
    const [wx, wy] = arm.wrist;
    const target = Math.atan2(wy + shift[1] - y, wx + shift[0] - x);
    const rest = Math.atan2(wy - contact[1], wx - contact[0]);
    hand = turn(contact, target - rest, x - contact[0], y - contact[1]);
  }
  return { hand, elbow: elbow(arm, shoulder, moved(arm.wrist, hand)) };
}

export type Pose = ReturnType<typeof poseAt>;
export function poseAt(theme: LunarTheme, rig: LunarRig, time: number, blink?: number) {
  const cue = cues[theme];
  const unit = rig.actor[1] / 1536;
  const t = (time % cue.period) - cue.lead;
  const wind = Math.sin(time * 0.84) * 0.27 + beat(t, 0, 1.86, 2.41, 5.12) * 0.73;
  const [look, tilt, reach, smile] = acting[theme].map((range) => beat(t, ...range));
  const nudge =
    theme === 'star-river' ? beat(t, 0, 0.77, 1.08, 2.51) : beat(t, 0, 0.85, 1.23, 2.97);
  const breathPhase = (time * tau) / (4.7 + cue.lead * 0.54) + 0.11 * Math.sin(time * 0.53);
  const breath = (1 - Math.cos(breathPhase)) * 0.5;
  const shoulder: Point = [
    (cue.tilt * 0.81 * tilt - 0.67 * breath) * unit,
    (-4.1 * breath - 2.25 * reach) * unit,
  ];
  const angle = (((rig.tilt ?? cue.tilt) * tilt - 0.32 * breath) * tau) / 360;
  const head = turn(
    rig.neck,
    angle,
    shoulder[0] + (rig.tilt ?? cue.tilt) * tilt * unit * 0.68,
    shoulder[1] + 1.45 * tilt * unit,
  );
  const [hx, hy] = rig.reach ?? cue.lift;
  const arm = bendArm(
    rig.hand,
    shoulder,
    [hx * reach * unit + shoulder[0] * 0.47, hy * reach * unit + shoulder[1] * 0.38],
    cue.tilt * 0.008 * reach,
    head,
    undefined,
    theme === 'hush-bell' ? rig.mouth[1] : undefined,
  );
  const other = bendArm(
    rig.otherHand,
    shoulder,
    [shoulder[0] * 0.51, shoulder[1] * 0.87],
    tilt * 0.017,
    head,
    arm.hand,
  );
  const [gx, gy] = rig.glance ?? cue.glance;
  const glance: Point = [gx * unit * look, gy * unit * look];
  const close =
    blink ?? blinkAt(time * (0.98 + cue.lead * 0.059) + cue.lead - 1.15, lunarCards[theme]);
  const wink = theme === 'star-river' && blink === undefined ? beat(t, 2.22, 2.37, 2.53, 2.82) : 0;
  const hull = rig.waterline
    ? turn(
        [rig.anchor[0], rig.waterline],
        Math.sin(time * 1.28) * 0.006 + Math.sin(time * 0.72) * 0.004 - nudge * 0.008,
        Math.sin(time * 0.71) * 3.8,
        Math.sin(time * 1.64) * 3.9 + nudge * 1.48,
      )
    : identity;
  return {
    time,
    period: cue.period,
    t,
    wind,
    breath,
    tilt,
    look,
    reach,
    nudge,
    smile,
    head,
    glance,
    shoulder,
    theme,
    hull,
    hand: arm.hand,
    otherHand: other.hand,
    elbow: arm.elbow,
    otherElbow: other.elbow,
    blink: [close, Math.max(wink, close)] as Point,
    companion: [
      unit * cue.nudge[0] * nudge,
      unit * (cue.nudge[1] * nudge + 7.3 * Math.sin(time * 1.85)),
    ] as Point,
  };
}
