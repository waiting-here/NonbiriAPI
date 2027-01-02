import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { TestRole as UnitTestRole, TestStation } from '../unit/support';
import { MFA_FIXTURE_SESSION } from '../fixtures/mfa';
import { ADMIN_ORIGIN, FIXTURE_ORIGIN, USER_ORIGIN } from './ports';
import { numberedResponse } from './numbered-fixtures';

type TestRole = UnitTestRole | 'level6';

const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const ALLOWED_BROWSER_ORIGINS = new Set([ADMIN_ORIGIN, USER_ORIGIN, FIXTURE_ORIGIN]);
const ALLOWED_WEBSOCKET_ORIGINS = new Set(
  [...ALLOWED_BROWSER_ORIGINS].map((origin) => origin.replace(/^http:/, 'ws:')),
);
const URL_OBSERVER_BINDING = '__NONBIRI_REPORT_URL_HIT__';

export async function assertVisibleTabRoundTrip(start: Locator, steps: number) {
  const page = start.page();
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
  });
  await start.focus();
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let step = 1; step <= steps; step++) {
      await page.keyboard.press(key);
      const result = await page.evaluate(async () => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const active = document.activeElement!;
        const target =
          active.closest('.nb-toggle')?.querySelector('.nb-toggle__indicator') ??
          active.closest('.nb-wrapping-select') ??
          active;
        const box = target.getBoundingClientRect();
        const label = active.closest('.nb-field')?.querySelector('.nb-field__label');
        const header = document.querySelector('.site-header')!.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          top: box.top,
          bottom: box.bottom,
          header: header.bottom,
          height: innerHeight,
          labelTop: label?.getBoundingClientRect().top,
          visible: target.contains(hit) || active.closest('.nb-toggle')?.contains(hit) === true,
        };
      });
      const note = key + ' step ' + step;
      expect(result.top, note).toBeGreaterThanOrEqual(result.header + 3);
      if (result.labelTop !== undefined)
        expect(result.labelTop, note).toBeGreaterThanOrEqual(result.header);
      expect(result.bottom, note).toBeLessThanOrEqual(result.height - 3);
      expect(result.visible, note).toBe(true);
    }
  }
  await expect(start).toBeFocused();
}

export async function assertReadablePlaceholder(control: Locator) {
  await expect(control).toBeVisible();
  const hint = await control.evaluate(async (input: HTMLInputElement) => {
    await document.fonts.ready;
    const style = getComputedStyle(input, '::placeholder');
    const box = getComputedStyle(input);
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = [style.fontWeight, style.fontSize, style.fontFamily].join(' ');
    // Chromium already excludes padding from some text fields' clientWidth.
    const content =
      input.offsetWidth -
      parseFloat(box.borderLeftWidth) -
      parseFloat(box.borderRightWidth) -
      parseFloat(box.paddingLeft) -
      parseFloat(box.paddingRight);
    let reserved = 0;
    if (input.type === 'search' || input.type === 'number') {
      // Measure the native clear button or stepper without changing the real input.
      const probe = document.createElement('input');
      probe.style.cssText = 'position:fixed;inset:0 auto auto 0;visibility:hidden;width:4em';
      probe.style.font = [box.fontStyle, box.fontWeight, box.fontSize, box.fontFamily].join(' ');
      probe.style.appearance = box.appearance;
      probe.value = '12345678901234567890';
      document.body.append(probe);
      try {
        const plain = probe.scrollWidth;
        probe.type = input.type;
        reserved = Math.max(0, probe.scrollWidth - plain);
      } finally {
        probe.remove();
      }
    }
    return {
      text: input.placeholder,
      width: context.measureText(input.placeholder).width,
      available: Math.min(input.clientWidth, content) - reserved,
    };
  });
  expect(hint.text).not.toBe('');
  expect(hint.width, hint.text).toBeLessThanOrEqual(hint.available + 1);
}

