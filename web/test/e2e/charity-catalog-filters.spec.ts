import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expectSingleLineActions, expectWholeWords, withEnlargedView } from '../controls';
import { numberedResponse } from './numbered-fixtures';
import { USER_ORIGIN } from './ports';
import {
  assertNoSensitiveBrowserPersistence,
  collectConsoleViolations,
  installURLPersistenceObserver,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
} from './support';
import { expect, test, type Page } from './test';

const NOW = 1_800_000_000;
const EVIDENCE_DIR = process.env.NONBIRI_VISUAL_DIR
  ? resolve(process.env.NONBIRI_VISUAL_DIR)
  : null;

type JSONRecord = Record<string, unknown>;
type BrowserContext = Parameters<typeof installURLPersistenceObserver>[0];

interface CatalogFixtureModel extends JSONRecord {
  model_types: readonly string[];
  id: string;
  provider: string;
  model: string;
  full_name: string;
  public_description: string;
  enabled: boolean;
  allowed_levels: number[];
  level_allowed: boolean;
  availability: 'level_denied' | 'no_usable_key' | 'available';
  currently_available: boolean;
  available_types: readonly string[];
  usable_types: readonly string[];
  available_for_me: boolean;
}

interface CatalogFixture {
  readonly models: readonly CatalogFixtureModel[];
  readonly requests: string[];
}

const MODEL_DEFINITIONS: ReadonlyArray<
  readonly [string, readonly number[], boolean, boolean, string]
> = [
  ['1', [1, 2, 3, 4, 5], true, true, 'alpha'],
  ['2', [1, 3, 5], true, true, 'beta'],
  ['3', [3], false, true, 'denied-available'],
  ['4', [3], false, false, 'denied-unavailable'],
  ['5', [1, 2], true, false, 'unavailable'],
  ['6', [1, 4, 5], true, true, 'gamma'],
  ['7', [1, 3], true, true, 'needle-available'],
  ['8', [2, 4], false, true, 'delta-denied'],
  ['9', [1, 3, 4], true, false, 'needle-unavailable'],
  ['10', [1, 2, 3], true, true, 'epsilon'],
  ['11', [1, 5], true, true, 'zeta'],
  ['12', [2], false, true, 'eta-denied'],
  ['13', [1, 2, 3], true, true, 'theta'],
  ['14', [1, 3], true, true, 'iota'],
  ['15', [1, 4], true, true, 'kappa'],
  ['16', [1, 2], true, false, 'lambda'],
  ['17', [3, 5], false, true, 'mu-denied'],
  ['18', [3, 5], false, false, 'nu-denied'],
  ['19', [1, 3, 5], true, true, 'xi'],
  ['20', [1, 2, 4], true, true, 'omicron'],
  ['21', [2], false, true, 'pi-denied'],
  ['22', [1, 2, 3], true, false, 'rho'],
  ['23', [1, 3, 4], true, true, 'sigma'],
  ['24', [1, 5], true, true, 'tau'],
  ['25', [1, 2, 3, 4, 5], true, true, 'upsilon'],
  ['26', [3], false, true, 'phi-denied'],
];

function capabilityModel(id: string, model: string) {
  const modelTypes = modelTypesForID(id);
  return {
    recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
    effective_discount: { source: 'fixed', percent: 80, next_change_at: null },

    model_types: modelTypes,
    id,
    provider: 'provider',
    model,
    full_name: `[公益]provider/${model}`,
    pricing: {
      current_user_price_milli: '2400',
      current_user_prices_milli: null,

      mode: 'per_request',
      user_price_milli: '3000',
      discounted_user_price_milli: '2400',
      user_prices_milli: null,
      discounted_user_prices_milli: null,
    },
    discount: {
      enabled: true,
      percent: 80,
      start_at: NOW - 60,
      end_at: NOW + 3_600,
    },
  };
}

function modelTypesForID(id: string): string[] {
  const types = ['chat_completions', 'embeddings', 'images_generations'] as const;
  return [types[(Number(id) - 1) % types.length]];
}

function catalogModel(
  id: string,
  allowedLevels: readonly number[],
  levelAllowed: boolean,
  currentlyAvailable: boolean,
  name: string,
): CatalogFixtureModel {
  if (levelAllowed !== allowedLevels.includes(1))
    throw new Error('Catalog fixture must match the L1 session.');
  return {
    ...capabilityModel(id, `model-${id.padStart(2, '0')}`),
    public_description: `Fixture ${name} public description`,
    enabled: true,
    allowed_levels: [...allowedLevels],
    level_allowed: levelAllowed,
    availability: levelAllowed
      ? currentlyAvailable
        ? 'available'
        : 'no_usable_key'
      : 'level_denied',
    currently_available: currentlyAvailable,
    available_types: currentlyAvailable ? modelTypesForID(id) : [],
    usable_types: currentlyAvailable && levelAllowed ? modelTypesForID(id) : [],
    available_for_me: currentlyAvailable && levelAllowed,
  };
}

function createCatalogFixture(): CatalogFixture {
  return {
    models: MODEL_DEFINITIONS.map(([id, levels, allowed, available, name]) =>
      catalogModel(id, levels, allowed, available, name),
    ),
    requests: [],
  };
}

function catalogCapability(fixture: CatalogFixture): JSONRecord {
  return {
    state: 'available',
    models: fixture.models.map(
      ({
        id,
        provider,
        model,
        full_name,
        pricing,
        discount,
        model_types,
        recurring_discount,
        effective_discount,
      }) => ({
        model_types,
        id,
        provider,
        model,
        full_name,
        pricing,
        discount,
        recurring_discount,
        effective_discount,
      }),
    ),
    donation_intake: 'open',
    server_now: NOW,
  };
}

function matchesCatalogRequest(model: CatalogFixtureModel, url: URL): boolean {
  const query = url.searchParams.get('q');
  if (
    query &&
    !`${model.full_name} ${model.public_description}`.toLowerCase().includes(query.toLowerCase())
  ) {
    return false;
  }
  const allowedForMe = url.searchParams.get('allowed_for_me');
  if (allowedForMe === 'true' && !model.level_allowed) return false;
  if (allowedForMe === 'false' && model.level_allowed) return false;
  const allowedLevel = url.searchParams.get('allowed_level');
  if (allowedLevel && !model.allowed_levels.includes(Number(allowedLevel))) return false;
  const currentlyAvailable = url.searchParams.get('currently_available');
  if (currentlyAvailable === 'true' && !model.currently_available) return false;
  if (currentlyAvailable === 'false' && model.currently_available) return false;
  const caller = url.searchParams.get('available_for_me');
  if (caller && caller !== String(model.available_for_me)) return false;
  const modelType = url.searchParams.get('model_type');
  if (modelType && modelType !== 'all' && !model.model_types.includes(modelType)) return false;
  return true;
}

