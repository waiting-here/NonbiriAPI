import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from './test';
import { clickControlEdge, expectWholeWords, withEnlargedView } from '../controls';
import {
  assertNoSensitiveBrowserPersistence,
  collectConsoleViolations,
  installLoopbackNetworkBoundary,
  installURLPersistenceObserver,
  mockPublicConfig,
  mockRoleSession,
  tabTo,
  useNarrowReducedMotion,
  userSession,
} from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import {
  fishArtwork,
  junkArtwork,
  treasureArtwork,
} from '../../src/user/games/fishing/artRegistry';

const BATCH_ID = 'fb_AAAAAAAAAAAAAAAAAAAAAA';
const RESULT = {
  batch_id: BATCH_ID,
  bait: 'worm',
  count: 1,
  unit_price: '2.5',
  entry_total: '2.5',
  rules_version: 1,
  payment: { general: '2.5', game: '0' },
  outcomes: [
    {
      ordinal: 0,
      species_key: 'koi',
      tier: 'legend',
      size_cm: 180,
      reward: '12',
      net_reward: '12',
      rake: { platform: '0', welfare: '0', thursday: '0' },
    },
  ],
  payout_total: '12',
  net_payout_total: '12',
  rake: { platform: '0', welfare: '0', thursday: '0' },
  balance: '14.5',
  game_balance: '0',
  settled_at: 1_787_450_010,
  idempotent_replay: false,
};
const FISHING_PERSISTENCE_MARKERS = [BATCH_ID, String(RESULT.settled_at)] as const;
const AVATAR_URL = 'https://cdn.discordapp.com/avatars/a/b.png?size=64';

type FishingFixtureState = {
  settlement_pending: Record<string, unknown> | null;
  unrevealed: Record<string, unknown> | null;
  has_more_unrevealed: boolean;
};

interface FishingFixture {
  state: FishingFixtureState;
  balance: string;
  starts: number;
  settlements: number;
  acks: number;
  settlePending: boolean;
  failACK: boolean;
  preserveAfterACK: boolean;
  ackDelayMS: number;
}

function emptyState(): FishingFixtureState {
  return { settlement_pending: null, unrevealed: null, has_more_unrevealed: false };
}

function fixtureWith(state: FishingFixtureState = emptyState()): FishingFixture {
  return {
    state,
    balance: '5000000',
    starts: 0,
    settlements: 0,
    acks: 0,
    settlePending: false,
    failACK: false,
    preserveAfterACK: false,
    ackDelayMS: 0,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify(body),
  };
}

async function installFishingRoutes(
  page: import('@playwright/test').Page,
  fixture: FishingFixture,
  settlement = RESULT,
) {
  // Keep the public avatar path exercised while satisfying the suite's
  // no-external-network boundary with one exact, synthetic image response.
  await page.route(AVATAR_URL, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="#789"/></svg>',
    }),
  );
  await page.route('**/api/games**', async (route) => {
    const request = route.request();
    const requestURL = new URL(request.url());
    if (requestURL.origin !== USER_ORIGIN) {
      await route.fallback();
      return;
    }
    if (requestURL.pathname === '/api/games' && request.method() === 'GET') {
      const snapshot = gamesSnapshotWire();
      snapshot.balance = fixture.balance;
      snapshot.fishing.bait_prices = { worm: '2.5', lure: '5', premium: '7.5' };
      await route.fulfill(jsonResponse(snapshot));
      return;
    }
    if (requestURL.pathname === '/api/games/fishing/state' && request.method() === 'GET') {
      if (fixture.settlePending && fixture.state.settlement_pending) {
        fixture.settlePending = false;
        fixture.settlements += 1;
        fixture.balance = settlement.balance;
        fixture.state = {
          settlement_pending: null,
          unrevealed: settlement,
          has_more_unrevealed: false,
        };
      }
      await route.fulfill(jsonResponse(fixture.state));
      return;
    }
    if (requestURL.pathname === '/api/games/fishing/leaderboard' && request.method() === 'GET') {
      const board = requestURL.searchParams.get('board');
      if (board !== 'single' && board !== 'recent_single' && board !== 'total') {
        await route.fallback();
        return;
      }
      if (board === 'total') {
        await route.fulfill(
          jsonResponse({
            board: 'total',
            window_start: 1_787_000_000,
            entries: [],
            me: null,
          }),
        );
      } else {
        await route.fulfill(
          jsonResponse({
            board,
            window_start: board === 'single' ? null : 1_787_000_000,
            entries: [
              {
                rank: '1',
                species_key: 'taimen',
                size_cm: 190,
                identity: { kind: 'anonymous' },
                is_me: false,
              },
              {
                rank: '2',
                species_key: 'koi',
                size_cm: 180,
                identity: {
                  kind: 'public',
                  display_name: 'Public angler',
                  avatar_url: AVATAR_URL,
                },
                is_me: false,
              },
              {
                rank: '3',
                species_key: 'koi',
                size_cm: 170,
                identity: {
                  kind: 'public',
                  display_name: 'No avatar angler',
                  avatar_url: null,
                },
                is_me: false,
              },
            ],
            me: null,
          }),
        );
      }
      return;
    }
    if (requestURL.pathname === '/api/games/fishing/batches' && request.method() === 'POST') {
      const body = request.postDataJSON() as {
        bait?: unknown;
        count?: unknown;
        expected_price?: unknown;
      };
      if (body.bait !== 'worm' || body.count !== 1 || body.expected_price !== '2.5') {
        await route.fulfill(
          jsonResponse(
            { error: { code: 'invalid_request', message: 'Unexpected test intent.' } },
            400,
          ),
        );
        return;
      }
      fixture.starts += 1;
      fixture.balance = '4999997.5';
      const pending = {
        batch_id: BATCH_ID,
        bait: 'worm',
        count: 1,
        entry_total: '2.5',
        rules_version: 1,
        payment: { general: '2.5', game: '0' },
        state: 'settlement_pending',
        next_attempt_at: 1_800_000_010,
        retry_exhausted: false,
      };
      fixture.state = {
        settlement_pending: pending,
        unrevealed: null,
        has_more_unrevealed: false,
      };
      await route.fulfill(jsonResponse(pending, 202));
      return;
    }
    if (
      requestURL.pathname === `/api/games/fishing/batches/${BATCH_ID}/ack` &&
      request.method() === 'POST'
    ) {
      fixture.acks += 1;
      if (fixture.ackDelayMS > 0) {
        await new Promise((resolve) => setTimeout(resolve, fixture.ackDelayMS));
      }
      if (fixture.failACK) {
        await route.fulfill(
          jsonResponse(
            { error: { code: 'temporarily_unavailable', message: 'Synthetic ACK failure.' } },
            503,
          ),
        );
        return;
      }
      if (!fixture.preserveAfterACK) fixture.state = emptyState();
      await route.fulfill({ status: 204, headers: { 'cache-control': 'no-store' } });
      return;
    }
    await route.fallback();
  });
}