/** Compare the visible text with the browser's actual form selection, including its suffix. */
export async function assertReadableSelection(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  const layout = await control.evaluate(async (element: HTMLSelectElement) => {
    await document.fonts.ready;
    const label = element.selectedOptions[0].label;
    const box = element.getBoundingClientRect();
    const mirror = element.nextElementSibling;
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (mirror?.getAttribute('aria-hidden') === 'true' && mirror.clientWidth > 0) {
      const range = document.createRange();
      range.selectNodeContents(mirror);
      const fits = Array.from(range.getClientRects()).every(
        (r) =>
          r.left >= box.left - 1 &&
          r.right <= box.right + 1 &&
          r.top >= box.top - 1 &&
          r.bottom <= box.bottom + 1,
      );
      return { actual: mirror.textContent, label, clickable: hit === element, fits };
    }
    const style = getComputedStyle(element);
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = [style.fontWeight, style.fontSize, style.fontFamily].join(' ');
    // A custom arrow already sits in the padding.
    const arrow = style.appearance === 'none' ? 0 : 17;
    const space =
      element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - arrow;
    return {
      actual: label,
      label,
      clickable: hit === element,
      fits: context.measureText(label).width <= space + 1,
    };
  });
  expect(layout).toEqual({
    actual: layout.label,
    label: layout.label,
    clickable: true,
    fits: true,
  });
}

export async function assertResponsiveOperationTables(
  page: Page,
  { required = false } = {},
): Promise<void> {
  const tables = page.locator('.nb-table-wrap > table.nb-table:visible').filter({
    has: page.locator('tbody > tr'),
  });
  if (!required && !(await tables.count())) return;
  const original = page.viewportSize();
  const resize = async (size: { width: number; height: number }) => {
    await page.setViewportSize(size);
    // Fixed menus follow the resized trigger on the next layout pass.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
  };
  try {
    for (const width of [320, 390, 767, 768, 769, 959, 960, 961, 1440, 1935]) {
      await resize({ width, height: 1000 });
      if (required) await expect(tables.first()).toBeVisible();
      const problems = await tables.evaluateAll((nodes) =>
        nodes.flatMap((table) => {
          const frame = table.parentElement!;
          const result: string[] = [];
          const caption = table.querySelector('caption')?.textContent;
          const bounds = frame.getBoundingClientRect();
          const start = frame.scrollLeft;
          frame.scrollTo({ left: frame.scrollWidth, behavior: 'instant' });
          const end = frame.scrollLeft;
          frame.scrollTo({ left: start, behavior: 'instant' });
          if (Math.abs(start) > 1 || Math.abs(end) > 1 || frame.scrollLeft !== start)
            result.push(`horizontal scroll: ${start} to ${end} to ${frame.scrollLeft}`);
          if (
            frame.scrollWidth > frame.clientWidth + 1 ||
            table.scrollWidth > table.clientWidth + 1
          )
            result.push(
              `frame ${frame.clientWidth}/${frame.scrollWidth}, table ${table.clientWidth}/${table.scrollWidth}`,
            );
          for (const cell of table.querySelectorAll(':scope > tbody > tr > td')) {
            if (!cell.getClientRects().length) continue;
            const name = cell.getAttribute('data-column') ?? cell.getAttribute('data-label');
            if (cell.scrollWidth > cell.clientWidth + 1)
              result.push(`cell ${name} overflows (${cell.clientWidth}/${cell.scrollWidth})`);
            if (cell.matches('[data-cell="meta"]') && !cell.hasAttribute('data-label'))
              result.push(`missing mobile label for ${name}`);
            const rect = cell.getBoundingClientRect();
            if (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)
              result.push(`cell ${name} outside table`);
            if (!cell.matches('[data-cell="action"], .is-action')) continue;
            for (const action of cell.querySelectorAll('button, a')) {
              if (!action.getClientRects().length || action.closest('table') !== table) continue;
              const button = action.getBoundingClientRect();
              if (button.left < rect.left - 1 || button.right > rect.right + 1)
                result.push(`control outside ${name} (${button.width} in ${rect.width})`);
            }
          }
          return [...new Set(result)].map((issue) => `${caption}: ${issue}`);
        }),
      );
      expect(problems, `table layout at ${width}px on ${page.url()}`).toEqual([]);
      const layout = await page.evaluate(() => ({
        fits: document.documentElement.scrollWidth <= innerWidth,
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        overflowing: [...document.querySelectorAll('body *')]
          .filter(
            (element) =>
              element.getClientRects().length &&
              element.getBoundingClientRect().right > innerWidth + 1,
          )
          .slice(-15)
          .map((element) => ({
            tag: element.tagName,
            class: element.className,
            text: element.textContent?.slice(0, 100),
            right: element.getBoundingClientRect().right,
          })),
      }));
      expect(
        layout.fits,
        `page layout at ${width}px on ${page.url()}: ${JSON.stringify(layout)}`,
      ).toBe(true);
    }
  } finally {
    if (original) await resize(original);
  }
}
const URL_OBSERVER_SURFACES = new Set([
  'document',
  'history.pushState',
  'history.replaceState',
  'navigation.popstate',
  'navigation.hashchange',
  'navigation.pageshow',
  'navigation.navigate',
  'navigation.full',
]);

