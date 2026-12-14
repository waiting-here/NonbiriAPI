import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from './test';
import { USER_ORIGIN } from './ports';
import { WORKBENCH_PAGES, appearanceFixtures } from './appearance-fixtures';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';

const enabled = process.env.NONBIRI_GEOMETRY_AUDIT === '1';

const VIEWPORTS = [
  { width: 1920, height: 1080, name: '1920x1080' },
  { width: 1440, height: 900, name: '1440x900' },
  { width: 1280, height: 720, name: '1280x720' },
  { width: 1024, height: 768, name: '1024x768' },
  { width: 390, height: 844, name: '390x844' },
] as const;

const WORKBENCH_ROUTES = [
  ...WORKBENCH_PAGES,
  ['/charity', 'charity-models', '.economy-catalog-results[aria-busy="false"] .empty-state'],
  ['/charity?tab=donate', 'charity-donate', '.economy-donation-composer .economy-donation-form'],
  ['/games', 'games', '.game-center-grid[aria-busy="false"] .game-center-card'],
  ['/steward', 'steward', '.log-panel [data-inspect-id]'],
] as const;

for (const mode of ['light', 'dark'] as const) {
  test(`workbench geometry and above-the-fold ${mode}`, async ({ page }) => {
    test.skip(!enabled, 'Set NONBIRI_GEOMETRY_AUDIT=1 to run the multi-viewport geometry audit.');
    test.setTimeout(180_000);

    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`);
    });

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((theme) => {
      localStorage.setItem('nb.lang', 'zh');
      localStorage.setItem('nb.theme', theme);
    }, mode);
    await appearanceFixtures(page, 'default');
    await page.route('**/api/games', (route) => route.fulfill({ json: gamesSnapshotWire() }));
    await page.route('**/api/steward/donations/pending-count**', (route) =>
      route.fulfill({ json: { count: '0', revision: '1' } }),
    );
    await page.route('**/api/steward/donations**', (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p === '/api/steward/donations')
        return route.fulfill({
          json: {
            data: [],
            pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
          },
        });
      return route.fallback();
    });

    const report: Record<string, unknown> = {};
    const issues: string[] = [];
    const outDir = process.env.NONBIRI_GEOMETRY_OUT;
    if (outDir) mkdirSync(outDir, { recursive: true });
    const screenshotLabels = new Set([
      'home',
      'services',
      'charity-donate',
      'steward',
      'logs',
      'games',
    ]);

    for (const [path, label, ready] of WORKBENCH_ROUTES) {
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto(USER_ORIGIN + path);
        await expect(page.locator('main h1').first()).toBeVisible();
        await expect(page.locator(ready).first()).toBeVisible();
        if (label === 'steward') {
          await expect(page.locator('.log-model').first()).toContainText('海风/deepseek-flash');
          if (vp.name === '390x844')
            await expect(page.locator('.log-origin-compact').first()).toBeInViewport();
        }
        await page.evaluate(() => document.fonts.ready);

        if (
          outDir &&
          screenshotLabels.has(label) &&
          (vp.name === '1440x900' || vp.name === '1280x720' || vp.name === '390x844')
        ) {
          await page.screenshot({
            path: resolve(outDir, `${mode}-${label}-${vp.name}.png`),
            fullPage: label === 'steward' || label === 'logs',
          });
        }

        const metrics = await page.evaluate(() => {
          const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
          const squishedCells: string[] = [];
          for (const cell of document.querySelectorAll('table th, table td')) {
            const rect = cell.getBoundingClientRect();
            const text = (cell.textContent ?? '').trim();
            if (rect.width > 0 && rect.height > 0 && text.length >= 2 && rect.width < 36) {
              squishedCells.push(`${text.slice(0, 12)} (${Math.round(rect.width)}px)`);
            }
          }
          const h1 = document.querySelector('main h1');
          const h1Bottom = h1 ? Math.round(h1.getBoundingClientRect().bottom) : 0;
          return {
            docOverflow,
            squishedCells,
            h1Bottom,
            viewportHeight: window.innerHeight,
          };
        });

        report[`${label}@${vp.name}`] = metrics;
        if (metrics.docOverflow > 1) {
          issues.push(
            `${mode} ${label} @ ${vp.name}: horizontal overflow +${metrics.docOverflow}px`,
          );
        }
        if (metrics.squishedCells.length > 0) {
          issues.push(
            `${mode} ${label} @ ${vp.name}: squished table cells ${metrics.squishedCells.join(', ')}`,
          );
        }
        if (metrics.h1Bottom > vp.height * 0.55) {
          issues.push(
            `${mode} ${label} @ ${vp.name}: header pushed below 55% of viewport (${metrics.h1Bottom}px / ${vp.height}px)`,
          );
        }
      }
    }

    if (process.env.NONBIRI_GEOMETRY_OUT) {
      mkdirSync(process.env.NONBIRI_GEOMETRY_OUT, { recursive: true });
      writeFileSync(
        resolve(process.env.NONBIRI_GEOMETRY_OUT, `geometry-${mode}.json`),
        JSON.stringify({ mode, issues, consoleErrors, report }, null, 2) + '\n',
      );
    }

    expect(consoleErrors, 'unexpected browser errors').toEqual([]);
    expect(issues, 'viewport geometry issues').toEqual([]);
  });
}