async function installUserShell(
  page: import('@playwright/test').Page,
  language: 'en' | 'zh' = 'en',
  theme: 'light' | 'dark' = 'dark',
) {
  await page.addInitScript(
    ({ language, theme }) => {
      localStorage.setItem('nb.lang', language);
      localStorage.setItem('nb.theme', theme);
    },
    { language, theme },
  );
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'level4');
}

for (const width of [320, 390, 1440]) {
  test(`Fishing shows both batch prices before retrying a declined cast at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width < 500 ? 780 : 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const zh = width !== 320;
    await installUserShell(page, zh ? 'zh' : 'en', width === 390 ? 'light' : 'dark');
    const fixture = fixtureWith();
    await installFishingRoutes(page, fixture);
    const quotes: unknown[] = [];
    const keys: string[] = [];
    let offline = width === 320;
    await page.route('**/api/games', async (route) => {
      if (offline && quotes.length > 0) {
        await route.fulfill(jsonResponse({ error: { code: 'service_unavailable' } }, 503));
        return;
      }
      const next = gamesSnapshotWire();
      next.balance = fixture.balance;
      next.fishing.bait_prices = {
        worm: quotes.length ? '2500.001' : '2500',
        lure: '5000',
        premium: '7500',
      };
      await route.fulfill(jsonResponse(next));
    });
    await page.route('**/api/games/fishing/batches', async (route) => {
      quotes.push(route.request().postDataJSON());
      keys.push(route.request().headers()['idempotency-key']);
      if (quotes.length === 1) {
        await route.fulfill(jsonResponse({ error: { code: 'refresh_required' } }, 409));
        return;
      }
      const pending = {
        batch_id: BATCH_ID,
        bait: 'worm',
        count: 10,
        entry_total: '25000.01',
        rules_version: 2,
        payment: { general: '25000.01', game: '0' },
        state: 'settlement_pending',
        next_attempt_at: 1800000010,
        retry_exhausted: false,
      };
      fixture.state.settlement_pending = pending;
      await route.fulfill(jsonResponse(pending, 202));
    });
    const capture = async (state: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const dir = process.env.NONBIRI_FISHING_LAYOUT_EVIDENCE;
      if (!dir) return;
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: resolve(dir, `quote-${width}-${state}.png`) });
    };
    await page.goto(`${USER_ORIGIN}/games/fishing`);
    if (width === 320)
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '120%';
      });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const bait = page.locator('.fishing-choice-grid button');
    await clickControlEdge(bait.nth(1), 'bottom');
    await expect(bait.nth(1)).toHaveAttribute('aria-pressed', 'true');
    await clickControlEdge(bait.first(), 'bottom');
    await expect(bait.first()).toHaveAttribute('aria-pressed', 'true');
    await clickControlEdge(
      page.getByRole('button', { name: zh ? '十连收获' : 'Ten-catch batch' }),
      'bottom',
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const bar = page.locator('.game-actionbar');
    await expect(bar).toContainText('25,000');
    await clickControlEdge(
      bar.getByRole('button', { name: zh ? '开始垂钓' : 'Start fishing' }),
      'top',
    );
    if (offline) {
      const retry = bar.getByRole('button', { name: 'Refresh price' });
      await expect(retry).toBeInViewport();
      await expect(bar).toContainText('No charge.');
      await capture('retry');
      offline = false;
      await retry.click();
    }
    const review = page.getByRole('alertdialog');
    await expect(review).toContainText(zh ? '这次没有扣积分' : 'No credits were spent');
    await expect(review.locator('dd')).toHaveText([
      zh ? '25,000 积分' : '25,000 credits',
      zh ? '25,000.01 积分' : '25,000.01 credits',
    ]);
    const confirm = review.getByRole('button', { name: zh ? '按新价开钓' : 'Cast at this price' });
    await expect(confirm).toBeInViewport();
    await capture('review');
    expect(quotes).toEqual([{ bait: 'worm', count: 10, expected_price: '25000' }]);
    await page.keyboard.press('Escape');
    await expect(review).toHaveCount(0);
    await expect(bar).toContainText('25,000.01');
    await expect(bar.getByRole('button')).toBeFocused();
    const labelsFit = await page
      .locator('.fishing-choice-grid button')
      .evaluateAll((buttons) =>
        buttons.every((button) => button.scrollWidth <= button.clientWidth + 1),
      );
    expect(labelsFit).toBe(true);
    await capture('cancelled');
    await bar.getByRole('button', { name: zh ? '核对新价' : 'Review price' }).click();
    await confirm.click();
    await expect(page.locator('.fishing-pending')).toContainText('25,000.01');
    expect(quotes).toHaveLength(2);
    expect(quotes[1]).toEqual({ bait: 'worm', count: 10, expected_price: '25000.01' });
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
  });
}

for (const appearance of ['default', 'celestial'])
  for (const theme of ['light', 'dark'] as const)
    for (const width of [390, 1440])
      test(`Fishing balance remains reachable ${appearance} ${theme} ${width}`, async ({
        page,
      }) => {
        const guard = collectConsoleViolations(page);
        const height = width === 390 ? 844 : 900;
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await installUserShell(page, 'zh', theme);
        await page.route('**/api/appearance', (route) =>
          route.fulfill({
            json: { selected: appearance, unlocked: ['default', 'celestial'], updated_at: null },
          }),
        );
        await installFishingRoutes(page, fixtureWith());
        await page.goto(`${USER_ORIGIN}/games/fishing`);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(page.locator('html')).toHaveAttribute('data-appearance', appearance);
        const bar = page.locator('.game-actionbar');
        const start = bar.getByRole('button', { name: '开始垂钓', exact: true });
        const balance = page.locator('.nb-page-header .game-wallets > div').filter({
          has: page.getByText('通用积分', { exact: true }),
        });
        await expect(balance).toContainText('5,000,000');
        const evidence = process.env.NONBIRI_FISHING_LAYOUT_EVIDENCE;
        const capture = async (state: string) => {
          if (!evidence) return;
          mkdirSync(evidence, { recursive: true });
          await page.screenshot({
            path: resolve(evidence, `${appearance}-${theme}-${width}-${state}.png`),
          });
        };
        const initialStart = (await start.boundingBox())!;
        await capture('top');
        await balance.evaluate((element) => element.scrollIntoView({ block: 'end' }));
        await expect(balance).toBeInViewport();
        const balanceBox = (await balance.boundingBox())!;
        const barBox = (await bar.boundingBox())!;
        await capture('balance');
        expect(balanceBox.y + balanceBox.height).toBeLessThanOrEqual(barBox.y);
        if (width === 390) {
          expect(barBox.x).toBe(0);
          expect(barBox.width).toBe(width);
          expect(barBox.y + barBox.height).toBeCloseTo(height, 0);
          expect(initialStart.y).toBeGreaterThanOrEqual(0);
          expect(initialStart.y + initialStart.height).toBeLessThanOrEqual(height);
        }
        const count = page.locator('.fishing-count button').last();
        await count.focus();
        await expect(count).toBeFocused();
        const countBox = (await count.boundingBox())!;
        expect(countBox.y + countBox.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);
        await capture('focus');
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        await expect(page.locator('#game-rankings')).toBeInViewport();
        if (width === 390) {
          const scrolledBar = (await bar.boundingBox())!;
          expect(scrolledBar.y + scrolledBar.height).toBeCloseTo(height, 0);
        }
        await capture('bottom');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (appearance !== 'default') {
          if (width === 390) await page.getByRole('button', { name: '装扮', exact: true }).click();
          await page.getByRole('button', { name: '欣赏背景', exact: true }).click();
          const view = page.getByRole('dialog', { name: '欣赏背景', exact: true });
          await expect(view).toBeVisible();
          await expect(bar).not.toBeVisible();
          await view.getByRole('button', { name: '返回页面', exact: true }).click();
          if (width === 390) {
            await page
              .getByRole('dialog', { name: '装扮' })
              .getByRole('button', { name: '关闭', exact: true })
              .click();
          }
          await expect(bar).toBeVisible();
        }
        guard.assertNone();
      });

test('a privacy save survives a trip back to the fishing page', async ({ page }) => {
  const guard = collectConsoleViolations(page);
  await installUserShell(page);
  await installFishingRoutes(page, fixtureWith());
  const session = userSession('level4');
  session.user.game_profile_public = false;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  await page.route('**/api/{me,session}', async (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      expect(request.headers()['x-expected-user-id']).toBe(session.user.id);
      expect(request.postDataJSON()).toEqual({ game_profile_public: true });
      writes += 1;
      await ready;
      session.user.game_profile_public = true;
    }
    await route.fulfill(jsonResponse(session));
  });
  await page.goto(USER_ORIGIN + '/games/fishing');
  const link = page.getByRole('link', { name: 'Edit game privacy' });
  await link.click();
  const anonymity = page.getByRole('switch', { name: 'Hide my name and avatar' });
  await expect(anonymity).toBeChecked();
  await anonymity.locator('xpath=ancestor::label[1]').click();
  await expect.poll(() => writes).toBe(1);
  try {
    await page.goBack();
    await expect(link).toBeFocused();
    await page.goForward();
    await expect(anonymity).toBeDisabled();
    await expect(page.locator('#game-privacy')).toContainText('Saving your privacy setting');
  } finally {
    release();
  }
  await expect(anonymity).toBeEnabled();
  await expect(anonymity).not.toBeChecked();
  await page.reload();
  await expect(anonymity).not.toBeChecked();
  expect(writes).toBe(1);
  guard.assertNone();
});

test('a late privacy response cannot undo a newer choice in a second tab', async ({
  context,
  page,
}) => {
  const peer = await context.newPage();
  const session = userSession('level4');
  session.user.game_profile_public = false;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const choices: boolean[] = [];
  const control = (tab: typeof page) => tab.locator('#game-privacy').getByRole('switch');
  const toggle = (tab: typeof page) => control(tab).locator('xpath=ancestor::label[1]').click();
  for (const tab of [page, peer]) {
    await installUserShell(tab);
    await installFishingRoutes(tab, fixtureWith());
    await tab.route('**/api/{me,session}', async (route) => {
      const request = route.request();
      if (request.method() === 'PATCH') {
        const choice = request.postDataJSON().game_profile_public;
        choices.push(choice);
        session.user.game_profile_public = choice;
        const receipt = jsonResponse(session);
        if (choices.length === 1) await waiting;
        return route.fulfill(receipt);
      }
      return route.fulfill(jsonResponse(session));
    });
    await tab.goto(USER_ORIGIN + '/games#game-privacy');
    await expect(control(tab)).toBeChecked();
  }

  try {
    await toggle(page);
    await expect.poll(() => choices).toEqual([true]);
    await peer.reload();
    await expect(control(peer)).not.toBeChecked();
    await toggle(peer);
    await expect(control(peer)).toBeEnabled();
    await expect(control(peer)).toBeChecked();
    expect(choices).toEqual([true, false]);
  } finally {
    release();
  }
  await expect(control(page)).toBeEnabled();
  await expect(control(page)).toBeChecked();
  const status = page.locator('#game-privacy').getByRole('status');
  await expect(status).toContainText('The switch shows the current setting');
  await toggle(page);
  await expect(control(peer)).not.toBeChecked();
  await expect(status).toHaveCount(0);
  await expect(control(peer)).toBeEnabled();
  expect(choices).toEqual([true, false, true]);
});

for (const delivered of [true, false]) {
  test(`checking privacy after two lost responses preserves only an unresolved retry (delivered: ${delivered})`, async ({
    page,
  }) => {
    await installUserShell(page);
    await installFishingRoutes(page, fixtureWith());
    const session = userSession('level4');
    session.user.game_profile_public = false;
    let interruptRead = false;
    const operations: string[] = [];
    await page.route('**/api/{me,session}', async (route) => {
      const request = route.request();
      if (request.method() === 'PATCH') {
        const key = request.headers()['idempotency-key'];
        expect(key).toBeTruthy();
        operations.push(key);
        if (delivered || operations.length > 1)
          session.user.game_profile_public = request.postDataJSON().game_profile_public;
        if (operations.length === 1) {
          interruptRead = true;
          return route.abort('connectionreset');
        }
      } else if (interruptRead && new URL(request.url()).pathname === '/api/session') {
        interruptRead = false;
        return route.abort('connectionreset');
      }
      return route.fulfill(jsonResponse(session));
    });

    await page.goto(USER_ORIGIN + '/games#game-privacy');
    const area = page.locator('#game-privacy');
    const control = area.getByRole('switch');
    const toggle = () => control.locator('xpath=ancestor::label[1]').click();
    await expect(control).toBeChecked();
    await toggle();
    await area.getByRole('button', { name: 'Check current setting' }).click();
    await expect(control).toBeEnabled();
    await expect(control).toBeChecked({ checked: !delivered });
    expect(operations).toHaveLength(1);
    if (delivered) {
      await expect(area.getByRole('alert')).toHaveCount(0);
      await toggle();
      await expect(control).toBeEnabled();
      await expect(control).toBeChecked();
    }
    await toggle();
    await expect(control).toBeEnabled();
    await expect(control).not.toBeChecked();
    expect(operations).toHaveLength(delivered ? 3 : 2);
    expect(new Set(operations).size).toBe(delivered ? 3 : 1);
  });
}

test('fishing uses desktop space, fits mobile results, and retains the anonymity preference', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await installUserShell(page);
  await installFishingRoutes(page, fixtureWith());
  const session = userSession('level4');
  let writes = 0;
  await page.route('**/api/{me,session}', async (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      expect(new URL(request.url()).pathname).toBe('/api/me');
      expect(request.postDataJSON()).toEqual({ game_profile_public: true });
      expect(request.headers()['idempotency-key']).toBeTruthy();
      session.user.game_profile_public = true;
      writes += 1;
    }
    await route.fulfill(jsonResponse(session));
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`${USER_ORIGIN}/games/fishing`);
  await expect(
    page.getByRole('heading', { name: 'Longest in 30 days', exact: true }),
  ).toBeVisible();
  expect((await page.locator('.fishing-page').boundingBox())!.width).toBeGreaterThan(1500);
  const cost = await page.locator('.game-actionbar__cost .game-money').boundingBox();
  const start = await page.locator('.fishing-start').boundingBox();
  expect(start!.x - cost!.x - cost!.width).toBeGreaterThanOrEqual(8);
  for (const table of await page.locator('.fishing-table-wrap').all()) {
    expect(await table.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await expect(page.getByRole('link', { name: 'API access', exact: true })).toBeVisible();
  const anonymity = page.getByRole('switch', { name: 'Hide my name and avatar' });
  await expect(anonymity).toHaveCount(0);
  await page.getByRole('link', { name: 'Edit game privacy' }).click();
  await expect(page).toHaveURL(`${USER_ORIGIN}/games#game-privacy`);
  await expect(anonymity.locator('xpath=ancestor::label[1]')).toBeInViewport();
  await expect(anonymity).toBeChecked();
  await anonymity.locator('xpath=ancestor::label[1]').click();
  await expect.poll(() => writes).toBe(1);
  await expect(anonymity).not.toBeChecked();
  await expect(anonymity).toBeEnabled();
  await page.goBack();
  await expect(page.getByRole('link', { name: 'Edit game privacy' })).toBeFocused();
  await page.goForward();
  await expect(page.locator('#game-privacy')).toBeFocused();
  await expect(anonymity).not.toBeChecked();
  expect(writes).toBe(1);
  await page.reload();
  await expect(anonymity).not.toBeChecked();
  await page.goto(`${USER_ORIGIN}/games/fishing`);
  await expect(anonymity).toHaveCount(0);
  await page.screenshot({ path: '../tmp/usability-fishing-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const table of await page.locator('.fishing-table-wrap').all()) {
    expect(await table.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: '../tmp/usability-fishing-mobile.png', fullPage: true });
  guard.assertNone();
});

for (const language of ['en', 'zh'] as const) {
  test(`fishing keeps large settlement amounts, deductions and the catch caption readable in ${language}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await installUserShell(page, language);
    const unit = language === 'zh' ? '积分' : 'credits';
    const received = '1234567890123.588';
    const deducted = '123456789012.125';
    const gross = '1358024679135.713';
    const rake = { platform: deducted, welfare: '0', thursday: '0' };
    const result = {
      ...RESULT,
      payout_total: gross,
      net_payout_total: received,
      rake,
      outcomes: [
        {
          ...RESULT.outcomes[0],
          species_key: 'yellowcheek',
          reward: gross,
          net_reward: received,
          rake,
        },
      ],
    };
    await installFishingRoutes(
      page,
      fixtureWith({ settlement_pending: null, unrevealed: result, has_more_unrevealed: false }),
    );
    await page.goto(USER_ORIGIN + '/games/fishing');
    const settlement = page.locator('.fishing-result');
    const net = settlement.locator('.fishing-totals > div > dd > .game-money');
    await expect(net).toHaveText('1,234,567,890,123.588 ' + unit);
    const deductions = settlement.locator('section > .fishing-rake-details');
    await deductions.locator('summary').click();
    const fee = deductions.getByText('123,456,789,012.125 ' + unit, { exact: true });
    await expect(fee).toBeVisible();
    const stage = page.locator('.fishing-stage');
    const caption = stage.locator('figcaption');
    await expect(caption).toHaveText(language === 'zh' ? '鳡鱼' : 'Yellowcheek');
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      // The two wallets can wrap inside the value. Its parent shouldn't reserve
      // several more rows of blank space underneath them.
      const walletRows = settlement.locator('.fishing-totals .game-wallets');
      await expect(walletRows).toHaveCount(2);
      const gaps = await walletRows.evaluateAll((wallets) =>
        wallets.map(
          (wallet) =>
            wallet.parentElement!.getBoundingClientRect().bottom -
            wallet.getBoundingClientRect().bottom,
        ),
      );
      expect(Math.max(...gaps)).toBeLessThan(16);
      for (const value of [net, fee]) {
        const geometry = await value.evaluate((el) => {
          const row = el.closest('dd')!.parentElement!;
          const label = row.querySelector('dt')!.getBoundingClientRect();
          const box = row.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(el);
          const lines = Array.from(range.getClientRects());
          return {
            contained: lines.every(
              (line) => line.left >= box.left - 1 && line.right <= box.right + 1,
            ),
            besideLabel: lines[0].left >= label.right && lines[0].top < label.bottom,
          };
        });
        expect(geometry.contained).toBe(true);
        if (width === 1440) expect(geometry.besideLabel).toBe(true);
      }
      const labelBox = await caption.boundingBox();
      const sceneBox = await stage.boundingBox();
      expect(labelBox!.x).toBeGreaterThanOrEqual(sceneBox!.x);
      expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(sceneBox!.x + sceneBox!.width);
      expect(
        await caption.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length;
        }),
      ).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  });
}

const ART_FISH_SPECS: Readonly<Record<string, { readonly tier: string; readonly size: number }>> = {
  whitebait: { tier: 'small', size: 10 },
  gudgeon: { tier: 'small', size: 11 },
  horse_mouth: { tier: 'small', size: 12 },
  smelt: { tier: 'small', size: 13 },
  loach: { tier: 'small', size: 14 },
  crucian: { tier: 'regular', size: 20 },
  tilapia: { tier: 'regular', size: 21 },
  yellow_catfish: { tier: 'regular', size: 22 },
  ayu: { tier: 'regular', size: 23 },
  stream_carp: { tier: 'regular', size: 24 },
  common_carp: { tier: 'big', size: 40 },
  snakehead: { tier: 'big', size: 41 },
  catfish: { tier: 'big', size: 42 },
  mandarin_fish: { tier: 'big', size: 43 },
  rainbow_trout: { tier: 'big', size: 44 },
  grass_carp: { tier: 'giant', size: 80 },
  silver_carp: { tier: 'giant', size: 81 },
  bighead_carp: { tier: 'giant', size: 82 },
  black_carp: { tier: 'giant', size: 83 },
  japanese_eel: { tier: 'giant', size: 84 },
  yellowcheek: { tier: 'legend', size: 120 },
  taimen: { tier: 'legend', size: 121 },
  koi: { tier: 'legend', size: 122 },
};

const ARTWORK_OUTCOMES = [...fishArtwork, ...junkArtwork, ...treasureArtwork].map((art) => {
  const spec = art.kind === 'fish' ? ART_FISH_SPECS[art.key] : { tier: art.kind, size: 0 };
  if (!spec) throw new Error(`Missing frozen fish fixture for ${art.key}`);
  return {
    species_key: art.key,
    tier: spec.tier,
    size_cm: spec.size,
    reward: '0',
    net_reward: '0',
    rake: { platform: '0', welfare: '0', thursday: '0' },
  };
});

for (const language of ['en', 'zh'] as const) {
  test(`the ${language} fishing receipt keeps its sign and amount together at large text sizes`, async ({
    page,
  }) => {
    await page.clock.install();
    await installUserShell(page, language);
    const fixture = fixtureWith();
    const amount = '10000.125';
    await installFishingRoutes(page, fixture, {
      ...RESULT,
      balance: '5009997.625',
      payout_total: amount,
      net_payout_total: amount,
      outcomes: [{ ...RESULT.outcomes[0]!, reward: amount, net_reward: amount }],
    });
    await page.goto(USER_ORIGIN + '/games/fishing');
    await page
      .getByRole('button', { name: language === 'zh' ? '开始垂钓' : 'Start fishing', exact: true })
      .click();
    await expect(page.locator('[data-phase="pending"]')).toBeVisible();
    await withEnlargedView(page, 320, 'text', async () => {
      fixture.settlePending = true;
      await page.clock.fastForward(2300);
      const notice = page.locator('.nb-toast--success');
      const value = notice.locator('.credit-number');
      await expect(notice).toContainText('+10,000.125');
      await expect(notice).toBeInViewport({ ratio: 1 });
      await expectWholeWords(notice, '通用积分|[A-Za-z]{3,}');
      const rows = await value.evaluate((number) => {
        const range = document.createRange();
        range.selectNodeContents(number);
        return new Set(
          Array.from(range.getClientRects())
            .filter((rect) => rect.width > 0)
            .map((rect) => Math.round(rect.top)),
        ).size;
      });
      expect(rows).toBe(1);
      const close = notice.getByRole('button');
      await close.focus();
      await page.clock.fastForward(1200);
      await expect.poll(() => fixture.acks).toBe(1);
      await clickControlEdge(close, 'bottom');
      await expect(notice).toHaveCount(0);
      expect(fixture.starts).toBe(1);
      expect(fixture.settlements).toBe(1);
    });
  });
}

test('Fishing pending survives reload, settles from authority, auto-ACKs, and permits a new batch', async ({
  context,
  page,
}) => {
  const consoleGuard = collectConsoleViolations(page);
  await installURLPersistenceObserver(context, FISHING_PERSISTENCE_MARKERS);
  await installUserShell(page);
  const fixture = fixtureWith();
  fixture.ackDelayMS = 750;
  await installFishingRoutes(page, fixture);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(`${USER_ORIGIN}/games/fishing`);

  await expect(page.getByRole('heading', { name: 'Pond fishing' })).toBeVisible();
  await page.getByRole('button', { name: 'Start fishing' }).click();
  await expect(page.locator('[data-phase="pending"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'The float’s bobbing…' })).toBeVisible();
  expect(fixture.starts).toBe(1);
  expect(await page.locator('.fishing-result').count()).toBe(0);

  fixture.settlePending = true;
  await page.reload();
  await expect(page.locator('.fishing-result [data-batch-id]')).toHaveAttribute(
    'data-batch-id',
    BATCH_ID,
  );
  await expect(page.getByRole('heading', { name: 'Total catch', exact: true })).toBeVisible();
  await expect(page.locator('.fishing-result .fishing-art')).toHaveAttribute('data-art-key', 'koi');
  await expect(page.locator('.fishing-result')).toContainText('14.5');
  expect(fixture.settlements).toBe(1);

  await expect.poll(() => fixture.acks).toBe(1);
  await expect(page.getByRole('heading', { name: 'Total catch', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start fishing' })).toBeEnabled();
  await page.getByRole('button', { name: 'Start fishing' }).click();
  expect(fixture.starts).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await assertNoSensitiveBrowserPersistence(page, FISHING_PERSISTENCE_MARKERS);
  consoleGuard.assertNone();
});

test('Fishing renders every frozen outcome with non-zero local artwork on the real games route', async ({
  page,
}) => {
  const consoleGuard = collectConsoleViolations(page);
  await installUserShell(page);
  // Exercise the real result queue using only valid ten-catch and single batches.
  expect(ARTWORK_OUTCOMES).toHaveLength(34);
  const batches = [];
  for (let index = 0; index < ARTWORK_OUTCOMES.length;) {
    const count = ARTWORK_OUTCOMES.length - index >= 10 ? 10 : 1;
    const total = count === 10 ? '25' : '2.5';
    batches.push({
      ...RESULT,
      batch_id: `fb_${Buffer.alloc(16, index).toString('base64url')}`,
      count,
      entry_total: total,
      payment: { general: total, game: '0' },
      outcomes: ARTWORK_OUTCOMES.slice(index, index + count).map((outcome, ordinal) => ({
        ...outcome,
        ordinal,
      })),
      payout_total: '0',
      net_payout_total: '0',
    });
    index += count;
  }

  const fixture = fixtureWith();
  await installFishingRoutes(page, fixture);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Hold each automatic ACK until the assertions finish, even on a busy runner.
  const acknowledgements: import('@playwright/test').Route[] = [];
  await page.route('**/api/games/fishing/batches/*/ack', (route) => {
    acknowledgements.push(route);
  });
  fixture.state.unrevealed = batches[0];
  fixture.state.has_more_unrevealed = true;
  await page.goto(`${USER_ORIGIN}/games/fishing`);
  await expect(page.getByRole('heading', { name: 'Pond fishing' })).toBeVisible();
  for (const [index, batch] of batches.entries()) {
    const panel = page.locator('.fishing-result [data-batch-id]');
    await expect(panel).toHaveAttribute('data-batch-id', batch.batch_id);
    const drawings = panel.locator('.fishing-art');
    await expect(drawings).toHaveCount(batch.count);
    await drawings.last().scrollIntoViewIfNeeded();
    const rendered = await drawings.evaluateAll(async (elements) => {
      const images = elements.map((item) => item.querySelector('img'));
      await Promise.all(images.map((image) => image?.decode()));
      return elements.map((element, i) => {
        const { width, height } = element.getBoundingClientRect();
        const image = images[i];
        return {
          key: element.getAttribute('data-art-key'),
          visibleSize: width > 0 && height > 0,
          localImage:
            !!image && image.naturalWidth > 0 && new URL(image.src).origin === location.origin,
          hidden: Array.from(element.querySelectorAll('svg'), (svg) =>
            svg.getAttribute('aria-hidden'),
          ),
          references: element.querySelectorAll('svg image, svg use').length,
        };
      });
    });
    expect(rendered).toEqual(
      batch.outcomes.map(({ species_key }) => ({
        key: species_key,
        visibleSize: true,
        localImage: true,
        hidden: ['true'],
        references: 0,
      })),
    );
    await expect.poll(() => acknowledgements.length).toBe(index + 1);
    const ack = acknowledgements[index];
    expect(ack.request().method()).toBe('POST');
    expect(ack.request().url()).toBe(
      `${USER_ORIGIN}/api/games/fishing/batches/${batch.batch_id}/ack`,
    );
    fixture.state.unrevealed = batches[index + 1] ?? null;
    fixture.state.has_more_unrevealed = index + 2 < batches.length;
    await ack.fulfill({ status: 204 });
  }
  consoleGuard.assertNone();
});

test('Fishing recovery is identical across a second page and leaderboard identity stays closed', async ({
  browser,
  context,
  page,
}) => {
  await installURLPersistenceObserver(context, FISHING_PERSISTENCE_MARKERS);
  const fixture = fixtureWith({
    settlement_pending: null,
    unrevealed: RESULT,
    has_more_unrevealed: false,
  });
  fixture.balance = RESULT.balance;
  fixture.failACK = true;
  await installUserShell(page);
  await installFishingRoutes(page, fixture);
  await page.goto(`${USER_ORIGIN}/games/fishing`);
  await expect(page.getByRole('heading', { name: 'Total catch', exact: true })).toBeVisible();
  const firstResult = page.locator('.fishing-result [data-batch-id]');
  await expect(firstResult).toHaveAttribute('data-batch-id', BATCH_ID);
  await expect(page.locator('.fishing-result .fishing-art')).toHaveAttribute('data-art-key', 'koi');
  await expect(page.getByText('Anonymous angler').first()).toBeVisible();
  await expect(page.getByText('Public angler')).toBeVisible();
  await expect(page.getByText('No avatar angler')).toBeVisible();
  const avatar = page.locator('.fishing-board img');
  await expect(avatar).toHaveCount(1);
  await expect(avatar).toHaveAttribute('src', AVATAR_URL);
  await expect(avatar).toHaveAttribute('alt', '');
  await expect
    .poll(() => avatar.evaluate((node) => (node as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);

  const secondContext = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await installLoopbackNetworkBoundary(secondContext);
    const secondPage = await secondContext.newPage();
    await installUserShell(secondPage);
    await installFishingRoutes(secondPage, fixture);
    await secondPage.goto(`${USER_ORIGIN}/games/fishing`);
    await expect(
      secondPage.getByRole('heading', { name: 'Total catch', exact: true }),
    ).toBeVisible();
    await expect(secondPage.locator('.fishing-result [data-batch-id]')).toHaveAttribute(
      'data-batch-id',
      BATCH_ID,
    );
    await expect(secondPage.locator('.fishing-result .fishing-art')).toHaveAttribute(
      'data-art-key',
      'koi',
    );
    await expect(secondPage.getByRole('button', { name: 'Save progress again' })).toBeVisible();
    fixture.failACK = false;
    await secondPage.getByRole('button', { name: 'Save progress again' }).click();
    await expect(
      secondPage.getByRole('heading', { name: 'Total catch', exact: true }),
    ).toBeVisible();
    await secondPage.close();
  } finally {
    await secondContext.close();
  }

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Total catch', exact: true })).toHaveCount(0);
  await assertNoSensitiveBrowserPersistence(page, FISHING_PERSISTENCE_MARKERS);
});

test('Fishing remains keyboard usable in Chinese at 390px, 200% zoom, both themes, and reduced motion', async ({
  context,
  page,
}) => {
  const consoleGuard = collectConsoleViolations(page);
  await installURLPersistenceObserver(context, FISHING_PERSISTENCE_MARKERS);
  await useNarrowReducedMotion(page);
  await installUserShell(page, 'zh');
  const fixture = fixtureWith();
  await installFishingRoutes(page, fixture);
  await page.goto(`${USER_ORIGIN}/games/fishing`);
  await expect(page.getByRole('heading', { name: '池塘垂钓' })).toBeVisible();
  await expect(page.getByRole('button', { name: /高级鱼饵/ })).toBeVisible();
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(
    true,
  );
  await page.evaluate(() => window.scrollTo(0, 600));
  const scrollBeforeMenu = await page.evaluate(() => window.scrollY);
  expect(scrollBeforeMenu).toBeGreaterThan(100);
  await page.getByRole('button', { name: '打开导航' }).click();
  const closeNavigation = page
    .getByRole('dialog')
    .getByRole('button', { name: '关闭导航', exact: true });
  await expect(closeNavigation).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(scrollBeforeMenu, 0);
  const drawer = page.locator('.nb-user-header__nav');
  const drawerBox = await drawer.boundingBox();
  await page.screenshot({ path: '../tmp/usability-mobile-drawer.png' });
  expect(drawerBox!.height).toBeGreaterThan(500);
  expect(drawerBox!.y + drawerBox!.height).toBeCloseTo((await page.viewportSize())!.height, 0);
  expect(await drawer.evaluate((node) => getComputedStyle(node).backgroundColor)).not.toBe(
    'rgba(0, 0, 0, 0)',
  );
  await expect(page.getByRole('link', { name: 'API 接入', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe('hidden');
  await page.keyboard.press('Escape');
  await expect(drawer).not.toBeVisible();
  expect(await page.evaluate(() => document.documentElement.style.overflow)).not.toBe('hidden');
  expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(scrollBeforeMenu, 0);

  await page.getByRole('button', { name: /^账号操作/ }).click();
  const account = page.getByRole('dialog', { name: '账号操作' });
  await expect(account.getByRole('link', { name: '账号', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(account).not.toBeVisible();
  await page.getByRole('button', { name: '装扮', exact: true }).click();
  const appearance = page.getByRole('dialog', { name: '装扮', exact: true });
  const theme = appearance.getByRole('combobox', { name: '主题' });
  await theme.selectOption('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await theme.selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('Escape');
  await expect(appearance).not.toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(scrollBeforeMenu, 0);
  await page.getByRole('button', { name: '打开导航' }).click();
  await expect(page.getByRole('link', { name: '首页', exact: true })).toBeInViewport();
  await closeNavigation.click();
  await expect(drawer).not.toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(scrollBeforeMenu, 0);
  const start = page.getByRole('button', { name: '开始垂钓' });
  for (const [width, font, zoom] of [
    [320, 32, 1],
    [390, 16, 2],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(
      ([font, zoom]) => {
        document.documentElement.style.fontSize = font + 'px';
        document.documentElement.style.zoom = String(zoom);
        scrollTo(0, 0);
      },
      [font, zoom],
    );
    await expect(page.locator('html')).toHaveCSS('zoom', String(zoom));
    await expect
      .poll(() =>
        page.evaluate(() => {
          const root = document.documentElement;
          const bar = document.querySelector<HTMLElement>('.game-actionbar')!;
          const reserved = parseFloat(
            getComputedStyle(root).getPropertyValue('--game-actionbar-h'),
          );
          return Math.abs(bar.offsetHeight - reserved);
        }),
      )
      .toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    const tools = page.locator('.game-toolbar__button');
    await expect(tools.last()).toBeInViewport({ ratio: 1 });
    const sound = page.locator('.game-toolbar .nb-more button').first();
    await sound.click();
    const options = page.locator('.nb-more__popover');
    await expect(options).toBeInViewport({ ratio: 1 });
    await expect(options.getByRole('menuitemcheckbox').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sound).toBeFocused();
    await page.evaluate(() => scrollTo(0, 0));
    await expect(start).toBeInViewport({ ratio: 1 });
    expect(
      await start.evaluate((el) => {
        const text = document.createRange();
        text.selectNodeContents(el);
        return text.getClientRects().length;
      }),
    ).toBe(1);
  }
  await tabTo(page, start);
  await expect(start).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => fixture.starts).toBe(1);
  await expect(page.getByRole('heading', { name: '浮漂动了…' })).toBeVisible();
  consoleGuard.assertNone();
});

for (const theme of ['light', 'dark'] as const)
  for (const width of [390, 1440]) {
    test(`Pond gifts, single and batch return recovery and boards ${theme} ${width}`, async ({
      page,
    }) => {
      const faults: string[] = [];
      page.on('pageerror', (error) => faults.push(error.message));
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await installUserShell(page, 'zh', theme);
      const session = userSession('level4');
      session.user.game_profile_public = true;
      await page.route('**/api/session', (route) => route.fulfill(jsonResponse(session)));
      const donor = '快乐的池塘朋友'.repeat(16);
      const outcomes = Array.from({ length: 10 }, (_, ordinal) => ({
        ordinal,
        species_key: 'branch',
        tier: 'junk',
        size_cm: 0,
        reward: '0',
        net_reward: '0',
        rake: { platform: '0', welfare: '0', thursday: '0' },
        ...([0, 1, 4, 5].includes(ordinal)
          ? { pond: { return_state: 'available', gift: null } }
          : {}),
        ...(ordinal === 0 ? { species_key: 'boot' } : {}),
        ...([1, 5].includes(ordinal) ? { species_key: 'fry' } : {}),
        ...(ordinal === 2
          ? {
              species_key: 'old_tire',
              pond: {
                return_state: 'gift',
                gift: { kind: 'public', display_name: donor, avatar_url: AVATAR_URL },
              },
            }
          : {}),
      }));
      const result = {
        ...RESULT,
        count: 10,
        entry_total: '25',
        payment: { general: '25', game: '0' },
        outcomes,
        payout_total: '0',
        net_payout_total: '0',
      };
      const fixture = fixtureWith({
        settlement_pending: null,
        unrevealed: result,
        has_more_unrevealed: false,
      });
      fixture.preserveAfterACK = true;
      await installFishingRoutes(page, fixture);
      let returns = 0;
      const resources: string[] = [];
      await page.route('**/api/games/fishing/batches/*/outcomes/*/return', async (route) => {
        const request = route.request();
        expect(request.method()).toBe('POST');
        expect(request.postData()).toBeNull();
        expect(request.headers()['idempotency-key']).toBeUndefined();
        resources.push(new URL(request.url()).pathname);
        const ordinal = Number(resources.at(-1)!.split('/').at(-2));
        returns += 1;
        if (returns === 1) {
          await route.abort('failed');
          return;
        }
        const state = ordinal === 1 ? 'released' : 'returned';
        Object.assign(outcomes[ordinal], { pond: { return_state: state, gift: null } });
        await route.fulfill(
          jsonResponse({
            batch_id: BATCH_ID,
            ordinal,
            return_state: state,
            returned_at: 1_800_000_000,
          }),
        );
      });
      let batchReturns = 0;
      await page.route(`**/api/games/fishing/batches/${BATCH_ID}/return`, async (route) => {
        const request = route.request();
        expect(request.method()).toBe('POST');
        expect(request.postData()).toBeNull();
        expect(request.headers()['idempotency-key']).toBeUndefined();
        batchReturns += 1;
        if (batchReturns === 1) {
          await route.abort('failed');
          return;
        }
        const receipts = [0, 1, 4, 5].map((ordinal) => {
          const state = ordinal === 1 || ordinal === 5 ? 'released' : 'returned';
          Object.assign(outcomes[ordinal], { pond: { return_state: state, gift: null } });
          return {
            batch_id: BATCH_ID,
            ordinal,
            return_state: state,
            returned_at: ordinal < 2 ? 1_800_000_000 : 1_800_000_001,
          };
        });
        await route.fulfill(jsonResponse({ batch_id: BATCH_ID, receipts }));
      });
      const boardRequests: string[] = [];
      await page.route('**/api/games/fishing/pond/leaderboard?*', async (route) => {
        const url = new URL(route.request().url());
        const board = url.searchParams.get('board')!;
        const period = url.searchParams.get('period')!;
        boardRequests.push(board + ':' + period);
        await route.fulfill(
          jsonResponse({
            board,
            period,
            window_start: period === 'all' ? null : 1_700_000_000,
            entries:
              period === '30d'
                ? []
                : [
                    {
                      rank: '1',
                      item_count: '12000',
                      identity: { kind: 'public', display_name: donor, avatar_url: AVATAR_URL },
                      is_me: false,
                    },
                  ],
            me:
              period === '30d'
                ? null
                : { rank: '21', item_count: '2', identity: { kind: 'anonymous' }, is_me: true },
          }),
        );
      });
      const capture = async (name: string) => {
        const directory = process.env.NONBIRI_POND_LAYOUT_EVIDENCE;
        if (!directory) return;
        mkdirSync(directory, { recursive: true });
        await page.screenshot({ path: resolve(directory, `${theme}-${width}-${name}.png`) });
      };
      await page.goto(`${USER_ORIGIN}/games/fishing`);
      const caught = page.locator('.fishing-outcome');
      await expect(caught).toHaveCount(10);
      await expect(
        page.getByText(/投回时的 Discord 昵称和头像.*开启匿名也不会隐藏这份署名/),
      ).toBeVisible();
      const gift = caught.filter({ has: page.locator('[data-art-key="old_tire"]') });
      await expect(gift).toContainText(donor);
      await expect(gift).toContainText('来自');
      await expect(gift).toContainText('净到账 0 通用积分');
      await expect(gift.locator('img[src="' + AVATAR_URL + '"]')).toBeVisible();
      await expect(gift.getByRole('button', { name: '投回池塘', exact: true })).toHaveCount(0);
      await expect(gift).not.toContainText('原本');
      await gift.scrollIntoViewIfNeeded();
      await capture('gift');
      const batchAction = page.locator('.fishing-pond-batch-return');
      await expect(
        batchAction.getByRole('button', { name: '全部投回／放生（4 件）' }),
      ).toBeEnabled();
      await batchAction.scrollIntoViewIfNeeded();
      await capture('batch-mixed');
      if (width === 390) {
        await withEnlargedView(page, 320, 'both', async () => {
          const actions = page.locator('.fishing-pond-return button');
          await expectWholeWords(actions, '投回|放生|池塘');
          const buttons = await actions.evaluateAll((items) =>
            items.map((item) => {
              const r = item.getBoundingClientRect();
              const frame = item.parentElement!.getBoundingClientRect();
              return (
                r.left >= frame.left - 1 &&
                r.right <= frame.right + 1 &&
                r.height <= innerHeight &&
                item.scrollWidth <= item.clientWidth + 1
              );
            }),
          );
          expect(buttons).toEqual([true, true, true, true, true]);
          const detail = caught.first().locator('.fishing-rake-details');
          await detail.locator('summary').click();
          await expect(detail.locator('dl')).toBeVisible();
          await expect(detail.locator('dd')).toHaveCount(4);
          await detail.locator('summary').press('Space');
          await expect(detail.locator('dl')).not.toBeVisible();
          const table = page.locator('.fishing-table-wrap');
          await expect(table.locator('tbody tr')).toHaveCount(3);
          const outside = await page.locator('.fishing-page').evaluate((page) => {
            const entries = page.querySelectorAll(
              '.fishing-outcome, .fishing-outcome__meta, .fishing-rake-details, .fishing-table-wrap, .fishing-table-wrap td, .public-game-identity, .public-game-identity__name',
            );
            return Array.from(entries)
              .filter(
                (item) =>
                  item.scrollWidth > item.clientWidth + 1 ||
                  item.getBoundingClientRect().right > innerWidth + 1,
              )
              .map((item) => item.className || item.tagName);
          });
          expect(outside).toEqual([]);
          expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(
            0,
          );
        });
      }
      const junk = page.locator('.fishing-outcome[data-ordinal="0"]');
      await junk.getByRole('button', { name: '投回池塘', exact: true }).click();
      await expect(junk.getByRole('alert')).toContainText('还没查到结果');
      await junk.scrollIntoViewIfNeeded();
      await capture('retry');
      await junk.getByRole('button', { name: '重试这件收获' }).click();
      await expect(junk).toContainText('已投回池塘');
      expect(resources[0]).toBe(resources[1]);
      const fry = page.locator('.fishing-outcome[data-ordinal="1"]');
      await fry.getByRole('button', { name: '放生', exact: true }).click();
      await expect(fry).toContainText('已放生');
      await batchAction.getByRole('button', { name: '全部投回／放生（2 件）' }).click();
      await expect(batchAction.getByRole('alert')).toContainText('还没查到这批收获的结果');
      await expect(
        page.locator('.fishing-outcome[data-ordinal="4"]').getByRole('button'),
      ).toBeEnabled();
      await batchAction.scrollIntoViewIfNeeded();
      await capture('batch-retry');
      await batchAction.getByRole('button', { name: '重试这批收获' }).click();
      await expect(batchAction).toHaveCount(0);
      await expect(page.locator('.fishing-outcome[data-ordinal="4"]')).toContainText('已投回池塘');
      await expect(page.locator('.fishing-outcome[data-ordinal="5"]')).toContainText('已放生');
      expect(batchReturns).toBe(2);
      expect(resources).toHaveLength(3);
      expect(boardRequests).toEqual([]);
      await page.getByRole('tab', { name: '环保榜', exact: true }).click();
      const board = page.locator('.fishing-pond-board');
      await expect(board.getByRole('radio', { name: '过去 7 天' })).toBeChecked();
      await expect(board).toContainText('匿名垂钓者');
      expect(boardRequests).toEqual(['cleanup:7d']);
      await board.scrollIntoViewIfNeeded();
      await capture('board');
      await board.getByRole('radiogroup').getByText('过去 30 天', { exact: true }).click();
      await expect(board).toContainText('还没有记录');
      await capture('empty');
      await board.getByRole('radiogroup').getByText('历史', { exact: true }).click();
      await expect(board).toContainText(donor);
      await page.getByRole('tab', { name: '馈赠榜', exact: true }).click();
      await expect(board.getByRole('radio', { name: '过去 7 天' })).toBeChecked();
      await expect(board).toContainText(donor);
      expect(boardRequests).toEqual(['cleanup:7d', 'cleanup:30d', 'cleanup:all', 'gifts:7d']);
      for (const table of await page.locator('.nb-table-wrap').all())
        expect(await table.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      session.user.game_profile_public = false;
      Object.assign(outcomes[3], { pond: { return_state: 'available', gift: null } });
      fixture.preserveAfterACK = false;
      await page.reload();
      await expect(page.locator('.fishing-gift-source')).toContainText(donor);
      await expect(page.getByRole('button', { name: '投回池塘', exact: true })).toBeDisabled();
      await page.locator('.fishing-outcome[data-ordinal="3"]').scrollIntoViewIfNeeded();
      await capture('anonymous');
      await expect.poll(() => fixture.state.unrevealed).toBeNull();
      await expect(page.getByRole('button', { name: '放生', exact: true })).toHaveCount(0);
      let privacyWrites = 0;
      await page.route('**/api/me', async (route) => {
        if (route.request().method() === 'PATCH') {
          privacyWrites += 1;
          expect(route.request().postDataJSON()).toEqual({ game_profile_public: true });
          if (privacyWrites === 1) {
            await route.fulfill(
              jsonResponse(
                { error: { code: 'invalid_request', message: 'Synthetic retryable profile save' } },
                400,
              ),
            );
            return;
          }
          session.user.game_profile_public = true;
        }
        await route.fulfill(jsonResponse(session));
      });
      const privacy = page.locator('.fishing-pond-disclosure');
      const anonymity = privacy.getByRole('switch', { name: '在排行榜中匿名' });
      await expect(anonymity).toBeChecked();
      await privacy.evaluate((node) => node.scrollIntoView({ block: 'center' }));
      await capture('privacy');
      expect(await privacy.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await anonymity.locator('xpath=ancestor::label[1]').click();
      await expect(privacy.getByRole('alert')).toContainText('请核对请求字段后重试。');
      await expect(anonymity).toBeChecked();
      await expect(page.getByRole('button', { name: '投回池塘', exact: true })).toBeDisabled();
      await anonymity.locator('xpath=ancestor::label[1]').click();
      await expect(page.getByRole('button', { name: '投回池塘', exact: true })).toBeEnabled();
      await expect(
        page.getByText(/投回时的 Discord 昵称和头像.*开启匿名也不会隐藏这份署名/),
      ).toHaveCount(1);
      await expect(page).toHaveURL(`${USER_ORIGIN}/games/fishing`);
      await expect(page.locator('[data-batch-id]')).toHaveAttribute('data-batch-id', BATCH_ID);
      await page.getByRole('button', { name: '投回池塘', exact: true }).click();
      await expect(page.locator('.fishing-outcome[data-ordinal="3"]')).toContainText('已投回池塘');
      expect(privacyWrites).toBe(2);
      expect(faults).toEqual([]);
    });
  }
