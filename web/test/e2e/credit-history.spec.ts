import { expect, test } from './test';
import {
  collectConsoleViolations,
  installLoopbackNetworkBoundary,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';
import { USER_ORIGIN } from './ports';
import { withEnlargedView } from '../controls';
import { appearanceFixtures } from './appearance-fixtures';

test.use({ timezoneId: 'America/New_York' });

test('arrow keys keep the selected asset visible on a short screen', async ({ page }) => {
  await installLoopbackNetworkBoundary(page.context());
  await appearanceFixtures(page, 'amber', 'cover:h', 'user');
  await page.goto(USER_ORIGIN + '/credits');
  const group = page.locator('.credit-history__toolbar').getByRole('radiogroup');
  const options = group.getByRole('radio');
  await expect(options).toHaveCount(5);
  await withEnlargedView(page, 280, 'both', async () => {
    await page.setViewportSize({ width: 280, height: 320 });
    await options.first().focus();
    for (const key of ['ArrowRight', 'ArrowLeft']) {
      for (let i = 1; i <= 5; i++) {
        await page.keyboard.press(key);
        const current = options.nth((key === 'ArrowRight' ? i : 5 - i) % 5);
        await expect(current).toBeChecked();
        await expect(current).toBeFocused();
        await expect(group.locator('label[data-selected]')).toBeInViewport({ ratio: 0.99 });
      }
    }
  });
});

test('credit filters settle when the native date fits only at the smaller font', async ({
  page,
}) => {
  await installLoopbackNetworkBoundary(page.context());
  await appearanceFixtures(page, 'amber', 'cover:h', 'user');
  const queries: string[] = [];
  await page.route('**/api/credits/history**', (route) => {
    const asset = new URL(route.request().url()).searchParams.get('asset_type')!;
    queries.push(asset);
    return route.fulfill({
      json: {
        data: [],
        page: '1',
        page_size: 20,
        total: '0',
        total_pages: '1',
        anchor: null,
        current_balance: '0',
        game_balance: '0',
        server_now: 1798400000,
      },
    });
  });
  await page.goto(USER_ORIGIN + '/credits');
  const dates = page.locator('.credit-history .nb-date-control');
  const group = page.locator('.credit-history__toolbar').getByRole('radiogroup');
  await expect(dates).toHaveCount(2);
  await expect.poll(() => queries.at(-1)).toBe('all');
  await withEnlargedView(page, 720, 'both', async () => {
    await page.setViewportSize({ width: 720, height: 320 });
    const changes = await dates.evaluateAll(async (fields) => {
      const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await frame();
      await frame();
      let count = 0;
      const observer = new MutationObserver((records) => (count += records.length));
      for (const field of fields) observer.observe(field, { attributeFilter: ['data-compact'] });
      for (let i = 0; i < 12; i++) await frame();
      observer.disconnect();
      return count;
    });
    expect(changes).toBeLessThanOrEqual(2);
    await group.locator('label').nth(2).click();
    await expect(page).toHaveURL(/asset_type=game/);
    await expect(group.getByRole('radio').nth(2)).toBeChecked();
    await expect.poll(() => queries.at(-1)).toBe('game');
    await page.goBack();
    await expect(group.getByRole('radio').first()).toBeChecked();
  });
});

test('credit history keeps the full selected reason readable on empty results', async ({
  page,
}) => {
  await installLoopbackNetworkBoundary(page.context());
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.route('**/api/credits/history**', (route) =>
    route.fulfill({
      json: {
        data: [],
        page: '1',
        page_size: 20,
        total: '0',
        total_pages: '1',
        anchor: null,
        current_balance: '0',
        game_balance: '0',
        server_now: 1798400000,
      },
    }),
  );
  await page.route('**/api/limited-activities/picture-book/wallet', (route) =>
    route.fulfill({ json: { general: '0', sketch_paper: '0', sketch_brush: '0' } }),
  );
  await page.goto(USER_ORIGIN + '/credits');
  const reason = page.getByRole('combobox', { name: 'Reason', exact: true });
  await reason.selectOption('penalty');
  await expect(page).toHaveURL(/category=penalty/);
  await expect(page.getByText('No credit changes found', { exact: true })).toBeVisible();
  const label = page
    .locator('.credit-history .nb-wrapping-select__label')
    .filter({ hasText: 'Short-request penalties' });
  for (const [width, size] of [
    [1240, 16],
    [320, 28],
  ]) {
    await page.setViewportSize({ width, height: 810 });
    await page.evaluate((size) => (document.documentElement.style.fontSize = size + 'px'), size);
    await reason.focus();
    await expect(reason).toBeFocused();
    await expect(label).toBeVisible();
    const geometry = await label.evaluate((node) => {
      const range = new Range();
      range.selectNodeContents(node.firstChild!);
      const rects = [...range.getClientRects()];
      const box = node.getBoundingClientRect();
      return {
        lines: rects.length,
        inside: rects.every(
          (r) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.bottom <= box.bottom + 1,
        ),
        over: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(geometry.inside).toBe(true);
    expect(geometry.over).toBe(0);
    if (width === 1240) expect(geometry.lines).toBe(1);
    else expect(geometry.lines).toBeGreaterThan(1);
  }
  await reason.press('Home');
  await expect(reason).toHaveValue('');
  await expect(page).not.toHaveURL(/category=/);
});

test('credit history filters, jumps between stable pages and fits a mobile viewport', async ({
  page,
}) => {
  await installLoopbackNetworkBoundary(page.context());
  const now = new Date('2027-03-14T14:00:00Z');
  await page.clock.setFixedTime(now);
  const consoleErrors = collectConsoleViolations(page);
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const anchor = `op_${'A'.repeat(22)}`;
  const requestID = `req_${'B'.repeat(21)}A`;
  const queries: URLSearchParams[] = [];
  await page.route('**/api/credits/history**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    queries.push(params);
    const size = Number(params.get('page_size') ?? 20);
    const total = params.has('category') ? 1 : 55;
    const current = Math.min(Number(params.get('page') ?? 1), Math.ceil(total / size));
    const offset = (current - 1) * size;
    const data = Array.from({ length: Math.min(size, total - offset) }, (_, i) => ({
      operation_id: `op_${(offset + i).toString(16).padStart(21, '0')}A`,
      line: 1,
      asset_type: 'general',
      kind: params.has('category') ? 'charity_settle' : i === 1 ? 'donor_reward' : 'checkin_award',
      delta: params.has('category') ? '-0.007' : i === 1 ? '-2000.125' : '2.5',
      created_at: now.getTime() / 1000 - offset - i - 1,
      request_id: params.has('category') ? requestID : null,
    }));
    await route.fulfill({
      json: {
        data,
        page: String(current),
        page_size: size,
        total: String(total),
        total_pages: String(Math.ceil(total / size)),
        anchor,
        current_balance: '9000000000000.007',
        game_balance: '0',
        server_now: now.getTime() / 1000,
      },
    });
  });
  await page.route('**/api/limited-activities/picture-book/wallet', (route) =>
    route.fulfill({ json: { general: '0', sketch_paper: '42', sketch_brush: '8' } }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${USER_ORIGIN}/credits`);
  await expect(page.getByRole('heading', { name: 'Records' })).toBeVisible();
  await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(20);
  await expect(page.getByText('9,000,000,000,000.007', { exact: true })).toBeVisible();
  await expect(page.locator('.credit-change.is-income').first()).toHaveText('+2.5');
  await expect(page.locator('.credit-change.is-expense').first()).toHaveText('−2,000.125');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect.poll(() => queries.at(-1)?.get('page')).toBe('2');
  const results = page.locator('.credit-history__results');
  await expect(results).toBeFocused();
  await expect(results).toHaveAttribute('aria-busy', 'false');
  const top = await results
    .locator('tbody tr')
    .first()
    .evaluate((row) => row.getBoundingClientRect().top);
  const headerBottom = await page
    .locator('header')
    .first()
    .evaluate((node) => node.getBoundingClientRect().bottom);
  expect(top).toBeGreaterThanOrEqual(headerBottom);
  expect(top).toBeLessThan(170);
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(queries.at(-1)?.get('anchor')).toBe(anchor);
  await page.getByRole('button', { name: '3', exact: true }).click();
  await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(15);

  // Today is only 23 hours in New York. The shortcut must query immediately and drop page 3's anchor.
  const from = String(Date.parse('2027-03-14T05:00:00Z') / 1000);
  const to = String(Date.parse('2027-03-15T04:00:00Z') / 1000);
  const start = page.locator('.credit-history input[type="datetime-local"]').first();
  const today = page.getByRole('button', { name: 'Today', exact: true });
  await today.click();
  await expect.poll(() => queries.at(-1)?.get('from')).toBe(from);
  expect(queries.at(-1)?.get('to')).toBe(to);
  expect(queries.at(-1)?.get('page')).toBe('1');
  expect(queries.at(-1)?.has('anchor')).toBe(false);
  await expect(start).toHaveValue('2027-03-14T00:00');
  const filtered = page.url();
  await page.goBack();
  await expect(start).toHaveValue('');
  await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(15);
  await page.goForward();
  await expect(page).toHaveURL(filtered);
  await expect(start).toHaveValue('2027-03-14T00:00');
  await page.getByRole('combobox', { name: 'Items per page', exact: true }).selectOption('50');
  await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(50);
  await page.getByRole('combobox', { name: 'Reason', exact: true }).selectOption('charity');
  await page.getByRole('combobox', { name: 'Money in / out' }).selectOption('expense');
  await expect.poll(() => queries.at(-1)?.get('direction')).toBe('expense');
  await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(1);
  expect(queries.at(-1)?.has('anchor')).toBe(false);
  const combined = { from, to, category: 'charity', direction: 'expense', page_size: '50' };
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject(combined);
  expect(Object.fromEntries(queries.at(-1)!)).toMatchObject(combined);
  await page.reload();
  await expect(start).toHaveValue('2027-03-14T00:00');
  await start.clear();
  await expect(page.getByText(/to use the edited dates/)).toBeVisible();
  await today.click();
  await expect(start).toHaveValue('2027-03-14T00:00');
  await page.getByRole('button', { name: 'Clear time range' }).click();
  await expect.poll(() => queries.at(-1)?.has('from')).toBe(false);
  expect(queries.at(-1)?.has('to')).toBe(false);
  expect(queries.at(-1)?.get('category')).toBe('charity');
  expect(queries.at(-1)?.get('direction')).toBe('expense');
  await expect(start).toHaveValue('');
  await expect(page.getByRole('link', { name: 'View request' })).toHaveAttribute(
    'href',
    `/logs?request_id=${requestID}`,
  );
  for (const width of [1920, 1440, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const dates = page.locator('.credit-history input[type="datetime-local"]');
    for (const date of await dates.all()) {
      const label = await date.evaluate(
        (input: HTMLInputElement) => input.labels?.[0]?.getBoundingClientRect().bottom,
      );
      const box = (await date.boundingBox())!;
      expect(box.y - label!).toBeLessThanOrEqual(12);
      expect(box.y - label!).toBeGreaterThanOrEqual(0);
    }
    const end = (await dates.last().boundingBox())!;
    const submit = (await page.getByRole('button', { name: 'Apply filters' }).boundingBox())!;
    if (width === 390) {
      const reason = page.getByRole('combobox', { name: 'Reason', exact: true });
      expect((await reason.boundingBox())!.width).toBeGreaterThanOrEqual(end.width - 1);
    }
    if (width >= 1440) {
      expect(Math.abs(submit.y - end.y)).toBeLessThanOrEqual(3);
      expect(submit.x).toBeGreaterThan(end.x + end.width);
      const buttons = await page
        .locator('.credit-history__periods button')
        .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
      expect(new Set(buttons).size).toBe(1);
    } else {
      expect(submit.y).toBeGreaterThanOrEqual(end.y + end.height);
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      await page.evaluate(() => window.scrollTo(0, 0));
      for (const label of await page.locator('.nb-seg label').all()) {
        const bounds = await label.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
        expect(
          await label
            .locator(':scope > span:not(:has(input))')
            .evaluate(
              (node) =>
                node.scrollWidth <= node.clientWidth + 1 &&
                node.scrollHeight <= node.clientHeight + 1,
            ),
        ).toBe(true);
      }
      await page.screenshot({
        path:
          (process.env.NONBIRI_VISUAL_DIR ?? '../tmp') +
          '/credit-history-' +
          width +
          '-' +
          theme +
          '.png',
        fullPage: true,
      });
    }
  }
  const overflowing = await page.locator('body *').evaluateAll((nodes) =>
    nodes
      .filter((node) => node.getBoundingClientRect().right > window.innerWidth + 1)
      .slice(0, 12)
      .map((node) => ({
        tag: node.tagName,
        class: node.className,
        right: node.getBoundingClientRect().right,
      })),
  );
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), {
      message: JSON.stringify(overflowing),
    })
    .toBe(true);
  await expect
    .poll(() =>
      page
        .locator('.credit-history__table')
        .evaluate((table) => table.scrollWidth <= table.clientWidth),
    )
    .toBe(true);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(50);
  await expect(page.getByRole('link', { name: 'View request' })).toHaveCount(0);

  await page.setViewportSize({ width: 320, height: 844 });
  await page.addStyleTag({ content: ':root {font-size:200%!important}' });
  const regions = page.locator(
    '.records-tabs,.credit-history__periods,.credit-history__time-note,.credit-history__table,.credit-history .nb-pager,.credit-history .nb-filter__actions',
  );
  await expect(regions.first()).toBeVisible();
  await expect
    .poll(() =>
      regions.evaluateAll((els) =>
        els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
      ),
    )
    .toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  consoleErrors.assertNone();
});

test.describe('Shanghai steward', () => {
  test.use({ timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
  test('a steward can retry a timed-out history without losing the separate brush balance', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1680, height: 970 });
    await page.clock.setFixedTime(new Date('2027-01-15T17:03:00Z'));
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
    await mockRoleSession(page, 'user', 'level5');
    await mockPublicConfig(page, 'user');
    const session = userSession('level5');
    session.user.lang = 'zh';
    await page.route('**/api/session', (route) => route.fulfill({ json: session }));
    await page.route('**/api/limited-activities/picture-book/wallet', (route) =>
      route.fulfill({ json: { general: '13', sketch_paper: '0', sketch_brush: '8' } }),
    );
    const requests: string[] = [];
    const timeout = '积分记录查询超时，请稍后重试。';
    await page.route('**/api/credits/history**', async (route) => {
      requests.push(route.request().url());
      if (requests.length === 2) {
        await route.fulfill({
          status: 503,
          json: { error: { code: 'service_unavailable', message: timeout } },
        });
        return;
      }
      await route.fulfill({
        json: {
          data: [
            {
              operation_id: `op_${'A'.repeat(22)}`,
              line: 1,
              asset_type: 'general',
              kind: 'checkin_award',
              delta: '13',
              created_at: 1_800_000_000,
              request_id: null,
            },
          ],
          page: '1',
          page_size: 20,
          total: '1',
          total_pages: '1',
          anchor: `op_${'A'.repeat(22)}`,
          current_balance: '13',
          game_balance: '0',
          server_now: 1_800_000_001,
        },
      });
    });
    await page.goto(`${USER_ORIGIN}/credits`);
    await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(1);
    await expect(page.locator('.credit-history')).toContainText('Asia/Shanghai');
    const balances = page.locator('.credit-history__overview .nb-stat');
    await expect(balances).toHaveCount(3);
    await expect(balances.last()).toContainText('画笔');
    await expect(balances.last().locator('strong')).toHaveText('8');
    const tops = await balances.evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect().top),
    );
    expect(new Set(tops).size).toBe(1);
    const from = page.locator('.credit-history input[type="datetime-local"]').first();
    await page.getByRole('button', { name: '近 7 天' }).click();
    await expect(page.getByText(timeout, { exact: false })).toBeVisible();
    await expect(from).toHaveValue('2027-01-10T00:00');
    const range = new URL(requests[1]).searchParams;
    expect(range.get('from')).toBe(String(Date.parse('2027-01-09T16:00:00Z') / 1000));
    expect(range.get('to')).toBe(String(Date.parse('2027-01-16T16:00:00Z') / 1000));
    if (process.env.NONBIRI_VISUAL_DIR) {
      await page.screenshot({
        path: process.env.NONBIRI_VISUAL_DIR + '/credit-history-steward-zh.png',
        fullPage: true,
      });
    }
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(1);
    await expect.poll(() => requests.length).toBe(3);
    expect(requests[2]).toBe(requests[1]);
    await expect(from).toHaveValue('2027-01-10T00:00');
    await expect(balances.first().locator('strong')).toHaveText('13');
    await expect(balances.last().locator('strong')).toHaveText('8');
    await expect(page.getByText(timeout, { exact: false })).toHaveCount(0);
  });
});

test('credit history keeps new rewards and unfamiliar operations while filtering related reasons', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const session = userSession('user');
  session.user.lang = 'zh';
  await page.route('**/api/session', (route) => route.fulfill({ json: session }));
  await page.route('**/api/limited-activities/picture-book/wallet', (route) =>
    route.fulfill({ json: { general: '0', sketch_paper: '2', sketch_brush: '4' } }),
  );
  const groups = [
    ['site_reward', ['site_reward', 'funded_site_reward'], '站内奖励（专款）'],
    ['redemption_code', ['redemption_code', 'funded_redemption_code'], '兑换码奖励（专款）'],
    ['attendance', ['attendance_tier'], '签到活动达标奖励'],
    ['fishing', ['fishing_settle', 'fishing_payout'], '垂钓：收获奖励'],
    [
      'blackjack',
      ['blackjack_reserve', 'blackjack_settle', 'blackjack_release', 'blackjack_payout'],
      '二十一点：派彩',
    ],
    [
      'duel',
      ['duel_queue_reserve', 'duel_queue_release', 'duel_session_start', 'duel_terminal'],
      '对决：对局结算',
    ],
    ['ai_match', ['ai_ticket', 'ai_terminal'], 'AI 对局：结算'],
    ['linklink', ['linklink_refund'], '连连看：退还入场费'],
    ['rps', ['rps_refund'], '猜拳：对局退款'],
  ] as const;
  const queries: string[] = [];
  await page.route('**/api/credits/history**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const category = params.get('category') || '';
    queries.push(category);
    const kinds = groups.find(([key]) => key === category)?.[1] ?? [
      'future_credit',
      ...groups.flatMap(([, kinds]) => kinds),
    ];
    const data = kinds.map((kind, i) => ({
      operation_id: 'op_' + String(i).padStart(21, '0') + 'A',
      asset_type: 'general',
      kind,
      line: 1,
      created_at: 1800000000 - i,
      delta:
        kind === 'future_credit'
          ? '170141183460469231731687303715884105.727'
          : kind.endsWith('_reserve') || kind === 'ai_ticket'
            ? '-5'
            : '1.001',
      request_id: kind === 'future_credit' ? 'req_' + 'B'.repeat(21) + 'A' : null,
    }));
    return route.fulfill({
      json: {
        data,
        page: '1',
        page_size: 20,
        total: String(data.length),
        total_pages: '1',
        anchor: data[0].operation_id,
        current_balance: '125.125',
        game_balance: '8',
        server_now: 1800000001,
      },
    });
  });
  await page.goto(USER_ORIGIN + '/credits');
  const rows = page.locator('.credit-history__table tbody tr');
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText('其他积分变动');
  await expect(rows.first()).toContainText('+170,141,183,460,469,231,731,687,303,715,884,105.727');
  await expect(rows.getByRole('link')).toHaveCount(0);
  expect(
    await page.locator('.credit-history__table').evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({
      path: process.env.NONBIRI_VISUAL_DIR + '/credit-history-mixed.png',
      fullPage: true,
    });
  const reason = page.getByRole('combobox', { name: '变化原因', exact: true });
  for (const [category, kinds, label] of groups) {
    await reason.selectOption(category);
    await expect.poll(() => queries.at(-1)).toBe(category);
    await expect(rows).toHaveCount(kinds.length);
    await expect(rows.last()).toContainText(label);
    await expect(page).toHaveURL(new RegExp('category=' + category + '(&|$)'));
    if (category === 'site_reward') {
      await page.reload();
      await expect(reason).toHaveValue('site_reward');
      await expect(rows).toHaveCount(2);
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: process.env.NONBIRI_VISUAL_DIR + '/credit-history-funded.png',
          fullPage: true,
        });
    }
  }
  guard.assertNone();
});
