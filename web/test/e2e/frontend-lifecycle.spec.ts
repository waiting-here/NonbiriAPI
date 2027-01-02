import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from './test';
import { expectSingleLineActions, expectWholeWords, withEnlargedView } from '../controls';
import { mockPublicConfig, mockRoleSession, userSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { gachaSnapshot } from '../fixtures/gacha';
import { attendanceAssets, attendancePage, attendancePeriod } from '../unit/attendance';
import { loanActivity } from '../fixtures/loans';
import { limitedActivity } from '../fixtures/limitedActivities';
import { mockConnectionResources } from './connection-fixtures';

const scrollingActivityTest = test.extend({
  launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
});
for (const locale of ['zh', 'en'])
  scrollingActivityTest(
    `activity directory keeps headings and statuses legible at high zoom in ${locale}`,
    async ({ page }) => {
      await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), locale);
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      const book = limitedActivity({
        visible: true,
        status: locale === 'zh' ? 'scheduled' : 'unavailable',
      });
      const fish = {
        ...book,
        key: 'fat-fish',
        cover_key: 'fat-fish',
        name: 'Fat Fish',
        module_config: {},
        status: 'paused',
        paused: true,
      };
      await page.route('**/api/events', (route) =>
        route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' }),
      );
      await page.route('**/api/appearance', (route) =>
        route.fulfill({
          json: {
            selected: 'heart-moment',
            visible: ['default', 'heart-moment'],
            unlocked: ['default', 'heart-moment'],
            updated_at: null,
            moment: 'cover:permanent',
            moments: ['cover:permanent'],
          },
        }),
      );
      await page.route('**/api/activities', (route) => route.fulfill({ json: loanActivity() }));
      await page.route('**/api/attendance?*', (route) => route.fulfill({ json: attendancePage() }));
      await page.route('**/api/limited-activities', (route) =>
        route.fulfill({ json: [book, fish] }),
      );
      await page.route('**/api/gacha/entry', (route) =>
        route.fulfill({ json: { enabled: false, entered: false, pools: [] } }),
      );
      await page.goto(USER_ORIGIN + '/activities');
      const directory = page.locator('.economy-activities-page');
      await expect(directory.locator('.limited-entry')).toHaveCount(2);
      await expect(directory.locator('#attendance .attendance-grid')).toBeVisible();
      await expect(directory.locator('.economy-welfare-card .nb-badge')).toBeVisible();
      for (const width of [280, 393])
        await withEnlargedView(page, width, 'both', async () => {
          await expectWholeWords(
            directory.locator(
              'section > .nb-section-head :is(h2,p), .limited-entry :is(h3,p,.limited-entry__action,.nb-badge), .economy-activity-card .card-title-row .nb-badge',
            ),
            '[A-Za-z]{3,}|限时|活动|常驻|喵帕斯|绘本|查看|尚未|暂停|大肥鱼|签到|参加|每期|单独|奖励|到账',
          );
          await expect(directory.locator('a[href="/activities/fat-fish"]')).toHaveAccessibleName(
            locale === 'zh' ? /查看活动: 饲养大肥鱼/ : /View activity: Fat Fish/,
          );
        });
    },
  );

