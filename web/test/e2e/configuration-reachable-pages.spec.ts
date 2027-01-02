import {
  clickDisclosure,
  expectStableDisclosure,
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { credentialGrant, endpointScope } from '../fixtures/resourceScopes';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { numberedResponse } from './numbered-fixtures';
import { mockConnectionResources } from './connection-fixtures';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertNoSensitiveBrowserPersistence,
  assertWorkbenchWidth,
  assertResponsiveOperationTables,
  collectConsoleViolations,
  useNarrowReducedMotion as configureNarrowReducedMotion,
  installURLPersistenceObserver,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
  tabTo,
} from './support';
import { expectCharityModelSettings } from './charity-model-settings';
import { expect, test } from './test';

const backendCatalogCore = JSON.parse(
  readFileSync(new URL('../fixtures/site-config-catalog-core.json', import.meta.url), 'utf8'),
) as { data: Array<Record<string, unknown>> };

const EPHEMERAL_MARKER = 'configuration-browser-ephemeral-marker';
const SOURCE_KEY = `dsg_${'A'.repeat(43)}`;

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

const user = {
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
  balance: '1000',
  game_balance: '0',
  donation_credit: '2000',
  effective_level: 2,
  level_display_name: 'Lv2',
  game_profile_public: false,
  charity_profile_public: false,
  automatic_restrictions: [],
  created_at: 1_700_000_000,
  updated_at: 1_700_000_001,
  usage: {
    total_requests: '1',
    total_uncached_input_tokens: '2',
    total_cache_write_input_tokens: '0',
    total_cache_read_input_tokens: '0',
    total_output_tokens: '3',
    total_prompt_tokens: '2',
    total_completion_tokens: '3',
    total_unknown_usage_requests: '0',
  },
};

const pendingKey = {
  id: '6',
  binding_count: '0',
  idle: true,
  endpoint_key_id: '2',
  display_head: 'sk-a',
  display_tail: 'tail',
  safe_source: {
    kind: 'custom',
    base_url: 'https://upstream.test/v1',
    connector_type: 'openai-compatible',
  },
  physical_enabled: true,
  charity_state: 'pending',
  limits: { price: '1', calls: '20', tokens: '1000' },
  usage: {
    price_used: '0.01',
    price_inflight: '0',
    calls_used: '1',
    calls_inflight: '0',
    tokens_used: '10',
    tokens_inflight: '0',
  },
  token_reserve: 32,
  authorized_expires_at: null,
  expires_at: null,
  failure_disable_threshold: '10',
  smart_backoff: null,
  streak: { generation: '1', count: '0', failure_disabled: false },
  ended_reason: null,
  safe_note: 'Fixture safe note',
};

const pendingAdminDonation = {
  id: '9',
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
  description: 'Fixture donation',
  review_result: null,
  keys: [pendingKey],
  owner: { user_id: '1', discord_id: '123456789', display_name: 'Fixture donor' },
  reviewer: null,
  created_at: 1,
  updated_at: 2,
};

const pendingStewardDonation = {
  ...pendingAdminDonation,
  owner: { user_id: '1', discord_id: '123456789', display_name: 'Fixture donor' },
};