function catalogPage(fixture: CatalogFixture, url: URL): JSONRecord {
  const pageSize = Number(url.searchParams.get('page_size') ?? '20');
  const requestedPage = Number(url.searchParams.get('page') ?? '1');
  const filtered = fixture.models.filter((model) => matchesCatalogRequest(model, url));
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const start = (page - 1) * pageSize;
  return {
    models: filtered.slice(start, start + pageSize),
    pagination: {
      page: String(page),
      page_size: pageSize,
      total_items: String(filtered.length),
      total_pages: String(totalPages),
    },
    donation_intake: 'open',
    server_now: NOW,
  };
}

async function installCatalogFixture(
  context: BrowserContext,
  page: Page,
  fixture: CatalogFixture,
  locale: 'en' | 'zh',
  theme: 'light' | 'dark',
  width: number,
  forbiddenToken: string,
) {
  const consoleGuard = collectConsoleViolations(page);
  await installURLPersistenceObserver(context, [forbiddenToken]);
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(
    ({ selectedLocale, selectedTheme }) => {
      localStorage.setItem('nb.lang', selectedLocale);
      localStorage.setItem('nb.theme', selectedTheme);
    },
    { selectedLocale: locale, selectedTheme: theme },
  );
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/donations?view=current&page=1&page_size=20',
    body: numberedResponse([], '1', 20),
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() !== 'GET' ||
      url.origin !== USER_ORIGIN ||
      url.pathname !== '/api/charity/models'
    ) {
      await route.fallback();
      return;
    }
    if (url.searchParams.get('view') === 'donation_intake') {
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        body: JSON.stringify({ donation_intake: 'open' }),
      });
      return;
    }
    if (url.searchParams.get('view') !== 'catalog') {
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        body: JSON.stringify(catalogCapability(fixture)),
      });
      return;
    }
    fixture.requests.push(`${url.pathname}${url.search}`);
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      body: JSON.stringify(catalogPage(fixture, url)),
    });
  });
  return { consoleGuard, forbiddenToken, locale, theme };
}

async function saveScreenshot(page: Page, name: string): Promise<void> {
  if (!EVIDENCE_DIR) return;
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: resolve(EVIDENCE_DIR, `${name}.png`) });
}

async function assertAppliedPresentation(page: Page, count: number): Promise<void> {
  const chips = page.locator('.economy-catalog-filters .nb-chip');
  await expect(chips).toHaveCount(count);
  for (const chip of await chips.all()) {
    await expect(chip).toBeVisible();
    await expect(chip.getByRole('button')).toHaveAccessibleName(/Remove|移除/);
    const box = await chip.getByRole('button').boundingBox();
    expect(box && box.width >= 40 && box.height >= 40).toBeTruthy();
  }
}

/** Opens the folded catalog filters when needed; the open state persists for the session. */
async function openFilters(page: Page) {
  const filters = page.locator('.economy-catalog-filters');
  await expect(filters).toBeVisible();
  const more = filters.locator('.nb-filter__more');
  await expect(more).toHaveCount(1);
  if (!(await more.evaluate((element) => (element as HTMLDetailsElement).open)))
    await more.locator('summary').click();
  await expect(filters.getByRole('combobox')).toHaveCount(5);
  for (const control of await filters.getByRole('combobox').all()) {
    await expect(control).toBeVisible();
  }
}

