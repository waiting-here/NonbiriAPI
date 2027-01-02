import { mkdirSync } from 'node:fs';
import { expect, test, type Locator } from './test';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import {
  collectConsoleViolations,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { catalogWire } from '../../src/user/games/likes/testCatalog';
import { biddingHomeWire } from '../../src/user/games/bidding/testFixtures';
import { blackjackWire } from '../../src/user/games/blackjack/testFixtures';

async function checkGameConfirmation(
  start: Locator,
  game: 'linklink' | 'rps',
  locale: 'zh' | 'en',
) {
  const page = start.page();
  const dialog = page.getByRole('alertdialog');
  const cancel = dialog.getByRole('button', {
    name: locale === 'zh' ? '取消' : 'Cancel',
    exact: true,
  });
  const confirm = dialog.locator('.nb-dialog-actions button').last();
  for (const [width, height] of [
    [980, 760],
    [540, 440],
    [320, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await start.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.dialog-description')).toContainText(
      game === 'rps' ? /两个钱包|both wallets/ : /计时|clock/,
    );
    if (width === 980) {
      await expect(cancel).toBeFocused();
    } else {
      await expect(dialog).toBeFocused();
    }
    await expectWholeWords(
      dialog.locator('.nb-dialog-actions button'),
      '[a-zA-Z]{3,}|取消|开始|进入|生死斗',
    );
    if (game === 'linklink') await expectGameAmounts(dialog.locator('.game-money'), '1,234.125');
    else {
      await expect(confirm).toHaveAccessibleName(
        locale === 'zh' ? '我已了解，进入生死斗' : 'I accept the risk and join Deathmatch',
      );
      await expectWholeWords(
        dialog.locator('h2, .dialog-description, .nb-dialog-actions button'),
        '[A-Za-z]{3,}|了解|进入|生死斗|钱包|余额',
      );
      expect(
        await confirm.evaluate((button) => button.scrollWidth - button.clientWidth),
      ).toBeLessThanOrEqual(1);
    }
    expect(
      await dialog.evaluate((el) => {
        const body = el.querySelector<HTMLElement>('.nb-dialog__scroll')!;
        const fee = body.querySelectorAll('.dialog-body .game-money');
        const total = fee[fee.length - 1];
        const frame = el.getBoundingClientRect(),
          text = body.getBoundingClientRect();
        if (Math.min(frame.bottom, text.bottom) - Math.max(frame.top, text.top) < 64) return false;
        if (body.scrollWidth > body.clientWidth + 1 || el.scrollWidth > el.clientWidth + 1)
          return false;
        total.scrollIntoView({ block: 'end', behavior: 'instant' });
        const r = Array.from(total.getClientRects()).at(-1)!;
        return total.contains(
          document.elementFromPoint(r.left + r.width / 2, r.bottom - r.height / 2),
        );
      }),
    ).toBe(true);
    if (width !== 980) {
      if (game === 'linklink') {
        await page.keyboard.press('Tab');
        await expect(dialog.locator('.dialog-close')).toBeFocused();
      }
      await page.keyboard.press('Tab');
      await expect(cancel).toBeFocused();
    }
    await page.keyboard.press('Tab');
    await expect(confirm).toBeFocused();
    await expect(confirm).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press('Shift+Tab');
    await expect(cancel).toBeFocused();
    await expect(cancel).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press(width === 320 ? 'Escape' : 'Enter');
    await expect(dialog).toHaveCount(0);
    await expect(start).toBeFocused();
  }
}

async function expectGameAmounts(fees: Locator, expected: string) {
  await expect(fees.first()).toBeVisible();
  // Re-query when a resize moves the action bar between the lobby and its portal.
  const clipped = () =>
    fees.evaluateAll((items, amount) => {
      if (!items.length) return null;
      return items
        .filter((el) => {
          const number = el.querySelector('.credit-number')!;
          const lastDigits = number.querySelector('.credit-number__fraction')?.previousSibling;
          if (!lastDigits || number.textContent !== amount) return true;
          const range = document.createRange();
          range.setStart(lastDigits, (lastDigits.textContent?.length ?? 0) - 3);
          range.setEndAfter(number.querySelector('.credit-number__fraction')!);
          const rows = Array.from(range.getClientRects()).filter((r) => r.width);
          const frame = el.closest('button, p, dd, .game-actionbar')!.getBoundingClientRect();
          return (
            new Set(rows.map((rect) => Math.round(rect.top))).size !== 1 ||
            rows.some(
              (r) =>
                r.left < Math.max(0, frame.left) - 1 ||
                r.right > Math.min(innerWidth, frame.right) + 1,
            )
          );
        })
        .map((el) => el.textContent);
    }, expected);
  await expect.poll(clipped).toEqual([]);
}

for (const width of [1440, 768, 390])
  for (const locale of ['en', 'zh'] as const) {
    test(`game page controls ${locale} ${width}`, async ({ page }) => {
      // The phone run also reloads both multiplayer games for the fee and outage checks.
      if (width === 390) test.setTimeout(60_000);
      const guard = collectConsoleViolations(page);
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript(
        ({ locale }) => {
          localStorage.setItem('nb.lang', locale);
          localStorage.setItem('nb.theme', locale === 'en' ? 'light' : 'dark');
        },
        { locale },
      );
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      await page.route('**/api/appearance', (route) =>
        route.fulfill({
          json: { selected: 'celestial', unlocked: ['default', 'celestial'], updated_at: null },
        }),
      );
      await page.route('**/api/events', (route) =>
        route.fulfill({
          contentType: 'text/event-stream',
          body: ': connected' + String.fromCharCode(10, 10),
        }),
      );
      const snapshot = gamesSnapshotWire();
      snapshot.balance = '10000';
      if (width === 390) {
        snapshot.fishing.bait_prices.lure = '1234.125';
        snapshot.linklink.specs['10x10'].price = '1234.125';
        snapshot.rps.modes.standard.base = '1234.125';
      }
      for (const game of ['bidding', 'likes'] as const) {
        snapshot[game].enabled = true;
        for (const [key, mode] of Object.entries(snapshot[game].modes)) {
          mode.enabled = true;
          mode.content_hash = (game === 'likes' && key === 'standard' ? 'b' : 'a').repeat(64);
        }
      }
      snapshot.blackjack.enabled = true;
      let active = false;
      const blackjackQueues: unknown[] = [];
      const gameStarts: string[] = [];
      await page.route('**/api/games**', (route) => {
        const url = new URL(route.request().url()),
          path = url.pathname;
        if (path === '/api/games') return route.fulfill({ json: snapshot });
        if (/^\/api\/games\/(rps|linklink)\//.test(path) && route.request().method() !== 'GET')
          gameStarts.push(path);
        if (path === '/api/games/blackjack/queue') {
          blackjackQueues.push(route.request().postDataJSON());
          return route.fulfill({
            status: 201,
            json: {
              id: 'bjq_AAAAAAAAAAAAAAAAAAAAAA',
              position: '1',
              state: 'waiting',
            },
          });
        }
        if (path.includes('/randomness/')) return route.fulfill({ json: { proof: null } });
        if (path.endsWith('/catalog')) return route.fulfill({ json: catalogWire() });
        if (path === '/api/games/likes/loadouts')
          return route.fulfill({ json: { capacity: 10, slots: [] } });
        if (path === '/api/games/fishing/state')
          return route.fulfill({
            json: { settlement_pending: null, unrevealed: null, has_more_unrevealed: false },
          });
        if (path === '/api/games/linklink/session') return route.fulfill({ json: null });
        if (path === '/api/games/blackjack/state')
          return route.fulfill({
            json: blackjackWire(active ? 'decision' : 'seating', active ? 0 : null),
          });
        if (path === '/api/games/rps/state')
          return route.fulfill({
            json: { kind: 'idle', tutorial_seen: true, modes: snapshot.rps.modes },
          });
        if (path.endsWith('/state'))
          return route.fulfill({
            json:
              active && path.includes('/bidding/')
                ? biddingHomeWire()
                : { server_now: 1800000000, current: null, queue: null, latest_result: null },
          });
        if (path.includes('/fishing/leaderboard'))
          return route.fulfill({
            json: {
              board: url.searchParams.get('board'),
              window_start: url.searchParams.get('board') === 'single' ? null : 1700000000,
              entries: [],
              me: null,
            },
          });
        if (path.includes('/linklink/leaderboard'))
          return route.fulfill({
            json: {
              spec: url.searchParams.get('spec'),
              window_days: Number((url.searchParams.get('window') ?? '7d').slice(0, -1)),
              window_start: 1700000000,
              as_of: 1800000000,
              rules_version: 2,
              rows: [],
              me: null,
            },
          });
        if (path.includes('/rps/leaderboard'))
          return route.fulfill({
            json: {
              mode: url.searchParams.get('mode'),
              board: url.searchParams.get('board'),
              window_days: 30,
              window_start: 1700000000,
              min_sessions: 10,
              rows: [],
              me: null,
            },
          });
        if (
          path.includes('/leaderboards/') ||
          path.endsWith('/net-profit') ||
          path.endsWith('/blackjack/leaderboard') ||
          path.endsWith('/bidding/leaderboard')
        )
          return route.fulfill({
            json: {
              ...(path.includes('/bidding/net-profit')
                ? { rebuild_status: 'completed', missing_events: '0' }
                : {}),
              window: url.searchParams.get('window') ?? '7d',
              as_of: 1800000000,
              statistics_start: 1700000000,
              rows: [],
              me: null,
            },
          });
        return route.fallback();
      });
      const evidence = process.env.NONBIRI_GAME_PRESENTATION_EVIDENCE;
      if (evidence) mkdirSync(evidence, { recursive: true });
      for (const game of ['', 'fishing', 'linklink', 'rps', 'bidding', 'blackjack', 'likes']) {
        await page.goto(`${USER_ORIGIN}/games${game ? `/${game}` : ''}`);
        await expect(page.locator('h1')).toBeVisible();
        const main = page.getByRole('main');
        await expect(main, game || 'game center').toHaveCount(1);
        await expect(main).toHaveAttribute('id', 'main');
        await expect(main.locator('h1')).toBeVisible();
        if (game === 'fishing' && width === 390) {
          // The game is lazy, but its entry scripts have already run.
          const redundant = await page.evaluate(() => {
            const scripts = new Set(Array.from(document.scripts, (script) => script.src));
            return Array.from(
              document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]'),
            )
              .map((link) => link.href)
              .filter((href) => scripts.has(href));
          });
          expect(redundant).toEqual([]);
        }
        if (game) await expect(page.locator('.game-actionbar'), game).toHaveCount(1);
        else {
          await expect(page.locator('a.game-center-card')).toHaveCount(10);
          await page.keyboard.press('Tab');
          const skip = page.locator('.skip-link');
          await expect(skip).toBeFocused();
          if (width === 390) {
            await withEnlargedView(page, 280, 'both', async () => {
              await page.setViewportSize({ width: 280, height: 320 });
              await expect(skip).toBeInViewport({ ratio: 0.99 });
              await expectWholeWords(skip, '[A-Za-z]{3,}|跳到|主要|内容');
              await expectControlsInFrame(skip, 'body');
              await page.setViewportSize({ width: 720, height: 320 });
              await skip.press('Enter');
              await expect(main).toBeFocused();
              await expect(main.locator('h1')).toBeInViewport({ ratio: 0.95 });
              await page.keyboard.press('Tab');
              const wallet = main.locator('.game-center-wallet > a');
              await expect(wallet).toBeFocused();
              await expect(wallet).toBeInViewport({ ratio: 1 });
              await expectWholeWords(wallet, '[A-Za-z]{3,}|游戏|积分|活动');
              await page.setViewportSize({ width: 280, height: 320 });
              await skip.press('Enter');
              await page.keyboard.press('Tab');
              await expect(wallet).toBeFocused();
              await expect(wallet).toBeInViewport({ ratio: 1 });
              await expectWholeWords(wallet, '[A-Za-z]{3,}|游戏|积分|活动');
              await expectControlsInFrame(
                main.locator('.game-center-wallet :is(dt, dd, a)'),
                '.nb-page-header__actions',
              );
              await expect(wallet).toHaveAttribute('href', '/activities');
              await skip.focus();
            });
          }
          await page.keyboard.press('Enter');
          await expect(main).toBeFocused();
          const heading = await main.locator('h1').boundingBox();
          const header = await page.locator('.nb-user-header').boundingBox();
          expect(heading!.y).toBeGreaterThanOrEqual(header!.y + header!.height - 1);
          await page.keyboard.press('Tab');
          await expect(main.locator(':focus')).toHaveCount(1);
          await expect(page.locator('a.game-center-card[href="/games/bluewhale"]')).toBeVisible();
          await expect(page.locator('a.game-center-card button')).toHaveCount(0);
          if (width === 390) {
            const cards = page.locator('a.game-center-card');
            for (const phoneWidth of [320, width]) {
              await page.setViewportSize({ width: phoneWidth, height: 900 });
              const clipped = await cards.evaluateAll((items) =>
                items
                  .filter((card) => {
                    const link = card.querySelector('.game-card-cta')!.getBoundingClientRect();
                    const desc = card.querySelector('.game-card-desc')!;
                    return (
                      desc.scrollHeight > desc.clientHeight + 1 ||
                      [...card.querySelectorAll('.game-card-detail, .game-card-reward')].some(
                        (item) => {
                          const badge = item.getBoundingClientRect();
                          return (
                            badge.right > link.left &&
                            badge.left < link.right &&
                            badge.top < link.bottom &&
                            badge.bottom > link.top
                          );
                        },
                      )
                    );
                  })
                  .map((card) => card.getAttribute('href')),
              );
              expect(clipped, locale + ' ' + phoneWidth).toEqual([]);
            }
            expect(
              await page
                .locator('.game-center-grid')
                .evaluate((el) => el.getBoundingClientRect().height),
            ).toBeLessThan((await cards.count()) * 180);
            for (const card of await cards.all()) {
              const hero = await card.locator('.game-center-card__hero').boundingBox();
              const body = await card.locator('.game-center-card__body').boundingBox();
              expect(hero).not.toBeNull();
              expect(body).not.toBeNull();
              expect(hero!.x + hero!.width).toBeLessThanOrEqual(body!.x + 1);
              expect(Math.abs(hero!.y - body!.y)).toBeLessThanOrEqual(1);
            }
          }
        }
        if (['fishing', 'linklink', 'rps'].includes(game)) {
          const rules = page.getByRole('button', {
            name: locale === 'en' ? 'How to play' : '玩法说明',
            exact: true,
          });
          await rules.click();
          const dialog = page.getByRole('dialog');
          await expect(dialog).toBeVisible();
          for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Tab', 'Shift+Tab']) {
            await page.keyboard.press(key);
            expect(
              await dialog.evaluate((element) => element.contains(document.activeElement)),
            ).toBe(true);
          }
          await page.keyboard.press('Escape');
          await expect(dialog).not.toBeVisible();
          await expect(rules).toBeFocused();
          if (width === 390)
            await withEnlargedView(page, 320, 'page', async () => {
              await rules.scrollIntoViewIfNeeded();
              const initial = await page.evaluate(() => scrollY);
              await rules.press('Enter');
              const close = dialog.locator(':scope > header button');
              await expect(close).toBeFocused();
              await expect(close).toBeInViewport({ ratio: 1 });
              await expectWholeWords(
                dialog.locator(':scope > header :is(h2,button)'),
                '[A-Za-z]{3,}|关闭',
              );
              const position = await dialog.evaluate((el) => {
                const bounds = el.getBoundingClientRect();
                const last = el.querySelector('.duel-dialog__body > :last-child')!;
                el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
                return {
                  within:
                    bounds.top >= 0 &&
                    bounds.bottom <= innerHeight &&
                    bounds.left >= 0 &&
                    bounds.right <= innerWidth,
                  horizontal: el.scrollWidth - el.clientWidth,
                  bottom:
                    last.getBoundingClientRect().bottom <= Math.min(innerHeight, bounds.bottom) + 1,
                };
              });
              expect(position).toEqual({ within: true, horizontal: 0, bottom: true });
              await close.click();
              await expect(rules).toBeFocused();
              expect(await page.evaluate(() => scrollY)).toBe(initial);
            });
        }
        if (game === 'likes' && width === 390) {
          const steps = page.locator('.likes-loadout-step');
          await expect(steps).toHaveCount(4);
          await steps.nth(1).locator('summary').click();
          await expect(page.locator('.likes-loadout-step[open]')).toHaveCount(1);
          await steps.nth(1).locator('[data-guide^="role:"]').nth(1).click();
          const detail = page.locator('.nb-expandable-panel:not([hidden])');
          await expect(detail).toBeVisible();
          await detail
            .getByRole('button', { name: locale === 'zh' ? '关闭' : 'Close', exact: true })
            .click();
          await expect(detail).not.toBeVisible();
          await steps.nth(1).locator('summary').click();
          await expect(page.locator('.likes-loadout-step[open]')).toHaveCount(0);
          expect(
            await page.locator('.likes-game').evaluate((el) => el.getBoundingClientRect().height),
          ).toBeLessThan(2500);
        }
        if (width === 390 && game) {
          if (game === 'linklink' || game === 'rps') {
            const board = page.locator('#game-rankings');
            const title = board.locator(':scope > .nb-fold > summary');
            if (!(await title.evaluate((el) => el.parentElement!.hasAttribute('open'))))
              await title.click();
            for (const view of ['page', 'both'] as const) {
              await withEnlargedView(page, 320, view, async () => {
                await expectWholeWords(title, '[a-zA-Z]{3,}|单局|最高|排行榜');
                await expectWholeWords(
                  board.locator(
                    '.rank-heading__top > button, .rps-board-heading__actions > button',
                  ),
                );
                expect(
                  await board.evaluate((e) => e.scrollWidth - e.clientWidth),
                ).toBeLessThanOrEqual(1);
              });
              await withEnlargedView(page, 568, view, async () => {
                await page.setViewportSize({ width: 568, height: 320 });
                await board.evaluate((el) => {
                  el.focus({ preventScroll: true });
                  el.scrollIntoView({ block: 'start', behavior: 'instant' });
                });
                await page.keyboard.press('Tab');
                await expect(title).toBeFocused();
                await expect(title).toBeInViewport({ ratio: 1 });
                await page.keyboard.press('Tab');
                await page.keyboard.press('Shift+Tab');
                await expect(title).toBeFocused();
                await expect(title).toBeInViewport({ ratio: 1 });
              });
            }
            await title.click();
          }
          const bar = page.locator('.game-actionbar');
          await expect(page.locator('html')).toHaveAttribute('data-appearance', 'celestial');
          const box = await bar.locator('button').boundingBox();
          expect(box!.y).toBeGreaterThan(0);
          expect(box!.y + box!.height).toBeLessThanOrEqual(900);
          if (game === 'rps') {
            await withEnlargedView(page, 280, 'both', async () => {
              const modes = page.locator('.rps-modes > button');
              await expect(modes).toHaveCount(3);
              await expectControlsInFrame(modes, '.rps-modes');
              await expectWholeWords(modes.locator('strong'), '[A-Za-z]{3,}|标准|快速|模式|生死斗');
              for (const mode of ['standard', 'deathmatch']) {
                await modes.and(page.locator(`[data-mode="${mode}"]`)).press('Space');
                const start = bar.getByRole('button');
                await expectControlsInFrame(start, '.game-actionbar');
                await expectWholeWords(start, '[A-Za-z]{3,}|进入|标准|模式|生死斗|队列');
              }
            });
          }
          await withEnlargedView(page, 320, 'both', async () => {
            const start = bar.getByRole('button');
            await expectWholeWords(start, '[A-Za-z]{3,}|积分|票价|匹配|队列|开始');
            if (game === 'fishing' || game === 'linklink' || game === 'rps') {
              const choices = page.locator(
                {
                  fishing: '.fishing-choice-grid',
                  linklink: '.linklink-specs',
                  rps: '.rps-modes',
                }[game],
              );
              const selected = choices.locator(
                {
                  fishing: '[data-bait="lure"]',
                  linklink: '[data-spec="10x10"]',
                  rps: '[data-mode="standard"]',
                }[game],
              );
              await selected.press('Space');
              await expect(selected).toHaveAttribute('aria-pressed', 'true');
              await expectWholeWords(
                choices.getByRole('button'),
                '[A-Za-z]{3,}|[0-9]+|棋盘|时限|基础|积分|入场|底注|轮流|坐庄|标准|快速|模式|开放|生死斗',
              );
              const prices = selected.locator('.game-money');
              await expect(prices).toHaveCount(game === 'rps' ? 2 : 1);
              await expectGameAmounts(prices.first(), '1,234.125');
              if (game === 'rps') await expectGameAmounts(prices.last(), '6,170.625');
              await expectGameAmounts(
                bar.locator('.game-money'),
                game === 'rps' ? '6,170.625' : '1,234.125',
              );
              await withEnlargedView(page, 280, 'both', async () => {
                await expectGameAmounts(prices.first(), '1,234.125');
                await expectGameAmounts(
                  bar.locator('.game-money'),
                  game === 'rps' ? '6,170.625' : '1,234.125',
                );
                if (game === 'fishing')
                  await expectGameAmounts(
                    page.locator('.fishing-entry-summary .game-money'),
                    '1,234.125',
                  );
              });
              if (game === 'rps') {
                await choices.locator('[data-mode="deathmatch"]').press('Space');
                await expect(start).toHaveAccessibleName(
                  locale === 'zh' ? '进入生死斗队列' : 'Join Deathmatch queue',
                );
                await expectWholeWords(start, '[A-Za-z]{3,}|进入|生死斗|队列');
              }
              if (game === 'linklink' || game === 'rps') {
                await checkGameConfirmation(start, game, locale);
                expect(gameStarts).toEqual([]);
              }
              expect(
                await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
                game,
              ).toBeLessThanOrEqual(1);
            }
            await page.setViewportSize({ width: 640, height: 360 });
            await expect(start).toHaveCount(1);
            await expectWholeWords(start, '[A-Za-z]{3,}|积分|票价|匹配|队列|开始');
            expect((await start.boundingBox())!.height, game).toBeLessThanOrEqual(360);
          });
          await withEnlargedView(page, 540, 'both', async () => {
            await page.setViewportSize({ width: 540, height: 440 });
            const start = bar.getByRole('button');
            await expect(bar).toHaveCSS('position', 'static');
            await expect(start).toHaveCount(1);
            const canFocus = await start.isEnabled();
            if (canFocus) await start.focus();
            await page.setViewportSize({ width: 640, height: 360 });
            await expect(bar).toHaveCSS('position', 'static');
            if (canFocus) await expect(start).toBeFocused();
          });
          const action = bar.getByRole('button');
          if (await action.isEnabled()) {
            await withEnlargedView(page, 568, 'page', async () => {
              await page.setViewportSize({ width: 568, height: 320 });
              await expect(bar).toHaveCSS('position', 'static');
              await action.focus();
              await page.setViewportSize({ width: 640, height: 360 });
              await page.evaluate(() => {
                document.documentElement.style.zoom = '1';
              });
              await expect(action).toBeFocused();
              await expect(action).toBeInViewport({ ratio: 1 });
            });
            await expect(action).toBeFocused();
          }
          await expect(bar).toHaveCSS('position', 'fixed');
          await expect(bar.locator('button')).toBeInViewport({ ratio: 1 });
          const containingBlocks = await bar.evaluate((bar) => {
            const barriers: string[] = [];
            for (let element = bar.parentElement; element; element = element.parentElement) {
              const style = getComputedStyle(element);
              if (
                style.transform !== 'none' ||
                style.filter !== 'none' ||
                style.backdropFilter !== 'none' ||
                style.perspective !== 'none' ||
                /layout|paint|strict|content/.test(style.contain) ||
                /transform|filter|perspective/.test(style.willChange)
              )
                barriers.push(element.className);
            }
            return barriers;
          });
          expect(containingBlocks, game).toEqual([]);
          await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
          const scrolled = (await bar.boundingBox())!;
          expect(scrolled.x, game).toBe(0);
          expect(scrolled.width, game).toBe(width);
          expect(scrolled.y + scrolled.height, game).toBeCloseTo(900, 0);
          if (evidence)
            await page.screenshot({ path: `${evidence}/${game}-${locale}-${width}-scrolled.png` });
          const selectors: Record<string, string> = {
            fishing: '.fishing-count button',
            linklink: '.linklink-specs button',
            rps: '.rps-modes button',
            bidding: '.bid-modes button',
            blackjack: '.bj-quick-stakes button',
            likes: '.likes-loadout-step > summary',
          };
          const control = page.locator(selectors[game]).last();
          await control.focus();
          await expect(control).toBeFocused();
          const focused = (await control.boundingBox())!;
          expect(focused.y + focused.height, game).toBeLessThanOrEqual(
            (await bar.boundingBox())!.y,
          );
          if (evidence)
            await page.screenshot({ path: `${evidence}/${game}-${locale}-${width}-focus.png` });
          if (game === 'blackjack') {
            const stake = page.locator('.blackjack-game form input');
            await stake.focus();
            await stake.press('Enter');
            await expect.poll(() => blackjackQueues.length).toBe(1);
            await expect(bar.locator('button')).toBeEnabled();
            await bar.locator('button').focus();
            await bar.locator('button').press('Enter');
            await expect.poll(() => blackjackQueues.length).toBe(2);
          }
        }
        await expect(page.locator('.progression-ranking .loading-dot')).toHaveCount(0);
        await expect(page.locator('.progression-ranking [role=alert]')).toHaveCount(0);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        ).toBeLessThanOrEqual(1);
        if (!game) {
          await page.locator('a.game-center-card').last().scrollIntoViewIfNeeded();
          await expect(page.locator('a.game-center-card').last().locator('img')).toHaveJSProperty(
            'complete',
            true,
          );
          await page.evaluate(() => scrollTo(0, 0));
        }
        await page.evaluate(() => scrollTo(0, 0));
        if (evidence)
          await page.screenshot({
            path: `${evidence}/${game || 'lobby'}-${locale}-${width}.png`,
            fullPage: true,
          });
        if (game && width === 390) {
          await page.setViewportSize({ width: 320, height: 844 });
          await page.evaluate(() => {
            document.documentElement.style.fontSize = '32px';
          });
          const bar = page.locator('.game-actionbar');
          await expect(bar.locator('button')).toBeInViewport({ ratio: 1 });
          const outside = await page
            .locator(
              [
                '.game-toolbar__button',
                '.game-actionbar',
                '.game-actionbar > button',
                '.game-actionbar__cost',
                '.bid-companion-bar a',
                '.likes-game > a.nb-btn',
                '.bj-timing',
                '.bj-quick-stakes button',
                '.linklink-specs button',
                '.rps-modes button',
              ].join(', '),
            )
            .evaluateAll((controls) =>
              controls
                .filter((el) => {
                  const box = el.getBoundingClientRect();
                  return (
                    box.left < -1 ||
                    box.right > innerWidth + 1 ||
                    el.scrollWidth > el.clientWidth + 1
                  );
                })
                .map((el) => el.getAttribute('aria-label') || el.textContent),
            );
          expect(outside, game).toEqual([]);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
            game,
          ).toBeLessThanOrEqual(1);
          await page.evaluate(() => {
            document.documentElement.style.removeProperty('font-size');
          });
          await page.setViewportSize({ width, height: 900 });
          if (game === 'fishing' || game === 'rps') {
            const note = page.locator('#game-rankings p.game-privacy-control');
            await expect(note.getByRole('link')).toBeVisible();
            await expect(note).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
          }
          // A size container can capture a fixed bar below the rankings.
          await page.addStyleTag({
            content: '.nb-user-shell { contain: layout; min-height: 2200px }',
          });
          await page.setViewportSize({ width: 375, height: 812 });
          await expect(bar).toHaveCSS('position', 'static');
          await bar.locator('button').scrollIntoViewIfNeeded();
          await expect(bar.locator('button')).toBeInViewport({ ratio: 1 });
          await expect(bar.locator('.game-actionbar__cost')).toBeInViewport({ ratio: 1 });
          await page.setViewportSize({ width, height: 900 });
        }
      }
      if (width === 390) {
        for (const game of ['bidding', 'likes'] as const) {
          const previous = structuredClone(snapshot[game].modes);
          for (const mode of Object.values(snapshot[game].modes)) {
            mode.ticket = '123456.125';
            mode.rake_bp = { platform: 377, welfare: 300, thursday: 823 };
          }
          await page.goto(`${USER_ORIGIN}/games/${game}`);
          const action = page.locator('.game-actionbar button');
          await expect(action).toBeDisabled();
          await expect(action).toHaveText(locale === 'zh' ? '可用积分不足' : 'Not enough credits');
          for (const size of [320, 280])
            await withEnlargedView(page, size, 'both', async () => {
              await expectWholeWords(action, '[A-Za-z]{3,}|可用|积分|不足');
              const rates = page.locator('.duel-rates > span');
              await expect(rates).toHaveText([/3\.77%$/, /3%$/, /8\.23%$/]);
              await expectWholeWords(page.locator('.duel-terms p:last-child'));
              await expectWholeWords(
                rates,
                '[A-Za-z]{3,}|[0-9]+(?:\\.[0-9]+)?%|平台|低保池|周四池',
              );
              const fees = page.locator(
                ':is(.bid-modes, .duel-terms, .game-actionbar) .game-money',
              );
              await expect(fees).toHaveCount(game === 'likes' ? 2 : 5);
              await expectGameAmounts(fees, '123,456.125');
              expect(
                await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
              ).toBeLessThanOrEqual(1);
            });
          for (const mode of Object.values(snapshot[game].modes)) mode.available = false;
          await page.reload();
          await expect(action).toBeDisabled();
          await expect(action).toHaveAccessibleName(
            locale === 'zh'
              ? '游戏暂时不可用，请稍后再试'
              : 'The game is temporarily unavailable. Try again later',
          );
          for (const size of [280, 305])
            await withEnlargedView(page, size, 'both', async () => {
              if (size === 305)
                await page.evaluate(() => {
                  document.documentElement.style.fontSize = '24px';
                });
              const terms = '[A-Za-z]{3,}|游戏|暂时|不可用|请稍后|再试';
              await expectWholeWords(action, terms);
              await expectControlsInFrame(action, '.game-actionbar');
              if (game === 'likes') {
                const modes = page.locator('.likes-modes button');
                await expect(modes).toHaveCount(2);
                await expectWholeWords(modes.locator('strong, small'), terms);
                await expectControlsInFrame(modes, '.likes-modes');
              }
              expect(
                await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
              ).toBeLessThanOrEqual(1);
            });
          Object.assign(snapshot[game].modes, previous);
        }
      }
      active = true;
      for (const game of ['bidding', 'blackjack']) {
        await page.goto(`${USER_ORIGIN}/games/${game}`);
        await expect(page.locator('.game-actionbar')).toHaveCount(0);
        const controls = page.locator(game === 'bidding' ? '.bid-confirm' : '.bj-controls');
        await expect(controls).toBeVisible();
        await page.evaluate(() => scrollTo(0, 0));
        if (evidence)
          await page.screenshot({
            path: `${evidence}/${game}-active-${locale}-${width}.png`,
            fullPage: true,
          });
      }
      guard.assertNone();
    });
  }