interface URLObservationState {
  readonly forbiddenTokens: readonly string[];
  readonly hitSurfaces: Set<string>;
  readonly observedPages: WeakSet<Page>;
}

const urlObservationStates = new WeakMap<BrowserContext, URLObservationState>();

function normalizeForbiddenTokens(tokens: readonly string[], errorMessage: string): string[] {
  if (tokens.length === 0 || tokens.some((token) => token.length < 8)) {
    throw new Error(errorMessage);
  }
  const normalized = [...new Set(tokens)].sort();
  if (normalized.length !== tokens.length) {
    throw new Error(errorMessage);
  }
  return normalized;
}

interface JsonFixture {
  origin: string;
  method: string;
  path: string;
  body: unknown;
  status?: number;
  headers?: Record<string, string>;
}

function canonicalMethod(method: string): string {
  const canonical = method.trim().toUpperCase();
  if (!/^[A-Z]+$/.test(canonical)) throw new Error('Fixture methods must be HTTP tokens.');
  return canonical;
}

function exactFixtureURL(origin: string, path: string): URL {
  if (!ALLOWED_BROWSER_ORIGINS.has(origin) || !path.startsWith('/')) {
    throw new Error('Browser fixtures require an allowed origin and absolute path.');
  }
  const parsed = new URL(path, origin);
  if (parsed.origin !== origin || parsed.hash) {
    throw new Error('Browser fixture paths must not contain an origin or fragment.');
  }
  return parsed;
}

export async function mockJson(page: Page, fixture: JsonFixture): Promise<void> {
  const expectedURL = exactFixtureURL(fixture.origin, fixture.path);
  const expectedMethod = canonicalMethod(fixture.method);
  await page.route('**/*', async (route) => {
    const request = route.request();
    const requestURL = new URL(request.url());
    if (
      request.method() !== expectedMethod ||
      requestURL.origin !== expectedURL.origin ||
      requestURL.pathname !== expectedURL.pathname ||
      requestURL.search !== expectedURL.search
    ) {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: fixture.status ?? 200,
      headers: { ...JSON_HEADERS, ...fixture.headers },
      body: JSON.stringify(fixture.body),
    });
  });
}

async function mockEmptyDiagnosticHistory(page: Page, station: TestStation): Promise<void> {
  const origin = station === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
  const root = station === 'admin' ? '/admin/api' : '/api/steward';
  await mockJson(page, {
    origin,
    method: 'GET',
    path: `${root}/logs/pressure`,
    body: {
      rpm: { current: 0, limit: 60, peak_24h: 0, peak_all: 0 },
      concurrency: { current: 0, limit: 5, peak_24h: 0, peak_all: 0 },
      observed_at: 1_800_000_000,
      started_at: 1_799_999_940,
      sample_seconds: 10,
    },
  });
  await mockJson(page, {
    origin,
    method: 'GET',
    path: `${root}/logs/diagnostic-capacity`,
    body: {
      headers: {
        budget_bytes: 1_073_741_824,
        used_bytes: 0,
        remaining_bytes: 1_073_741_824,
        near_limit: false,
      },
      current_missing: 0,
      budget_bytes: 1_073_741_824,
      used_bytes: 0,
      capacity_omissions: 0,
      unavailable: 0,
    },
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() !== 'GET' ||
      url.origin !== origin ||
      url.search !== '' ||
      !url.pathname.startsWith(`${root}/logs/`) ||
      !/^req_[A-Za-z0-9_-]{22}\/source$/.test(url.pathname.slice(`${root}/logs/`.length))
    ) {
      await route.fallback();
      return;
    }
    // Historical log fixtures have no captured source facts.
    await route.fulfill({ status: 200, headers: JSON_HEADERS, body: 'null' });
  });
}

