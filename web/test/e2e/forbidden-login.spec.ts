import { test, expect } from './test';
import { mockJson, mockPublicConfig } from './support';
import { USER_ORIGIN } from './ports';
import { expectWholeWords, withEnlargedView } from '../controls';

test('a denied login opens the branded public 403 page without starting another login', async ({
  page,
}) => {
  const errors: { type: string; length: number }[] = [];
  page.on('console', (message) => {
    if (message.type() !== 'error' && message.type() !== 'warning') return;
    if (
      message.type() === 'error' &&
      message.text() ===
        'Failed to load resource: the server responded with a status of 401 (Unauthorized)' &&
      message.location().url === USER_ORIGIN + '/api/auth/access-denied-reasons'
    )
      return;
    errors.push({ type: message.type(), length: message.text().length });
  });
  page.on('pageerror', (error) => errors.push({ type: 'pageerror', length: error.message.length }));
  await mockPublicConfig(page, 'user');
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/auth/access-denied-reasons',
    status: 401,
    body: { error: { code: 'unauthorized', message: 'Synthetic expired explanation grant.' } },
  });
  const authRequests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^\/api\/(auth(?:\/|$)|session$|me$)/.test(url.pathname)) {
      authRequests.push(request.method() + ' ' + url.pathname + url.search);
    }
  });
  await page.goto(`${USER_ORIGIN}/access-denied`);
  await expect(page.locator('[data-error-kind="403"]')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign-in status' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Access not allowed' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Back to home' })).toBeVisible();
  await expect(
    page.getByText('Return home and sign in with Discord again to check your access.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Current access restriction reasons' }),
  ).toHaveCount(0);
  await expect(page.getByText('Synthetic expired explanation grant.', { exact: true })).toHaveCount(
    0,
  );
  expect(authRequests).toEqual(['GET /api/auth/access-denied-reasons']);
  expect(errors).toEqual([]);
});

test('keeps the explanation and paging action readable on a zoomed narrow screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 650 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockPublicConfig(page, 'user');
  await page.route('**/api/auth/access-denied-reasons**', (route) => {
    const next = new URL(route.request().url()).searchParams.get('cursor') === 'more';
    return route.fulfill({
      json: {
        restricted: true,
        items: [
          {
            kind: 'blacklist_note',
            reason: next ? 'Second note' : 'First note\nAnother line',
            started_at: 1,
            ends_at: null,
          },
        ],
        next_cursor: next ? undefined : 'more',
      },
    });
  });
  await page.goto(`${USER_ORIGIN}/access-denied`);
  const reasons = page.getByRole('region', { name: '当前访问限制原因' });
  const more = reasons.getByRole('button', { name: '加载更多说明' });
  await expect(more).toBeEnabled();
  await expect(page.getByRole('heading', { level: 1, name: '无权访问' })).toBeVisible();
  await page.evaluate(async () => {
    document.documentElement.style.zoom = '2';
    await document.fonts.ready;
  });
  await withEnlargedView(page, 280, 'both', async () => {
    await expectWholeWords(reasons.locator('p'), '开始|结束|时间|设定');
  });
  await more.focus();
  const lines = await more.evaluate((button) => {
    // The label may include optional word breaks. Count text lines, not wrapper boxes.
    const words = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    const tops: number[] = [];
    const range = document.createRange();
    while (words.nextNode()) {
      range.selectNodeContents(words.currentNode);
      for (const box of range.getClientRects()) {
        if (box.width > 0 && !tops.some((top) => Math.abs(top - box.top) < 2)) tops.push(box.top);
      }
    }
    return tops.length;
  });
  expect(lines).toBe(1);
  await expect(more).toBeInViewport({ ratio: 0.95 });
  await more.press('Enter');
  await expect(reasons.getByText('Second note')).toBeVisible();
  await expect(reasons.getByRole('article')).toHaveCount(2);
  await expect(more).toHaveCount(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
});

test('expired and cleared login explanations keep the next step readable', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockPublicConfig(page, 'user');
  let expired = true;
  await page.route(USER_ORIGIN + '/api/auth/access-denied-reasons', (route) =>
    expired
      ? route.fulfill({
          status: 401,
          json: { error: { code: 'unauthorized', message: 'Expired.' } },
        })
      : route.fulfill({ json: { restricted: false, items: [] } }),
  );
  for (const missing of [true, false]) {
    expired = missing;
    await page.goto(USER_ORIGIN + '/access-denied');
    const status = page.locator('.notice-page p[role=status]');
    await expect(status).toContainText(missing ? 'Discord' : '解除');
    await withEnlargedView(page, 280, 'both', async () => {
      await expectWholeWords(status, '首页|登录|重新|核对|访问|权限|限制|解除|Discord');
    });
  }
});