for (const width of [1440, 768, 390])
  for (const locale of ['en', 'zh'] as const) {
    test(`activity open and closed presentation ${locale} ${width}`, async ({ page }) => {
      const guard = collectConsoleViolations(page);
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript(
        ({ locale }) => {
          localStorage.setItem('nb.lang', locale);
          localStorage.setItem('nb.theme', locale === 'en' ? 'light' : 'dark');
        },
        { locale },
      );
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      await page.route('**/api/events', (route) =>
        route.fulfill({
          contentType: 'text/event-stream',
          body: ': connected' + String.fromCharCode(10, 10),
        }),
      );
      const activity = {
        loan: {
          enabled: false,
          available: false,
          reason: 'disabled',
          tiers: ['10000', '100000', '1000000'],
        },
        master: { enabled: true, available: true, reason: 'available' },
        welfare: {
          asset_type: 'game',
          pool_asset_type: 'general',
          enabled: true,
          state: 'available',
          site_day: '2026-08-31',
          threshold: '10',
          cap: '2.5',
          pool_balance: '9.999',
          claimed_today: false,
        },
        thursday: {
          enabled: true,
          state: 'open',
          server_now: 1_788_111_000,
          current: {
            period_id: 'thu_abcdefghijklmnopqrstuA',
            revision: '7',
            opens_at: 1_788_110_000,
            closes_at: 1_788_196_400,
            literature: '<b>plain text only</b> V me 50',
            entry: '50',
            per_user_limit: 3,
            pool_balance: '12345678901234567890.123',
            my_count: '1',
            my_contributed: '50',
          },
          next: null,
          last_result: null,
        },
      };
      activity.loan = { ...activity.loan, enabled: true, available: true, reason: 'available' };
      await page.route('**/api/activities', (route) => route.fulfill({ json: activity }));
      await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));
      const evidence = process.env.NONBIRI_GAME_PRESENTATION_EVIDENCE;
      if (evidence) mkdirSync(evidence, { recursive: true });
      function closeActivities() {
        activity.master = { enabled: false, available: false, reason: 'disabled' };
        activity.loan = { ...activity.loan, available: false, reason: 'disabled', enabled: false };
        activity.welfare.state = 'unavailable';
        activity.thursday.state = 'unavailable';
      }
      for (const open of [true, false]) {
        if (!open) closeActivities();
        await page.goto(`${USER_ORIGIN}/activities`);
        const slots = page.locator('.activity-slot');
        await expect(slots).toHaveCount(2);
        await expect(page.locator('.activity-slot.is-available')).toHaveCount(open ? 2 : 0);
        const headings = slots.locator(':scope > summary:visible');
        await expect(headings).toHaveCount(open ? 0 : 2);
        if (open && width === 390) {
          const stats = slots.locator('.economy-stat-grid');
          for (const narrow of [280, 320, 390, 615]) {
            await withEnlargedView(page, narrow, 'both', async () => {
              await expect(headings).toHaveCount(0);
              await expectControlsInFrame(
                stats.locator('strong, .nb-amount__unit, .core-number'),
                '.economy-stat-grid > section',
              );
              await expectWholeWords(
                stats.locator('section > span, .nb-amount__unit'),
                '[A-Za-z]{3,}|积分',
              );
              await expectWholeWords(
                slots.locator('.economy-countdown strong'),
                '\\d\\d:\\d\\d:\\d\\d',
              );
              await expect(stats.locator('.core-number')).toContainText([
                '12,345,678,901,234,567,890.123',
              ]);
            });
          }
        }
        if (open && width === 768) {
          // Leave room for a non-overlay scrollbar as on a desktop browser.
          const style = await page.addStyleTag({
            content: 'body { max-width: calc(100% - 15px); }',
          });
          const a = await page.locator('.economy-welfare-card').boundingBox();
          const b = await page.locator('.economy-thursday-card').boundingBox();
          expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
          expect(b!.x).toBeGreaterThanOrEqual(a!.x + a!.width);
          await style.evaluate((element) => {
            element.parentNode?.removeChild(element);
          });
        }
        const loan = page.locator('.loan-card');
        await expect(loan.locator('.loan-promo__rules')).toBeVisible();
        await expect(loan.locator('details')).toHaveCount(0);
        await expect(page.locator('#limited-activities-heading')).toHaveCount(0);
        if (!open) {
          await expect(slots.locator('summary').first()).toBeVisible();
          await expect(page.locator('.activity-slot[open]')).toHaveCount(0);
          await slots.first().locator(':scope > summary').click();
          await expect(slots.first()).toHaveAttribute('open', '');
          await expect(
            loan.getByRole('button', {
              name: locale === 'zh' ? '我要借款' : 'Get a loan',
              exact: true,
            }),
          ).toHaveCount(0);
          await expect(
            loan.getByText(
              locale === 'zh' ? '当前无法借款。' : 'Borrowing is currently unavailable.',
              { exact: true },
            ),
          ).toBeVisible();
          await expect(
            slots.first().locator('.economy-welfare-card .nb-btn--primary'),
          ).toBeDisabled();
          await slots.first().locator(':scope > summary').click();
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        ).toBeLessThanOrEqual(1);
        await page.evaluate(() => scrollTo(0, 0));
        if (evidence)
          await page.screenshot({
            path: `${evidence}/activities-${open ? 'open' : 'closed'}-${locale}-${width}.png`,
            fullPage: true,
          });
        if (open) {
          const writes: string[] = [],
            checks: string[] = [];
          const path = '**/api/activities/thursday/contributions';
          let release!: () => void;
          const pending = new Promise<void>((resolve) => {
            release = resolve;
          });
          await page.route(path, async (route) => {
            writes.push(route.request().headers()['idempotency-key'] ?? '');
            if (writes.length === 1 && width === 390) await pending;
            if (writes.length <= 2) {
              const code = writes.length === 1 ? 'insufficient_credits' : 'forbidden';
              return route.fulfill({
                status: 403,
                json: { error: { code, message: 'Request rejected' } },
              });
            }
            closeActivities();
            Object.assign(activity.thursday.current, {
              revision: '8',
              my_count: '2',
              my_contributed: '100',
              pool_balance: '12345678901234567940.123',
            });
            // The server accepted the entry but the response was incomplete.
            return route.fulfill({ json: {} });
          });
          await page.route(path + '/status', (route) => {
            checks.push(route.request().headers()['idempotency-key'] ?? '');
            return route.fulfill({ json: { status: 'applied', count: '2' } });
          });
          const card = page.locator('.economy-thursday-card');
          const enter = card.getByRole('button', {
            name: locale === 'zh' ? '再投入 50 通用积分' : 'Enter again · 50 general credits',
          });
          const warning = card.getByRole('alert');
          const decline = async () => {
            if (width === 390) {
              const busy = card.getByRole('button', { disabled: true });
              try {
                await enter.press('Enter');
                await expect.poll(() => writes.length).toBe(1);
                await expect(busy).toHaveAttribute('aria-busy', 'true');
                await expect(busy).toBeFocused();
                await page.keyboard.press('Enter');
                await page.keyboard.press('Space');
                await expect(busy).toBeFocused();
              } finally {
                release();
              }
            } else {
              await enter.click();
            }
            await expect(warning).toHaveText(
              locale === 'zh'
                ? '通用积分不足，本次未扣除积分，也未占用投入次数。'
                : 'Not enough general credits. No charge or entry.',
            );
            await expect(warning).toBeFocused();
            await expect(warning).toBeInViewport({ ratio: 0.99 });
            await expectWholeWords(warning, '[A-Za-z]{3,}|通用|积分|不足|扣除|占用|投入|次数');
          };
          if (width === 390) {
            await withEnlargedView(page, 280, 'both', async () => {
              await page.setViewportSize({ width: 280, height: 320 });
              await decline();
              // Starting a zoom shortcut should not cancel the resize correction.
              await page.keyboard.press('Control');
              for (const width of [295, 280]) {
                await page.setViewportSize({ width, height: 320 });
                await expect(warning).toBeInViewport({ ratio: 0.99 });
                await expect(warning).toBeFocused();
              }
              // Space on a message is a deliberate request to scroll away.
              await page.keyboard.press('Space');
              await expect(warning).not.toBeInViewport({ ratio: 0.99 });
              await page.setViewportSize({ width: 295, height: 320 });
              await page.evaluate(
                () =>
                  new Promise<void>((done) =>
                    requestAnimationFrame(() => requestAnimationFrame(() => done())),
                  ),
              );
              await expect(warning).not.toBeInViewport({ ratio: 0.99 });
            });
          } else {
            await decline();
          }
          expect(writes).toHaveLength(1);
          expect(checks).toHaveLength(0);
          await enter.click();
          await expect(warning).toHaveText(
            locale === 'zh'
              ? '这次操作未完成，请核对当前条件后再试。'
              : 'This request didn’t go through. Check the current requirements before retrying.',
          );
          expect(writes).toHaveLength(2);
          expect(checks).toHaveLength(0);
          await enter.click();
          await expect(page.locator('.activity-slot.is-available')).toHaveCount(0);
          await expect(warning).toHaveCount(0);
          await expect(headings).toHaveCount(2);
          await expect(
            card.getByText(
              locale === 'zh' ? '已记为本期第 2 次投入。' : 'Entry #2 accepted for this round.',
            ),
          ).toBeVisible();
          await expect(card.locator('.nb-form-actions button')).toHaveCount(0);
          expect(writes).toHaveLength(3);
          expect(writes).not.toContain('');
          expect(new Set(writes).size).toBe(3);
          expect(checks).toEqual([writes[2]]);
          await page.evaluate(() => {
            document.documentElement.style.fontSize = '200%';
          });
          expect(
            await card.evaluate((el) =>
              Math.max(
                el.scrollWidth - el.clientWidth,
                document.documentElement.scrollWidth - innerWidth,
              ),
            ),
          ).toBeLessThanOrEqual(1);
        }
      }
      guard.assertResourceErrors([403, 403]);
    });
  }