async function mockManagedCallerKeys(page: Page, station: TestStation): Promise<void> {
  const origin = station === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
  const root = station === 'admin' ? '/admin/api' : '/api/steward';
  await page.route(`${origin}${root}/users/*/caller-key`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const user = new RegExp(`^${root}/users/([1-9][0-9]*)/caller-key$`).exec(url.pathname);
    if (request.method() !== 'GET' || url.origin !== origin || url.search !== '' || !user)
      return route.fallback();
    return route.fulfill({
      headers: JSON_HEADERS,
      json: {
        user_id: user[1],
        generation: '0',
        active: false,
        created_at: null,
        updated_at: 1_800_000_000,
      },
    });
  });
}

export async function installLoopbackNetworkBoundary(context: BrowserContext): Promise<void> {
  await context.route('**/*', async (route) => {
    const requestURL = new URL(route.request().url());
    if (!ALLOWED_BROWSER_ORIGINS.has(requestURL.origin)) {
      await route.abort('blockedbyclient');
      return;
    }
    await route.fallback();
  });
  await context.routeWebSocket('**/*', async (webSocket) => {
    const requestURL = new URL(webSocket.url());
    if (!ALLOWED_WEBSOCKET_ORIGINS.has(requestURL.origin)) {
      await webSocket.close({ code: 1008, reason: 'Blocked by the browser test boundary.' });
      return;
    }
    webSocket.connectToServer();
  });
}

export function userSession(role: Exclude<TestRole, 'anonymous' | 'admin'>) {
  const level = role === 'level6' ? 6 : role === 'level5' ? 5 : role === 'level4' ? 4 : 1;
  return {
    user: {
      id: '1',
      username: 'fixture-user',
      avatar: null,
      avatar_url: null,
      guild_nick: null,
      guild_avatar_url: null,
      lang: 'en',
      is_banned: false,
      banned_until: null,
      charity_suspended_until: null,
      endpoint_limit: null,
      effective_endpoint_limit: '10',
      rpm_limit: null,
      effective_rpm_limit: '60',
      concurrency_limit: null,
      effective_concurrency_limit: '5',
      global_rpm_limit: null,
      effective_global_rpm_limit: '60',
      light_rpm_limit: null,
      effective_light_rpm_limit: '30',
      light_concurrency_limit: null,
      effective_light_concurrency_limit: '15',
      balance: '0',
      game_balance: '0',
      donation_credit: '0',
      effective_level: level,
      level_display_name: `Lv${level}`,
      game_profile_public: false,
      charity_profile_public: false,
      automatic_restrictions: [],
      created_at: 1_700_000_000,
      updated_at: 1_700_000_001,
      usage: {
        total_requests: '0',
        total_uncached_input_tokens: '0',
        total_cache_write_input_tokens: '0',
        total_cache_read_input_tokens: '0',
        total_output_tokens: '0',
        total_prompt_tokens: '0',
        total_completion_tokens: '0',
        total_unknown_usage_requests: '0',
      },
    },
  };
}

