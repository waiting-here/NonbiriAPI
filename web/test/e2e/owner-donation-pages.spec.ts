import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test } from './test';
import { USER_ORIGIN } from './ports';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { expectWholeWords, withEnlargedView } from '../controls';
import en from '../../src/user/i18n/en.json' with { type: 'json' };
import zh from '../../src/user/i18n/zh.json' with { type: 'json' };
import commonEn from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import commonZh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };

const NOW = 1_800_000_000;
const source = {
  kind: 'custom',
  connector_type: 'openai-compatible',
  base_url: `https://controlled.example/v1/${'long-source-'.repeat(20)}`,
};
const counts = {
  available: '0',
  rate_limited: '0',
  pending: '1',
  disabled: '0',
  suspended: '0',
  exhausted: '0',
  expired: '0',
  ended: '0',
};
function summary(index: number) {
  return {
    id: String(index),
    status: index === 2 || index === 3 ? 'approved' : 'pending',
    revision: '1',
    description: index === 21 ? 'needle submission' : `Submission ${index}`,
    review_result:
      index === 2 || index === 3 ? { decision: 'approve', reason: '', reviewed_at: NOW } : null,
    created_at: NOW,
    updated_at: NOW,
    key_count: index === 21 ? '21' : '1',
    state_counts: {
      ...counts,
      pending: index === 21 ? '21' : index === 2 || index === 3 ? '0' : '1',
      available: index === 2 ? '1' : '0',
      exhausted: index === 3 ? '1' : '0',
    },
    source_count: '1',
    sources: [source],
  };
}
function key(
  index: number,
  limits: Record<'price' | 'calls' | 'tokens', string | null> = {
    price: null,
    calls: null,
    tokens: null,
  },
) {
  return {
    review: { required: false, revision: null, material_available: false },
    id: String(index),
    key_id: String(index),
    donation_id: '21',
    donation_revision: '1',
    endpoint_key_id: String(index + 100),
    display_head: `head${index}`,
    display_tail: 'tail',
    safe_source: source,
    physical_enabled: false,
    charity_state: 'pending',
    limits,
    usage: {
      price_used: '0',
      price_inflight: '0',
      calls_used: '0',
      calls_inflight: '0',
      tokens_used: '0',
      tokens_inflight: '0',
    },
    token_reserve: 0,
    expires_at: null,
    failure_disable_threshold: '10',
    smart_backoff: null,
    streak: { generation: '1', count: '0', failure_disabled: false },
    ended_reason: null,
    rule_count: '0',
    rules: [],
  };
}
function detail(
  rows: (Omit<ReturnType<typeof key>, 'expires_at'> & { expires_at: number | null })[],
  status = 'pending',
) {
  const header = Object.fromEntries(
    Object.entries(summary(21)).filter(
      ([name]) => !['key_count', 'state_counts', 'source_count', 'sources'].includes(name),
    ),
  );
  const keys = rows.map((item) =>
    Object.fromEntries(
      Object.entries(item).filter(
        ([name]) =>
          !['key_id', 'donation_id', 'donation_revision', 'rule_count', 'rules'].includes(name),
      ),
    ),
  );
  return { ...header, status, keys };
}

function pageWindow(rows: unknown[], params: URLSearchParams) {
  const size = Number(params.get('page_size'));
  const total = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.min(Number(params.get('page')), total);
  return {
    data: rows.slice((page - 1) * size, page * size),
    next_cursor: null,
    pagination: {
      page: String(page),
      page_size: size,
      total_items: String(rows.length),
      total_pages: String(total),
    },
  };
}

