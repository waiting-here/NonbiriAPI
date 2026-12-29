import { expect, test, type Locator } from './test';
import { expectWholeWords, withEnlargedView } from '../controls';
import { mockPublicConfig, mockRoleSession, collectConsoleViolations } from './support';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import { blackjackWire } from '../../src/user/games/blackjack/testFixtures';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';

async function checkTableEdges(board: Locator) {
  await expect(board.locator('.bj-seat').first()).toBeVisible();
  const failures = await board.evaluate((el) => {
    const outside: string[] = [];
    const frame = el.getBoundingClientRect();
    if (el.scrollWidth > el.clientWidth + 1 || frame.left < -1 || frame.right > innerWidth + 1)
      outside.push('board');
    for (const region of el.querySelectorAll('.bj-seat, .bj-mine, .bj-dealer, .bj-controls')) {
      const box = region.getBoundingClientRect();
      for (const item of region.querySelectorAll(
        '.public-game-identity, .bj-hand-score, .bj-card, .bj-seat-stake, button',
      )) {
        const r = item.getBoundingClientRect();
        if (
          r.left < box.left - 1 ||
          r.right > box.right + 1 ||
          item.scrollWidth > item.clientWidth + 1
        )
          outside.push(item.className);
      }
      for (const card of region.querySelectorAll('.bj-card:not(.bj-card--back)')) {
        const face = card.getBoundingClientRect();
        const parts = Array.from(card.children).filter(
          (part) => part.getBoundingClientRect().width > 0,
        );
        const label = parts.map((part) => part.textContent).join('');
        if (!/[A2-9JQK]|10/.test(label) || !/[♠♥♣♦]/.test(label))
          outside.push('missing rank or suit');
        for (const [i, part] of parts.entries()) {
          const a = part.getBoundingClientRect();
          if (
            a.left < face.left - 1 ||
            a.right > face.right + 1 ||
            a.top < face.top - 1 ||
            a.bottom > face.bottom + 1
          )
            outside.push('mark outside card');
          for (const other of parts.slice(i + 1)) {
            const b = other.getBoundingClientRect();
            if (
              Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
            )
              outside.push('overlapping rank and suit');
          }
        }
      }
      for (const mark of region.querySelectorAll(
        '.bid-reward__corner:not(.bid-reward__corner--bottom)',
      )) {
        const next = mark.closest('.bj-card')?.nextElementSibling;
        if (!next) continue;
        const a = mark.getBoundingClientRect(),
          b = next.getBoundingClientRect();
        if (a.right > b.left + 1 && a.bottom > b.top + 1) outside.push('covered rank');
      }
    }
    return outside;
  });
  expect(failures).toEqual([]);
}

