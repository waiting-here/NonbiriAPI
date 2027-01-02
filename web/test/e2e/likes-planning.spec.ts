import { expect, test } from './test';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import wire from '../../src/user/games/likes/testdata/authority.json' with { type: 'json' };
import { catalogWire } from '../../src/user/games/likes/testCatalog';
const start = 1_800_000_000;

for (const [width, height, zoom] of [
  [390, 844, 1],
  [320, 810, 2],
  [639, 360, 1],
  [568, 320, 2],
  [768, 970, 2],
] as const) {
  test(`battle clock and plan stay accessible at ${width} with ${zoom}x zoom`, async ({ page }) => {
    const errors = collectConsoleViolations(page);
    await page.setViewportSize({ width, height });
    page.setDefaultTimeout(4500);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const catalog = catalogWire();
    const actions: unknown[] = [];
    const state = {
      server_now: start,
      queue: null,
      latest_result: null,
      current: {
        id: 'lik_AAAAAAAAAAAAAAAAAAAAAA',
        game: 'likes',
        mode: 'quick',
        rules_version: 1,
        content_hash: catalog.modes.quick.content_hash,
        revision: '2',
        phase_seq: '2',
        phase: 'plan',
        round: 1,
        deadline: start + 30,
        server_now: start,
        you: 0,
        locked: [false, false],
        ticket: '1',
        rake_bp: { platform: 0, welfare: 0, thursday: 0 },
        own_payment: { general: '1', game: '0' },
        profiles: [{ kind: 'anonymous' }, { kind: 'anonymous' }],
        view: wire.rounds[0].begun,
        resolution: null,
        round_start: null,
      },
    };

    await page.route('**/api/games**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() !== 'GET') {
        actions.push(request.postDataJSON());
        if (
          path !== '/api/games/likes/sessions/' + state.current.id + '/actions' ||
          request.method() !== 'POST'
        )
          return route.fulfill({ status: 405, json: {} });
        state.current.locked[0] = true;
        state.current.revision = '3';
        return route.fulfill({
          json: { session_id: state.current.id, revision: '3', phase_seq: '2', locked: true },
        });
      }
      if (path === '/api/games') return route.fulfill({ json: gamesSnapshotWire() });
      if (path === '/api/games/likes/catalog') return route.fulfill({ json: catalog });
      if (path === '/api/games/likes/state') return route.fulfill({ json: state });
      return route.fallback();
    });
    await page.goto(`${USER_ORIGIN}/games/likes`);
    const board = page.locator('.likes-game').first();
    const clock = board.locator('.likes-phase > strong').last();
    const choose = board.locator('[data-guide="cast:GPT01"]');
    const lock = board.locator('[data-guide="lock"]');
    await expect(choose).toBeVisible();
    await page.evaluate((value) => {
      document.documentElement.style.zoom = String(value);
    }, zoom);
    const passive = board.locator('.likes-passives').first();
    await passive.locator('summary').click();
    await expect(passive).toHaveAttribute('open', '');
    await passive.locator('summary').click();
    await expect(lock).toBeDisabled();
    await board.locator('[data-guide="tab:shop"]').click();
    const purchase = board.locator('[data-guide="buy:api"]');
    await purchase.click();
    await expect(board.locator('.likes-shop-grid > .is-selected')).toHaveCount(1);
    await purchase.click();
    await board.locator('[data-guide="tab:skills"]').click();
    if (height === 320) {
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('Tab');
        if (await choose.evaluate((el) => el === document.activeElement)) break;
      }
      await expect(choose).toBeFocused();
      const name = choose.locator('strong');
      await expect
        .poll(() =>
          name.evaluate((el) => {
            const { left, top, width, height } = el.getBoundingClientRect();
            return [0.1, 0.5, 0.9].every((y) =>
              el.contains(document.elementFromPoint(left + width / 2, top + y * height)),
            );
          }),
        )
        .toBe(true);
      await page.keyboard.press('Space');
    } else {
      await choose.click();
    }
    await expect(choose).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(() =>
        clock.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
          );
        }),
      )
      .toBe(true);
    await expect(lock).toBeEnabled();
    const info = board.locator('.likes-skill-option .likes-info').first();
    await info.click();
    await expect(page.locator('.likes-reader')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(info).toBeFocused();
    await expect(choose).toHaveAttribute('aria-pressed', 'true');
    expect(actions).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width + 1,
    );
    await lock.click();
    await expect(lock).toBeDisabled();
    await expect(board.locator('.likes-plan-editor h2')).toHaveText('Plan locked');
    expect(actions).toEqual([
      {
        phase_seq: '2',
        action: {
          kind: 'plan',
          plan: { purchases: [], main: { skillId: 'GPT01', pay: 'auto' }, extra: [] },
        },
      },
    ]);
    errors.assertNone();
  });
}
