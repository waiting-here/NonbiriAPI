import { chatProjection } from '../fixtures/resourceScopes';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pixelContrastSamples } from './appearance-contrast';
import { numberedPage } from './numbered-fixtures';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertNoSensitiveBrowserPersistence,
  assertReadablePlaceholder,
  assertReadableSelection,
  collectConsoleViolations,
  installURLPersistenceObserver,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';
import { defaultStewardPermissions } from '../../src/shared/operations/stewardPermissions';
import { expect, test, type Page } from './test';
import {
  clickDisclosure,
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';

type BrowserContext = ReturnType<Page['context']>;
type Locator = ReturnType<Page['locator']>;
type RouteHandler = NonNullable<Parameters<Page['route']>[1]>;
type Route = Parameters<RouteHandler>[0];

const NOW = 1_800_000_000;
const PAGE_SIZE = 10;
const DETAIL_DONATION_ID = '20';
const DETAIL_MODEL_ID = '20';
const DETAIL_SOURCE_INDEX = 19;
const DETAIL_SOURCE_KEY = sourceKey(DETAIL_SOURCE_INDEX);
const EVIDENCE_DIR = process.env.NONBIRI_VISUAL_DIR
  ? resolve(process.env.NONBIRI_VISUAL_DIR)
  : null;

type Station = 'admin' | 'user';
type Role = 'admin' | 'level6';
type Frame = 'admin' | 'steward';
type JSONRecord = Record<string, unknown>;
type DetailMode = 'ok' | 'slow' | 'error' | 'forbidden';

interface DetailGate {
  promise: Promise<void>;
  release: () => void;
}

interface FixtureState {
  detailMode: DetailMode;
  detailGate?: DetailGate;
  listGate?: DetailGate;
  detailReads: string[];
  listReads: string[];
  sourceReads: string[];
  sourceKeyReads: string[];
  modelReads: string[];
}

interface StationSetup {
  station: Station;
  role: Role;
  frame: Frame;
  origin: string;
  root: string;
  marker: string;
  consoleGuard: ReturnType<typeof collectConsoleViolations>;
}

function sourceKey(index: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return 'dsg_' + 'A'.repeat(41) + alphabet[index] + 'A';
}

function safeSource(index: number): JSONRecord {
  return {
    kind: 'custom',
    connector_type: 'openai-compatible',
    base_url: 'https://detail-source-' + (index + 1) + '.example.test/v1',
  };
}

function handling(): JSONRecord {
  return {
    state: 'pending',
    revision: '1',
    processed_at: null,
    processed_by_role: null,
    closed_at: null,
    closed_reason: null,
  };
}

function keyFor(index: number, donationID = String(index + 1)): JSONRecord {
  return {
    id: String(1_000 + index),
    binding_count: '0',
    idle: true,
    endpoint_key_id: String(2_000 + index),
    display_head: 'detail-head',
    display_tail: String(index + 1),
    safe_source: safeSource(index),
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
    token_reserve: 0,
    authorized_expires_at: null,
    expires_at: null,
    failure_disable_threshold: '10',
    smart_backoff: null,
    streak: { generation: '1', count: '0', failure_disabled: false },
    ended_reason: null,
    safe_note: 'Synthetic detail note',
    max_concurrency: 4,
    max_rpm: 60,
    donation_id: donationID,
    key_id: String(1_000 + index),
    donation_revision: '1',
    rule_count: '0',
    rules: [],
    handling: handling(),
  };
}

function keyForDonation(index: number): JSONRecord {
  const key = keyFor(index);
  const base = { ...key };
  for (const field of [
    'donation_id',
    'key_id',
    'donation_revision',
    'rule_count',
    'rules',
    'handling',
  ]) {
    delete base[field];
  }
  return base;
}

function stateCounts(): JSONRecord {
  return {
    available: '1',
    rate_limited: '0',
    pending: '0',
    disabled: '0',
    suspended: '0',
    exhausted: '0',
    expired: '0',
    ended: '0',
  };
}

function donationSummary(index: number): JSONRecord {
  const id = String(index + 1);
  return {
    id,
    status: 'approved',
    revision: '1',
    handling: handling(),
    description: 'Reviewable donation ' + id,
    review_result: { decision: 'approve', reason: 'Accepted', reviewed_at: NOW },
    created_at: NOW - index,
    updated_at: NOW,
    key_count: '1',
    state_counts: stateCounts(),
    source_count: '1',
    sources: [safeSource(index)],
    reviewer: { user_id: '9', role: 'admin' },
    owner: { user_id: '42', discord_id: null, display_name: 'Fixture donor ' + id },
  };
}

const LONG_DETAIL_TEXT =
  'A deliberately long detail description that must wrap across the narrow layout. ' +
  'The shared resource remains visible while its detail is open. '.repeat(9);

function donationDetail(index: number): JSONRecord {
  const summary = donationSummary(index);
  return {
    id: summary.id,
    status: summary.status,
    revision: summary.revision,
    handling: summary.handling,
    description: LONG_DETAIL_TEXT,
    review_result: summary.review_result,
    keys: [keyForDonation(index)],
    owner: summary.owner,
    reviewer: summary.reviewer,
    created_at: summary.created_at,
    updated_at: summary.updated_at,
  };
}

function model(index: number): JSONRecord {
  const id = String(index + 1);
  return {
    recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
    effective_discount: { source: 'none', percent: 100, next_change_at: null },
    server_now: 1800000000,

    model_types: ['chat_completions', 'embeddings'],
    route_strategy: 'expiry_weighted',
    id,
    provider: 'DetailProvider',
    model: 'detail-model-' + id,
    full_name: '[公益]DetailProvider/detail-model-' + id,
    enabled: true,
    allowed_levels: [1, 2, 3, 4, 5],
    public_description: LONG_DETAIL_TEXT,
    token_reserve_credits: null,
    pricing: { mode: 'per_request', user_price: '1', donor_reward: '0' },
    discount: { enabled: false, percent: 0, start_at: null, end_at: null },
    transport_rule: 'passthrough',
    cloudflare_proxy_enabled: false,
    cloudflare_proxy_mode: 'direct',
    flatten_tool_calls: false,
    revision: '1',
    binding_revision: '0',
    binding_count: '0',
    rolling_success: { sample_count: '0', success_count: '0', percent: null },
    created_at: NOW - index,
    updated_at: NOW,
  };
}

function sourceSummary(index: number): JSONRecord {
  return {
    source_key: sourceKey(index),
    safe_source: safeSource(index),
    donation_count: '1',
    key_count: '1',
    usable_key_count: '1',
    pending_donation_count: '0',
  };
}

function sourceKeyPageItem(index: number): JSONRecord {
  return keyFor(index, String(index + 1));
}

function detailGate(): DetailGate {
  let release!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    release = resolvePromise;
  });
  return { promise, release };
}

function stationConfig(station: Station): {
  station: Station;
  role: Role;
  frame: Frame;
  origin: string;
  root: string;
  marker: string;
} {
  return station === 'admin'
    ? {
        station,
        role: 'admin',
        frame: 'admin',
        origin: ADMIN_ORIGIN,
        root: '/admin/api',
        marker: 'detail-browser-admin-marker-8f2a',
      }
    : {
        station,
        role: 'level6',
        frame: 'steward',
        origin: USER_ORIGIN,
        root: '/api/steward',
        marker: 'detail-browser-steward-marker-4b7c',
      };
}

async function prepareStation(
  context: BrowserContext,
  page: Page,
  station: Station,
  width = 1_280,
  locale: 'en' | 'zh' = 'en',
  theme: 'light' | 'dark' = 'light',
): Promise<StationSetup> {
  const config = stationConfig(station);
  const consoleGuard = collectConsoleViolations(page);
  await installURLPersistenceObserver(context, [config.marker]);
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(
    ({ locale, theme }) => {
      localStorage.setItem('nb.lang', locale);
      localStorage.setItem('nb.theme', theme);
    },
    { locale, theme },
  );
  await mockPublicConfig(page, station);
  await mockRoleSession(page, station, config.role);
  return { ...config, consoleGuard };
}

async function fulfillJSON(route: Route, value: unknown, status = 200): Promise<void> {
  await route.fulfill({
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify(value),
  });
}

function listRows(): JSONRecord[] {
  return Array.from({ length: 21 }, (_, index) => donationSummary(index));
}

function modelRows(): JSONRecord[] {
  return Array.from({ length: 21 }, (_, index) => model(index));
}

function sourceRows(): JSONRecord[] {
  return Array.from({ length: 21 }, (_, index) => sourceSummary(index));
}

async function installManagementRoutes(
  page: Page,
  station: Station,
  state: FixtureState,
  terminalReviews = false,
): Promise<void> {
  const config = stationConfig(station);
  const rows = listRows().map((row, index) => {
    if (!terminalReviews) return row;
    const status = index % 5 < 3 ? 'expired' : 'deleted';
    const manual = index % 5 === 2;
    const reviewed = manual || index % 5 === 0 || index % 5 === 3;
    return {
      ...row,
      status,
      review_result: reviewed
        ? { decision: 'approve', reason: manual ? 'Accepted' : '', reviewed_at: NOW }
        : null,
      reviewer: manual ? { user_id: null, role: 'steward' } : null,
      handling: {
        ...handling(),
        state: 'closed',
        closed_at: NOW,
        closed_reason: status === 'expired' ? 'expired' : reviewed ? 'terminated' : 'withdrawn',
      },
      state_counts: {
        ...stateCounts(),
        available: '0',
        rate_limited: '0',
        [status === 'expired' ? 'expired' : 'ended']: '1',
      },
    };
  });
  const models = modelRows();
  const sources = sourceRows();
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== config.origin || request.method() !== 'GET') {
      await route.fallback();
      return;
    }
    const path = url.pathname;
    if (path.match(new RegExp('^' + config.root + '/donations/[1-9][0-9]*/uses$'))) {
      await fulfillJSON(route, numberedPage([], url.searchParams));
      return;
    }
    if (path === config.root + '/donations') {
      state.listReads.push(url.search);
      await state.listGate?.promise;
      const status = url.searchParams.get('review_status') ?? url.searchParams.get('status');
      await fulfillJSON(
        route,
        numberedPage(status ? rows.filter((row) => row.status === status) : rows, url.searchParams),
      );
      return;
    }
    const donationMatch = path.match(new RegExp('^' + config.root + '/donations/([1-9][0-9]*)$'));
    if (donationMatch) {
      state.detailReads.push(url.search);
      if (state.detailMode === 'slow') await state.detailGate?.promise;
      if (state.detailMode === 'error') {
        await fulfillJSON(
          route,
          { error: { code: 'fixture_detail_error', message: 'Synthetic detail error.' } },
          200,
        );
        return;
      }
      if (state.detailMode === 'forbidden') {
        await fulfillJSON(
          route,
          { error: { code: 'forbidden', message: 'Synthetic capability loss.' } },
          403,
        );
        return;
      }
      const index = Number(donationMatch[1]) - 1;
      const detail = donationDetail(index);
      if (terminalReviews) {
        const summary = rows[index];
        for (const field of ['status', 'review_result', 'reviewer', 'handling'])
          detail[field] = summary[field];
        detail.keys = [
          {
            ...keyForDonation(index),
            charity_state: summary.status === 'expired' ? 'expired' : 'ended',
            ended_reason:
              summary.status === 'expired'
                ? 'expired'
                : summary.review_result
                  ? 'terminated'
                  : 'withdrawn',
          },
        ];
      }
      await fulfillJSON(route, detail);
      return;
    }
    const donationKeysMatch = path.match(
      new RegExp('^' + config.root + '/donations/([1-9][0-9]*)/keys$'),
    );
    if (donationKeysMatch) {
      const index = Number(donationKeysMatch[1]) - 1;
      await fulfillJSON(route, numberedPage([keyFor(index)], url.searchParams));
      return;
    }
    if (path === config.root + '/charity-models') {
      state.modelReads.push(url.search);
      await fulfillJSON(route, numberedPage(models, url.searchParams));
      return;
    }
    const modelMatch = path.match(new RegExp('^' + config.root + '/charity-models/([1-9][0-9]*)$'));
    if (modelMatch) {
      state.detailReads.push(url.search);
      if (state.detailMode === 'slow') await state.detailGate?.promise;
      if (state.detailMode === 'error') {
        await fulfillJSON(
          route,
          { error: { code: 'fixture_detail_error', message: 'Synthetic detail error.' } },
          500,
        );
        return;
      }
      if (state.detailMode === 'forbidden') {
        await fulfillJSON(
          route,
          { error: { code: 'forbidden', message: 'Synthetic capability loss.' } },
          403,
        );
        return;
      }
      await fulfillJSON(route, model(Number(modelMatch[1]) - 1));
      return;
    }
    if (path.match(new RegExp('^' + config.root + '/charity-models/[1-9][0-9]*/bindings$'))) {
      await fulfillJSON(route, { bindings: [], binding_revision: '0' });
      return;
    }
    if (
      path.match(new RegExp('^' + config.root + '/charity-models/[1-9][0-9]*/binding-candidates$'))
    ) {
      await fulfillJSON(route, numberedPage([], url.searchParams));
      return;
    }
    if (path === config.root + '/donation-sources') {
      state.sourceReads.push(url.search);
      await fulfillJSON(route, numberedPage(sources, url.searchParams));
      return;
    }
    if (path === config.root + '/logs') {
      await fulfillJSON(route, numberedPage([], url.searchParams));
      return;
    }
    const sourceKeysMatch = path.match(
      new RegExp('^' + config.root + '/donation-sources/(dsg_[A-Za-z0-9_-]{43})/keys$'),
    );
    if (sourceKeysMatch) {
      state.sourceKeyReads.push(url.search);
      const index = sources.findIndex(
        (entry) => entry.source_key === decodeURIComponent(sourceKeysMatch[1]),
      );
      if (index < 0) {
        await fulfillJSON(route, { error: { code: 'not_found', message: 'Unknown source.' } }, 404);
        return;
      }
      await fulfillJSON(route, numberedPage([sourceKeyPageItem(index)], url.searchParams));
      return;
    }
    await route.fallback();
  });
}

function donationListRow(page: Page, id = DETAIL_DONATION_ID): Locator {
  return page.getByRole('row').filter({
    has: page.getByText('Reviewable donation ' + id, { exact: true }),
  });
}

function modelListRow(page: Page, id = DETAIL_MODEL_ID): Locator {
  return page.getByRole('row').filter({
    has: page.getByText('[公益]DetailProvider/detail-model-' + id, { exact: true }),
  });
}

function sourceListItem(page: Page): Locator {
  return page.locator('.charity-source-browser__source').filter({
    hasText: 'detail-source-' + (DETAIL_SOURCE_INDEX + 1) + '.example.test',
  });
}

