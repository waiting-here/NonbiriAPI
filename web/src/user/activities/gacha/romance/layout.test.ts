import { expect, it } from 'vitest';
import {
  heartThiefLandscapePlacement,
  romanceAppearancePlacement,
  romanceBackdropPlacement,
} from './layout';
import { heartThiefGroundPoint, heartThiefStance } from './heart-thief-stance';

it.each(['elopement', 'heart-thief'] as const)(
  'keeps the %s face, hands and props inside the desktop portrait reserve and mobile stage',
  (theme) => {
    const desktop = romanceAppearancePlacement(1440, 838.4, theme);
    const tallDesktop = romanceAppearancePlacement(1440, 900, theme);
    const mobile = romanceAppearancePlacement(390, 844, theme);
    const mobileBand = romanceAppearancePlacement(390, 208, theme);
    const contentRight = 1440 * 0.72; // 1036.8px main content boundary
    expect(desktop.left + desktop.width * 0.47).toBeGreaterThan(contentRight + 150);
    expect(desktop.left + desktop.width * 0.47).toBeLessThan(1410);
    if (theme === 'elopement') {
      // Reaching hand (x=277/1024) and left hair (x=134/1024) stay right of content; tote bag (x=878/1024) stays in frame.
      expect(desktop.left + (desktop.width * 134) / 1024).toBeGreaterThanOrEqual(contentRight);
      expect(tallDesktop.left + (tallDesktop.width * 134) / 1024).toBeGreaterThanOrEqual(
        contentRight,
      );
      expect(desktop.left + (desktop.width * 878) / 1024).toBeLessThanOrEqual(1440 - 16);
      expect(tallDesktop.left + (tallDesktop.width * 878) / 1024).toBeLessThanOrEqual(1440 - 16);
      expect(desktop.height / 838.4).toBeGreaterThanOrEqual(0.88);
      expect(mobileBand.height / 208).toBeGreaterThanOrEqual(0.88);
    } else {
      // Raised left hand (x'=241.4/1086) stays right of content; rotated envelope right corner (x'=758.7/1086) stays in frame.
      expect(desktop.left + (desktop.width * 241.4) / 1086).toBeGreaterThan(contentRight);
      expect(desktop.left + (desktop.width * 758.7) / 1086).toBeLessThanOrEqual(1440 - 16);
      expect(tallDesktop.left + (tallDesktop.width * 758.7) / 1086).toBeLessThanOrEqual(1440 - 16);
    }
    expect(mobile.top + mobile.height * 0.13).toBeGreaterThan(136);
    expect(mobile.top + mobile.height).toBeLessThan(844);
    expect(mobile.left + mobile.width * 0.47).toBeGreaterThan(100);
    expect(mobile.left + mobile.width * 0.47).toBeLessThan(340);
    expect(desktop.width / desktop.height).toBeCloseTo(mobile.width / mobile.height);
  },
);

it.each([
  [390, 208],
  [320, 780],
  [390, 782],
  [430, 870],
  [1024, 1300],
  [390, (390 * 9) / 16],
  [1440, (1440 * 9) / 16],
])('keeps the reaching hand, tote and front shoe inside the %s × %s stage', (width, height) => {
  const box = romanceAppearancePlacement(width, height, 'elopement');
  expect(box.left + (134 * box.width) / 1024).toBeGreaterThan(8);
  expect(box.left + (277 * box.width) / 1024).toBeGreaterThan(0);
  expect(box.left + (878 * box.width) / 1024).toBeLessThan(width - 8);
  const shoe = box.top + (1518 * box.height) / 1536;
  expect(shoe).toBeGreaterThan(height * 0.95);
  expect(shoe).toBeLessThan(height);
});

it('preserves mobile background framing at high device pixel ratios', () => {
  const standard = romanceBackdropPlacement(390, 844, 390);
  const high = romanceBackdropPlacement(1170, 2532, 390);
  expect(high.left / 3).toBeCloseTo(standard.left);
  expect(high.scale / 3).toBeCloseTo(standard.scale);
});

