import { expect, it } from 'vitest';
import { amberAppearancePlacement, amberLayout } from './layout';

// Last column is the former on-screen plate height, in CSS pixels.
it.each([
  [1280, 658.4, 474.05],
  [1440, 838.4, 566.05],
  [1440, 810, 566.05],
  [1672, 1244, 640.67],
  [1920, 1018, 720.43],
  [1920, 532, 383.04],
])(
  'enlarges Amber without clipping the moving staff or book at %s × %s',
  (width, height, previous) => {
    const box = amberAppearancePlacement(width, height);
    const gutter = Math.min(544, width * 0.28);
    expect(box.height).toBeGreaterThan(previous * 1.07);
    // Wide pages keep their original shell width, including 32px of padding.
    const textRight = width - gutter - 32;
    expect(box.left - box.width * 0.004).toBeGreaterThan(textRight + 5);
    expect(box.left + box.width * 1.005).toBeLessThan(width - 8);
    expect(box.top).toBeGreaterThan(0);
    expect(box.top + box.height).toBeCloseTo(height * 0.965);
    expect(box.top + (box.height * 1560) / 1516).toBeLessThan(height);
  },
);

it.each([
  [390, 208],
  [390, (390 * 9) / 16],
  [1024, 324],
  [1279, 324],
  [1280, 324],
  [1440, 838.4],
  [1440, 810],
])('uses the same uncropped framing for still and moving Amber at %s × %s', (width, height) => {
  const box = amberAppearancePlacement(width, height);
  const { view, heroBox } = amberLayout(width, height, true, true, true);
  expect(((heroBox[0] - view[0]) * width) / view[2]).toBeCloseTo(box.left);
  expect(((heroBox[1] - view[1]) * height) / view[3]).toBeCloseTo(box.top);
  expect((heroBox[2] * width) / view[2]).toBeCloseTo(box.width);
  expect((heroBox[3] * height) / view[3]).toBeCloseTo(box.height);
  expect(box.width / box.height).toBeCloseTo(1037 / 1516);
  expect(box.left).toBeGreaterThan(0);
  expect(box.left + box.width).toBeLessThanOrEqual(width - 11.99);
  if (width < 1280) expect(box.height / height).toBeGreaterThan(0.85);
});

it.each([1024, 1280])('keeps the band framing continuous at %s', (width) => {
  const before = amberAppearancePlacement(width - 1, 324);
  const after = amberAppearancePlacement(width, 324);
  expect(Math.abs(after.left - before.left)).toBeLessThan(8);
});

it('keeps the mobile face below navigation and preserves the character proportions', () => {
  const box = amberAppearancePlacement(390, 844);
  expect(box.left + box.width / 2).toBeGreaterThan(100);
  expect(box.left + box.width / 2).toBeLessThan(340);
  expect(box.top).toBeGreaterThan(68);
  expect(box.width / box.height).toBeCloseTo(1037 / 1516);
});

it('changes the appearance placement independently of the illustration and background crop', () => {
  const illustration = amberLayout(1440, 900, true, true);
  const appearance = amberLayout(1440, 900, true, true, true);
  expect(appearance.view).toEqual(illustration.view);
  expect(appearance.heroBox).not.toEqual(illustration.heroBox);
  expect(illustration.heroBox).toEqual([0.555, 0.045, 0.348, 0.902]);
});
