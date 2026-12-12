import { creditDisplayFixtures } from './credit-display-fixtures';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from './test';
import { USER_ORIGIN } from './ports';
import { ALL_APPEARANCES, appearanceFixtures } from './appearance-fixtures';
import { contrastFailures, pixelContrastSamples } from './appearance-contrast';

const PAGES = [
  ['/', 'home', '.core-checkin-card'],
  ['/charity?tab=donations', 'donations', '.economy-donation-list'],
  ['/keys', 'keys', '.nb-panel'],
  ['/endpoints', 'services', '.nb-panel'],
  ['/models', 'models', '.nb-page-header'],
  ['/account', 'account', '.core-account-preferences'],
  ['/activities', 'activities', '.loan-card'],
  ['/rewards', 'rewards', '.reward-form'],
  ['/credits', 'credits', '.credit-history__table tbody tr'],
  ['/logs', 'logs', '.nb-table-wrap'],
  ['/steward?tab=maintenance', 'steward', '.nb-panel--danger'],
  ['/privacy', 'privacy', '.legal-layout__body'],
];

// Match each text box with the pixels behind that same box, including
// portrait space and late-loaded backdrop styles.
async function settleScene(page: Page, design: string) {
  await expect(page.locator('html')).toHaveAttribute('data-appearance', design);
  if (design !== 'default') {
    const stage = page.locator('.nb-user-shell > .nb-art-stage');
    await expect(stage.locator(':scope > *').first()).toBeAttached();
    await stage.locator('img').evaluateAll(async (images) => {
      await Promise.all(images.map((image) => (image as HTMLImageElement).decode()));
    });
  }
  await page.evaluate(() => document.fonts.ready);
}

test('a late wallpaper cannot move ledger columns after the wallet appears', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'zh');
    localStorage.setItem('nb.theme', 'dark');
    localStorage.setItem('nb.appearance-intensity', 'balanced');
  });
  await creditDisplayFixtures(page, 'tomorrow');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delayed = false;
  await page.route(/\/SceneBackdrop-[^/]+\.(?:css|js)$/, async (route) => {
    delayed = true;
    await gate;
    await route.continue();
  });
  const table = page.locator('.credit-history__table').first();
  const position = () =>
    table
      .locator('tbody tr')
      .first()
      .locator('td')
      .evaluateAll((cells) =>
        cells.map((cell) => {
          const { x, y, width } = cell.getBoundingClientRect();
          return [x, y, width];
        }),
      );
  try {
    await page.goto(USER_ORIGIN + '/credits', { waitUntil: 'domcontentloaded' });
    await expect(table.locator('.credit-number__fraction').first()).toBeVisible();
    await expect.poll(() => delayed).toBe(true);
    const stage = page.locator('.nb-user-shell > .nb-art-stage');
    await expect(stage).toBeAttached();
    await expect(stage.locator(':scope > *')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    const before = await position();
    expect(before.length).toBeGreaterThan(2);
    release();
    await settleScene(page, 'tomorrow');
    expect(await position()).toEqual(before);
  } finally {
    release();
  }
});

const enabled = Boolean(process.env.NONBIRI_APPEARANCE_AUDIT);
const designs = ALL_APPEARANCES.filter((design) => design !== 'default');