const currentCharityModel = {
  recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
  effective_discount: { source: 'none', percent: 100, next_change_at: null },
  server_now: 1800000000,

  model_types: ['chat_completions', 'embeddings'],
  route_strategy: 'expiry_weighted',
  id: '7',
  provider: 'provider',
  model: 'charity-model',
  full_name: '[公益]provider/charity-model',
  enabled: true,
  allowed_levels: [1, 2, 3, 4, 5],
  public_description: '',
  token_reserve_credits: null,
  pricing: { mode: 'per_request', user_price: '0', donor_reward: '0' },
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

function managedDonationPageItem(donation: Record<string, unknown>): Record<string, unknown> {
  const keys = Array.isArray(donation.keys)
    ? donation.keys.filter(
        (key): key is Record<string, unknown> =>
          key !== null && typeof key === 'object' && !Array.isArray(key),
      )
    : [];
  const stateCounts = Object.fromEntries(DONATION_STATES.map((state) => [state, '0'])) as Record<
    string,
    string
  >;
  const sources: Record<string, unknown>[] = [];
  for (const key of keys) {
    const state = key.charity_state;
    if (typeof state === 'string' && Object.hasOwn(stateCounts, state)) {
      stateCounts[state] = String(Number(stateCounts[state]) + 1);
    }
    const source = key.safe_source;
    if (
      source !== null &&
      typeof source === 'object' &&
      !Array.isArray(source) &&
      !sources.some((entry) => JSON.stringify(entry) === JSON.stringify(source))
    ) {
      sources.push(source as Record<string, unknown>);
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

function managedKeyPageItem(
  donation: Record<string, unknown>,
  key: Record<string, unknown>,
): Record<string, unknown> {
  return {
    max_concurrency: 0,
    max_rpm: 0,
    ...key,
    donation_id: donation.id,
    key_id: key.id,
    donation_revision: donation.revision,
    rule_count: '0',
    rules: [],
    handling: donation.handling,
  };
}

function catalogEntry(key: string, options: Record<string, unknown> = {}) {
  return {
    key,
    group: 'identity',
    type: 'integer',
    title: {
      zh: `${key} 中文`,
      en:
        key === 'site_timezone_offset_minutes'
          ? 'Site timezone offset'
          : 'Default Anthropic max output tokens',
    },
    description: { zh: '配置用途', en: 'Configuration purpose' },
    unit: { zh: '分钟', en: 'minutes' },
    nullable: false,
    null_writable: false,
    raw_default: 0,
    effective_fallback: 0,
    minimum: -720,
    maximum: 840,
    step: 1,
    allowed_values: [],
    zero_semantics: { zh: '零语义', en: 'Zero semantics' },
    null_semantics: { zh: '空语义', en: 'Null semantics' },
    empty_semantics: { zh: '空字符串语义', en: 'Empty semantics' },
    independent_gates: [],
    write_endpoint: `/admin/api/site-config/${key}`,
    ...options,
  };
}

async function prepare(
  context: Parameters<typeof installURLPersistenceObserver>[0],
  page: Parameters<typeof collectConsoleViolations>[0],
  station: 'admin' | 'user',
  role: 'admin' | 'user' | 'level6',
  locale: 'en' | 'zh',
  theme: 'light' | 'dark',
) {
  const consoleGuard = collectConsoleViolations(page);
  await installURLPersistenceObserver(context, [EPHEMERAL_MARKER]);
  await configureNarrowReducedMotion(page);
  await page.addInitScript(
    ({ language, selectedTheme }) => {
      localStorage.setItem('nb.lang', language);
      localStorage.setItem('nb.theme', selectedTheme);
    },
    { language: locale, selectedTheme: theme },
  );
  await mockPublicConfig(page, station);
  await mockRoleSession(page, station, role);
  if (station === 'admin') {
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/maintenance',
      body: { enabled: false, revision: '1' },
    });
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/legal-holds?page=1&page_size=20',
      body: numberedResponse([], '1', 20),
    });
  }
  return consoleGuard;
}

