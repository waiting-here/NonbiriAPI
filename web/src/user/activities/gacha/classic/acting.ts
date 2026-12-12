import type { ClassicCard, Layer, Point, Rect, RigidMotion } from './types';

type Direction = {
  neck: Point;
  headRadius: number;
  /** Centres of both painted irises, then the radius of the exposed colour. */
  irises: readonly [number, number, number, number, number];
  glance: Point;
  beat: number;
  hold: number;
  incline: number;
  dip: number;
  shoulder: Point;
  /** The contact patch and its prop move together about the forearm pivot. */
  hand: { contact: Rect; pivot: Point; reach: Point; turn: number; delay: number };
};

// All points are in the painted portrait, before the card camera or wider scene.
export const directions: Record<ClassicCard, Direction> = {
  'g-chatgpt': {
    neck: [504, 318],
    headRadius: 146,
    irises: [446, 217, 531, 196, 14],
    glance: [1.6, 0.6],
    beat: 6.42,
    hold: 0.8,
    incline: 0.052,
    dip: 3,
    shoulder: [4, -2],
    hand: {
      contact: [824, 434, 202, 160],
      pivot: [779, 567],
      reach: [0, -3],
      turn: -0.014,
      delay: -0.43,
    },
  },
  'g-claude': {
    neck: [507, 357],
    headRadius: 156,
    irises: [428, 262, 516, 221, 15],
    glance: [-1.3, 1.8],
    beat: 7.4,
    hold: 1.6,
    incline: -0.046,
    dip: 8,
    shoulder: [-4, 2],
    hand: {
      contact: [-42, 415, 608, 254],
      pivot: [289, 628],
      reach: [0, -5],
      turn: 0,
      delay: 0.37,
    },
  },
  'g-glm': {
    neck: [610, 399],
    headRadius: 158,
    irises: [519, 298, 617, 252, 15],
    glance: [-2, 0.4],
    beat: 8.4,
    hold: 1.05,
    incline: -0.043,
    dip: 4,
    shoulder: [-4, -2],
    hand: {
      contact: [84, 114, 225, 269],
      pivot: [201, 382],
      reach: [2, 4],
      turn: 0.026,
      delay: -0.52,
    },
  },
  'g-deepseek': {
    neck: [365, 512],
    headRadius: 180,
    irises: [300, 358, 412, 390, 17],
    glance: [-2.2, 0.3],
    beat: 5.88,
    hold: 0.7,
    incline: -0.056,
    dip: 6,
    shoulder: [-5, 0],
    hand: {
      contact: [-55, 282, 190, 333],
      pivot: [121, 617],
      reach: [0, -5],
      turn: 0,
      delay: -0.39,
    },
  },
  'g-gemini': {
    neck: [484, 373],
    headRadius: 169,
    irises: [411, 277, 513, 225, 16],
    glance: [-1.4, 1.1],
    beat: 8.1,
    hold: 0.64,
    incline: 0.052,
    dip: 8,
    shoulder: [5, 0],
    hand: {
      contact: [119, 443, 256, 232],
      pivot: [367, 660],
      reach: [-5, -8],
      turn: 0.018,
      delay: 0.16,
    },
  },
  'i-chatgpt': {
    neck: [542, 275],
    headRadius: 128,
    irises: [485, 200, 554, 167, 11],
    glance: [1.45, 0.35],
    beat: 6.42,
    hold: 1.2,
    incline: 0.065,
    dip: 4,
    shoulder: [5, 0],
    hand: {
      contact: [721, 155, 199, 230],
      pivot: [718, 381],
      reach: [-5, -4],
      turn: -0.018,
      delay: -0.41,
    },
  },
  'i-claude': {
    neck: [501, 241],
    headRadius: 119,
    irises: [465, 166, 536, 148, 12],
    glance: [-1.15, 0.45],
    beat: 7.4,
    hold: 0.95,
    incline: -0.052,
    dip: 4,
    shoulder: [-3, -2],
    hand: {
      contact: [331, 233, 188, 258],
      pivot: [455, 448],
      reach: [-2, 3],
      turn: -0.029,
      delay: 0.24,
    },
  },
  'i-glm': {
    neck: [520, 277],
    headRadius: 118,
    irises: [480, 204, 545, 186, 10],
    glance: [-1.05, 0.9],
    beat: 8.4,
    hold: 1.05,
    incline: -0.053,
    dip: 6,
    shoulder: [-4, 1],
    hand: {
      contact: [211, 275, 101, 96],
      pivot: [325, 384],
      reach: [-4, -8],
      turn: 0.009,
      delay: -0.55,
    },
  },
  'i-deepseek': {
    neck: [495, 298],
    headRadius: 130,
    irises: [453, 212, 529, 193, 13],
    glance: [-0.7, 1.4],
    beat: 5.88,
    hold: 0.86,
    incline: -0.049,
    dip: 6,
    shoulder: [-3, 0],
    hand: {
      contact: [335, 287, 197, 198],
      pivot: [431, 474],
      reach: [-5, 2],
      turn: -0.012,
      delay: -0.18,
    },
  },
  'i-gemini': {
    neck: [525, 247],
    headRadius: 122,
    irises: [476, 171, 541, 147, 11],
    glance: [1.15, 0.45],
    beat: 8.1,
    hold: 0.6,
    incline: 0.062,
    dip: 4,
    shoulder: [4, -2],
    hand: {
      contact: [222, 381, 175, 162],
      pivot: [392, 354],
      reach: [-7, -5],
      turn: 0.04,
      delay: 0.31,
    },
  },
  'j-chatgpt': {
    neck: [503, 273],
    headRadius: 125,
    irises: [454, 188, 530, 172, 13],
    glance: [-1.15, 0.9],
    beat: 6.42,
    hold: 0.9,
    incline: -0.048,
    dip: 6,
    shoulder: [-3, 1],
    hand: {
      contact: [87, 534, 173, 104],
      pivot: [285, 555],
      reach: [-8, -5],
      turn: 0.023,
      delay: -0.24,
    },
  },
  'j-claude': {
    neck: [496, 242],
    headRadius: 114,
    irises: [466, 166, 536, 149, 12],
    glance: [-1.3, -0.4],
    beat: 7.4,
    hold: 1.34,
    incline: -0.064,
    dip: 5,
    shoulder: [-5, 0],
    // Both hands brace the long staff while she leans towards the rose.
    hand: { contact: [178, 0, 178, 490], pivot: [371, 434], reach: [0, 0], turn: 0, delay: 0 },
  },
  'j-glm': {
    neck: [501, 241],
    headRadius: 106,
    irises: [455, 171, 519, 153, 10],
    glance: [-0.85, 1],
    beat: 8.4,
    hold: 1.5,
    incline: -0.042,
    dip: 7,
    shoulder: [-3, 1],
    hand: {
      contact: [273, 236, 187, 186],
      pivot: [378, 414],
      reach: [-4, 3],
      turn: -0.015,
      delay: -0.23,
    },
  },
  'j-deepseek': {
    neck: [491, 329],
    headRadius: 137,
    irises: [445, 244, 518, 227, 14],
    glance: [1.1, 0.7],
    beat: 5.88,
    hold: 0.7,
    incline: 0.058,
    dip: 5,
    shoulder: [5, -2],
    hand: {
      contact: [660, 418, 145, 141],
      pivot: [604, 448],
      reach: [8, -6],
      turn: -0.038,
      delay: 0.36,
    },
  },
  'j-gemini': {
    neck: [526, 241],
    headRadius: 122,
    irises: [473, 171, 538, 148, 11],
    glance: [1.2, 0.65],
    beat: 8.1,
    hold: 0.98,
    incline: 0.057,
    dip: 6,
    shoulder: [4, 1],
    hand: {
      contact: [742, 423, 155, 103],
      pivot: [708, 455],
      reach: [4, -10],
      turn: -0.025,
      delay: -0.49,
    },
  },
};

