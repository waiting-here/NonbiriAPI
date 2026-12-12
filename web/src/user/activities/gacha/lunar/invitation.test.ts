import { expect, it } from 'vitest';
import { lunarRig } from './assets';
import { bindMesh } from './mesh';
import { moved, poseAt } from './performance';
import type { Point } from './types';

// A rigid contact needs the same transform on both sides of the seam,
// including the vertices just outside the visible cut.
function grip(mesh: ReturnType<typeof bindMesh>, [x, y]: Point, other = false) {
  const { vertices, stride } = mesh;
  let nearest = Infinity;
  let weight = 0;
  for (let i = 0; i < vertices.length; i += stride) {
    const distance = (vertices[i] - x) ** 2 + (vertices[i + 1] - y) ** 2;
    if (distance >= nearest) continue;
    nearest = distance;
    weight = vertices[i + (other ? 9 : 7)];
  }
  return weight;
}

it('looks down before offering the bell and keeps both sides of the rolled cuff together', () => {
  const theme = 'bell-call';
  const rig = lunarRig(theme);
  const glance = poseAt(theme, rig, 2);
  const offer = poseAt(theme, rig, 3.45);
  expect(glance.glance[1]).toBeGreaterThan(offer.glance[1]);
  expect(moved(rig.prop, offer.hand)[1]).toBeLessThan(moved(rig.prop, glance.hand)[1] - 12);

  const body = bindMesh(rig, { name: 'hero', rect: [0, 0, ...rig.actor] }, theme);
  const cut = bindMesh(
    rig,
    rig.layers!.find((part) => part.name === 'forearm')!,
    theme,
  );
  for (const point of [
    [317, 592],
    [355, 553],
  ] as const) {
    expect(grip(body, point)).toBeCloseTo(1);
    expect(grip(cut, point)).toBeCloseTo(1);
  }
  expect(grip(body, [493, 524])).toBe(0);
});

it('lifts the silk with the fingers, then looks up as the hem drops', () => {
  const theme = 'first-spring';
  const rig = lunarRig(theme);
  const invite = poseAt(theme, rig, 1.67);
  const lookUp = poseAt(theme, rig, 4.2);
  const pinch: Point = [916, 577];
  expect(moved(pinch, invite.otherHand)[1]).toBeLessThan(moved(pinch, lookUp.otherHand)[1] - 10);
  expect(lookUp.glance[1]).toBeLessThan(invite.glance[1]);

  const body = bindMesh(rig, { name: 'hero', rect: [0, 0, ...rig.actor] }, theme);
  expect(grip(body, pinch, true)).toBeCloseTo(1);
  expect(grip(body, [917, 596], true)).toBeCloseTo(1);
  expect(grip(body, [726, 518], true)).toBe(0);
  expect(grip(body, [508, 651])).toBeCloseTo(1);
});