for (const locale of ['en', 'zh'] as const) {
  test(`game cards and expanded ranking help keep words intact (${locale})`, async ({ page }) => {
    await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), locale);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    await page.route('**/api/games', (route) => route.fulfill({ json: gamesSnapshotWire() }));
    await page.route('**/api/games/leaderboards/**', (route) =>
      route.fulfill({
        json: { as_of: 1800000000, statistics_start: 1700000000, window: '7d', rows: [], me: null },
      }),
    );
    await page.goto(USER_ORIGIN + '/games');
    const cards = page.locator('a.game-center-card');
    await expect(cards).toHaveCount(10);
    await withEnlargedView(page, 280, 'both', async () => {
      const names = cards.locator('h2, .game-card-desc, .game-card-detail, .game-card-reward');
      await expectControlsInFrame(names, '.game-center-card');
      await expectWholeWords(names, '[A-Za-z]{3,}|游戏|积分|奖励|签名靴|图鉴|下一局');
      await expectWholeWords(
        page.locator('.game-center-rankings .nb-toggle__text > span'),
        '[A-Za-z]{3,}|游戏|关闭|展示|对局|身份|昵称|头像',
      );
      const boards = page.locator('.game-center-rankings .progression-ranking');
      await expect(boards).toHaveCount(2);
      const labels =
        locale === 'zh'
          ? [/怎么计算\s*游戏\s*慈善榜/u, /怎么计算\s*游戏\s*暴富榜/u]
          : [/How ranks work\s+Game Charity/, /How ranks work\s+Game fortune/];
      for (const [i, board] of (await boards.all()).entries()) {
        const summary = board.locator('summary');
        await expect(summary).toHaveAccessibleName(labels[i]!);
        await summary.press('Enter');
        const clearance = await summary.evaluate((el) => {
          const header = el.closest('.progression-ranking')!.querySelector('.rank-heading__top')!;
          return el.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
        });
        expect(clearance).toBeGreaterThan(2);
        await expectControlsInFrame(summary, '.progression-ranking');
        const help = board.locator('.nb-fold__body p');
        await expect(help).toBeVisible();
        await expectControlsInFrame(help, '.progression-ranking');
        await expectWholeWords(help, '[A-Za-z]{3,}|游戏|奖励|积分|返还|对局|7×24');
        if (locale === 'zh') await expectWholeWords(help, '[^\\s][，。]');
        const games = board.locator('.rank-games li');
        await expect(games).toHaveCount(9);
        await expectControlsInFrame(games, '.progression-ranking');
        await expectWholeWords(
          board.locator('.rank-games h3, .rank-games li'),
          '[A-Za-z]{3,}|小游戏|游戏|三人|昆特牌|蓝鲸|连连看|稳稳地|接住你|（测试）',
        );
        await expectWholeWords(board.locator('.rank-empty p'), '[A-Za-z]{3,}|游戏|完成');
        await summary.press('Space');
        await expect(help).toBeHidden();
        await expect(summary).toBeFocused();
      }
    });
  });
}

