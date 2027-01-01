import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gachaSnapshot } from '../fixtures/gacha';
import { limitedActivity } from '../fixtures/limitedActivities';
import { loanActivity } from '../fixtures/loans';
import { attendancePage } from '../unit/attendance';
import {
  clickDisclosure,
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { USER_ORIGIN } from './ports';
import {
  assertNoSensitiveBrowserPersistence,
  collectConsoleViolations,
  installURLPersistenceObserver,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';
import { expect, test, type Page } from './test';

const secret = `nbk_${'Q'.repeat(43)}`;
const keyMetadata = {
  display: 'nbk_QQQQ…QQQQ',
  created_at: 1700000000,
  updated_at: 1700000001,
  generation: '1',
};
const model = {
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'legacy',
  model_types: ['chat_completions', 'embeddings'],
  id: '7',
  provider: 'my',
  model: 'model',
  full_name: 'my/model',
  route_strategy: 'ordered',
  silent_retry: false,
  transport_rule: 'passthrough',
  flatten_tool_calls: false,
  revision: '1',
  binding_revision: '1',
  binding_count: '1',
  created_at: 1700000000,
  updated_at: 1700000001,
};
const charityModel = {
  recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
  effective_discount: { source: 'none', percent: 100, next_change_at: null },

  model_types: ['chat_completions', 'embeddings'],
  id: '1',
  provider: 'provider',
  model: 'model',
  full_name: '[公益]provider/model',
  pricing: {
    current_user_price_milli: '1000',
    current_user_prices_milli: null,

    mode: 'per_request',
    user_price_milli: '1000',
    discounted_user_price_milli: '1000',
    user_prices_milli: null,
    discounted_user_prices_milli: null,
  },
  discount: { enabled: false, percent: 100, start_at: 0, end_at: 0 },
  public_description: 'A donated model',
  enabled: true,
  allowed_levels: [1],
  level_allowed: true,
  currently_available: true,
  available_types: ['chat_completions', 'embeddings'],
  available_for_me: true,
  usable_types: ['chat_completions', 'embeddings'],
  availability: 'available',
};
const pagination = (total: number) => ({
  page: '1',
  page_size: 10,
  total_items: String(total),
  total_pages: '1',
});
type State = {
  active?: boolean;
  key: boolean;
  models: boolean;
  charity: boolean;
  posts: number;
  reads: string[];
};
async function mockHome(page: Page, state: State, locale: 'en' | 'zh') {
  const announcement = {
    epoch: `b1e_${'N'.repeat(21)}A`,
    id: `ann_${'N'.repeat(21)}A`,
    revision: '1',
    severity: 'info',
    pinned: false,
    dismissible: false,
    published_at: 1800000000,
    expires_at: null,
    effective_language: locale,
    fallback_from: null,
    title: locale === 'zh' ? '欢迎使用本站' : 'Welcome to the site',
    excerpt:
      locale === 'zh'
        ? '创建密钥后，可在客户端调用模型。'
        : 'Create a key to call models in your client.',
  };
  await page.route(`${USER_ORIGIN}/api/**`, async (route) => {
    const url = new URL(route.request().url());
    state.reads.push(url.pathname + url.search);
    if (url.pathname === '/api/caller-key')
      return route.fulfill({
        json: state.key ? keyMetadata : null,
        headers: { 'X-Nonbiri-CallerKey-Generation': state.key ? '1' : '0' },
      });
    if (url.pathname === '/api/caller-key/regenerate') {
      state.posts++;
      expect(route.request().postDataJSON()).toEqual({ expected_generation: '0' });
      expect(route.request().headers()['idempotency-key']).toBeUndefined();
      state.key = true;
      return route.fulfill({ json: { secret, metadata: keyMetadata } });
    }
    if (url.pathname === '/api/models') {
      expect(url.searchParams.get('page')).toBe('1');
      expect(url.searchParams.get('page_size')).toBe('10');
      return route.fulfill({
        json: {
          data: state.models ? [model] : [],
          next_cursor: null,
          pagination: pagination(Number(state.models)),
        },
      });
    }
    if (url.pathname === '/api/model-preflight') {
      expect(route.request().method()).toBe('GET');
      expect(url.searchParams.get('model')).toBe(model.full_name);
      return route.fulfill({
        json: {
          model: model.full_name,
          scope: 'personal',
          found: true,
          has_caller_key: true,
          feature_enabled: true,
          charity_suspended: false,
          model_enabled: true,
          user_level: 1,
          allowed_levels: [],
          level_allowed: true,
          required_milli: 0,
          balance_sufficient: true,
          currently_available: true,
          availability: 'available',
          model_types: model.model_types,
          usable_types: model.model_types,
          requested_type_supported: true,
        },
      });
    }
    if (url.pathname === '/api/charity/models') {
      if (url.searchParams.get('view') === 'has_usable_model') {
        expect(url.search).toBe('?view=has_usable_model');
        return route.fulfill({ json: { has_usable_model: state.charity } });
      }
      expect(url.searchParams.get('view')).toBe('catalog');
      expect(url.searchParams.get('page_size')).toBe('10');
      expect(url.searchParams.get('allowed_for_me')).toBe('true');
      expect(url.searchParams.get('available_for_me')).toBe('true');
      return route.fulfill({
        json: {
          models: state.charity ? [charityModel] : [],
          pagination: pagination(Number(state.charity)),
          donation_intake: 'open',
          server_now: 1800000000,
        },
      });
    }
    if (url.pathname === '/api/checkin' || url.pathname === '/api/checkin/game')
      return route.fulfill({
        json: state.active
          ? {
              enabled: true,
              mutually_exclusive: true,
              blocked_by_other_checkin: false,
              asset_type: url.pathname.endsWith('/game') ? 'game' : 'general',
              checked_in_today: false,
              balance: '0',
              award_min: '1',
              award_max: '2',
              balance_cap: '0',
            }
          : { enabled: false },
      });
    if (url.pathname === '/api/home/game-summary')
      return route.fulfill({ json: { continue: [], pending_results: [] } });
    if (url.pathname === '/api/attendance/entry')
      return route.fulfill({
        json: {
          enabled: false,
          signable_count: 0,
          first_title: '',
          site_date: '2026-11-03',
          timezone_offset_minutes: 480,
        },
      });
    if (url.pathname === '/api/announcements')
      return route.fulfill({
        json: { data: state.active ? [announcement] : [], next_cursor: null },
      });
    if (url.pathname === '/api/announcements/selected') {
      expect(url.searchParams.get('ids')).toBe(announcement.id);
      const { excerpt, ...detail } = announcement;
      return route.fulfill({ json: { data: [{ ...detail, rendered_body: `<p>${excerpt}</p>` }] } });
    }
    return route.fallback();
  });
}
async function capture(page: Page, name: string, locale: string, metrics: unknown[]) {
  const directory = process.env.NONBIRI_VISUAL_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  for (const width of [1440, 768, 390])
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({
        width,
        height: width === 768 ? 1024 : width === 390 ? 844 : 900,
      });
      await page.evaluate((selected) => {
        document.documentElement.dataset.theme = selected;
        document.documentElement.style.colorScheme = selected;
      }, theme);
      await page.waitForTimeout(250);
      const measure = await page.evaluate(() => ({
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      }));
      expect(measure.scrollWidth).toBeLessThanOrEqual(width);
      metrics.push({ name, locale, theme, ...measure });
      await page.screenshot({
        path: resolve(directory, `${name}-${locale}-${theme}-${width}.png`),
        fullPage: true,
      });
    }
}
test('the home reminder lands on sign-in after late cards unless the reader moved on', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 741 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  await mockHome(page, { key: false, models: false, charity: false, posts: 0, reads: [] }, 'en');
  await page.route(USER_ORIGIN + '/api/attendance/entry', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        signable_count: 1,
        first_title: 'Autumn days',
        site_date: '2026-11-03',
        timezone_offset_minutes: 480,
      },
    }),
  );
  await page.route(USER_ORIGIN + '/api/events', (route) =>
    route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' }),
  );
  await page.route(USER_ORIGIN + '/api/activities', (route) =>
    route.fulfill({ json: loanActivity() }),
  );
  await page.route(USER_ORIGIN + '/api/gacha/entry', (route) =>
    route.fulfill({ json: { enabled: true, entered: true, pools: [] } }),
  );
  let enters = 0;
  const snapshot = gachaSnapshot();
  await page.route(USER_ORIGIN + '/api/gacha/actions', (route) => {
    expect(route.request().postDataJSON().action).toBe('enter');
    enters++;
    return route.fulfill({ json: { snapshot } });
  });
  await page.route(USER_ORIGIN + '/api/gacha/state', (route) => route.fulfill({ json: snapshot }));
  await page.route(USER_ORIGIN + '/api/attendance?*', (route) =>
    route.fulfill({ json: attendancePage() }),
  );
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/attendance'))
      writes.push(request.method());
  });
  const heading = page.getByRole('heading', { name: 'Sign-in activities', exact: true });
  const reminder = page.locator('.home-reminder[href="/activities#attendance"]');
  const visibleHeading = async () => {
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        heading.evaluate(
          (node) =>
            node.getBoundingClientRect().top -
            document.querySelector('.site-header')!.getBoundingClientRect().bottom,
        ),
      )
      .toBeGreaterThanOrEqual(0);
  };
  for (const interrupt of [false, true]) {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      USER_ORIGIN + '/api/limited-activities',
      async (route) => {
        await ready;
        await route.fulfill({ json: [limitedActivity({ visible: true })] });
      },
      { times: 1 },
    );
    await page.goto(USER_ORIGIN);
    await reminder.press('Enter');
    try {
      await visibleHeading();
      if (interrupt) {
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Sign in today' })).toBeFocused();
      }
    } finally {
      release();
    }
    await expect(page.locator('a[href="/activities/picture-book"]')).toBeVisible();
    if (interrupt) {
      await expect(page.getByRole('button', { name: 'Sign in today' })).toBeFocused();
    } else {
      await visibleHeading();
      const collection = page.getByRole('link', { name: 'Open the collection', exact: true });
      await collection.click();
      await expect(page.locator('#gacha-pool-title')).toBeInViewport();
      await page.goBack();
      await expect(page).toHaveURL(USER_ORIGIN + '/activities#attendance');
      await expect(collection).toBeInViewport({ ratio: 1 });
      await expect(heading).not.toBeInViewport();
    }
  }
  expect(enters).toBe(1);
  expect(writes).toEqual([]);
});

