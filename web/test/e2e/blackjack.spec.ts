import { expect, test } from './test';
import { mockPublicConfig, mockRoleSession, collectConsoleViolations } from './support';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import { blackjackWire } from '../../src/user/games/blackjack/testFixtures';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';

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
  const items = Array.from({ length: 31 }, (_, i) => ({
    id: 'bjt_' + ('row' + i).padEnd(22, 'A'),
    started_at: table.started_at - 60 * i,
    terminal_at: table.terminal_at! - 60 * i,
    phase: 'result',
    reason: 'completed',
    seat: 4,
    stake: '5000',
    total_stake: '5000',
    net: '9700',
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
  await rows.nth(9).press('Enter');
  const back = dialog.getByRole('button', { name: 'Back to list', exact: true });
  await expect(back).toBeFocused();
  await expect(dialog.locator('.bj-board')).toBeVisible();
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