async function assertResponsiveAndClean(
  page: Parameters<typeof collectConsoleViolations>[0],
  consoleGuard: ReturnType<typeof collectConsoleViolations>,
) {
  await assertResponsiveOperationTables(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await assertNoSensitiveBrowserPersistence(page, [EPHEMERAL_MARKER]);
  consoleGuard.assertNone();
}

test('reachable user home keeps level state but removes the implementation hint', async ({
  context,
  page,
}) => {
  const guard = await prepare(context, page, 'user', 'user', 'en', 'dark');
  for (const path of ['/api/session', '/api/me']) {
    await mockJson(page, { origin: USER_ORIGIN, method: 'GET', path, body: { user } });
  }
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/checkin',
    body: { enabled: false },
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/checkin/game',
    body: { enabled: false },
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/home/game-summary',
    body: { continue: [], pending_results: [] },
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/announcements?limit=100',
    body: { data: [], next_cursor: null },
  });

  await page.route(`${USER_ORIGIN}/api/caller-key`, (route) =>
    route.fulfill({ json: null, headers: { 'X-Nonbiri-CallerKey-Generation': '0' } }),
  );
  await page.route(`${USER_ORIGIN}/api/models?**`, (route) =>
    route.fulfill({
      json: {
        data: [],
        next_cursor: null,
        pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
      },
    }),
  );
  await page.route(`${USER_ORIGIN}/api/charity/models?**`, (route) =>
    route.fulfill({
      json: {
        models: [],
        pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        donation_intake: 'closed',
        server_now: 1800000000,
      },
    }),
  );
  await page.goto(`${USER_ORIGIN}/`);
  await expect(page.getByText('Level', { exact: true })).toBeVisible();
  await expect(page.getByText('Lv2', { exact: true })).toBeVisible();
  await expect(page.getByText(/This page computes nothing/i)).toHaveCount(0);
  for (const width of [320, 390, 1440, 1935]) {
    await page.setViewportSize({ width, height: 1000 });
    await assertWorkbenchWidth(page, '.core-page');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const endpointLink = page.getByRole('link', { name: 'Add my service', exact: true });
  await tabTo(page, endpointLink);
  await expect(endpointLink).toBeFocused();
  await assertResponsiveAndClean(page, guard);
});

test('reachable user charity shows the neutral upstream warning without the status-guide card', async ({
  context,
  page,
}) => {
  const guard = await prepare(context, page, 'user', 'user', 'zh', 'light');
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/charity/models',
    body: {
      state: 'no_models',
      models: [],
      donation_intake: 'closed',
      server_now: 1_788_100_000,
    },
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/charity/models?view=catalog&page=1&page_size=20&allowed_for_me=true&currently_available=true',
    body: {
      models: [],
      pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
      donation_intake: 'closed',
      server_now: 1_788_100_000,
    },
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/donations?view=current&page=1&page_size=20',
    body: numberedResponse([], '1', 20),
  });
  for (const query of ['current&review_status=mixed', 'history', 'hidden', 'all']) {
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/donations?view=' + query + '&page=1&page_size=20',
      body: numberedResponse([], '1', 20),
    });
  }

  await page.goto(`${USER_ORIGIN}/charity`);
  await page.locator('.nb-fold > summary').filter({ hasText: '使用前请了解' }).click();
  await expect(
    page.locator('.nb-fold > summary').filter({ hasText: '使用前请了解' }),
  ).toBeVisible();
  await expect(page.getByRole('note')).toContainText('第三方 AI 服务');
  await expect(page.getByRole('note')).toContainText('账户日志可能看到完整请求内容');
  await expect(page.getByText('调用状态说明')).toHaveCount(0);
  await expect(page.getByText('没有匹配的公益模型')).toBeVisible();
  await page.getByRole('tab', { name: '我的捐赠', exact: true }).click();
  const owner = page.locator('.economy-owner-pages');
  await expect(owner.getByRole('heading', { name: '暂无当前捐赠', exact: true })).toBeVisible();
  const status = owner.getByRole('combobox', { name: '审核状态', exact: true });
  await status.selectOption('mixed');
  const noMatches = owner.getByRole('heading', { name: '没有匹配的捐赠', exact: true });
  await expect(noMatches).toBeVisible();
  await expect(owner.getByText('暂无当前捐赠')).toHaveCount(0);
  const visible = owner
    .locator('.nb-wrapping-select__label')
    .filter({ hasText: '审核已完成 · 混合结果' });
  await expect(visible).toBeVisible();
  await withEnlargedView(page, 320, 'page', async () => {
    await expect(visible).toHaveText(await status.locator('option:checked').innerText());
    await expectWholeWords(visible, '审核已完成|混合结果');
    await expectWholeWords(noMatches, '没有|匹配|捐赠');
    await expectControlsInFrame(status, '.nb-filter');
    expect(
      await visible.evaluate(
        (node) =>
          node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1,
      ),
    ).toBe(true);
  });
  await owner.getByRole('button', { name: '重置', exact: true }).click();
  await expect(status).toHaveValue('');
  await expect(owner.getByRole('heading', { name: '暂无当前捐赠', exact: true })).toBeVisible();
  for (const [tab, title] of [
    ['历史', '历史中暂无捐赠'],
    ['已收起', '暂无已收起的捐赠'],
    ['全部', '暂无捐赠记录'],
  ]) {
    await owner.getByRole('tab', { name: tab, exact: true }).click();
    await expect(owner.getByRole('heading', { name: title, exact: true })).toBeVisible();
    if (tab !== '全部') {
      const name = tab === '历史' ? '收起匹配的历史记录' : '恢复匹配的历史记录';
      const action = owner.getByRole('button', { name, exact: true });
      await expect(action).toBeDisabled();
      await expectSingleLineActions(action);
      await withEnlargedView(page, 320, 'page', async () => {
        await expectWholeWords(action, '收起|恢复|匹配|历史|记录');
        await expectControlsInFrame(action, '.economy-status-stack');
      });
    }
  }
  await owner.getByRole('tab', { name: '全部', exact: true }).press('ArrowLeft');
  const hidden = owner.getByRole('tab', { name: '已收起', exact: true });
  await expect(hidden).toBeFocused();
  await expect(hidden).toHaveAttribute('aria-selected', 'true');
  await expect(owner.getByRole('heading', { name: '暂无已收起的捐赠' })).toBeVisible();
  await assertResponsiveAndClean(page, guard);
});