for (const intensity of ['vivid', 'balanced', 'focus'])
  for (const design of designs)
    for (const mode of ['light', 'dark'])
      for (const width of [1440, 390])
        test(`appearance contrast ${intensity} ${design} ${mode} ${width}`, async ({ page }) => {
          test.skip(!enabled, 'Set NONBIRI_APPEARANCE_AUDIT to run the contrast audit.');
          test.setTimeout(180_000);
          await page.setViewportSize({ width, height: 900 });
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.addInitScript(
            ({ mode, intensity }) => {
              localStorage.setItem('nb.lang', 'zh');
              localStorage.setItem('nb.theme', mode);
              localStorage.setItem('nb.appearance-intensity', intensity);
            },
            { mode, intensity },
          );
          await appearanceFixtures(page, design);
          const directory = process.env.NONBIRI_APPEARANCE_AUDIT!;
          const name = `${intensity}-${design}-${mode}-${width}`;
          const images = resolve(directory, name);
          mkdirSync(images, { recursive: true });
          const pages: Record<string, unknown> = {};
          const failures: unknown[] = [];
          for (const [path, label, ready] of PAGES) {
            await page.goto(USER_ORIGIN + path);
            await expect(page.locator('main h1').first()).toBeVisible();
            await expect(page.locator(ready).first()).toBeVisible();
            await expect(page.locator('html')).toHaveAttribute(
              'data-appearance-intensity',
              intensity,
            );
            if (path !== '/privacy') await settleScene(page, design);
            else await page.evaluate(() => document.fonts.ready);
            const estimate = await contrastFailures(page);
            await page.screenshot({
              path: resolve(images, label + '.jpg'),
              type: 'jpeg',
              quality: 65,
              scale: 'css',
              animations: 'disabled',
            });
            const samples = await pixelContrastSamples(
              page,
              resolve(images, label + '-background.png'),
            );
            expect(
              samples.length,
              `${name}/${label} must contain rendered text samples`,
            ).toBeGreaterThan(0);
            const raster = samples.filter((sample) => sample.ratio < sample.required);
            pages[label] = {
              appliedAppearance: await page.locator('html').getAttribute('data-appearance'),
              cssEstimateFailures: estimate,
              pixelFailures: raster,
              pixelSamples: samples,
            };
            failures.push(
              ...estimate.map((failure) => ({ page: label, method: 'css-estimate', ...failure })),
              ...raster.map((failure) => ({ page: label, method: 'raster-sample', ...failure })),
            );
          }
          writeFileSync(
            resolve(directory, name + '.json'),
            JSON.stringify({ intensity, design, mode, width, pages }, null, 2) + '\n',
          );
          if (process.env.NONBIRI_APPEARANCE_AUDIT_STRICT) expect(failures).toEqual([]);
        });

const CREDIT_PAGES = [
  ['/', 'home', '.home-wallet'],
  ['/credits', 'credits', '.credit-history__table'],
  ['/games/fishing', 'game', '.fishing-controls'],
] as const;

// Include default surfaces as well as every appearance for the new fractional ink.
for (const intensity of ['vivid', 'balanced', 'focus'])
  for (const design of ALL_APPEARANCES)
    for (const mode of ['light', 'dark'])
      for (const width of [1440, 390])
        test(`credit fractions ${intensity} ${design} ${mode} ${width}`, async ({ page }) => {
          test.skip(!enabled, 'Set NONBIRI_APPEARANCE_AUDIT to run the contrast audit.');
          test.setTimeout(120_000);
          await page.setViewportSize({ width, height: 900 });
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.addInitScript(
            ({ mode, intensity }) => {
              localStorage.setItem('nb.lang', 'zh');
              localStorage.setItem('nb.theme', mode);
              localStorage.setItem('nb.appearance-intensity', intensity);
            },
            { mode, intensity },
          );
          await creditDisplayFixtures(page, design);
          const directory = process.env.NONBIRI_APPEARANCE_AUDIT!;
          mkdirSync(directory, { recursive: true });
          const name = `credit-${intensity}-${design}-${mode}-${width}`;
          const evidence: Record<string, unknown> = {};
          for (const [path, label, selector] of CREDIT_PAGES) {
            await page.goto(USER_ORIGIN + path);
            const region = page.locator(selector).first();
            await expect(region).toBeVisible();
            await expect(region.locator('.credit-number__fraction').first()).toBeVisible();
            await settleScene(page, design);
            await region.evaluate((element) => element.scrollIntoView({ block: 'center' }));
            if (label === 'credits') {
              const signs = await page.locator('.credit-change').evaluateAll((elements) =>
                elements.map((element) => ({
                  text: element.textContent,
                  color: getComputedStyle(element).color,
                  integerColor: getComputedStyle(element.querySelector('.credit-number')!).color,
                })),
              );
              expect(signs.some((value) => value.text === '+0.001')).toBe(true);
              expect(signs.some((value) => value.text === '−0.001')).toBe(true);
              expect(signs.every((value) => value.color === value.integerColor)).toBe(true);
            }
            const samples = (await pixelContrastSamples(page)).filter((sample) =>
              sample.selector.includes('.credit-number__fraction'),
            );
            expect(
              samples.length,
              name + '/' + label + ' actual fractional samples',
            ).toBeGreaterThan(0);
            expect(
              samples.filter((sample) => sample.ratio < 4.5),
              name + '/' + label,
            ).toEqual([]);
            evidence[label] = samples;
            expect(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            ).toBe(true);
            if (intensity === 'balanced' && (design === 'default' || design === 'amber'))
              await page.screenshot({ path: resolve(directory, name + '-' + label + '.png') });
          }
          writeFileSync(
            resolve(directory, name + '.json'),
            JSON.stringify(evidence, null, 2) + String.fromCharCode(10),
          );
        });