async function assertDetailFocusAndViewport(
  page: Page,
  target: Locator,
  options: { requireFocus?: boolean; requireViewport?: boolean } = {},
): Promise<void> {
  await expect(target).toBeVisible();
  if (options.requireFocus !== false) {
    await expect
      .poll(async () =>
        target.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return {
            focused: document.activeElement === element,
            top: rect.top,
            width: rect.width,
            right: rect.right,
            viewport: innerWidth,
          };
        }),
      )
      .toMatchObject({ focused: true });
  }
  const metrics = await target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      top: rect.top,
      right: rect.right,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
    };
  });
  if (options.requireViewport !== false) {
    expect(metrics.top, 'detail top must be in the viewport').toBeGreaterThanOrEqual(-2);
    expect(metrics.top, 'detail top must enter the viewport after navigation').toBeLessThan(
      metrics.viewportHeight,
    );
  }
  expect(metrics.right, 'detail must fit the viewport').toBeLessThanOrEqual(
    metrics.viewportWidth + 1,
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function assertListButtonFocus(button: Locator): Promise<void> {
  await expect
    .poll(async () => button.evaluate((element) => document.activeElement === element))
    .toBe(true);
}

async function assertURLState(
  page: Page,
  expected: { pageParam: string; pageSizeParam: string; page: string; pageSize: string },
): Promise<void> {
  const params = new URL(page.url()).searchParams;
  expect(params.get(expected.pageParam)).toBe(expected.page);
  expect(params.get(expected.pageSizeParam)).toBe(expected.pageSize);
}

async function saveScreenshot(page: Page, name: string): Promise<void> {
  if (!EVIDENCE_DIR) return;
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: resolve(EVIDENCE_DIR, name + '.png'), fullPage: true });
  await page.screenshot({ path: resolve(EVIDENCE_DIR, name + '-viewport.png') });
}

async function assertStationClean(page: Page, setup: StationSetup): Promise<void> {
  await assertNoSensitiveBrowserPersistence(page, [setup.marker]);
  setup.consoleGuard.assertNone();
}

