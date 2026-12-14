import { expect, it, vi } from 'vitest';
import { lunarLayers, lunarRig } from './assets';
import { fireworks } from './festival';
import { attachedPoint } from './actor';
import { lunarLayout, place } from './layout';
import { moved, poseAt, type Pose } from './performance';
import { createLunarScene } from './renderer';
import type { Point } from './types';

function atHand(point: Point, pose: Pose) {
  return moved(moved(point, pose.hand), pose.hull);
}

it('keeps the openwork and both fingertips together as the hands lower and return', () => {
  const rig = lunarRig('paper-pair');
  const paper = rig.layers!.find((layer) => layer.name === 'paper')!;
  const pinch = rig.layers!.find((layer) => layer.name === 'pinch')!;
  for (const t of [0, 1.6, 2.86, 5.1, 7.21]) {
    const pose = poseAt('paper-pair', rig, t);
    for (const point of [
      [376, 335],
      [696, 352],
    ] as const) {
      const grip = attachedPoint(point, paper, rig, pose);
      expect(grip).toEqual(attachedPoint(point, pinch, rig, pose));
      expect(grip).toEqual(moved(point, point[0] < 500 ? pose.hand : pose.otherHand));
    }
  }
  expect(atHand([376, 335], poseAt('paper-pair', rig, 3))[1]).toBeGreaterThan(348);
});

it('lets the whale bump the light without pulling its handle out of the hand', () => {
  const rig = lunarRig('star-river');
  const lantern = rig.layers!.find((layer) => layer.name === 'lantern')!;
  const grip: Point = [143, 801];
  const impact = poseAt('star-river', rig, 1.81);
  const correction = poseAt('star-river', rig, 2.4);
  expect(impact.companion[1]).toBeLessThan(-60);
  expect(impact.reach).toBeLessThan(correction.reach);
  for (const pose of [impact, correction, poseAt('star-river', rig, 4.6)]) {
    const at = attachedPoint(grip, lantern, rig, pose);
    const hand = atHand(grip, pose);
    expect(Math.hypot(at[0] - hand[0], at[1] - hand[1])).toBeLessThan(0.01);
    const shade = attachedPoint(rig.prop, lantern, rig, pose);
    expect(Math.hypot(at[0] - shade[0], at[1] - shade[1])).toBeCloseTo(Math.hypot(14, 264), 1);
  }
});

it('pivots the hand about the lip as the wrist and its bell rise', () => {
  const rig = lunarRig('hush-bell');
  const fingertip = [809, 376] as const;
  expect(rig.layers?.find((layer) => layer.name === 'forearm')?.parent).toBe('forearm');
  for (const t of [0, 1.73, 3.25, 5.63]) {
    const pose = poseAt('hush-bell', rig, t);
    const [x, y] = moved(fingertip, pose.hand);
    const [u, v] = moved(fingertip, pose.head);
    expect(Math.hypot(x - u, y - v)).toBeLessThan(0.01);
  }
  expect(atHand(rig.prop, poseAt('hush-bell', rig, 3.25))[0]).toBeLessThan(rig.prop[0] - 12);
});

it('holds a legible cover close-up, keeps the desktop column free, then shows both shoes', () => {
  const rig = lunarRig('ink-spring');
  const strip = lunarLayout(rig, 390, 273, 'moment', 'band');
  const desktop = lunarLayout(rig, 1440, 832, 'moment', 'workspace');
  const viewer = lunarLayout(rig, 390, 844, 'moment', 'viewer');
  const [x, y, w, h] = rig.bounds;
  expect(place([x, y], desktop.actor, rig.actor)[0]).toBeGreaterThan(890);
  expect(place([x + w, y + h], desktop.actor, rig.actor)[0]).toBeLessThan(1440);
  expect(place(rig.prop, strip.actor, rig.actor)[1]).toBeLessThan(strip.height);
  expect(place([x, y], viewer.actor, rig.actor)[0]).toBeGreaterThan(0);
  expect(place([x + w, y + h], viewer.actor, rig.actor)[1]).toBeLessThan(viewer.height);
  expect(strip.actor.height / strip.height).toBeGreaterThan(viewer.actor.height / viewer.height);
});

it('keeps both heels on the terrace on a phone and in ultrawide viewing', () => {
  const rig = lunarRig('first-spring');
  for (const [width, height] of [
    [390, 844],
    [2160, 900],
  ]) {
    const { actor, scene } = lunarLayout(rig, width, height, 'appearance', 'viewer');
    const railBottom = place([1080, 831], scene, rig.plate)[1];
    for (const foot of [[584, 1465], rig.anchor] as const) {
      const y = place(foot, actor, rig.actor)[1];
      expect(y).toBeGreaterThan(railBottom);
      expect(y).toBeLessThan(height);
    }
  }
});

it('keeps all three sheep in the sky when viewing on a phone or a wide display', () => {
  const rig = lunarRig('first-spring');
  for (const [width, height] of [
    [390, 844],
    [2160, 900],
  ]) {
    const layout = lunarLayout(rig, width, height, 'appearance', 'viewer');
    const visible: Point[] = [];
    fireworks(
      (shape, x, y, w, h, _angle, _color, alpha) => {
        if (shape !== 'ram' || alpha < 0.03) return;
        const left = place([x - Math.abs(w) / 2, y - h / 2], layout.scene, rig.plate);
        const right = place([x + Math.abs(w) / 2, y + h / 2], layout.scene, rig.plate);
        expect(Math.min(...left)).toBeGreaterThanOrEqual(0);
        expect(right[0]).toBeLessThanOrEqual(width);
        expect(right[1]).toBeLessThan(place([x, 400], layout.scene, rig.plate)[1]);
        visible.push(left);
      },
      poseAt('first-spring', rig, 4.3),
      rig,
      [],
      layout,
    );
    expect(visible).toHaveLength(3);
  }
});