for (const theme of ['light', 'dark'])
  for (const width of [1440, 390]) {
    test(`LinkLink pending feedback with 100 tiles ${theme} ${width}`, async ({
      page,
      context,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript(
        ({ theme }) => {
          localStorage.setItem('nb.lang', 'en');
          localStorage.setItem('nb.theme', theme);
        },
        { theme },
      );
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      const state = {
        session_id: 'll_AAAAAAAAAAAAAAAAAAAAAA',
        spec: '10x10',
        state: 'active',
        price: '3',
        rules_version: 2,
        payment: { general: '0', game: '3' },
        opportunities_initial: 5,
        opportunities_remaining: 5,
        revision: '1',
        pairs_removed: 0,
        total_pairs: 50,
        started_at: 1_800_000_000,
        deadline: 1_800_000_240,
        server_now: 1_800_000_010,
        board: {
          rows: 10,
          cols: 10,
          tiles: Array.from({ length: 100 }, (_, index) => ({
            row: Math.floor(index / 10),
            col: index % 10,
            tile_key: `tile_${String(Math.floor(index / 4) + 1).padStart(2, '0')}`,
            removed: false,
          })),
        },
      };
      let matches = 0;
      await page.route('**/api/games**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/games') return route.fulfill({ json: gamesSnapshotWire() });
        if (path === '/api/games/linklink/session') return route.fulfill({ json: state });
        if (path.endsWith('/lease')) return route.fulfill({ json: { expires_at: 1_800_000_025 } });
        if (path.endsWith('/matches')) {
          matches++;
          await new Promise((resolve) => setTimeout(resolve, 300));
          state.board.tiles[0].removed = true;
          state.board.tiles[1].removed = true;
          state.pairs_removed = 1;
          state.revision = '2';
          return route.fulfill({
            json: {
              ...state,
              match_path: [
                { row: 0, col: 0 },
                { row: 0, col: 1 },
              ],
            },
          });
        }
        await route.fallback();
      });
      await page.goto(USER_ORIGIN + '/games/linklink');
      await expect(page.locator('.linklink-board')).toBeVisible();
      await expect(page.getByText('Playing', { exact: true })).toBeVisible();
      await context.tracing.start({ screenshots: false, snapshots: true });
      const metrics = await page.evaluate(async () => {
        const tiles = document.querySelectorAll<HTMLButtonElement>('[role=gridcell]');
        const longTasks: number[] = [];
        const observer = new PerformanceObserver((list) =>
          longTasks.push(...list.getEntries().map((entry) => entry.duration)),
        );
        observer.observe({ type: 'longtask', buffered: false });
        const start = performance.now();
        tiles[0].click();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const selectedMS = performance.now() - start;
        tiles[1].click();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const pending = document.querySelectorAll('.linklink-tile.is-pending').length;
        const removed = document.querySelectorAll('.linklink-tile.is-removed').length;
        tiles[2].click();
        tiles[3].click();
        observer.disconnect();
        return { selectedMS, pending, removed, longTasks };
      });
      expect(metrics.selectedMS).toBeLessThan(100);
      expect(metrics.pending).toBe(2);
      expect(metrics.removed).toBe(0);
      await expect(page.locator('.linklink-tile.is-removed')).toHaveCount(2);
      expect(matches).toBe(1);
      await expect(page.locator('.linklink-tile.is-pending')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      const selected = page.locator('[role=gridcell]').nth(2);
      await selected.focus();
      await page.keyboard.press('Enter');
      await expect(selected).toHaveAttribute('aria-selected', 'true');
      if (process.env.NONBIRI_VISUAL_DIR) {
        mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.NONBIRI_VISUAL_DIR, `linklink-${theme}-${width}.png`),
          fullPage: true,
        });
        appendFileSync(
          join(process.env.NONBIRI_VISUAL_DIR, 'linklink-response.jsonl'),
          JSON.stringify({ theme, width, ...metrics }) + '\n',
        );
        await context.tracing.stop({
          path: join(process.env.NONBIRI_VISUAL_DIR, `linklink-${theme}-${width}.zip`),
        });
      } else await context.tracing.stop();
    });
  }

test('gacha retries an unknown entry with the same key', async ({ page }) => {
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  const keys: string[] = [];
  await page.route('**/api/gacha/actions', (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    return keys.length === 1
      ? route.abort('failed')
      : route.fulfill({ json: { snapshot: gachaSnapshot() } });
  });
  await page.goto(USER_ORIGIN + '/activities/gacha');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('.gacha-app')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
});