async function exerciseDonationNavigation(
  page: Page,
  setup: StationSetup,
  state: FixtureState,
): Promise<void> {
  const path =
    setup.station === 'admin'
      ? '/charity?handling=pending&q=reviewable&donations_page=2&donations_page_size=10'
      : '/steward?tab=charity&charity_section=donations&handling=pending&q=reviewable&donations_page=2&donations_page_size=10';
  await page.goto(setup.origin + path);
  const row = donationListRow(page);
  const openButton = row.getByRole('button', { name: 'Review', exact: true });
  await expect(openButton).toBeVisible();
  expect(
    await openButton.evaluate((button) => {
      const range = document.createRange();
      range.selectNodeContents(button);
      return range.getClientRects().length;
    }),
    'the short review label must stay on one line',
  ).toBe(1);
  await openButton.click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('donation_id'))
    .toBe(DETAIL_DONATION_ID);
  await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toBeVisible();
  const detailTarget = page.locator('.nb-detail-target');
  await expect(detailTarget).toHaveCount(1);
  await assertDetailFocusAndViewport(page, detailTarget);
  await assertURLState(page, {
    pageParam: 'donations_page',
    pageSizeParam: 'donations_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });
  expect(state.listReads).toContain('?handling=pending&q=reviewable&page=2&page_size=10');
  expect(state.detailReads.length).toBeGreaterThanOrEqual(1);
  await saveScreenshot(page, setup.station + '-donation-detail-1280-light-en');

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toBeVisible();
  // A reload must preserve the selected detail and focus. The browser keeps its
  // scroll restoration position, so viewport entry is asserted on the actual
  // list-to-detail actions below rather than treating refresh as a new action.
  await assertDetailFocusAndViewport(page, page.locator('.nb-detail-target'), {
    requireViewport: false,
  });

  await page.goBack();
  await expect(page).toHaveURL(/donations_page=2/);
  const mobileListButton = donationListRow(page).getByRole('button', {
    name: 'Review',
    exact: true,
  });
  await expect(mobileListButton).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await mobileListButton.click();
  await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toBeVisible();
  const mobileDetailTarget = page.locator('.nb-detail-target');
  await expect(mobileDetailTarget).toHaveCount(1);
  await assertDetailFocusAndViewport(page, mobileDetailTarget);
  await saveScreenshot(page, setup.station + '-donation-detail-390-light-en');

  await page.goBack();
  await expect(page).toHaveURL(/donations_page=2/);
  const returnedButton = donationListRow(page).getByRole('button', {
    name: 'Review',
    exact: true,
  });
  await expect(returnedButton).toBeVisible();
  await assertListButtonFocus(returnedButton);
  await assertURLState(page, {
    pageParam: 'donations_page',
    pageSizeParam: 'donations_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });

  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toBeVisible();
  await assertDetailFocusAndViewport(page, page.locator('.nb-detail-target'));
  await assertURLState(page, {
    pageParam: 'donations_page',
    pageSizeParam: 'donations_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });
  await assertStationClean(page, setup);
}

type DonationArrivalOrder = 'list-first' | 'detail-first';

async function exerciseSourceToDonationNavigation(
  page: Page,
  setup: StationSetup,
  state: FixtureState,
  order: DonationArrivalOrder,
): Promise<void> {
  const path =
    '/charity?charity_section=sources&source_scope=active&sources_page=2&sources_page_size=10' +
    '&donations_page=2&donations_page_size=10';
  await page.goto(setup.origin + path);

  const sourceButton = sourceListItem(page).getByRole('button');
  await expect(sourceButton).toBeVisible();
  await sourceButton.click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('source_key'))
    .toBe(DETAIL_SOURCE_KEY);
  const sourceDetail = page.locator('.charity-source-browser__keys.nb-detail-target');
  await expect(sourceDetail).toBeVisible();
  await expect(sourceDetail.getByRole('heading', { name: /detail-source-20/ })).toBeVisible();

  const manageKey = sourceDetail.getByRole('button', {
    name: 'Manage donated key #1019',
    exact: true,
  });
  await expect(manageKey).toBeVisible();
  await manageKey.click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('donation_id'))
    .toBe(DETAIL_DONATION_ID);
  await expect(page).toHaveURL(/charity_section=donations/);

  const detailTarget = page.locator('.nb-detail-target');
  await expect(detailTarget).toHaveCount(1);
  if (order === 'list-first') {
    await expect.poll(() => state.listReads.length).toBeGreaterThan(0);
    await expect(donationListRow(page)).toBeVisible();
    await expect.poll(() => state.detailReads.length).toBeGreaterThan(0);
    state.detailGate!.release();
  } else {
    await expect.poll(() => state.detailReads.length).toBeGreaterThan(0);
    await expect.poll(() => state.listReads.length).toBeGreaterThan(0);
    await expect(donationListRow(page)).toHaveCount(0);
    await expect(
      detailTarget.getByRole('heading', { name: 'Donation review', exact: true }),
    ).toBeVisible();
    state.listGate!.release();
  }

  await expect(donationListRow(page)).toBeVisible();
  const donationHeading = detailTarget.getByRole('heading', {
    name: 'Donation review',
    exact: true,
  });
  const returnToList = detailTarget.getByRole('button', {
    name: 'Return to list',
    exact: true,
  });
  await expect(donationHeading).toBeVisible();
  await expect(returnToList).toBeVisible();
  await expect(donationHeading).toBeInViewport();
  await expect(returnToList).toBeInViewport();
  await assertDetailFocusAndViewport(page, detailTarget);
  await assertURLState(page, {
    pageParam: 'donations_page',
    pageSizeParam: 'donations_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });
  expect(state.listReads).toContain('?page=2&page_size=10');

  if (order === 'detail-first') {
    const manualScroll = await page.evaluate(() => {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
      return window.scrollY;
    });
    expect(manualScroll).toBeGreaterThan(0);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    expect(await page.evaluate(() => window.scrollY)).toBe(manualScroll);
  }

  await returnToList.click();
  await expect(page).toHaveURL(/charity_section=sources/);
  await expect(page).not.toHaveURL(/donation_id=/);
  const returnedByButton = page.locator('.charity-source-browser__keys.nb-detail-target');
  await expect(returnedByButton).toBeVisible();
  await expect(returnedByButton.getByRole('heading', { name: /detail-source-20/ })).toBeVisible();
  await assertDetailFocusAndViewport(page, returnedByButton);
  await assertURLState(page, {
    pageParam: 'sources_page',
    pageSizeParam: 'sources_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });

  await page.goto(
    setup.origin +
      '/charity?charity_section=donations&donation_id=20&donation_from=sources' +
      '&source_key=' +
      encodeURIComponent(DETAIL_SOURCE_KEY) +
      '&sources_page=2&sources_page_size=10&donations_page=2&donations_page_size=10',
  );
  await expect(page).toHaveURL(/charity_section=donations/);
  await expect(page).toHaveURL(/donation_id=20/);
  await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toBeVisible();
  await assertDetailFocusAndViewport(page, page.locator('.nb-detail-target'), {
    requireViewport: false,
  });
  await assertURLState(page, {
    pageParam: 'donations_page',
    pageSizeParam: 'donations_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });

  await page.goBack();
  await expect(page).toHaveURL(/charity_section=sources/);
  await expect(page).not.toHaveURL(/donation_id=/);
  const returnedSourceDetail = page.locator('.charity-source-browser__keys.nb-detail-target');
  await expect(returnedSourceDetail).toBeVisible();
  await expect(
    returnedSourceDetail.getByRole('heading', { name: /detail-source-20/ }),
  ).toBeVisible();
  await assertDetailFocusAndViewport(page, returnedSourceDetail);
  await assertURLState(page, {
    pageParam: 'sources_page',
    pageSizeParam: 'sources_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });
  await assertStationClean(page, setup);
}

async function exerciseSourceNavigation(
  page: Page,
  setup: StationSetup,
  state: FixtureState,
): Promise<void> {
  const path =
    setup.station === 'admin'
      ? '/charity?charity_section=sources&source_scope=active&source_q=detail&sources_page=2&sources_page_size=10'
      : '/steward?tab=charity&charity_section=sources&source_scope=active&source_q=detail&sources_page=2&sources_page_size=10';
  await page.goto(setup.origin + path);
  const source = sourceListItem(page);
  const sourceButton = source.getByRole('button');
  await expect(sourceButton).toBeVisible();
  await sourceButton.click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('source_key'))
    .toBe(DETAIL_SOURCE_KEY);
  const detailTarget = page.locator('.charity-source-browser__keys.nb-detail-target');
  await expect(detailTarget).toBeVisible();
  const bindingFilter = detailTarget.getByRole('combobox', {
    name: 'Binding filter',
    exact: true,
  });
  await expect(bindingFilter).toHaveValue('');
  await expect(bindingFilter.locator('option')).toHaveText([
    'All binding states',
    'Idle only',
    'Bound only',
  ]);
  await expect(detailTarget.getByRole('heading', { name: /detail-source-20/ })).toBeVisible();
  await assertDetailFocusAndViewport(page, detailTarget);
  await assertURLState(page, {
    pageParam: 'sources_page',
    pageSizeParam: 'sources_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });
  expect(state.sourceReads).toContain('?q=detail&scope=active&key_state=all&page=2&page_size=10');
  expect(state.sourceKeyReads.length).toBeGreaterThanOrEqual(1);
  await saveScreenshot(page, setup.station + '-source-detail-1280-light-en');

  await page.goBack();
  await expect(page).not.toHaveURL(/source_key=/);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileSourceButton = sourceListItem(page).getByRole('button');
  await expect(mobileSourceButton).toBeVisible();
  await mobileSourceButton.click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('source_key'))
    .toBe(DETAIL_SOURCE_KEY);
  await expect(detailTarget).toBeVisible();
  await assertDetailFocusAndViewport(page, detailTarget);
  await saveScreenshot(page, setup.station + '-source-detail-390-light-en');

  await page.goBack();
  await expect(page).not.toHaveURL(/source_key=/);
  const returnedSourceButton = sourceListItem(page).getByRole('button');
  await expect(returnedSourceButton).toBeVisible();
  await assertListButtonFocus(returnedSourceButton);
  await assertURLState(page, {
    pageParam: 'sources_page',
    pageSizeParam: 'sources_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });
  await page.goForward();
  await expect(detailTarget).toBeVisible();
  await assertDetailFocusAndViewport(page, detailTarget, { requireViewport: false });
  await assertURLState(page, {
    pageParam: 'sources_page',
    pageSizeParam: 'sources_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });
  await assertStationClean(page, setup);
}

async function exerciseModelNavigation(
  page: Page,
  setup: StationSetup,
  state: FixtureState,
): Promise<void> {
  const path =
    setup.station === 'admin'
      ? '/charity?charity_section=models&model_q=detail&model_enabled=true&models_page=2&models_page_size=10'
      : '/steward?tab=charity&charity_section=models&model_q=detail&model_enabled=true&models_page=2&models_page_size=10';
  await page.goto(setup.origin + path);
  const row = modelListRow(page);
  const manageButton = row.getByRole('button', { name: 'Manage', exact: true });
  await expect(manageButton).toBeVisible();
  await manageButton.click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('charity_model'))
    .toBe(DETAIL_MODEL_ID);
  const detailTarget = page.locator('.nb-detail-target').filter({
    has: page.getByRole('heading', {
      name: '[公益]DetailProvider/detail-model-20',
      exact: true,
    }),
  });
  await expect(detailTarget).toHaveCount(1);
  await expect(
    detailTarget.getByRole('heading', {
      name: '[公益]DetailProvider/detail-model-20',
      exact: true,
    }),
  ).toBeVisible();
  await assertDetailFocusAndViewport(page, detailTarget);
  await assertURLState(page, {
    pageParam: 'models_page',
    pageSizeParam: 'models_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });
  expect(state.modelReads).toContain('?q=detail&enabled=true&page=2&page_size=10');
  await saveScreenshot(page, setup.station + '-model-detail-1280-light-en');

  await page.goBack();
  await expect(page).not.toHaveURL(/charity_model=/);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileManageButton = modelListRow(page).getByRole('button', {
    name: 'Manage',
    exact: true,
  });
  await expect(mobileManageButton).toBeVisible();
  await mobileManageButton.click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('charity_model'))
    .toBe(DETAIL_MODEL_ID);
  await expect(detailTarget).toBeVisible();
  await assertDetailFocusAndViewport(page, detailTarget);
  await saveScreenshot(page, setup.station + '-model-detail-390-light-en');

  await page.goBack();
  await expect(page).not.toHaveURL(/charity_model=/);
  const returnedManageButton = modelListRow(page).getByRole('button', {
    name: 'Manage',
    exact: true,
  });
  await expect(returnedManageButton).toBeVisible();
  await assertListButtonFocus(returnedManageButton);
  await assertURLState(page, {
    pageParam: 'models_page',
    pageSizeParam: 'models_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });
  await page.goForward();
  await expect(detailTarget).toBeVisible();
  await assertDetailFocusAndViewport(page, detailTarget, { requireViewport: false });
  await assertURLState(page, {
    pageParam: 'models_page',
    pageSizeParam: 'models_page_size',
    page: '2',
    pageSize: String(PAGE_SIZE),
  });
  await assertStationClean(page, setup);
}

function initialState(overrides: Partial<FixtureState> = {}): FixtureState {
  return {
    detailMode: 'ok',
    detailReads: [],
    listReads: [],
    sourceReads: [],
    sourceKeyReads: [],
    modelReads: [],
    ...overrides,
  };
}

async function useAccountArtwork(page: Page) {
  await page.route('**/api/appearance', (route) =>
    fulfillJSON(route, {
      selected: 'wandering',
      unlocked: ['default', 'wandering'],
      visible: ['default', 'wandering'],
      updated_at: null,
    }),
  );
}

for (const [discover, reset, quotas] of [
  [true, false, true],
  [false, true, false],
  [false, false, true],
  [false, false, false],
] as const) {
  test(`donation actions follow separate grants (discovery ${discover}, reset ${reset}, quotas ${quotas})`, async ({
    context,
    page,
  }) => {
    const setup = await prepareStation(context, page, 'user', 390);
    const session = userSession('level5');
    const policy = defaultStewardPermissions(5);
    policy.permissions['donations.discover'] = discover;
    policy.permissions['donations.manage_keys'] = reset;
    policy.permissions['donations.recurring'] = quotas;
    const body = { ...session, user: { ...session.user, steward_permissions: policy } };
    for (const path of ['/api/session', '/api/me'])
      await mockJson(page, { origin: setup.origin, method: 'GET', path, body });
    await installManagementRoutes(page, 'user', initialState());
    await page.goto(setup.origin + '/steward?tab=charity&charity_section=donations&donation_id=20');
    const detail = page.locator('.nb-detail-target');
    await expect(
      detail.getByRole('heading', { name: 'Donation review', exact: true }),
    ).toBeVisible();
    await expect(detail.getByRole('heading', { name: 'Donation keys', exact: true })).toBeVisible();
    await expect(
      detail.getByRole('button', {
        name: 'Fetch models for all available keys in this donation',
        exact: true,
      }),
    ).toHaveCount(Number(discover));
    await expect(detail.getByRole('button', { name: 'Fetch model list', exact: true })).toHaveCount(
      Number(discover),
    );
    await expect(detail.locator('.donation-key-editor')).toHaveCount(1);
    await expect(detail.locator('.failure-reset-control')).toHaveCount(Number(reset));
    await expect(detail.locator('.recurring-limits-disclosure')).toHaveCount(Number(quotas));
    await expect(detail.locator('.model-limits')).toHaveCount(Number(quotas));
    const batch = page.getByRole('button', { name: 'Batch actions', exact: true });
    if (discover || reset) {
      await batch.click();
      await expect(
        page.getByRole('menuitem', { name: 'Fetch model lists', exact: true }),
      ).toHaveCount(Number(discover));
      await expect(
        page.getByRole('menuitem', { name: 'Reset failure counts', exact: true }),
      ).toHaveCount(Number(reset));
      await page.keyboard.press('Escape');
    } else {
      await expect(batch).toHaveCount(0);
    }
    await assertStationClean(page, setup);
  });
}

test('read-only model navigation distinguishes a filtered list and hidden sources', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'user', 375);
  const policy = defaultStewardPermissions(5);
  policy.permissions['charity.manage'] = false;
  policy.permissions['donations.manage_keys'] = false;
  const session = userSession('level5');
  const body = { ...session, user: { ...session.user, steward_permissions: policy } };
  for (const path of ['/api/session', '/api/me'])
    await mockJson(page, { origin: setup.origin, method: 'GET', path, body });
  await installManagementRoutes(page, 'user', initialState());
  const root = setup.origin + setup.root + '/charity-models';
  const row = { ...model(19), binding_count: '1' };
  let populated = false;
  await page.route(root + '?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    return fulfillJSON(route, numberedPage(populated && !params.has('q') ? [row] : [], params));
  });
  await page.route(root + '/20', (route) => fulfillJSON(route, row));
  await page.route(root + '/20/bindings', (route) =>
    fulfillJSON(route, { bindings: [], can_reorder: false, binding_revision: '1' }),
  );
  const url = setup.origin + '/steward?tab=charity&charity_section=models';
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'No charity models' })).toBeVisible();
  await expect(page.getByText(/Create a charity model, then/)).toHaveCount(0);
  populated = true;
  await page.goto(url + '&model_q=nomatch');
  await expect(page.getByRole('heading', { name: 'No matching charity models' })).toBeVisible();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  const open = modelListRow(page).getByRole('button', { name: 'View', exact: true });
  await open.click();
  await expect(page.getByRole('heading', { name: 'View charity model #20' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No visible sources' })).toBeVisible();
  await expect(page.getByText(/Add one or more candidates/)).toHaveCount(0);
  await page.getByRole('tab', { name: 'Model settings & pricing' }).click();
  await expect(page.locator('.charity-model-editor')).toBeVisible();
  await expect(page.getByRole('button', { name: /Save model|Discard edits/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Return to list', exact: true }).click();
  await assertListButtonFocus(open);
  await assertStationClean(page, setup);
});

for (const grant of ['manage', 'request_adaptation'] as const) {
  test(`a steward with no donation scope can still use model ${grant}`, async ({
    context,
    page,
  }) => {
    const setup = await prepareStation(context, page, 'user', 375);
    const policy = defaultStewardPermissions(5);
    policy.donation_scope = 'none';
    policy.permissions['charity.read'] = grant === 'manage';
    policy.permissions['charity.manage'] = grant === 'manage';
    policy.permissions['charity.request_adaptation'] = grant === 'request_adaptation';
    const session = userSession('level5');
    const body = { ...session, user: { ...session.user, steward_permissions: policy } };
    for (const path of ['/api/session', '/api/me'])
      await mockJson(page, { origin: setup.origin, method: 'GET', path, body });
    await installManagementRoutes(page, 'user', initialState());
    const base = setup.origin + setup.root + '/charity-models/20';
    const reads: string[] = [];
    let adaptations = 0;
    await page.route(base + '/bindings', (route) =>
      fulfillJSON(route, { error: { code: 'steward_permission_denied', message: 'Denied.' } }, 403),
    );
    await page.route(base + '/request-adaptation', (route) => {
      adaptations++;
      return fulfillJSON(route, {
        revision: '1',
        forward_headers: { mode: 'replace', values: [] },
        fixed_headers: { mode: 'replace', values: {} },
        body_defaults: { mode: 'replace', values: {} },
        body_forced: { mode: 'replace', values: {} },
        native_extension_paths: { mode: 'replace', values: [] },
        excluded_request_fields: [],
      });
    });
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (/\/(bindings|binding-candidates|donation-sources)(\/|$)/.test(path)) reads.push(path);
    });
    await page.goto(setup.origin + '/steward?tab=charity&charity_section=models&charity_model=20');
    await expect(
      page.getByRole('heading', { name: '[公益]DetailProvider/detail-model-20' }),
    ).toBeVisible();
    await expect(page.getByText(/Your donation scope is set to/)).toBeVisible();
    await expect(page.locator('.charity-model-bindings')).toHaveCount(0);
    expect(adaptations).toBe(0);
    if (grant === 'request_adaptation') {
      await page.locator('summary').filter({ hasText: 'Request adaptation' }).first().click();
      await expect(
        page.getByRole('button', { name: 'Save request adaptation', exact: true }),
      ).toBeVisible();
      expect(adaptations).toBe(1);
    }
    await page.getByRole('tab', { name: 'Model settings & pricing' }).click();
    await expect(page.locator('.charity-model-editor')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save model #20' })).toHaveCount(
      grant === 'manage' ? 1 : 0,
    );
    expect(reads).toEqual([]);
    await assertStationClean(page, setup);
  });
}

for (const mode of ['read', 'bind'] as const) {
  test(`a steward can inspect models without access to donation sources (${mode})`, async ({
    context,
    page,
  }) => {
    const setup = await prepareStation(context, page, 'user', 390);
    const policy = defaultStewardPermissions(5);
    policy.permissions['charity.manage'] = mode !== 'read';
    policy.permissions['donations.manage_keys'] = false;
    const session = userSession('level5');
    const body = { ...session, user: { ...session.user, steward_permissions: policy } };
    for (const path of ['/api/session', '/api/me'])
      await mockJson(page, { origin: setup.origin, method: 'GET', path, body });
    const state = initialState();
    await installManagementRoutes(page, 'user', state);
    const candidates: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/binding-candidates'))
        candidates.push(request.method());
    });
    await page.goto(setup.origin + '/steward?tab=charity&charity_section=models&charity_model=20');
    await expect(
      page.getByRole('heading', { name: '[公益]DetailProvider/detail-model-20' }),
    ).toBeVisible();
    await expect(page.locator('.charity-model-bindings')).toBeVisible();
    await expect(page.locator('.charity-source-browser, .charity-binding-picker')).toHaveCount(0);
    const modes = page.getByRole('combobox', { name: 'Add sources', exact: true });
    if (mode === 'read') {
      await expect(modes).toHaveCount(0);
      await expect(page.getByText('This model has no connected sources.')).toBeVisible();
    } else {
      const note = page.getByText(/Selecting models from a source requires/);
      await expect(note).toBeVisible();
      await modes.selectOption('group');
      await expect(note).toBeHidden();
      await expect.poll(() => candidates).toContain('GET');
      await modes.selectOption('single');
      await expect(note).toBeVisible();
    }
    await page.getByRole('tab', { name: 'Model settings & pricing' }).click();
    await expect(page).toHaveURL(/charity_model=20/);
    expect(state.sourceReads).toHaveLength(0);
    expect(state.sourceKeyReads).toHaveLength(0);
    await assertStationClean(page, setup);
  });
}

for (const operation of ['sources', 'keys'] as const) {
  test(`a revoked source grant keeps the model open and rechecks once (${operation})`, async ({
    context,
    page,
  }) => {
    const setup = await prepareStation(context, page, 'user', 390);
    const session = userSession('level5');
    const policy = defaultStewardPermissions(5);
    const body = { ...session, user: { ...session.user, steward_permissions: policy } };
    let denials = 0;
    let checks = 0;
    for (const path of ['/api/session', '/api/me'])
      await page.route(setup.origin + path, async (route) => {
        if (denials) checks++;
        await fulfillJSON(route, body);
      });
    const state = initialState();
    await installManagementRoutes(page, 'user', state);
    const path = operation === 'sources' ? '' : `/${DETAIL_SOURCE_KEY}/keys`;
    await page.route(
      setup.origin + setup.root + '/donation-sources' + path + '?*',
      async (route) => {
        denials++;
        await fulfillJSON(
          route,
          { error: { code: 'steward_permission_denied', message: 'Permission denied.' } },
          403,
        );
      },
    );
    await page.goto(
      setup.origin +
        '/steward?tab=charity&charity_section=models&charity_model=20' +
        (operation === 'sources' ? '&source_q=detail' : '&source_key=' + DETAIL_SOURCE_KEY),
    );
    const heading = page.getByRole('heading', { name: '[公益]DetailProvider/detail-model-20' });
    await expect.poll(() => checks).toBe(1);
    await expect(heading).toBeVisible();
    await expect(page).not.toHaveURL(/source_(q|key)=/);
    const notice = page
      .getByRole('alert')
      .filter({ hasText: 'Manage donated keys and failure policies' });
    await expect(notice).toBeVisible();
    await expect
      .poll(() =>
        notice.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return [rect.top + 6, rect.bottom - 6].every((y) =>
            node.contains(document.elementFromPoint(rect.left + rect.width / 2, y)),
          );
        }),
      )
      .toBe(true);
    await expect(page.locator('.charity-source-browser, .charity-binding-picker')).toHaveCount(0);
    const requests = denials;
    expect(requests).toBeGreaterThan(0);
    await page.getByRole('tab', { name: 'Model settings & pricing' }).click();
    await expect(heading).toBeVisible();
    expect(denials).toBe(requests);
    expect(checks).toBe(1);
    await assertNoSensitiveBrowserPersistence(page, [setup.marker]);
  });
}

test('the key catalog keeps Chinese words together with a large font and scrollbar', async ({
  context,
  page,
}) => {
  // A 320 px frame with a permanent 15 px scrollbar has 305 px for the page.
  const setup = await prepareStation(context, page, 'user', 305, 'zh');
  await installManagementRoutes(page, 'user', initialState());
  await page.route(setup.origin + setup.root + '/donations/20/keys/1019/catalog*', (route) => {
    const url = new URL(route.request().url());
    return fulfillJSON(route, { ...numberedPage([], url.searchParams), sources: [] });
  });
  await page.goto(setup.origin + '/steward?tab=charity&charity_section=donations&donation_id=20');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '22px';
  });
  const summary = page
    .locator('.donation-key-editor summary')
    .filter({ hasText: '查看该密钥涉及模型' });
  const words = '查看|密钥|涉及|模型';
  await expectWholeWords(summary, words);
  await summary.click();
  const empty = page.getByText('当前没有已记录的模型。', { exact: true });
  await expect(empty).toBeVisible();
  await expectWholeWords(summary, words);
  await summary.press('Space');
  await expect(empty).toBeHidden();
  await assertStationClean(page, setup);
});

test('a refused quota save keeps the steward in the donation detail', async ({ context, page }) => {
  const setup = await prepareStation(context, page, 'user', 320, 'zh');
  const session = userSession('level5');
  const policy = defaultStewardPermissions(5);
  policy.permissions['donations.recurring'] = true;
  policy.permissions['donations.discover'] = true;
  const body = { ...session, user: { ...session.user, steward_permissions: policy } };
  const actions: string[] = [];
  for (const path of ['/api/session', '/api/me']) {
    await page.route(setup.origin + path, async (route) => {
      if (actions.includes('PUT')) actions.push('recheck');
      await fulfillJSON(route, body);
    });
  }
  await installManagementRoutes(page, 'user', initialState());
  await page.route(
    setup.origin + setup.root + '/donations/20/keys/1019/recurring-limits',
    async (route) => {
      const method = route.request().method();
      actions.push(method);
      if (method === 'GET') {
        await fulfillJSON(route, {
          donation_id: '20',
          key_id: '1019',
          donation_revision: '1',
          server_now: NOW,
          rules: [],
        });
        return;
      }
      await fulfillJSON(
        route,
        { error: { code: 'steward_permission_denied', message: 'Permission denied.' } },
        403,
      );
    },
  );
  await page.goto(
    setup.origin +
      '/steward?tab=charity&charity_section=donations&donation_id=20&donation_key=1019',
  );
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '22px';
  });
  const key = page.locator('.donation-key-editor').first();
  const panel = key.locator('.recurring-limits-disclosure');
  await panel.locator('summary').click();
  await panel.getByRole('button', { name: /每日重置/ }).click();
  await panel.getByLabel('时区', { exact: true }).fill('UTC');
  await panel.getByLabel('上限', { exact: true }).fill('101');
  await panel.getByRole('button', { name: '保存循环限量' }).click();
  const permission = '查看与修改循环限量和模型独立额度';
  const alert = key.getByRole('alert').filter({ hasText: permission });
  await expect(alert).toBeVisible();
  await expect(alert.getByText('所需权限', { exact: true })).toBeVisible();
  const label = alert.getByText(permission, { exact: true });
  const words = '循环|限量|模型|独立|额度';
  await expectWholeWords(label, words);
  const noticeInView = () =>
    alert.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      return [rect.top + 4, rect.bottom - 4].every((y) =>
        element.contains(document.elementFromPoint(x, y)),
      );
    });
  await expect.poll(noticeInView).toBe(true);
  // Returning to portrait can clamp scrolling against the old landscape page.
  for (const [width, height] of [
    [568, 320],
    [390, 741],
    [390, 398],
  ]) {
    await page.setViewportSize({ width, height });
    await expect.poll(noticeInView).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 741 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '16px';
  });
  await expect.poll(noticeInView).toBe(true);
  await expect(key.getByRole('button', { name: '拉取模型列表', exact: true })).toBeVisible();
  await expect(key.locator('.recurring-limits-disclosure, .model-limits')).toHaveCount(0);
  await withEnlargedView(page, 320, 'both', () => expectWholeWords(label, words));
  await expect.poll(() => actions).toEqual(['GET', 'PUT', 'recheck']);
  await assertNoSensitiveBrowserPersistence(page, [setup.marker]);
});

for (const switched of [false, true]) {
  test(`rechecking the quota grant clears the old detail (account changed ${switched})`, async ({
    context,
    page,
  }) => {
    const setup = await prepareStation(context, page, 'user', 320);
    await page.setViewportSize({ width: 320, height: 568 });
    const session = userSession('level5');
    const policy = defaultStewardPermissions(5);
    policy.permissions['donations.recurring'] = true;
    const body = { ...session, user: { ...session.user, steward_permissions: policy } };
    const next = structuredClone(body);
    next.user.steward_permissions.revision = '2';
    next.user.steward_permissions.permissions['donations.recurring'] = false;
    if (switched) next.user.id = '2';
    let reads = 0;
    let checks = 0;
    for (const path of ['/api/session', '/api/me']) {
      await page.route(setup.origin + path, async (route) => {
        if (reads) checks++;
        await fulfillJSON(route, reads ? next : body);
      });
    }
    const state = initialState();
    await installManagementRoutes(page, 'user', state);
    const viewers: string[] = [];
    page.on('request', (request) => {
      if (request.url() === setup.origin + '/api/appearance')
        viewers.push(request.headers()['x-expected-user-id']);
    });
    await page.route(
      setup.origin + setup.root + '/donations/20/keys/1019/model-limits?*',
      async (route) => {
        reads++;
        await fulfillJSON(
          route,
          { error: { code: 'steward_permission_denied', message: 'Permission denied.' } },
          403,
        );
      },
    );
    await page.goto(
      setup.origin +
        '/steward?tab=charity&charity_section=donations&donation_id=20&donation_key=1019',
    );
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '22px';
    });
    const key = page.locator('.donation-key-editor').first();
    const changed = page.getByText(
      'Your steward permissions have changed. Reopen the item you want to work on.',
      { exact: true },
    );
    await expect(key).toBeVisible();
    await expect(changed).toHaveCount(0);
    const detailReads = state.detailReads.length;
    await key.locator('.model-limits > summary').click();
    await expect.poll(() => checks).toBe(1);
    await expect(key).toHaveCount(0);
    await expect(page).not.toHaveURL(/donation_(key|id)=/);
    if (switched) {
      await expect.poll(() => viewers).toContain(next.user.id);
      await expect(
        page.getByRole('tab', { name: 'Donation review queue', exact: true }),
      ).toHaveAttribute('aria-selected', 'true');
      await expect(changed).toHaveCount(0);
    } else {
      await expect(changed).toBeVisible();
      await expect(changed).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('button', { name: 'Fetch model list', exact: true })).toHaveCount(
        0,
      );
      const search = page.getByRole('searchbox', {
        name: 'Search public description or donation ID',
      });
      await search.fill('Reviewable');
      await search.press('Enter');
      await expect(changed).toHaveCount(0);
    }
    expect([reads, checks]).toEqual([1, 1]);
    expect(state.detailReads).toHaveLength(detailReads);
    await assertNoSensitiveBrowserPersistence(page, [setup.marker]);
  });
}

test('the focused batch prompt stays below the header on resize until the reader moves', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'user', 412, 'zh');
  await installManagementRoutes(page, 'user', initialState());
  const resize = async (width: number) => {
    await page.setViewportSize({ width, height: 568 });
    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          );
        }),
    );
  };
  await page.goto(setup.origin + '/steward?tab=charity&charity_section=donations');
  await expect(page.getByText('Reviewable donation 1', { exact: true }).first()).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '22px';
  });
  await resize(412);
  await page.getByRole('button', { name: '批量操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '拉取模型列表', exact: true }).click();
  await page
    .getByRole('button', { name: '拉取所有捐赠的有效密钥模型列表', exact: true })
    .press('Enter');
  const notice = page.getByText('拉取所有捐赠中有效密钥的模型列表，不受当前筛选条件或分页限制。', {
    exact: true,
  });
  const firstLineVisible = () =>
    notice.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + 4));
    });
  await expect(notice).toBeFocused();
  await expect.poll(firstLineVisible).toBe(true);
  await resize(485);
  await expect(notice).toBeFocused();
  expect(await firstLineVisible()).toBe(true);
  await page.evaluate(() => window.scrollBy({ top: 538, behavior: 'instant' }));
  await resize(412);
  await resize(485);
  await expect(notice).toBeFocused();
  expect(await notice.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(0);
  await assertStationClean(page, setup);
});

