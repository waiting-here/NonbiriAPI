import { chatProjection, credentialGrant, endpointScope } from '../fixtures/resourceScopes';
import { resolve } from 'node:path';
import { numberedPage, numberedResponse } from './numbered-fixtures';
import { createOptions, mockConnectionResources } from './connection-fixtures';
import commonCopy from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import userCopy from '../../src/user/i18n/en.json' with { type: 'json' };
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertResponsiveOperationTables,
  assertReadableSelection,
  collectConsoleViolations,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';
import { expect, test, type Page } from './test';
import {
  clickDisclosure,
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';

type Locale = 'en' | 'zh';
const NOW = 1_800_000_000;
const DONATION_STATES = [
  'available',
  'rate_limited',
  'pending',
  'disabled',
  'suspended',
  'exhausted',
  'expired',
  'ended',
] as const;
const SOURCE_KEY = `dsg_${'A'.repeat(43)}`;

async function prepare(
  page: Page,
  station: 'user' | 'admin',
  locale: Locale = 'en',
  fullSteward = false,
) {
  const guard = collectConsoleViolations(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(
    ({ locale }) => {
      localStorage.setItem('nb.lang', locale);
      localStorage.setItem('nb.theme', locale === 'zh' ? 'dark' : 'light');
    },
    { locale },
  );
  await mockPublicConfig(page, station);
  await mockRoleSession(page, station, fullSteward ? 'level6' : station);
  if (station === 'user')
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/endpoint-create-options',
      body: createOptions,
    });
  await page.route(/\/donations\/[1-9][0-9]*\/uses\?/, async (route) => {
    expect(route.request().method()).toBe('GET');
    const url = new URL(route.request().url());
    await route.fulfill({ json: numberedPage([], url.searchParams) });
  });
  if (station === 'user') {
    const session = userSession(fullSteward ? 'level6' : 'user');
    session.user.lang = locale;
    for (const path of ['/api/session', '/api/me'])
      await mockJson(page, { origin: USER_ORIGIN, method: 'GET', path, body: session });
  } else {
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/maintenance',
      body: { enabled: false, revision: '1' },
    });
  }
  return guard;
}

async function screenshot(page: Page, name: string) {
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({
      path: resolve(process.env.NONBIRI_VISUAL_DIR, `${name}.png`),
      fullPage: true,
    });
}

async function fitsPage(page: Page) {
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
}

function publicModel(index: number) {
  const token = index % 2 === 0;
  const provider = 'Provider-' + 'p'.repeat(index === 2 ? 50 : 4);
  const model = `model-${index}-` + 'm'.repeat(index === 2 ? 50 : 4);
  return {
    recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
    effective_discount: { source: 'fixed', percent: 80, next_change_at: null },

    model_types: ['chat_completions', 'embeddings'],
    id: String(index),
    provider,
    model,
    full_name: `[公益]${provider}/${model}`,
    pricing: token
      ? {
          current_user_price_milli: null,
          current_user_prices_milli: {
            uncached_input: '8000000',
            cache_write_input: '8000000',
            cache_read_input: '1280000',
            output: '24000000',
          },

          mode: 'per_token',
          user_price_milli: null,
          discounted_user_price_milli: null,
          user_prices_milli: {
            uncached_input: '10000000',
            cache_write_input: '10000000',
            cache_read_input: '1600000',
            output: '30000000',
          },
          discounted_user_prices_milli: {
            uncached_input: '8000000',
            cache_write_input: '8000000',
            cache_read_input: '1280000',
            output: '24000000',
          },
        }
      : {
          current_user_price_milli: '98765431210',
          current_user_prices_milli: null,

          mode: 'per_request',
          user_price_milli: '123456789012',
          discounted_user_price_milli: '98765431210',
          user_prices_milli: null,
          discounted_user_prices_milli: null,
        },
    discount: {
      enabled: true,
      percent: 80,
      start_at: index % 3 === 0 ? NOW + 3600 : NOW - 3600,
      end_at: NOW + 7200,
    },
  };
}

function catalogModel(model: Record<string, unknown>, levelAllowed = true) {
  return {
    ...model,
    public_description: '',
    enabled: true,
    allowed_levels: levelAllowed ? [1, 2, 3, 4, 5] : [2, 3, 4, 5],
    level_allowed: levelAllowed,
    availability: levelAllowed ? 'available' : 'level_denied',
    currently_available: true,
    available_types: model.model_types,
    available_for_me: levelAllowed,
    usable_types: levelAllowed ? model.model_types : [],
  };
}

function catalogPage(
  models: Record<string, unknown>[],
  donationIntake: 'open' | 'closed',
  serverNow = NOW,
  levelAllowed: (model: Record<string, unknown>) => boolean = () => true,
) {
  return {
    models: models.map((model) => catalogModel(model, levelAllowed(model))),
    pagination: {
      page: '1',
      page_size: 20,
      total_items: String(models.length),
      total_pages: '1',
    },
    donation_intake: donationIntake,
    server_now: serverNow,
  };
}

function donationPageItem(donation: Record<string, unknown>): Record<string, unknown> {
  const keys = Array.isArray(donation.keys)
    ? donation.keys.filter(
        (entry): entry is Record<string, unknown> =>
          entry !== null && typeof entry === 'object' && !Array.isArray(entry),
      )
    : [];
  const stateCounts = Object.fromEntries(DONATION_STATES.map((state) => [state, '0'])) as Record<
    string,
    string
  >;
  const sources: Record<string, unknown>[] = [];
  for (const key of keys) {
    if (typeof key.charity_state === 'string' && Object.hasOwn(stateCounts, key.charity_state)) {
      stateCounts[key.charity_state] = String(Number(stateCounts[key.charity_state]) + 1);
    }
    if (
      key.safe_source !== null &&
      typeof key.safe_source === 'object' &&
      !Array.isArray(key.safe_source) &&
      !sources.some((source) => JSON.stringify(source) === JSON.stringify(key.safe_source))
    ) {
      sources.push(key.safe_source as Record<string, unknown>);
    }
  }
  const owner = donation.owner;
  return {
    id: donation.id,
    status: donation.status,
    revision: donation.revision,
    description: donation.description,
    review_result: donation.review_result,
    created_at: donation.created_at,
    updated_at: donation.updated_at,
    key_count: String(keys.length),
    state_counts: stateCounts,
    source_count: String(sources.length),
    sources,
    handling: donation.handling,
    reviewer: donation.reviewer ?? null,
    owner: owner === null || typeof owner !== 'object' || Array.isArray(owner) ? null : owner,
  };
}

function donationKeyPageItem(
  donation: Record<string, unknown>,
  key: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...key,
    donation_id: donation.id,
    key_id: key.id,
    donation_revision: donation.revision,
    rule_count: '0',
    rules: [],
    handling: donation.handling,
  };
}

function ownerDonationPageItem(donation: Record<string, unknown>): Record<string, unknown> {
  const keys = Array.isArray(donation.keys)
    ? donation.keys.filter(
        (entry): entry is Record<string, unknown> =>
          entry !== null && typeof entry === 'object' && !Array.isArray(entry),
      )
    : [];
  const stateCounts = Object.fromEntries(DONATION_STATES.map((state) => [state, '0'])) as Record<
    string,
    string
  >;
  const sources: Record<string, unknown>[] = [];
  for (const key of keys) {
    if (typeof key.charity_state === 'string' && Object.hasOwn(stateCounts, key.charity_state)) {
      stateCounts[key.charity_state] = String(Number(stateCounts[key.charity_state]) + 1);
    }
    if (
      key.safe_source !== null &&
      typeof key.safe_source === 'object' &&
      !Array.isArray(key.safe_source) &&
      !sources.some((source) => JSON.stringify(source) === JSON.stringify(key.safe_source))
    ) {
      sources.push(key.safe_source as Record<string, unknown>);
    }
  }
  return {
    id: donation.id,
    status: donation.status,
    revision: donation.revision,
    description: donation.description,
    review_result: donation.review_result,
    created_at: donation.created_at,
    updated_at: donation.updated_at,
    key_count: String(keys.length),
    state_counts: stateCounts,
    source_count: String(sources.length),
    sources,
  };
}