test('gacha entry survives a same-account session refresh', async ({ page }) => {
  await page.clock.install();
  await mockPublicConfig(page, 'user');
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  let sessions = 0;
  await page.route('**/api/session', (route) => {
    const value = userSession('user');
    sessions++;
    value.user.username = sessions === 1 ? 'before-refresh' : 'after-refresh';
    return route.fulfill({ json: value });
  });
  let entered = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/gacha/actions', async (route) => {
    entered++;
    await held;
    await route.fulfill({ json: { snapshot: gachaSnapshot() } });
  });
  await page.goto(USER_ORIGIN + '/activities/gacha');
  await expect.poll(() => entered).toBe(1);
  await page.clock.runFor(16_000);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.clock.runFor(10);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.clock.runFor(10);
  await expect.poll(() => sessions).toBe(2);
  release();
  await expect(page.getByRole('button', { name: /Check in.*standard/i })).toBeVisible();
  expect(entered).toBe(1);
  await expect(page.getByText('Could not open the activity. Please retry.')).toHaveCount(0);
});

test('a missing deployed page chunk has loading feedback and one explicit reload', async ({
  page,
}) => {
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockConnectionResources(
    page,
    () => [],
    () => [],
  );
  await page.route('**/api/models**', (route) =>
    route.fulfill({
      json: {
        data: [],
        pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
        next_cursor: null,
      },
    }),
  );
  await page.goto(USER_ORIGIN + '/endpoints');
  const modelsLink = page.locator('.nb-section-tabs a[href="/models"]');
  await expect(modelsLink).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Both modulepreload and import() must see the missing file until the user reloads.
  const chunkURL = '**/assets/ModelsPage-*.js';
  await page.route(chunkURL, async (route) => {
    await held;
    await route.fulfill({ status: 404, body: 'Not found' });
  });
  let documents = 0;
  page.on('request', (request) => {
    if (request.isNavigationRequest()) documents++;
  });
  const requested = page.waitForRequest(chunkURL);
  const response = page.waitForResponse(chunkURL);
  try {
    await modelsLink.click();
    await requested;
    await expect(page.getByRole('progressbar')).toBeVisible();
  } finally {
    release();
  }
  expect((await response).status()).toBe(404);
  const error = page.locator('[data-error-kind="resource"]');
  await expect(
    error.getByRole('heading', { name: 'This page needs to be reloaded' }),
  ).toBeVisible();
  expect(documents).toBe(0);
  const reload = error.getByRole('button', { name: 'Reload page', exact: true });
  const home = error.getByRole('link', { name: 'Back to home' });
  await page.setViewportSize({ width: 320, height: 720 });
  for (const size of [16, 32]) {
    await page.evaluate(async (px) => {
      document.documentElement.style.fontSize = px + 'px';
      await document.fonts.ready;
    }, size);
    const first = await reload.boundingBox();
    const second = await home.boundingBox();
    if (!first || !second) throw new Error('Missing page recovery controls');
    expect(
      Math.max(second.y - first.y - first.height, second.x - first.x - first.width),
    ).toBeGreaterThanOrEqual(6);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  }
  await home.focus();
  await expect(home).toBeFocused();
  await page.unroute(chunkURL);
  await reload.press('Enter');
  await expect(
    page.locator('.models-workspace').getByText('No models', { exact: true }),
  ).toBeVisible();
  await expect(error).toHaveCount(0);
  expect(documents).toBe(1);
});

