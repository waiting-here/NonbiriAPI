import { expect, it } from 'vitest';
import { lunarRig } from './assets';
import { bindMesh, stride } from './mesh';
import { poseAt } from './performance';
import type { LunarRig, Point } from './types';

function sampleTorso(rig: LunarRig) {
  const { vertices } = bindMesh(rig, { name: 'hero', rect: [0, 0, ...rig.actor] });
  return ([x, y]: Point) => {
    let nearest = Infinity;
    let index = 0;
    for (let i = 0; i < vertices.length; i += stride) {
      const distance = (vertices[i] - x) ** 2 + (vertices[i + 1] - y) ** 2;
      if (distance < nearest) {
        nearest = distance;
        index = i;
      }
    }
    const [, , , shoulder, breath, , elbow, grip, otherElbow, otherGrip] = vertices.subarray(
      index,
      index + stride,
    );
    return { arms: elbow + grip + otherElbow + otherGrip, body: shoulder + breath };
  };
}

it('lets the glasses follow the head without pulling the rib cage toward the elbow', () => {
  const rig = lunarRig('palm-seal');
  const sample = sampleTorso(rig);
  // The two silhouettes meet at the edge of the raised forearm.
  const side = sample([1054, 781]);
  expect(side.arms).toBeLessThan(0.01);
  expect(side.body).toBeGreaterThan(0.1);
  expect(sample([944, 336]).arms).toBeGreaterThan(0.98);
  expect(sample(rig.prop).arms).toBeGreaterThan(0.98);
  const pose = poseAt('palm-seal', rig, 5.4);
  expect(Math.hypot(...pose.otherElbow)).toBeLessThan(8);
  expect(Math.hypot(...pose.elbow)).toBeGreaterThan(15);
});

it('leaves the outline in front of the raised arm intact under the star pendant', () => {
  const rig = lunarRig('star-embrace');
  const sample = sampleTorso(rig);
  const side = sample([979, 741]);
  expect(side.arms).toBeLessThan(0.01);
  expect(side.body).toBeGreaterThan(0.1);
  expect(sample([913, 504]).arms).toBeGreaterThan(0.98);
});