export async function mockRoleSession(
  page: Page,
  station: TestStation | 'fixture',
  role: TestRole,
): Promise<void> {
  if (station === 'fixture') {
    await mockJson(page, {
      origin: FIXTURE_ORIGIN,
      method: 'GET',
      path: '/fixture/api/session',
      body: { role },
    });
    return;
  }
  const path = station === 'admin' ? '/admin/api/session' : '/api/session';
  const origin = station === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
  if (role === 'anonymous') {
    await mockJson(page, {
      origin,
      method: 'GET',
      path,
      status: 401,
      body: { error: { code: 'unauthorized', message: 'Synthetic anonymous session.' } },
    });
    return;
  }
  if (station === 'user') {
    await mockJson(page, {
      origin,
      method: 'GET',
      path: '/api/games/whale-haven/availability',
      body: { enabled: false, exchange_enabled: false },
    });
  }
  const apiRoot = station === 'admin' ? '/admin/api' : '/api';
  await page.route(origin + apiRoot + '/attendance?*', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      json: {
        items: [],
        page: 1,
        page_size: Number(url.searchParams.get('page_size') ?? 20),
        total: 0,
        site_date: new Date(Date.now() + 480 * 60_000).toISOString().slice(0, 10),
        timezone_offset_minutes: 480,
        available: true,
      },
    });
  });
  await mockJson(page, { origin, method: 'GET', path: apiRoot + '/rewards/assets', body: [] });
  if (station === 'user') {
    await mockJson(page, {
      origin,
      method: 'GET',
      path: '/api/issues?state=current&page=1&page_size=20',
      body: { ...numberedResponse([], '1', 20), projection_incomplete: false },
    });
    await mockJson(page, {
      origin,
      method: 'GET',
      path: '/api/auth/mfa',
      body: { enrolled: false, required: false, verified: false, verified_until: null },
    });
    await mockJson(page, {
      origin,
      method: 'GET',
      path: '/api/appearance',
      body: { selected: 'default', unlocked: ['default'], updated_at: null },
    });
    await mockJson(page, {
      origin,
      method: 'GET',
      path: '/api/debug/session',
      body: { active: false },
    });
  }
  if (station === 'admin' || role === 'level5' || role === 'level6') {
    await mockJson(page, {
      origin,
      method: 'GET',
      path: station === 'admin' ? '/admin/api/time-context' : '/api/steward/time-context',
      body: { mode: 'site', offset_minutes: 480 },
    });
  }
  if (station === 'admin')
    await mockJson(page, {
      origin,
      method: 'GET',
      path: '/admin/api/time-context?clock=1',
      body: { mode: 'site', offset_minutes: 480, server_now_ms: Date.now() },
    });
  if (station === 'admin' || role === 'level6') await mockManagedCallerKeys(page, station);
  await mockJson(page, {
    origin,
    method: 'GET',
    path: station === 'admin' ? '/admin/api/time-zones' : '/api/time-zones',
    body: {
      version: 'go1.26.6-zoneinfo',
      zones: [
        'America/Indianapolis',
        'America/New_York',
        'Asia/Calcutta',
        'Asia/Kolkata',
        'Asia/Shanghai',
        'Asia/Tokyo',
        'Australia/Lord_Howe',
        'Europe/Berlin',
        'Pacific/Apia',
        'UTC',
      ],
    },
  });
  if (station === 'admin') {
    await page.route(/\/admin\/api\/users\/[^/]+\/mfa$/, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      await route.fulfill({ json: { enrolled: false } });
    });
    await mockEmptyDiagnosticHistory(page, station);
    await mockJson(page, {
      origin,
      method: 'GET',
      path,
      body: { admin: { username: 'fixture-admin' } },
    });
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/reports/badge',
      body: {
        total: '0',
        by_status: { pending_indexing: '0', pending_review: '0', approved_processing: '0' },
      },
    });
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
      body: numberedResponse([], '1', 20),
    });
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/donations/badge',
      body: { pending_count: '0', server_now: 1_800_000_000 },
    });
    return;
  }
  if (role === 'admin')
    throw new Error('The user station cannot receive an administrator session.');
  const body = userSession(role);
  await mockJson(page, {
    origin,
    method: 'GET',
    path,
    body,
    headers: { 'X-MFA-Session': MFA_FIXTURE_SESSION },
  });
  // Both endpoints return the same complete profile for the signed-in account.
  await mockJson(page, { origin, method: 'GET', path: '/api/me', body });
  await mockJson(page, {
    origin,
    method: 'GET',
    path: '/api/inactivity-policy/status',
    body: {
      configuration: {
        revision: '1',
        enabled: false,
        decay: {
          enabled: false,
          inactive_days: null,
          interval_days: null,
          assets: { general: null, game: null },
        },
        protection: { enabled: false, inactive_days: null },
        decay_grace_until: 0,
        protection_grace_until: 0,
        updated_at: 0,
      },
      activity: {
        observation_started_at: 1_700_000_000,
        last_active_at: null,
        last_decay_at: null,
        activity_seq: '0',
        activity_epoch: '1',
      },
      exempt_reason: 'disabled',
      decay_at: null,
      protection_at: null,
    },
  });
  await mockJson(page, {
    origin,
    method: 'GET',
    path: '/api/limited-activities',
    body: [],
  });
  if (role === 'level5' || role === 'level6') {
    await mockEmptyDiagnosticHistory(page, station);
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/steward/donations/badge',
      body: { pending_count: '0', server_now: 1_800_000_000 },
    });
  }
}