test('game anonymity keeps the existing idempotent profile save', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const session = userSession('user'),
    writes: unknown[] = [];
  let releaseSave!: () => void;
  const heldSave = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await page.route('**/api/session', (route) => route.fulfill({ json: session }));
  await page.route('**/api/me', async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON();
      writes.push(body);
      expect(route.request().headers()['idempotency-key']).toHaveLength(22);
      await heldSave;
      if (writes.length > 1)
        return route.fulfill({
          status: 409,
          json: { error: { code: 'conflict', message: 'Conflict.' } },
        });
      session.user.game_profile_public = body.game_profile_public;
    }
    return route.fulfill({ json: session });
  });
  await page.route('**/api/games', (route) => route.fulfill({ json: gamesSnapshotWire() }));
  await page.route('**/api/games/leaderboards/**', (route) =>
    route.fulfill({
      json: { as_of: 1800000000, statistics_start: 1700000000, window: '7d', rows: [], me: null },
    }),
  );
  await page.goto(`${USER_ORIGIN}/games#game-privacy`);
  const toggle = page.locator('#game-privacy').getByRole('switch');
  await expect(toggle).toBeChecked();
  await withEnlargedView(page, 320, 'both', async () => {
    const copy = page.locator('#game-privacy .nb-toggle__text');
    await expect(copy.locator('.game-rank-term').first()).toBeVisible();
    const aligned = await copy.evaluate((node) => {
      const terms = Array.from(node.querySelectorAll('.game-rank-term'));
      return (
        node.scrollWidth <= node.clientWidth + 1 &&
        terms.every((term) => {
          const parent = getComputedStyle(term.parentElement!);
          const style = getComputedStyle(term);
          return style.fontSize === parent.fontSize && style.fontWeight === parent.fontWeight;
        })
      );
    });
    expect(aligned).toBe(true);
  });
  await toggle.focus();
  await toggle.press('Space');
  try {
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeDisabled();
    expect(session.user.game_profile_public).toBe(false);
  } finally {
    releaseSave();
  }
  await expect(toggle).toBeEnabled();
  expect(writes).toEqual([{ game_profile_public: true }]);
  expect(session.user.charity_profile_public).toBe(false);
  await toggle.press('Space');
  await expect.poll(() => writes.length).toBe(2);
  await expect(toggle).not.toBeChecked();
  await page.reload();
  await expect(toggle).not.toBeChecked();
});