it('keeps the terrace rockets above the roofs and clear of the lamp', () => {
  const rig = lunarRig('first-spring');
  const sky = { ...rig, layers: rig.layers?.filter((layer) => layer.name === 'ram') };
  for (const [width, height] of [
    [1920, 1080],
    [2160, 900],
    [390, 844],
  ]) {
    const layout = lunarLayout(rig, width, height, 'appearance', 'viewer');
    const stray: Point[] = [];
    let launches = 0;
    for (let frame = 0; frame < 180; frame++) {
      fireworks(
        (shape, x, y, w, h, angle, _color, alpha) => {
          if (alpha < 0.02 || shape === 'ram' || (shape === 'glow' && w > 32)) return;
          const bottom = y + (Math.abs(Math.sin(angle) * w) + Math.abs(Math.cos(angle) * h)) * 0.5;
          if (shape === 'streak' && w > 20) launches++;
          const roof = x < 266 ? 371 : x < 300 ? 394 : x < 419 ? 412 : 440;
          if (bottom > roof || x < 185 || (x < 310 && y < 114) || (x < 345 && y < 77))
            stray.push([x, y]);
        },
        poseAt('first-spring', rig, frame / 20),
        sky,
        [
          [0, 0.41],
          [-0.35, 0.23],
          [0.33, -0.37],
        ],
        layout,
      );
    }
    expect(stray.slice(0, 2)).toEqual([]);
    expect(launches).toBeGreaterThan(0);
  }
});

it('can isolate a character without scenery, shadows or the firework texture', () => {
  const layers = lunarLayers('first-spring', lunarRig('first-spring'), { characterOnly: true });
  expect(layers.map((x) => x.name)).toEqual([
    'hero',
    'star-inner',
    'star-outer',
    'bell',
    'tassel',
    'closed',
  ]);
});

it('holds each star, bell and tassel at the painted link as the head turns', () => {
  const theme = 'first-spring';
  const rig = lunarRig(theme);
  const pendants = rig.layers!.filter((layer) => layer.parent === 'head');
  expect(pendants).toHaveLength(4);
  for (const layer of pendants) {
    const link = layer.bob!.pivot;
    for (const time of [1.71, 3.32, 4.86, 6.07]) {
      const pose = poseAt(theme, rig, time);
      const [x, y] = moved(link, pose.head);
      const [px, py] = attachedPoint(link, layer, rig, pose);
      expect(Math.hypot(px - x, py - y)).toBeLessThan(0.01);
    }
  }
});

it('can inspect individual objects without the portrait, the stage or light effects', () => {
  const daylight = lunarRig('first-spring');
  const boat = lunarLayers('first-spring', daylight, { only: ['boat'] });
  expect(boat.map((x) => x.name)).toEqual(['boat']);
  const unlit = lunarLayers('first-spring', daylight, { hide: ['scene', 'effects'] });
  expect(unlit.map((x) => x.name)).toEqual([
    'boat',
    ...lunarLayers('first-spring', daylight, { characterOnly: true }).map((x) => x.name),
  ]);
  const props = lunarLayers('paper-pair', lunarRig('paper-pair'), { hide: ['scene', 'hero'] });
  expect(props.map((x) => x.name)).toEqual(['paper', 'pinch']);
});

it('keeps the little lamb on the moving lamp when inspecting its layers separately', () => {
  const rig = lunarRig('star-embrace');
  const lamp = rig.layers!.find((layer) => layer.name === 'star-lamp')!;
  const lamb = rig.layers!.find((layer) => layer.name === 'lamb')!;
  const attachment = lamb.bob!.pivot;
  for (const t of [0, 1.63, 3.58, 5.02]) {
    const pose = poseAt('star-embrace', rig, t);
    const [x, y] = attachedPoint(attachment, lamp, rig, pose);
    const [u, v] = attachedPoint(attachment, lamb, rig, pose);
    expect(Math.hypot(x - u, y - v)).toBeLessThan(0.01);
  }
  const floating = lunarLayers('star-embrace', rig, { hide: ['scene'] }).map((layer) => layer.name);
  expect(floating).not.toContain('star-lamp');
  expect(floating).not.toContain('lamb');
  expect(lunarLayers('star-embrace', rig, { only: ['lamb'] }).map((layer) => layer.name)).toEqual([
    'lamb',
  ]);
});

it('cancels the rest of a scene when the user leaves during image loading', async () => {
  const sources: string[] = [];
  vi.stubGlobal(
    'Image',
    class {
      set src(value: string) {
        sources.push(value);
      }
    },
  );
  const controller = new AbortController();
  const job = createLunarScene(document.createElement('canvas'), 'paper-pair', {
    signal: controller.signal,
  });
  const started = sources.length;
  expect(started).toBeGreaterThan(1);
  controller.abort();
  await expect(job).rejects.toMatchObject({ name: 'AbortError' });
  expect(sources.filter((url) => !url)).toHaveLength(started);
});
