import { resolve } from 'node:path';
import { expect, test, type Page } from './test';
import { appearanceFixtures } from './appearance-fixtures';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

async function navigate(page: Page, path: string) {
  const menu = page.locator('.nb-menu-button');
  if (await menu.isVisible()) await menu.click();
  await page.locator('#user-navigation .nb-user-header__nav-link[href="' + path + '"]').click();
}

for (const width of [1440, 390])
  for (const motion of ['static', 'full'] as const)
    test(`cold navigation keeps the page visible and reserves space for data at ${width} with ${motion} artwork`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.addInitScript((choice) => {
        localStorage.setItem('nb.lang', 'en');
        localStorage.setItem('nb.theme', choice === 'full' ? 'dark' : 'light');
        localStorage.setItem('nb.appearance-motion', choice);
      }, motion);
      const capture = async (name: string) => {
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              'nav-' + width + '-' + motion + '-' + name + '.png',
            ),
          });
      };
      await appearanceFixtures(page, 'tomorrow');
      let appearanceReads = 0;
      page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/appearance') appearanceReads++;
      });
      await page.goto(USER_ORIGIN + '/');
      await expect(page.locator('.home-welcome')).toBeVisible();
      const animated = motion === 'full';
      const artwork = animated
        ? page.locator('.nb-art-stage canvas')
        : page.locator('.nb-tomorrow-still img').last();
      if (animated)
        await expect(artwork).toHaveAttribute('data-ready', 'true', { timeout: 25_000 });
      else await artwork.evaluate((image: HTMLImageElement) => image.decode());
      const firstArtwork = await artwork.evaluateHandle((node) => node);
      const initialTime = Number(await artwork.getAttribute('data-time'));
      const chunk = gate(),
        games = gate(),
        activities = gate(),
        logs = gate();
      await page.route(/\/assets\/GamesPage-[\w-]+\.js$/, async (route) => {
        await chunk.wait;
        await route.continue();
      });
      await page.route('**/api/games', async (route) => {
        await games.wait;
        await route.fulfill({ json: gamesSnapshotWire() });
      });
      await page.route('**/api/activities', async (route) => {
        await activities.wait;
        await route.fallback();
      });
      await page.route(/\/api\/logs(?:\?|$)/, async (route) => {
        await logs.wait;
        await route.fallback();
      });
      try {
        const progress = page.locator('.nb-navigation-progress[role=progressbar]');
        await navigate(page, '/games');
        await expect(progress).toBeVisible();
        await expect(page.locator('.home-welcome')).toBeInViewport();
        chunk.release();

        const grid = page.locator('.game-center-grid');
        await expect(grid).toHaveAttribute('aria-busy', 'true');
        await expect(progress).toBeHidden();
        const firstCard = grid.locator('[data-state=loading]').first();
        await expect(firstCard).toBeInViewport();
        await expect(firstCard.locator('.game-center-loading-badge')).toBeVisible();
        expect(
          await grid.evaluate((node) => node.getBoundingClientRect().bottom >= innerHeight),
        ).toBe(true);
        await capture('games');
        games.release();
        await expect(grid).toHaveAttribute('aria-busy', 'false');
        await expect(grid.locator('.game-center-card--fishing')).toHaveAttribute(
          'data-state',
          'open',
        );
        await page.locator('.game-center-wallet a[href="/activities"]').click();

        const cards = page.locator('.economy-activities-grid[role=status] .activity-loading-card');
        await expect(cards).toHaveCount(3);
        await expect(cards.first()).toBeVisible();
        await capture('activities');
        activities.release();
        const amount = page.locator('.loan-card select');
        await amount.selectOption('2');
        await expect(amount).toHaveValue('2');

        await navigate(page, '/logs');
        const pendingRows = page.locator('.log-pending-rows');
        await expect(pendingRows.locator('.nb-skeleton')).toHaveCount(6);
        await expect(pendingRows).toBeVisible();
        await capture('logs');
        const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/logs');
        logs.release();
        const list = await (await response).json();
        const row = list.data[0];
        await page.route('**/api/logs/' + row.id + '?**', (route) =>
          route.fulfill({
            json: {
              request: { ...row, attempt_count: '0' },
              attempts: { data: [], next_cursor: null },
              attempt_pagination: { ...list.pagination, total_items: '0' },
            },
          }),
        );
        await page.getByRole('button', { name: 'Details', exact: true }).click();
        await expect(page).toHaveURL(new RegExp('request_id=' + row.id));
        const inspector = page.locator('.inspection-dock, .nb-sheet:has(.log-detail-content)');
        await expect(inspector.locator('.log-detail-content')).toBeVisible();
        await inspector.getByRole('button', { name: 'Close', exact: true }).click();

        await navigate(page, '/games');
        await expect(grid).toHaveAttribute('aria-busy', 'false');
        await page.goBack();
        await expect(page.getByRole('button', { name: 'Details', exact: true })).toBeVisible();
        await page.goForward();
        await expect(grid.locator('.game-center-card--fishing')).toHaveAttribute(
          'data-state',
          'open',
        );
        expect(await artwork.evaluate((node, previous) => node === previous, firstArtwork)).toBe(
          true,
        );
        expect(appearanceReads).toBe(1);
        if (animated)
          await expect
            .poll(async () => Number(await artwork.getAttribute('data-time')))
            .toBeGreaterThan(initialTime);
      } finally {
        for (const request of [chunk, games, activities, logs]) request.release();
      }
    });