test('setup stays in place after completing the final step', async ({ page }) => {
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const session = userSession('user');
  session.user.usage.total_requests = '4';
  for (const path of ['/api/session', '/api/me']) {
    await mockJson(page, { origin: USER_ORIGIN, method: 'GET', path, body: session });
  }
  const state: State = {
    active: true,
    key: true,
    models: true,
    charity: false,
    posts: 0,
    reads: [],
  };
  await mockHome(page, state, 'en');
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'en');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => {} },
    });
  });
  await page.goto(USER_ORIGIN);
  await expect(page.locator('.home-start')).toContainText('2 of 3 complete');
  await expect(
    page.locator('.home-welcome + .home-start + .home-daily + .home-announcements'),
  ).toBeVisible();
  await page.locator('.home-start .home-address-copy button').click();
  await expect(page.getByRole('heading', { name: 'Setup guide complete' })).toBeVisible();
  await expect(
    page.locator('.home-welcome + .home-start--complete + .home-daily + .home-announcements'),
  ).toBeVisible();
  await expect(page.locator('.home-start--complete .home-address-copy button')).toHaveText(
    'Copied',
  );
});
test('home only advertises Whale Haven after the effective switch is confirmed', async ({
  page,
}) => {
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const state: State = {
    active: true,
    key: true,
    models: true,
    charity: false,
    posts: 0,
    reads: [],
  };
  await mockHome(page, state, 'en');
  const gameReads: string[] = [];
  const artwork: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/games')) gameReads.push(path);
    if (path.includes('/assets/whale-haven/')) artwork.push(path);
  });
  const path = '/api/games/whale-haven/availability';
  let mode: 'closed' | 'open' | 'failed' = 'closed';
  await page.route(USER_ORIGIN + path, (route) =>
    route.fulfill(
      mode === 'failed'
        ? { status: 503, json: {} }
        : { json: { enabled: mode === 'open', exchange_enabled: false } },
    ),
  );
  const entry = page.locator('.home-whale-entry');
  for (const setting of ['closed', 'failed', 'open'] as const) {
    mode = setting;
    const statusRead = page.waitForResponse(USER_ORIGIN + path);
    await page.goto(USER_ORIGIN);
    await statusRead;
    await expect(page.locator('.home-announcement-card')).toHaveCount(1);
    if (mode !== 'open') {
      await expect(entry).toHaveCount(0);
      expect(artwork).toEqual([]);
    }
  }
  const daily = await page.locator('.home-daily').boundingBox();
  const announcements = await page.locator('.home-announcements').boundingBox();
  expect(daily).not.toBeNull();
  expect(announcements).not.toBeNull();
  expect(announcements!.x).toBeCloseTo(daily!.x);
  expect(announcements!.width).toBeCloseTo(daily!.width);
  expect(announcements!.y).toBeGreaterThanOrEqual(daily!.y + daily!.height);
  await expect(entry).toBeVisible();
  await expect(entry).toHaveAccessibleName('Whale Haven');
  await expect(entry).toHaveAttribute('href', '/games/whale-haven');
  expect(gameReads).toEqual([path, path, path]);
  expect(artwork).toEqual(['/assets/whale-haven/sprites/whale-home.webp']);
  await entry.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(USER_ORIGIN + '/games/whale-haven');
  mode = 'closed';
  const closeRead = page.waitForResponse(USER_ORIGIN + path);
  await page.goBack();
  await closeRead;
  await expect(page.locator('.home-wallet')).toBeVisible();
  await expect(entry).toHaveCount(0);
});
for (const locale of ['en', 'zh'] as const) {
  test(`model directory keeps the selected API readable across debugging and back ${locale}`, async ({
    page,
  }) => {
    const zh = locale === 'zh';
    await page.addInitScript((language) => localStorage.setItem('nb.lang', language), locale);
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    const state: State = {
      key: true,
      models: true,
      charity: true,
      active: true,
      posts: 0,
      reads: [],
    };
    await mockHome(page, state, locale);
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/debug/session',
      body: { active: false },
    });
    await page.goto(USER_ORIGIN + '/models?page_size=10');
    const preflight = page.getByRole('button', {
      name: zh ? '接入与预检' : 'Connect & preflight',
      exact: true,
    });
    await preflight.click();
    const sheet = page.getByRole('dialog', {
      name: zh ? '接入指引与调用前预检' : 'Client setup & preflight check',
    });
    await expect(sheet.locator('.api-preflight-item').first()).toBeVisible();
    await sheet.locator('.api-client-presets .nb-seg label').filter({ hasText: 'cURL' }).click();
    const example = sheet.locator('.api-model-example');
    await expect(example).toContainText('/v1/chat/completions');
    for (const width of [305, 320]) {
      await withEnlargedView(page, width, 'page', async () => {
        await expectWholeWords(example.locator('.nb-wrapping-select__label'));
        const path = example.locator(':scope > p code');
        await expect(path).toHaveText('/v1/chat/completions');
        await expectWholeWords(path);
        for (const area of [sheet, sheet.locator('.nb-sheet__body'), example]) {
          expect(await area.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
            1,
          );
        }
      });
    }
    if (zh)
      await withEnlargedView(page, 540, 'page', async () => {
        await expectWholeWords(sheet.locator('.nb-sheet__title h2'), '预检');
      });
    const select = example.locator('select');
    await select.selectOption('embeddings');
    await expect(example).toContainText('/v1/embeddings');
    const open = sheet.getByRole('link', { name: zh ? '打开请求调试' : 'Open request debugging' });
    await expect(open).toHaveAttribute('href', /model_type=embeddings/);
    await open.click();
    await expect(page).toHaveURL(/\/debug.*model_type=embeddings/);
    const command = page.locator('main .api-model-example');
    await expect(command.locator('select')).toHaveValue('embeddings');
    await expect(command).toContainText('/v1/embeddings');
    const back = page.getByRole('button', {
      name: zh ? '返回接入页' : 'Back to setup',
      exact: true,
    });
    await withEnlargedView(page, 305, 'page', async () => {
      const controls = page.locator('main form .nb-actions').filter({ has: back });
      await expectControlsInFrame(controls.locator('button,a'), '.nb-fold');
      await expectWholeWords(controls.locator('button,a'));
      await expectWholeWords(command.locator('.nb-wrapping-select__label'));
      await expect(command.locator('select')).toHaveValue('embeddings');
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1);
    });
    if (zh) await back.click();
    else await page.goBack();
    await expect(select).toHaveValue('embeddings');
    await expect(example).toContainText('/v1/embeddings');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(preflight).toBeFocused();

    const search = page.locator('.models-workspace input[type="search"]').first();
    await search.fill('my');
    await search.press('Enter');
    await expect(page).toHaveURL(/[?&]q=my(&|$)/);
    await preflight.click();
    await expect(sheet.locator('.api-preflight-item').first()).toBeVisible();
    await page.goBack();
    await expect(search).toHaveValue('');
    await expect(sheet).toHaveCount(0);
    await page.goForward();
    await expect(search).toHaveValue('my');
    await expect(sheet).toHaveCount(0);
    expect(state.posts).toBe(0);
  });

  test(`home checklist and client instructions follow real state ${locale}`, async ({
    context,
    page,
  }) => {
    const guard = collectConsoleViolations(page);
    await installURLPersistenceObserver(context, [secret]);
    await page.addInitScript((language) => {
      localStorage.setItem('nb.lang', language);
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            if ((window as unknown as { failCopy: boolean }).failCopy)
              throw new Error('Clipboard unavailable');
            (window as unknown as { copied: string }).copied = value;
          },
        },
      });
      document.execCommand = () => false;
    }, locale);
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    const state: State = { key: false, models: false, charity: false, posts: 0, reads: [] };
    await mockHome(page, state, locale);
    const metrics: unknown[] = [];
    const progress = (count: number) =>
      locale === 'zh' ? `已完成 ${count} / 3` : `${count} of 3 complete`;
    const started = locale === 'zh' ? '开始使用' : 'Get started';
    const completed = locale === 'zh' ? '已走完接入指引' : 'Setup guide complete';
    await page.goto(USER_ORIGIN);
    await expect(page.getByRole('heading', { name: started })).toBeVisible();
    await expect(page.getByText(progress(0), { exact: true })).toBeVisible();
    await expect
      .poll(() => state.reads.filter((path) => path.startsWith('/api/models?')).length)
      .toBeGreaterThan(0);
    expect(
      state.reads
        .filter((path) => path.startsWith('/api/models?'))
        .every((path) => path.includes('page=1') && path.includes('page_size=10')),
    ).toBe(true);
    await expect
      .poll(() => state.reads.filter((path) => path.startsWith('/api/charity/models')))
      .toEqual(['/api/charity/models?view=has_usable_model']);
    await capture(page, 'home-new', locale, metrics);
    await withEnlargedView(page, 305, 'page', async () => {
      const checklist = page.locator('.home-checklist a.nb-btn');
      await expectWholeWords(checklist, '[A-Za-z]{3,}|接入我的服务|查看填写方法');
      await expectWholeWords(page.locator('.home-announcements__archive'));
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBeLessThanOrEqual(1);
    });
    await page.evaluate(() => {
      (window as unknown as { failCopy: boolean }).failCopy = true;
    });
    await page
      .getByRole('button', { name: locale === 'zh' ? '复制API 地址' : 'Copy API address' })
      .click();
    await expect(
      page.getByRole('status').filter({ hasText: locale === 'zh' ? '复制失败' : 'Copy failed' }),
    ).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('nb.onboarding.1.client'))).toBeNull();

    state.active = true;
    await page.reload();
    await expect(
      page.getByRole('heading', { name: locale === 'zh' ? '欢迎使用本站' : 'Welcome to the site' }),
    ).toBeVisible();
    await capture(page, 'home-active', locale, metrics);
    await withEnlargedView(page, 320, 'page', async () => {
      await expectWholeWords(
        page.locator('.home-announcement-meta time'),
        '\\d+:\\d{2}(?:\\s*[AP]M)?',
      );
    });

    state.key = true;
    await page.reload();
    await expect(page.getByText(progress(1), { exact: true })).toBeVisible();
    await capture(page, 'home-key-no-model', locale, metrics);
    await withEnlargedView(page, 568, 'page', async () => {
      await page.setViewportSize({ width: 568, height: 320 });
      await page
        .getByRole('link', { name: locale === 'zh' ? '查看填写方法' : 'See client instructions' })
        .press('Enter');
      await expect(page).toHaveURL(`${USER_ORIGIN}/keys#client`);
      const instructions = page.locator('#client');
      await expect(instructions).toContainText(`${USER_ORIGIN}/v1`);
      await expect(instructions.locator('.nb-panel__head p')).toBeInViewport({ ratio: 0.99 });
      await expect(instructions).toBeFocused();
    });
    expect(await page.evaluate(() => localStorage.getItem('nb.onboarding.1.client'))).toBe('1');
    await withEnlargedView(page, 320, 'page', async () => {
      const address = page.locator('#client .home-address-copy');
      const value = address.locator('code');
      const copy = address.getByRole('button', {
        name: locale === 'zh' ? '复制API 地址' : 'Copy API address',
      });
      await copy.click();
      await expect(copy).toHaveText(locale === 'zh' ? '已复制' : 'Copied');
      await expect(value).toHaveText(`${USER_ORIGIN}/v1`);
      await expectControlsInFrame(address.locator('button, code'), '.home-address-copy');
      expect((await value.boundingBox())!.width).toBeGreaterThan(
        (await address.boundingBox())!.width * 0.8,
      );
      expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(
        `${USER_ORIGIN}/v1`,
      );
    });
    await capture(page, 'api-existing', locale, metrics);
    const picker = page.getByRole('button', {
      name: locale === 'zh' ? '选择模型' : 'Choose a model',
    });
    await withEnlargedView(page, 768, 'page', async () => {
      await expectSingleLineActions(picker);
      await expectSingleLineActions(page.locator('.api-key-summary > button'));
    });
    await withEnlargedView(page, 320, 'page', async () => {
      const times = page.locator('.api-key-facts time');
      await expect(times).toHaveCount(2);
      await expectWholeWords(times, '\\d+年\\d+月\\d+日|\\d+:\\d{2}(?:\\s*[AP]M)?');
    });
    const readCount = state.reads.length;
    await picker.click();
    const dialog = page.getByRole('dialog');
    const refreshNames = dialog.getByRole('button', {
      name: locale === 'zh' ? '刷新' : 'Refresh',
      exact: true,
    });
    await expect(refreshNames).toBeEnabled();
    state.models = true;
    state.charity = true;
    await refreshNames.click();
    await expect(
      dialog.getByRole('button', {
        name: locale === 'zh' ? '复制[公益]provider/model' : 'Copy [公益]provider/model',
      }),
    ).toBeVisible();
    expect(state.reads.slice(readCount).some((path) => path.startsWith('/api/models?'))).toBe(
      false,
    );
    await dialog.getByRole('tab', { name: locale === 'zh' ? '我的模型' : 'My models' }).click();
    await refreshNames.click();
    const nameButton = dialog.getByRole('button', {
      name: locale === 'zh' ? '复制my/model' : 'Copy my/model',
    });
    await nameButton.click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { copied: string }).copied))
      .toBe('my/model');
    expect(
      state.reads.slice(readCount).some((path) => path.includes('connection_state=available')),
    ).toBe(true);
    expect(
      state.reads.slice(readCount).some((path) => path.includes('available_for_me=true')),
    ).toBe(true);
    await capture(page, 'api-model-names', locale, metrics);
    await withEnlargedView(page, 320, 'page', async () => {
      await expectWholeWords(dialog.locator('.api-model-option'));
      await expectControlsInFrame(
        dialog.locator('.api-model-browser button:visible'),
        '.nb-sheet__body',
      );
    });
    const copyTarget = await nameButton.boundingBox();
    expect(copyTarget?.height).toBeGreaterThanOrEqual(44);
    expect(copyTarget?.width).toBeGreaterThanOrEqual(44);
    await dialog
      .getByRole('button', { name: locale === 'zh' ? '选用 my/model' : 'Choose my/model' })
      .getByText('my/model', { exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: locale === 'zh' ? '更换模型' : 'Change model' }),
    ).toBeFocused();
    const preflightReads = () =>
      state.reads.slice(readCount).filter((path) => path.startsWith('/api/model-preflight?'));
    expect(preflightReads()).toHaveLength(0);
    await clickDisclosure(
      page.getByText(locale === 'zh' ? '支持的接口' : 'Supported APIs', { exact: true }),
    );
    await expect(page.getByText('/v1/embeddings', { exact: true })).toBeVisible();
    const checks = page.getByRole('region', {
      name: locale === 'zh' ? '调用前检查' : 'Before you call',
    });
    await expect(checks).toContainText(
      locale === 'zh' ? '有可用的服务密钥' : 'A provider key is available',
    );
    expect(preflightReads()).toHaveLength(1);
    await checks
      .getByRole('button', { name: locale === 'zh' ? '重新预检' : 'Check again' })
      .click();
    await expect.poll(() => preflightReads().length).toBe(2);
    await expect(checks).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByText('GET /v1/models', { exact: false })).toBeVisible();
    await clickDisclosure(
      page.getByText(locale === 'zh' ? '检查 API 接入' : 'Check API access', { exact: true }),
    );
    const check = page.locator('.api-access-check');
    await expect(check).toContainText('$NONBIRI_KEY');
    await expect(check).toContainText(`${USER_ORIGIN}/v1/models`);
    await expect(check).not.toContainText('my/model');
    await expect(check).not.toContainText(secret);
    await capture(page, 'api-curl', locale, metrics);
    await clickDisclosure(
      page.getByText(
        locale === 'zh'
          ? '用脚本批量导入密钥和模型（进阶）'
          : 'Import keys and models with scripts (advanced)',
        { exact: true },
      ),
    );
    await expect(page.locator('.personal-automation-guide details')).toHaveAttribute('open', '');
    await capture(page, 'api-automation', locale, metrics);
    await withEnlargedView(page, 320, 'page', async () => {
      const usage = page.locator('.api-model-example');
      const type = usage.getByRole('combobox');
      await expectWholeWords(usage.locator('.nb-wrapping-select__label'));
      await type.selectOption('embeddings');
      await expect(usage).toContainText('/v1/embeddings');
      await type.press('ArrowUp');
      await expect(usage).toContainText('/v1/chat/completions');

      const snippets = page.locator('.personal-automation-guide .core-copy-value');
      await expect(snippets.first()).toBeVisible();
      expect(
        await snippets.evaluateAll((items) =>
          items.every((item) => {
            const code = item.querySelector('code')!.getBoundingClientRect();
            return code.width >= item.getBoundingClientRect().width - 1;
          }),
        ),
      ).toBe(true);
      const presets = page.locator('.api-client-presets');
      await presets.locator('.nb-seg label').last().click();
      const badges = presets.locator('.nb-badge');
      await expect(badges).toHaveCount(2);
      await expectWholeWords(badges);
      await expectControlsInFrame(badges, '.api-client-preset-card');
      await expectControlsInFrame(
        page.locator('.api-client-row .nb-fold__body > a.nb-btn'),
        '.nb-fold__body',
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        321,
      );
    });

    state.models = true;
    await page.goto(USER_ORIGIN);
    await expect(page.getByRole('heading', { name: completed })).toBeVisible();
    await expect(page.locator('.home-checklist')).toBeVisible();
    await capture(page, 'home-complete', locale, metrics);
    state.models = false;
    state.charity = true;
    await page.reload();
    await expect(page.getByRole('heading', { name: completed })).toBeVisible();
    await page
      .getByRole('button', { name: locale === 'zh' ? '隐藏' : 'Hide', exact: true })
      .click();
    await expect(page.locator('.home-start')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('nb.onboarding.1.hidden'))).toBe('1');
    await page.reload();
    await expect(
      page.getByRole('heading', { name: locale === 'zh' ? '我的钱包' : 'My wallet' }),
    ).toBeVisible();
    await expect(page.locator('.home-start')).toHaveCount(0);
    await capture(page, 'home-hidden', locale, metrics);
    await page
      .getByRole('button', {
        name: locale === 'zh' ? '显示接入指引' : 'Show setup guide',
        exact: true,
      })
      .click();
    await expect(page.getByRole('heading', { name: completed })).toBeVisible();
    await expect(page.getByRole('heading', { name: completed })).toBeFocused();
    expect(await page.evaluate(() => localStorage.getItem('nb.onboarding.1.hidden'))).toBeNull();

    state.key = false;
    await page.goto(`${USER_ORIGIN}/keys`);
    await expect(
      page.getByRole('button', { name: locale === 'zh' ? '创建密钥' : 'Create key', exact: true }),
    ).toBeEnabled();
    await capture(page, 'api-no-key', locale, metrics);
    await page
      .getByRole('button', { name: locale === 'zh' ? '创建密钥' : 'Create key', exact: true })
      .click();
    await expect(page.locator('.core-secret-value')).toHaveText(secret);
    expect(state.posts).toBe(1);
    await capture(page, 'api-one-time', locale, metrics);
    await assertNoSensitiveBrowserPersistence(page, [secret]);
    await page
      .getByRole('button', { name: locale === 'zh' ? '我已保存' : 'I have saved it', exact: true })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: locale === 'zh' ? '我已保存' : 'I have saved it' })
      .click();
    await expect(page.locator('.core-secret-value')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.core-secret-value')).toHaveCount(0);
    await assertNoSensitiveBrowserPersistence(page, [secret]);
    if (process.env.NONBIRI_VISUAL_DIR)
      await writeFile(
        resolve(process.env.NONBIRI_VISUAL_DIR, `metrics-${locale}.json`),
        JSON.stringify(metrics, null, 2),
      );
    guard.assertNone();
  });
}
for (const locale of ['en', 'zh'] as const) {
  test(`the client instructions link leads to the address on first load ${locale}`, async ({
    page,
  }) => {
    await page.addInitScript((value) => localStorage.setItem('nb.lang', value), locale);
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    await mockHome(
      page,
      { key: false, models: false, charity: false, posts: 0, reads: [] },
      locale,
    );
    await page.goto(`${USER_ORIGIN}/keys#client`);
    await expect(page.locator('#client')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(
      page.getByRole('button', {
        name: locale === 'zh' ? '复制API 地址' : 'Copy API address',
      }),
    ).toBeFocused();
  });

  test(`logged-out home stays public ${locale}`, async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (message) => {
      if (
        (message.type() === 'error' || message.type() === 'warning') &&
        message.text() !==
          'Failed to load resource: the server responded with a status of 401 (Unauthorized)'
      )
        violations.push(message.type());
    });
    page.on('pageerror', () => violations.push('pageerror'));
    const guard = { assertNone: () => expect(violations).toEqual([]) };
    await page.addInitScript((language) => localStorage.setItem('nb.lang', language), locale);
    const name = locale === 'zh' ? '图书馆的公益服务 试用区' : 'Library tools';
    await mockPublicConfig(page, 'user', { site_name: name });
    await mockRoleSession(page, 'user', 'anonymous');
    const privateReads: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (/^\/api\/(me|caller-key|models|charity|checkin|home|announcements|games)/.test(path))
        privateReads.push(path);
    });
    await page.goto(USER_ORIGIN);
    await expect(page.getByRole('heading', { name: 'NonbiriAPI', exact: true })).toBeVisible();
    await expect(
      page.getByRole('link', {
        name: locale === 'zh' ? '使用 Discord 登录' : 'Sign in with Discord',
      }),
    ).toBeVisible();
    await expect(page.locator('.home-intro-points > div')).toHaveCount(3);
    for (const width of [305, 320, 920]) {
      await withEnlargedView(page, width, 'both', async () => {
        const panel = page.locator('.home-intro');
        const controls = panel.locator('h1, h2, .home-intro-site, .nb-btn');
        await expectWholeWords(controls, '[A-Za-z]{2,}|公益|模型|统一|调用|地址|游戏|活动|登录');
        await expectWholeWords(
          panel.locator('p'),
          '[A-Za-z]{3,}|大家|密钥|捐赠|公益|价格|条件|签到|领奖|收藏册|溢出港|夜班',
        );
        await expectControlsInFrame(controls, '.home-intro');
        await expectControlsInFrame(panel.locator('p'), '.home-intro');
        await expect(panel.locator('h2').nth(1)).toHaveText(
          locale === 'zh' ? '统一调用地址' : 'One API address',
        );
        await expect(panel.locator('a')).toHaveAttribute('href', '/api/auth/discord/start');
      });
    }
    await withEnlargedView(page, 320, 'text', async () => {
      const login = page.locator('.home-intro > .nb-btn');
      await expectWholeWords(login, '[A-Za-z]{3,}|登录');
      await expect(login).toHaveAttribute('href', '/api/auth/discord/start');
    });
    const metrics: unknown[] = [];
    await capture(page, 'home-logged-out', locale, metrics);
    const brand = page.getByRole('link', { name, exact: true });
    const intro = page.locator('.home-intro-site');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(brand).toBeVisible();
    await expect(intro).toHaveText(name);
    await expect(intro).toBeInViewport();
    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(brand.locator('.nb-brand__name')).toBeVisible();
    await expect(intro).toBeHidden();
    expect(privateReads).toEqual([]);
    if (process.env.NONBIRI_VISUAL_DIR)
      await writeFile(
        resolve(process.env.NONBIRI_VISUAL_DIR, `metrics-anonymous-${locale}.json`),
        JSON.stringify(metrics, null, 2),
      );
    guard.assertNone();
  });
}