test('steward tools and permission limits stay readable at combined zoom', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'user', 390);
  const session = userSession('level6');
  const policy = defaultStewardPermissions(6);
  policy.limits['users.balance_adjustment_max_milli'] = '8999999999999999';
  policy.limits['users.ban_duration_max_seconds'] = '0';
  const body = { ...session, user: { ...session.user, steward_permissions: policy } };
  for (const path of ['/api/session', '/api/me'])
    await mockJson(page, { origin: setup.origin, method: 'GET', path, body });
  await useAccountArtwork(page);
  await installManagementRoutes(page, 'user', initialState());
  await page.goto(setup.origin + '/steward?tab=charity&charity_section=donations');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'wandering');
  const tools = page.locator('.steward-tools-toggle');
  const access = page.locator('button[aria-controls="steward-permissions"]');
  const links = page.locator('.steward-context .nb-section-tabs a:not([aria-current])');
  const limits = page.locator('#steward-permissions dd');
  const draft = page.locator('.charity-donations__list').getByRole('searchbox');
  await draft.fill('draft before reading limits');
  const values = ['10,000', '4,096', '100,000', '8,999,999,999,999.999', '9,000,000,000,000', '0'];
  await withEnlargedView(page, 320, 'both', async () => {
    await tools.press('Enter');
    await expect(tools).toHaveAttribute('aria-expanded', 'true');
    await expect(links.first()).toBeVisible();
    await expectControlsInFrame(tools.or(access).or(links), '.steward-context');
    await expectWholeWords(tools.or(access).or(links));
    await tools.press('Space');
    await expect(links.first()).toBeHidden();
    await access.press('Space');
    await expect(access).toHaveAttribute('aria-expanded', 'true');
    await expect(limits).toHaveText(values);
    await expectControlsInFrame(limits, '#steward-permissions');
    await expectWholeWords(limits, '[0-9]+(?:[.][0-9]+)?');
    const selected = await limits.nth(3).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const text = selection.toString();
      selection.removeAllRanges();
      return text;
    });
    expect(selected).toBe(values[3]);
    await expect(page.locator('#steward-permissions dl + p strong')).toBeVisible();
    const close = page
      .locator('#steward-permissions')
      .getByRole('button', { name: 'Close details' });
    await expectControlsInFrame(close, '#steward-permissions');
    await expectWholeWords(close);
    await close.click();
    await expect(limits.first()).toBeHidden();
    await expect(access).toHaveAttribute('aria-expanded', 'false');
    await expect(access).toBeFocused();
    await expect(access).toBeInViewport();
    await expect(draft).toHaveValue('draft before reading limits');
  });
  await access.press('Enter');
  await expect(limits).toHaveText(values);
  await page.keyboard.press('Tab');
  await expect(page.locator('#steward-permissions button')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(access).toBeFocused();
  await expect(limits.first()).toBeHidden();
  setup.consoleGuard.assertNone();
});

test('two-character steward controls keep their text together on narrow artwork pages', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'user', 390, 'zh');
  await useAccountArtwork(page);
  await installManagementRoutes(page, 'user', initialState());
  await page.goto(
    setup.origin +
      '/steward?tab=charity&charity_section=donations&donation_id=20&donation_key=1019',
  );
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'wandering');
  const tools = page.getByRole('button', { name: '工具', exact: true });
  const list = page.locator('.charity-donations__list');
  const buttons = [
    tools,
    list.getByRole('button', { name: '搜索', exact: true }),
    list.getByRole('button', { name: '重置', exact: true }),
  ];
  for (const [width, font, zoom] of [
    [390, 16, 1],
    [414, 32, 2],
    [320, 24, 2],
    [320, 32, 2],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(
      ([size, scale]) => {
        document.documentElement.style.fontSize = size + 'px';
        document.documentElement.style.zoom = String(scale);
      },
      [font, zoom],
    );
    for (const button of buttons) await expectSingleLineActions(button);
  }
  const links = page.locator('.steward-tools-toggle + nav');
  await expect(links).toBeHidden();
  await tools.press('Enter');
  await expect(tools).toHaveAttribute('aria-expanded', 'true');
  await expect(links).toBeVisible();
  await tools.press('Enter');
  await expect(tools).toHaveAttribute('aria-expanded', 'false');
  await expect(links).toBeHidden();
  setup.consoleGuard.assertNone();
});

test('a fixed donation key has room for the full model refresh label', async ({
  page,
  context,
}) => {
  const setup = await prepareStation(context, page, 'user', 320, 'zh');
  await installManagementRoutes(page, 'user', initialState());
  await page.route('**/keys/1019/binding-options*', (route) =>
    fulfillJSON(
      route,
      numberedPage(
        [
          {
            charity_model_id: '20',
            full_name: model(19).full_name,
            enabled: true,
            binding_revision: '1',
          },
        ],
        new URL(route.request().url()).searchParams,
      ),
    ),
  );
  await page.goto(
    setup.origin +
      '/steward?tab=charity&charity_section=donations&donation_id=20&donation_key=1019&binding_key=1019',
  );
  await page.getByRole('button', { name: '选择上游模型', exact: true }).click();
  const action = page.getByRole('button', { name: '重新拉取模型列表', exact: true });
  await expect(action).toBeEnabled();
  await expectControlsInFrame(action, '.charity-binding-key-shortcuts');
  await expectSingleLineActions(action);
  await assertStationClean(page, setup);
});

test('quota choices and model levels fit narrow donation panels', async ({ context, page }) => {
  const setup = await prepareStation(context, page, 'user', 640);
  await useAccountArtwork(page);
  await installManagementRoutes(page, 'user', initialState());
  await page.route('**/keys/*/binding-options*', (route) =>
    fulfillJSON(route, numberedPage([], new URL(route.request().url()).searchParams)),
  );
  await page.goto(
    setup.origin +
      '/steward?tab=charity&charity_section=donations&donation_id=20&donation_key=1019',
  );
  const launch = page.getByRole('button', {
    name: 'Bind this key to a charity model',
    exact: true,
  });
  await expect(launch).toBeEnabled();
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = '32px';
    document.documentElement.style.zoom = '2';
    await document.fonts.ready;
  });
  const expectPageFits = () =>
    expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(1);
  await expectPageFits();
  await page.setViewportSize({ width: 320, height: 844 });
  const quota = page.locator('.donation-key-editor details:has(.checkbox-label)').last();
  await quota.locator(':scope > summary').press('Enter');
  const unlimited = quota.locator('.checkbox-label');
  const split = quota.locator('.nb-choice-row');
  await expectControlsInFrame(unlimited.locator('span'), '.checkbox-label');
  await expectControlsInFrame(split.locator('.nb-choice-row__content'), '.nb-choice-row');
  const toggle = split.getByRole('checkbox');
  await toggle.press('Space');
  await expect(toggle).toBeChecked();
  await toggle.press('Space');
  await expect(toggle).not.toBeChecked();
  await launch.click();
  const create = page.getByRole('button', { name: 'Create a model and continue binding' });
  await expect(create).toBeEnabled();
  await expectPageFits();
  await create.click();
  await expect(page.getByRole('heading', { name: 'Create charity model' })).toBeVisible();
  await expectPageFits();
  const levels = page.locator('.charity-model-level-options .nb-choice-row');
  await expectSingleLineActions(levels, 6);
  setup.consoleGuard.assertNone();
});

test('short landscape screens show the binding and new model headings on navigation', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'user', 568);
  await useAccountArtwork(page);
  await installManagementRoutes(page, 'user', initialState());
  await page.route('**/keys/*/binding-options*', (route) =>
    fulfillJSON(route, numberedPage([], new URL(route.request().url()).searchParams)),
  );
  await page.goto(
    setup.origin +
      '/steward?tab=charity&charity_section=donations&donation_id=20&donation_key=1019',
  );
  await page.setViewportSize({ width: 568, height: 320 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  const launch = page.getByRole('button', {
    name: 'Bind this key to a charity model',
    exact: true,
  });
  const binding = page.getByRole('heading', { name: 'Add service connections' });
  const form = page.getByRole('heading', { name: 'Create charity model' });
  await expect(page.locator('.site-header[data-inline]')).toBeVisible();
  await launch.click();
  await expect(binding).toBeInViewport({ ratio: 0.95 });
  await page.getByRole('button', { name: 'Create a model and continue binding' }).click();
  await expect(form).toBeInViewport({ ratio: 0.95 });
  await page.goBack();
  await expect(binding).toBeInViewport({ ratio: 0.95 });
  await page.getByRole('button', { name: 'Return to donation settings' }).click();
  await expect(launch).toBeFocused();
  await expect(launch).toBeInViewport({ ratio: 0.95 });
  setup.consoleGuard.assertNone();
});

test('the charity model editor stays readable over account artwork', async ({ context, page }) => {
  const setup = await prepareStation(context, page, 'user', 390, 'zh');
  await useAccountArtwork(page);
  await installManagementRoutes(page, 'user', initialState());
  await page.goto(setup.origin + '/steward?tab=charity&charity_section=models&charity_model=20');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'wandering');
  const stage = page.locator('.nb-user-shell > .nb-art-stage');
  await expect(stage.locator(':scope > *').first()).toBeAttached();
  await stage
    .locator('img')
    .evaluateAll((images) => Promise.all(images.map((img) => (img as HTMLImageElement).decode())));
  const heading = page.getByRole('heading', { name: '编辑公益模型 #20' });
  await expect(heading).toBeVisible();
  await expect(page.locator('.charity-model-summary-bar')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await heading.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const samples = await pixelContrastSamples(page);
  expect(samples.some((sample) => sample.text.includes('编辑公益模型'))).toBe(true);
  expect(samples.some((sample) => sample.text.includes('detail-model-20'))).toBe(true);
  expect(samples.filter((sample) => sample.ratio < sample.required)).toEqual([]);
  setup.consoleGuard.assertNone();
});

