import { expect, test } from './test';
import {
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { mockPublicConfig, mockRoleSession, collectConsoleViolations } from './support';
import { USER_ORIGIN } from './ports';
import { loanActivity, loanQuote, loanReceipt } from '../fixtures/loans';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { catalogWire } from '../../src/user/games/likes/testCatalog';

for (const scenario of [
  { locale: 'en', theme: 'light', width: 1440 },
  { locale: 'zh', theme: 'dark', width: 390 },
  { locale: 'en', theme: 'light', width: 390 },
  { locale: 'zh', theme: 'dark', width: 1440 },
] as const) {
  test(`loan disclosure and history on ${scenario.locale} ${scenario.width}`, async ({ page }) => {
    const guard = collectConsoleViolations(page);
    await page.setViewportSize({ width: scenario.width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(({ locale, theme }) => {
      localStorage.setItem('nb.lang', locale);
      localStorage.setItem('nb.theme', theme);
    }, scenario);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const activity = loanActivity(),
      writes: string[] = [],
      pages: string[] = [];
    let release!: () => void;
    const pendingQuote = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/events', (route) =>
      route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' }),
    );
    await page.route('**/api/activities**', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.pathname === '/api/activities') return route.fulfill({ json: activity });
      if (url.pathname === '/api/activities/loan/quote') {
        expect(request.postDataJSON()).toEqual({ tier: '1' });
        await pendingQuote;
        return route.fulfill({ json: loanQuote() });
      }
      if (url.pathname === '/api/activities/loan') {
        expect(request.headers()['idempotency-key']).toHaveLength(22);
        writes.push(request.postData()!);
        activity.loan.available = false;
        activity.loan.reason = 'negative_balance';
        return route.fulfill({ status: 201, json: loanReceipt() });
      }
      if (url.pathname === '/api/activities/loans') {
        pages.push(url.search);
        const size = Number(url.searchParams.get('page_size'));
        return route.fulfill({
          json: {
            data: [loanReceipt()],
            next_cursor: null,
            pagination: { page: '1', page_size: size, total_items: '1', total_pages: '1' },
          },
        });
      }
      return route.fallback();
    });
    await page.goto(`${USER_ORIGIN}/activities`);
    const zh = scenario.locale === 'zh';
    await expect(page.locator('.loan-promo__slogan')).toBeVisible();
    for (const summary of await page.locator('.activity-slot:not(.is-available) > summary').all())
      await summary.click();
    for (const width of [320, 390, 768, 1440, 2560, 3766]) {
      await page.setViewportSize({ width, height: 1000 });
      const loan = (await page.locator('.loan-card').boundingBox())!;
      const welfare = (await page.locator('.economy-welfare-card').boundingBox())!;
      const thursday = (await page.locator('.economy-thursday-card').boundingBox())!;
      const grid = (await page.locator('.economy-activities-grid').boundingBox())!;
      expect(Math.abs(loan.x - grid.x)).toBeLessThan(2);
      expect(Math.abs(loan.width - grid.width)).toBeLessThan(2);
      expect(welfare.y).toBeGreaterThanOrEqual(loan.y + loan.height);
      if (width < 768) {
        expect(thursday.y).toBeGreaterThanOrEqual(welfare.y + welfare.height);
      } else {
        expect(Math.abs(thursday.y - welfare.y)).toBeLessThan(2);
        expect(thursday.x).toBeGreaterThanOrEqual(welfare.x + welfare.width);
      }
      await expect(page.locator('.loan-promo__rules')).toBeVisible();
      await expect(page.locator('.loan-card details')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      if (process.env.NONBIRI_VISUAL_DIR && [390, 1440, 3766].includes(width)) {
        await page.screenshot({
          path: `${process.env.NONBIRI_VISUAL_DIR}/activities-${scenario.locale}-${width}.png`,
        });
        await page.locator('.loan-card').screenshot({
          path: `${process.env.NONBIRI_VISUAL_DIR}/loan-promo-${scenario.locale}-${width}.png`,
        });
        await page.evaluate(() => scrollTo(0, 0));
      }
    }
    await page.setViewportSize({ width: scenario.width, height: 900 });
    if (scenario.width === 390) {
      const header = page.locator('.economy-activities-page > .nb-page-header');
      await withEnlargedView(page, zh ? 320 : 390, 'page', async () => {
        await expectSingleLineActions(header.locator('h1'));
        await expectSingleLineActions(header.getByRole('link'));
        await expectControlsInFrame(header.locator('h1, a'), '.nb-page-header');
      });
      const choice = page.locator('.loan-promo__offer select');
      await choice.selectOption('3');
      await withEnlargedView(page, 320, 'page', async () => {
        const label = page.locator('.loan-promo__offer .nb-wrapping-select__label');
        await expect(label).toHaveText(zh ? '1,000,000 悠哉积分' : '1,000,000 Nonbiri credits');
        await expectControlsInFrame(label, '.loan-promo__offer');
        await expectSingleLineActions(label.locator('.loan-promo__amount'));
        await expectWholeWords(label, '悠哉积分|Nonbiri|credits');
        await expectControlsInFrame(page.locator('.loan-card .card-title-row > *'), '.loan-card');
        if (zh) await expectSingleLineActions(page.locator('.loan-promo__offer button:visible'), 2);
      });
      await withEnlargedView(page, 1024, 'text', async () => {
        await expectControlsInFrame(page.locator('.loan-promo__copy > *'), '.loan-promo__copy');
      });
      await choice.selectOption('1');
      expect(writes).toEqual([]);
    }
    const trigger = page.getByRole('button', { name: zh ? '我要借款' : 'Get a loan', exact: true });
    await trigger.focus();
    await trigger.press('Enter');
    await expect(trigger).toBeDisabled();
    release();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.loan-nominal')).toContainText('10,000');
    if (scenario.width === 1440) {
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
      expect(writes).toEqual([]);
      await trigger.press('Enter');
      await expect(dialog).toBeVisible();
    }
    await expect(dialog.locator('.loan-facts')).toHaveCount(0);
    const star = dialog.getByRole('button', {
      name: zh ? '查看借款明细' : 'View loan breakdown',
    });
    const box = await star.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(24);
    expect(box!.height).toBeGreaterThanOrEqual(40);
    expect(box!.width).toBeLessThanOrEqual(28);
    expect(box!.height).toBeLessThanOrEqual(40);
    if (process.env.NONBIRI_VISUAL_DIR) {
      await dialog.screenshot({
        path: `${process.env.NONBIRI_VISUAL_DIR}/loan-confirm-${scenario.locale}-${scenario.width}.png`,
      });
    }
    await star.focus();
    await page.keyboard.press('Enter');
    await expect(star).toHaveAttribute('aria-expanded', 'true');
    await expect(dialog.getByText('9,000', { exact: true })).toBeVisible();
    await expect(dialog.getByText('13,000', { exact: true })).toBeVisible();
    await expect(dialog.locator('.loan-facts dt')).toHaveText(
      zh
        ? ['本金', '手续费', '游戏积分实到', '利息', '通用积分扣减']
        : ['Principal', 'Fee', 'Game credits received', 'Interest', 'General credits deducted'],
    );
    await expect(dialog.locator('.loan-facts dd')).toHaveText([
      '10,000',
      '1,000',
      '9,000',
      '3,000',
      '13,000',
    ]);
    await expect(dialog.locator('.loan-facts')).not.toContainText('→');
    await expect(dialog.locator('.loan-details > p').last()).toBeInViewport({ ratio: 0.99 });
    await expect(dialog.locator('.loan-facts')).not.toContainText(/系数|coefficient/);
    await dialog.screenshot({ path: `../tmp/loan-details-${scenario.width}.png` });
    const confirm = dialog.getByRole('button', {
      name: zh ? '确认借款' : 'Confirm loan',
      exact: true,
    });
    if (scenario.width === 390) {
      await page.evaluate(() => {
        document.documentElement.style.zoom = '2';
      });
      await expect(confirm).toBeInViewport({ ratio: 0.99 });
      const terms = dialog.locator('.loan-details > p').last();
      await terms.evaluate((el) => el.scrollIntoView({ block: 'end', behavior: 'instant' }));
      await expect(terms).toBeInViewport({ ratio: 0.99 });
    }
    await star.click();
    await expect(dialog.locator('.loan-facts')).toHaveCount(0);
    await confirm.click();
    await expect(
      page.getByText(zh ? '借款已到账' : 'Loan received', { exact: true }),
    ).toBeVisible();
    expect(writes).toHaveLength(1);
    await expect(
      page.getByRole('button', { name: zh ? '我要借款' : 'Get a loan', exact: true }),
    ).toHaveCount(0);
    const historyTrigger = page.getByRole('button', {
      name: zh ? '借款明细' : 'Loan history',
      exact: true,
    });
    if (zh && scenario.width === 390) {
      await withEnlargedView(page, 768, 'text', async () =>
        expectSingleLineActions(historyTrigger),
      );
    }
    await historyTrigger.click();
    const history = page.getByRole('dialog');
    await expect(history.locator('.loan-facts dd')).toHaveText([
      '10,000',
      '1,000',
      '9,000',
      '3,000',
      '13,000',
    ]);
    await expect(history.locator('.loan-facts')).not.toContainText(/系数|coefficient|→/);
    await expect(history.locator('select')).toHaveCount(0);
    await expect(history.getByText(zh ? '共 1 项' : '1 item', { exact: true })).toBeVisible();
    expect(pages).toEqual(['?page=1&page_size=20']);
    expect(await history.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    const close = history.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true });
    const bottom = history.getByText(zh ? '共 1 项' : '1 item', { exact: true });
    for (const control of [bottom, close]) {
      await control.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await expect(control).toBeInViewport({ ratio: 0.99 });
    }
    await close.click();
    await expect(historyTrigger).toBeFocused();
    await page.evaluate(() => {
      document.documentElement.style.zoom = '';
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    guard.assertNone();
  });
}

for (const game of ['bidding', 'likes'] as const) {
  test(`${game} can enter with loan debt and available game credits`, async ({ page }) => {
    const guard = collectConsoleViolations(page);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const snapshot = gamesSnapshotWire();
    snapshot.balance = '-13000';
    snapshot.game_balance = '9000';
    snapshot[game].enabled = true;
    Object.values(snapshot[game].modes).forEach((mode) => {
      mode.enabled = true;
    });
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
    await page.goto(`${USER_ORIGIN}/games/${game}`);
    await expect(
      page.getByRole('button', { name: 'Pay entry and find a match', exact: true }),
    ).toBeEnabled();
    guard.assertNone();
  });
}