async function expectCatalogOptionsToFit(page: Page) {
  const clipped = await page
    .locator('.economy-catalog-filters select')
    .evaluateAll(async (fields) => {
      await document.fonts.ready;
      const ctx = document.createElement('canvas').getContext('2d')!;
      return fields.flatMap((field) => {
        const select = field as HTMLSelectElement;
        const style = getComputedStyle(select);
        ctx.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ');
        // Native selects can hide a suffix without increasing the page's scroll width.
        const arrow = style.appearance === 'none' ? 0 : 18;
        const available =
          select.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight) -
          arrow;
        return Array.from(select.options, ({ label }) => ({
          label,
          width: ctx.measureText(label).width,
          available,
        })).filter(({ width }) => width > available + 1);
      });
    });
  expect(clipped).toEqual([]);
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const layout = await page.evaluate(() => ({
    viewport: innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  expect(layout.documentWidth, JSON.stringify(layout)).toBeLessThanOrEqual(layout.viewport);
  expect(layout.bodyWidth, JSON.stringify(layout)).toBeLessThanOrEqual(layout.viewport);
}

test('catalog preflight follows the current tab even while a check is pending', async ({
  context,
  page,
}) => {
  const fixture = createCatalogFixture();
  const { consoleGuard } = await installCatalogFixture(
    context,
    page,
    fixture,
    'zh',
    'light',
    390,
    'catalog-preflight',
  );
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let checks = 0;
  await page.route('**/api/model-preflight?*', async (route) => {
    const name = new URL(route.request().url()).searchParams.get('model');
    const model = fixture.models.find((row) => row.full_name === name);
    expect(model).toBeDefined();
    checks++;
    await pending;
    await route.fulfill({
      json: {
        model: name,
        scope: 'charity',
        found: true,
        has_caller_key: true,
        feature_enabled: true,
        charity_suspended: false,
        model_enabled: true,
        user_level: 1,
        allowed_levels: model?.allowed_levels,
        level_allowed: true,
        required_milli: 0,
        balance_sufficient: true,
        currently_available: true,
        availability: 'available',
        model_types: model?.model_types,
        usable_types: model?.model_types,
        requested_type_supported: true,
      },
    });
  });
  await page.goto(USER_ORIGIN + '/charity?tab=donations');
  const models = page.locator('#charity-tab-models');
  await models.click();
  const open = page.getByRole('button', { name: '接入与预检', exact: true }).nth(1);
  const sheet = page.getByRole('dialog');
  const position = () => open.evaluate((button) => button.getBoundingClientRect().top);
  try {
    await open.click();
    await expect(sheet).toBeVisible();
    await expect.poll(() => checks).toBe(1);
    await page.goBack();
    await expect(page.locator('#charity-tab-donations')).toHaveAttribute('aria-selected', 'true');
    await expect(sheet).toHaveCount(0);
  } finally {
    release();
  }
  await page.goForward();
  await expect(models).toHaveAttribute('aria-selected', 'true');
  await expect(open).toBeVisible();
  await expect(sheet).toHaveCount(0);
  expect(checks).toBe(1);
  await open.evaluate((button) => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const before = await position();
  await open.click();
  await expect(sheet.locator('.api-preflight-item').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await expect.poll(async () => Math.abs((await position()) - before)).toBeLessThanOrEqual(1);
  expect(checks).toBe(2);
  consoleGuard.assertNone();
});

for (const [locale, width, fontSize] of [
  ['en', 390, 16],
  ['zh', 320, 32],
] as const) {
  test(`catalog offers a readable manual copy after clipboard denial (${locale})`, async ({
    context,
    page,
  }) => {
    const fixture = createCatalogFixture();
    const { consoleGuard } = await installCatalogFixture(
      context,
      page,
      fixture,
      locale,
      'light',
      width,
      'catalog-manual-copy',
    );
    await page.addInitScript(() => {
      let denied = true;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          async writeText() {
            if (denied) {
              denied = false;
              throw new Error('synthetic clipboard denial');
            }
          },
        },
      });
      Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    });
    await page.goto(USER_ORIGIN + '/charity?allowed_for_me=all&currently_available=all');
    const actions = page.locator('.economy-catalog-results td[data-cell="action"]').first();
    const copy = actions.getByRole('button').first();
    await expect(copy).toBeVisible();
    await page.evaluate((px) => {
      document.documentElement.style.fontSize = px + 'px';
    }, fontSize);
    await copy.click();
    const status = actions.getByRole('status');
    await expect(status).toContainText(locale === 'zh' ? '复制失败' : 'Copy failed');
    const manual = actions.getByRole('textbox');
    await expect(manual).toHaveValue(fixture.models[0]!.full_name);
    await expect(manual).toHaveAttribute('readonly', '');
    await assertNoHorizontalOverflow(page);
    const laidOut = await actions.evaluate((cell) => {
      const bounds = cell.getBoundingClientRect();
      const notice = cell.querySelector('[role="status"]')!.getBoundingClientRect();
      const field = cell.querySelector('textarea')!.getBoundingClientRect();
      return (
        [...cell.querySelectorAll('button')].every(
          (button) => button.getBoundingClientRect().bottom <= notice.top,
        ) &&
        notice.height > 0 &&
        notice.bottom <= field.top &&
        [notice, field].every(
          (box) =>
            box.left >= bounds.left - 1 &&
            box.right <= bounds.right + 1 &&
            box.bottom <= bounds.bottom + 1,
        )
      );
    });
    expect(laidOut).toBe(true);
    const selection = () =>
      manual.evaluate((el: HTMLTextAreaElement) =>
        el.value.slice(el.selectionStart, el.selectionEnd),
      );
    await manual.click();
    await expect.poll(selection).toBe(fixture.models[0]!.full_name);
    await copy.focus();
    await page.keyboard.press('Tab');
    await expect(manual).toBeFocused();
    await expect.poll(selection).toBe(fixture.models[0]!.full_name);
    await copy.click();
    await expect(status).toContainText(locale === 'zh' ? '已复制' : 'Copied');
    await expect(manual).toHaveCount(0);
    await assertNoHorizontalOverflow(page);
    consoleGuard.assertNone();
  });
}

test('showing the full description action cannot repeatedly resize its own column', async ({
  context,
  page,
}) => {
  const fixture = createCatalogFixture();
  const setup = await installCatalogFixture(
    context,
    page,
    fixture,
    'en',
    'light',
    1280,
    'catalog-column-sizing',
  );
  await page.goto(`${USER_ORIGIN}/charity?allowed_for_me=all&currently_available=all`);
  const names = page.locator('.charity-model-name');
  await expect(names).toHaveCount(20);
  // Near the two-column breakpoint the action used to widen its own
  // column enough to make three summaries stop wrapping every other frame.
  const frames = await names.first().evaluate(async (name) => {
    await document.fonts.ready;
    const samples = [];
    for (let i = 0; i < 16; i++) {
      await new Promise(requestAnimationFrame);
      if (i < 6) continue;
      samples.push(
        JSON.stringify([
          name.getBoundingClientRect().width,
          document.documentElement.scrollHeight,
          document.querySelectorAll('.charity-catalog-more').length,
        ]),
      );
    }
    return [...new Set(samples)];
  });
  expect(frames).toHaveLength(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.setViewportSize({ width: 1280, height: 900 });
  await names.first().click();
  await expect(names.first()).toHaveAttribute('aria-expanded', 'true');
  await names.first().click();
  await expect(names.first()).toHaveAttribute('aria-expanded', 'false');
  for (const item of await page.locator('.charity-catalog-description').all()) {
    const clipped = await item
      .locator('.charity-catalog-summary')
      .evaluate((el) => el.clientHeight < el.scrollHeight);
    await expect(item.getByRole('button')).toHaveCount(clipped ? 1 : 0);
  }
  setup.consoleGuard.assertNone();
});

test('opening a model late does not restart a price window or keep a stale discount while checking', async ({
  context,
  page,
}) => {
  const fixture = createCatalogFixture();
  await installCatalogFixture(context, page, fixture, 'en', 'light', 1280, 'catalog-price-time');
  const model = fixture.models[0]!;
  model.effective_discount = { source: 'fixed', percent: 80, next_change_at: NOW + 12 };
  model.discount = { enabled: true, percent: 80, start_at: NOW - 60, end_at: NOW + 12 };
  const last = fixture.models[19]!;
  last.effective_discount = model.effective_discount;
  last.discount = model.discount;
  await page.clock.install({ time: new Date('2040-04-01T23:59:00Z') });
  await page.clock.pauseAt(new Date('2040-04-02T00:00:00Z'));
  let reads = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/charity/models?view=catalog&**', async (route) => {
    if (++reads === 2) {
      await pending;
      await route.fulfill({ status: 503, json: { error: { code: 'temporarily_unavailable' } } });
      return;
    }
    await route.fallback();
  });
  await page.goto(`${USER_ORIGIN}/charity?allowed_for_me=all&currently_available=all`);
  const expand = page.locator('.charity-model-name').first();
  const prices = page.locator('.charity-prices-compact');
  // Advance startup notifications without counting real browser load as time
  // the user spent looking at the price.
  await expect
    .poll(async () => {
      await page.clock.runFor(25);
      return prices.count();
    })
    .toBe(20);
  await expect(prices.first()).toContainText('2.4');
  await page.clock.fastForward(8000);
  await expand.click();
  const detail = page.getByRole('region', { name: model.full_name, exact: true });
  await expect(detail).toBeVisible();
  try {
    await expect(detail).toContainText('Price changes in 0m 4s');
    await page.clock.fastForward(5000);
    await expect.poll(() => reads).toBe(2);
    await expect(prices.first()).not.toContainText('2.4');
    await expect(detail).not.toContainText('2.4');
    await expect(detail).toContainText('Checking the latest price');
    await expect(page.getByRole('button', { name: 'Check price again' })).toHaveCount(0);
    await page.clock.runFor(25);
    await expect(page.locator('.economy-catalog-results')).toHaveAttribute('aria-busy', 'true');
    await expect(prices.nth(1)).toContainText('2.4');
    await page.clock.fastForward(15000);
    expect(reads).toBe(2);
  } finally {
    release();
    await page.clock.resume();
  }
  const retry = page
    .locator('.economy-catalog-card')
    .getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await expect(prices.first()).toContainText('The last price has expired.');
  await expect(prices.nth(1)).toContainText('2.4');
  await expect(detail.getByRole('button', { name: 'Check price again' })).toBeVisible();
  await expect(prices.first().getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Check price again' })).toHaveCount(2);
  const checkLast = prices.last().getByRole('button', { name: 'Check price again' });
  await expectSingleLineActions(checkLast);
  await page.setViewportSize({ width: 320, height: 740 });
  await expectSingleLineActions(checkLast);
  await checkLast.scrollIntoViewIfNeeded();
  await expect(retry).not.toBeInViewport();
  model.effective_discount = { source: 'fixed', percent: 100, next_change_at: null };
  model.pricing = { ...(model.pricing as JSONRecord), current_user_price_milli: '3000' };
  last.effective_discount = model.effective_discount;
  last.pricing = model.pricing;
  await checkLast.click();
  await expect(prices.last().getByLabel('Current price: 3', { exact: true })).toBeInViewport();
  await expect(detail.getByLabel('Current price: 3', { exact: true })).toBeVisible();
  await expect(prices.first()).not.toContainText('2.4');
  await expect(prices.nth(1)).toContainText('2.4');
  expect(reads).toBe(3);
});

test('a repeated expired price does not loop and has a manual retry', async ({ context, page }) => {
  const fixture = createCatalogFixture();
  await installCatalogFixture(context, page, fixture, 'en', 'light', 1280, 'expired-catalog-price');
  const model = fixture.models[0]!;
  model.effective_discount = { source: 'fixed', percent: 80, next_change_at: NOW };
  await page.goto(`${USER_ORIGIN}/charity?allowed_for_me=all&currently_available=all`);
  const first = page.locator('.charity-prices-compact').first();
  await expect.poll(() => fixture.requests.length).toBe(2);
  const refresh = first.getByRole('button', { name: 'Check price again', exact: true });
  await expect(refresh).toBeVisible();
  await expect(first).not.toContainText('2.4');
  model.effective_discount = { source: 'fixed', percent: 100, next_change_at: null };
  model.pricing = { ...(model.pricing as JSONRecord), current_user_price_milli: '3000' };
  await refresh.click();
  await expect(first.getByLabel('Current price: 3', { exact: true })).toBeVisible();
  await expect(refresh).toHaveCount(0);
  expect(fixture.requests).toHaveLength(3);
});

test('one delayed catalog refresh covers a discount boundary', async ({ context, page }) => {
  const fixture = createCatalogFixture();
  await installCatalogFixture(
    context,
    page,
    fixture,
    'en',
    'light',
    1440,
    'catalog-discount-boundary',
  );
  // Keep the two-second deadline independent of the browser's wall-clock offset.
  await page.clock.install({ time: new Date('2025-01-01T00:00:00.400Z') });
  fixture.models[0]!.effective_discount = { source: 'fixed', percent: 80, next_change_at: NOW + 2 };
  let reads = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/charity/models?view=catalog&**', async (route) => {
    reads++;
    if (reads > 1) await held;
    await route.fallback();
  });
  await page.goto(`${USER_ORIGIN}/charity?allowed_for_me=all&currently_available=all`);
  await expect(page.locator('.charity-model-name')).toHaveCount(20);
  await page.clock.fastForward(3000);
  await expect.poll(() => reads).toBeGreaterThan(1);
  expect(reads).toBe(2);
  fixture.models[0]!.effective_discount = { source: 'fixed', percent: 80, next_change_at: null };
  release();
  await expect.poll(() => fixture.requests.length).toBe(2);
  await expect(page.locator('.charity-model-name')).toHaveCount(20);
});