for (const [timezoneId, expectedTime] of [
  ['America/New_York', '08:30 AM'],
  ['Asia/Shanghai', '08:30 PM'],
] as const) {
  test.describe(`charity deadlines in ${timezoneId}`, () => {
    test.use({ timezoneId });
    test('uses the browser timezone while offer boundaries follow the server clock', async ({
      page,
    }) => {
      const guard = await prepare(page, 'user');
      await page.clock.install({ time: new Date() });
      const endAt = Date.parse('2026-09-07T12:30:00Z') / 1000;
      const model = publicModel(1);
      model.discount = { enabled: true, percent: 80, start_at: endAt - 60, end_at: endAt };
      await mockJson(page, {
        origin: USER_ORIGIN,
        method: 'GET',
        path: '/api/donations?view=current&page=1&page_size=20',
        body: numberedResponse([], '1', 20),
      });
      await mockJson(page, {
        origin: USER_ORIGIN,
        method: 'GET',
        path: '/api/charity/models',
        body: {
          state: 'available',
          donation_intake: 'closed',
          server_now: endAt - 120,
          models: [model],
        },
      });
      const projectPrice = async (serverNow: number, percent: number, nextChange: number | null) =>
        mockJson(page, {
          origin: USER_ORIGIN,
          method: 'GET',
          path: '/api/charity/models?view=catalog&page=1&page_size=20&allowed_for_me=true&currently_available=true',
          body: catalogPage(
            [
              {
                ...model,
                effective_discount: {
                  source: 'fixed',
                  percent,
                  next_change_at: nextChange,
                },
                pricing: {
                  ...model.pricing,
                  current_user_price_milli: percent === 100 ? '123456789012' : '98765431210',
                },
              },
            ],
            'closed',
            serverNow,
          ),
        });
      await projectPrice(endAt - 120, 100, endAt - 60);
      await page.goto(`${USER_ORIGIN}/charity`);
      await page.locator('.charity-model-name').click();
      const detail = page.locator('.charity-model-detail');
      const deadline = detail.locator(`time[datetime="2026-09-07T12:30:00.000Z"]`);
      await expect(detail.locator('time')).toHaveAttribute('datetime', '2026-09-07T12:29:00.000Z');
      await expect(detail).toContainText('Upcoming offer');
      await expect(detail.locator('.charity-original')).toHaveCount(0);
      await projectPrice(endAt - 60, 80, endAt);
      await page.clock.fastForward(60_000);
      await expect(detail.locator('.charity-original')).toHaveCount(1);
      await expect(deadline).toHaveText(`Next price change: 09/07/2026, ${expectedTime}`);
      await projectPrice(endAt, 100, null);
      await page.clock.fastForward(60_000);
      await expect(detail.locator('.charity-original')).toHaveCount(0);
      await expect(detail.locator('time')).toHaveCount(0);
      await expect(
        detail.getByLabel('Current price: 123,456,789.012', { exact: true }),
      ).toBeVisible();
      guard.assertNone();
    });
  });
}

for (const locale of ['en', 'zh'] as const) {
  test(`personal service counts stay in view on an enlarged tablet (${locale})`, async ({
    page,
  }) => {
    const guard = await prepare(page, 'user', locale);
    await mockConnectionResources(page);
    await page.goto(USER_ORIGIN + '/endpoints');
    const table = page.locator('.services-page .nb-table-wrap');
    const service = table.getByRole('link', { name: 'Browser connection', exact: true });
    await expect(service).toBeVisible();
    for (const width of [768, 960, 1280]) {
      await withEnlargedView(page, width, 'both', async () => {
        await expectWholeWords(service);
        for (const key of ['entries', 'credentials']) {
          const count = table.locator(`td[data-column="${key}"]`);
          await expect(count).toHaveText('1');
          await expectControlsInFrame(count, '.nb-table-wrap');
        }
        expect(
          await table.evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBeLessThanOrEqual(1);
        await fitsPage(page);
      });
    }
    guard.assertNone();
  });
}

test('mainstream resources retain their channel name and protocol when switching endpoints', async ({
  page,
}) => {
  const guard = await prepare(page, 'user');
  const entries = [
    {
      ...endpoint(1),
      key_count: '0',
      note: '',
      origin: {
        kind: 'mainstream',
        channel_id: 'mch_abcdefghijklmnopqrstuA',
        name: 'Example Gateway',
      },
    },
    { ...endpoint(2), key_count: '0' },
  ];
  await mockConnectionResources(page, () => entries);
  await page.route(`${USER_ORIGIN}/api/endpoints/**`, async (route) => {
    const url = new URL(route.request().url());
    if (/^\/api\/endpoints\/[12]\/keys$/.test(url.pathname))
      return route.fulfill({ json: numberedFixturePage([], url) });
    const entry = entries.find((row) => url.pathname === '/api/endpoints/' + row.id);
    if (entry) return route.fulfill({ json: entry });
    return route.fallback();
  });
  await page.goto(`${USER_ORIGIN}/endpoints?connection_id=1`);
  const selector = page.getByRole('group', {
    name: commonCopy.common.connections.entries,
    exact: true,
  });
  await expect(selector.getByRole('button')).toHaveCount(2);
  const detail = page.locator('.services-detail--enabled');
  await expect(detail.locator('.nb-facts')).toContainText('Example Gateway');
  await expect(detail.locator('.nb-facts')).toContainText('OpenAI-compatible');
  await selector.locator('[data-entry-id="2"]').click();
  await expect(detail.getByRole('heading', { name: endpoint(2).note, exact: true })).toBeVisible();
  await expect(detail.locator('.nb-facts')).toContainText('OpenAI-compatible');
  for (const width of [320, 390, 1935]) {
    await page.setViewportSize({ width, height: 1000 });
    await fitsPage(page);
    await screenshot(page, `endpoint-provenance-${width}`);
  }
  guard.assertNone();
});

test('donation guidance renders Markdown without overflowing mobile or desktop pages', async ({
  page,
}) => {
  const guard = await prepare(page, 'user');
  const markdown =
    '# Donation guide\n\n- **Read first**\n- Use `model/name`\n\n[Documentation](https://example.test/help)\n\n| Model | Details |\n| --- | --- |\n| Example | ' +
    'long'.repeat(70) +
    ' |\n\n```text\n' +
    'x'.repeat(400) +
    '\n```';
  await mockPublicConfig(page, 'user', { charity_donation_notice_en: markdown });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/charity/models?view=donation_intake',
    body: { donation_intake: 'open' },
  });
  for (const path of [
    '/api/donations?view=current&page=1&page_size=20',
    '/api/endpoints?page=1&page_size=20',
  ])
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path,
      body: numberedResponse([], '1', 20),
    });
  await page.goto(`${USER_ORIGIN}/charity?tab=donate`);
  await page
    .locator('details')
    .filter({ has: page.locator('.economy-donation-notice') })
    .locator(':scope > summary')
    .click();
  await expect(page.getByRole('heading', { name: 'Donation guide', exact: true })).toBeVisible();
  await expect(page.locator('.economy-donation-notice strong')).toHaveText('Read first');
  for (const width of [320, 390, 1935]) {
    await page.setViewportSize({ width, height: 1000 });
    await fitsPage(page);
    await expect(page.locator('.economy-donation-notice pre')).toBeVisible();
    expect(
      await page
        .locator('.economy-donation-notice th')
        .first()
        .evaluate((element) => element.getBoundingClientRect().width),
    ).toBeGreaterThan(45);
    await screenshot(page, `markdown-guidance-${width}`);
  }
  guard.assertNone();
});

test('administrator source grouping accepts current key limits on narrow and wide screens', async ({
  page,
}) => {
  const guard = await prepare(page, 'admin');
  const donation = managedDonation(9);
  const donationKey = donation.keys[0] as Record<string, unknown>;
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/donations?page=1&page_size=20',
    body: numberedResponse([donationPageItem(donation)], '1', 20),
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/donation-sources?scope=all&key_state=all&page=1&page_size=20',
    body: numberedResponse(
      [
        {
          source_key: SOURCE_KEY,
          safe_source: donationKey.safe_source,
          donation_count: '1',
          key_count: '1',
          usable_key_count: '0',
          pending_donation_count: '1',
        },
      ],
      '1',
      20,
    ),
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: `/admin/api/donation-sources/${SOURCE_KEY}/keys?scope=all&key_state=all&page=1&page_size=20`,
    body: numberedResponse([donationKeyPageItem(donation, donationKey)], '1', 20),
  });
  await page.goto(`${ADMIN_ORIGIN}/charity`);
  await page.getByRole('tab', { name: 'Donated resources' }).click();
  await page.locator('.charity-source-browser__source-button').click();
  await expect(page.getByText('Maximum RPM: 45', { exact: true })).toBeVisible();
  for (const width of [320, 1935]) {
    await page.setViewportSize({ width, height: 1000 });
    await fitsPage(page);
    await expect(page.getByText('Maximum concurrency: 3', { exact: true })).toBeVisible();
    await screenshot(page, `source-group-limits-${width}`);
  }
  guard.assertNone();
});