for (const scenario of [
  { width: 1440, locale: 'en' },
  { width: 390, locale: 'zh' },
] as const) {
  test(`compact game header tools ${scenario.locale} ${scenario.width}`, async ({ page }) => {
    const guard = collectConsoleViolations(page);
    await page.setViewportSize({ width: scenario.width, height: 900 });
    await page.addInitScript(({ locale }) => localStorage.setItem('nb.lang', locale), scenario);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const snapshot = gamesSnapshotWire();
    snapshot.likes.enabled = true;
    for (const [key, mode] of Object.entries(snapshot.likes.modes)) {
      mode.enabled = true;
      mode.content_hash = (key === 'quick' ? 'a' : 'b').repeat(64);
    }
    await page.route('**/api/games**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/games') return route.fulfill({ json: snapshot });
      if (path.endsWith('/catalog')) return route.fulfill({ json: catalogWire() });
      if (path.endsWith('/loadouts')) return route.fulfill({ json: { capacity: 10, slots: [] } });
      if (path.endsWith('/state'))
        return route.fulfill({
          json: { server_now: 1800000000, current: null, queue: null, latest_result: null },
        });
      return route.fallback();
    });
    await page.goto(`${USER_ORIGIN}/games/likes`);
    const header = page.locator('.likes-heading');
    await expect(header.locator('.game-toolbar__button')).toHaveCount(5);
    const back = page.getByRole('link', {
      name: scenario.locale === 'zh' ? '返回游戏中心' : 'Back to game center',
      exact: true,
    });
    for (const width of [393, 350, 280]) {
      await withEnlargedView(page, width, 'both', async () => {
        await expectWholeWords(back, '返回|游戏|中心|[A-Za-z]{3,}');
        await expectControlsInFrame(back, '.likes-heading');
      });
    }
    const sound = header.getByRole('button', {
      name: scenario.locale === 'zh' ? '声音' : 'Sound',
      exact: true,
    });
    await sound.focus();
    await sound.press('Space');
    const toggle = page.getByRole('menuitemcheckbox').first();
    await expect(toggle).toBeFocused();
    const checked = await toggle.getAttribute('aria-checked');
    await toggle.press('Space');
    await expect(sound).toBeFocused();
    await sound.press('Space');
    await expect(page.getByRole('menuitemcheckbox').first()).toHaveAttribute(
      'aria-checked',
      checked === 'true' ? 'false' : 'true',
    );
    await page.keyboard.press('Escape');
    await expect(sound).toBeFocused();
    const rules = header.getByRole('button', {
      name: scenario.locale === 'zh' ? '规则' : 'Rules',
      exact: true,
    });
    await rules.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: scenario.locale === 'zh' ? '关闭' : 'Close', exact: true })
      .click();
    await expect(rules).toBeFocused();
    await expect(
      header.getByRole('link', {
        name: scenario.locale === 'zh' ? '综合榜' : 'Overall rankings',
        exact: true,
      }),
    ).toHaveAttribute('href', '/games#game-rankings');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
    await page.evaluate(() => scrollTo(0, 0));
    const evidence = process.env.NONBIRI_GAME_PRESENTATION_EVIDENCE;
    if (evidence)
      await page.screenshot({
        path: `${evidence}/header-${scenario.locale}-${scenario.width}.png`,
        fullPage: true,
      });
    guard.assertNone();
  });
}