test('Blackjack retries the current history page and returns to the selected game', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.setViewportSize({ width: 390, height: 840 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  const table = blackjackWire('result', 4).table;
  const hand = table.fact.cards!.seats[3].hands[0];
  hand.cards = [3, 2, 2, 3, 2, 2, 5].map((rank, index) => ({ rank, suit: index % 4 }));
  hand.total.value = 19;
  const ownHand = table.fact.cards!.seats[4].hands[0];
  ownHand.cards[0].rank = 10;
  ownHand.total.value = 18;
  Object.assign(table.fact.settlements[4].hands[0], {
    platform_milli: '101125',
    welfare_milli: '101125',
    thursday_milli: '101125',
    net_milli: '9696625',
  });
  const items = Array.from({ length: 31 }, (_, i) => ({
    id: 'bjt_' + ('row' + i).padEnd(22, 'A'),
    started_at: table.started_at - 60 * i,
    terminal_at: table.terminal_at! - 60 * i,
    phase: 'result',
    reason: 'completed',
    seat: 4,
    stake: '5000',
    total_stake: '5000',
    net: '9696.625',
    payment: { general: '2000', game: '3000' },
  }));
  const endpoint = '/api/games/blackjack/history';
  const selected = items[29];
  const second = 'cGFnZTI';
  let retry = true;
  await page.route('**/api/games**', async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    expect(route.request().method()).toBe('GET');
    if (path === '/api/games') return route.fulfill({ json: gamesSnapshotWire() });
    if (path.endsWith('/state')) return route.fulfill({ json: blackjackWire('seating', null) });
    if (path.includes('/randomness/')) return route.fulfill({ json: { proof: null } });
    if (path === endpoint + '/' + selected.id)
      return route.fulfill({
        json: {
          summary: selected,
          table: {
            ...table,
            id: selected.id,
            started_at: selected.started_at,
            terminal_at: selected.terminal_at,
          },
        },
      });
    if (path !== endpoint) return route.fallback();
    if (!url.searchParams.has('cursor'))
      return route.fulfill({ json: { items: items.slice(0, 20), next_cursor: second } });
    expect(url.searchParams.get('cursor')).toBe(second);
    if (retry) {
      retry = false;
      return route.fulfill({ json: { items: null, next_cursor: null } });
    }
    return route.fulfill({ json: { items: items.slice(20), next_cursor: null } });
  });
  await page.goto(USER_ORIGIN + '/games/blackjack');
  const history = page.getByRole('button', { name: 'History', exact: true });
  await history.press('Enter');
  const dialog = page.getByRole('dialog');
  const rows = dialog.locator('.bj-history-list button');
  await expect(rows).toHaveCount(20);
  await dialog.getByRole('button', { name: 'Next', exact: true }).press('Enter');
  const again = dialog.locator('.error-state button');
  await expect(again).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(11);
  await expect(rows.first()).toBeFocused();
  for (const [width, height] of [
    [280, 650],
    [320, 844],
    [568, 320],
  ]) {
    await withEnlargedView(page, width, 'both', async () => {
      await page.setViewportSize({ width, height });
      await expectWholeWords(dialog.locator(':scope > header h2, .duel-actions button'));
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(
        await rows.evaluateAll((items) =>
          items.every(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              el.getBoundingClientRect().height <= innerHeight,
          ),
        ),
      ).toBe(true);
    });
  }
  await rows.nth(9).press('Enter');
  const back = dialog.getByRole('button', { name: 'Back to list', exact: true });
  await expect(back).toBeFocused();
  const board = dialog.locator('.bj-board');
  await expect(board).toBeVisible();
  await expect(board.locator('.bj-seat').nth(3).locator('.bj-card')).toHaveCount(7);
  for (const width of [280, 320]) {
    await withEnlargedView(page, width, 'both', async () => {
      await checkTableEdges(board);
      await expect(dialog.locator('.bj-net dd')).toContainText('9,696.625');
      expect(
        await dialog
          .locator('.bj-payout dd')
          .evaluateAll((items) => items.every((item) => item.scrollWidth <= item.clientWidth + 1)),
      ).toBe(true);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    });
  }
  await page.keyboard.press('Enter');
  await expect(rows.nth(9)).toBeFocused();
  await expect(rows.nth(9)).toBeInViewport({ ratio: 1 });
  await dialog.getByRole('button', { name: 'Previous', exact: true }).press('Enter');
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(history).toBeFocused();
  errors.assertNone();
});

test('Blackjack removes the old table and stops polling when its login expires', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await page.clock.install();
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  let reads = 0;
  let laterRequests = 0;
  await page.route('**/api/games**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    expect(route.request().method()).toBe('GET');
    if (reads >= 2) laterRequests++;
    if (path === '/api/games') return route.fulfill({ json: gamesSnapshotWire() });
    if (path !== '/api/games/blackjack/state') return route.fallback();
    if (++reads === 1) return route.fulfill({ json: blackjackWire('seating', null) });
    await route.fulfill({
      status: 401,
      json: { error: { code: 'unauthorized', message: 'Sign in required' } },
    });
  });

  await page.goto(USER_ORIGIN + '/games/blackjack');
  const table = page.locator('.blackjack-game');
  await expect(table).toBeVisible();
  await page.clock.fastForward(5_100);
  await expect(page.locator('main a[href="/api/auth/discord/start"]').first()).toBeVisible();
  await expect(table).toBeHidden();
  await expect(page.locator('.nb-account-trigger')).toBeHidden();
  await page.clock.fastForward(11_000);
  expect(reads).toBe(2);
  expect(laterRequests).toBe(0);
  errors.assertSingleResourceError(401);
});