test('reachable user endpoint keys expose the owner-only upstream prompt storage policy controls', async ({
  context,
  page,
}) => {
  const guard = await prepare(context, page, 'user', 'user', 'en', 'dark');
  const endpoint = {
    ...endpointScope,
    id: '1',
    connection_id: '1',
    native_services: ['chat_completions', 'responses'],
    connector_type: 'openai-compatible',
    base_url: 'https://upstream.test/v1',
    origin: { kind: 'custom' },
    note: 'primary',
    enabled: true,
    revision: '1',
    key_count: '1',
    created_at: 1_700_000_000,
    updated_at: 1_700_000_001,
  };
  await mockConnectionResources(page, () => [endpoint]);
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/endpoints/1',
    body: endpoint,
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/endpoints/1/keys?page=1&page_size=20',
    body: {
      ...numberedResponse(
        [
          {
            ...credentialGrant,
            id: '2',
            endpoint_id: '1',
            display_head: 'sk-a',
            display_tail: 'tail',
            note: 'key note',
            enabled: true,
            force_store_false: true,
            suspension_state: 'none',
            revision: '1',
            created_at: 1_700_000_000,
            updated_at: 1_700_000_001,
          },
        ],
        '1',
        20,
      ),
    },
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/endpoints/1/keys/2/models?page=1&page_size=20&source=automatic',
    body: {
      evidence: {
        state: 'unknown',
        revision: '1',
        result: null,
        safe_class: 'none',
        observed_at: null,
        count: null,
      },
      automatic_entries: [],
      manual_entries: [],
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
    },
  });

  await page.goto(`${USER_ORIGIN}/endpoints`);
  await expect(page.getByRole('heading', { name: 'My services', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Browser connection', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Browser connection', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'primary', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'More actions · key note', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit note and limits', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Edit note and limits', exact: true });
  await expect(editor.getByText('Ask the provider not to store chats')).toBeVisible();
  await editor.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'More actions · key note', exact: true }).click();
  await expect(
    page.getByRole('menuitem', { name: 'Stop asking the provider not to store chats' }),
  ).toBeVisible();
  await assertResponsiveAndClean(page, guard);
});