for (const station of ['admin', 'user'] as const) {
  test(station + ' fetches donation models through all three scopes', async ({ context, page }) => {
    const setup = await prepareStation(context, page, station, station === 'admin' ? 1280 : 375);
    await installManagementRoutes(page, station, initialState());
    const selections: unknown[] = [];
    const starts: string[] = [];
    let providerLimited = false;
    await page.route(setup.origin + setup.root + '/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/models/refresh/selection')) {
        const input = request.postDataJSON() as {
          donation_id: string | null;
          cursor: string | null;
        };
        selections.push(input);
        // The global set deliberately includes an item outside the visible list.
        await fulfillJSON(route, {
          items: [
            { donation_id: input.donation_id ?? '91', key_id: input.donation_id ? '1019' : '9191' },
          ],
          next_cursor: null,
        });
      } else if (path.endsWith('/models/refresh')) {
        expect(request.postData()).toBeNull();
        expect(request.headers()['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{22,128}$/);
        starts.push(path);
        await fulfillJSON(
          route,
          {
            operation_id: 'op_' + 'A'.repeat(22),
            evidence: {
              state: 'checking',
              revision: '2',
              result: null,
              safe_class: 'none',
              observed_at: NOW,
              count: null,
            },
          },
          202,
        );
      } else if (path.endsWith('/models/discovery')) {
        await fulfillJSON(route, {
          state: providerLimited ? 'failed' : 'succeeded',
          revision: '2',
          result: providerLimited ? null : 'empty',
          safe_class: providerLimited ? 'rate_limit' : 'none',
          observed_at: NOW,
          count: providerLimited ? null : '0',
        });
      } else await route.fallback();
    });
    const root = station === 'admin' ? '/charity?' : '/steward?tab=charity&';
    await page.goto(
      setup.origin +
        root +
        'charity_section=donations&handling=pending&donations_page=2&donations_page_size=10',
    );
    await page.getByRole('button', { name: 'Batch actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Fetch model lists', exact: true }).click();
    const fetchAll = page.getByRole('button', {
      name: 'Fetch models for all available donation keys',
      exact: true,
    });
    await fetchAll.click();
    const notice = page.getByText('Current filters and pagination do not limit this action.', {
      exact: false,
    });
    await expect(notice).toBeFocused();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(fetchAll).toBeFocused();
    await expect(fetchAll).toBeInViewport({ ratio: 1 });
    expect(selections).toHaveLength(0);
    await fetchAll.click();
    await page.getByRole('button', { name: 'Start fetching', exact: true }).click();
    const finished = page.getByText('Fetch complete · Keys processed (1)', { exact: true });
    await expect(finished).toBeFocused();
    await expect(finished).toBeInViewport({ ratio: 1 });
    const totals = page.getByText('1 succeeded · 0 failed · 0 skipped', { exact: true });
    await withEnlargedView(page, 320, 'text', async () => {
      await expectWholeWords(totals, '[0-9]+ (succeeded|failed|skipped)');
    });
    expect(selections).toEqual([{ donation_id: null, cursor: null }]);
    expect(starts[0]).toContain('/donations/91/keys/9191/');
    await page.goto(setup.origin + root + 'charity_section=donations&donation_id=20');
    await page
      .getByRole('button', {
        name: 'Fetch models for all available keys in this donation',
        exact: true,
      })
      .click();
    await page.getByRole('button', { name: 'Start fetching', exact: true }).click();
    await expect(
      page.getByText('Fetch complete · Keys processed (1)', { exact: true }),
    ).toBeVisible();
    expect(selections.at(-1)).toEqual({ donation_id: '20', cursor: null });
    const fetchOne = page.getByRole('button', { name: 'Fetch model list', exact: true });
    await withEnlargedView(page, 280, 'both', async () => {
      await expectWholeWords(fetchOne);
      await fetchOne.click();
    });
    const result = page.getByRole('status').filter({
      hasText: 'Donation 20 · key 1019 · Models fetched (0)',
    });
    await expect(result).toBeFocused();
    await expect(result).toBeInViewport({ ratio: 1 });
    expect(starts).toHaveLength(3);
    expect(starts[2]).toContain('/donations/20/keys/1019/');
    const batchResults = page.getByText('Recent results (up to 100)', { exact: true });
    await expect(batchResults).toHaveCount(1);
    await clickDisclosure(batchResults);
    const entry = page.getByRole('listitem').filter({ hasText: 'Models fetched (0)' });
    await expect(entry).toBeVisible();
    // The list can hold 100 entries. An outside marker can be clipped without
    // changing scrollWidth, even though the contents themselves still fit.
    expect(
      await entry.evaluate((row) => {
        const style = getComputedStyle(row);
        if (style.listStyleType === 'none') return false;
        if (style.listStylePosition === 'inside') return true;
        const marker = document.createElement('span');
        marker.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
        marker.style.font = getComputedStyle(row, '::marker').font;
        marker.textContent = '100. ';
        row.append(marker);
        const need = marker.getBoundingClientRect().width;
        marker.remove();
        const inset =
          row.getBoundingClientRect().left - row.parentElement!.getBoundingClientRect().left;
        return inset >= need;
      }),
    ).toBe(true);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await saveScreenshot(page, station + '-donation-model-discovery');

    await page.setViewportSize({ width: 390, height: 844 });
    providerLimited = true;
    await page.getByRole('button', { name: 'Fetch model list', exact: true }).click();
    const failure = page.getByRole('status').filter({ hasText: 'provider returned 429' });
    const stamp = /\d\d\/\d\d\/\d{4},\s+\d\d:\d\d:\d\d\s+[AP]M/;
    await expect(failure).toContainText(stamp);
    await expectWholeWords(failure, stamp.source);
    expect(starts).toHaveLength(4);
    await assertStationClean(page, setup);
  });
}

for (const station of ['admin', 'user'] as const) {
  test(
    station + ' inverse key models preserve pages, expansion, and return position',
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station, station === 'admin' ? 1280 : 375);
      const state = initialState();
      await installManagementRoutes(page, station, state);
      let removed = false;
      const inverse = Array.from({ length: 23 }, (_, i) => ({
        model_id: String(i + 1),
        full_name: `[公益]DetailProvider/detail-model-${i + 1}`,
        enabled: i % 2 === 0,
        binding_count: '2',
        available_binding_count: i % 2 === 0 ? '1' : '0',
      }));
      await page.route(
        setup.origin + setup.root + '/donations/20/keys/1019/models**',
        async (route) => {
          const url = new URL(route.request().url());
          const bindings = [
            { binding_id: '71', upstream_model_id: 'first-upstream', ord: 0, state: 'available' },
            { binding_id: '72', upstream_model_id: 'second-upstream', ord: 1, state: 'suspended' },
          ];
          await fulfillJSON(
            route,
            numberedPage<JSONRecord>(
              url.pathname.endsWith('/bindings') ? bindings : removed ? [] : inverse,
              url.searchParams,
            ),
          );
        },
      );
      const root = station === 'admin' ? '/charity?' : '/steward?tab=charity&';
      await page.goto(
        setup.origin +
          root +
          'charity_section=donations&donation_id=20&donations_page=2&donations_page_size=10',
      );
      const related = page.getByRole('button', { name: 'Related charity models', exact: true });
      await withEnlargedView(page, 320, 'both', async () => {
        await expectWholeWords(related);
        await related.press('Enter');
      });
      const list = page.getByRole('region', { name: 'Related charity models' });
      await expect(
        list.getByRole('heading', { name: '[公益]DetailProvider/detail-model-1', exact: true }),
      ).toBeVisible();
      if (station === 'user') await page.setViewportSize({ width: 1280, height: 900 });
      await list.getByRole('combobox', { name: 'Items per page' }).selectOption('10');
      if (station === 'user') await page.setViewportSize({ width: 375, height: 900 });
      await list.getByRole('button', { name: 'Next', exact: true }).click();
      const card = list.locator('section').filter({
        has: page.getByRole('heading', {
          name: '[公益]DetailProvider/detail-model-19',
          exact: true,
        }),
      });
      await card.getByRole('button', { name: 'Show connections', exact: true }).click();
      await expect(card.getByText('first-upstream', { exact: false })).toBeVisible();
      await expect(card.getByText('second-upstream', { exact: false })).toBeVisible();
      await card
        .getByRole('button', { name: 'Manage model', exact: true })
        .scrollIntoViewIfNeeded();
      const position = await page.evaluate(() => scrollY);
      await card.getByRole('button', { name: 'Manage model', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: '[公益]DetailProvider/detail-model-19', exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Return to donated key', exact: true }).click();
      await expect(card.getByText('second-upstream', { exact: false })).toBeVisible();
      expect(new URL(page.url()).searchParams.get('key_models_1019_page')).toBe('2');
      expect(new URL(page.url()).searchParams.get('key_models_1019_expanded')).toBe('19');
      await expect
        .poll(async () => Math.abs((await page.evaluate(() => scrollY)) - position))
        .toBeLessThan(120);
      await saveScreenshot(page, station + '-inverse-key-models');
      removed = true;
      await list.getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect(list.getByText('No related models', { exact: true })).toBeVisible();
      await expect(list.getByText('second-upstream', { exact: false })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await assertStationClean(page, setup);
    },
  );
}

for (const station of ['admin', 'user'] as const) {
  test(
    station + ' source filters, return and failure reset actions fit the key panel',
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station, 1280);
      await installManagementRoutes(page, station, initialState());
      const path =
        setup.origin +
        (station === 'admin' ? '/charity?' : '/steward?tab=charity&') +
        'charity_section=';
      await page.goto(path + 'sources&source_scope=all');
      const scope = page.getByRole('combobox', { name: 'Source scope', exact: true });
      await expect(scope).toHaveValue('all');
      await sourceListItem(page).getByRole('button').click();
      const panel = page.locator('.charity-source-browser__keys');
      const filter = panel.getByRole('combobox', { name: 'Binding filter', exact: true });
      await expect(filter).toHaveValue('');
      await page.setViewportSize({ width: 320, height: 850 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
      });
      const fits = async () =>
        expect(
          await panel.evaluate((node) => {
            const rect = node.getBoundingClientRect();
            const browser = node.closest('.charity-source-browser')!;
            const header = browser.querySelector('.charity-source-browser__header')!;
            return (
              [node, browser, header, document.documentElement].every(
                (element) => element.scrollWidth <= element.clientWidth + 1,
              ) &&
              rect.left >= -1 &&
              rect.right <= innerWidth + 1
            );
          }),
        ).toBe(true);
      await fits();
      const reset = panel.locator('.failure-reset-control');
      await reset.locator('summary').click();
      await expect(reset).toHaveAttribute('open', '');
      await fits();
      await reset.locator('summary').click();
      await assertReadableSelection(filter);
      await panel.locator('header').first().getByRole('button').click();
      await expect(sourceListItem(page)).toBeVisible();
      await assertReadableSelection(scope);
      await page.goto(path + 'donations');
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
      });
      const handling = page.getByRole('combobox', { name: 'Handling status', exact: true });
      if (!(await handling.isVisible()))
        await page.locator('.nb-filter__more:has(option[value=processed]) > summary').click();
      await assertReadableSelection(handling);
      for (const name of ['Site user ID', 'Discord ID']) {
        await assertReadablePlaceholder(page.getByRole('textbox', { name, exact: true }));
      }
      await handling.selectOption('pending');
      await expect.poll(() => new URL(page.url()).searchParams.get('handling')).toBe('pending');
      await assertStationClean(page, setup);
    },
  );
}

for (const locale of ['zh', 'en'] as const) {
  test(`the steward queue keeps review and handling labels readable beside portrait artwork (${locale})`, async ({
    context,
    page,
  }) => {
    const setup = await prepareStation(context, page, 'user', 1637, locale);
    await installManagementRoutes(page, 'user', initialState());
    await useAccountArtwork(page);
    const rows = [true, false].map((pending, index) => {
      const row = donationSummary(index);
      return {
        ...row,
        description: '演示服务说明。 '.repeat(50),
        owner: { user_id: '42', discord_id: null, display_name: '小岛咖啡（下午见）' },
        status: pending ? 'pending' : 'approved',
        reviewer: pending ? null : row.reviewer,
        review_result: pending ? null : row.review_result,
        key_count: pending ? '1' : '100',
        state_counts: pending
          ? { ...stateCounts(), available: '0', pending: '1' }
          : { ...stateCounts(), available: '100' },
        use_summary: {
          total: '1',
          pending: pending ? '1' : '0',
          approved: pending ? '0' : '1',
          review_status: pending ? 'pending' : 'approved',
        },
      };
    });
    await page.route('**' + setup.root + '/donations?**', (route) =>
      fulfillJSON(route, numberedPage(rows, new URL(route.request().url()).searchParams)),
    );
    await page.goto(setup.origin + '/steward?tab=charity&charity_section=donations');
    await expect(page.locator('.nb-art-stage[data-composition="portrait"]')).toBeVisible();
    const heading = page.locator('.steward-context h1');
    await expect(heading).toHaveCount(1);
    const words = '[A-Za-z]{2,}|协管|中心';
    await expectWholeWords(heading, words);
    await withEnlargedView(page, 320, 'both', async () => {
      await expectControlsInFrame(heading, '.steward-context');
      await expectWholeWords(heading, words);
      const queue = page.locator('.charity-donations__list');
      const label =
        locale === 'zh' ? '搜索公开说明或捐赠 ID' : 'Search public description or donation ID';
      const search = queue.getByRole('searchbox', { name: label, exact: true });
      await expect(search).not.toHaveAttribute('placeholder', /.+/);
      await expect(queue.locator('.donation-search-label')).toHaveText(label);
      const term = locale === 'zh' ? '天空' : 'Sky';
      await search.fill(term);
      await expect(search).toBeFocused();
      await expect(search).toHaveValue(term);
      await expect
        .poll(() => search.evaluate((field) => field.scrollWidth - field.clientWidth))
        .toBeLessThanOrEqual(1);
      await search.fill('');
      const controls = queue.locator(
        '.nb-toolbar .nb-seg label > span:last-child, .charity-batch-menu button, .nb-filter__search label, .nb-filter__actions button, td[data-cell="action"] button',
      );
      await expectWholeWords(
        controls,
        '[A-Za-z]{2,}|搜索|公开说明|捐赠|队列|顺序|待审|重置|批量|操作|审核',
      );
      await expectControlsInFrame(controls, '.card');
      const batch = queue.locator('.charity-batch-menu button');
      await batch.press('Enter');
      await expectWholeWords(
        page.getByRole('menuitem'),
        '[A-Za-z]{2,}|拉取|模型|列表|重置|失败|计数',
      );
      await page.getByRole('menuitem').first().press('Enter');
      const panel = queue.locator('.charity-batch-section:visible');
      const fetchModels = panel.getByRole('button').first();
      await expect(fetchModels).toBeFocused();
      await expectWholeWords(fetchModels, '[A-Za-z]{2,}|拉取|所有|捐赠|有效|密钥|模型|列表');
      const hide = queue.getByRole('button', {
        name: locale === 'zh' ? '收起批量操作' : 'Hide batch actions',
      });
      await expectWholeWords(hide, '[A-Za-z]{2,}|收起|批量|操作');
      await hide.click();
      await expect(batch).toBeFocused();
      await batch.press('Enter');
      await expect(page.getByRole('menu')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(batch).toBeFocused();
    });
    const list = page.locator('.charity-donations__list');
    const approval = list.locator('td[data-column="status"] .nb-badge');
    const handling = list.locator('td[data-column="handling"] .nb-badge');
    const available = list.locator('.charity-available-count');
    const actions = list.locator('td[data-cell="action"] button');
    const owners = list.locator('td[data-column="owner"]');
    await expect(approval).toHaveText(
      locale === 'zh'
        ? ['待审 · 暂无批准', '全部已批准']
        : ['Pending, no approvals', 'All approved'],
    );
    await expect(handling).toHaveText(
      Array(2).fill(locale === 'zh' ? '待处理' : 'Pending follow-up'),
    );
    await expect(owners).toHaveCount(2);
    await expect(actions).toHaveCount(2);
    await page.evaluate(() => document.fonts.ready);
    await expect(available).toHaveText(
      locale === 'zh'
        ? ['有可用服务: 0', '有可用服务: 100']
        : ['Has available services: 0', 'Has available services: 100'],
    );
    for (const width of [900, 906, 924, 1056, 1120, 1440, 1637, 2048]) {
      await page.setViewportSize({ width, height: 900 });
      await expectControlsInFrame(actions, '.nb-table-wrap');
      await expectWholeWords(available);
      const captionLines = await available.evaluateAll((items) =>
        items.map((item) => {
          const range = document.createRange();
          range.selectNodeContents(item);
          return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
        }),
      );
      expect(Math.max(...captionLines), 'availability at ' + width).toBeLessThanOrEqual(2);
      for (const [cells, limit] of [
        [approval, locale === 'zh' ? 1 : 2],
        [handling, 1],
        [actions, 1],
        [owners, 2],
      ] as const) {
        const split = await cells.evaluateAll(
          (items, maxLines) =>
            items
              .filter((item) => {
                const range = document.createRange();
                range.selectNodeContents(item);
                return range.getClientRects().length > maxLines;
              })
              .map((item) => item.textContent),
          limit,
        );
        expect(split, 'labels at ' + width).toEqual([]);
      }
      expect(
        await list.locator('.nb-table-wrap').evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
    }
    setup.consoleGuard.assertNone();
  });
}

test('a narrow donation queue can retry a search, reset, change order and leave both review actions', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'admin', 1280);
  const fixture = initialState();
  await installManagementRoutes(page, 'admin', fixture);
  const searches: string[] = [];
  await page.route('**' + setup.root + '/donations?**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('q')) return route.fallback();
    searches.push(params.get('q')!);
    if (searches.length === 1) {
      return fulfillJSON(
        route,
        { error: { code: 'invalid_request', message: 'Search failed.' } },
        400,
      );
    }
    return fulfillJSON(route, numberedPage([], params));
  });
  await page.goto(setup.origin + '/charity?charity_section=donations&donations_page_size=10');
  const queue = page.locator('.charity-donations__list');
  const search = queue.getByRole('searchbox', { name: 'Search public description or donation ID' });
  await expect(donationListRow(page, '1')).toBeVisible();
  await withEnlargedView(page, 320, 'both', async () => {
    await search.fill('no matches');
    await search.press('Enter');
    const retry = queue.getByRole('button', { name: 'Retry', exact: true });
    await expectSingleLineActions(retry);
    await expectControlsInFrame(retry, '.nb-state');
    await retry.press('Enter');
    await expect(queue.locator('.empty-state')).toBeVisible();
    await expect(search).toHaveValue('no matches');
    expect(searches).toEqual(['no matches', 'no matches']);
    await queue
      .locator('.nb-filter__actions')
      .getByRole('button', { name: 'Reset', exact: true })
      .click();
    await expect(search).toHaveValue('');
    await expect(donationListRow(page, '1')).toBeVisible();

    const order = queue.getByRole('combobox', { name: 'Queue order' });
    await order.selectOption('newest');
    await expect.poll(() => fixture.listReads.at(-1)).toContain('sort=newest');
    await queue.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(donationListRow(page)).toBeVisible();
    const batch = queue.getByRole('button', { name: 'Batch actions' });
    await batch.evaluate((button) =>
      button.scrollIntoView({ block: 'center', behavior: 'instant' }),
    );
    await batch.click();
    await expect(page.getByRole('menu', { name: 'Batch actions' })).toBeVisible();
    await expect(queue.locator('.charity-batch-section:visible')).toHaveCount(0);
    await expectWholeWords(page.getByRole('menuitem'));
    await page.getByRole('menuitem', { name: 'Fetch model lists' }).click();
    const section = queue.locator('.charity-batch-section').first();
    const fetchModels = section.getByRole('button', {
      name: 'Fetch models for all available donation keys',
    });
    await expect(fetchModels).toBeFocused();
    await expect(fetchModels).toBeInViewport({ ratio: 1 });
    await expectWholeWords(fetchModels);
    await queue.getByRole('button', { name: 'Hide batch actions', exact: true }).click();
    await expect(section).toBeHidden();
    await expect(batch).toBeFocused();
    await expect(batch).toBeInViewport({ ratio: 1 });

    const review = donationListRow(page).getByRole('button', { name: 'Review', exact: true });
    await expectSingleLineActions(review);
    await review.click();
    await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Return to list', exact: true }).click();
    await expect(page.locator('.nb-detail-target')).toHaveCount(0);
    await expect(review).toBeVisible();
    await expect(order).toHaveValue('newest');
    expect(new URL(page.url()).searchParams.get('donations_page')).toBe('2');
  });
  setup.consoleGuard.assertSingleResourceError(400);
});

