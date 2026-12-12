import { expect, it } from 'vitest';
import { lunarRig } from './assets';
import { bindMesh } from './mesh';
import { moved, poseAt } from './performance';
import type { Point } from './types';

// A rigid contact needs the same transform on both sides of the seam,
// including the vertices just outside the visible cut.
function nearestVertex(mesh: ReturnType<typeof bindMesh>, [x, y]: Point) {
  const { vertices, stride } = mesh;
  let nearest = Infinity;
  let offset = 0;
  for (let i = 0; i < vertices.length; i += stride) {
    const distance = (vertices[i] - x) ** 2 + (vertices[i + 1] - y) ** 2;
    if (distance >= nearest) continue;
    nearest = distance;
    offset = i;
  }
  return vertices.subarray(offset, offset + stride);
}

function grip(mesh: ReturnType<typeof bindMesh>, point: Point, other = false) {
  return nearestVertex(mesh, point)[other ? 9 : 7];
}

it('keeps the chin, eye corners and mouth on the same turn, clear of the collar and swinging jewellery', () => {
  for (const theme of ['bell-call', 'first-spring'] as const) {
    const rig = lunarRig(theme);
    const body = bindMesh(rig, { name: 'hero', rect: [0, 0, ...rig.actor] }, theme);
    const jaw: Point = theme === 'bell-call' ? [421, 265] : [602, 224];
    const face = [jaw, ...rig.mouth, ...rig.eyes.flatMap(([left, , right]) => [left, right])];
    for (const point of face) {
      const v = nearestVertex(body, point);
      expect(v[2], theme + ' head at ' + point).toBeGreaterThan(0.996);
      expect(Math.hypot(v[14], v[15], v[16]), theme + ' ornament at ' + point).toBeLessThan(0.01);
    }
  }
});

it('leaves the other eye open through the river wink, including on later loops', () => {
  const theme = 'star-river';
  const rig = lunarRig(theme);
  const { period } = poseAt(theme, rig, 0);
  for (let loop = 0; loop < 7; loop++) {
    const time = loop * period + 3.47;
    expect(poseAt(theme, rig, time).blink).toEqual([0, 1]);
    expect(poseAt(theme, rig, time, 0).blink).toEqual([0, 0]);
  }
});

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