test('reachable admin settings consumes the bilingual catalog and rejects a 345-minute offset locally', async ({
  context,
  page,
}) => {
  const guard = await prepare(context, page, 'admin', 'admin', 'en', 'dark');
  const anthropic = catalogEntry('anthropic_default_max_tokens', {
    type: 'integer',
    nullable: true,
    null_writable: true,
    raw_default: null,
    effective_fallback: 65_536,
    minimum: 1,
    maximum: 2_147_483_647,
    step: 1,
    unit: { zh: 'Token', en: 'tokens' },
  });
  const amount = catalogEntry('credits_cap', {
    type: 'amount',
    title: { zh: '签到积分门槛', en: 'Check-in credit threshold' },
    unit: { zh: '积分', en: 'credits' },
    raw_default: '0',
    effective_fallback: '0',
    minimum: '0',
    maximum: '9000000000000',
    step: '0.001',
  });
  const seconds = catalogEntry('rpm_ban_duration_seconds', {
    title: { zh: 'RPM 封禁时长', en: 'RPM auto-ban duration' },
    unit: { zh: '秒', en: 'seconds' },
    raw_default: 3_661,
    effective_fallback: 3_661,
    minimum: 1,
    maximum: 86_400,
    step: 1,
  });
  const timezone = catalogEntry('site_timezone_offset_minutes', {
    type: 'integer',
    nullable: true,
    raw_default: null,
    effective_fallback: null,
    step: 30,
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/site-config',
    body: {
      revision: '1',
      values: {
        anthropic_default_max_tokens: null,
        credits_cap: '9000000000000',
        rpm_ban_duration_seconds: 3_661,
        site_name: 'Fixture Site',
        site_timezone_offset_minutes: null,
      },
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/site-config/catalog',
    body: {
      data: [anthropic, amount, seconds, backendCatalogCore.data[0], timezone],
    },
  });
  await page.goto(`${ADMIN_ORIGIN}/settings`);
  await page.getByRole('searchbox').fill('default');
  await page.getByRole('searchbox').press('Enter');
  await expect(page.getByLabel('Default Anthropic max output tokens')).toBeVisible();
  await page.getByRole('searchbox').fill('Site timezone offset');
  await page.getByRole('searchbox').press('Enter');
  const timezoneInput = page.getByLabel('Site timezone offset');
  await timezoneInput.fill('345');
  const timezoneForm = page.locator('.nb-setting').filter({ has: timezoneInput });
  await expect(timezoneForm.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save all changes' })).toBeDisabled();
  await expectStableDisclosure(timezoneForm.locator('summary'));
  await expect(timezoneInput).toHaveValue('345');
  await timezoneForm.locator('summary').click();
  await expect(page.getByText(/Allowed range -720–840 · step 30/)).toBeVisible();
  await page.getByRole('searchbox').fill('');
  await page.getByRole('searchbox').press('Enter');
  await page
    .locator('.nb-setting')
    .filter({ has: page.getByLabel('RPM auto-ban duration') })
    .locator('summary')
    .click();
  await expect(page.getByText('Equivalent to 1h 1m 1s')).toBeVisible();
  await expect(page.getByLabel('Check-in credit threshold')).toHaveValue('9000000000000');
  for (const width of [900, 1280, 1920]) {
    await page.setViewportSize({ width, height: 1080 });
    await assertResponsiveAndClean(page, guard);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: '../tmp/usability-admin-settings-desktop.png' });
  await page.setViewportSize({ width: 780, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '200%';
  });
  await page
    .getByRole('combobox', { name: 'Setting groups', exact: true })
    .selectOption('identity');
  await expect(page.getByLabel('Site name')).toBeVisible();
  await assertResponsiveAndClean(page, guard);
});

test('reachable admin settings saves legacy legal text with LF line endings', async ({
  context,
  page,
}) => {
  const guard = await prepare(context, page, 'admin', 'admin', 'en', 'light');
  const key = 'legal_terms_override_en';
  const original = 'alpha\r\nbeta\r\n';
  let state = original;
  let revision = 1;
  const patches: string[] = [];
  const legal = catalogEntry(key, {
    group: 'legal',
    type: 'text',
    title: { zh: '服务条款覆盖（英文）', en: 'Terms override (English)' },
    unit: { zh: '无', en: 'none' },
    raw_default: '',
    effective_fallback: '',
    minimum: 0,
    maximum: 65_536,
    step: null,
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== ADMIN_ORIGIN) return route.fallback();
    if (request.method() === 'GET' && url.pathname === '/admin/api/site-config') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ revision: String(revision), values: { [key]: state } }),
      });
    }
    if (request.method() === 'GET' && url.pathname === '/admin/api/site-config/catalog') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [legal] }),
      });
    }
    if (request.method() === 'PATCH' && url.pathname === '/admin/api/site-config') {
      const payload = request.postDataJSON() as {
        expected_revision: string;
        values: Record<string, string>;
      };
      expect(payload.expected_revision).toBe(String(revision));
      const value = payload.values[key];
      patches.push(value);
      state = value;
      revision += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ changed_keys: [key], revision: String(revision) }),
      });
    }
    return route.fallback();
  });

  await page.goto(`${ADMIN_ORIGIN}/settings`);
  await page.getByRole('combobox', { name: 'Setting groups', exact: true }).selectOption('legal');
  const textarea = page.getByLabel('Terms override (English)');
  const save = page.getByRole('button', { name: 'Save all changes' });
  await expect(save).toHaveCount(0);
  expect(patches).toHaveLength(0);
  await textarea.fill('alpha\nbeta\n!');
  await expect(textarea).toHaveValue('alpha\nbeta\n!');
  await save.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Save all changes' }).click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toBe('alpha\nbeta\n!');
  expect(patches[0]).not.toContain('\r');
  await expect(save).toHaveCount(0);
  await textarea.fill(original.replaceAll('\r\n', '\n'));
  await save.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Save all changes' }).click();
  await expect.poll(() => patches.length).toBe(2);
  await expect(save).toHaveCount(0);
  expect(state).toBe(original.replaceAll('\r\n', '\n'));
  await assertResponsiveAndClean(page, guard);
});