test('an unavailable donation keeps the short retry action on one line and allows returning to the queue', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'user', 390, 'zh');
  const fixture = initialState();
  await installManagementRoutes(page, 'user', fixture);
  await page.route(
    '**' + setup.root + '/donations/20',
    (route) => {
      return fulfillJSON(route, { error: { code: 'not_found', message: 'Unavailable.' } }, 404);
    },
    { times: 1 },
  );
  await page.goto(setup.origin + '/steward?tab=charity&charity_section=donations&donation_id=20');
  const state = page.locator('.nb-detail-target .empty-state');
  await expect(state.getByRole('heading')).toHaveText('当前无法查看这笔捐赠');
  const retry = state.getByRole('button', { name: '重试', exact: true });
  await expect(retry).toBeVisible();
  const lines = await retry.evaluate((button) => {
    const range = document.createRange();
    range.selectNodeContents(button);
    return range.getClientRects().length;
  });
  expect(lines).toEqual(1);
  expect(fixture.detailReads).toHaveLength(0);
  await retry.click();
  await expect(state).toHaveCount(0);
  expect(fixture.detailReads).toHaveLength(1);
  await page.getByRole('button', { name: '返回列表', exact: true }).click();
  await expect(page.locator('.nb-detail-target')).toHaveCount(0);
  await expect(page).not.toHaveURL(/donation_id=/);
  await assertNoSensitiveBrowserPersistence(page, [setup.marker]);
  setup.consoleGuard.assertSingleResourceError(404);
});

function selectedBinding() {
  return {
    binding_revision: '1',
    bindings: [
      {
        targets: [],
        id: '1',
        ord: 0,
        donation_id: '20',
        donation_key_id: '1020',
        source: {
          connector_type: 'openai-compatible',
          canonical_base_url: 'https://detail-source-21.example.test/v1',
          display_head: 'detail-head',
          display_tail: '21',
        },
        upstream_model_id: 'embedding-model',
        source_types: ['manual'],
      },
    ],
  };
}

for (const grant of ['read', 'review', 'recurring'] as const) {
  test(`a bound key offers only available donation actions (${grant})`, async ({
    context,
    page,
  }) => {
    const setup = await prepareStation(context, page, 'user', 375);
    const policy = defaultStewardPermissions(5);
    policy.permissions['charity.manage'] = false;
    policy.permissions['donations.review'] = grant === 'review';
    policy.permissions['donations.recurring'] = grant === 'recurring';
    policy.permissions['donations.handle'] = false;
    policy.permissions['donations.discover'] = false;
    policy.permissions['donations.manage_keys'] = false;
    const session = userSession('level5');
    const body = { ...session, user: { ...session.user, steward_permissions: policy } };
    for (const path of ['/api/session', '/api/me'])
      await mockJson(page, { origin: setup.origin, method: 'GET', path, body });
    const state = initialState();
    await installManagementRoutes(page, 'user', state);
    await page.route('**' + setup.root + '/charity-models/20/bindings', (route) =>
      fulfillJSON(route, selectedBinding()),
    );
    await page.route('**' + setup.root + '/donations/20', (route) =>
      fulfillJSON(route, { ...donationDetail(19), keys: [keyForDonation(20)] }),
    );
    await page.route('**' + setup.root + '/donations/20/keys?*', (route) =>
      fulfillJSON(
        route,
        numberedPage([keyFor(20, '20')], new URL(route.request().url()).searchParams),
      ),
    );
    await page.goto(
      setup.origin + '/steward?tab=charity&charity_section=models&charity_model=20&model_q=detail',
    );
    const row = page.getByRole('row').filter({ hasText: 'embedding-model' });
    await expect(row).toBeVisible();
    if (grant === 'read') {
      await expect(row.getByText('Donated key 1020', { exact: true })).toBeVisible();
      await expect(row.getByRole('button', { name: /donated key/i })).toHaveCount(0);
      expect(state.listReads).toHaveLength(0);
    } else {
      if (grant === 'review') {
        await page.setViewportSize({ width: 305, height: 568 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '22px';
        });
      }
      const verb = grant === 'review' ? 'View' : 'Manage';
      const open = row.getByRole('button', { name: verb + ' donated key #1020', exact: true });
      await open.click();
      const target = page
        .locator('section.nb-subcard.is-selected')
        .getByRole('heading', { name: 'Service key detail-head…21', exact: true });
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport();
      if (grant === 'review') {
        // The page can also reflow when the classic scrollbar disappears
        // or the display rotates after the initial reveal.
        for (const [width, height] of [
          [320, 568],
          [568, 320],
          [320, 568],
        ] as const) {
          await page.setViewportSize({ width, height });
          await expect
            .poll(() =>
              target.evaluate((heading) => {
                const rect = heading.getBoundingClientRect();
                return (
                  rect.bottom <= innerHeight &&
                  heading.contains(document.elementFromPoint(rect.left + 5, rect.top + 5))
                );
              }),
            )
            .toBe(true);
        }
        await page.evaluate(() => window.scrollBy({ top: 430, behavior: 'instant' }));
        await expect(target).not.toBeInViewport();
        await page.setViewportSize({ width: 390, height: 568 });
        await expect(target).not.toBeInViewport();
      }
      await page
        .getByRole('button', { name: 'Return to model configuration', exact: true })
        .click();
      await expect(open).toBeFocused();
      await expect(open).toBeInViewport({ ratio: 0.98 });
      await expect(page).toHaveURL(/model_q=detail/);
      await expect(page).toHaveURL(/charity_model=20/);
      await page.goBack();
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport();
      await page.goForward();
      await expect(open).toBeFocused();
      await expect(open).toBeInViewport({ ratio: 0.98 });
    }
    await assertStationClean(page, setup);
  });
}

test('returns to the same binding when a donated key appears on several pages', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'user', 320);
  await installManagementRoutes(page, 'user', initialState());
  const data = selectedBinding();
  data.bindings = Array.from({ length: 21 }, (_, i) => ({
    ...data.bindings[0]!,
    id: String(i + 1),
    ord: i,
    upstream_model_id: 'variant-' + (i + 1),
  }));
  await page.route('**' + setup.root + '/charity-models/20/bindings', (route) =>
    fulfillJSON(route, data),
  );
  await page.route('**' + setup.root + '/donations/20', (route) =>
    fulfillJSON(route, { ...donationDetail(19), keys: [keyForDonation(20)] }),
  );
  await page.route('**' + setup.root + '/donations/20/keys?*', (route) =>
    fulfillJSON(
      route,
      numberedPage([keyFor(20, '20')], new URL(route.request().url()).searchParams),
    ),
  );
  await page.goto(
    setup.origin +
      '/steward?tab=charity&charity_section=models&models_page=2&models_page_size=10&model_q=detail&charity_model=20',
  );
  const bindings = page.locator('.charity-model-bindings');
  await bindings
    .locator(':scope > .page-pagination')
    .getByRole('button', { name: 'Next', exact: true })
    .click();
  const open = bindings
    .getByRole('row')
    .filter({ hasText: 'variant-21' })
    .getByRole('button', { name: 'Manage donated key #1020', exact: true });
  await open.click();
  const back = page.getByRole('button', { name: 'Return to model configuration', exact: true });
  await expect(back).toBeVisible();
  await page.goBack();
  await expect(open).toBeFocused();
  await expect(open).toBeInViewport({ ratio: 0.98 });
  await page.goForward();
  await back.click();
  await expect(open).toBeFocused();
  await expect(open).toBeInViewport({ ratio: 0.98 });
  await expect(page).toHaveURL(/models_page=2&models_page_size=10&model_q=detail&charity_model=20/);

  // The binding can move while the donation is open. The first page also
  // uses this key, so restoring to the first matching key would be wrong.
  await open.press('Enter');
  await expect(back).toBeVisible();
  data.binding_revision = '2';
  data.bindings = [...data.bindings].reverse().map((item, ord) => ({ ...item, ord }));
  await page.clock.setFixedTime(new Date(Date.now() + 60_000));
  await back.click();
  await expect(bindings.getByRole('row').filter({ hasText: 'variant-20' })).toBeVisible();
  await expect(open).toBeFocused();
  await expect(open).toBeInViewport({ ratio: 0.98 });
  await assertStationClean(page, setup);
});

