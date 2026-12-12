import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from './test';
import {
  collectConsoleViolations,
  mockPublicConfig,
  mockRoleSession,
  webGLReadbackWarning,
} from './support';
import { USER_ORIGIN } from './ports';
import { loanActivity } from '../fixtures/loans';

for (const width of [1440, 390]) {
  test(`amber appearance layers and quality transitions ${width}`, async ({ page }) => {
    test.setTimeout(120_000);
    const guard = collectConsoleViolations(page, webGLReadbackWarning);
    const sizes = new Map<string, number>();
    const transfers: Promise<void>[] = [];
    page.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (!path.startsWith('/assets/gacha/')) return;
      transfers.push(
        response.body().then((body) => {
          expect(response.ok(), path).toBe(true);
          sizes.set(path, body.length);
        }),
      );
    });
    const samples: Record<string, unknown> = {};
    const record = async (stage: string) => {
      await Promise.all(transfers);
      samples[stage] = {
        uniqueResponseBodyBytes: [...sizes.values()].reduce((sum, value) => sum + value, 0),
        resources: Object.fromEntries(sizes),
      };
    };
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.addInitScript(() => {
      localStorage.setItem('nb.lang', 'zh');
      localStorage.setItem('nb.theme', 'system');
    });
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    await page.route('**/api/events', (route) =>
      route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' }),
    );
    await page.route('**/api/activities', (route) => route.fulfill({ json: loanActivity() }));
    await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));
    await page.route('**/api/gacha/entry', (route) =>
      route.fulfill({ json: { enabled: false, entered: false, pools: [] } }),
    );
    await page.route('**/api/appearance', (route) =>
      route.fulfill({
        json: {
          selected: 'amber',
          visible: ['default', 'amber'],
          unlocked: ['default', 'amber'],
          updated_at: null,
        },
      }),
    );
    await page.goto(USER_ORIGIN + '/activities');
    const still = page.locator('.nb-amber-still-character');
    await expect
      .poll(() => still.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth))
      .toBe(1037);
    const before = await still.boundingBox();
    const stage = await page.locator('.nb-art-stage').boundingBox();
    const characterHeight = before!.height * (1516 / 1560);
    if (width === 390) {
      // Mobile pages use a short cover. Keep the full figure prominent
      // and the activities visible below it in the same viewport.
      expect(stage!.height).toBeGreaterThan(844 * 0.3);
      expect(stage!.height).toBeLessThan(844 * 0.36);
      expect(characterHeight).toBeGreaterThan(stage!.height * 0.8);
      expect(before!.y).toBeGreaterThan(stage!.y);
    } else {
      expect(characterHeight).toBeGreaterThan(590);
    }
    expect(before!.x + before!.width).toBeLessThan(stage!.x + stage!.width - 8);
    expect(before!.y + before!.height).toBeLessThan(stage!.y + stage!.height);
    if (width === 1440) {
      const heading = await page
        .locator('.nb-user-shell__main .nb-page-header')
        .first()
        .boundingBox();
      expect(before!.x - heading!.x - heading!.width).toBeGreaterThan(20);
      const reward = page.getByText('可领取游戏积分', { exact: true });
      await expect(reward).toBeVisible();
      expect(
        await reward.evaluate(
          (label) =>
            label.getBoundingClientRect().height / parseFloat(getComputedStyle(label).lineHeight),
        ),
      ).toBeLessThan(1.1);
    }
    await record('staticLight');
    const canvas = page.locator('.nb-appearance-backdrop');
    const expectAdvancingFrames = async (from: number) => {
      let previous = from;
      // Require continued painting without imposing a minimum rendering speed.
      for (let frame = 0; frame < 2; frame++) {
        await expect
          .poll(async () => Number(await canvas.getAttribute('data-time')))
          .toBeGreaterThan(previous);
        previous = Number(await canvas.getAttribute('data-time'));
      }
    };
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 15_000 });
    await record('animatedLight');
    // Lifecycle regression is independent of the test runner's rendering speed.
    const lightTime = Number(await canvas.getAttribute('data-time'));
    await expectAdvancingFrames(lightTime);
    // Exercise the visibility lifecycle without relying on headless tab activation.
    const hiddenTime = await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      return document.querySelector('.nb-appearance-backdrop')?.getAttribute('data-time');
    });
    expect(hiddenTime).toBeTruthy();
    // A bounded observation interval proves that no background frames keep advancing.
    await page.waitForTimeout(250);
    await expect(canvas).toHaveAttribute('data-time', hiddenTime!);
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expectAdvancingFrames(Number(hiddenTime));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(canvas).toHaveAttribute('data-ready', 'false');
    expect(await still.boundingBox()).toEqual(before);
    if (process.env.NONBIRI_VISUAL_DIR)
      await page.screenshot({
        path: resolve(process.env.NONBIRI_VISUAL_DIR, `amber-static-light-${width}.png`),
      });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await expect(still).toHaveAttribute('src', /appearance-hero-dark\.webp$/);
    await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 15_000 });
    await record('animatedDark');
    const darkTime = Number(await canvas.getAttribute('data-time'));
    await expectAdvancingFrames(darkTime);
    if (process.env.NONBIRI_VISUAL_DIR)
      await page.screenshot({
        path: resolve(process.env.NONBIRI_VISUAL_DIR, `amber-animated-dark-${width}.png`),
      });
    await page.setViewportSize({ width: 3840, height: 2160 });
    await expect
      .poll(() => sizes.has('/assets/gacha/hires/motion/o-claude/background-dark.webp'), {
        timeout: 15_000,
      })
      .toBe(true);
    await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 15_000 });
    await record('highDark');
    if (process.env.NONBIRI_VISUAL_DIR) {
      mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
      writeFileSync(
        resolve(process.env.NONBIRI_VISUAL_DIR, `amber-transfer-${width}.json`),
        JSON.stringify(samples, null, 2) + '\n',
      );
    }
    guard.assertNone();
  });
}