test('reachable admin settings exposes bounded loading and error states', async ({
  context,
  page,
}) => {
  const guard = await prepare(context, page, 'admin', 'admin', 'en', 'dark');
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/site-config',
    body: {},
  });
  await page.route(`${ADMIN_ORIGIN}/admin/api/site-config/catalog`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: 'malformed-catalog' }),
    });
  });
  await page.goto(`${ADMIN_ORIGIN}/settings`);
  await expect(page.getByRole('status')).toContainText('Loading…');
  await expect(page.getByRole('alert')).toContainText('The service returned an invalid response.');
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await assertResponsiveAndClean(page, guard);
});

test('reachable admin charity opens the corrected pending review query without invalid_request', async ({
  context,
  page,
}) => {
  const guard = await prepare(context, page, 'admin', 'admin', 'zh', 'light');
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/donations?page=1&page_size=20',
    body: numberedResponse([managedDonationPageItem(pendingAdminDonation)], '1', 20),
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/donations/9',
    body: pendingAdminDonation,
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/donations/9/keys?page=1&page_size=20',
    body: numberedResponse([managedKeyPageItem(pendingAdminDonation, pendingKey)], '1', 20),
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/donations/9/uses?page=1&page_size=100&donation_key_id=6',
    body: numberedResponse([], '1', 100),
  });

  await page.goto(`${ADMIN_ORIGIN}/charity`);
  await expect(page.getByRole('heading', { name: '公益', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '审核' }).click();
  await expect(page).toHaveURL(/donation_id=9(?:&|$)/);
  await expect(page.getByRole('heading', { name: '捐赠审核', exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'sk-a…tail · https://upstream.test/v1' }),
  ).toBeVisible();
  await expect(page.getByText(/invalid_request/i)).toHaveCount(0);
  await assertResponsiveAndClean(page, guard);
});