for (const station of ['admin', 'user'] as const) {
  test(
    station + ' opens a bound donation key and returns to its model configuration',
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station, station === 'admin' ? 1_280 : 390);
      const state = initialState();
      await installManagementRoutes(page, station, state);
      const keys: JSONRecord[] = Array.from({ length: 21 }, (_, index) => ({
        ...keyForDonation(index),
        binding_count: '1',
        idle: false,
      }));
      await page.route('**' + setup.root + '/charity-models/20/bindings', (route) =>
        fulfillJSON(route, selectedBinding()),
      );
      await page.route('**' + setup.root + '/donations/20', (route) =>
        fulfillJSON(route, { ...donationDetail(19), keys }),
      );
      await page.route('**' + setup.root + '/donations/20/keys?*', (route) =>
        fulfillJSON(
          route,
          numberedPage(
            keys.map((key) => ({
              ...key,
              donation_id: '20',
              key_id: key.id,
              donation_revision: '1',
              rule_count: '0',
              rules: [],
              handling: handling(),
            })),
            new URL(route.request().url()).searchParams,
          ),
        ),
      );
      const path = station === 'admin' ? '/charity?' : '/steward?tab=charity&';
      await page.goto(
        setup.origin +
          path +
          'charity_section=models&models_page=2&models_page_size=10&model_q=detail&charity_model=20',
      );
      const manageKey = page.getByRole('button', { name: 'Manage donated key #1020', exact: true });
      await manageKey.scrollIntoViewIfNeeded();
      if (EVIDENCE_DIR) {
        await mkdir(EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: resolve(EVIDENCE_DIR, station + '-binding-shortcut.png') });
      }
      await manageKey.click();
      await expect(page).toHaveURL(/charity_section=donations/);
      await expect(page).toHaveURL(/donation_keys_page=2/);
      await expect.poll(() => new URL(page.url()).searchParams.get('donation_key')).toBe('1020');
      const selectedKey = page.locator('section.nb-subcard.is-selected');
      await expect(
        selectedKey.getByRole('heading', {
          name: '#1020 · Service key detail-head…21',
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Service key detail-head…1', exact: true }),
      ).toHaveCount(0);
      const keyHeading = selectedKey.getByRole('heading', {
        name: '#1020 · Service key detail-head…21',
        exact: true,
      });
      await expect(keyHeading).toBeInViewport();
      await expect(keyHeading).toBeFocused();
      if (EVIDENCE_DIR) {
        await mkdir(EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: resolve(EVIDENCE_DIR, station + '-bound-key.png') });
      }
      await page.reload();
      await expect(
        selectedKey.getByRole('heading', {
          name: '#1020 · Service key detail-head…21',
          exact: true,
        }),
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Return to model configuration', exact: true })
        .click();
      await expect(
        page.getByRole('heading', { name: '[公益]DetailProvider/detail-model-20', exact: true }),
      ).toBeVisible();
      await expect(manageKey).toBeFocused();
      await expect(manageKey).toBeInViewport({ ratio: 0.98 });
      const params = new URL(page.url()).searchParams;
      expect(params.get('charity_model')).toBe('20');
      expect(params.get('models_page')).toBe('2');
      expect(params.get('models_page_size')).toBe('10');
      expect(params.get('model_q')).toBe('detail');
      expect(params.has('donation_id')).toBe(false);
      await page.goBack();
      await expect(
        selectedKey.getByRole('heading', {
          name: '#1020 · Service key detail-head…21',
          exact: true,
        }),
      ).toBeVisible();
      await assertStationClean(page, setup);
    },
  );

  test(
    station + ' reads mixed expired and ended reviews through list, filter, detail and reload',
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station, 1_265);
      const state = initialState();
      await installManagementRoutes(page, station, state, true);
      const path =
        station === 'admin' ? '/charity' : '/steward?tab=charity&charity_section=donations';
      const query = (value: string) =>
        setup.origin + path + (path.includes('?') ? '&' : '?') + value;
      await page.goto(query('donations_page_size=10'));
      for (const id of ['1', '2', '3', '4', '5'])
        await expect(donationListRow(page, id)).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const originalViewport = page.viewportSize();
      const statuses = page
        .locator('.charity-donations__list td[data-cell="status"] .nb-badge')
        .filter({ hasText: /^(Expired|Donation ended)$/ });
      await expect(statuses).toHaveCount(10);
      for (const [width, font] of [
        [906, 16],
        [1440, 20],
      ]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = size + 'px';
        }, font);
        const split = await statuses.evaluateAll((badges) =>
          badges
            .filter((badge) => {
              const text = document.createRange();
              text.selectNodeContents(badge);
              return (
                text.getClientRects().length > (badge.textContent ?? '').trim().split(/\s+/).length
              );
            })
            .map((badge) => badge.textContent),
        );
        expect(split, 'status labels at ' + width + 'px').toEqual([]);
      }
      await page.evaluate(() => {
        document.documentElement.style.removeProperty('font-size');
      });
      if (originalViewport) await page.setViewportSize(originalViewport);
      for (const id of ['1', '2', '4']) {
        await donationListRow(page, id)
          .getByRole('button', { name: 'Review', exact: true })
          .click();
        await expect.poll(() => new URL(page.url()).searchParams.get('donation_id')).toBe(id);
        await expect(
          page.getByRole('heading', { name: 'Donation review', exact: true }),
        ).toBeVisible();
        await page.reload();
        await expect(
          page.getByRole('heading', { name: 'Donation review', exact: true }),
        ).toBeVisible();
        await page.goBack();
        await expect(donationListRow(page, id)).toBeVisible();
      }
      await page.goto(query('donations_page=2&donations_page_size=10'));
      await expect(donationListRow(page, '20')).toBeVisible();
      await page.goto(query('donation_status=expired&donations_page_size=10'));
      await expect(donationListRow(page, '1')).toBeVisible();
      await expect(donationListRow(page, '2')).toBeVisible();
      await expect(donationListRow(page, '4')).toHaveCount(0);
      expect(
        state.listReads.some(
          (search) => new URLSearchParams(search).get('review_status') === 'expired',
        ),
      ).toBe(true);
      await assertStationClean(page, setup);
    },
  );

  test(
    station + ' keeps donation detail reachable across pagination, refresh, and browser navigation',
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station);
      const state = initialState();
      await installManagementRoutes(page, station, state);
      await exerciseDonationNavigation(page, setup, state);
    },
  );

  for (const locale of ['zh', 'en'] as const) {
    test(
      station +
        ' keeps both workspace tab rows readable during keyboard navigation (' +
        locale +
        ')',
      async ({ context, page }) => {
        const setup = await prepareStation(context, page, station, 390, locale);
        if (station === 'user') await useAccountArtwork(page);
        await installManagementRoutes(page, station, initialState());
        const entry = station === 'admin' ? '/charity?' : '/steward?tab=charity&';
        await page.goto(setup.origin + entry + 'charity_section=donations');
        const review = page.locator('#charity-tab-donations');
        const models = page.locator('#charity-tab-models');
        const tabs = page.getByRole('tab');
        await expect(review).toHaveAttribute('aria-selected', 'true');
        for (const zoom of ['page', 'both'] as const) {
          await withEnlargedView(page, 320, zoom, async () => {
            await expectControlsInFrame(tabs, '[role=tablist]');
            await expectWholeWords(
              tabs,
              '[A-Za-z]{2,}|审核|模型|管理|捐赠|公益|来源|队列|请求|日志|用户',
            );
            if (station === 'user' && locale === 'en') {
              await expect(
                page.getByRole('tab', {
                  name: zoom === 'both' ? 'Charity' : 'Charity management',
                  exact: true,
                }),
              ).toHaveAttribute('aria-selected', 'true');
            }
            await review.focus();
            await page.keyboard.press('ArrowRight');
            await expect(models).toBeFocused();
            await expect(models).toBeInViewport();
            await expect(models).toHaveAttribute('aria-selected', 'true');
            await expect(page).toHaveURL(/charity_section=models/);
            await page.keyboard.press('ArrowLeft');
            await expect(review).toBeFocused();
            await expect(review).toHaveAttribute('aria-selected', 'true');
            await expect(page.locator('#charity-panel')).toHaveAttribute(
              'aria-labelledby',
              'charity-tab-donations',
            );
          });
        }
        await assertStationClean(page, setup);
      },
    );
  }

  test(
    station + ' shows the selected workspace tabs after resizing and enlarging text',
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station, 1280);
      await installManagementRoutes(page, station, initialState());
      const entry = station === 'admin' ? '/charity?' : '/steward?tab=charity&';
      await page.goto(
        setup.origin +
          entry +
          'charity_section=sources&source_scope=active&source_q=detail&sources_page=2&sources_page_size=10',
      );
      await expect(sourceListItem(page)).toBeVisible();
      const selected = page.getByRole('tab', { selected: true });
      await expect(selected).toHaveCount(station === 'admin' ? 1 : 2);
      for (const width of [640, 744, 390, 1133]) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(async () => {
          document.documentElement.style.fontSize = '32px';
          await document.fonts.ready;
        });
        const hidden = await selected.evaluateAll((tabs) =>
          tabs.flatMap((tab) => {
            const list = tab.closest('[role="tablist"]');
            if (!list) throw new Error('Selected tab has no tab list');
            const box = list.getBoundingClientRect();
            const rect = tab.getBoundingClientRect();
            return rect.left < Math.max(0, box.left) - 1 ||
              rect.right > Math.min(innerWidth, box.right) + 1
              ? [tab.textContent]
              : [];
          }),
        );
        expect(hidden, 'Selected tabs outside the visible row at ' + width).toEqual([]);
      }
      await assertStationClean(page, setup);
    },
  );

  test(
    station + ' returns focus from a source-group detail to the paginated source row',
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station);
      const state = initialState();
      await installManagementRoutes(page, station, state);
      await exerciseSourceNavigation(page, setup, state);
    },
  );

  test(
    station + ' returns focus from a charity-model detail to its paginated row',
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station);
      const state = initialState();
      await installManagementRoutes(page, station, state);
      await exerciseModelNavigation(page, setup, state);
    },
  );
}

for (const scenario of [
  { order: 'list-first' as const, width: 1_280 },
  { order: 'detail-first' as const, width: 390 },
]) {
  test(`source key to donation detail remains positioned when ${scenario.order} response arrives at ${scenario.width}px`, async ({
    context,
    page,
  }) => {
    const setup = await prepareStation(context, page, 'admin', scenario.width);
    const state = initialState(
      scenario.order === 'list-first'
        ? { detailMode: 'slow', detailGate: detailGate() }
        : { listGate: detailGate() },
    );
    await installManagementRoutes(page, 'admin', state);
    await exerciseSourceToDonationNavigation(page, setup, state, scenario.order);
  });
}

for (const station of ['admin', 'user'] as const) {
  test(
    'loading a delayed donation page fits at high zoom on ' + station,
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station, 1280);
      const gate = detailGate();
      const state = initialState({ listGate: gate });
      await installManagementRoutes(page, station, state);
      const path = station === 'admin' ? '/charity?' : '/steward?tab=charity&';
      try {
        await page.goto(
          setup.origin + path + 'charity_section=donations&donations_page=2&donations_page_size=10',
        );
        await expect.poll(() => state.listReads.length).toBeGreaterThan(0);
        const loading = page.locator('main .nb-state:has(.loading-dot)').first();
        await expect(loading).toBeVisible();
        await withEnlargedView(page, 320, 'both', async () => {
          await expectControlsInFrame(
            loading.locator('.nb-state__icon, .loading-dot, .nb-state__body > span:last-child'),
            '.nb-state',
          );
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
          ).toBeLessThanOrEqual(1);
        });
      } finally {
        gate.release();
      }
      await expect(donationListRow(page)).toBeVisible();
      await expect(page.locator('main .loading-dot')).toHaveCount(0);
      setup.consoleGuard.assertNone();
    },
  );
}

test('semantic donation detail navigation leaves the trigger and enters the viewport', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'admin');
  const state = initialState();
  await installManagementRoutes(page, 'admin', state);
  await page.goto(ADMIN_ORIGIN + '/charity?donations_page=2&donations_page_size=10');
  const openButton = donationListRow(page).getByRole('button', { name: 'Review', exact: true });
  await expect(openButton).toBeVisible();
  await openButton.click();
  const heading = page.getByRole('heading', { name: 'Donation review', exact: true });
  await expect(heading).toBeVisible();
  const behavior = await page.evaluate(() => {
    const matchingHeading = Array.from(document.querySelectorAll('h1, h2, h3, h4')).find(
      (element) => element.textContent?.trim() === 'Donation review',
    );
    const rect = matchingHeading?.getBoundingClientRect();
    const active = document.activeElement;
    return {
      headingTop: rect?.top ?? Number.POSITIVE_INFINITY,
      headingBottom: rect?.bottom ?? Number.NEGATIVE_INFINITY,
      viewport: innerHeight,
      focusInList:
        active instanceof HTMLElement && active.closest('tbody')?.contains(active) === true,
    };
  });
  expect(
    behavior.headingTop,
    'semantic detail heading must enter the viewport',
  ).toBeGreaterThanOrEqual(-2);
  expect(behavior.headingTop, 'semantic detail heading must be visible after opening').toBeLessThan(
    behavior.viewport,
  );
  expect(behavior.headingBottom, 'semantic detail heading must have a visible box').toBeGreaterThan(
    behavior.headingTop,
  );
  expect(behavior.focusInList, 'focus must leave the list trigger').toBe(false);
  await assertStationClean(page, setup);
});

test('slow detail loading defers focus until the complete detail layout is ready', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'admin');
  const state = initialState({ detailMode: 'slow', detailGate: detailGate() });
  await installManagementRoutes(page, 'admin', state);
  await page.goto(
    ADMIN_ORIGIN + '/charity?handling=pending&donations_page=2&donations_page_size=10',
  );
  const openButton = donationListRow(page).getByRole('button', { name: 'Review', exact: true });
  await expect(openButton).toBeVisible();
  await openButton.click();
  const detailTarget = page.locator('.nb-detail-target');
  await expect(detailTarget).toHaveCount(1);
  await expect
    .poll(() => detailTarget.evaluate((element) => document.activeElement === element))
    .toBe(false);
  state.detailGate!.release();
  await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toBeVisible();
  await assertDetailFocusAndViewport(page, detailTarget);
  await assertStationClean(page, setup);
});

test('detail errors remain reachable and retry can recover the selected resource', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'admin');
  const state = initialState({ detailMode: 'error' });
  await installManagementRoutes(page, 'admin', state);
  await page.goto(ADMIN_ORIGIN + '/charity?donations_page=2&donations_page_size=10');
  await donationListRow(page).getByRole('button', { name: 'Review', exact: true }).click();
  const detailTarget = page.locator('.nb-detail-target');
  await expect(detailTarget).toHaveCount(1);
  await assertDetailFocusAndViewport(page, detailTarget);
  await expect(detailTarget.getByRole('alert')).toBeVisible();
  state.detailMode = 'ok';
  await detailTarget.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(
    detailTarget.getByRole('heading', { name: 'Donation review', exact: true }),
  ).toBeVisible();
  await assertDetailFocusAndViewport(page, detailTarget, { requireFocus: false });
  await assertStationClean(page, setup);
});

test('steward resource denial clears the private donation detail and preserves navigation', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'user');
  const state = initialState({ detailMode: 'forbidden' });
  await installManagementRoutes(page, 'user', state);
  const consoleMessages: { type: string; text: string }[] = [];
  const forbiddenResponses: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      consoleMessages.push({ type: message.type(), text: message.text() });
    }
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (response.status() === 403 && url.origin === USER_ORIGIN) {
      forbiddenResponses.push(url.pathname);
    }
  });
  await page.goto(
    USER_ORIGIN +
      '/steward?tab=charity&charity_section=donations&donations_page=2&donations_page_size=10',
  );
  await donationListRow(page).getByRole('button', { name: 'Review', exact: true }).click();
  await expect.poll(() => state.detailReads.length).toBeGreaterThan(0);
  await expect(page).toHaveURL(/tab=charity.*donation_id=20/);
  await expect(page.getByRole('alert')).toContainText(
    'This action is not allowed for the current account.',
  );
  await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toHaveCount(0);
  await expect(page.getByText('Synthetic detail note', { exact: true })).toHaveCount(0);
  await assertNoSensitiveBrowserPersistence(page, [setup.marker]);
  expect(forbiddenResponses).toEqual(['/api/steward/donations/20']);
  expect(consoleMessages).toHaveLength(1);
  expect(consoleMessages[0]).toMatchObject({ type: 'error' });
  expect(consoleMessages[0].text).toMatch(/Failed to load resource:.*403/);
});

