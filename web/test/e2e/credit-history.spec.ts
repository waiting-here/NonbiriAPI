import { expect, test } from './test';
import {
  collectConsoleViolations,
  installLoopbackNetworkBoundary,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';
import { USER_ORIGIN } from './ports';

test('credit history filters, jumps between stable pages and fits a mobile viewport', async ({
  page,
}) => {
  await installLoopbackNetworkBoundary(page.context());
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
      created_at: 1_800_000_000 - offset - i,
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
        server_now: 1_800_000_001,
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
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect.poll(() => queries.at(-1)?.get('page')).toBe('2');
  expect(queries.at(-1)?.get('anchor')).toBe(anchor);
  await page.getByRole('button', { name: '3', exact: true }).click();
  await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(15);
  await page.getByRole('combobox', { name: 'Items per page', exact: true }).selectOption('50');
  await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(50);
  await page.getByRole('combobox', { name: 'Reason', exact: true }).selectOption('charity');
  await page.getByRole('combobox', { name: 'Money in / out' }).selectOption('expense');
  await expect.poll(() => queries.at(-1)?.get('direction')).toBe('expense');
  await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(1);
  expect(queries.at(-1)?.has('anchor')).toBe(false);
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
  consoleErrors.assertNone();
});

test.describe('Shanghai steward', () => {
  test.use({ timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
  test('a steward can retry a timed-out history without losing the separate brush balance', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1680, height: 970 });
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
      if (requests.length === 1) {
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
    await expect(page.getByText(timeout, { exact: false })).toBeVisible();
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
    const draft = await from.inputValue();
    expect(draft).not.toBe('');
    if (process.env.NONBIRI_VISUAL_DIR) {
      await page.screenshot({
        path: process.env.NONBIRI_VISUAL_DIR + '/credit-history-steward-zh.png',
        fullPage: true,
      });
    }
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await expect(page.locator('.credit-history__table tbody tr')).toHaveCount(1);
    expect(requests).toEqual([requests[0], requests[0]]);
    await expect(from).toHaveValue(draft);
    await expect(balances.first().locator('strong')).toHaveText('13');
    await expect(balances.last().locator('strong')).toHaveText('8');
    await expect(page.getByText(timeout, { exact: false })).toHaveCount(0);
  });
});