function ease(progress: number) {
  const t = Math.max(0, Math.min(1, progress));
  return t * t * (3 - 2 * t);
}

function influence(x: number, y: number, [left, top, width, height]: Rect, fade: number) {
  const dx = Math.max(0, left - x, x - left - width);
  const dy = Math.max(0, top - y, y - top - height);
  return ease(1 - Math.hypot(dx, dy) / fade);
}

type Weights = readonly [head: number, shoulder: number, hand: number];

// A four-vertex pendant inherits a single pose at the top of its chain.
// Its own swing is applied first, so the pin stays on the moving hand or ear.
function anchor(motion: RigidMotion): Point {
  while (motion.parent) motion = motion.parent;
  return motion.pivot;
}

function weights(role: Direction, contacts: readonly Rect[], x: number, y: number): Weights {
  const horizontal = Math.abs(x - role.neck[0]) - role.headRadius;
  const vertical = y - role.neck[1];
  const face = ease((32 - vertical) / 61) * ease((53 - horizontal) / 81);
  const hand = influence(x, y, role.hand.contact, 107) * (1 - face);
  const head = ease((72 - vertical) / 98) * ease(1 - horizontal / 102) * (1 - hand);
  let grip = hand;
  for (const rect of contacts) grip = Math.max(grip, influence(x, y, rect, 84));
  const back = ease((311 - vertical) / 254) * ease((150 - horizontal) / 130);
  const shoulder = back * (1 - grip * (1 - head));
  return [head, shoulder, hand];
}