export async function mockPublicConfig(
  page: Page,
  station: TestStation,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  if (station === 'admin') {
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/branding',
      body: { site_name: 'Fixture Site', site_logo_url: '' },
    });
  }
  const body = {
    site_name: 'Fixture Site',
    site_logo_url: '',
    charity_donation_notice_zh: '',
    charity_donation_notice_en: '',
    legal_privacy_override_zh: '',
    legal_privacy_override_en: '',
    legal_terms_override_zh: '',
    legal_terms_override_en: '',
    legal_authoritative_locale: '',
    maintenance_mode: false,
    registration_open: true,
    artwork_r18_disabled: true,
    announcement_epoch: 'b1e_AAAAAAAAAAAAAAAAAAAAAA',
    ...overrides,
  };
  await mockJson(page, {
    origin: station === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN,
    method: 'GET',
    path: station === 'admin' ? '/admin/api/config' : '/api/config',
    body,
  });
  if (station === 'user') {
    const site = Object.fromEntries(
      Object.entries(body).filter(([key]) => !/^legal_(privacy|terms)_override_/.test(key)),
    );
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/config?view=site',
      body: site,
    });
  }
}

export async function useNarrowReducedMotion(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
}

export async function installURLPersistenceObserver(
  context: BrowserContext,
  forbiddenTokens: readonly string[],
): Promise<void> {
  const normalizedTokens = normalizeForbiddenTokens(
    forbiddenTokens,
    'URL observers require unique synthetic tokens of at least eight characters.',
  );
  if (urlObservationStates.has(context)) {
    throw new Error('A URL persistence observer is already installed for this browser context.');
  }
  if (context.pages().some((existingPage) => existingPage.url() !== 'about:blank')) {
    throw new Error('URL persistence observers must be installed before the first navigation.');
  }

  const state: URLObservationState = {
    forbiddenTokens: normalizedTokens,
    hitSurfaces: new Set<string>(),
    observedPages: new WeakSet<Page>(),
  };
  urlObservationStates.set(context, state);

  const recordCandidate = (surface: string, candidate: string) => {
    if (state.forbiddenTokens.some((token) => candidate.includes(token))) {
      state.hitSurfaces.add(surface);
    }
  };
  const observePage = (observedPage: Page) => {
    if (state.observedPages.has(observedPage)) return;
    state.observedPages.add(observedPage);
    observedPage.on('framenavigated', (frame) => {
      if (frame === observedPage.mainFrame()) {
        recordCandidate('navigation.full', frame.url());
      }
    });
  };
  for (const existingPage of context.pages()) observePage(existingPage);
  context.on('page', observePage);

  await context.exposeBinding(URL_OBSERVER_BINDING, (_source, surface: unknown) => {
    if (typeof surface !== 'string' || !URL_OBSERVER_SURFACES.has(surface)) {
      state.hitSurfaces.add('observer.invalid-surface');
      return;
    }
    state.hitSurfaces.add(surface);
  });
  await context.addInitScript(
    ({ bindingName, tokens }) => {
      const testWindow = window as Window & {
        __NONBIRI_REPORT_URL_HIT__?: (surface: string) => Promise<void>;
        __NONBIRI_URL_OBSERVATION__?: { flush: () => Promise<void> };
      };
      const pendingReports = new Set<Promise<void>>();
      let reportFailed = false;
      const reportSurface = (surface: string) => {
        const report = testWindow.__NONBIRI_REPORT_URL_HIT__;
        if (bindingName !== '__NONBIRI_REPORT_URL_HIT__' || typeof report !== 'function') return;
        const pending = report(surface).catch(() => {
          reportFailed = true;
        });
        pendingReports.add(pending);
        void pending.then(() => pendingReports.delete(pending));
      };
      const observe = (surface: string, candidate: unknown) => {
        const value = typeof candidate === 'string' ? candidate : String(candidate ?? '');
        if (tokens.some((token) => value.includes(token))) reportSurface(surface);
      };
      const observeCurrent = (surface: string) => observe(surface, window.location.href);
      observeCurrent('document');

      for (const method of ['pushState', 'replaceState'] as const) {
        const original = history[method].bind(history);
        history[method] = ((state: unknown, unused: string, url?: string | URL | null) => {
          if (url !== undefined && url !== null) observe(`history.${method}`, url);
          return original(state, unused, url);
        }) as History[typeof method];
      }
      window.addEventListener('popstate', () => observeCurrent('navigation.popstate'));
      window.addEventListener('hashchange', () => observeCurrent('navigation.hashchange'));
      window.addEventListener('pageshow', () => observeCurrent('navigation.pageshow'));
      const navigationAPI = (
        window as Window & {
          navigation?: EventTarget;
        }
      ).navigation;
      navigationAPI?.addEventListener('navigate', (event) => {
        const destination = (event as Event & { destination?: { url?: string } }).destination;
        if (destination?.url) observe('navigation.navigate', destination.url);
      });

      Object.defineProperty(window, '__NONBIRI_URL_OBSERVATION__', {
        configurable: false,
        enumerable: false,
        value: Object.freeze({
          async flush() {
            while (pendingReports.size > 0) {
              await Promise.all([...pendingReports]);
            }
            if (reportFailed) throw new Error('URL surface reporting failed.');
          },
        }),
        writable: false,
      });
    },
    { bindingName: URL_OBSERVER_BINDING, tokens: normalizedTokens },
  );
}