for (const locale of ['en', 'zh'] as const) {
  test(`multiple charity prices remain compact, readable and searchable in ${locale}`, async ({
    page,
  }) => {
    const guard = await prepare(page, 'user', locale);
    const models = Array.from({ length: 12 }, (_, i) => publicModel(i + 1));
    const unlimited = {
      ...publicModel(13),
      discount: { enabled: true, percent: 80, start_at: null, end_at: null },
    };
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/charity/models',
      body: {
        state: 'available',
        donation_intake: 'closed',
        server_now: NOW,
        models: [unlimited, ...models.slice(1)],
      },
    });
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/charity/models?view=catalog&page=1&page_size=20',
      body: catalogPage(
        [unlimited, ...models.slice(1)],
        'closed',
        NOW,
        (model) => Number(model.id) % 2 === 0,
      ),
    });
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/charity/models?view=catalog&page=1&page_size=20&q=MODEL-12-',
      body: catalogPage([models[11]], 'closed'),
    });
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/charity/models?view=catalog&page=1&page_size=20&q=does-not-exist',
      body: catalogPage([], 'closed'),
    });
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/charity/models?view=catalog&page=1&page_size=20&allowed_for_me=true',
      body: catalogPage(
        [unlimited, ...models.slice(1)].filter((model) => Number(model.id) % 2 === 0),
        'closed',
      ),
    });
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/donations?view=current&page=1&page_size=20',
      body: numberedResponse([], '1', 20),
    });
    await page.setViewportSize({ width: 1935, height: 1000 });
    await page.goto(`${USER_ORIGIN}/charity?allowed_for_me=all&currently_available=all`);
    const cards = page.locator(
      '.economy-catalog-results .nb-table > tbody > tr:not(.nb-table__detail)',
    );
    await expect(cards).toHaveCount(12);
    await cards.first().locator('.charity-model-name').click();
    const detail = page.locator('.charity-model-detail').first();
    await expect(cards).toHaveCount(12);
    await expect(detail.locator('.charity-discount')).toHaveText(
      locale === 'zh' ? '立减 20%' : '20% off',
    );
    await expect(detail.locator('time')).toHaveCount(0);
    await screenshot(page, `prices-${locale}-desktop`);
    expect((await cards.first().boundingBox())!.height).toBeLessThan(400);
    const priceCell = cards.first().locator('td').nth(2);
    const compactPrices = priceCell.locator('.charity-prices-compact');
    const cellBounds = (await priceCell.boundingBox())!;
    const priceBounds = (await compactPrices.boundingBox())!;
    expect(priceBounds.y - cellBounds.y).toBeLessThanOrEqual(20);
    const firstRow = detail.locator('tbody tr');
    expect((await firstRow.boundingBox())!.height).toBeLessThan(80);
    for (const width of [320, 390, 768, 1119, 1120, 1121, 1935]) {
      await page.setViewportSize({ width, height: 1000 });
      await fitsPage(page);
      await expect(detail.locator('.charity-original .charity-amount')).toHaveCSS(
        'text-decoration-line',
        'line-through',
      );
      await expect(detail.locator('.charity-current')).toHaveCSS('font-weight', '750');
      if (width < 640) {
        const labelBounds = (await firstRow.locator('th').boundingBox())!;
        const amountBounds = (await firstRow.locator('td').boundingBox())!;
        expect(amountBounds.y).toBeGreaterThanOrEqual(labelBounds.y + labelBounds.height);
      }
      const clipped = await page.locator('.charity-price-table').evaluateAll((tables) =>
        tables.some((table) => {
          const wrapper = table.parentElement!;
          const bounds = wrapper.getBoundingClientRect();
          return (
            wrapper.scrollWidth > wrapper.clientWidth + 1 ||
            table.scrollWidth > table.clientWidth + 1 ||
            [...table.querySelectorAll('.charity-amount')].some((amount) => {
              const rect = amount.getBoundingClientRect();
              return (
                rect.left < bounds.left - 1 ||
                rect.right > bounds.right + 1 ||
                amount.scrollWidth > amount.clientWidth + 1
              );
            })
          );
        }),
      );
      expect(clipped).toBe(false);
      const compactOverflow = await page.locator('.charity-prices-compact').evaluateAll((prices) =>
        prices.flatMap((price) => {
          const bounds = price.getBoundingClientRect();
          return [...price.querySelectorAll('.charity-amount')]
            .filter((amount) => {
              const rect = amount.getBoundingClientRect();
              return (
                rect.left < bounds.left - 1 ||
                rect.right > bounds.right + 1 ||
                amount.scrollWidth > amount.clientWidth + 1
              );
            })
            .map((amount) => ({
              price: amount.textContent,
              left: amount.getBoundingClientRect().left,
              right: amount.getBoundingClientRect().right,
              containerLeft: bounds.left,
              containerRight: bounds.right,
              clientWidth: amount.clientWidth,
              scrollWidth: amount.scrollWidth,
            }));
        }),
      );
      if (compactOverflow.length) await screenshot(page, `prices-${locale}-overflow-${width}`);
      expect(compactOverflow, `compact prices at ${width}px`).toEqual([]);
      if (width === 390) {
        await screenshot(page, `prices-${locale}-mobile`);
        if (process.env.NONBIRI_VISUAL_DIR)
          await detail.screenshot({
            path: resolve(process.env.NONBIRI_VISUAL_DIR, `prices-${locale}-mobile-detail.png`),
          });
      }
    }
    const search = page.getByRole('searchbox', {
      name: locale === 'zh' ? '搜索模型名称或公开说明' : 'Search model name or public description',
    });
    await search.fill('MODEL-12-');
    await page
      .getByRole('button', { name: locale === 'zh' ? '搜索' : 'Search', exact: true })
      .click();
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText(models[11].full_name);
    await search.fill('does-not-exist');
    await page
      .getByRole('button', { name: locale === 'zh' ? '搜索' : 'Search', exact: true })
      .click();
    await expect(cards).toHaveCount(0);
    await search.fill('');
    await page
      .getByRole('button', { name: locale === 'zh' ? '搜索' : 'Search', exact: true })
      .click();
    await expect(cards).toHaveCount(12);
    await page.locator('.economy-catalog-filters .nb-filter__more > summary').click();
    await page
      .getByRole('combobox', {
        name: locale === 'zh' ? '本人访问权限' : 'Your access',
        exact: true,
      })
      .selectOption('true');
    await expect(cards).toHaveCount(6);
    await cards.first().locator('.charity-model-name').click();
    await expect(page.locator('.charity-model-detail tbody tr')).toHaveCount(4);
    guard.assertNone();
  });
}

function endpoint(index: number) {
  return {
    ...endpointScope,
    id: String(index),
    connection_id: '1',
    native_services: ['chat_completions', 'responses'],
    connector_type: 'openai-compatible',
    base_url: `https://endpoint-${index}.example.test/v1`,
    origin: { kind: 'custom' },
    note: `Endpoint ${index} — ${'资源说明'.repeat(12)}`,
    enabled: true,
    revision: '1',
    key_count: '61',
    created_at: 1,
    updated_at: 2,
  };
}
function endpointKey(endpointId: string, index: number) {
  return {
    ...credentialGrant,
    id: String(Number(endpointId) * 1000 + index),
    endpoint_id: endpointId,
    display_head: 'head',
    display_tail: String(index).padStart(4, '0'),
    note: `Key ${index}`,
    enabled: true,
    force_store_false: true,
    suspension_state: 'none',
    revision: '1',
    created_at: 1,
    updated_at: 2,
  };
}
function candidate(endpointId: string, keyId: string, index: number) {
  const ep = endpoint(Number(endpointId));
  return {
    ...chatProjection,
    endpoint_key_id: keyId,
    endpoint_base_url: ep.base_url,
    connector_type: ep.connector_type,
    endpoint_note: ep.note,
    endpoint_key_display_head: 'head',
    endpoint_key_display_tail: keyId.slice(-4),
    endpoint_key_note: `Key ${Number(keyId) % 1000}`,
    upstream_model_id: `model-${index}-` + 'm'.repeat(index === 1 ? 490 : 6),
    source_types: ['automatic'],
  };
}
function numberedFixturePage<T>(items: T[], url: URL) {
  return numberedPage(items, url.searchParams);
}