const rearFloorEdge = (x: number) => 760 + ((x - 430) * 165) / 970;

it.each([
  [1440, 900],
  [1440, 838],
  [1280, 720],
  [390, 208],
  [390, 219],
  [820, 360],
  [390, 844],
  [1024, 900],
  [1920, 900],
  [1440, 831],
  [1920, 532],
  [2560, 720],
])('keeps both boots over open marble and clear of the curtain at %s × %s', (width, height) => {
  const hero = romanceAppearancePlacement(width, height, 'heart-thief');
  const background = romanceBackdropPlacement(width, height, width, 'heart-thief');
  if (width >= 1024) {
    const supportedHeight =
      (hero.height * heartThiefStance.anchor[1]) / heartThiefStance.contentHeight;
    expect(hero.top + supportedHeight).toBeLessThanOrEqual(height * 0.97);
    expect(hero.height).toBeGreaterThanOrEqual(height * 0.89);
  }
  // Measure the rendered boot silhouette, independently of the supporting
  // toe and heel. Both points on the rear boot used to straddle the wall.
  const projected = hero.height / 1448;
  for (const [x, y] of [
    [594, 1324],
    [685, 1260],
  ]) {
    const shoeX = hero.left + x * projected;
    const shoeY = hero.top + y * projected;
    const wall =
      background.top +
      rearFloorEdge((shoeX - background.left) / background.scale) * background.scale;
    expect(shoeY - wall).toBeGreaterThan(height * 0.025);
    expect(background.left + 1345 * background.scale - shoeX).toBeGreaterThan(height * 0.04);
  }
  expect(hero.top + (heartThiefStance.cast.y + heartThiefStance.cast.ry) * projected).toBeLessThan(
    height,
  );
  expect(background.left).toBeLessThanOrEqual(0.001);
  expect(background.left + 1536 * background.scale).toBeGreaterThanOrEqual(width - 0.001);
  for (const [x, y] of [heartThiefStance.anchor, [486, 1382]]) {
    const point = heartThiefGroundPoint(x, y);
    const footX =
      (hero.left + (point[0] * hero.height) / 1448 - background.left) / background.scale;
    const footY = (hero.top + (point[1] * hero.height) / 1448 - background.top) / background.scale;
    expect(footY - rearFloorEdge(footX)).toBeGreaterThan(20);
  }
  expect(background.top).toBeLessThanOrEqual(0);
  expect(background.top + 1024 * background.scale).toBeGreaterThanOrEqual(height - 0.001);
  const high = romanceBackdropPlacement(width * 2, height * 2, width, 'heart-thief');
  expect(high.left / 2).toBeCloseTo(background.left);
  expect(high.top / 2).toBeCloseTo(background.top);
});

it.each([false, true])(
  'keeps both supporting contacts on the floor in the landscape camera (cover=%s)',
  (cover) => {
    const hero = heartThiefLandscapePlacement(cover);
    expect(hero.top).toBeGreaterThan(0);
    for (const [x, y] of [heartThiefStance.anchor, [486, 1382]]) {
      const point = heartThiefGroundPoint(x, y);
      const footX = hero.left + point[0] * hero.scale;
      const footY = hero.top + point[1] * hero.scale;
      expect(footY - hero.backgroundTop - rearFloorEdge(footX)).toBeGreaterThan(40);
      expect(footY).toBeLessThan(844);
    }
  },
);

it('anchors the supporting forefoot while preserving the rigid toe-to-heel distance', () => {
  const toe = heartThiefGroundPoint(...heartThiefStance.anchor);
  const heel = heartThiefGroundPoint(486, 1382);
  expect(toe).toEqual(heartThiefStance.anchor);
  expect(Math.hypot(heel[0] - toe[0], heel[1] - toe[1])).toBeCloseTo(Math.hypot(65, -55));
  expect(heel[0]).toBeLessThan(486);
  expect(heartThiefStance.plateHeight).toBeGreaterThan(heartThiefStance.contentHeight);
});
