import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from './test';
import { withEnlargedView } from '../controls';
import { USER_ORIGIN } from './ports';
import { appearanceFixtures } from './appearance-fixtures';

test.use({ deviceScaleFactor: 2, viewport: { width: 800, height: 480 } });

test('retries the current scene at highest quality, pauses in place and restores the system preference', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await appearanceFixtures(page, 'celestial');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'en');
    localStorage.setItem('nb.appearance-quality', 'highest');
  });
  let reject = true;
  await page.route('**/assets/gacha/appearances/layers/hires/**', (route) =>
    reject ? route.abort() : route.continue(),
  );
  await page.goto(USER_ORIGIN + '/activities');
  const canvas = page.locator('.nb-art-stage canvas');
  const still = page.locator('.nb-art-stage .nb-appearance-still');
  await expect(canvas).toHaveAttribute('data-ready', 'false');
  expect(await still.evaluate((image) => (image as HTMLImageElement).currentSrc)).toContain(
    '/hires/',
  );
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Appearance', exact: true });
  await sheet.getByText('Full motion', { exact: true }).click();
  await expect(sheet.getByRole('status')).toContainText('Showing the still artwork');
  reject = false;
  await sheet.getByRole('button', { name: 'Retry animation' }).click();
  await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 25_000 });
  await sheet.getByRole('button', { name: 'View background' }).click();
  const view = page.getByRole('dialog', { name: 'View background' });
  const phase = async () => Number(await canvas.getAttribute('data-motion-time'));
  await expect.poll(phase, { timeout: 40_000 }).toBeGreaterThan(8);
  await view.getByRole('button', { name: 'Pause', exact: true }).click();
  const paused = await phase();
  const box = await canvas.boundingBox();
  expect(
    await canvas.evaluate((node) => [
      (node as HTMLCanvasElement).width,
      (node as HTMLCanvasElement).height,
    ]),
  ).toEqual([Math.round(box!.width * 2), Math.round(box!.height * 2)]);
  // Changing the backing size clears WebGL. Require a fresh paint of the
  // paused phase in both orientations, not a timestamp left by the old frame.
  for (const size of [
    { width: 480, height: 800 },
    { width: 800, height: 480 },
  ]) {
    await canvas.evaluate((node) => node.removeAttribute('data-motion-time'));
    await page.setViewportSize(size);
    await expect(canvas).toHaveAttribute('data-motion-time', paused.toFixed(3));
    const zoom = view.getByRole('button', { name: 'Close-up', exact: true });
    if (size.width < size.height) {
      await canvas.evaluate((node) => node.removeAttribute('data-motion-time'));
      await zoom.click();
      await expect(canvas).toHaveAttribute('data-motion-time', paused.toFixed(3));
      expect((await canvas.boundingBox())!.height).toBeGreaterThan(size.height * 0.8);
      await view.getByRole('button', { name: 'Full scene', exact: true }).click();
      await expect(canvas).toHaveCSS('height', (size.width * 9) / 16 + 'px');
    } else {
      await expect(zoom).not.toBeVisible();
    }
  }
  // Several real refreshes elapse while the canvas retains its exact painted phase.
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
      ),
  );
  expect(await phase()).toBe(paused);
  if (process.env.NONBIRI_VISUAL_DIR) {
    mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
    await page.screenshot({ path: resolve(process.env.NONBIRI_VISUAL_DIR, 'highest-paused.png') });
  }
  await view.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect.poll(phase).toBeGreaterThan(paused);
  await page.keyboard.press('Escape');
  await expect(sheet.getByRole('button', { name: 'View background' })).toBeFocused();
  await sheet.getByText('Follow system', { exact: true }).click();
  await expect(canvas).toHaveAttribute('data-ready', 'false');
  await expect(still).toBeVisible();
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({ path: resolve(process.env.NONBIRI_VISUAL_DIR, 'desktop-static.png') });
});

test('pauses a persistently slow background and honors resume and full motion', async ({
  page,
}) => {
  test.setTimeout(75_000);
  await appearanceFixtures(page, 'celestial');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'en');
    // A reproducible slow display on both hardware-accelerated and software Chromium.
    const frame = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    let sequence = 0;
    const pending = new Map<number, number>();
    window.requestAnimationFrame = (callback) => {
      const id = ++sequence;
      const earliest = performance.now() + 90;
      const present = (time: number) => {
        if (time < earliest) pending.set(id, frame(present));
        else {
          pending.delete(id);
          callback(time);
        }
      };
      pending.set(id, frame(present));
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      const native = pending.get(id);
      if (native !== undefined) cancel(native);
      pending.delete(id);
    };
  });
  await page.goto(USER_ORIGIN + '/activities');
  const canvas = page.locator('.nb-art-stage canvas');
  const phase = async () => Number(await canvas.getAttribute('data-motion-time'));
  await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 25_000 });
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Appearance', exact: true });
  const notice = 'Background animation paused to keep the page responsive.';
  await expect(sheet.getByText(notice)).toBeVisible({ timeout: 20_000 });
  const still = await phase();
  const nextRefreshes = () =>
    page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
        ),
    );
  await nextRefreshes();
  expect(await phase()).toBe(still);
  if (process.env.NONBIRI_VISUAL_DIR) {
    mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
    await page.screenshot({ path: resolve(process.env.NONBIRI_VISUAL_DIR, 'automatic-pause.png') });
  }

  await sheet.getByRole('button', { name: 'View background' }).click();
  const viewer = page.getByRole('dialog', { name: 'View background' });
  const status = viewer.getByRole('status');
  await expect(status).toHaveText(notice);
  await page.setViewportSize({ width: 320, height: 568 });
  await viewer.getByRole('button', { name: 'Close-up', exact: true }).click();
  await expect
    .poll(async () => {
      const note = (await status.boundingBox())!;
      return (await canvas.boundingBox())!.y - (note.y + note.height);
    })
    .toBeGreaterThanOrEqual(0);
  expect(await phase()).toBe(still);
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({ path: resolve(process.env.NONBIRI_VISUAL_DIR, 'close-up-slow.png') });
  await withEnlargedView(page, 320, 'both', async () => {
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(status).toHaveAttribute('tabindex', '0');
    await viewer.getByRole('button', { name: 'Full scene', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(status).toBeFocused();
    await page.keyboard.press('End');
    await expect
      .poll(() => status.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeLessThanOrEqual(1);
    for (const name of ['Return to page', 'Full scene', 'Resume']) {
      const button = viewer.getByRole('button', { name, exact: true });
      await expect(button).toBeInViewport({ ratio: 0.99 });
      await button.click({ trial: true });
    }
    await expect
      .poll(async () => {
        const note = (await status.boundingBox())!;
        const scene = (await canvas.boundingBox())!;
        return scene.height >= 100 && scene.y + 1 >= note.y + note.height;
      })
      .toBe(true);
    expect(await phase()).toBe(still);
  });
  await viewer.getByRole('button', { name: 'Resume', exact: true }).click();
  const resumed = await phase();
  await expect.poll(phase, { timeout: 15_000 }).toBeGreaterThan(resumed + 6);
  await expect(viewer.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await sheet.getByText('Full motion', { exact: true }).click();
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 25_000 });
  const full = await phase();
  await expect.poll(phase, { timeout: 15_000 }).toBeGreaterThan(full + 6);
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await expect(sheet.getByText(notice)).toHaveCount(0);
});
