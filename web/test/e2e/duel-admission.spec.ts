import { expect, test } from './test';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { blackjackWire } from '../../src/user/games/blackjack/testFixtures';
import { biddingHomeWire } from '../../src/user/games/bidding/testFixtures';
import { catalogWire } from '../../src/user/games/likes/testCatalog';

for (const game of ['bidding', 'likes'] as const)
  test(`${game} respects direct access, partial opening and dynamic rejection`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        !/^Failed to load resource: the server responded with a status of 409 /.test(message.text())
      )
        errors.push(message.text());
    });
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const snapshot = gamesSnapshotWire();
    const modes = Object.keys(snapshot[game].modes);
    const writes: string[] = [];
    await page.route('**/api/games**', async (route) => {
      const request = route.request(),
        path = new URL(request.url()).pathname;
      if (request.method() !== 'GET') {
        writes.push(path);
        snapshot[game].enabled = false;
        return route.fulfill({
          status: 409,
          json: { error: { code: 'conflict', message: 'changed' } },
        });
      }
      if (path === '/api/games') return route.fulfill({ json: snapshot });
      if (path.endsWith('/catalog')) return route.fulfill({ json: catalogWire() });
      if (path.endsWith('/state'))
        return route.fulfill({
          json: { server_now: 1800000000, current: null, queue: null, latest_result: null },
        });
      return route.fallback();
    });
    await page.goto(`${USER_ORIGIN}/games/${game}`);
    await expect(
      page.getByRole('button', { name: 'This game is not open', exact: true }),
    ).toBeDisabled();
    snapshot[game].enabled = true;
    snapshot[game].modes[modes[0]].enabled = true;
    await page.reload();
    const buttons = page.locator(game === 'likes' ? '.likes-modes button' : '.bid-modes button');
    await expect(buttons.first()).toBeEnabled();
    await expect(buttons.nth(1)).toBeDisabled();
    const match = page.getByRole('button', { name: 'Pay entry and find a match', exact: true });
    await expect(match).toBeEnabled();
    await match.click();
    await expect(page.locator('.duel-feedback')).toContainText('This game is not open');
    await expect(
      page.getByRole('button', { name: 'This game is not open', exact: true }),
    ).toBeDisabled();
    expect(writes).toHaveLength(1);
    expect(errors).toEqual([]);
  });

for (const game of ['blackjack', 'bidding'] as const)
  test(`${game} keeps a single manual retry until the table responds`, async ({ page }) => {
    const errors = collectConsoleViolations(page);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const snapshot = gamesSnapshotWire();
    snapshot[game].enabled = true;
    const table = game === 'blackjack' ? blackjackWire('decision', null) : biddingHomeWire();
    let reads = 0;
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await page.route('**/api/games**', async (route) => {
      expect(route.request().method()).toBe('GET');
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/games') return route.fulfill({ json: snapshot });
      if (path.includes('/randomness/')) return route.fulfill({ json: { proof: null } });
      if (path !== '/api/games/' + game + '/state') return route.fallback();
      const n = ++reads;
      if (n === 3) await held;
      if (n === 2 || n === 3)
        return route.fulfill({
          status: 503,
          json: { error: { code: 'service_unavailable', message: 'Try again' } },
        });
      return route.fulfill({ json: table });
    });
    await page.goto(USER_ORIGIN + '/games/' + game);
    const retry = page.locator(
      game === 'blackjack'
        ? '.blackjack-game .error-state button'
        : '.bidding-game .duel-feedback button',
    );
    await expect(retry).toBeEnabled();
    await retry.focus();
    try {
      await page.keyboard.down('Enter');
      await expect.poll(() => reads).toBe(3);
      await expect(retry).toBeDisabled();
      await expect(retry).toHaveAttribute('aria-busy', 'true');
      await expect(retry).toBeFocused();
      await page.keyboard.up('Enter');
      await page.keyboard.down('Enter');
      finish();
      await expect(retry).toBeEnabled();
      await page.keyboard.down('Enter');
      await expect(retry).toBeFocused();
      await page.keyboard.up('Enter');
      expect(reads).toBe(3);
      await retry.press('Enter');
      await expect(retry).toHaveCount(0);
      expect(reads).toBe(4);
      errors.assertResourceErrors([503, 503]);
    } finally {
      finish();
      await page.keyboard.up('Enter');
    }
  });