for (const locale of ['zh', 'en'] as const) {
  test(`catalog shows the charity board beside or below the models ${locale}`, async ({
    context,
    page,
  }) => {
    const fixture = createCatalogFixture();
    const setup = await installCatalogFixture(
      context,
      page,
      fixture,
      locale,
      locale === 'zh' ? 'dark' : 'light',
      1440,
      `catalog-layout-${locale}-ephemeral`,
    );
    await page.goto(`${USER_ORIGIN}/charity?allowed_for_me=all&currently_available=all`);
    await expect(page.locator('.charity-model-name')).toHaveCount(20);
    const catalog = page.locator('.economy-catalog-card');
    const summary = page.locator('.economy-catalog-pagination');
    const ranking = page.locator('.progression-ranking');
    const sidebar = page.locator('.economy-charity-sidebar');
    for (const width of [320, 390, 768, 1440, 1920, 2560, 3766]) {
      await page.setViewportSize({ width, height: 1000 });
      await assertNoHorizontalOverflow(page);
      await expect(ranking).toBeVisible();
      const box = (await catalog.boundingBox())!;
      const side = (await sidebar.boundingBox())!;
      const board = (await ranking.boundingBox())!;
      const notice = (await sidebar.locator(':scope > .nb-fold').boundingBox())!;
      if (width >= 1440) expect(side.x).toBeGreaterThanOrEqual(box.x + box.width);
      else expect(side.y).toBeGreaterThanOrEqual(box.y + box.height);
      expect(notice.y).toBeGreaterThanOrEqual(board.y + board.height);
      expect(Math.abs(notice.width - side.width)).toBeLessThan(2);
      const list = (await page.locator('.economy-catalog-results > .nb-table-wrap').boundingBox())!;
      expect(list.x + list.width).toBeLessThanOrEqual(box.x + box.width);
      await page.evaluate(() => scrollTo(0, 0));
      if ([390, 1440, 3766].includes(width))
        await saveScreenshot(page, `charity-layout-${locale}-${width}`);
    }
    await summary.getByRole('button', { name: /Next|下一页/ }).click();
    await expect(page.locator('.charity-model-name')).toHaveCount(6);
    await expect(summary).toContainText('26');
    await expect(summary.getByRole('button', { name: /Next|下一页/ })).toBeDisabled();
    setup.consoleGuard.assertNone();
  });
}