test('activity stream interruptions stay quiet until authority is unavailable for 15 seconds', async ({
  page,
}) => {
  await page.clock.install();
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  const snapshot = loanActivity();
  let reads = 0;
  let restored = false;
  await page.route('**/api/activities', (route) => {
    reads++;
    return reads === 1 || restored
      ? route.fulfill({ json: snapshot })
      : route.fulfill({
          status: 503,
          json: { error: { code: 'unavailable', message: 'Try again' } },
        });
  });
  await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/gacha/entry', (route) =>
    route.fulfill({ json: { enabled: false, entered: false, pools: [] } }),
  );
  let streams = 0;
  await page.route('**/api/events', (route) => {
    streams++;
    const frame = {
      version: 1,
      channel: 'activities',
      type: 'snapshot',
      revision: '1',
      identity_epoch: null,
      occurred_at: 1_800_000_000,
      data: snapshot,
    };
    return streams === 1
      ? route.fulfill({
          contentType: 'text/event-stream',
          body:
            'id: sse_AAAAAAAAAAAAAAAAAAAAAA\nevent: snapshot\ndata: ' +
            JSON.stringify(frame) +
            '\n\n',
        })
      : route.fulfill({ status: 503, body: 'Unavailable' });
  });
  await page.goto(USER_ORIGIN + '/activities');
  await expect.poll(() => streams).toBe(1);
  await page.clock.runFor(14_000);
  await expect(page.locator('.economy-stream-state')).toHaveCount(0);
  expect(reads).toBe(1);
  await page.clock.runFor(1_100);
  await expect(page.locator('.economy-stream-state')).toHaveCount(1);
  await expect(page.getByText('Activity updates are temporarily unavailable.')).toBeVisible();
  const retry = page.locator('.economy-stream-state').getByRole('button', { name: 'Retry' });
  await withEnlargedView(page, 280, 'both', async () => {
    await retry.scrollIntoViewIfNeeded();
    await expectSingleLineActions(retry);
    restored = true;
    await retry.press('Enter');
    await expect(page.locator('.economy-stream-state')).toHaveCount(0);
    const heading = page.locator('.economy-permanent-section h2').first();
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expectWholeWords(heading);
  });
});

test('permanent activities use manual reads and one reconnect without stream support', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 280, height: 630 });
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'zh');
    Object.defineProperty(ReadableStream.prototype, 'getReader', { value: undefined });
  });
  const snapshot = loanActivity();
  let reads = 0;
  let streams = 0;
  let writes = 0;
  let release!: () => void;
  const waiting = new Promise<void>((done) => {
    release = done;
  });
  await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/gacha/entry', (route) =>
    route.fulfill({ json: { enabled: false, entered: false, pools: [] } }),
  );
  await page.route('**/api/activities**', async (route) => {
    if (route.request().method() !== 'GET') {
      writes++;
      return route.abort();
    }
    expect(route.request().headers()['x-expected-user-id']).toBe(userSession('user').user.id);
    reads++;
    if (reads === 2) {
      await waiting;
      return route.fulfill({ status: 400, json: { error: { code: 'invalid_request' } } });
    }
    return route.fulfill({ json: snapshot });
  });
  await page.route('**/api/events', (route) => {
    streams++;
    return route.abort();
  });
  await page.goto(USER_ORIGIN + '/activities');
  const area = page.locator('.economy-permanent-section');
  const notice = area.locator('.economy-stream-state');
  const update = notice.getByRole('button', { name: '刷新', exact: true });
  await expect(area.locator('.loan-card:not(.activity-loading-card)')).toBeVisible();
  await expect(update).toBeVisible();
  try {
    await update.click();
    await expect(notice.getByRole('button')).toHaveAttribute('aria-busy', 'true');
    await page.keyboard.press('Enter');
    await expect.poll(() => reads).toBe(2);
  } finally {
    release();
  }
  await expect(notice).toContainText('上次');
  await expect(area.locator('.loan-card')).toBeVisible();
  await notice.getByRole('button', { name: '重试' }).click();
  await expect(update).toBeEnabled();
  expect(reads).toBe(3);
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await context.setOffline(false);
  await expect.poll(() => reads).toBe(4);
  await expect(update).toBeEnabled();
  expect(streams).toBe(0);
  expect(writes).toBe(0);
});

