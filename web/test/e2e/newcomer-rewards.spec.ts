import { expect, test } from './test';
import { expectWholeWords, withEnlargedView } from '../controls';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { blackjackWire } from '../../src/user/games/blackjack/testFixtures';
import { catalogWire } from '../../src/user/games/likes/testCatalog';

for (const game of ['bidding', 'likes', 'blackjack'] as const) {
  for (const width of [390, 1440]) {
    test(`${game} newcomer rewards at ${width} show remaining tasks and hide completed progress`, async ({
      page,
    }) => {
      const errors = collectConsoleViolations(page);
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      await page.setViewportSize({ width, height: 900 });
      const snapshot = gamesSnapshotWire();
      await page.route('**/api/games**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/games') return route.fulfill({ json: snapshot });
        if (path.endsWith('/catalog')) return route.fulfill({ json: catalogWire() });
        if (path.endsWith('/state'))
          return route.fulfill({
            json:
              game === 'blackjack'
                ? blackjackWire()
                : { server_now: 1800000000, current: null, queue: null, latest_result: null },
          });
        return route.fallback();
      });
      await page.goto(`${USER_ORIGIN}/games/${game}`);
      const card = page.locator('.game-onboarding');
      await expect(card).toBeVisible();
      const heading = card.locator('.nb-fold > summary');
      if (game === 'likes' && width === 1440) {
        await expect(card.locator('.game-onboarding__note')).toContainText(
          '18,000 general credits available',
        );
        await expect(heading).not.toBeVisible();
        await page.setViewportSize({ width: 390, height: 900 });
      }
      await heading.click();
      await expect(card.getByRole('listitem')).toHaveCount(game === 'blackjack' ? 5 : 4);
      const total = { bidding: '10,000', likes: '18,000', blackjack: '15,000' }[game];
      await expect(heading).toContainText(`${total} general credits available`);
      await heading.click();
      await expect(card.locator('.nb-fold')).not.toHaveAttribute('open');
      await expect(card.getByRole('list')).not.toBeVisible();
      await expect(heading).toContainText(total);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await heading.click();
      await page.setViewportSize({ width, height: 900 });
      await card.screenshot({ path: `../tmp/newcomer-${game}-${width}.png` });
      if (width === 390) {
        await page.setViewportSize({ width: 320, height: 810 });
        await page.evaluate(() => {
          document.documentElement.style.zoom = '2';
        });
        await expect(heading).toBeVisible();
        const lines = await heading.locator('.nb-fold__title strong').evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
        });
        expect(lines).toBeLessThanOrEqual(2);
        expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        await heading.press('Space');
        await expect(heading).toBeFocused();
        await expect(card.getByRole('list')).not.toBeVisible();
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '32px';
        });
        for (const [w, h] of [
          [320, 810],
          [568, 320],
          [640, 360],
        ]) {
          await page.setViewportSize({ width: w, height: h });
          const dimensions = await heading.evaluate((el) => {
            const value = el.querySelector('.credit-number')!;
            const range = document.createRange();
            range.selectNodeContents(value);
            return {
              height: el.getBoundingClientRect().height,
              overflow: el.scrollWidth - el.clientWidth,
              lines: new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size,
              size: getComputedStyle(value).fontSize,
              surrounding: getComputedStyle(value.parentElement!).fontSize,
            };
          });
          expect(dimensions.height).toBeLessThanOrEqual(h);
          expect(dimensions.overflow).toBeLessThanOrEqual(1);
          expect(dimensions.lines).toBe(1);
          expect(dimensions.size).toBe(dimensions.surrounding);
        }
      }
      for (const item of snapshot.onboarding[game].items) item.completed = true;
      snapshot.onboarding[game].all_completed = true;
      await page.reload();
      await expect(card).toHaveCount(0);
      await expect(page.locator('.nb-toast--success')).toHaveCount(0);
      errors.assertNone();
    });
  }
}

for (const lang of ['en', 'zh'] as const) {
  test(`new reward notices in ${lang} keep the amount and the next close button reachable`, async ({
    page,
  }) => {
    await page.clock.install();
    await page.addInitScript((language) => localStorage.setItem('nb.lang', language), lang);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const snapshot = gamesSnapshotWire();
    await page.route('**/api/games**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/games') return route.fulfill({ json: snapshot });
      if (path.endsWith('/catalog')) return route.fulfill({ json: catalogWire() });
      if (path.endsWith('/state'))
        return route.fulfill({
          json: { server_now: 1800000000, current: null, queue: null, latest_result: null },
        });
      return route.fallback();
    });
    await page.goto(USER_ORIGIN + '/games/likes');
    await expect(page.locator('.game-onboarding')).toBeVisible();
    const notices = page.locator('.nb-toast--success');
    const award = async () => {
      for (const task of snapshot.onboarding.likes.items) {
        if (task.key.startsWith('standard_')) task.completed = true;
      }
      await page.clock.fastForward(10_400);
      await expect(notices).toHaveCount(2);
    };
    // Exercise text zoom both before and after the first rewards arrive.
    if (lang === 'zh') await award();
    await withEnlargedView(page, 320, 'text', async () => {
      if (lang === 'en') await award();
      const close = notices.first().getByRole('button');
      await expect(notices.first().locator('.credit-number')).toHaveText('10,000');
      if (lang === 'zh') await expect(notices.first()).toContainText('通用积分');
      await expectWholeWords(notices, '通用积分|新人奖励|[A-Za-z]{3,}|[0-9,]+');
      await expect(close).toBeInViewport({ ratio: 1 });
      await close.focus();
      await page.keyboard.press('Enter');
      await expect(notices).toHaveCount(1);
      await expect(notices.first().locator('.credit-number')).toHaveText('5,000');
      await expect(close).toBeFocused();
      await expect(close).toBeInViewport({ ratio: 1 });
      await page.clock.fastForward(6000);
      await expect(notices).toHaveCount(1);
      await page.keyboard.press('Space');
      await expect(notices).toHaveCount(0);
    });
  });
}