test('a refused default steward tab waits for an explicit retry', async ({ context, page }) => {
  const setup = await prepareStation(context, page, 'user', 390);
  await installManagementRoutes(page, 'user', initialState());
  let checks = 0;
  let reads = 0;
  let allowed = false;
  for (const path of ['/api/session', '/api/me']) {
    await page.route(setup.origin + path, async (route) => {
      if (reads) checks++;
      await fulfillJSON(route, userSession('level6'));
    });
  }
  await page.route(setup.origin + setup.root + '/logs?*', async (route) => {
    reads++;
    if (allowed) return route.fallback();
    await fulfillJSON(route, { error: { code: 'forbidden', message: 'Access lost.' } }, 403);
  });
  await page.goto(setup.origin + '/steward?tab=logs');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await expect(page).toHaveURL(setup.origin + '/steward');
  await expect(page.getByRole('alert')).toContainText('This section is unavailable');
  expect([reads, checks]).toEqual([1, 1]);
  await retry.click();
  await expect.poll(() => checks).toBe(2);
  await expect(retry).toBeVisible();
  expect(reads).toBe(2);
  allowed = true;
  await retry.click();
  await expect(page.getByRole('button', { name: 'Open request', exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect([reads, checks]).toEqual([3, 2]);
  await assertNoSensitiveBrowserPersistence(page, [setup.marker]);
});

test('steward list permission loss clears an already visible private donation detail', async ({
  context,
  page,
}) => {
  const setup = await prepareStation(context, page, 'user');
  await installManagementRoutes(page, 'user', initialState());
  await page.goto(USER_ORIGIN + '/steward?tab=charity&charity_section=donations&donation_id=20');
  const privateNote = page.locator('.donation-key-editor input[value="Synthetic detail note"]');
  await expect(privateNote).toBeVisible();
  setup.consoleGuard.assertNone();
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning')
      errors.push(`${message.type()}: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  const forbiddenResponses: string[] = [];
  const reopened: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (forbiddenResponses.length && /^\/api\/steward\/donations\/\d/.test(path))
      reopened.push(path);
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (response.status() === 403 && url.origin === USER_ORIGIN)
      forbiddenResponses.push(url.pathname);
  });
  await page.route(`${USER_ORIGIN}/api/steward/donations?*`, async (route) => {
    await fulfillJSON(
      route,
      { error: { code: 'forbidden', message: 'Synthetic management access loss.' } },
      403,
    );
  });
  const donationSearch = page.getByRole('searchbox', {
    name: 'Search public description or donation ID',
  });
  await donationSearch.fill('permission recheck');
  await donationSearch.press('Enter');
  await expect(page).toHaveURL(USER_ORIGIN + '/steward');
  await expect(page.getByRole('tab', { name: 'Request logs', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toHaveCount(0);
  await expect(privateNote).toHaveCount(0);
  await assertNoSensitiveBrowserPersistence(page, [setup.marker]);
  expect(forbiddenResponses).toEqual(['/api/steward/donations']);
  expect(reopened).toEqual([]);
  expect(errors).toEqual([
    'error: Failed to load resource: the server responded with a status of 403 (Forbidden)',
  ]);
});

for (const scenario of [
  { station: 'admin', locale: 'en', theme: 'light' },
  { station: 'admin', locale: 'zh', theme: 'dark' },
  { station: 'user', locale: 'en', theme: 'dark' },
  { station: 'user', locale: 'zh', theme: 'light' },
] as const) {
  test(
    'grouped management forms and physical key log navigation ' +
      scenario.station +
      ' ' +
      scenario.locale +
      ' ' +
      scenario.theme,
    async ({ context, page }) => {
      const { station, locale, theme } = scenario;
      const setup = await prepareStation(context, page, station, 1440, locale, theme);
      const state = initialState();
      await installManagementRoutes(page, station, state);
      let logReads = 0;
      await page.route('**' + setup.root + '/logs?*', async (route) => {
        const params = new URL(route.request().url()).searchParams;
        expect(params.get('endpoint_key_id')).toBe('2000');
        logReads++;
        await fulfillJSON(route, numberedPage([], params));
      });
      const base = station === 'admin' ? '/charity?' : '/steward?tab=charity&';
      await page.goto(setup.origin + base + 'charity_section=donations&donation_id=1');
      const key = page.locator('.donation-key-editor');
      await expect(key).toHaveCount(1);
      const saveKey = key.getByRole('button', {
        name: locale === 'en' ? 'Save key limits' : '保存密钥限制',
        exact: true,
      });
      await withEnlargedView(page, 768, 'text', async () => {
        await expectSingleLineActions(saveKey);
      });
      await withEnlargedView(page, 320, 'text', async () => {
        const quota = key.locator('.model-limits > summary');
        if (locale === 'zh') await expectSingleLineActions(quota);
        else await expectWholeWords(quota);
      });
      await withEnlargedView(page, 320, 'both', async () => {
        const label = locale === 'en' ? 'No expiry' : '永不过期';
        await expectWholeWords(key.getByText(label, { exact: true }), label);
      });
      for (const width of [1440, 1920, 2560, 3440, 1280, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 1000 });
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
          .toBe(true);
        const panes = page.locator('.charity-donations__panes.nb-md');
        if (await panes.count()) {
          const list = await panes.locator('.charity-donations__list').boundingBox();
          const detail = await panes.locator(':scope > .nb-detail-target').boundingBox();
          expect(list).not.toBeNull();
          expect(detail).not.toBeNull();
          expect(detail!.y).toBeGreaterThanOrEqual(list!.y + list!.height);
          expect(detail!.width).toBeCloseTo(list!.width, 0);
          expect(detail!.width).toBeCloseTo((await panes.boundingBox())!.width, 0);
        }
        if (width >= 1440) {
          const dimensions = await key.evaluate((el) => ({
            editor: el.getBoundingClientRect().width,
            groups: [...el.querySelectorAll('.nb-fields, .nb-key-limits')]
              .filter((group) => !group.parentElement?.closest('.nb-key-limits'))
              .map((group) => group.getBoundingClientRect().width),
          }));
          for (const group of dimensions.groups)
            expect(group, 'key groups use the available form width').toBeGreaterThan(
              dimensions.editor - 100,
            );
        }
        expect(
          await key
            .locator('input:not([type=checkbox]),select')
            .evaluateAll(
              (nodes) => nodes.filter((n) => n.getBoundingClientRect().height > 70).length,
            ),
        ).toBe(0);
        await key.scrollIntoViewIfNeeded();
        await saveScreenshot(page, 'grouped-key-' + station + '-' + locale + '-' + width);
        if (EVIDENCE_DIR)
          await key.screenshot({
            path: resolve(
              EVIDENCE_DIR,
              'key-form-' + station + '-' + locale + '-' + width + '.png',
            ),
          });
      }
      if (station === 'admin' && locale === 'en') {
        const attempts: string[] = [];
        await page.route('**/admin/api/donations/1/keys/1000', async (route) => {
          attempts.push(route.request().headers()['idempotency-key']);
          await fulfillJSON(
            route,
            attempts.length === 1 ? {} : { ...donationDetail(0), revision: '2' },
          );
        });
        const save = key.getByRole('button', { name: 'Save key limits', exact: true });
        await save.click();
        await expect(key.getByRole('alert')).toBeVisible();
        await key.getByRole('button', { name: 'Retry the last save', exact: true }).click();
        await expect.poll(() => attempts.length).toBe(2);
        expect(attempts[1]).toBe(attempts[0]);
        await expect(key.getByRole('alert')).toHaveCount(0);
      }
      const logsLink = key.getByRole('link', {
        name: locale === 'en' ? "View this key's request logs" : '查看该密钥请求日志',
      });
      await logsLink.focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => logReads).toBeGreaterThan(0);
      await expect(page.locator('.inline-notice').filter({ hasText: '#2000' })).toBeVisible();
      await page.reload();
      await expect.poll(() => logReads).toBeGreaterThan(1);
      await page.goBack();
      await expect(key).toHaveCount(1);
      await page.goto(setup.origin + base + 'charity_section=models&charity_model=1');
      await expect(
        page.getByRole('heading', { name: '[公益]DetailProvider/detail-model-1', exact: true }),
      ).toBeVisible();
      const mode = page.getByRole('combobox', {
        name: locale === 'en' ? 'Add sources' : '添加来源',
        exact: true,
      });
      await page.setViewportSize({ width: 320, height: 900 });
      await assertReadableSelection(mode);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page
        .getByRole('tab', {
          name: locale === 'en' ? 'Model settings & pricing' : '模型设置与定价',
          exact: true,
        })
        .click();
      const editor = page.locator('.nb-detail-target .charity-model-editor');
      await expect(editor).toBeVisible();
      await withEnlargedView(page, 320, 'text', async () => {
        const label = editor.locator('.nb-toggle__text strong').filter({
          hasText: locale === 'zh' ? '启用公益模型' : 'Enable charity model',
        });
        if (locale === 'zh') await expectSingleLineActions(label);
        else await expectWholeWords(label);
      });
      await editor
        .getByLabel(locale === 'en' ? 'Pricing mode' : '计价模式')
        .selectOption('per_token');
      await page
        .getByRole('alertdialog')
        .getByRole('button', {
          name: locale === 'en' ? 'Switch and reset prices' : '切换并重置价格',
          exact: true,
        })
        .click();
      for (const width of [1440, 1920, 2560, 3440, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 1000 });
        await expect(editor.locator('.charity-price-grid .nb-fields')).toHaveCount(2);
        await expect(editor.locator('.charity-price-grid .nb-fields input')).toHaveCount(8);
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
          .toBe(true);
        if (width >= 1440) {
          const dimensions = await editor.evaluate((el) => ({
            editor: el.getBoundingClientRect().width,
            pricing: el.querySelector('.charity-price-grid')!.getBoundingClientRect().width,
          }));
          expect(dimensions.pricing, 'pricing uses the available model form width').toBeGreaterThan(
            dimensions.editor - 100,
          );
        }
        await saveScreenshot(page, 'grouped-model-' + station + '-' + locale + '-' + width);
        if (EVIDENCE_DIR)
          await editor.screenshot({
            path: resolve(
              EVIDENCE_DIR,
              'model-form-' + station + '-' + locale + '-' + width + '.png',
            ),
          });
      }
      await assertStationClean(page, setup);
    },
  );
}

for (const station of ['admin', 'user'] as const) {
  test(
    'binding key shortcuts fetch and return with context for ' + station,
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station, 1440, 'zh', 'light');
      const state = initialState();
      await installManagementRoutes(page, station, state);
      let refreshed = false;
      let starts = 0;
      const gate = detailGate();
      await page.route('**/binding-candidates?**', async (route) => {
        const url = new URL(route.request().url());
        await fulfillJSON(
          route,
          numberedPage(
            [
              {
                ...chatProjection,
                donation_id: '1',
                donation_key_id: '1000',
                upstream_model_id: refreshed ? 'shortcut-new-model' : 'shortcut-old-model',
                source: {
                  connector_type: 'openai-compatible',
                  canonical_base_url: 'https://detail-source-1.example.test/v1',
                  display_head: 'detail-head',
                  display_tail: '1',
                },
                source_types: ['automatic'],
                current_binding_id: null,
                other_binding_count: '0',
                other_bindings: [],
              },
            ],
            url.searchParams,
          ),
        );
      });
      await page.route(
        /donations\/1\/keys\/1000\/models\/(refresh|discovery)(\?|$)/,
        async (route) => {
          const url = new URL(route.request().url());
          if (station === 'user') expect(url.searchParams.get('charity_model_id')).toBe('1');
          if (url.pathname.endsWith('/refresh')) {
            expect(route.request().method()).toBe('POST');
            expect(route.request().headers()['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{22}$/);
            starts++;
            await fulfillJSON(route, {
              operation_id: 'op_' + 'A'.repeat(22),
              evidence: {
                state: 'checking',
                revision: '2',
                result: null,
                safe_class: 'none',
                observed_at: NOW,
                count: null,
              },
            });
          } else {
            await gate.promise;
            refreshed = true;
            await fulfillJSON(route, {
              state: 'succeeded',
              revision: '2',
              result: 'nonempty',
              safe_class: 'none',
              observed_at: NOW,
              count: '1',
            });
          }
        },
      );
      if (station === 'user')
        await page.route(/\/api\/steward\/donations\/1\/keys\/1000\?/, async (route) => {
          expect(new URL(route.request().url()).searchParams.get('charity_model_id')).toBe('1');
          await fulfillJSON(route, keyFor(0));
        });
      const base = station === 'admin' ? '/charity?' : '/steward?tab=charity&';
      await page.goto(setup.origin + base + 'charity_section=models&charity_model=1');
      const picker = page.locator('.charity-binding-picker');
      const scope = picker.getByRole('combobox', { name: '来源范围' });
      await expect(picker).toBeVisible();
      if (!(await scope.isVisible())) await picker.locator('.nb-filter__more > summary').click();
      await page.setViewportSize({ width: 390, height: 900 });
      await assertReadableSelection(scope);
      await page.setViewportSize({ width: 1440, height: 900 });
      await picker.getByRole('button', { name: /detail-source-1.example.test/ }).click();
      await picker.getByRole('button', { name: /Synthetic detail note/ }).click();
      const refresh = picker.getByRole('button', { name: '重新拉取模型列表', exact: true });
      const manage = picker.getByRole('button', { name: '管理密钥', exact: true });
      await expect(refresh).toBeEnabled();
      await expect(manage).toBeEnabled();
      await picker.getByRole('checkbox', { name: /shortcut-old-model/ }).check();
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((theme) => {
          document.documentElement.dataset.theme = theme;
          localStorage.setItem('nb.theme', theme);
        }, theme);
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 900 });
          await refresh.scrollIntoViewIfNeeded();
          await expect(manage).toBeVisible();
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          await saveScreenshot(page, 'binding-shortcuts-' + station + '-' + theme + '-' + width);
        }
      }
      await refresh.click();
      await expect(refresh).toBeDisabled();
      expect(starts).toBe(1);
      await saveScreenshot(page, 'binding-shortcuts-' + station + '-fetching');
      gate.release();
      await expect(picker.getByRole('checkbox', { name: /shortcut-new-model/ })).toBeVisible();
      await expect(refresh).toBeEnabled();
      await manage.click();
      await expect(
        page.getByRole('heading', { name: '管理捐赠密钥 #1000', exact: true }),
      ).toBeVisible();
      await expect(page.locator('.donation-key-editor')).toHaveCount(1);
      await expect(picker).toBeHidden();
      await saveScreenshot(page, 'binding-shortcuts-' + station + '-manage');
      await page.getByRole('button', { name: '返回模型列表', exact: true }).click();
      await expect(picker).toBeVisible();
      await expect(picker.getByRole('heading', { name: /已选 1 个服务连接/ })).toBeVisible();
      await expect(manage).toBeFocused();
      await assertStationClean(page, setup);
    },
  );
}

for (const [station, target, width] of [
  ['admin', '19', 1280],
  ['user', '19', 390],
  ['user', '20', 1440],
] as const) {
  test(
    station + ' opens a bound model from a log key and returns in order at ' + width,
    async ({ context, page }) => {
      const setup = await prepareStation(context, page, station, width);
      await installManagementRoutes(page, station, initialState());
      const keyURL = setup.origin + setup.root + '/donations/20/keys/1019';
      if (station === 'user')
        await page.route(keyURL + '?*', async (route) => {
          const params = new URL(route.request().url()).searchParams;
          expect(params.get('charity_model_id')).toBe('20');
          await fulfillJSON(route, keyFor(19));
        });
      const name = '[公益]DetailProvider/detail-model-' + target;
      await page.route(keyURL + '/models**', async (route) => {
        const params = new URL(route.request().url()).searchParams;
        if (station === 'user') expect(params.get('charity_model_id')).toBe('20');
        await fulfillJSON(
          route,
          numberedPage(
            [
              {
                model_id: target,
                full_name: name,
                enabled: true,
                binding_count: '1',
                available_binding_count: '1',
              },
            ],
            params,
          ),
        );
      });
      const path = station === 'admin' ? '/charity?' : '/steward?tab=charity&';
      const log = 'page=5&page_size=20&range=24h';
      await page.goto(
        setup.origin +
          path +
          'charity_section=models&charity_model=20&managed_donation=20&managed_key=1019&log_context=' +
          encodeURIComponent(log),
      );
      const keyHeading = page.getByRole('heading', {
        name: 'Manage donated key #1019',
        exact: true,
      });
      await expect(keyHeading).toBeVisible();
      if (station === 'admin') {
        await assertReadableSelection(
          page.getByRole('combobox', { name: 'Charity switch change' }),
        );
      }
      await page.getByRole('button', { name: 'Related charity models', exact: true }).click();
      const open = page.getByRole('button', { name: 'Manage model', exact: true });
      await open.click();
      await expect.poll(() => new URL(page.url()).searchParams.get('charity_model')).toBe(target);
      const modelHeading = page.getByRole('heading', { name, exact: true });
      await expect(keyHeading).toHaveCount(0);
      await expect(modelHeading).toBeVisible();
      await expect(modelHeading).toBeInViewport();
      await expect(
        page.getByRole('button', { name: 'Return to donated key', exact: true }),
      ).toBeInViewport();
      const address = new URL(page.url()).searchParams;
      expect(address.has('managed_key')).toBe(false);
      expect(address.has('managed_donation')).toBe(false);
      await saveScreenshot(page, station + '-key-to-model-' + width);
      await page.goBack();
      await expect(keyHeading).toBeVisible();
      await expect(open).toBeVisible();
      await page.goForward();
      await expect(modelHeading).toBeVisible();
      await page.reload();
      await expect(modelHeading).toBeVisible();
      await page.getByRole('button', { name: 'Return to donated key', exact: true }).click();
      await expect(keyHeading).toBeVisible();
      await expect(open).toBeVisible();
      const restored = new URL(page.url()).searchParams;
      expect(restored.get('charity_model')).toBe('20');
      expect(restored.get('managed_key')).toBe('1019');
      expect(restored.get('managed_donation')).toBe('20');
      await page.getByRole('button', { name: 'Return to request logs', exact: true }).click();
      await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('5');
      const back = new URL(page.url());
      expect(back.searchParams.get('range')).toBe('24h');
      expect(back.pathname).toBe(station === 'admin' ? '/logs' : '/steward');
      if (station === 'user') expect(back.searchParams.get('tab')).toBe('logs');
      await assertStationClean(page, setup);
    },
  );
}