test('a live snapshot can open activities after both initial reads fail validation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 741 });
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  const snapshot = loanActivity();
  const owner = userSession('user').user.id;
  const requests: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/gacha/entry', (route) =>
    route.fulfill({ json: { enabled: false, entered: false, pools: [] } }),
  );
  await page.route('**/api/activities**', (route) => {
    const request = route.request();
    requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    expect(request.headers()['x-expected-user-id']).toBe(owner);
    return route.fulfill({ contentType: 'application/json', body: '{"master":' });
  });
  await page.route('**/api/events', async (route) => {
    const request = route.request();
    requests.push(`${request.method()} /api/events`);
    expect(request.headers()['x-expected-user-id']).toBe(owner);
    expect(request.headers()['last-event-id']).toBeUndefined();
    await pending;
    const frame = {
      version: 1,
      channel: 'activities',
      type: 'snapshot',
      revision: '1',
      identity_epoch: null,
      occurred_at: snapshot.thursday.server_now,
      data: snapshot,
    };
    await route.fulfill({
      contentType: 'text/event-stream',
      body:
        'id: sse_AAAAAAAAAAAAAAAAAAAAAA\nevent: snapshot\ndata: ' + JSON.stringify(frame) + '\n\n',
    });
  });
  await page.goto(USER_ORIGIN + '/activities');
  const section = page.locator('.economy-permanent-section');
  const retry = section.getByRole('button', { name: '重试' });
  try {
    await expect(retry).toBeEnabled();
    await retry.focus();
    await expect(section.locator('.loan-card')).toHaveCount(0);
    await expect
      .poll(() => requests)
      .toEqual(['GET /api/activities', 'GET /api/activities', 'GET /api/events']);
  } finally {
    release();
  }
  await expect(section.locator('.loan-card')).toBeVisible();
  await expect(section.locator('h2').first()).toBeFocused();
  await expect(retry).toHaveCount(0);
  expect(requests).toHaveLength(3);
});

test('permanent activities identify an unreadable section and retry only the read', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 741 });
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  const snapshot = loanActivity();
  let response: 'short' | 'page' | 'partial' | 'missing' | 'unavailable' | 'loan' | 'ready' =
    'short';
  let reads = 0,
    release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes: string[] = [];
  await page.route('**/api/activities**', async (route) => {
    const req = route.request();
    if (req.method() !== 'GET') {
      writes.push(new URL(req.url()).pathname);
      return route.fulfill({ status: 405, json: {} });
    }
    reads++;
    if (response === 'short')
      return route.fulfill({ contentType: 'application/json', body: '{"master":' });
    if (response === 'partial')
      return route.fulfill({ status: 206, contentType: 'application/json', body: '{"master":' });
    if (response === 'page')
      return route.fulfill({ contentType: 'text/html', body: '<p>private-marker</p>' });
    if (response === 'missing') return route.fulfill({ json: {} });
    if (response === 'unavailable')
      return route.fulfill({
        status: 503,
        json: { error: { code: 'service_unavailable', message: 'private-marker' } },
      });
    if (response === 'loan')
      return route.fulfill({
        json: { ...snapshot, loan: { ...snapshot.loan, tiers: ['private-marker'] } },
      });
    await held;
    return route.fulfill({ json: snapshot });
  });
  await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/gacha/entry', (route) =>
    route.fulfill({ json: { enabled: false, entered: false, pools: [] } }),
  );
  await page.route('**/api/events', (route) =>
    route.fulfill({ contentType: 'text/event-stream', body: ': ready\n\n' }),
  );
  await page.goto(USER_ORIGIN + '/activities');
  const section = page.getByRole('region', { name: '常驻活动', exact: true });
  const retry = section.getByRole('button', { name: '重试' });
  await expect(section.getByRole('alert')).toContainText('未能读取常驻活动的返回内容');
  response = 'page';
  await retry.press('Enter');
  await expect(section.getByRole('alert')).toContainText('网页');
  await expect(section).not.toContainText('private-marker');
  await expect(retry).toBeFocused();
  response = 'partial';
  await retry.press('Enter');
  await expect(section.getByRole('alert')).toContainText('未能读取常驻活动的返回内容');
  await expect(retry).toBeFocused();
  response = 'missing';
  await retry.press('Enter');
  await expect(section.getByRole('alert')).toContainText('数据不完整或不一致');
  await expect(retry).toBeFocused();
  response = 'unavailable';
  await retry.press('Enter');
  await expect(section.locator('.error-state')).toBeVisible();
  await expect(retry).toBeFocused();
  response = 'loan';
  await retry.press('Enter');
  await expect(section.getByRole('alert')).toContainText('借款');
  await expect(section).not.toContainText('private-marker');
  await expect(retry).toBeFocused();
  const before = reads;
  response = 'ready';
  try {
    await page.context().setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await page.keyboard.down('Enter');
    await expect(section.getByRole('alert')).toContainText('借款');
    await expect(section.getByRole('alert')).toContainText('读取已暂停');
    await expect(retry).toBeFocused();
    await expect(retry).toBeDisabled();
    await page.keyboard.down('Enter');
    expect(reads).toBe(before);
    await page.context().setOffline(false);
    await expect(section).not.toContainText('读取已暂停');
    await expect(retry).toHaveAttribute('aria-busy', 'true');
    await expect(retry).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect.poll(() => reads).toBe(before + 1);
  } finally {
    release();
    await page.keyboard.up('Enter');
    await page.context().setOffline(false);
  }
  await expect(retry).toHaveCount(0);
  await expect(section.getByRole('heading', { name: '常驻活动' })).toBeFocused();
  expect(writes).toEqual([]);
});

