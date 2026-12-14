import type { ChristmasCard } from '../christmas/motion';
import type { EncoreCard } from '../encore/layers';
import type { SweetCard } from './motion';

type Portrait = ChristmasCard | SweetCard;
type Cue = readonly [
  start: number,
  approach: number,
  hold: number,
  release: number,
  tiltDegrees: number,
  shift: number,
  dip: number,
  eyelids: number,
];

// Beats share the authored blink clock. The shoulders and cloth keep their own time.
// The first beat acknowledges the viewer, the second belongs to the particular pose.
const cues: Record<Portrait | EncoreCard, readonly Cue[]> = {
  's-chatgpt': [
    [0.52, 1.18, 0.46, 1.58, 1.75, 2.8, 3.1, 0.14],
    [5.67, 1.04, 0.7, 1.41, -1.22, -1.5, 4.2, 0.22],
  ],
  's-claude': [
    [0.28, 0.96, 0.75, 1.34, 2.7, 3.4, -1.6, 0.09],
    [6.73, 0.92, 0.18, 1.1, -1.2, -1.8, 4.1, 0.25],
    [12.54, 0.85, 0.48, 1.6, 1.9, 2.4, 0.1, 0.12],
  ],
  't-chatgpt': [
    [0.35, 1.24, 0.57, 1.48, -2.8, -3.2, 1.6, 0.1],
    [5.72, 1.02, 0.28, 1.62, 1.6, 1.9, 5.2, 0.26],
  ],
  't-claude': [
    [0.87, 1.52, 0.26, 1.92, 1.6, 1.5, 5.6, 0.19],
    [6.98, 1.17, 0.82, 1.86, -2.45, -2.8, -1.3, 0.1],
  ],
  't-glm': [
    [0.66, 1.38, 0.46, 1.86, -1.95, -1.8, 1.6, 0.12],
    [7.67, 1.1, 0.37, 1.7, 0.95, 0.5, 7.4, 0.23],
  ],
  't-deepseek': [
    [0.32, 0.96, 0.6, 1.29, 3.1, 3.1, 2.4, 0.14],
    [5.56, 0.63, 0.13, 0.74, -1.25, -1.7, 3.8, 0.21],
    [6.31, 0.54, 0.29, 1.44, -1.75, -1.5, -1.4, 0.08],
  ],
  't-gemini': [
    [0.55, 1.31, 0.46, 1.46, -2.85, -2, 3.7, 0.17],
    [7.5, 0.84, 0.52, 1.6, 2.6, 2.1, -1.8, 0.09],
  ],
  'u-gemini': [
    [0.49, 1.3, 0.54, 1.39, 2.45, 2.6, 3.7, 0.16],
    [7.31, 1.02, 0.31, 1.82, -1.9, -2.6, 1.5, 0.22],
  ],
  'u-glm': [
    [0.53, 1.31, 0.46, 2.01, -2.2, -2, 1, 0.16],
    [7.58, 1.26, 0.32, 1.8, 1.4, 1.5, 7.8, 0.23],
  ],
  'u-deepseek': [
    [0.36, 1.03, 0.4, 1.15, 2.2, 2.2, 1.7, 0.12],
    [5.43, 0.85, 0.34, 1.14, -2, -1.8, 4.4, 0.2],
    [11.68, 0.87, 0.26, 1.48, 1.5, 1.9, 0.4, 0.12],
  ],
};

const ease = (v: number) => {
  const x = Math.max(0, Math.min(1, v));
  return x * x * (3 - 2 * x);
};

export function performanceAt(id: Portrait | EncoreCard, time: number) {
  const clock = time % 17.6;
  let angle = 0,
    x = 0,
    y = 0,
    lids = 0;
  for (const [start, approach, hold, release, tilt, shift, dip, closure] of cues[id]) {
    const elapsed = clock - start;
    if (elapsed < -0.16 || elapsed > approach + hold + release + 0.24) continue;
    const amount = (t: number) => ease(t / approach) * (1 - ease((t - approach - hold) / release));
    // The eyes lead. The turn settles just after the lean. Keep the full blink intact.
    const weight = 0.91 + 0.09 * Math.cos(time * 0.17);
    angle += (Math.PI / 180) * tilt * amount(elapsed - 0.11) * weight;
    x += shift * amount(elapsed) * weight;
    y += dip * amount(elapsed - 0.04) * weight;
    lids += closure * amount(elapsed + 0.14) * weight;
  }
  return { angle, x, y, lids };
}

type HeadRig = {
  // Neck pivot and transition from the rigid jaw to the stationary shoulder seam.
  neck: [number, number, number, number];
  // Left and right fades keep the hand, door edge and raised props fixed.
  sides: [number, number, number, number];
  tempo: number;
};
export const headRigs: Record<Portrait, HeadRig> = {
  's-chatgpt': { neck: [522, 517, 500, 552], sides: [0, 205, 674, 730], tempo: 0.96 },
  's-claude': { neck: [566, 249, 229, 302], sides: [204, 332, 629, 666], tempo: 1.06 },
  't-chatgpt': { neck: [534, 317, 303, 387], sides: [206, 346, 718, 838], tempo: 1.02 },
  't-claude': { neck: [501, 334, 316, 396], sides: [188, 350, 678, 817], tempo: 0.93 },
  't-glm': { neck: [536, 307, 298, 384], sides: [211, 348, 688, 819], tempo: 0.89 },
  't-deepseek': { neck: [555, 334, 297, 352], sides: [230, 350, 723, 825], tempo: 1.11 },
  't-gemini': { neck: [524, 315, 296, 372], sides: [352, 424, 723, 831], tempo: 1.07 },
};

// Apply the same rotation to every registered layer, including the lashes, hats
// and the candy held at the mouth. UVs remain in the original drawing.
export const headShader = `
uniform vec4 neck, sides, headPose;
vec2 poseHead(vec2 source, vec2 posed, float participation) {
  float weight=1.-smoothstep(neck.z,neck.w,source.y);
  float lateral=smoothstep(sides.x,sides.y,source.x)*(1.-smoothstep(sides.z,sides.w,source.x));
  float shoulder=min(neck.z-85.,384.);
  weight*=mix(1.,lateral,smoothstep(shoulder-100.,shoulder,source.y));
  vec2 q=posed-neck.xy;
  vec2 turn=mat2(headPose.x,headPose.y,-headPose.y,headPose.x)*q;
  return posed+participation*weight*(turn+headPose.zw);
}
`;

export function headTransform(
  pose: ReturnType<typeof performanceAt>,
): [number, number, number, number] {
  return [Math.cos(pose.angle) - 1, Math.sin(pose.angle), pose.x, pose.y];
}