test('many personal endpoints, keys and models preserve cross-page selections without oversized tiles', async ({
  page,
}) => {
  const guard = await prepare(page, 'user');
  let submitted: Record<string, unknown> | undefined;
  let savedBindings: Array<Record<string, unknown>> = [];
  const endpoints = Array.from({ length: 61 }, (_, i) => ({
    ...endpoint(i + 1),
    connection_id: String(i + 1),
  }));
  const model = {
    model_types: ['chat_completions', 'embeddings'],
    id: '7',
    provider: 'provider',
    model: 'personal',
    full_name: 'provider/personal',
    route_strategy: 'ordered',
    silent_retry: false,
    transport_rule: 'passthrough',
    cloudflare_proxy_enabled: false,
    cloudflare_proxy_mode: 'direct',
    flatten_tool_calls: false,
    revision: '1',
    binding_revision: '0',
    binding_count: '0',
    created_at: 1,
    updated_at: 2,
  };
  await page.route(`${USER_ORIGIN}/api/models**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/bindings/batch-receipt') && route.request().method() === 'POST') {
      submitted = route.request().postDataJSON();
      const selections = submitted!.selections as {
        targets: { endpoint_key_id: string; upstream_model_id: string }[];
      }[];
      savedBindings = selections.map(({ targets }, i) => {
        const entry = targets[0]!;
        const endpointID = String(Math.floor(Number(entry.endpoint_key_id) / 1000));
        const source = candidate(endpointID, entry.endpoint_key_id, 1);
        const id = String(i + 1);
        return {
          ...source,
          upstream_model_id: entry.upstream_model_id,
          id,
          ord: i,
          targets: [
            {
              ...chatProjection,
              ...entry,
              id,
              revision: '1',
              endpoint_id: endpointID,
              base_url: source.endpoint_base_url,
              connector_type: source.connector_type,
              configuration_type: source.connector_type,
              credential_id: '7',
              credential_version: '1',
              grant_revision: '1',
            },
          ],
        };
      });
      model.binding_revision = '1';
      model.binding_count = String(savedBindings.length);
      return route.fulfill({
        status: 201,
        json: {
          model_id: '7',
          binding_revision: '1',
          added_count: model.binding_count,
          binding_count: model.binding_count,
        },
      });
    } else if (url.pathname.endsWith('/binding-candidates')) {
      const endpointId = url.searchParams.get('endpoint_id');
      const keyId = url.searchParams.get('key_id');
      expect(endpointId).toMatch(/^(50|61)$/);
      expect(keyId).toBe(endpointId === '50' ? '50061' : '61001');
      let items = Array.from({ length: 61 }, (_, i) => candidate(endpointId!, keyId!, i + 1));
      const query = url.searchParams.get('q');
      if (query) items = items.filter((item) => item.upstream_model_id.includes(query));
      await route.fulfill({ json: numberedFixturePage(items, url) });
    } else if (url.pathname.endsWith('/bindings'))
      await route.fulfill({
        json: { bindings: savedBindings, binding_revision: model.binding_revision },
      });
    else if (url.pathname === '/api/models/7') await route.fulfill({ json: model });
    else if (url.pathname === '/api/models')
      await route.fulfill({ json: numberedFixturePage([model], url) });
    else await route.fallback();
  });
  await page.route(`${USER_ORIGIN}/api/endpoints**`, async (route) => {
    const url = new URL(route.request().url());
    const keyMatch = url.pathname.match(/^\/api\/endpoints\/(\d+)\/keys$/);
    const query = url.searchParams.get('q')?.toLowerCase() ?? '';
    if (keyMatch)
      await route.fulfill({
        json: numberedFixturePage(
          Array.from({ length: 61 }, (_, i) => endpointKey(keyMatch[1], i + 1)).filter((key) =>
            `${key.note} ${key.display_head} ${key.display_tail}`.toLowerCase().includes(query),
          ),
          url,
        ),
      });
    else if (url.pathname === '/api/endpoints')
      await route.fulfill({
        json: numberedFixturePage(
          endpoints.filter((entry) =>
            `${entry.note} ${entry.base_url}`.toLowerCase().includes(query),
          ),
          url,
        ),
      });
    else await route.fallback();
  });
  await page.route(`${USER_ORIGIN}/api/connections**`, async (route) => {
    const url = new URL(route.request().url());
    const query = url.searchParams.get('q')?.toLowerCase() ?? '';
    if (url.pathname === '/api/connections')
      return route.fulfill({
        json: numberedFixturePage(
          endpoints
            .filter((entry) => `${entry.note} ${entry.base_url}`.toLowerCase().includes(query))
            .map((entry) => ({
              id: entry.connection_id,
              name: entry.note,
              display_name: entry.note + ' · service ' + entry.connection_id,
              primary_entry: { id: entry.id, base_url: entry.base_url, note: entry.note },
              note: '',
              revision: '1',
              entry_count: '1',
              credential_count: '61',
              created_at: entry.created_at,
              updated_at: entry.updated_at,
            })),
          url,
        ),
      });
    const entries = url.pathname.match(/^\/api\/connections\/(\d+)\/entries$/);
    if (entries)
      return route.fulfill({
        json: numberedFixturePage(
          endpoints.filter(
            (entry) =>
              entry.connection_id === entries[1] &&
              `${entry.note} ${entry.base_url}`.toLowerCase().includes(query),
          ),
          url,
        ),
      });
    return route.fallback();
  });
  await page.addInitScript(() => {
    for (const listType of [
      'models',
      'binding-services',
      'models-binding-endpoints',
      'models-binding-keys',
    ])
      localStorage.setItem(`nonbiri:user:${listType}-page-size:v1`, '50');
    localStorage.setItem('nonbiri:user:models-binding-candidates-page-size:v1', '10');
  });
  await page.setViewportSize({ width: 1935, height: 1000 });
  await page.goto(`${USER_ORIGIN}/models`);
  await page.getByRole('button', { name: 'View model', exact: true }).click();
  const picker = page.locator('.personal-binding-picker');
  const results = picker.getByRole('region', { name: 'Models', exact: true });
  await expect(results.locator('.personal-binding-picker__model')).toHaveCount(0);
  const serviceSearch = picker.getByRole('searchbox', { name: 'Search service names' });
  const service = picker.getByRole('combobox', { name: 'Filter by service', exact: true });
  const servicePages = picker.locator(':scope > .page-pagination');
  await expect(service.locator('option')).toHaveCount(51);
  await screenshot(page, 'personal-endpoints-desktop');
  expect((await service.boundingBox())!.height).toBeLessThanOrEqual(514);
  for (const width of [320, 390, 768, 1935]) {
    await page.setViewportSize({ width, height: 1000 });
    await fitsPage(page);
  }
  await serviceSearch.fill('Endpoint 50 —');
  await expect(service.locator('option')).toHaveCount(2);
  await service.selectOption('50');
  await expect(service.locator('option:checked')).toHaveText(/ · service 50$/);
  await assertReadableSelection(service);
  const keys = picker.getByRole('region', { name: 'Keys', exact: true });
  await expect(keys.locator('.personal-binding-picker__choice')).toHaveCount(50);
  await keys.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(keys.locator('.personal-binding-picker__choice')).toHaveCount(11);
  await keys.getByRole('button', { name: /^Key 61 ·/ }).click();
  await expect(results.locator('.personal-binding-picker__model')).toHaveCount(10);
  await results.getByRole('checkbox', { name: /^model-1-/ }).check();
  await results.getByRole('button', { name: '7', exact: true }).click();
  await expect(results.locator('.personal-binding-picker__model')).toHaveCount(1);
  await results.getByRole('checkbox', { name: /^model-61-/ }).check();
  await serviceSearch.clear();
  await expect(service.locator('option')).toHaveCount(51);
  await servicePages.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(service.locator('option')).toHaveCount(13);
  await expect(service.locator('option:checked')).toHaveText(/ · service 50$/);
  await assertReadableSelection(service);
  await serviceSearch.fill('Endpoint 61 —');
  await expect(service.locator('option')).toHaveCount(3);
  await service.selectOption('61');
  await expect(service.locator('option:checked')).toHaveText(/ · service 61$/);
  await assertReadableSelection(service);
  await keys.getByRole('button', { name: /^Key 1 ·/ }).click();
  await expect(results.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
  await results.getByRole('checkbox', { name: /^model-2-/ }).check();
  await expect(page.locator('.core-selection-list > li')).toHaveCount(3);
  await page.setViewportSize({ width: 390, height: 1000 });
  await screenshot(page, 'personal-models-mobile');
  await fitsPage(page);
  await page
    .locator('.core-selection-list > li')
    .first()
    .getByRole('button', { name: 'Remove', exact: true })
    .click();
  await expect(page.locator('.core-selection-list > li')).toHaveCount(2);
  await page.getByRole('button', { name: 'Add selected sources (2)', exact: true }).click();
  await expect
    .poll(() => submitted)
    .toEqual({
      expected_binding_revision: '0',
      selections: [
        {
          targets: [
            {
              native_services: ['chat_completions'],
              endpoint_key_id: '50061',
              upstream_model_id: candidate('50', '50061', 61).upstream_model_id,
            },
          ],
        },
        {
          targets: [
            {
              native_services: ['chat_completions'],
              endpoint_key_id: '61001',
              upstream_model_id: candidate('61', '61001', 2).upstream_model_id,
            },
          ],
        },
      ],
    });
  await expect(page.locator('.core-selection-list > li')).toHaveCount(0);
  guard.assertNone();
});

const managedModel = {
  recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
  effective_discount: { source: 'none', percent: 100, next_change_at: null },
  server_now: 1800000000,

  model_types: ['chat_completions', 'embeddings'],
  id: '7',
  route_strategy: 'expiry_weighted',
  provider: 'provider',
  model: 'shared',
  full_name: '[公益]provider/shared',
  enabled: true,
  allowed_levels: [1, 2, 3, 4, 5],
  public_description: '',
  token_reserve_credits: null,
  pricing: { mode: 'per_request', user_price: '1', donor_reward: '0.1' },
  discount: { enabled: false, percent: 100, start_at: null, end_at: null },
  transport_rule: 'passthrough',
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'direct',
  flatten_tool_calls: false,
  revision: '1',
  binding_revision: '0',
  binding_count: '0',
  rolling_success: { sample_count: '0', success_count: '0', percent: null },
  created_at: 1,
  updated_at: 2,
};
function sharedSource(id: number) {
  return {
    connector_type: 'openai-compatible',
    canonical_base_url: `https://endpoint-${id}.example.test/${'long-path/'.repeat(12)}v1`,
    display_head: 'head',
    display_tail: `tail${id}`,
    max_concurrency: 3,
    max_rpm: 45,
  };
}

function sourceKeyFor(id: number): string {
  return `dsg_${String(id).padStart(2, '0')}${'A'.repeat(41)}`;
}

function safeSource(id: number): Record<string, unknown> {
  const source = sharedSource(id);
  return {
    kind: 'custom',
    connector_type: source.connector_type,
    base_url: source.canonical_base_url,
  };
}

function sourceSummary(id: number): Record<string, unknown> {
  return {
    source_key: sourceKeyFor(id),
    safe_source: safeSource(id),
    donation_count: '1',
    key_count: '61',
    usable_key_count: '0',
    pending_donation_count: '1',
  };
}

function sourceManagedKey(
  donation: Record<string, unknown>,
  sourceID: number,
  index: number,
): Record<string, unknown> {
  const keyID = String(sourceID * 1000 + index);
  return {
    id: keyID,
    binding_count: '0',
    idle: true,
    endpoint_key_id: keyID,
    display_head: 'head',
    display_tail: String(index).padStart(4, '0'),
    safe_source: safeSource(sourceID),
    physical_enabled: true,
    charity_state: 'available',
    limits: { price: null, calls: null, tokens: null },
    usage: {
      price_used: '0',
      price_inflight: '0',
      calls_used: '0',
      calls_inflight: '0',
      tokens_used: '0',
      tokens_inflight: '0',
    },
    token_reserve: 32,
    authorized_expires_at: null,
    expires_at: null,
    failure_disable_threshold: '10',
    smart_backoff: null,
    streak: { generation: '1', count: '0', failure_disabled: false },
    ended_reason: null,
    safe_note: `Reviewed key ${index} — ${'long note '.repeat(12)}`,
    max_concurrency: 3,
    max_rpm: 45,
    donation_id: String(sourceID),
    key_id: keyID,
    donation_revision: donation.revision,
    rule_count: '0',
    rules: [],
    handling: donation.handling,
  };
}

function managedDonation(id: number) {
  return {
    id: String(id),
    status: 'pending',
    handling: {
      state: 'pending',
      revision: '1',
      processed_at: null,
      processed_by_role: null,
      closed_at: null,
      closed_reason: null,
    },
    revision: '1',
    description: `Donation ${id} — ${'Shared instructions with a long description. '.repeat(6)}`,
    review_result: null,
    keys: [
      {
        binding_count: '0',
        idle: true,
        id: String(id * 1000 + 1),
        endpoint_key_id: String(id),
        display_head: 'head',
        display_tail: 'tail',
        safe_source: {
          kind: 'custom',
          base_url: 'https://example.test/v1',
          connector_type: 'openai-compatible',
        },
        physical_enabled: true,
        charity_state: 'pending',
        limits: { price: null, calls: null, tokens: null },
        usage: {
          price_used: '0',
          price_inflight: '0',
          calls_used: '0',
          calls_inflight: '0',
          tokens_used: '0',
          tokens_inflight: '0',
        },
        token_reserve: 32,
        authorized_expires_at: null,
        expires_at: null,
        failure_disable_threshold: '10',
        smart_backoff: null,
        streak: { generation: '1', count: '0', failure_disabled: false },
        ended_reason: null,
        safe_note: 'Reviewed note',
        max_concurrency: 3,
        max_rpm: 45,
      },
    ],
    owner: {
      user_id: '1',
      discord_id: '123456789012345678',
      display_name: 'A donor with a long display name',
    },
    reviewer: null,
    created_at: 1,
    updated_at: 2,
  };
}

for (const role of ['admin', 'steward'] as const)
  test(`${role} review IDs and many shared connections stay readable and retain atomic selections`, async ({
    page,
  }) => {
    const station = role === 'admin' ? 'admin' : 'user';
    const origin = role === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
    const base = role === 'admin' ? '/admin/api' : '/api/steward';
    const guard = await prepare(page, station, 'en', role === 'steward');
    let submitted: Record<string, unknown> | undefined;
    let bindings: Array<Record<string, unknown>> = [];
    const donation = managedDonation(9);
    const sourceRows = Array.from({ length: 61 }, (_, index) => sourceSummary(index + 1));
    const sourceKeys = (sourceID: number) =>
      Array.from({ length: 61 }, (_, index) => sourceManagedKey(donation, sourceID, index + 1));
    await page.route(`${origin}${base}/**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname.slice(base.length);
      const currentModel = {
        ...managedModel,
        binding_count: String(bindings.length),
        binding_revision: bindings.length ? '1' : '0',
      };
      if (path === '/logs') return route.fulfill({ json: numberedFixturePage([], url) });
      if (path === '/donations')
        return route.fulfill({
          json: numberedFixturePage([donationPageItem(donation)], url),
        });
      if (path === '/donations/9') return route.fulfill({ json: donation });
      if (path === '/charity-models')
        return route.fulfill({ json: numberedFixturePage([currentModel], url) });
      if (path === '/charity-models/7') return route.fulfill({ json: currentModel });
      if (path === '/charity-models/7/bindings')
        return route.fulfill({ json: { bindings, binding_revision: bindings.length ? '1' : '0' } });
      if (path === '/donation-sources')
        return route.fulfill({
          json: numberedFixturePage(sourceRows, url),
        });
      const sourceKeysMatch = path.match(/^\/donation-sources\/(dsg_[A-Za-z0-9_-]{43})\/keys$/);
      if (sourceKeysMatch) {
        const sourceID =
          sourceRows.findIndex((entry) => entry.source_key === sourceKeysMatch[1]) + 1;
        if (sourceID < 1) return route.fallback();
        return route.fulfill({
          json: numberedFixturePage(sourceKeys(sourceID), url),
        });
      }
      if (path === '/charity-models/7/binding-candidates') {
        const donationId = url.searchParams.get('donation_id')!;
        const keyId = url.searchParams.get('donation_key_id')!;
        expect(donationId).toBeTruthy();
        expect(keyId).toBeTruthy();
        return route.fulfill({
          json: numberedFixturePage(
            Array.from({ length: 61 }, (_, i) => ({
              ...chatProjection,
              donation_id: donationId,
              donation_key_id: keyId,
              upstream_model_id: `shared-model-${i + 1}-${'m'.repeat(i === 0 ? 440 : 20)}`,
              source: sharedSource(Number(donationId)),
              source_types: ['automatic'],
              current_binding_id: null,
              other_binding_count: '0',
              other_bindings: [],
            })),
            url,
          ),
        });
      }
      if (path === '/charity-models/7/bindings/batch-receipt' && request.method() === 'POST') {
        submitted = request.postDataJSON();
        const selections = submitted!.selections as {
          targets: { donation_key_id: string; upstream_model_id: string }[];
        }[];
        bindings = selections.map(({ targets }, i) => {
          const entry = targets[0]!;
          const donation_id = String(Math.floor(Number(entry.donation_key_id) / 1000));
          const source = sharedSource(Number(donation_id));
          const id = String(i + 1);
          return {
            ...entry,
            id,
            ord: i,
            donation_id,
            source,
            source_types: ['automatic'],
            targets: [
              {
                ...chatProjection,
                ...entry,
                id,
                revision: '1',
                donation_id,
                endpoint_id: id,
                base_url: source.canonical_base_url,
                connector_type: source.connector_type,
                configuration_type: source.connector_type,
                uses: [],
              },
            ],
          };
        });
        return route.fulfill({
          json: {
            model_id: '7',
            binding_revision: '1',
            added_count: String(selections.length),
            binding_count: String(bindings.length),
          },
        });
      }
      return route.fallback();
    });
    await page.addInitScript(
      ({ station }) => {
        for (const listType of [
          'charity-binding-sources',
          'charity-binding-source-keys',
          'charity-binding-candidates',
        ])
          localStorage.setItem(`nonbiri:${station}:${listType}-page-size:v1`, '50');
      },
      { station: role === 'admin' ? 'admin' : 'user' },
    );
    await page.setViewportSize({ width: 1935, height: 1000 });
    await page.goto(`${origin}/${role === 'admin' ? 'charity' : 'steward'}`);
    if (role === 'steward') await page.getByRole('tab', { name: 'Charity management' }).click();
    const reviewRow = page
      .locator('.nb-table tbody tr')
      .filter({ has: page.getByText(donation.description, { exact: true }) });
    await expect(reviewRow).toBeVisible();
    const reviewOverflows: { width: number; cells: unknown[] }[] = [];
    const descriptionCell = reviewRow.locator('td[data-cell="title"]');
    const identifier = descriptionCell.locator('.charity-donation-meta');
    await expect(identifier).toContainText('Donation #9');
    await expect(identifier).toHaveAttribute('title', /9.*https:\/\/example\.test\/v1/);
    await expect(descriptionCell.getByText(donation.description, { exact: true })).toBeVisible();
    await expect(identifier).toHaveAttribute('title', '9 · https://example.test/v1');
    await expect(descriptionCell).toContainText('Custom endpoint');
    for (const width of [320, 390, 768, 959, 960, 961, 1935]) {
      await page.setViewportSize({ width, height: 1000 });
      await fitsPage(page);
      const overflow = await reviewRow.evaluate((row) =>
        [...row.querySelectorAll('td')]
          .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
          .map((cell) => ({
            label: cell.dataset.label,
            cell: cell.dataset.cell,
            clientWidth: cell.clientWidth,
            scrollWidth: cell.scrollWidth,
            text: cell.textContent,
          })),
      );
      if (overflow.length) await screenshot(page, `${role}-review-overflow-${width}`);
      if (overflow.length) reviewOverflows.push({ width, cells: overflow });
    }
    await page.setViewportSize({ width: 390, height: 1000 });
    await screenshot(page, `${role}-review-mobile`);
    await page.getByRole('tab', { name: /Charity models/ }).click();
    await page
      .locator('.nb-table tbody tr')
      .filter({ has: page.getByText(managedModel.full_name, { exact: true }) })
      .getByRole('button', { name: 'Manage', exact: true })
      .click();
    const picker = page.locator('.charity-binding-picker');
    const currentPage = picker.getByRole('navigation', { name: 'Pagination', exact: true }).first();
    await expect(picker.locator('button[data-binding-choice]')).toHaveCount(50);
    await picker.getByRole('button', { name: /endpoint-1\.example\.test/ }).click();
    await expect(picker.locator('button[data-binding-choice]')).toHaveCount(50);
    await picker.getByRole('button', { name: /^Reviewed key 1\s/ }).click();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      const placement = await picker
        .locator('.nb-choice-list__items .nb-choice-row')
        .first()
        .evaluate((field) => {
          const label = field
            .querySelector('.nb-choice-row__content > strong')!
            .getBoundingClientRect();
          const source = field
            .querySelector('.nb-choice-row__content > span')!
            .getBoundingClientRect();
          return {
            labelX: label.x,
            labelWidth: label.width,
            sourceX: source.x,
            sourceWidth: source.width,
          };
        });
      expect(Math.abs(placement.sourceX - placement.labelX)).toBeLessThanOrEqual(1);
      expect(placement.sourceWidth).toBeGreaterThanOrEqual(placement.labelWidth - 1);
      await fitsPage(page);
    }
    await picker.getByRole('checkbox', { name: /shared-model-1-/ }).check();
    await currentPage.getByRole('button', { name: 'Next', exact: true }).click();
    await picker.getByRole('checkbox', { name: /shared-model-61-/ }).check();
    await picker.getByRole('button', { name: '1 · Choose source', exact: true }).click();
    await currentPage.getByRole('button', { name: 'Next', exact: true }).click();
    await picker.getByRole('button', { name: /endpoint-61\.example\.test/ }).click();
    await expect(picker.locator('button[data-binding-choice]')).toHaveCount(50);
    await currentPage.getByRole('button', { name: 'Next', exact: true }).click();
    await picker.getByRole('button', { name: /^Reviewed key 61\s/ }).click();
    await expect(currentPage.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
    await picker.getByRole('checkbox', { name: /shared-model-2-/ }).check();
    await expect(picker.locator('.charity-binding-selection li')).toHaveCount(3);
    for (const width of [320, 390, 768, 1935]) {
      await page.setViewportSize({ width, height: 1000 });
      await fitsPage(page);
    }
    await screenshot(page, `${role}-shared-selected-desktop`);
    const editor = picker.locator('..');
    await editor.getByRole('button', { name: /Add \d+ connections/ }).click();
    await expect
      .poll(() => submitted)
      .toMatchObject({
        expected_binding_revision: '0',
        selections: [
          {
            targets: [
              {
                native_services: ['chat_completions'],
                donation_key_id: '1001',
                upstream_model_id: `shared-model-1-${'m'.repeat(440)}`,
              },
            ],
          },
          {
            targets: [
              {
                native_services: ['chat_completions'],
                donation_key_id: '1001',
                upstream_model_id: `shared-model-61-${'m'.repeat(20)}`,
              },
            ],
          },
          {
            targets: [
              {
                native_services: ['chat_completions'],
                donation_key_id: '61061',
                upstream_model_id: `shared-model-2-${'m'.repeat(20)}`,
              },
            ],
          },
        ],
      });
    expect(Object.keys(submitted!)).toEqual(['expected_binding_revision', 'selections']);
    await expect(page.locator('.charity-binding-selection li')).toHaveCount(0);
    guard.assertNone();
    expect(reviewOverflows, 'review cells must fit at every tested width').toEqual([]);
  });

test.describe('donation selection expiry in UTC', () => {
  test.use({ timezoneId: 'UTC' });
  test('donation resources can be filtered across many endpoints without losing selected keys or expiry', async ({
    page,
  }) => {
    const guard = await prepare(page, 'user');
    let submitted: Record<string, unknown> | undefined;
    let saved: Record<string, unknown> | undefined;
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: `/api/time/resolve?${new URLSearchParams({ local: '2027-02-01T12:00:00', time_zone: 'UTC' })}`,
      body: {
        instant: 1_801_483_200,
        local: '2027-02-01T12:00:00',
        time_zone: 'UTC',
        offset_seconds: 0,
        adjustment: 'none',
      },
    });
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/charity/models?view=donation_intake',
      body: { donation_intake: 'open' },
    });
    await page.route(`${USER_ORIGIN}/api/donations**`, async (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() === 'POST') {
        submitted = route.request().postDataJSON();
        const selections = submitted!.keys as Array<{
          endpoint_key_id: string;
          expires_at: number | null;
        }>;
        const template = managedDonation(99);
        saved = {
          id: '99',
          status: 'pending',
          revision: '1',
          description: submitted!.description,
          review_result: null,
          created_at: NOW,
          updated_at: NOW,
          keys: selections.map((selection, i) => ({
            ...Object.fromEntries(
              Object.entries(template.keys[0]).filter(
                ([key]) =>
                  ![
                    'binding_count',
                    'idle',
                    'safe_note',
                    'authorized_expires_at',
                    'max_concurrency',
                    'max_rpm',
                  ].includes(key),
              ),
            ),
            id: String(i + 1),
            endpoint_key_id: selection.endpoint_key_id,
            expires_at: selection.expires_at,
            token_reserve: 0,
          })),
        };
        return route.fulfill({ status: 201, json: saved });
      }
      return route.fulfill({
        json: numberedResponse(
          saved ? [ownerDonationPageItem(saved)] : [],
          url.searchParams.get('page') ?? '1',
          Number(url.searchParams.get('page_size') ?? '20'),
        ),
      });
    });
    await page.route(`${USER_ORIGIN}/api/endpoints**`, async (route) => {
      const url = new URL(route.request().url());
      const match = url.pathname.match(/^\/api\/endpoints\/(\d+)\/keys$/);
      if (match) {
        const data = Array.from({ length: 3 }, (_, i) => ({
          ...endpointKey(match[1], i + 1),
          credential_id: String(Number(match[1]) * 1000 + i + 1),
          credential_version: '1',
          grant_revision: '1',
          native_services: ['chat_completions', 'responses'],
          discovery_source_id: null,
          max_concurrency: 2,
          max_rpm: 12,
          browse: {
            donation_eligibility:
              saved && ['20001', '1002'].includes(String(Number(match[1]) * 1000 + i + 1))
                ? 'already_donated'
                : 'eligible',
            model_count: '0',
            binding_count: '0',
            available_binding_count: '0',
            preview: [],
            discovery: {
              state: 'unknown',
              revision: '1',
              result: null,
              safe_class: 'none',
              observed_at: null,
              count: null,
            },
          },
        }));
        return route.fulfill({ json: numberedFixturePage(data, url) });
      }
      const detail = /^\/api\/endpoints\/(\d+)$/.exec(url.pathname);
      if (detail)
        return route.fulfill({ json: { ...endpoint(Number(detail[1])), key_count: '3' } });
      const query = url.searchParams.get('q') ?? '';
      const data = Array.from({ length: 20 }, (_, i) => ({
        ...endpoint(i + 1),
        key_count: '3',
      })).filter((item) => item.note.includes(query));
      return route.fulfill({ json: numberedFixturePage(data, url) });
    });
    await page.setViewportSize({ width: 1935, height: 1000 });
    await page.goto(`${USER_ORIGIN}/charity?tab=donate`);
    await page.getByRole('button', { name: 'Choose keys…', exact: true }).click();
    const picker = page.locator('.donation-resource-picker');
    const sources = picker.locator('.donation-resource-picker__section').first();
    const groups = picker.locator('.donation-resource-picker__endpoint-list > li');
    await expect(groups).toHaveCount(20);
    await expect(picker.getByRole('checkbox')).toHaveCount(0);
    const filter = sources.getByRole('searchbox', { name: 'Search services', exact: true });
    await filter.fill('Endpoint 20 —');
    await filter.press('Enter');
    await expect(groups).toHaveCount(1);
    await sources.getByRole('button', { name: /^Endpoint 20 —/ }).click();
    const keys = picker.locator('.donation-resource-picker__section').nth(1);
    const choice = keys.getByRole('checkbox').first();
    await choice.check();
    await expect(choice).toBeChecked();
    const done = page.getByRole('button', { name: 'Done', exact: true });
    await done.click();
    const composer = page.getByRole('region', { name: 'Submit a charity donation', exact: true });
    const firstKey = composer.getByRole('listitem').filter({ hasText: 'Endpoint 20 —' });
    const options = userCopy.user.workflows.donationOptions;
    const sharing = commonCopy.common.connections.shareExactVersion.replace('{{version}}', '1');
    await clickDisclosure(firstKey.getByText(options, { exact: true }));
    await expect(firstKey.getByText(sharing, { exact: true })).toBeVisible();
    const expiry = firstKey.getByLabel('Expiry for head…0001', { exact: true });
    await expiry.fill('2027-02-01T12:00');
    await composer.getByRole('button', { name: 'Choose keys…', exact: true }).click();
    await filter.fill('Endpoint 1 —');
    await filter.press('Enter');
    await expect(groups).toHaveCount(1);
    await sources.getByRole('button', { name: /^Endpoint 1 —/ }).click();
    await keys.getByRole('checkbox').nth(1).check();
    await expect(keys.getByRole('checkbox').nth(1)).toBeChecked();
    await filter.fill('Endpoint 20 —');
    await filter.press('Enter');
    await expect(groups).toHaveCount(1);
    await sources.getByRole('button', { name: /^Endpoint 20 —/ }).click();
    await expect(keys.getByRole('checkbox').first()).toBeChecked();
    await expect(picker.locator('.donation-resource-picker__selected-list > li')).toHaveCount(2);
    await filter.fill('');
    await filter.press('Enter');
    await expect(groups).toHaveCount(20);
    for (const width of [320, 390, 768, 1935]) {
      await page.setViewportSize({ width, height: 1000 });
      await fitsPage(page);
      expect(
        (await picker.locator('.donation-resource-picker__endpoint-list').boundingBox())!.height,
      ).toBeLessThanOrEqual(602);
    }
    await page.setViewportSize({ width: 390, height: 1000 });
    await screenshot(page, 'donation-resources-mobile');
    await done.click();
    await expect(expiry).toHaveValue('2027-02-01T12:00');
    const secondKey = composer.getByRole('listitem').filter({ hasText: 'Endpoint 1 —' });
    await clickDisclosure(secondKey.getByText(options, { exact: true }));
    await expect(secondKey.getByText(sharing, { exact: true })).toBeVisible();
    await page
      .getByRole('textbox', { name: 'Donation description', exact: true })
      .fill('A helpful description for the shared resources');
    await page
      .getByRole('checkbox', {
        name: 'I own every selected resource or have authorization to contribute its capacity.',
        exact: true,
      })
      .check();
    await page
      .getByRole('radiogroup', { name: 'Accept a public Discord thank-you' })
      .getByText('No', { exact: true })
      .click();
    await expect(page.getByRole('radio', { name: 'No', exact: true })).toBeChecked();
    await page.getByRole('button', { name: 'Submit for review', exact: true }).click();
    await expect
      .poll(() => submitted)
      .toEqual({
        description: 'A helpful description for the shared resources',
        keys: [
          {
            endpoint_key_id: '20001',
            native_services: ['chat_completions', 'responses', 'decisions', 'embeddings'],
            credential_id: '20001',
            credential_version: '1',
            grant_revision: '1',
            expires_at: Date.parse('2027-02-01T12:00:00Z') / 1000,
            failure_disable_threshold: '10',
          },
          {
            endpoint_key_id: '1002',
            native_services: ['chat_completions', 'responses', 'decisions', 'embeddings'],
            credential_id: '1002',
            credential_version: '1',
            grant_revision: '1',
            expires_at: null,
            failure_disable_threshold: '10',
          },
        ],
        ownership_authorized: true,
        discord_public_thanks: false,
      });
    await expect(page.getByText('Donation submitted for review.', { exact: true })).toBeVisible();
    guard.assertNone();
  });
});

for (const locale of ['en', 'zh'] as const)
  test(`administrative references and expanded endpoint users remain readable in ${locale}`, async ({
    page,
  }) => {
    const guard = await prepare(page, 'admin', locale);
    const endpointURL = `https://api.example.test/${'long-resource-path/'.repeat(12)}v1`;
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/overview/endpoints?page=1&page_size=20',
      body: numberedResponse(
        [
          {
            base_url: endpointURL,
            user_count: '2',
            endpoint_count: '12',
            key_count: '120',
            users: [
              {
                user_id: '9223372036854775807',
                endpoint_count: '6',
                key_count: '60',
                enabled_count: '5',
              },
              { user_id: '2', endpoint_count: '6', key_count: '60', enabled_count: '6' },
            ],
          },
        ],
        '1',
        20,
      ),
    });
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: `/admin/api/overview/endpoints/users?${new URLSearchParams({ base_url: endpointURL, page: '1', page_size: '20' })}`,
      body: numberedResponse(
        [
          {
            user_id: '9223372036854775807',
            endpoint_count: '6',
            key_count: '60',
            enabled_count: '5',
          },
          { user_id: '2', endpoint_count: '6', key_count: '60', enabled_count: '6' },
        ],
        '1',
        20,
      ),
    });
    await page.goto(`${ADMIN_ORIGIN}/endpoints`);
    await page
      .getByRole('button', { name: locale === 'en' ? 'Show users' : '展开用户', exact: true })
      .click();
    await expect(page.locator('.nb-table .nb-table')).toHaveCount(1);
    const search = page.getByRole('searchbox', {
      name: locale === 'en' ? /part of a base URL/ : /基础 URL 或其中一段/,
    });
    await expect(search).toBeVisible();
    const filters = page.locator('.nb-filter').filter({ has: search });
    await expect(
      filters.getByRole('textbox', { name: locale === 'en' ? 'Site user ID' : '站内用户 ID' }),
    ).toBeVisible();
    await withEnlargedView(page, 320, 'both', async () => {
      await search.fill(locale === 'en' ? 'Sky' : '天空');
      await expectControlsInFrame(search, '.nb-filter');
      await expectControlsInFrame(
        filters.getByRole('status').filter({ hasText: /Search|搜索/ }),
        '.nb-filter',
      );
      await expectSingleLineActions(filters.locator('.nb-filter__actions button'), 2);
      await search.fill('');
    });
    const original = page.viewportSize();
    const tags = page.locator('.endpoint-tag-cell summary').first();
    await page.evaluate(() => document.fonts.ready);
    for (const [width, font] of [
      [1440, 16],
      [320, 32],
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size + 'px';
      }, font);
      const layout = await tags.evaluate((summary) => {
        const label = summary.closest('.endpoint-tag-cell')!.querySelector('.endpoint-tag-badges')!;
        const range = document.createRange();
        range.selectNodeContents(label);
        const title = summary.querySelector('strong')!.getBoundingClientRect();
        const box = summary.getBoundingClientRect();
        const frame = summary.closest('.nb-table-wrap')!.getBoundingClientRect();
        const arrow = getComputedStyle(summary, '::after');
        const stacked = getComputedStyle(summary).display === 'grid';
        const room = stacked ? box.bottom - title.bottom : box.right - title.right;
        const size = parseFloat(stacked ? arrow.height : arrow.width);
        return {
          lines: range.getClientRects().length,
          inside: box.left >= frame.left - 1 && box.right <= frame.right + 1,
          arrow: arrow.content !== 'none' && size > 0 && room >= size,
        };
      });
      expect(layout).toEqual({ lines: 1, inside: true, arrow: true });
      await tags.click();
      await expect(page.locator('.endpoint-tag-cell button').first()).toBeVisible();
      await tags.click();
    }
    await withEnlargedView(page, 320, 'both', async () => {
      const cell = page.locator('.endpoint-tag-cell').first();
      await expectWholeWords(cell.locator('.endpoint-tag-badges'));
      await tags.press('Enter');
      const buttons = cell.getByRole('button');
      await expect(buttons).toHaveCount(9);
      await expectWholeWords(
        buttons,
        locale === 'zh'
          ? '第三方|社区公益站|非经营性|聚合网关|自建网关|主流渠道|及其衍生'
          : undefined,
      );
      await tags.press('Enter');
      await expect(cell.getByRole('button').first()).toBeHidden();
      await expectWholeWords(page.locator('td[data-column="expand"] a'));
      const counts = page.locator(
        'td[data-column="endpoint_count"][data-label], td[data-column="enabled_count"][data-label]',
      );
      await expect(counts).toHaveCount(5);
      const broken = await counts.evaluateAll(
        (cells) =>
          cells.filter((cell) => {
            const label = getComputedStyle(cell, '::before');
            const lines = cell.getAttribute('data-column') === 'enabled_count' ? 2 : 1;
            const height = parseFloat(label.height);
            return !(height > 0 && height <= lines * parseFloat(label.lineHeight) + 1);
          }).length,
      );
      expect(broken).toBe(0);
      const overflow = await cell.evaluate((el) => {
        const frame = el.closest('.nb-table-wrap')!;
        return frame.scrollWidth - frame.clientWidth;
      });
      expect(overflow).toBeLessThanOrEqual(1);
    });
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('font-size');
    });
    if (original) await page.setViewportSize(original);
    await assertResponsiveOperationTables(page);
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
      body: numberedResponse(
        [
          {
            id: '1',
            kind: 'forward_error',
            message: 'An upstream connection ended early. '.repeat(12),
            ref: 'reference-' + 'r'.repeat(200),
            subject_user_id: '9223372036854775807',
            created_at: NOW,
            resolved: false,
            resolved_at: null,
          },
        ],
        '1',
        20,
      ),
    });
    await page.goto(`${ADMIN_ORIGIN}/alerts`);
    await expect(page.locator('.nb-table tbody tr')).toHaveCount(1);
    for (const width of [320, 390, 768, 959, 960, 961, 1935]) {
      await page.setViewportSize({ width, height: 1000 });
      await fitsPage(page);
      expect(
        await page
          .locator('.nb-table')
          .evaluate(
            (table) =>
              table.scrollWidth <= table.clientWidth + 1 &&
              [...table.querySelectorAll('td')].every(
                (cell) => cell.scrollWidth <= cell.clientWidth + 1,
              ),
          ),
      ).toBe(true);
    }
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/site-config',
      body: { revision: '1', values: {} },
    });
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/site-config/catalog',
      body: { data: [] },
    });
    const objectRef = `rpc_${'A'.repeat(22)}`;
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/legal-holds?page=1&page_size=20',
      body: numberedResponse(
        [
          {
            id: `lgh_${'A'.repeat(22)}`,
            object_kind: 'report_case',
            object_ref: objectRef,
            state: 'active',
            revision: '1',
            created_at: NOW,
            expires_at: NOW + 86400,
            ended_at: null,
          },
        ],
        '1',
        20,
      ),
    });
    await page.goto(`${ADMIN_ORIGIN}/settings`);
    await page
      .getByRole('button', { name: locale === 'zh' ? '法律保全' : 'Legal holds', exact: true })
      .click();
    await expect(page.locator('td').filter({ hasText: objectRef })).toHaveText(objectRef);
    await assertResponsiveOperationTables(page);
    guard.assertNone();
  });