for (const width of [390, 1440]) {
  test(
    'charity tabs retain the catalog and show the leaderboard with shared models at ' +
      width +
      'px',
    async ({ context, page }) => {
      const fixture = createCatalogFixture();
      const setup = await installCatalogFixture(
        context,
        page,
        fixture,
        'en',
        width === 390 ? 'dark' : 'light',
        width,
        'charity-tabs-ephemeral',
      );
      await page.route('**/api/charity/models?view=donation_intake', async (route) => {
        await route.fulfill({ json: { donation_intake: 'closed' } });
      });
      await page.goto(USER_ORIGIN + '/charity');
      const catalog = page.locator('.economy-catalog-card');
      const board = page.locator('.progression-ranking');
      const search = page.getByRole('searchbox', {
        name: 'Search model name or public description',
      });
      await expect(catalog).toBeVisible();
      await expect(board).toBeVisible();
      await search.fill('Retained search draft');
      for (const tab of ['My donations', 'Donate my keys']) {
        await page.getByRole('tab', { name: tab, exact: true }).click();
        await expect(catalog).toBeHidden();
        await expect(board).toBeHidden();
        await assertNoHorizontalOverflow(page);
      }
      await page.getByRole('tab', { name: 'Shared models', exact: true }).click();
      await expect(catalog).toBeVisible();
      await expect(search).toHaveValue('Retained search draft');
      await expect(board).toBeVisible();
      setup.consoleGuard.assertNone();
    },
  );
}

for (const locale of ['zh', 'en'] as const) {
  test(`catalog clears duplicate words and a missing result from the keyboard (${locale})`, async ({
    context,
    page,
  }) => {
    const zh = locale === 'zh';
    const fixture: CatalogFixture = {
      models: [catalogModel('1', [1, 3], true, false, 'request')],
      requests: [],
    };
    const setup = await installCatalogFixture(
      context,
      page,
      fixture,
      locale,
      zh ? 'dark' : 'light',
      393,
      `clear-catalog-${locale}`,
    );
    const card = page.locator('.economy-catalog-card');
    const search = card.getByRole('searchbox');
    const terms = '[A-Za-z]{3,}|清除|搜索词|全部|筛选|显示|模型';
    const clear = card.getByRole('button', { name: zh ? '清除搜索词' : 'Clear search term' });
    const reset = card.getByRole('button', { name: zh ? '清除全部筛选' : 'Clear all filters' });
    const results = card.locator('.charity-model-name');
    for (const query of ['q=one&q=two', 'q=no-match']) {
      await page.goto(
        USER_ORIGIN + '/charity?' + query + '&allowed_for_me=all&currently_available=all',
      );
      await expect(clear).toBeVisible();
      await withEnlargedView(page, 280, 'both', async () => {
        await expectWholeWords(clear, terms);
        await expectWholeWords(reset, terms);
        const count = fixture.requests.length;
        await clear.press('Enter');
        await expect(results).toHaveCount(1);
        await expect(search).toBeFocused();
        await expect(search).toBeInViewport({ ratio: 1 });
        await expect(search).toHaveValue('');
        await expect(reset).toBeDisabled();
        await page.keyboard.type('another');
        await expect(search).toHaveValue('another');
        await reset.press('Space');
        await expect(search).toBeFocused();
        await expect(search).toHaveValue('');
        expect(fixture.requests.length).toBe(count + 1);
      });
    }
    setup.consoleGuard.assertNone();
  });
  test(`catalog choices and prices stay legible with large text (${locale})`, async ({
    context,
    page,
  }) => {
    const fixture = createCatalogFixture();
    const setup = await installCatalogFixture(
      context,
      page,
      fixture,
      locale,
      locale === 'zh' ? 'dark' : 'light',
      390,
      `catalog-choice-${locale}`,
    );
    await page.goto(`${USER_ORIGIN}/charity?allowed_for_me=all&currently_available=all`);
    const table = page.locator('.economy-catalog-results > .nb-table-wrap');
    const controls = table.locator('tbody > tr').first().locator('td[data-cell="action"] button');
    await expect(controls).toHaveCount(2);
    // A button can fit inside the row while splitting a short word across two lines.
    expect(
      await controls.evaluateAll(async (buttons) => {
        await document.fonts.ready;
        return buttons.map((button) => {
          const range = document.createRange();
          range.selectNodeContents(button);
          return new Set(Array.from(range.getClientRects(), (rect) => Math.floor(rect.top))).size;
        });
      }),
    ).toEqual([1, 1]);
    const names = page.locator('.charity-model-name');
    await names.first().click();
    await expect(page.locator('.charity-price-wrap').first()).toBeVisible();
    await page.setViewportSize({ width: 320, height: 730 });
    await page.evaluate(async () => {
      document.documentElement.style.fontSize = '32px';
      await document.fonts.ready;
    });
    await openFilters(page);
    const filters = page.locator('.economy-catalog-filters');
    const choices = filters.getByRole('combobox');
    const modelType = choices.first();
    const assertChoices = async () => {
      await assertNoHorizontalOverflow(page);
      const mirrors = filters.locator('.nb-wrapping-select__label');
      await expect(mirrors).toHaveCount(5);
      for (let i = 0; i < 5; i++) {
        const label = await choices
          .nth(i)
          .evaluate((el) => (el as HTMLSelectElement).selectedOptions[0].label);
        await expect(mirrors.nth(i)).toBeVisible();
        await expect(mirrors.nth(i)).toHaveText(label);
      }
      const clipped = await page
        .locator(
          '.nb-wrapping-select__label, .economy-catalog-results button, .charity-price-wrap, .charity-price-pair, .model-types-summary, .progression-ranking button, .nb-toggle__text, .nb-filter__row, .nb-tabs [role=tab]',
        )
        .evaluateAll((elements) =>
          elements
            .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.className),
        );
      expect(clipped).toEqual([]);
    };
    await assertChoices();
    await page
      .locator('.economy-catalog-pagination')
      .getByRole('button', { name: /Next|下一页/ })
      .click();
    await expect(names).toHaveCount(6);
    await modelType.selectOption('responses_compact');
    await expect(names).toHaveCount(0);
    await expect.poll(() => fixture.requests.at(-1)).toContain('model_type=responses_compact');
    expect(new URL(page.url()).searchParams.get('model_type')).toBe('responses_compact');
    await assertChoices();
    const showAll = page.getByRole('button', {
      name: locale === 'en' ? 'Show all models' : '显示全部模型',
      exact: true,
    });
    if (locale === 'zh') await expectSingleLineActions(showAll);
    await showAll.click();
    await expect(names).toHaveCount(20);
    await expect(modelType).toHaveValue('all');
    expect(new URL(page.url()).searchParams.get('model_type')).toBe('all');
    await modelType.selectOption('responses_compact');
    await expect(names).toHaveCount(0);
    await modelType.press('Home');
    await expect(modelType).toHaveValue('all');
    await expect(names).toHaveCount(20);
    await assertChoices();
    await modelType.press('End');
    await expect(modelType).not.toHaveValue('all');
    await assertChoices();
    await filters
      .getByRole('button', {
        name: locale === 'en' ? 'Clear all filters' : '清除全部筛选',
        exact: true,
      })
      .click();
    await expect(modelType).toHaveValue('all');
    await expect(names).toHaveCount(20);
    await assertChoices();
    setup.consoleGuard.assertNone();
  });
}

