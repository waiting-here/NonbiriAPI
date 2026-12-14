import { resolve } from 'node:path';
import { expect, test, type Page } from './test';
import { collectConsoleViolations } from './support';
import { USER_ORIGIN } from './ports';
import { pixelContrastSamples } from './appearance-contrast';
import { appearanceFixtures as fixtures } from './appearance-fixtures';

async function capture(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({ path: resolve(process.env.NONBIRI_VISUAL_DIR, name + '.png') });
}

async function readableText(page: Page, adaptive: boolean) {
  const minimum = await page.evaluate((adaptive) => {
    const root = document.documentElement;
    const original = root.style.getPropertyValue('--nb-moment-hue');
    const probe = document.createElement('span');
    (document.querySelector('.nb-page-header, .nb-panel, .card') ?? document.body).append(probe);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const color = (variable: string) => {
      probe.style.color = 'var(' + variable + ')';
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = getComputedStyle(probe).color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    const luminance = (channels: number[]) =>
      channels
        .slice(0, 3)
        .map((n) => n / 255)
        .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
        .reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
    let minimum = Infinity;
    for (const hue of adaptive ? Array.from({ length: 12 }, (_, i) => i * 30) : [null]) {
      if (hue !== null) root.style.setProperty('--nb-moment-hue', hue + 'deg');
      for (const variable of ['--nb-appearance-glass-edge', '--nb-appearance-glass-core']) {
        const surface = color(variable);
        for (const artwork of [0, 255]) {
          const background = luminance(
            surface
              .slice(0, 3)
              .map((n) => (n * surface[3]) / 255 + artwork * (1 - surface[3] / 255)),
          );
          for (const token of [
            '--nb-color-text',
            '--nb-color-text-muted',
            '--nb-color-text-subtle',
            '--nb-color-accent',
          ]) {
            const foreground = luminance(color(token));
            minimum = Math.min(
              minimum,
              (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05),
            );
          }
        }
      }
    }
    probe.remove();
    if (original) root.style.setProperty('--nb-moment-hue', original);
    else root.style.removeProperty('--nb-moment-hue');
    return minimum;
  }, adaptive);
  expect(minimum).toBeGreaterThanOrEqual(4.5);
}

test('home shortcuts remain readable over a night sky in light mode', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('nb.theme', 'light');
    localStorage.setItem('nb.appearance-intensity', 'vivid');
  });
  await fixtures(page, 'star-river');
  await page.goto(USER_ORIGIN + '/');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'star-river');
  const art = page.locator('.nb-art-stage img:visible');
  await expect(art.first()).toBeVisible();
  await art.evaluateAll((images) =>
    Promise.all(images.map((img) => (img as HTMLImageElement).decode())),
  );
  const links = page.locator('.home-shortcuts a');
  await expect(links).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  const labels = await links.allInnerTexts();
  const samples = (await pixelContrastSamples(page)).filter(({ text }) => labels.includes(text));
  expect(samples.map(({ text }) => text)).toEqual(labels);
  expect(samples.filter(({ ratio, required }) => ratio < required)).toEqual([]);
});

for (const design of ['celestial', 'wandering', 'heart-moment'])
  for (const mode of ['light', 'dark'])
    for (const width of [1440, 390])
      test(
        'readable appearance surfaces ' + design + ' ' + mode + ' ' + width,
        async ({ page }) => {
          test.setTimeout(90_000);
          const guard = collectConsoleViolations(page);
          await page.setViewportSize({ width, height: 900 });
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.addInitScript((mode) => {
            localStorage.setItem('nb.lang', 'zh');
            localStorage.setItem('nb.theme', mode);
          }, mode);
          await fixtures(page, design);
          const suffix = design + '-' + mode + '-' + width;
          await page.goto(USER_ORIGIN + '/charity?tab=donations');
          const list = page.locator('.economy-donation-list');
          await expect(list.getByText('捐赠服务 1', { exact: true })).toBeVisible();
          await expect(list).not.toHaveCSS('background-image', 'none');
          if (width === 1440) await readableText(page, design === 'heart-moment');
          await expect(page.locator('.economy-owner-pages .nb-filter')).not.toHaveCSS(
            'background-color',
            'rgba(0, 0, 0, 0)',
          );
          await expect(page.locator('.economy-donation-summary').first()).toHaveCSS('opacity', '1');
          await capture(page, 'donations-' + suffix);
          const donation = list.locator('article').filter({ hasText: '捐赠服务 1' });
          const summary = donation.locator('summary');
          await summary.click();
          await summary.scrollIntoViewIfNeeded();
          const source = donation.locator('.economy-source-preview');
          await expect(source).toBeVisible();
          await expect(source).toContainText('https://controlled.example/v1');
          const manage = donation.getByRole('link', { name: '管理', exact: true });
          await expect(manage).toBeVisible();
          await expect(manage).toHaveAttribute('href', '/charity/donations/1');
          await capture(page, 'donation-details-' + suffix);
          await page.locator('.nb-account-trigger').click();
          await expect(page.getByRole('dialog', { name: '账号操作', exact: true })).toBeVisible();
          await capture(page, 'account-menu-' + suffix);
          await page.keyboard.press('Escape');

          for (const [path, selector, label] of [
            ['/', '.core-checkin-card', 'home'],
            ['/keys', '.nb-panel', 'keys'],
            ['/endpoints', '.nb-panel', 'services'],
            ['/models', '.nb-page-header', 'models'],
            ['/account', '.core-account-preferences', 'account'],
            ['/activities', '.loan-card', 'activities'],
            ['/rewards', '.reward-form', 'rewards'],
            ['/credits', '.credit-history__table tbody tr', 'credits'],
            ['/logs', '.nb-table-wrap', 'logs'],
            ['/steward?tab=maintenance', '.nb-panel--danger', 'steward'],
            ['/privacy', '.legal-layout__body', 'privacy'],
          ]) {
            await page.goto(USER_ORIGIN + path);
            await expect(page.locator(selector).first()).toBeVisible();
            if (path === '/') {
              const checkins = page.locator('.home-checkins');
              await expect(checkins).toHaveCSS('background-image', /linear-gradient/);
              // Each option shares the enclosing panel's glass on illustrated themes.
              for (const option of await checkins.locator('.core-checkin-card').all()) {
                await expect(option).toHaveCSS('backdrop-filter', 'none');
              }
            }
            await capture(page, label + '-' + suffix);
          }
          await page.goto(USER_ORIGIN + '/account');
          if (design === 'heart-moment') {
            await expect
              .poll(() =>
                page.evaluate(() =>
                  document.documentElement.style.getPropertyValue('--nb-moment-hue'),
                ),
              )
              .not.toBe('');
          }
          const appearance = page.getByRole('button', { name: '装扮', exact: true });

          await appearance.click();
          await expect(page.getByRole('dialog', { name: '装扮', exact: true })).toBeVisible();
          await capture(page, 'appearance-dialog-' + suffix);
          guard.assertNone();
        },
      );