test('rule-managed endpoint tags fit beside a long URL', async ({ page }) => {
  const guard = await prepare(page, 'admin', 'en');
  const tags = ['noncommercial_gateway', 'mainstream'];
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/overview/endpoints?page=1&page_size=20',
    body: numberedResponse(
      [
        {
          base_url: 'https://api.example.test/' + 'long-resource-path/'.repeat(12) + 'v1',
          tags: ['user_gateway', ...tags],
          manual_tags: ['user_gateway'],
          tag_rules: [{ pattern: '*.example.test', action: 'add', tags }],
          user_count: '2',
          endpoint_count: '12',
          key_count: '120',
          users: [
            { user_id: '1', endpoint_count: '6', key_count: '60', enabled_count: '5' },
            { user_id: '2', endpoint_count: '6', key_count: '60', enabled_count: '6' },
          ],
        },
      ],
      '1',
      20,
    ),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(ADMIN_ORIGIN + '/endpoints');
  const badges = page.locator('.endpoint-tag-badges .nb-badge');
  await expect(badges).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await badges.evaluateAll((items) =>
      items
        .filter((item) => {
          const bounds = item.closest('.endpoint-tag-cell')!.getBoundingClientRect();
          const box = item.getBoundingClientRect();
          return (
            box.right > bounds.right + 1 ||
            box.left < bounds.left - 1 ||
            item.scrollWidth > item.clientWidth + 1
          );
        })
        .map((item) => item.textContent),
    );
    expect(overflow).toEqual([]);
    const summary = page.locator('.endpoint-tag-cell summary');
    await summary.click();
    await expect(page.locator('.endpoint-rule-sources')).toContainText('*.example.test');
    await summary.click();
  }
  await withEnlargedView(page, 320, 'both', async () => {
    const summary = page.locator('.endpoint-tag-cell summary');
    await summary.press('Enter');
    const sources = page.locator('.endpoint-rule-sources');
    await expect(sources.locator('code')).toHaveText('*.example.test');
    await expectWholeWords(sources);
    await summary.press('Enter');
    await expect(sources).toBeHidden();
  });
  guard.assertNone();
});