test('reachable admin charity edits flatten policy with keyboard input at 390px', async ({
  context,
  page,
}) => {
  const guard = await prepare(context, page, 'admin', 'admin', 'en', 'dark');
  let savedModel = currentCharityModel;
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/donations?page=1&page_size=20',
    body: numberedResponse([], '1', 20),
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/charity-models?page=1&page_size=20',
    body: numberedResponse([currentCharityModel], '1', 20),
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/charity-models/7/bindings',
    body: { bindings: [], binding_revision: '0' },
  });
  const sharedSource = {
    connector_type: 'openai-chat-completions',
    canonical_base_url: 'https://shared.example.test/v1',
    display_head: 'head',
    display_tail: 'tail',
  };
  const safeSharedSource = {
    kind: 'custom',
    connector_type: 'openai-chat-completions',
    base_url: 'https://shared.example.test/v1',
  };
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: `/admin/api/donation-sources?scope=all&key_state=all&page=1&page_size=20`,
    body: {
      data: [
        {
          source_key: SOURCE_KEY,
          safe_source: safeSharedSource,
          donation_count: '1',
          key_count: '1',
          usable_key_count: '0',
          pending_donation_count: '1',
        },
      ],
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: `/admin/api/donation-sources/${SOURCE_KEY}/keys?scope=all&key_state=all&page=1&page_size=20`,
    body: numberedResponse(
      [
        managedKeyPageItem(pendingAdminDonation, {
          ...pendingKey,
          charity_state: 'available',
          safe_source: safeSharedSource,
          safe_note: 'Reviewed key note',
        }),
      ],
      '1',
      20,
    ),
  });
  await page.route(
    `${ADMIN_ORIGIN}/admin/api/charity-models/7/binding-candidates?*`,
    async (route) => {
      const url = new URL(route.request().url());
      expect(url.searchParams.get('donation_id')).toBe('9');
      expect(url.searchParams.get('donation_key_id')).toBe('6');
      await route.fulfill({
        json: {
          data: [
            {
              donation_id: '9',
              donation_key_id: '6',
              upstream_model_id: 'upstream-model-' + 'm'.repeat(400),
              native_services: ['chat_completions', 'responses'],
              model_types: ['chat_completions', 'responses'],
              service_routes: [
                {
                  operation: 'chat_completions',
                  native_service: 'chat_completions',
                  mode: 'native',
                },
                { operation: 'responses', native_service: 'responses', mode: 'native' },
              ],
              capabilities: { can_bind: true, unavailable_reason: null },
              source: sharedSource,
              source_types: ['automatic'],
              current_binding_id: null,
              other_binding_count: '0',
              other_bindings: [],
            },
          ],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
        },
      });
    },
  );
  let patchBody: Record<string, unknown> | undefined;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'PATCH' && url.pathname === '/admin/api/charity-models/7') {
      patchBody = request.postDataJSON() as Record<string, unknown>;
    }
  });
  await page.route(`${ADMIN_ORIGIN}/admin/api/charity-models/7`, async (route) => {
    if (route.request().method() === 'PATCH') {
      savedModel = {
        ...currentCharityModel,
        transport_rule: 'passthrough',
        flatten_tool_calls: true,
        revision: '2',
        updated_at: 3,
      };
    } else if (route.request().method() !== 'GET') {
      return route.fallback();
    }
    return route.fulfill({ json: savedModel });
  });

  await page.goto(`${ADMIN_ORIGIN}/charity`);
  await page.getByRole('tab', { name: 'Charity models and bindings' }).click();
  const modelRow = page.getByRole('row').filter({
    has: page.getByText('[公益]provider/charity-model'),
  });
  await expect(modelRow).toBeVisible();
  await modelRow.getByRole('button', { name: 'Manage' }).click();
  await page.getByRole('tab', { name: 'Model settings & pricing' }).click();
  const editor = await expectCharityModelSettings(page, currentCharityModel.full_name);
  await clickDisclosure(editor.getByText('Advanced request settings', { exact: true }));
  const flatten = editor.getByRole('switch', {
    name: 'Convert tool calls to plain text (experimental, chat only)',
  });
  await flatten.focus();
  await page.keyboard.press('Space');
  await expect(flatten).toBeChecked();
  await editor.getByRole('button', { name: 'Save model #7' }).click();
  await expect
    .poll(() => patchBody)
    .toMatchObject({ expected_revision: '1', flatten_tool_calls: true });
  await expect(flatten).toBeChecked();
  await page.getByRole('tab', { name: 'Connection pool & routing' }).click();
  const picker = page.locator('.charity-binding-picker');
  await picker.getByRole('button', { name: /https:\/\/shared.example.test\/v1/ }).click();
  await expect(picker.locator('.binding-current-source')).toContainText(
    'https://shared.example.test/v1',
  );
  await picker.getByRole('button', { name: /Reviewed key note/ }).click();
  await picker.getByRole('checkbox', { name: /upstream-model/ }).check();
  await picker.getByRole('button', { name: '1 · Choose source', exact: true }).click();
  await expect(picker.locator('.charity-binding-selection')).toContainText('upstream-model');
  await expect(picker.locator('.charity-binding-selection')).toContainText('Reviewed key note');
  const selected = picker.locator('.charity-binding-selection__list > li');
  const responses = selected.getByRole('checkbox', { name: 'Responses', exact: true });
  await expect(responses).not.toBeChecked();
  await responses.check();
  await expect(responses).toBeChecked();
  await responses.uncheck();
  await expect(responses).not.toBeChecked();
  await expect(
    selected.getByRole('checkbox', { name: 'Chat completions', exact: true }),
  ).toBeChecked();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const bounds = await selected.evaluate((row) => {
        const metadata = row
          .querySelector('.charity-binding-selection__metadata')!
          .getBoundingClientRect();
        const remove = row.querySelector(':scope > button')!.getBoundingClientRect();
        const services = row.querySelector('fieldset')!.getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        return {
          rowWidth: rect.width,
          fieldWidth: services.width,
          fieldTop: services.top,
          firstRowBottom: Math.max(metadata.bottom, remove.bottom),
          contentWidth: row.scrollWidth,
          availableWidth: row.clientWidth,
        };
      });
      expect(bounds.fieldWidth).toBeGreaterThanOrEqual(bounds.rowWidth - 1);
      expect(bounds.fieldTop).toBeGreaterThan(bounds.firstRowBottom);
      expect(bounds.contentWidth).toBeLessThanOrEqual(bounds.availableWidth);
      if (process.env.NONBIRI_VISUAL_DIR) {
        await selected.locator('fieldset').scrollIntoViewIfNeeded();
        await picker.locator('.charity-binding-selection').screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            `charity-selected-native-services-${width}-${theme}.png`,
          ),
        });
      }
    }
  }
  await assertResponsiveAndClean(page, guard);
});

