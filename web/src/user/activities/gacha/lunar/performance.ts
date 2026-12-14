import type { LunarTheme } from '../special-scenes';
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
    blinks: readonly [glance: number, pause: number, last: number];
    lead: number;
    tilt: number;
    glance: Point;
    lift: Point;
    nudge: Point;
  }
> = {
  'ink-spring': {
    period: 13.7,
    blinks: [3.04, 7.35, 11.76],
    lead: 1.36,
    tilt: 3.8,
    glance: [-1.7, 2.3],
    lift: [-6, -13],
    nudge: [-14, 9],
  },
  'paper-pair': {
    period: 11.8,
    blinks: [2.2, 5.89, 9.92],
    lead: 0.65,
    tilt: -3.4,
    glance: [0.7, 1.9],
    lift: [1, 19],
    nudge: [0, 0],
  },
  'bell-call': {
    period: 10.9,
    blinks: [2.03, 5.26, 8.72],
    lead: 0.94,
    tilt: 3.6,
    glance: [2.5, 1.5],
    lift: [-8, -17],
    nudge: [-21, -37],
  },
  'star-river': {
    period: 13.3,
    blinks: [1.46, 6.48, 11.12],
    lead: 1.02,
    tilt: -3.1,
    glance: [-2.0, 1.8],
    lift: [-7, -12],
    nudge: [6, -76],
  },
  'first-spring': {
    period: 14.9,
    blinks: [2.53, 5.48, 11.39],
    lead: 0.67,
    tilt: 4.3,
    glance: [-2.4, -1.9],
    lift: [-9, -10],
    nudge: [26, -12],
  },
  'palm-seal': {
    period: 11.7,
    blinks: [3.02, 6.01, 9.97],
    lead: 1.41,
    tilt: 2.2,
    glance: [-1.3, 1.6],
    lift: [-4, -10],
    nudge: [0, 0],
  },
  'after-midnight': {
    period: 14.6,
    blinks: [2.93, 7.66, 12.14],
    lead: 1.52,
    tilt: -2.5,
    glance: [-1.6, 0.7],
    lift: [6, 11],
    nudge: [0, 0],
  },
  'hush-bell': {
    period: 12.7,
    blinks: [2.53, 5.92, 10.97],
    lead: 0.96,
    tilt: 3.1,
    glance: [1.8, 1.2],
    lift: [-4, -12],
    nudge: [0, 0],
  },
  'spring-tide': {
    period: 16.4,
    blinks: [2.55, 5.77, 12.63],
    lead: 1.64,
    tilt: -3.8,
    glance: [-1.8, 0.5],
    lift: [8, -9],
    nudge: [0, 0],
  },
  'star-embrace': {
    period: 13.9,
    blinks: [3.4, 7.9, 11.92],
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
  const amount = Math.hypot(exShift, eyShift) / (arm.elbowTravel ?? 0.49 * arm.radius);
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

// Carry the head on the shoulders. Time the smaller turn about the neck
// separately from the eye movement and from the hand offering the bell.
const radians = tau / 360;
function invitation(t: number, time: number, bell: boolean) {
  const start = ramp(0, 0.94, time);
  const idle = start * Math.sin(time * 1.31 + 0.37 * Math.sin(time * 0.73));
  const arc = (a: number, b: number, c: number) => beat(t, a, b, b, c);
  // Residual swing after a change of direction. Fade it out well before
  // the next phrase so the two sides of the loop have the same velocity.
  function trail(from: number) {
    const s = Math.max(0, t - from);
    return ramp(0, 0.34, s) * Math.sin(6.92 * s) * Math.exp(-1.55 * s) * (1 - ramp(2, 3, s));
  }
  if (bell) {
    // Watch the lamb first, glance down the open palm, meet the viewer
    // on the lift. Look and reach have separate time courses. The long
    // settle keeps the head from swinging back on each wrist accent.
    const chime = beat(t, -0.19, 0.065, 0.47, 0.79);
    const notice = beat(t, 0.02, 0.61, 0.75, 1.65);
    const down = beat(t, 0.43, 0.72, 1.11, 1.49);
    const incline = beat(t, 0.49, 1.16, 1.22, 2.37);
    const listen = beat(t, 0.86, 2.06, 2.47, 5.42);
    const breatheIn = beat(t, 1.04, 1.89, 2.12, 3.93);
    const gather = arc(0.36, 0.89, 1.47);
    const offer = beat(t, 1.04, 2.39, 2.73, 5.9);
    const fingers = beat(t, 1.31, 2.57, 2.95, 5.34);
    const lift = arc(1.2, 2.06, 2.76);
    const answer = arc(2.48, 2.95, 3.75);
    const after = beat(t, 3.13, 3.68, 4.05, 5.17);
    const settle = beat(t, 3.61, 5.22, 5.94, 8.15);
    const lateLook = beat(t, 6.84, 7.11, 7.46, 7.84);
    const lag = trail(0.82) - 0.7 * trail(1.91) + 0.4 * trail(4.91);
    return {
      shift: [
        0.95 * notice - 1.96 * listen + 0.54 * idle,
        1.27 * notice - 1.37 * breatheIn + 0.75 * settle,
      ] as Point,
      roll: radians * (0.11 * notice - 0.61 * offer + 0.09 * idle),
      neck: [
        0.38 * notice + 0.39 * incline - 0.63 * listen,
        3.12 * incline - 1.13 * breatheIn + 0.52 * after + 0.28 * idle,
      ] as Point,
      angle:
        radians * (0.51 * notice + 0.42 * incline - 1.14 * listen - 0.25 * after + 0.22 * idle),
      glance: [
        2.19 * chime + 0.33 * down - 0.28 * breatheIn + 1.08 * lateLook,
        1.32 * chime + 2.41 * down - 0.36 * breatheIn + 0.53 * lateLook,
      ] as Point,
      wrist: [
        4.17 * gather - 10.7 * offer + 2.51 * answer + 0.61 * idle,
        3.15 * gather - 18.85 * offer - 5.88 * lift + 2.42 * answer + 1.29 * idle,
      ] as Point,
      palm: radians * (1.96 * gather - 4.16 * fingers + 1.28 * answer + 0.71 * settle),
      hang: radians * (-0.91 * incline + 1.42 * listen + 4.11 * lag + 0.48 * idle),
      hair: [
        -1.37 * notice + 3.5 * listen - 1.57 * lag,
        -2.61 * incline + 2.78 * breatheIn + 2.17 * lag,
      ] as Point,
    };
  }
  // A hand invites us onto the terrace. The first two rockets draw
  // her eyes across the sky, then she looks back at us under the third.
  const gather = beat(t, -0.16, 0.78, 1.18, 3.38);
  const sweep = arc(1.47, 2.56, 4.76);
  const offer = beat(t, 0.08, 1.12, 2.13, 4.81);
  const invite = arc(0.05, 0.92, 2.41);
  const arch = arc(1.05, 1.83, 3.07);
  const follow = arc(1.29, 2.64, 4.32);
  const lift = arc(1.86, 3.54, 5.22);
  const spark = beat(t, 2.33, 2.61, 3.46, 4.36);
  const turnBack = arc(3.91, 5.12, 7.43);
  const ease = arc(6.07, 7.34, 9.04);
  const lag = trail(0.62) - trail(2.71) + trail(4.26) - 0.48 * trail(6.06);
  return {
    shift: [
      -5.13 * invite + 1.68 * follow - 1.27 * turnBack + 0.93 * idle,
      2.15 * invite - 1.82 * lift,
    ] as Point,
    roll: radians * (-1.15 * invite + 0.89 * follow - 0.75 * turnBack - 0.22 * idle),
    neck: [
      -1.62 * invite - 1.3 * lift + 0.55 * turnBack,
      1.5 * invite - 1.8 * lift + 1.53 * turnBack,
    ] as Point,
    angle: radians * (1.51 * invite - 2.36 * lift + 1.68 * turnBack - 0.66 * ease - 0.42 * idle),
    glance: [
      -1.64 * beat(t, 0.8, 1.09, 1.53, 1.94) + 0.91 * arc(1.71, 2.07, 2.56) - 1.79 * spark,
      -1.23 * arch - 1.08 * lift - 0.75 * spark + 0.31 * turnBack,
    ] as Point,
    wrist: [
      -19.6 * offer + 2.72 * arch - 7.55 * turnBack,
      -14.2 * offer - 4.15 * arch + 3.5 * lift - 8.61 * turnBack - 1.57 * idle,
    ] as Point,
    palm: radians * (3.96 * arc(0.48, 1.25, 2.62) - 1.62 * lift + 2.39 * turnBack),
    // Gather the silk first, then let it drift out as she turns back.
    hem: [
      4.8 * gather + 7.7 * sweep - 2 * turnBack,
      -15.5 * gather - 7.1 * sweep + 1.7 * lift - 4.8 * turnBack - 0.81 * idle,
    ] as Point,
    pinch: radians * (-1.8 * gather + 1.74 * sweep),
    hang: radians * (-1.71 * invite + 2.39 * lift - 1.75 * turnBack - 6.94 * lag + 0.72 * idle),
    hair: [
      6.71 * invite - 4.7 * follow + 6.4 * turnBack + 3.83 * lag,
      -3.6 * invite + 3.14 * lift - 4.2 * lag,
    ] as Point,
  };
}

// Close briefly on a change of gaze. The longer pause belongs to the
// release of each gesture. Let the last blink drift between phrases so
// it never interrupts the next gesture or lands on the deliberate wink.
function blinkInPhrase(time: number, cue: (typeof cues)[LunarTheme]) {
  const [glance, pause, last] = cue.blinks;
  const t = time % cue.period;
  const cycle = Math.floor(time / cue.period);
  const variance = Math.sin(cycle * 2.37 + cue.lead);
  const late = last + variance * 0.58;
  const tempo = 1 + 0.13 * variance;
  return (
    beat(t, glance, glance + 0.114, glance + 0.16, glance + 0.37) +
    beat(t, pause, pause + 0.15, pause + 0.24, pause + 0.54 * tempo) +
    beat(t, late, late + 0.12, late + 0.15, late + 0.35 * tempo)
  );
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
  const gesture =
    theme === 'bell-call' || theme === 'first-spring'
      ? invitation(t, time, theme === 'bell-call')
      : undefined;
  const shoulder: Point = [
    ((gesture?.shift[0] ?? cue.tilt * 0.81 * tilt) - 0.67 * breath) * unit,
    ((gesture?.shift[1] ?? -2.25 * reach) - 4.1 * breath) * unit,
  ];
  const [left, right] = rig.shoulders;
  const body = gesture
    ? turn([(left[0] + right[0]) / 2, (left[1] + right[1]) / 2], gesture.roll, ...shoulder)
    : ([0, 0, ...shoulder] as Turn);
  const shift = (p: Point): Point => {
    if (!gesture) return shoulder;
    const [x, y] = moved(p, body);
    return [x - p[0], y - p[1]];
  };
  const neck = shift(rig.neck);
  const incline = (rig.tilt ?? cue.tilt) * tilt;
  const head = turn(
    rig.neck,
    (gesture?.angle ?? incline * radians) - 0.32 * breath * radians,
    neck[0] + (gesture?.neck[0] ?? incline * 0.68) * unit,
    neck[1] + (gesture?.neck[1] ?? 1.45 * tilt) * unit,
  );
  const [hx, hy] = rig.reach ?? cue.lift;
  const arm = bendArm(
    rig.hand,
    shift(left),
    gesture?.wrist ?? [
      hx * reach * unit + shoulder[0] * 0.47,
      hy * reach * unit + shoulder[1] * 0.38,
    ],
    gesture?.palm ?? cue.tilt * 0.008 * reach,
    head,
    undefined,
    theme === 'hush-bell'
      ? [(rig.mouth[0][0] + rig.mouth[1][0]) / 2, (rig.mouth[0][1] + rig.mouth[1][1]) / 2]
      : undefined,
  );
  // Keep the hand holding the cape on the brooch. The other portrait
  // lifts a fold of her skirt without releasing the pinch.
  const other = bendArm(
    rig.otherHand,
    shift(right),
    theme === 'bell-call' && rig.otherHand
      ? shift(rig.otherHand.wrist)
      : (gesture?.hem ?? [shoulder[0] * 0.51, shoulder[1] * 0.87]),
    gesture?.pinch ?? gesture?.roll ?? tilt * 0.017,
    head,
    arm.hand,
  );
  const [gx, gy] = rig.glance ?? cue.glance;
  const glance: Point = gesture?.glance ?? [gx * unit * look, gy * unit * look];
  const close = blink ?? blinkInPhrase(time, cue);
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
    body,
    gesture,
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