test('catalog keeps pasted search text intact and never submits a truncated prefix', async ({
  context,
  page,
}) => {
  const fixture = createCatalogFixture();
  const setup = await installCatalogFixture(
    context,
    page,
    fixture,
    'en',
    'light',
    360,
    'catalog-length-ephemeral',
  );
  await page.goto(USER_ORIGIN + '/charity?q=needle');
  const filters = page.locator('.economy-catalog-filters');
  const search = filters.getByRole('searchbox');
  await expect(search).toHaveValue('needle');
  await expect.poll(() => fixture.requests.length).toBe(1);
  const submit = filters.getByRole('button', { name: 'Search', exact: true });
  for (const symbol of ['x', '界', '😀']) {
    const pasted = symbol.repeat(129);
    await search.fill('');
    await search.focus();
    await page.keyboard.insertText(pasted);
    expect(Array.from(await search.inputValue())).toHaveLength(129);
    await expect(search).toHaveAccessibleDescription(/128/);
    await expect(submit).toBeDisabled();
    await search.press('Enter');
    await expect(page).toHaveURL(/q=needle/);
    expect(fixture.requests).toHaveLength(1);
  }
  const atLimit = '😀'.repeat(128);
  await search.fill(atLimit);
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page).toHaveURL((url) => url.searchParams.get('q') === atLimit);
  await expect.poll(() => fixture.requests.length).toBe(2);
  expect(new URL(fixture.requests[1]!, USER_ORIGIN).searchParams.get('q')).toBe(atLimit);
  await assertNoHorizontalOverflow(page);
  await page.goBack();
  await expect(search).toHaveValue('needle');
  await expect(search).not.toHaveAttribute('aria-invalid', 'true');
  const longWord = 'x'.repeat(128);
  await search.fill(longWord);
  await search.press('Enter');
  await expect(page).toHaveURL((url) => url.searchParams.get('q') === longWord);
  const chip = filters.locator('.nb-chip').filter({ hasText: longWord });
  await expect(chip).toBeVisible();
  await expect(page.locator('.economy-catalog-results')).toContainText(longWord);
  await assertNoHorizontalOverflow(page);
  const bounds = await chip.evaluate((node) => {
    const remove = node.querySelector('button')!.getBoundingClientRect();
    const parent = node.closest('.nb-filter')!.getBoundingClientRect();
    return { right: remove.right - parent.right, width: remove.width };
  });
  expect(bounds.right).toBeLessThanOrEqual(1);
  expect(bounds.width).toBeGreaterThanOrEqual(40);
  await chip.getByRole('button').click();
  await expect(search).toHaveValue('');
  await expect(page.locator('.economy-catalog-results')).not.toContainText(longWord);
  const badLink = 'x'.repeat(129);
  const reads = fixture.requests.length;
  await page.goto(USER_ORIGIN + '/charity?q=' + badLink);
  await expect(search).toHaveValue(badLink);
  await expect(filters.locator('.nb-chip').filter({ hasText: badLink })).toHaveCount(0);
  await expect(filters.getByRole('button', { name: 'Remove access filter' })).toBeVisible();
  await expect(filters.getByRole('button', { name: 'Remove availability filter' })).toBeVisible();
  await expect(search).toHaveAccessibleDescription(/128/);
  await expect(filters.getByRole('button', { name: 'Search', exact: true })).toBeDisabled();
  await assertNoHorizontalOverflow(page);
  expect(fixture.requests).toHaveLength(reads);
  await filters.getByRole('button', { name: 'Clear all filters', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect.poll(() => fixture.requests.length).toBe(reads + 1);
  setup.consoleGuard.assertNone();
});

test('catalog filters use a counted complete sample and restore URL-backed state', async ({
  context,
  page,
}) => {
  const fixture = createCatalogFixture();
  const setup = await installCatalogFixture(
    context,
    page,
    fixture,
    'en',
    'light',
    1_280,
    'catalog-filters-functional-ephemeral',
  );
  await page.goto(`${USER_ORIGIN}/charity`);

  const level = page.getByRole('combobox', { name: 'Allowed for level', exact: true });
  const access = page.getByRole('combobox', { name: 'Your access', exact: true });
  const availability = page.getByRole('combobox', {
    name: 'Currently available',
    exact: true,
  });
  const search = page.getByRole('searchbox', { name: 'Search model name or public description' });
  const pageSize = page.getByRole('combobox', { name: 'Items per page', exact: true });
  const clear = page
    .locator('.economy-catalog-filters')
    .getByRole('button', { name: 'Clear all filters', exact: true });
  const defaults = async () => {
    await openFilters(page);
    await level.selectOption('all');
    await access.selectOption('true');
    await availability.selectOption('true');
  };
  // Filters start folded; the summary counts the two default filters, which show as chips.
  await expect(page.locator('.economy-catalog-filters summary')).toHaveText('More filters · 2');
  await expect(level).toBeHidden();
  await assertAppliedPresentation(page, 2);
  await openFilters(page);

  await expect(page.locator('.charity-model-name')).toHaveCount(14);
  await expect(level).toHaveValue('all');
  await expect(access).toHaveValue('true');
  await expect(availability).toHaveValue('true');
  await assertAppliedPresentation(page, 2);
  expect(fixture.requests).toContain(
    '/api/charity/models?view=catalog&page=1&page_size=20&allowed_for_me=true&currently_available=true',
  );

  const mine = page.getByRole('combobox', { name: 'Availability for you', exact: true });
  await expect(mine).toHaveValue('all');
  await mine.selectOption('false');
  await expect(page.getByText(/Active catalog filters are hiding models/)).toBeVisible();
  await expect(page.locator('.charity-model-name')).toHaveCount(0);
  expect(fixture.requests.at(-1)).toContain('available_for_me=false');
  await mine.selectOption('true');
  await expect(page.locator('.charity-model-name')).toHaveCount(14);
  expect(fixture.requests.at(-1)).toContain('available_for_me=true');
  await page.getByRole('button', { name: 'Remove my availability filter' }).click();
  await expect(mine).toHaveValue('all');
  expect(new URL(page.url()).searchParams.has('available_for_me')).toBe(false);
  await level.selectOption('3');
  await expect(page.locator('.charity-model-name')).toHaveCount(9);
  await expect(access).toHaveValue('true');
  await expect(availability).toHaveValue('true');
  await expect(fixture.requests.at(-1)).toBe(
    '/api/charity/models?view=catalog&page=1&page_size=20&allowed_for_me=true&allowed_level=3&currently_available=true',
  );

  await access.selectOption('false');
  await expect(page.getByText('[公益]provider/model-03', { exact: true })).toBeVisible();
  await expect(page.locator('.charity-model-name')).toHaveCount(3);
  await expect(level).toHaveValue('3');
  await expect(availability).toHaveValue('true');
  await expect(fixture.requests.at(-1)).toBe(
    '/api/charity/models?view=catalog&page=1&page_size=20&allowed_for_me=false&allowed_level=3&currently_available=true',
  );

  await availability.selectOption('false');
  await expect(page.getByText('[公益]provider/model-04', { exact: true })).toBeVisible();
  await expect(page.locator('.charity-model-name')).toHaveCount(2);
  await expect(level).toHaveValue('3');
  await expect(access).toHaveValue('false');
  await expect(fixture.requests.at(-1)).toBe(
    '/api/charity/models?view=catalog&page=1&page_size=20&allowed_for_me=false&allowed_level=3&currently_available=false',
  );

  await clear.click();
  await expect(level).toHaveValue('all');
  await expect(access).toHaveValue('all');
  await expect(availability).toHaveValue('all');
  await assertAppliedPresentation(page, 0);
  await defaults();
  await expect(page.locator('.charity-model-name')).toHaveCount(14);
  await expect(level).toHaveValue('all');
  await expect(access).toHaveValue('true');
  await expect(availability).toHaveValue('true');
  await assertAppliedPresentation(page, 2);

  await level.selectOption('3');
  await expect(page.locator('.charity-model-name')).toHaveCount(9);
  await level.selectOption('all');
  await expect(access).toHaveValue('true');
  await expect(availability).toHaveValue('true');
  await expect(page.locator('.charity-model-name')).toHaveCount(14);
  await access.selectOption('all');
  await expect(page.locator('.charity-model-name')).toHaveCount(20);
  await availability.selectOption('all');
  await expect(page.locator('.charity-model-name')).toHaveCount(20);
  await expect(page.getByText('26 items', { exact: true })).toBeVisible();
  expect(fixture.requests).toContain('/api/charity/models?view=catalog&page=1&page_size=20');

  await defaults();
  await expect(page.locator('.charity-model-name')).toHaveCount(14);
  await search.fill('needle');
  await search.press('Enter');
  await expect(page.getByText('[公益]provider/model-07', { exact: true })).toBeVisible();
  await expect(page.locator('.charity-model-name')).toHaveCount(1);
  await expect(page).toHaveURL(/q=needle/);
  const searchURL = page.url();
  await page.goBack();
  await expect(page).not.toHaveURL(/q=needle/);
  await expect(search).toHaveValue('');
  await expect(page.locator('.charity-model-name')).toHaveCount(14);
  await page.goForward();
  await expect(page).toHaveURL(searchURL);
  await expect(page.getByText('[公益]provider/model-07', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('[公益]provider/model-07', { exact: true })).toBeVisible();

  await search.fill('');
  await search.press('Enter');
  await expect(page).not.toHaveURL(/q=needle/);
  await expect(search).toHaveValue('');
  await expect(page.locator('.charity-model-name')).toHaveCount(14);
  await openFilters(page);
  await access.selectOption('all');
  await expect(page.locator('.charity-model-name')).toHaveCount(20);
  await availability.selectOption('all');
  await pageSize.selectOption('10');
  await expect(page.locator('.charity-model-name')).toHaveCount(10);
  await expect(page.getByText('26 items', { exact: true })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Pagination', exact: true })
    .getByRole('button', { name: 'Next', exact: true })
    .click();
  await expect(page.getByText('[公益]provider/model-11', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('page') === '2' && url.searchParams.get('page_size') === '10',
  );
  expect(fixture.requests.at(-1)).toBe('/api/charity/models?view=catalog&page=2&page_size=10');
  await page.reload();
  await expect(page.getByText('[公益]provider/model-11', { exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByText('[公益]provider/model-01', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/page=1&page_size=10/);
  await page.goForward();
  await expect(page.getByText('[公益]provider/model-11', { exact: true })).toBeVisible();

  await assertNoHorizontalOverflow(page);
  await assertNoSensitiveBrowserPersistence(page, [setup.forbiddenToken]);
  setup.consoleGuard.assertNone();
});

test('model type filters combine with search and reset pagination', async ({ context, page }) => {
  const fixture = createCatalogFixture();
  const setup = await installCatalogFixture(
    context,
    page,
    fixture,
    'en',
    'light',
    1_280,
    'catalog-type-filters-ephemeral',
  );
  await page.goto(`${USER_ORIGIN}/charity`);

  await openFilters(page);
  const modelType = page.getByRole('combobox', { name: 'Model type', exact: true });
  const search = page.getByRole('searchbox', { name: 'Search model name or public description' });
  const pageSize = page.getByRole('combobox', { name: 'Items per page', exact: true });
  await modelType.selectOption('all');
  await search.fill('model');
  await search.press('Enter');
  await pageSize.selectOption('10');
  await page
    .getByRole('navigation', { name: 'Pagination', exact: true })
    .getByRole('button', { name: 'Next', exact: true })
    .click();
  await expect(page).toHaveURL(/page=2&page_size=10/);

  await openFilters(page);
  for (const operation of ['chat_completions', 'embeddings', 'images_generations']) {
    await modelType.selectOption(operation);
    await expect(modelType).toHaveValue(operation);
    await expect(search).toHaveValue('model');
    await expect(page).toHaveURL(
      (url) => url.searchParams.get('page') === '1' && url.searchParams.get('page_size') === '10',
    );
    await expect
      .poll(() => {
        const lastRequest = fixture.requests.at(-1);
        return lastRequest
          ? new URL(lastRequest, USER_ORIGIN).searchParams.get('model_type')
          : null;
      })
      .toBe(operation);
    const request = new URL(fixture.requests.at(-1)!, USER_ORIGIN);
    expect(request.searchParams.get('q')).toBe('model');
    expect(request.searchParams.get('model_type')).toBe(operation);
    expect(request.searchParams.get('page')).toBe('1');
    const expected = fixture.models.filter(
      (model) =>
        model.model_types.includes(operation) &&
        model.level_allowed &&
        model.currently_available &&
        `${model.full_name} ${model.public_description}`.toLowerCase().includes('model'),
    );
    const visible = page.locator('.charity-model-name code');
    await expect(visible).toHaveCount(expected.length);
    await expect(visible).toHaveText(expected.map((model) => model.full_name));
  }

  setup.consoleGuard.assertNone();
});

for (const locale of ['en', 'zh'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [390, 768, 1440] as const) {
      test(`catalog applied filters remain readable at ${width}px (${locale}, ${theme})`, async ({
        context,
        page,
      }) => {
        const fixture = createCatalogFixture();
        const setup = await installCatalogFixture(
          context,
          page,
          fixture,
          locale,
          theme,
          width,
          `catalog-filters-${locale}-${theme}-${width}-ephemeral`,
        );
        await page.goto(`${USER_ORIGIN}/charity`);

        const copy =
          locale === 'zh'
            ? {
                level: '某等级可访问',
                access: '本人访问权限',
                availability: '当前是否可用',
                modelType: '模型类型',
                applied: '已应用',
              }
            : {
                level: 'Allowed for level',
                access: 'Your access',
                availability: 'Currently available',
                modelType: 'Model type',
                applied: 'Applied',
              };
        const level = page.getByRole('combobox', { name: copy.level, exact: true });
        const access = page.getByRole('combobox', { name: copy.access, exact: true });
        const availability = page.getByRole('combobox', {
          name: copy.availability,
          exact: true,
        });
        const modelType = page.getByRole('combobox', {
          name: copy.modelType,
          exact: true,
        });
        await expect(page.locator('.charity-model-name').first()).toBeVisible();
        await openFilters(page);
        await expectCatalogOptionsToFit(page);
        await expect(level).toHaveValue('all');
        await expect(access).toHaveValue('true');
        await expect(availability).toHaveValue('true');
        await expect(modelType).toHaveValue('all');
        await assertAppliedPresentation(page, 2);

        await modelType.selectOption('images_generations');
        await expect(modelType).toHaveValue('images_generations');
        await assertAppliedPresentation(page, 3);
        await level.selectOption('3');
        await expect(level).toHaveValue('3');
        await assertAppliedPresentation(page, 4);
        await assertNoHorizontalOverflow(page);
        await expect(page.locator('html')).toHaveAttribute(
          'lang',
          locale === 'zh' ? 'zh-CN' : 'en',
        );
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await saveScreenshot(page, `charity-catalog-${locale}-${theme}-${width}`);
        await assertNoSensitiveBrowserPersistence(page, [setup.forbiddenToken]);
        setup.consoleGuard.assertNone();
      });
    }
  }
}

for (const [width, locale, theme] of [
  [1440, 'en', 'light'],
  [768, 'en', 'dark'],
  [390, 'zh', 'dark'],
] as const) {
  test(`catalog empty recovery shows mixed prices at ${width} ${locale}`, async ({
    context,
    page,
  }) => {
    const tokenModel = catalogModel('2', [1, 3], true, false, 'token');
    tokenModel.pricing = {
      current_user_price_milli: null,
      current_user_prices_milli: {
        uncached_input: '617',
        cache_write_input: '1234',
        cache_read_input: '1851',
        output: '2468',
      },

      mode: 'per_token',
      user_price_milli: null,
      discounted_user_price_milli: null,
      user_prices_milli: {
        uncached_input: '1234',
        cache_write_input: '2468',
        cache_read_input: '3702',
        output: '4936',
      },
      discounted_user_prices_milli: {
        uncached_input: '617',
        cache_write_input: '1234',
        cache_read_input: '1851',
        output: '2468',
      },
    };
    tokenModel.discount = { enabled: true, percent: 50, start_at: NOW - 60, end_at: NOW + 3600 };
    const fixture: CatalogFixture = {
      models: [catalogModel('1', [1, 3], true, false, 'request'), tokenModel],
      requests: [],
    };
    const setup = await installCatalogFixture(
      context,
      page,
      fixture,
      locale,
      theme,
      width,
      'mixed-price-ephemeral',
    );
    await page.goto(`${USER_ORIGIN}/charity`);
    const showAll = page.getByRole('button', {
      name: locale === 'en' ? 'Show all models' : '显示全部模型',
      exact: true,
    });
    await expect(showAll).toBeVisible();
    await saveScreenshot(page, `catalog-empty-${width}-${locale}-${theme}`);
    await showAll.click();
    await expect(page.locator('.charity-model-name')).toHaveCount(2);
    const rows = page.locator('.economy-catalog-results tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).locator('.charity-prices-compact')).toContainText('2.4');
    await expect(rows.nth(1).locator('.charity-prices-compact')).toContainText('0.617');
    await expect(rows.nth(1).locator('.charity-prices-compact')).toContainText('1.234');
    await expect(rows.nth(1).locator('.charity-prices-compact')).toContainText('1.851');
    await expect(rows.nth(1).locator('.charity-prices-compact')).toContainText('2.468');
    await assertNoHorizontalOverflow(page);
    await page.evaluate(() => scrollTo(0, 0));
    if (EVIDENCE_DIR)
      await page.screenshot({
        path: resolve(EVIDENCE_DIR, `catalog-mixed-${width}-${locale}-${theme}.png`),
        fullPage: true,
      });
    await page.locator('.charity-model-name').nth(1).click();
    await expect(
      page.getByRole('region', { name: tokenModel.full_name, exact: true }),
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);
    setup.consoleGuard.assertNone();
  });
}

test.describe('catalog description disclosure', () => {
  test.use({ hasTouch: true });
  test('shows the full text control only for clipped rows as the column changes', async ({
    context,
    page,
  }) => {
    const fixture = createCatalogFixture();
    const compact =
      '同一模型的标准版和扩展版对输入长度和请求计费有不同限制。提交前请确认当前为标准版。';
    const multiline = 'First paragraph.\n\nSecond paragraph.\n\nLast paragraph.';
    fixture.models[0].public_description = compact;
    fixture.models[1].public_description = multiline;
    const setup = await installCatalogFixture(
      context,
      page,
      fixture,
      'en',
      'light',
      390,
      'description-text-ephemeral',
    );
    await page.goto(`${USER_ORIGIN}/charity`);
    const rows = page.locator('.charity-catalog-description');
    const first = rows.nth(0);
    const second = rows.nth(1);
    await expect(first).toContainText(compact);
    await expect(rows.nth(2).getByRole('button')).toHaveCount(0);
    const url = page.url();
    await second.getByRole('button').tap();
    const detail = page.getByRole('region', { name: fixture.models[1].full_name, exact: true });
    await expect(detail).toBeVisible();
    expect(await detail.locator('p').first().textContent()).toBe(multiline);
    await second.getByRole('button').press('Enter');
    await expect(detail).not.toBeAttached();
    // Large type makes even the short, single-paragraph description overflow.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '24px';
    });
    const firstSummary = first.locator('.charity-catalog-summary');
    await expect
      .poll(() => firstSummary.evaluate((node) => node.scrollHeight > node.clientHeight))
      .toBe(true);
    await first.getByRole('button').tap();
    const firstDetail = page.getByRole('region', {
      name: fixture.models[0].full_name,
      exact: true,
    });
    await expect(firstDetail).toContainText(compact);
    await first.getByRole('button').press('Space');
    await expect(firstDetail).not.toBeAttached();
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('font-size');
    });
    await page.setViewportSize({ width: 1920, height: 1000 });
    await expect
      .poll(() => firstSummary.evaluate((node) => node.scrollHeight <= node.clientHeight))
      .toBe(true);
    await expect(first.getByRole('button')).toHaveCount(0);
    expect(page.url()).toBe(url);
    setup.consoleGuard.assertNone();
  });
});