test('reachable level-6 steward page keeps its bounded log projection usable', async ({
  context,
  page,
}) => {
  const guard = await prepare(context, page, 'user', 'level6', 'en', 'dark');
  await page.route('**/api/steward/logs?**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    expect(request.method()).toBe('GET');
    expect(url.origin).toBe(USER_ORIGIN);
    expect(url.pathname).toBe('/api/steward/logs');
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('page_size')).toBe('20');
    expect(url.searchParams.has('from')).toBe(false);
    expect(url.searchParams.has('to')).toBe(false);
    await route.fulfill({ json: numberedResponse([], '1', 20) });
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/steward/donations?page=1&page_size=20',
    body: numberedResponse([managedDonationPageItem(pendingStewardDonation)], '1', 20),
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/steward/donations/9',
    body: pendingStewardDonation,
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/steward/donations/9/keys?page=1&page_size=20',
    body: numberedResponse([managedKeyPageItem(pendingStewardDonation, pendingKey)], '1', 20),
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/steward/donations/9/uses?page=1&page_size=100&donation_key_id=6',
    body: numberedResponse([], '1', 100),
  });

  await page.goto(`${USER_ORIGIN}/steward`);
  await expect(page.getByRole('tab', { name: 'Request logs' })).toBeVisible();
  await expect(page.getByText('No logs')).toBeVisible();
  await page.getByRole('tab', { name: 'Charity management' }).click();
  await expect(page.getByRole('tab', { name: 'Donation review queue' })).toBeVisible();
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page).toHaveURL(/donation_id=9(?:&|$)/);
  await expect(page.getByRole('heading', { name: 'Donation review', exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'sk-a…tail · https://upstream.test/v1' }),
  ).toBeVisible();
  await expect(page.getByText(/invalid_request/i)).toHaveCount(0);
  await assertResponsiveAndClean(page, guard);
});