for (const language of ['en', 'zh'] as const) {
  test(`activity read errors keep their words and retry controls together in ${language}`, async ({
    page,
  }) => {
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), language);
    await page.route('**/api/gacha/entry', (route) =>
      route.fulfill({ json: { enabled: false, entered: false, pools: [] } }),
    );
    for (const path of ['activities', 'attendance', 'rewards/assets', 'limited-activities']) {
      await page.route('**/api/' + path + '**', (route) => route.abort('failed'));
    }
    await page.goto(USER_ORIGIN + '/activities');
    const alerts = page.locator('main [role="alert"]');
    const retry = alerts.getByRole('button', {
      name: language === 'zh' ? '重试' : 'Retry',
      exact: true,
    });
    await expect(retry).toHaveCount(4);
    await withEnlargedView(page, 280, 'both', async () => {
      await expectSingleLineActions(retry, 4);
      await expectWholeWords(
        alerts.locator('h2, p'),
        '问题|网络|请求|失败|检查|连接|重试|[A-Za-z]{3,}',
      );
    });
  });
}

async function mockActivityReader(page: Page) {
  await page.clock.setFixedTime(new Date('2026-11-03T10:00:00Z'));
  await page.setViewportSize({ width: 393, height: 741 });
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await page.route('**/api/gacha/entry', (route) =>
    route.fulfill({ json: { enabled: false, entered: false, pools: [] } }),
  );
  await page.route('**/api/activities', (route) => route.fulfill({ json: loanActivity() }));
  await page.route('**/api/events', (route) =>
    route.fulfill({ contentType: 'text/event-stream', body: ': ready\n\n' }),
  );
}

test('opening activities does not require Object.hasOwn', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(Object, 'hasOwn');
  });
  await mockActivityReader(page);
  await page.route('**/api/attendance**', (route) => route.fulfill({ json: attendancePage() }));
  await page.route('**/api/limited-activities**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/rewards/assets**', (route) => route.fulfill({ json: attendanceAssets }));
  await page.goto(USER_ORIGIN + '/activities');
  await expect(page.getByText('Autumn days', { exact: true }).first()).toBeVisible();
  await expect(page.locator('.economy-thursday-card')).toBeVisible();
  await expect(page.locator('.loan-card:not(.activity-loading-card)')).toBeVisible();
  await expect(page.locator('.economy-welfare-card')).toBeVisible();
  expect(await page.evaluate(() => typeof Object.hasOwn)).toBe('undefined');
});