/** Pack signed artwork coordinates and joint weights once, shared by every frame. */
export function bindVertices(
  role: Direction,
  contacts: readonly Rect[],
  layer: Layer,
  source: Float32Array,
) {
  const vertices = new Float32Array((source.length / 4) * 7);
  const pin = layer.motion?.kind === 'rigid' ? anchor(layer.motion) : undefined;
  const fixed = pin && weights(role, contacts, ...pin);
  for (let from = 0, to = 0; from < source.length; from += 4, to += 7) {
    const x = source[from];
    const y = source[from + 1];
    vertices[to] = x;
    vertices[to + 1] = y;
    vertices[to + 2] = source[from + 2];
    vertices[to + 3] = source[from + 3];
    if (!layer.swim) vertices.set(fixed ?? weights(role, contacts, x, y), to + 4);
  }
  return vertices;
}

type Delta = readonly [scale: number, sine: number, x: number, y: number];

function rotate([x, y]: Point, angle: number, dx: number, dy: number): Delta {
  const c = Math.cos(angle) - 1;
  const s = Math.sin(angle);
  return [c, s, dx - c * x + s * y, dy - s * x - c * y];
}

export type ActingPose = { head: Delta; hand: Delta; shoulder: Point; glance: Point };

function accent(t: number, inAt: number, reach: number, release: number, end: number) {
  return ease((t - inAt) / (reach - inAt)) - ease((t - release) / (end - release));
}

/** Lead with the eyes, let the arm follow and return attention to the viewer first. */
export function actingAt(role: Direction, time: number, breath: number): ActingPose {
  const cycle = time % 17.6;
  const t = cycle - role.beat;
  const hold = role.hold;
  const greet = accent(cycle, 1.53, 2.38, 2.52, 3.72);
  const glance = accent(t, -0.81, -0.57, hold + 0.28, hold + 0.62);
  const lean = accent(t, -0.64, 0.51, hold + 0.62, hold + 2.37);
  // A lifted object can attract her gaze or follow the glance. The wrist
  // settles a little later than the reach, keeping the contact patch rigid.
  const arm = t - role.hand.delay;
  const reach = accent(arm, -0.32, 0.82, hold + 0.87, hold + 2.69);
  const wrist = accent(arm, -0.21, 0.97, hold + 1.03, hold + 2.85);
  const settle = accent(cycle, 11.94, 13.25, 13.72, 15.94);
  const turn = role.incline * (lean - 0.39 * greet - 0.51 * settle);
  const bend = lean + 0.58 * greet + 0.2 * settle;
  const shift = lean - 0.32 * settle;
  const hand = role.hand;
  return {
    head: rotate(role.neck, turn, 0, role.dip * bend),
    shoulder: [role.shoulder[0] * shift, role.shoulder[1] * shift - 1.65 * breath],
    hand: rotate(hand.pivot, hand.turn * wrist, hand.reach[0] * reach, hand.reach[1] * reach),
    glance: [role.glance[0] * glance, role.glance[1] * glance],
  };
}

/** Apply the same parent transform to the 2D glint as to the painted glass. */
export function placeLight(
  ctx: CanvasRenderingContext2D,
  role: Direction,
  contacts: readonly Rect[],
  pose: ActingPose,
  center: Point,
  motion?: RigidMotion,
) {
  const [h, b, a] = weights(role, contacts, ...(motion ? anchor(motion) : center));
  const c = 1 + h * pose.head[0] + a * pose.hand[0];
  const s = h * pose.head[1] + a * pose.hand[1];
  ctx.transform(
    c,
    s,
    -s,
    c,
    h * pose.head[2] + a * pose.hand[2] + b * pose.shoulder[0],
    h * pose.head[3] + a * pose.hand[3] + b * pose.shoulder[1],
  );
}
