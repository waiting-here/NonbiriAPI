import { writeFile } from 'node:fs/promises';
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

async function capture(page: Page, name: string) {
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({
      path: resolve(process.env.NONBIRI_VISUAL_DIR, 'nav-' + name + '.png'),
    });
}

for (const width of [1440, 390])
  for (const design of ['heart-moment', 'tomorrow'] as const)
    test(`cold navigation keeps the page visible and reserves space for data at ${width} with ${design} artwork`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const animated = design === 'tomorrow';
      await page.addInitScript((dark) => {
        localStorage.setItem('nb.lang', 'en');
        localStorage.setItem('nb.theme', dark ? 'dark' : 'light');
        localStorage.setItem('nb.appearance-motion', 'full');
      }, animated);
      await appearanceFixtures(page, design, 'illustration:a');
      let appearanceReads = 0;
      page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/appearance') appearanceReads++;
      });
      await page.goto(USER_ORIGIN + '/');
      await expect(page.locator('.home-welcome')).toBeVisible();
      const artwork = animated
        ? page.locator('.nb-art-stage canvas')
        : page.locator('.nb-moment-backdrop__scene');
      if (animated)
        await expect(artwork).toHaveAttribute('data-ready', 'true', { timeout: 25_000 });
      else {
        await expect(page.locator('.nb-moment-backdrop')).toHaveAttribute(
          'data-moment',
          'illustration:a',
        );
        await expect(page.locator('.nb-art-stage canvas')).toHaveCount(0);
        await artwork.evaluate((image: HTMLImageElement) => image.decode());
      }
      const firstArtwork = await artwork.evaluateHandle((node) => node);
      const clock = animated
        ? await artwork.evaluateHandle((canvas) => {
            const firstTime = Number(canvas.getAttribute('data-time'));
            const samples = {
              frames: 0,
              detached: 0,
              backwards: 0,
              firstTime,
              lastTime: firstTime,
            };
            let frame = 0;
            const observe = () => {
              const time = Number(canvas.getAttribute('data-time'));
              samples.frames++;
              if (!canvas.isConnected) samples.detached++;
              if (time < samples.lastTime) samples.backwards++;
              samples.lastTime = time;
              frame = requestAnimationFrame(observe);
            };
            observe();
            return () => {
              cancelAnimationFrame(frame);
              return samples;
            };
          })
        : null;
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
        await capture(page, width + '-' + design + '-games');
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
        await capture(page, width + '-' + design + '-activities');
        activities.release();
        const amount = page.locator('.loan-card select');
        await amount.selectOption('2');
        await expect(amount).toHaveValue('2');

        await navigate(page, '/logs');
        const pendingRows = page.locator('.log-pending-rows');
        await expect(pendingRows.locator('.nb-skeleton')).toHaveCount(6);
        await expect(pendingRows).toBeVisible();
        await capture(page, width + '-' + design + '-logs');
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
        if (clock) {
          const times = await clock.evaluate((finish) => finish());
          expect(times.frames).toBeGreaterThan(1);
          expect(times.lastTime).toBeGreaterThan(times.firstTime);
          expect(times.detached).toBe(0);
          expect(times.backwards).toBe(0);
          if (process.env.NONBIRI_VISUAL_DIR)
            await writeFile(
              resolve(process.env.NONBIRI_VISUAL_DIR, 'nav-' + width + '-tomorrow-frames.json'),
              JSON.stringify(times, null, 2),
            );
        }
      } finally {
        for (const request of [chunk, games, activities, logs]) request.release();
      }
    });

test('a later navigation stays active when the first route loads late, then retries an empty search', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await appearanceFixtures(page, 'heart-moment', 'illustration:a');
  const chunk = gate();
  const chunkURL = /\/assets\/GamesPage-[\w-]+\.js$/;
  await page.route(chunkURL, async (route) => {
    await chunk.wait;
    await route.continue();
  });
  let logReads = 0;
  await page.route(/\/api\/logs(?:\?|$)/, (route) => {
    if (++logReads === 1)
      return route.fulfill({
        status: 503,
        json: {
          error: { code: 'unavailable', message: 'Request logs are temporarily unavailable.' },
        },
      });
    return route.fulfill({
      json: {
        data: [],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
      },
    });
  });

  try {
    await page.goto(USER_ORIGIN + '/');
    await expect(page.locator('.home-welcome')).toBeVisible();
    const requested = page.waitForRequest(chunkURL);
    await navigate(page, '/games');
    await requested;
    await navigate(page, '/logs');
    const retry = page
      .locator('[data-log-search-state=error]')
      .getByRole('button', { name: 'Retry' });
    await expect(retry).toBeVisible();
    const loaded = page.waitForResponse(chunkURL);
    chunk.release();
    await (await loaded).finished();
    await expect(page).toHaveURL(/\/logs$/);
    await expect(page.getByRole('heading', { name: 'Records', exact: true })).toBeVisible();
    await expect(
      page.locator('.log-pending-rows, .game-center-grid, .nb-navigation-progress'),
    ).toHaveCount(0);
    await capture(page, 'records-retry');
    await retry.click();
    await expect(page.getByText('No log records', { exact: true })).toBeVisible();
    await expect(
      page.getByText('No requests match. Widen the date range or clear the filters.'),
    ).toBeVisible();
    await expect(page.locator('.log-pending-rows, [data-log-search-state=error]')).toHaveCount(0);
    expect(logReads).toBe(2);
    await capture(page, 'records-empty');
    await navigate(page, '/activities');
    const amount = page.locator('.loan-card select');
    await amount.selectOption('2');
    await expect(amount).toHaveValue('2');
    await expect(page.locator('.activity-loading-card, .log-pending-rows')).toHaveCount(0);
  } finally {
    chunk.release();
  }
});