for (const [width, locale, theme] of [
  [320, 'en', 'light'],
  [390, 'zh', 'dark'],
  [1280, 'en', 'dark'],
] as const) {
  test(`owner donation pages preserve nested selection and return at ${width} ${locale} ${theme}`, async ({
    page,
  }) => {
    const copy = (locale === 'en' ? en : zh).user.charity;
    const common = (locale === 'en' ? commonEn : commonZh).common;
    const errors = collectConsoleViolations(page);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(
      ({ locale, theme }) => {
        localStorage.setItem('nb.lang', locale);
        localStorage.setItem('nb.theme', theme);
      },
      { locale, theme },
    );
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    const reads: string[] = [];
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== USER_ORIGIN) {
        await route.fallback();
        return;
      }
      if (url.pathname === '/api/charity/models') {
        await route.fulfill({
          json: url.searchParams.has('page')
            ? {
                models: [],
                pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
                donation_intake: 'closed',
                server_now: NOW,
              }
            : { state: 'no_models', models: [], donation_intake: 'closed', server_now: NOW },
        });
        return;
      }
      if (!url.pathname.startsWith('/api/donations')) {
        await route.fallback();
        return;
      }
      expect(request.method()).toBe('GET');
      reads.push(url.pathname + url.search);
      if (url.pathname === '/api/donations/21') {
        await route.fulfill({ json: detail(Array.from({ length: 21 }, (_, i) => key(i + 1))) });
        return;
      }
      expect(url.searchParams.has('page')).toBe(true);
      expect(url.searchParams.has('cursor')).toBe(false);
      if (url.pathname === '/api/donations/21/uses') {
        expect(url.searchParams.get('page_size')).toBe('100');
        if (url.searchParams.has('donation_key_id')) {
          expect(url.searchParams.has('donation_key_ids')).toBe(false);
          expect(url.searchParams.get('donation_key_id')).toBe('21');
        } else {
          expect(url.searchParams.get('donation_key_ids')?.split(',')).toHaveLength(5);
        }
        await route.fulfill({ json: pageWindow([], url.searchParams) });
        return;
      }
      if (url.pathname === '/api/donations') {
        const rows = url.searchParams.get('q')
          ? [summary(21)]
          : Array.from({ length: 21 }, (_, index) => summary(index + 1));
        await route.fulfill({ json: pageWindow(rows, url.searchParams) });
        return;
      }
      if (url.pathname === '/api/donations/21/keys') {
        await route.fulfill({
          json: pageWindow(
            Array.from({ length: 21 }, (_, index) => key(index + 1)),
            url.searchParams,
          ),
        });
        return;
      }
      throw new Error(`Unexpected owner request: ${url.pathname}`);
    });
    await page.goto(`${USER_ORIGIN}/charity?tab=donations`);
    const panel = page.locator('.economy-owner-pages');
    await expect(panel.getByText('Submission 1', { exact: true })).toBeVisible();
    expect(reads.some((path) => path.includes('/keys'))).toBe(false);
    const exhausted = panel
      .locator('.economy-donation-summary')
      .filter({ hasText: 'Submission 3' });
    await exhausted.locator('summary').filter({ hasText: copy.presentation.sourceDetails }).click();
    await expect(exhausted).toContainText(copy.keyState.exhausted);
    if (process.env.NONBIRI_VISUAL_DIR) {
      await mkdir(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
      await page.screenshot({
        path: resolve(
          process.env.NONBIRI_VISUAL_DIR,
          `owner-states-${width}-${locale}-${theme}.png`,
        ),
      });
    }

    await panel.getByRole('button', { name: common.next, exact: true }).click();
    await expect(panel.getByText('needle submission', { exact: true })).toBeInViewport();
    await expect(panel.locator('[data-page-results]')).toBeFocused();
    const search = panel.getByRole('searchbox');
    await search.focus();
    await page.keyboard.insertText('🐋'.repeat(129));
    expect(Array.from(await search.inputValue())).toHaveLength(129);
    await expect(search).toHaveAccessibleDescription(/128/);
    await search.press('Enter');
    await expect(page).not.toHaveURL(/donation_q=/);
    await search.fill('needle');
    await panel.getByRole('button', { name: common.search, exact: true }).click();
    await expect(page).toHaveURL(/donation_q=needle/);
    await panel.getByRole('link', { name: copy.manageDonation, exact: true }).click();
    await expect(page).toHaveURL(/\/charity\/donations\/21/);
    const keys = page.locator('.economy-owner-keys');
    await expect(keys.getByText('head1…tail', { exact: true })).toBeVisible();
    const serviceReads = () => reads.filter((path) => path.startsWith('/api/donations/21/uses?'));
    await expect.poll(() => serviceReads().length).toBe(4);
    const requestedIds = serviceReads().flatMap((path) =>
      new URL(path, USER_ORIGIN).searchParams.get('donation_key_ids')!.split(',').map(Number),
    );
    expect(requestedIds.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    await keys.getByRole('button', { name: common.next, exact: true }).click();
    await expect(keys.getByText('head21…tail', { exact: true })).toBeInViewport();
    await expect.poll(() => serviceReads().length).toBe(5);
    await page.reload();
    await expect(keys.getByText('head21…tail', { exact: true })).toBeVisible();
    const layout = await page.evaluate(() => ({
      width: innerWidth,
      scroll: document.documentElement.scrollWidth,
      overflow: Array.from(document.querySelectorAll('main *'))
        .filter(
          (node) =>
            node.getBoundingClientRect().right > innerWidth + 1 &&
            node.getBoundingClientRect().right <= document.documentElement.scrollWidth + 1,
        )
        .slice(0, 8)
        .map((node) => ({
          tag: node.tagName,
          className: node.className,
          text: node.textContent?.slice(0, 70),
          parent: node.parentElement?.className,
          right: node.getBoundingClientRect().right,
        })),
    }));
    expect(layout.scroll, JSON.stringify(layout.overflow)).toBeLessThanOrEqual(layout.width);
    if (width < 640) {
      const previous = keys.getByRole('button', { name: common.previous, exact: true });
      const next = keys.getByRole('button', { name: common.next, exact: true });
      const root = page.locator('html');
      const oldSize = await root.evaluate((node) => {
        const size = node.style.fontSize;
        node.style.fontSize = '24px';
        return size;
      });
      await expect(previous).toBeVisible();
      await expect(next).toBeVisible();
      const left = (await previous.boundingBox())!;
      const right = (await next.boundingBox())!;
      expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(1);
      expect(left.x + left.width).toBeLessThanOrEqual(right.x);
      expect(right.x + right.width).toBeLessThanOrEqual(width);
      await root.evaluate((node, size) => {
        node.style.fontSize = size;
      }, oldSize);
      for (const navigation of await keys
        .getByRole('navigation', { name: common.pagination })
        .all()) {
        const controls = await navigation.locator('.nb-pager__pages button:visible').all();
        const jump = navigation.getByRole('textbox', {
          name: common.pageControls.jump,
          exact: true,
        });
        if (await jump.isVisible()) controls.push(jump);
        const boxes = await Promise.all(controls.map((control) => control.boundingBox()));
        expect(
          boxes.every((box) => box && box.width > 0 && box.x >= 0 && box.x + box.width <= width),
        ).toBe(true);
        expect(boxes.every((box) => box && box.height >= 40)).toBe(true);
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            const first = boxes[i]!,
              second = boxes[j]!;
            expect(
              first.x + first.width <= second.x ||
                second.x + second.width <= first.x ||
                first.y + first.height <= second.y ||
                second.y + second.height <= first.y,
            ).toBe(true);
          }
        }
      }
    }
    if (process.env.NONBIRI_VISUAL_DIR) {
      await mkdir(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
      await page.screenshot({
        path: resolve(
          process.env.NONBIRI_VISUAL_DIR,
          `owner-donations-${width}-${locale}-${theme}.png`,
        ),
        fullPage: true,
      });
    }
    await page.getByRole('link', { name: copy.backToDonations, exact: true }).click();
    await expect(page).toHaveURL(/donation_q=needle/);
    await expect(panel.getByText('needle submission', { exact: true })).toBeVisible();
    expect(reads.every((path) => !path.includes('limit='))).toBe(true);
    await page.goto(`${USER_ORIGIN}/charity?tab=donate`);
    await expect(page.getByText(copy.intakeState.closed, { exact: true })).toBeVisible();
    await expect(page.locator('.economy-donation-composer')).toHaveCount(0);
    if (process.env.NONBIRI_VISUAL_DIR)
      await page.screenshot({
        path: resolve(
          process.env.NONBIRI_VISUAL_DIR,
          `donation-closed-${width}-${locale}-${theme}.png`,
        ),
        fullPage: true,
      });

    errors.assertNone();
  });
}

