import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test, type Page } from './test';
import {
  collectConsoleViolations,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';
import { USER_ORIGIN } from './ports';
import { expectWholeWords, withEnlargedView } from '../controls';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { biddingHomeWire } from '../../src/user/games/bidding/testFixtures';
import { blackjackWire } from '../../src/user/games/blackjack/testFixtures';

// End-aligned amounts can lose leading digits at the left edge without
// increasing scrollWidth. Check the text itself, including the fraction.
async function expectRankingAmounts(page: Page, path: string) {
  await page.setViewportSize({ width: 320, height: 810 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  try {
    if (path !== '/charity')
      await expectWholeWords(page.locator('#game-rankings .rank-heading__top > button:visible'));
    const amounts = page.locator('.rank-table-scroll tbody .credit-number');
    await expect(amounts.first()).toBeVisible();
    const clipped = await amounts.evaluateAll((values) =>
      values
        .filter((amount) => {
          const frame = amount.closest('.rank-table-scroll')!.getBoundingClientRect();
          const cell = amount.closest('td')!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(amount);
          return Array.from(range.getClientRects()).some(
            (rect) =>
              rect.width > 0 &&
              (rect.left < Math.max(frame.left, cell.left, 0) - 1 ||
                rect.right > Math.min(frame.right, cell.right, innerWidth) + 1),
          );
        })
        .map((amount) => amount.textContent),
    );
    expect.soft(clipped, path + ' keeps the entire amount visible at double zoom').toEqual([]);
  } finally {
    await page.evaluate(() => {
      document.documentElement.style.zoom = '';
    });
    await page.setViewportSize({ width: 390, height: 900 });
  }
}

for (const scenario of [
  { locale: 'zh', theme: 'dark', width: 390 },
  { locale: 'en', theme: 'light', width: 1440 },
  { locale: 'en', theme: 'light', width: 390 },
  { locale: 'zh', theme: 'dark', width: 1440 },
] as const) {
  test(`new rankings, privacy and paging ${scenario.locale} ${scenario.width}`, async ({
    page,
  }) => {
    const guard = collectConsoleViolations(page),
      zh = scenario.locale === 'zh';
    const evidence = process.env.NONBIRI_VISUAL_DIR ?? '../tmp';
    await mkdir(evidence, { recursive: true });
    const longName = zh
      ? '这是一个用于验证完整昵称可读性的公开玩家昵称'
      : 'A public player with a comfortably long display name';
    await page.setViewportSize({ width: scenario.width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(({ locale, theme }) => {
      localStorage.setItem('nb.lang', locale);
      localStorage.setItem('nb.theme', theme);
    }, scenario);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const session = userSession('user'),
      writes: unknown[] = [],
      windows: string[] = [];
    await page.route('**/api/events', (route) =>
      route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' }),
    );
    await page.route('**/api/session', (route) => route.fulfill({ json: session }));
    await page.route('**/api/me', (route) => {
      if (route.request().method() === 'PATCH') {
        const body = route.request().postDataJSON();
        writes.push(body);
        expect(route.request().headers()['idempotency-key']).toHaveLength(22);
        session.user.charity_profile_public = body.charity_profile_public;
      }
      return route.fulfill({ json: session });
    });
    await page.route('**/api/games**', async (route) => {
      const url = new URL(route.request().url()),
        path = url.pathname;
      if (path === '/api/games') return route.fulfill({ json: gamesSnapshotWire() });
      if (
        path.endsWith('/leaderboard') ||
        path.endsWith('/net-profit') ||
        path === '/api/games/leaderboards/charity'
      ) {
        const window = url.searchParams.get('window') ?? '7d';
        windows.push(window);
        return route.fulfill({
          json: {
            as_of: 2000000000,
            statistics_start: 1900000000,
            window,
            ...(path === '/api/games/bidding/net-profit'
              ? {
                  rebuild_status: 'completed',
                  missing_events: '0',
                  history_coverage_start: 1900000000,
                }
              : {}),
            rows: Array.from({ length: 20 }, (_, i) => ({
              rank: String(i + 1),
              amount: '9007199254740993.123',
              is_me: false,
              identity:
                i === 0
                  ? { kind: 'public', display_name: longName, avatar_url: null }
                  : { kind: 'anonymous' },
            })),
            me: { rank: '101', amount: '17.125', is_me: true, identity: { kind: 'anonymous' } },
          },
        });
      }
      if (path === '/api/games/bidding/state')
        return route.fulfill({ json: { ...biddingHomeWire(), current: null } });
      if (path === '/api/games/blackjack/state')
        return route.fulfill({ json: blackjackWire('seating', null) });
      return route.fallback();
    });
    await page.route('**/api/charity/leaderboard**', (route) => {
      const p = new URL(route.request().url()).searchParams.get('page') ?? '1',
        second = p === '2';
      return route.fulfill({
        json: {
          as_of: 2000000000,
          statistics_start: 1900000000,
          window: 'history',
          rows: Array.from({ length: second ? 1 : 20 }, (_, i) => ({
            rank: String(second ? 21 : i + 1),
            amount: '12345678901234567.123',
            is_me: second,
            identity:
              i === 0
                ? { kind: 'public', display_name: longName, avatar_url: null }
                : { kind: 'anonymous' },
          })),
          me: null,
          pagination: { page: p, page_size: 20, total_items: '21', total_pages: '2' },
        },
      });
    });
    await page.route('**/api/charity/models**', (route) => {
      const catalog = new URL(route.request().url()).searchParams.get('view') === 'catalog';
      return route.fulfill({
        json: {
          models: [],
          donation_intake: 'open',
          server_now: 2000000000,
          ...(catalog
            ? { pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' } }
            : { state: 'no_models' }),
        },
      });
    });
    await page.route('**/api/donations**', (route) =>
      route.fulfill({ json: { data: [], next_cursor: null } }),
    );
    for (const path of ['/games', '/games/bidding', '/games/blackjack']) {
      await page.goto(`${USER_ORIGIN}${path}`);
      const cards = page.locator('.progression-ranking');
      await expect(cards).toHaveCount(path === '/games' ? 2 : 1);
      const ranking = page.locator('#game-rankings');
      const trigger = page.locator('a[href$="#game-rankings"]');
      if (path === '/games') {
        await page.goto(`${USER_ORIGIN}${path}#game-rankings`);
        await expect(ranking).toBeFocused();
        await expect(ranking.getByRole('heading').first()).toBeInViewport({ ratio: 1 });
      } else {
        await trigger.click();
        const selected = ranking.getByRole('tab', { selected: true });
        await expect
          .poll(() =>
            selected.evaluate((el) => {
              const rect = el.getBoundingClientRect();
              const x = (rect.left + rect.right) / 2;
              return [rect.top + 2, rect.bottom - 2].every((y) =>
                el.contains(document.elementFromPoint(x, y)),
              );
            }),
          )
          .toBe(true);
        await expect(ranking).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(selected).toBeFocused();
        await page.goBack();
        await expect(trigger).toBeFocused();
        await page.goForward();
        await expect(ranking).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(selected).toBeFocused();
        await page.goBack();
        await expect(trigger).toBeFocused();
        await trigger.press('Enter');
        await expect(ranking).toBeFocused();
      }
      if (path === '/games/blackjack' || path === '/games/bidding') {
        await expect(cards.first().getByRole('heading')).toHaveText(
          path === '/games/blackjack'
            ? zh
              ? '赌神榜'
              : 'Card masters'
            : zh
              ? '竞标高手榜'
              : 'Bidding masters',
        );
        await expect(cards.first().locator('select')).toHaveCount(0);
        const tabs = page.getByRole('tablist', {
          name: zh ? '选择排行榜' : 'Choose a leaderboard',
        });
        await expect(tabs.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
        await tabs.getByRole('tab').first().press('End');
        await expect(tabs.getByRole('tab').last()).toBeFocused();
        await expect(cards.first().getByRole('heading')).toHaveText(
          path === '/games/blackjack'
            ? zh
              ? '利润榜'
              : 'Profit ranks'
            : zh
              ? '竞标利润榜'
              : 'Bidding profits',
        );
        await tabs.getByRole('tab').first().click();
      }
      const card = cards.first();
      await expect(card.locator('tbody tr')).toHaveCount(21);
      await expect(card.locator('[data-own-rank]')).toContainText('17.125');
      await expect(card.locator('[data-own-rank] td').first()).toHaveText('101');
      await expect(card.getByText(longName, { exact: true })).toHaveAttribute('title', longName);
      await expect(card.getByText('9,007,199,254,740,993.123', { exact: true })).toHaveCount(20);
      expect(await card.locator('img').count()).toBe(0);
      if (path !== '/games') {
        await page
          .getByRole('tablist', {
            name: zh ? '选择排行榜' : 'Choose a leaderboard',
          })
          .getByRole('tab')
          .last()
          .click();
        await card.locator('select').selectOption('30d');
        await expect.poll(() => windows.at(-1)).toBe('30d');
        await card.locator('select').selectOption('history');
        await expect(card.locator('time')).toBeVisible();
        await page
          .getByRole('tablist', {
            name: zh ? '选择排行榜' : 'Choose a leaderboard',
          })
          .getByRole('tab')
          .first()
          .click();
      }
      if (path !== '/games/bidding') {
        if (path === '/games/blackjack')
          await page.getByRole('tab', { name: zh ? '赌神榜' : 'Card masters' }).click();
        const profit = cards.last();
        await expect(profit.getByRole('heading')).toHaveText(
          path === '/games' ? (zh ? '游戏暴富榜' : 'Game fortune') : zh ? '赌神榜' : 'Card masters',
        );
        await expect(profit.locator('tbody tr')).toHaveCount(21);
        await expect(profit.locator('select')).toHaveCount(0);
        await expect(profit).toContainText('7×24');
      }
      if (scenario.width === 390) {
        const board = page.locator('#game-rankings');
        for (const top of await board.locator('.rank-heading__top').all()) {
          const name = await top.getByRole('heading').innerText();
          await expect(top.getByRole('button')).toHaveAccessibleName(
            (zh ? '刷新 ' : 'Refresh ') + name.replace(/\s+/g, ' '),
          );
        }
        for (const width of [320, 640])
          await withEnlargedView(page, width, 'both', async () => {
            if (path !== '/games') {
              const tabs = board.getByRole('tablist').first();
              await expect(tabs).toBeVisible();
              expect(await tabs.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(
                1,
              );
              await expectWholeWords(tabs.getByRole('tab'), '[a-zA-Z]{3,}|利润|高手|赌神');
            }
            await expectWholeWords(
              board.locator('.rank-heading__top > :is(h2,button):visible'),
              '[a-zA-Z]{3,}|暴富|慈善|刷新|榜单|高手|赌神',
            );
          });
        await expectRankingAmounts(page, path);
      }
      await card.scrollIntoViewIfNeeded();
      if (path === '/games/blackjack')
        await page.locator('.rank-switcher').screenshot({
          path: resolve(
            evidence,
            'blackjack-rankings-' + scenario.width + '-' + scenario.theme + '.png',
          ),
        });
      expect(
        await card
          .locator('.rank-table-scroll')
          .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
      ).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    await page.goto(`${USER_ORIGIN}/charity`);
    const card = page.locator('.progression-ranking');
    await expect(card).toBeVisible();
    await expect(card.locator('tbody tr')).toHaveCount(20);
    if (scenario.width === 390) await expectRankingAmounts(page, '/charity');
    const privacy = card.getByRole('switch');
    await expect(privacy).toBeChecked();
    await privacy.focus();
    await page.keyboard.press('Space');
    await expect(privacy).not.toBeChecked();
    expect(writes).toEqual([{ charity_profile_public: true }]);
    expect(session.user.game_profile_public).toBe(false);
    await card.getByRole('button', { name: zh ? '下一页' : 'Next', exact: true }).click();
    await expect(card.locator('tbody tr')).toHaveCount(1);
    await expect(card.locator('[data-own-rank]')).toContainText('21');
    await expect(
      card.getByRole('button', { name: zh ? '下一页' : 'Next', exact: true }),
    ).toBeDisabled();
    await card.screenshot({
      path: resolve(evidence, 'charity-rankings-' + scenario.width + '-' + scenario.theme + '.png'),
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    guard.assertNone();
  });
}

for (const leave of [false, true]) {
  test(`a delayed game snapshot ${leave ? 'respects a move away' : 'opens the linked board'}`, async ({
    page,
  }) => {
    const errors = collectConsoleViolations(page);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/games**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/games') {
        await gate;
        return route.fulfill({ json: gamesSnapshotWire() });
      }
      if (url.pathname === '/api/games/linklink/session') return route.fulfill({ json: null });
      if (url.pathname === '/api/games/linklink/leaderboard')
        return route.fulfill({
          json: {
            spec: url.searchParams.get('spec'),
            window_days: 7,
            window_start: 1700000000,
            as_of: 1800000000,
            rules_version: 2,
            rows: [],
            me: null,
          },
        });
      return route.fallback();
    });
    const waiting = page.waitForRequest(USER_ORIGIN + '/api/games');
    await page.goto(USER_ORIGIN + '/games/linklink?view=lobby#game-rankings');
    await waiting;
    if (leave) await page.keyboard.press('Tab');
    release();
    const ranking = page.locator('#game-rankings');
    const fold = ranking.locator(':scope > details');
    await expect(fold).toBeVisible();
    if (leave) {
      await expect(fold).not.toHaveAttribute('open', '');
      await expect(ranking).not.toBeFocused();
    } else {
      await expect(ranking).toBeFocused();
      await expect(fold).toHaveAttribute('open', '');
      await fold.locator('summary').click();
      await expect(fold).not.toHaveAttribute('open', '');
    }
    await page.locator('a[href$="#game-rankings"]').press('Enter');
    await expect(fold).toHaveAttribute('open', '');
    await expect(ranking).toBeFocused();
    await expect(page).toHaveURL(USER_ORIGIN + '/games/linklink?view=lobby#game-rankings');
    errors.assertNone();
  });
}