export async function tabTo(page: Page, target: Locator, maximumTabs = 24): Promise<void> {
  for (let index = 0; index < maximumTabs; index += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`Keyboard target was not reached within ${maximumTabs} Tab presses.`);
}

interface ConsoleViolation {
  type: string;
  length: number;
}

// Headless screenshots can prompt this driver diagnostic when reading a WebGL canvas.
export const webGLReadbackWarning =
  /^\[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels(?: \(this message will no longer repeat\))?$/;

export function collectConsoleViolations(page: Page, allowedWarning?: string | RegExp) {
  const violations: ConsoleViolation[] = [];
  const resourceErrors: number[] = [];
  const record = (type: string, value: string) => {
    violations.push({
      type,
      length: value.length,
    });
  };
  page.on('console', (message) => {
    if (
      message.type() === 'warning' &&
      (allowedWarning instanceof RegExp
        ? allowedWarning.test(message.text())
        : message.text() === allowedWarning)
    )
      return;
    if (message.type() === 'error' || message.type() === 'warning') {
      const status =
        /^Failed to load resource: the server responded with a status of ([45]\d\d)\b/.exec(
          message.text(),
        );
      if (message.type() === 'error' && status) resourceErrors.push(Number(status[1]));
      record(message.type(), message.text());
    }
  });
  page.on('pageerror', (error) => record('pageerror', error.message));
  return {
    assertNone() {
      expect(violations, 'console violations are represented only by type and length').toEqual([]);
    },
    assertSingleResourceError(status: number) {
      expect(violations).toHaveLength(1);
      expect(resourceErrors).toEqual([status]);
    },
    assertResourceErrors(statuses: number[]) {
      expect(violations).toHaveLength(statuses.length);
      expect(resourceErrors).toEqual(statuses);
    },
  };
}

export async function assertNoSensitiveBrowserPersistence(
  page: Page,
  forbiddenTokens: readonly string[],
): Promise<void> {
  const normalizedTokens = normalizeForbiddenTokens(
    forbiddenTokens,
    'Persistence scans require unique synthetic tokens of at least eight characters.',
  );
  const urlObserverReady = await page.evaluate(async () => {
    const testWindow = window as Window & {
      __NONBIRI_URL_OBSERVATION__?: { flush: () => Promise<void> };
    };
    const observer = testWindow.__NONBIRI_URL_OBSERVATION__;
    if (!observer || typeof observer.flush !== 'function') return false;
    await observer.flush();
    return true;
  });
  expect(urlObserverReady, 'URL persistence observer must be installed before navigation').toBe(
    true,
  );

  const urlObservation = urlObservationStates.get(page.context());
  if (!urlObservation) {
    throw new Error('URL persistence observer must be installed before navigation.');
  }
  if (
    normalizedTokens.length !== urlObservation.forbiddenTokens.length ||
    normalizedTokens.some((token, index) => token !== urlObservation.forbiddenTokens[index])
  ) {
    throw new Error('Persistence scan token set does not match the installed URL observer.');
  }
  const scanTokens = urlObservation.forbiddenTokens;
  const cookies = await page.context().cookies([...ALLOWED_BROWSER_ORIGINS]);
  const cookieTokenDetected = cookies.some((cookie) =>
    scanTokens.some((token) => cookie.name.includes(token) || cookie.value.includes(token)),
  );
  const result = await page.evaluate(async (tokens) => {
    const hits = new Set<string>();
    let bytesRead = 0;
    const byteLimit = 256 * 1024;
    const encoder = new TextEncoder();
    const scan = (location: string, value: string) => {
      for (const character of value) {
        bytesRead += encoder.encode(character).byteLength;
        if (bytesRead > byteLimit) return;
      }
      if (tokens.some((token) => value.includes(token))) hits.add(location);
    };

    scan('url:current', location.href);
    for (const [key, value] of Object.entries(localStorage)) {
      scan('localStorage:key', key);
      scan('localStorage:value', value);
    }
    for (const [key, value] of Object.entries(sessionStorage)) {
      scan('sessionStorage:key', key);
      scan('sessionStorage:value', value);
    }

    const indexedDBAvailable =
      typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function';
    const databases = indexedDBAvailable ? await indexedDB.databases() : [];
    for (const database of databases) scan('indexedDB:name', database.name ?? '');

    const cacheStorageAvailable = 'caches' in window && typeof caches.keys === 'function';
    let cacheCount = 0;
    if (cacheStorageAvailable) {
      const cacheNames = await caches.keys();
      cacheCount = cacheNames.length;
      for (const cacheName of cacheNames) {
        scan('cache:name', cacheName);
      }
    }

    const serviceWorkerAvailable =
      'serviceWorker' in navigator &&
      typeof navigator.serviceWorker.getRegistrations === 'function';
    const registrations = serviceWorkerAvailable
      ? await navigator.serviceWorker.getRegistrations()
      : [];
    for (const registration of registrations) {
      scan('serviceWorker:scope', registration.scope);
      for (const worker of [registration.installing, registration.waiting, registration.active]) {
        if (worker) scan('serviceWorker:scriptURL', worker.scriptURL);
      }
    }

    return {
      hits: [...hits],
      overflow: bytesRead > byteLimit,
      indexedDBAvailable,
      databaseCount: databases.length,
      cacheStorageAvailable,
      cacheCount,
      serviceWorkerAvailable,
      serviceWorkerCount: registrations.length,
    };
  }, scanTokens);

  expect(result.overflow, 'persistence scan exceeded its fail-closed byte budget').toBe(false);
  expect(cookies.length, 'browser tests must not leave cookies').toBe(0);
  expect(cookieTokenDetected, 'a synthetic ephemeral marker reached a browser cookie').toBe(false);
  expect(result.indexedDBAvailable, 'Chromium must expose indexedDB.databases').toBe(true);
  expect(result.databaseCount, 'browser tests must not leave IndexedDB databases').toBe(0);
  expect(result.cacheStorageAvailable, 'Chromium must expose Cache Storage').toBe(true);
  expect(result.cacheCount, 'browser tests must not leave Cache Storage entries').toBe(0);
  expect(result.serviceWorkerAvailable, 'Chromium must expose service-worker registrations').toBe(
    true,
  );
  expect(result.serviceWorkerCount, 'browser tests must not leave service workers').toBe(0);
  expect([...urlObservation.hitSurfaces], 'a synthetic marker entered URL history').toEqual([]);
  expect(result.hits, 'a synthetic ephemeral marker reached browser persistence').toEqual([]);
}

/**
 * Workbench pages fill the main area up to the wide content tier (88rem), then stay centred.
 * Asserts no horizontal overflow at the current viewport.
 */
export async function assertWorkbenchWidth(page: Page, selector: string): Promise<void> {
  const layout = await page.locator(selector).evaluate((element) => {
    const main = element.closest('main')!;
    const outer = main.getBoundingClientRect();
    const inner = element.getBoundingClientRect();
    const style = getComputedStyle(main);
    const left = outer.left + parseFloat(style.paddingLeft);
    const right = outer.right - parseFloat(style.paddingRight);
    const wide = 88 * parseFloat(getComputedStyle(document.documentElement).fontSize);
    return {
      width: inner.width,
      expected: Math.min(right - left, wide),
      offCentre: Math.abs(inner.left - left - (right - inner.right)),
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  expect(layout.overflow).toBe(false);
  expect(layout.width).toBeGreaterThanOrEqual(layout.expected - 2);
  expect(layout.width).toBeLessThanOrEqual(layout.expected + 2);
  expect(layout.offCentre).toBeLessThanOrEqual(2);
}