test('Blackjack replaces the selected grouped stake on the first edit', async ({ page }) => {
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await page.route('**/api/games**', async (route) => {
    const home = blackjackWire('seating', null);
    const path = new URL(route.request().url()).pathname;
    await route.fulfill({ json: path === '/api/games' ? gamesSnapshotWire() : home });
  });
  await page.goto(`${USER_ORIGIN}/games/blackjack`);
  const stake = page.getByRole('textbox', { name: 'Base stake' });
  await expect(stake).toHaveValue('5,000');
  await withEnlargedView(page, 640, 'both', async () => {
    const field = await stake.boundingBox();
    expect(field!.x + field!.width).toBeLessThanOrEqual(641);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
  });
  await stake.fill('10000.00');
  await expect(stake).toHaveValue('10000.00', { timeout: 1500 });
  await stake.press('1');
  await expect(stake).toHaveValue('10000.001');
  await stake.press('Backspace');
  await stake.blur();
  await expect(stake).toHaveValue('10,000');
  await stake.focus();
  await expect(stake).toHaveValue('10000');
  await stake.press('Home');
  await stake.press('ArrowRight');
  await stake.press('5');
  await expect(stake).toHaveValue('150000');
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 390, 1440]) {
    test(`Blackjack ${theme} ${width} keeps cards readable and actions below the hand`, async ({
      page,
    }) => {
      const errors = collectConsoleViolations(page);
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
      await page.route('**/api/games**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        await route.fulfill({
          json: path === '/api/games' ? gamesSnapshotWire() : blackjackWire(),
        });
      });
      await page.goto(`${USER_ORIGIN}/games/blackjack`);
      await expect(page.locator('.bj-mine')).toBeVisible();
      await expect(page.locator('.bj-seat')).toHaveCount(8);
      await checkTableEdges(page.locator('.bj-board'));
      if (width <= 390) {
        await withEnlargedView(page, width, 'both', async () => {
          await checkTableEdges(page.locator('.bj-board'));
        });
      }
      const card = page.locator('.bj-mine .bj-card').first();
      await expect(card).toHaveCSS('background-color', 'rgb(252, 248, 239)');
      await expect(card).toHaveCSS('color', 'rgb(40, 57, 47)');
      const hand = await page.locator('.bj-mine').boundingBox();
      const controls = await page.locator('.bj-controls').boundingBox();
      expect(hand).not.toBeNull();
      expect(controls).not.toBeNull();
      expect(controls!.y).toBeGreaterThanOrEqual(hand!.y + hand!.height);
      await expect(page.getByRole('button', { name: 'Hit', exact: true })).toBeEnabled();
      await page.getByRole('button', { name: 'Rules', exact: true }).focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      errors.assertNone();
    });
  }
}

for (const users of [101, 10017]) {
  test(`Dashboard reads numbered endpoint totals with ${users} shared users`, async ({ page }) => {
    await mockRoleSession(page, 'admin', 'admin');
    await mockPublicConfig(page, 'admin');
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    const requests: URL[] = [];
    await page.route('**/admin/api/overview/endpoints*', async (route) => {
      const url = new URL(route.request().url());
      requests.push(url);
      if (!url.searchParams.has('page')) {
        await route.fulfill({
          status: 413,
          json: { error: { code: 'payload_too_large', message: 'payload is too large' } },
        });
        return;
      }
      await route.fulfill({
        json: {
          data: Array.from({ length: 20 }, (_, index) => ({
            base_url: `https://endpoint-${index}.example/v1`,
            user_count: String(users),
            endpoint_count: String(users),
            key_count: '0',
            users: Array.from({ length: 3 }, (_, user) => ({
              user_id: String(user + 1),
              endpoint_count: '1',
              key_count: '0',
              enabled_count: '1',
            })),
          })),
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '37', total_pages: '2' },
        },
      });
    });
    await page.goto(ADMIN_ORIGIN);
    const endpointTotal = page.locator('.nb-stat').filter({
      has: page.getByRole('link', { name: 'Endpoint overview', exact: true }),
    });
    await expect(endpointTotal.locator('.nb-stat__value')).toHaveText('37');
    await expect(endpointTotal.getByRole('link')).toHaveAttribute('href', '/endpoints');
    expect(requests.length).toBeGreaterThan(0);
    expect(
      requests.every(
        (url) =>
          url.searchParams.get('page') === '1' &&
          url.searchParams.get('page_size') === '20' &&
          !url.searchParams.has('limit'),
      ),
    ).toBe(true);
    await expect(page.getByText(/payload is too large/)).toHaveCount(0);
  });
}