test('expanding sign-in rewards keeps the focused control in view', async ({ page }) => {
  await mockActivityReader(page);
  const writes: string[] = [];
  const tiers = Array.from({ length: 7 }, (_, i) => ({
    days: i + 1,
    awarded: i < 6,
    featured: i === 6,
    rewards: [{ asset: 'general', quantity: '100' }],
  }));
  const periods = attendancePage([
    attendancePeriod({ tiers }),
    attendancePeriod({ id: 'second', title: 'Another reward', tiers }),
  ]);
  await page.route('**/api/limited-activities**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/rewards/assets**', (route) => route.fulfill({ json: attendanceAssets }));
  await page.route('**/api/attendance**', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: periods });
    writes.push(route.request().method());
    return route.fulfill({ status: 405, json: {} });
  });
  await page.goto(USER_ORIGIN + '/activities');
  const cards = page.locator('#attendance .attendance-card');
  const toggle = cards.first().locator('button[aria-controls]');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.evaluate((button) =>
    button.scrollIntoView({ block: 'center', behavior: 'instant' }),
  );
  await toggle.focus();
  for (const count of [7, 1]) {
    await page.keyboard.press('Enter');
    await expect(cards.first().locator('.attendance-tier')).toHaveCount(count);
    await expect(toggle).toBeFocused();
    await expect(toggle).toBeInViewport({ ratio: 1 });
    await expect(cards.last().getByRole('button', { expanded: false })).toBeVisible();
  }
  expect(writes).toEqual([]);
});

test('activity retries stay with the failed read and move to a heading on recovery', async ({
  page,
}) => {
  await mockActivityReader(page);
  const records = [
    { path: 'attendance', data: attendancePage() },
    { path: 'rewards/assets', data: attendanceAssets },
    { path: 'limited-activities', data: [] },
  ];
  const counts = [0, 0, 0];
  const repaired = new Set<string>();
  const writes: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  for (const [index, { path, data }] of records.entries()) {
    await page.route('**/api/' + path + '**', async (route) => {
      if (route.request().method() !== 'GET') {
        writes.push(path);
        return route.fulfill({ status: 405, json: {} });
      }
      counts[index]++;
      if (!repaired.has(path)) return route.abort('failed');
      if (index === 0) await held;
      return route.fulfill({ json: data });
    });
  }
  await page.goto(USER_ORIGIN + '/activities');
  const attendance = page.locator('#attendance');
  const list = attendance.getByRole('alert').filter({ hasText: '签到列表' }).getByRole('button');
  const assets = attendance.getByRole('alert').filter({ hasText: '奖励名称' }).getByRole('button');
  const limited = page.locator('.limited-section').getByRole('button', { name: '重试' });
  await expect(attendance.getByRole('alert')).toHaveCount(2);
  await expect(limited).toBeVisible();
  const initial = [...counts];
  repaired.add('attendance');
  try {
    await list.press('Enter');
    await expect(list).toBeFocused();
    await expect(list).toBeDisabled();
    await expect(assets).toBeEnabled();
    await page.keyboard.press('Enter');
    await expect.poll(() => counts).toEqual([initial[0] + 1, initial[1], initial[2]]);
  } finally {
    release();
  }
  const title = attendance.locator('.nb-section-head h2');
  await expect(title).toBeFocused();
  await expect(attendance.getByText('Autumn days', { exact: true }).first()).toBeVisible();
  const dates = attendance.locator('.attendance-card__dates');
  const dateAndZone = '\\d{4}-\\d{2}-\\d{2}|UTC[+−-]\\d{2}:\\d{2}';
  await expectWholeWords(dates, dateAndZone);
  await withEnlargedView(page, 280, 'both', async () => {
    await expectWholeWords(dates, dateAndZone);
    await expectSingleLineActions(
      attendance.getByRole('button', { name: '今日签到', exact: true }),
    );
  });
  await assets.press('Enter');
  await expect.poll(() => counts[1]).toBeGreaterThan(initial[1]);
  await expect(assets).toBeEnabled();
  await expect(assets).toBeFocused();
  repaired.add('rewards/assets');
  await page.keyboard.press('Enter');
  await expect(assets).toHaveCount(0);
  await expect(title).toBeFocused();
  repaired.add('limited-activities');
  await limited.focus();
  try {
    await page.context().setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await page.keyboard.press('Enter');
    await expect(limited).toBeFocused();
    await expect(limited).toBeDisabled();
    await expect(page.locator('.limited-section')).toContainText('读取已暂停');
    expect(counts[2]).toBe(initial[2]);
  } finally {
    await page.context().setOffline(false);
  }
  await expect(limited).toHaveCount(0);
  await expect(title).toBeFocused();
  expect(counts[2]).toBe(initial[2] + 1);
  expect(writes).toEqual([]);
});