test('a donor finds duplicate masks across pages and goes straight to a key from a stale link', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const items = Array.from({ length: 23 }, (_, index) => ({
    ...key(index + 1),
    ...(index === 1 || index === 21 ? { display_head: 'shared' } : {}),
    ...(index === 0 ? { charity_state: 'expired', expires_at: 2 } : {}),
  }));
  const keys = page.locator('.economy-owner-keys');
  const reads: string[] = [];
  await page.route('**/api/donations/21**', async (route) => {
    const url = new URL(route.request().url());
    expect(route.request().method()).toBe('GET');
    if (url.pathname === '/api/donations/21') return route.fulfill({ json: detail(items) });
    if (url.pathname === '/api/donations/21/uses')
      return route.fulfill({ json: pageWindow([], url.searchParams) });
    expect(url.pathname).toBe('/api/donations/21/keys');
    const view = url.searchParams.get('view');
    reads.push(url.search);
    const visible = items.filter(
      (row) => view === 'all' || (row.charity_state === 'expired') === (view === 'ended'),
    );
    await route.fulfill({ json: pageWindow(visible, url.searchParams) });
  });
  const url = USER_ORIGIN + '/charity/donations/21?donation_keys_view=current&donation_keys_page=1';
  await page.goto(url + '&donation_key=22');
  const focused = keys.locator('.economy-donation-key.is-selected');
  await expect(focused.getByRole('heading', { name: /shared…tail/ })).toBeInViewport();
  await expect(page).toHaveURL(/donation_keys_page=2/);
  await expect(focused.locator('.donation-key-details')).toHaveAttribute('open', '');
  const initialReads = reads.length;
  const selectedHeading = focused.getByRole('heading', { name: /shared…tail/ });
  await expect(selectedHeading).toBeFocused();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(selectedHeading).toBeInViewport({ ratio: 0.98 });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(selectedHeading).toBeInViewport({ ratio: 0.98 });
  const jump = keys.getByRole('searchbox', { name: 'Find a key' });
  await jump.fill('no such source');
  await expect(keys.getByText('No matching keys in this view.')).toBeVisible();
  await jump.fill('shared…tail');
  await expect(keys.getByRole('button', { name: /shared…tail/ })).toHaveCount(2);
  await expect(keys.getByRole('button', { name: /^#1 · / })).toHaveCount(0);
  expect(reads).toHaveLength(initialReads);
  await keys.getByRole('button', { name: /^#2 · shared…tail/ }).click();
  await expect(page).toHaveURL(/donation_key=2(?:&|$)/);
  await expect(page).toHaveURL(/donation_keys_page=1/);
  await expect(focused).toContainText('shared…tail');
  await expect(focused.getByRole('heading', { name: /shared…tail/ })).toBeFocused();
  await expect(jump).toHaveValue('');
  const panel = focused.locator('.donation-key-details');
  const threshold = panel.getByLabel(commonEn.common.failurePolicy.label);
  await threshold.fill('17');
  await panel.locator(':scope > summary').click();
  await expect(threshold).toBeHidden();
  await jump.fill('#2');
  await jump.press('Enter');
  await expect(threshold).toHaveValue('17');
  await expect(focused.getByRole('heading', { name: /shared…tail/ })).toBeFocused();
  await jump.fill('#3');
  await jump.press('Enter');
  await expect(focused.getByRole('heading', { name: /head3…tail/ })).toBeFocused();
  await expect(focused.getByLabel(commonEn.common.failurePolicy.label)).toHaveValue('10');
  await jump.fill('#2');
  await jump.press('Enter');
  await expect(threshold).toHaveValue('17');
  await expect(focused.getByRole('heading')).toBeInViewport();
  await keys.getByRole('button', { name: commonEn.common.next, exact: true }).click();
  await expect(page).toHaveURL(/donation_keys_page=2/);
  await expect(page).not.toHaveURL(/donation_key=/);
  await expect(focused).toHaveCount(0);
  await expect(keys.locator('.economy-donation-key h4').first()).toBeInViewport();
  await expect(keys.locator('[data-page-results]')).toBeFocused();
  await page.goto(url + '&donation_key=99');
  await expect(keys.getByText(commonEn.common.operations.charity.selectedKeyMissing)).toBeVisible();
  await expect(focused).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
});

test('the empty ended view gains keys as they expire without losing the selected filter', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await page.clock.install({ time: new Date('2040-04-01T23:59:00Z') });
  await page.clock.pauseAt(new Date('2040-04-02T00:00:00Z'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  let now = NOW;
  const views: string[] = [];
  const times = [NOW + 8, NOW + 16];
  await page.route('**/api/donations/21**', async (route) => {
    const url = new URL(route.request().url());
    expect(route.request().method()).toBe('GET');
    const headers = { Date: new Date(now * 1000).toUTCString() };
    const rows = times.map((time, i) => ({
      ...key(i + 1),
      expires_at: time,
      charity_state: time <= now ? 'expired' : 'pending',
    }));
    const next = times.find((time) => time > now);
    if (url.pathname === '/api/donations/21') {
      await route.fulfill({ headers, json: detail(rows, next ? 'pending' : 'expired') });
      return;
    }
    if (url.pathname === '/api/donations/21/keys') {
      const filter = url.searchParams.get('view')!;
      views.push(filter);
      const visible = rows.filter(
        (item) => filter === 'all' || item.expires_at <= now === (filter === 'ended'),
      );
      await route.fulfill({
        headers,
        json: {
          ...pageWindow(visible, url.searchParams),
          refresh_at: filter === 'all' ? undefined : next,
        },
      });
      return;
    }
    if (url.pathname === '/api/donations/21/uses') {
      await route.fulfill({ json: pageWindow([], url.searchParams) });
      return;
    }
    await route.fallback();
  });
  await page.goto(USER_ORIGIN + '/charity/donations/21?donation_keys_view=ended');
  const keys = page.getByRole('region', { name: 'View donated keys' });
  const waitForText = (pattern: RegExp) =>
    expect
      .poll(async () => {
        await page.clock.runFor(25);
        return keys.getByText(pattern).count();
      })
      .toBe(1);
  await waitForText(/No keys have ended/);
  await expect(keys).not.toContainText('No resource details remain');
  for (const [index, time] of times.entries()) {
    now = time;
    await page.clock.fastForward(8000);
    await waitForText(new RegExp(`head${index + 1}…tail`));
    await expect(keys.getByRole('tab', { name: 'Ended', selected: true })).toBeVisible();
    await expect(keys).not.toContainText('No keys have ended');
    await expect(keys.getByRole('button', { name: 'Save failure policy' })).toHaveCount(0);
    await expect(keys.getByText('The disable threshold was 10 when sharing ended.')).toHaveCount(
      index + 1,
    );
    if (index === 0) {
      await expect(keys.getByText('Donation key expired', { exact: true })).toBeVisible();
      await expect(keys).not.toContainText('Not ended');
    }
  }
  await page.clock.fastForward(15000);
  expect(views).toEqual(['ended', 'ended', 'ended']);
});

for (const language of ['zh', 'en'] as const) {
  test(`donation limits keep the full amount and unit inside the key card at high zoom in ${language}`, async ({
    page,
  }) => {
    await page.addInitScript((locale) => localStorage.setItem('nb.lang', locale), language);
    const unit = (language === 'zh' ? commonZh : commonEn).common.creditsUnit;
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    const base = key(1, { price: '8999999999999.999', calls: '9000000000000000', tokens: null });
    const items = [
      {
        ...base,
        physical_enabled: true,
        charity_state: 'available',
        usage: { ...base.usage, price_used: '1234567.89', price_inflight: '0.001' },
      },
    ];
    await page.route('**/api/donations/21**', async (route) => {
      const url = new URL(route.request().url());
      expect(route.request().method()).toBe('GET');
      if (url.pathname === '/api/donations/21')
        return route.fulfill({ json: detail(items, 'approved') });
      if (url.pathname === '/api/donations/21/uses')
        return route.fulfill({ json: pageWindow([], url.searchParams) });
      expect(url.pathname).toBe('/api/donations/21/keys');
      await route.fulfill({ json: pageWindow(items, url.searchParams) });
    });
    await page.goto(USER_ORIGIN + '/charity/donations/21?donation_key=1');
    const limits = page.locator('.economy-donation-key .economy-key-details');
    await expect(limits).toBeVisible();
    if ((await limits.getAttribute('open')) === null) await limits.locator('summary').click();
    const amounts = limits.locator('.economy-limit-values');
    await expect(amounts.first().locator('.nb-amount')).toHaveText([
      `8,999,999,999,999.999 ${unit}`,
      `1,234,567.89 ${unit}`,
      `0.001 ${unit}`,
    ]);
    await expect(amounts.nth(1)).toContainText('9,000,000,000,000,000');
    for (const width of [393, 280]) {
      await withEnlargedView(page, width, 'both', async () => {
        await expectWholeWords(amounts.locator('.nb-amount__unit'), unit);
        const overflow = await amounts.evaluateAll((rows) => {
          const root = document.documentElement;
          return Math.max(
            root.scrollWidth - root.clientWidth,
            ...rows.map((row) => row.scrollWidth - row.clientWidth),
          );
        });
        expect(overflow).toBeLessThanOrEqual(1);
      });
    }
  });
}

test('an unavailable donation contains the return link with enlarged text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 820 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  await page.route('**/api/donations/51', (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: 'not_found', message: 'Unavailable.' } },
    }),
  );
  await page.goto(USER_ORIGIN + '/charity/donations/51');
  const state = page.locator('.empty-state');
  const link = state.getByRole('link', { name: en.user.charity.backToDonations });
  await expect(link).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  const bounds = await state.evaluate((element) => {
    const frame = element.getBoundingClientRect();
    const target = element.querySelector('a')!.getBoundingClientRect();
    return Math.max(
      frame.left - target.left,
      target.right - frame.right,
      element.scrollWidth - element.clientWidth,
    );
  });
  expect(bounds).toBeLessThanOrEqual(1);
  await link.click();
  await expect(page).toHaveURL(USER_ORIGIN + '/charity?tab=donations');
});
