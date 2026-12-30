import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  clickDisclosure,
  expectControlsInFrame,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { numberedResponse } from './numbered-fixtures';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertNoSensitiveBrowserPersistence,
  collectConsoleViolations,
  useNarrowReducedMotion as configureNarrowReducedMotion,
  installURLPersistenceObserver,
  mockPublicConfig,
  mockRoleSession,
  mockJson,
  userSession,
} from './support';
import commonZh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };
import { defaultStewardPermissions } from '../../src/shared/operations/stewardPermissions';
import { expectCharityModelSettings } from './charity-model-settings';
import { expect, test, type Locator, type Page } from './test';

const EVIDENCE_DIR = process.env.NONBIRI_VISUAL_DIR
  ? resolve(process.env.NONBIRI_VISUAL_DIR)
  : null;
const MODEL_ID = '7';
const PAGE_SIZE = 20;
const MODEL_NAME = '[公益]provider/charity-model';
const EXPECTED_CONFLICT_BROWSER_ERROR =
  'Failed to load resource: the server responded with a status of 409 (Conflict)';

type JSONRecord = Record<string, unknown>;
type Pricing =
  | { mode: 'per_request'; user_price: string; donor_reward: string }
  | {
      mode: 'per_token';
      user_prices: {
        uncached_input: string;
        cache_write_input: string;
        cache_read_input: string;
        output: string;
      };
      donor_rewards: {
        uncached_input: string;
        cache_write_input: string;
        cache_read_input: string;
        output: string;
      };
    };

interface Scenario {
  name: string;
  station: 'admin' | 'user';
  role: 'admin' | 'level6' | 'level5';
  frame: 'admin' | 'steward';
  origin: string;
  root: string;
  locale: 'en' | 'zh';
  theme: 'light' | 'dark';
  pagePath: string;
  modelsTab: string;
  pricingLabel: string;
  perRequest: string;
  perToken: string;
  reserveLabel: string;
  reserveHelp: string;
  marker: string;
}

interface FixtureState {
  model: JSONRecord;
  patchBodies: JSONRecord[];
  conflictNext: boolean;
}

const scenarios: readonly Scenario[] = [
  {
    name: 'admin-en-light',
    station: 'admin',
    role: 'admin',
    frame: 'admin',
    origin: ADMIN_ORIGIN,
    root: '/admin/api',
    locale: 'en',
    theme: 'light',
    pagePath: '/charity?charity_section=models',
    modelsTab: 'Charity models and bindings',
    pricingLabel: 'Pricing mode',
    perRequest: 'Per request',
    perToken: 'Per token',
    reserveLabel: 'Usage reserve (credits)',
    reserveHelp:
      'Used before usage-based requests. Leave blank to use the caller key or site reserve.',
    marker: 'model-reserve-admin-ephemeral-8f4c',
  },
  {
    name: 'steward-zh-dark',
    station: 'user',
    role: 'level6',
    frame: 'steward',
    origin: USER_ORIGIN,
    root: '/api/steward',
    locale: 'zh',
    theme: 'dark',
    pagePath: '/steward?tab=charity&charity_section=models',
    modelsTab: '公益模型与来源',
    pricingLabel: '计价模式',
    perRequest: '按次',
    perToken: '按 token',
    reserveLabel: '用量预留（积分）',
    reserveHelp: '用于按用量计费请求的预留。留空沿用调用密钥或站点设置。',
    marker: 'model-reserve-steward-ephemeral-2c7d',
  },
];

function tokenPricing(): Pricing {
  return {
    mode: 'per_token',
    user_prices: {
      uncached_input: '0.001',
      cache_write_input: '0.002',
      cache_read_input: '0.003',
      output: '0.004',
    },
    donor_rewards: {
      uncached_input: '0.005',
      cache_write_input: '0.006',
      cache_read_input: '0.007',
      output: '0.008',
    },
  };
}

function requestPricing(): Pricing {
  return { mode: 'per_request', user_price: '0', donor_reward: '0' };
}

function initialModel(): JSONRecord {
  return {
    recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
    effective_discount: { source: 'none', percent: 100, next_change_at: null },
    server_now: 1800000000,

    model_types: ['chat_completions', 'embeddings'],
    route_strategy: 'expiry_weighted',
    id: MODEL_ID,
    provider: 'provider',
    model: 'charity-model',
    full_name: MODEL_NAME,
    enabled: true,
    allowed_levels: [1, 2, 3, 4, 5],
    public_description: '',
    token_reserve_credits: '1.234',
    pricing: tokenPricing(),
    discount: { enabled: false, percent: 0, start_at: null, end_at: null },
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
}

async function fulfillJSON(
  route: Parameters<NonNullable<Parameters<Page['route']>[1]>>[0],
  value: unknown,
  status = 200,
): Promise<void> {
  await route.fulfill({
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify(value),
  });
}

function assertNumberedPage(url: URL): void {
  expect(url.searchParams.get('page')).toBe('1');
  expect(url.searchParams.get('page_size')).toBe(String(PAGE_SIZE));
}

async function installManagementRoutes(page: Page, scenario: Scenario, state: FixtureState) {
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== scenario.origin) {
      await route.fallback();
      return;
    }
    const path = url.pathname;
    if (request.method() === 'GET' && path === `${scenario.root}/charity-models`) {
      assertNumberedPage(url);
      await fulfillJSON(route, numberedResponse([state.model], '1', PAGE_SIZE));
      return;
    }
    if (request.method() === 'GET' && path === `${scenario.root}/charity-models/${MODEL_ID}`) {
      expect(url.search).toBe('');
      await fulfillJSON(route, state.model);
      return;
    }
    if (
      request.method() === 'GET' &&
      path === `${scenario.root}/charity-models/${MODEL_ID}/bindings`
    ) {
      expect(url.search).toBe('');
      await fulfillJSON(route, { bindings: [], binding_revision: '0' });
      return;
    }
    if (request.method() === 'GET' && path === `${scenario.root}/donation-sources`) {
      expect(url.searchParams.get('scope')).toBe('all');
      assertNumberedPage(url);
      await fulfillJSON(route, numberedResponse([], '1', PAGE_SIZE));
      return;
    }
    if (
      request.method() === 'GET' &&
      path === `${scenario.root}/charity-models/${MODEL_ID}/binding-candidates`
    ) {
      assertNumberedPage(url);
      await fulfillJSON(route, numberedResponse([], '1', PAGE_SIZE));
      return;
    }
    if (request.method() === 'PATCH' && path === `${scenario.root}/charity-models/${MODEL_ID}`) {
      const body = request.postDataJSON() as JSONRecord;
      state.patchBodies.push(body);
      expect(body.expected_revision).toBe(state.model.revision);
      if (state.conflictNext) {
        state.conflictNext = false;
        state.model = {
          ...state.model,
          revision: String(Number(state.model.revision) + 1),
          token_reserve_credits: '9.876',
          updated_at: Number(state.model.updated_at) + 1,
        };
        await fulfillJSON(
          route,
          { error: { code: 'conflict', message: 'Synthetic concurrent model update.' } },
          409,
        );
        return;
      }
      state.model = {
        ...state.model,
        ...(Object.hasOwn(body, 'pricing') ? { pricing: body.pricing } : {}),
        ...(Object.hasOwn(body, 'model_types') ? { model_types: body.model_types } : {}),
        ...(Object.hasOwn(body, 'transport_rule') ? { transport_rule: body.transport_rule } : {}),
        ...(Object.hasOwn(body, 'token_reserve_credits')
          ? { token_reserve_credits: body.token_reserve_credits }
          : {}),
        revision: String(Number(state.model.revision) + 1),
        updated_at: Number(state.model.updated_at) + 1,
      };
      await fulfillJSON(route, state.model);
      return;
    }
    await route.fallback();
  });
}

async function prepare(
  context: Parameters<typeof installURLPersistenceObserver>[0],
  page: Page,
  scenario: Scenario,
) {
  const consoleGuard = collectConsoleViolations(page);
  const postConflictViolations: string[] = [];
  page.on('console', (message) => {
    if (
      (message.type() === 'error' || message.type() === 'warning') &&
      message.text() !== EXPECTED_CONFLICT_BROWSER_ERROR
    ) {
      postConflictViolations.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => postConflictViolations.push(`pageerror: ${error.message}`));
  await installURLPersistenceObserver(context, [scenario.marker]);
  await configureNarrowReducedMotion(page);
  await page.addInitScript(
    ({ locale, theme }) => {
      localStorage.setItem('nb.lang', locale);
      localStorage.setItem('nb.theme', theme);
    },
    { locale: scenario.locale, theme: scenario.theme },
  );
  await mockPublicConfig(page, scenario.station);
  await mockRoleSession(page, scenario.station, scenario.role);
  return {
    beforeConflict() {
      consoleGuard.assertNone();
      postConflictViolations.length = 0;
    },
    afterConflict() {
      expect(postConflictViolations).toEqual([]);
    },
  };
}

async function saveScreenshot(page: Page, name: string, fullPage = true): Promise<void> {
  if (!EVIDENCE_DIR) return;
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: resolve(EVIDENCE_DIR, `${name}.png`), fullPage });
}

async function assertPresentation(
  page: Page,
  scenario: Scenario,
  consoleGuard: Awaited<ReturnType<typeof prepare>>,
): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute(
    'lang',
    scenario.locale === 'zh' ? 'zh-CN' : 'en',
  );
  await expect(page.locator('html')).toHaveAttribute('data-theme', scenario.theme);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await assertNoSensitiveBrowserPersistence(page, [scenario.marker]);
  consoleGuard.afterConflict();
}

async function exerciseScenario(
  page: Page,
  context: Parameters<typeof installURLPersistenceObserver>[0],
  scenario: Scenario,
): Promise<void> {
  const state: FixtureState = { model: initialModel(), patchBodies: [], conflictNext: false };
  const consoleGuard = await prepare(context, page, scenario);
  await installManagementRoutes(page, scenario, state);
  await page.goto(scenario.origin + scenario.pagePath);
  await expect(page.getByRole('tab', { name: scenario.modelsTab })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: MODEL_NAME });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /Manage|管理/ }).click();
  await page.getByRole('tab', { name: /Model settings & pricing|模型设置与定价/ }).click();
  const editor = await expectCharityModelSettings(page, MODEL_NAME);
  const pricing = editor.getByRole('combobox', { name: scenario.pricingLabel });
  const save = editor.getByRole('button', { name: /Save model|保存模型/ });
  let reserve = editor.getByRole('textbox', { name: scenario.reserveLabel });
  await expect(pricing.locator('option[value="per_request"]')).toHaveText(scenario.perRequest);
  await expect(pricing.locator('option[value="per_token"]')).toHaveText(scenario.perToken);
  await expect(pricing).toHaveValue('per_token');
  await editor
    .locator('.nb-fold > summary')
    .filter({ hasText: /Quota and reserve|额度与预留/ })
    .click();
  await expect(reserve).toHaveValue('1.234');
  await expect(editor.getByText(scenario.reserveHelp)).toBeVisible();
  await saveScreenshot(page, `${scenario.name}-initial`);

  await reserve.fill('1.111');
  const saved = page.waitForResponse(
    (response) =>
      response.url() === `${scenario.origin}${scenario.root}/charity-models/${MODEL_ID}` &&
      response.request().method() === 'PATCH',
  );
  await save.click();
  expect((await saved).status()).toBe(200);
  await expect.poll(() => state.patchBodies).toHaveLength(1);
  expect(state.patchBodies[0]).toEqual({
    expected_revision: '1',
    token_reserve_credits: '1.111',
  });
  expect(state.model.pricing).toEqual(tokenPricing());
  expect(state.model.token_reserve_credits).toBe('1.111');

  await page.reload();
  await expect(page.getByRole('tab', { name: scenario.modelsTab })).toBeVisible();
  await editor
    .locator('.nb-fold > summary')
    .filter({ hasText: /Quota and reserve|额度与预留/ })
    .click();
  reserve = editor.getByRole('textbox', { name: scenario.reserveLabel });
  await expect(reserve).toHaveValue('1.111');

  await reserve.fill('1.222');
  await editor.getByRole('button', { name: /Discard edits|放弃编辑/ }).click();
  reserve = editor.getByRole('textbox', { name: scenario.reserveLabel });
  await expect(reserve).toHaveValue('1.111');

  await reserve.fill('0');
  await expect(save).toBeDisabled();
  await pricing.selectOption('per_request');
  const resetMode = page.getByRole('alertdialog');
  await expect(
    resetMode.getByRole('button', {
      name: scenario.locale === 'zh' ? '取消' : 'Cancel',
      exact: true,
    }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(pricing).toHaveValue('per_token');
  await expect(pricing).toBeFocused();
  await pricing.selectOption('per_request');
  await resetMode
    .getByRole('button', {
      name: scenario.locale === 'zh' ? '切换并重置价格' : 'Switch and reset prices',
      exact: true,
    })
    .click();
  await expect(reserve).toHaveValue('0');
  await expect(save).toBeDisabled();
  await expect(
    editor.getByText(
      scenario.locale === 'zh'
        ? '当前按次计价，此预留设置会在切换按Token后使用。'
        : 'This model charges per request. The reserve setting is used if you switch to token pricing.',
      { exact: true },
    ),
  ).toBeVisible();
  await reserve.fill('1.111');
  await expect(save).toBeEnabled();
  const modeSaved = page.waitForResponse(
    (response) =>
      response.url() === `${scenario.origin}${scenario.root}/charity-models/${MODEL_ID}` &&
      response.request().method() === 'PATCH',
  );
  await save.click();
  expect((await modeSaved).status()).toBe(200);
  await expect.poll(() => state.patchBodies).toHaveLength(2);
  expect(state.patchBodies[1]).not.toHaveProperty('token_reserve_credits');
  expect(state.patchBodies[1]).toMatchObject({ pricing: { mode: 'per_request' } });
  expect(state.model.pricing).toMatchObject(requestPricing());
  expect(state.model.token_reserve_credits).toBe('1.111');

  consoleGuard.beforeConflict();
  await pricing.selectOption('per_token');
  reserve = editor.getByRole('textbox', { name: scenario.reserveLabel });
  await expect(reserve).toHaveValue('1.111');
  await reserve.fill('0');
  await expect(save).toBeDisabled();

  await reserve.fill('1.222');
  state.conflictNext = true;
  const conflict = page.waitForResponse(
    (response) =>
      response.url() === `${scenario.origin}${scenario.root}/charity-models/${MODEL_ID}` &&
      response.request().method() === 'PATCH',
  );
  await save.click();
  expect((await conflict).status()).toBe(409);
  await expect.poll(() => state.patchBodies).toHaveLength(3);
  await expect(editor.getByText(/This model has changed|这个模型刚更新过/)).toBeVisible();
  await expect(reserve).toHaveValue('1.222');
  await expect(save).toBeDisabled();
  await editor
    .getByRole('button', { name: /Load latest revision and keep draft|载入最新版本并保留草稿/ })
    .click();
  const comparison = editor.getByRole('region', {
    name: /Prices, reserves and long-context rules|价格、预留和长上下文规则/,
  });
  for (const value of ['1.111', '9.876', '1.222']) await expect(comparison).toContainText(value);
  await expect(save).toBeDisabled();
  await comparison.getByRole('button', { name: /Use saved value|用最新值/ }).click();
  await expect(pricing).toHaveValue('per_request');
  await expect(reserve).toHaveValue('9.876');
  await expect(save).toBeDisabled();
  expect(state.patchBodies).toHaveLength(3);

  await page.reload();
  await expect(page.getByRole('tab', { name: scenario.modelsTab })).toBeVisible();
  const reloadedEditor = await expectCharityModelSettings(page, MODEL_NAME);
  const reloadedPricing = reloadedEditor.getByRole('combobox', { name: scenario.pricingLabel });
  await expect(reloadedPricing).toHaveValue('per_request');
  await expect(reloadedEditor.getByRole('textbox', { name: scenario.reserveLabel })).toHaveCount(0);
  expect(state.model.token_reserve_credits).toBe('9.876');

  await reloadedPricing.selectOption('per_token');
  await reloadedEditor
    .locator('.nb-fold > summary')
    .filter({ hasText: /Quota and reserve|额度与预留/ })
    .click();
  const reloadedReserve = reloadedEditor.getByRole('textbox', { name: scenario.reserveLabel });
  await expect(reloadedReserve).toHaveValue('9.876');
  const clear = reloadedEditor.getByRole('button', { name: /Save model|保存模型/ });
  await reloadedReserve.fill('');
  const cleared = page.waitForResponse(
    (response) =>
      response.url() === `${scenario.origin}${scenario.root}/charity-models/${MODEL_ID}` &&
      response.request().method() === 'PATCH',
  );
  await clear.click();
  expect((await cleared).status()).toBe(200);
  await expect.poll(() => state.patchBodies).toHaveLength(4);
  expect(state.patchBodies[3]).toHaveProperty('token_reserve_credits', null);
  expect(state.patchBodies[3]).toMatchObject({ pricing: { mode: 'per_token' } });
  expect(state.model.token_reserve_credits).toBe(null);
  await expect(reloadedReserve).toHaveValue('');
  await page.reload();
  await expect(page.getByRole('tab', { name: scenario.modelsTab })).toBeVisible();
  const clearedEditor = await expectCharityModelSettings(page, MODEL_NAME);
  await expect(clearedEditor.getByRole('combobox', { name: scenario.pricingLabel })).toHaveValue(
    'per_token',
  );
  await clearedEditor
    .locator('.nb-fold > summary')
    .filter({ hasText: /Quota and reserve|额度与预留/ })
    .click();
  await expect(clearedEditor.getByRole('textbox', { name: scenario.reserveLabel })).toHaveValue('');
  await saveScreenshot(page, `${scenario.name}-cleared`);
  await assertPresentation(page, scenario, consoleGuard);
}

for (const scenario of scenarios) {
  test(`${scenario.name} keeps model prices readable in the list and detail`, async ({
    context,
    page,
  }) => {
    const model = initialModel();
    const request = scenario.station === 'admin';
    if (request) {
      model.pricing = {
        mode: 'per_request',
        user_price: '1234567890.123',
        donor_reward: '1234.567',
      };
      model.token_reserve_credits = null;
    }
    const state: FixtureState = { model, patchBodies: [], conflictNext: false };
    const guard = await prepare(context, page, scenario);
    await installManagementRoutes(page, scenario, state);
    await page.goto(scenario.origin + scenario.pagePath);
    const row = page.getByRole('row').filter({ hasText: MODEL_NAME });
    await expect(row).toBeVisible();
    const check = async (brief: Locator, frame: string) => {
      await expect(brief.locator('.credit-number')).toHaveText(
        request ? ['1,234,567,890.123', '1,234.567'] : ['0.001', '0.004'],
      );
      await expectControlsInFrame(brief.locator('.nb-amount'), frame);
      await expectWholeWords(brief, '[A-Za-z]{3,}|[0-9]{3}|积分|输入|输出');
    };
    await withEnlargedView(page, 280, 'both', async () => {
      await check(row.locator('.nb-workflow-price-brief'), 'td');
      await row.getByRole('button', { name: /Manage|管理/ }).click();
      const frame = '.charity-model-summary-bar';
      await check(page.locator(frame + ' .nb-workflow-price-brief'), frame);
    });
    expect(state.patchBodies).toHaveLength(0);
    guard.beforeConflict();
  });

  test(`${scenario.name} preserves exact model token reserve controls at 390px`, async ({
    context,
    page,
  }) => {
    await exerciseScenario(page, context, scenario);
  });

  test(`${scenario.name} saves a transport rule once and exports the applied charity log filter`, async ({
    context,
    page,
  }) => {
    const state: FixtureState = { model: initialModel(), patchBodies: [], conflictNext: false };
    const consoleGuard = await prepare(context, page, scenario);
    if (scenario.frame === 'admin') await page.setViewportSize({ width: 1440, height: 900 });
    await installManagementRoutes(page, scenario, state);
    const logReads: URL[] = [];
    const exportReads: URL[] = [];
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== 'GET' || url.origin !== scenario.origin) {
        await route.fallback();
        return;
      }
      if (url.pathname === `${scenario.root}/logs`) {
        assertNumberedPage(url);
        logReads.push(url);
        await fulfillJSON(route, numberedResponse([], '1', PAGE_SIZE));
        return;
      }
      const format = ['csv', 'json'].find(
        (format) => url.pathname === `${scenario.root}/logs/export.${format}`,
      );
      if (format) {
        if (scenario.frame !== 'admin')
          expect(route.request().headers()['x-expected-user-id']).toBeTruthy();
        exportReads.push(url);
        await route.fulfill({
          status: 200,
          headers: {
            'content-type': format === 'csv' ? 'text/csv' : 'application/json',
            'content-disposition': `attachment; filename="nonbiri-logs.${format}"`,
            'cache-control': 'no-store',
          },
          body: format === 'csv' ? 'request_id,charity_model\n' : '[]',
        });
        return;
      }
      await route.fallback();
    });

    const chinese = scenario.locale === 'zh';
    const rule = chinese ? 'force_stream' : 'force_non_stream';
    const ruleLabel = chinese ? '流式输出' : 'Streaming';
    const options = chinese
      ? ['跟随客户端（默认）', '总是等完整结果', '总是用流式取回']
      : [
          'Follow the client (default)',
          'Always wait for the full reply',
          'Always fetch as a stream',
        ];
    await page.goto(scenario.origin + scenario.pagePath);
    const row = page.getByRole('row').filter({ hasText: MODEL_NAME });
    await row.getByRole('button', { name: /Manage|管理/ }).click();
    await page.getByRole('tab', { name: /Model settings & pricing|模型设置与定价/ }).click();
    const editor = await expectCharityModelSettings(page, MODEL_NAME);
    await clickDisclosure(
      editor.getByText(chinese ? '高级请求设置' : 'Advanced request settings', { exact: true }),
    );
    const transport = editor.getByRole('radiogroup', { name: ruleLabel });
    await expect(transport.getByRole('radio', { name: options[0], exact: true })).toBeChecked();
    await expect(transport.locator('label')).toHaveText(options);
    await transport
      .getByRole('radio', { name: options[chinese ? 2 : 1], exact: true })
      .locator('xpath=ancestor::label[1]')
      .click();
    await expect(transport).toHaveAccessibleDescription(
      chinese
        ? '以流式读取服务商回复。客户端选择流式时边读边返回；选择非流式时收齐后返回完整结果，仍有等待时限。'
        : 'Wait for the provider’s full reply, then return it at once. Keep the connection active while waiting when the client uses streaming.',
    );
    const saved = page.waitForResponse(
      (response) =>
        response.url() === `${scenario.origin}${scenario.root}/charity-models/${MODEL_ID}` &&
        response.request().method() === 'PATCH',
    );
    await editor.getByRole('button', { name: /Save model|保存模型/ }).click();
    expect((await saved).status()).toBe(200);
    await expect.poll(() => state.patchBodies).toHaveLength(1);
    expect(state.patchBodies[0]).toMatchObject({ expected_revision: '1', transport_rule: rule });
    await page.reload();
    await expect(
      transport.getByRole('radio', { name: options[chinese ? 2 : 1], exact: true }),
    ).toBeChecked();
    expect(state.patchBodies).toHaveLength(1);
    await saveScreenshot(page, `${scenario.name}-transport-saved`);
    await assertPresentation(page, scenario, consoleGuard);

    await page.goto(scenario.origin + (scenario.frame === 'admin' ? '/logs' : '/steward?tab=logs'));
    const filters = page.getByTestId('log-filters');
    await expect(filters.getByRole('textbox', { name: 'Discord ID' })).toBeVisible();
    await expect(
      filters.getByRole('textbox', { name: chinese ? '所用模型' : 'Model used' }),
    ).toBeHidden();
    const charity = filters.getByRole('textbox', {
      name: chinese ? '调用的公益模型' : 'Called charity model',
    });
    await expect(charity).toHaveAttribute('placeholder', chinese ? '名称片段' : 'Part of a name');
    await expect.poll(() => logReads.length).toBeGreaterThan(0);
    const readsBeforeTyping = logReads.length;
    const nameFragment = 'MiXeD%_公益';
    await charity.fill(nameFragment);
    expect(new URL(page.url()).searchParams.has('charity_model')).toBe(false);
    expect(logReads).toHaveLength(readsBeforeTyping);
    const filtered = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.origin === scenario.origin &&
        url.pathname === `${scenario.root}/logs` &&
        url.searchParams.get('charity_model') === nameFragment
      );
    });
    await filters.getByRole('button', { name: chinese ? '搜索' : 'Search', exact: true }).click();
    expect((await filtered).status()).toBe(200);
    await expect
      .poll(() => new URL(page.url()).searchParams.get('charity_model'))
      .toBe(nameFragment);
    expect(new URL(page.url()).searchParams.get('page')).toBe('1');

    const native = scenario.frame === 'admin';
    for (const format of ['csv', 'json'] as const) {
      if (!(await page.locator('.log-export[open]').count()))
        await page.locator('.log-export summary').click();
      const link = page.getByRole(native ? 'link' : 'button', {
        name: `${chinese ? '导出' : 'Export'} ${format.toUpperCase()}${chinese ? (format === 'csv' ? '（表格软件）' : '（程序处理）') : format === 'csv' ? ' (spreadsheets)' : ' (programs)'}`,
        exact: true,
      });
      await expect(link).toBeVisible();
      const href = await link.getAttribute(native ? 'href' : 'value');
      expect(href).not.toBeNull();
      const exportURL = new URL(href!, scenario.origin);
      expect(exportURL.pathname).toBe(`${scenario.root}/logs/export.${format}`);
      expect(exportURL.searchParams.get('charity_model')).toBe(nameFragment);
      expect(exportURL.searchParams.has('page')).toBe(false);
      if (native) {
        await expect(link).toHaveAttribute('download', '');
        // Chromium native downloads bypass page routes. Let the mocked
        // Content-Disposition start the transfer for the admin link.
        await link.evaluate((element) => element.removeAttribute('download'));
      } else {
        await expect(link).toHaveAttribute('data-download', format);
      }
      const downloaded = page.waitForEvent('download');
      await link.click();
      const download = await downloaded;
      expect(native ? download.url() : exportReads.at(-1)?.href).toBe(exportURL.href);
      expect(download.suggestedFilename()).toBe(`nonbiri-logs.${format}`);
      expect(await download.failure()).toBeNull();
      const path = await download.path();
      expect(path).not.toBeNull();
      expect(await readFile(path!, 'utf8')).toBe(
        format === 'csv' ? 'request_id,charity_model\n' : '[]',
      );
    }
    expect(exportReads.map((url) => url.searchParams.get('charity_model'))).toEqual([
      nameFragment,
      nameFragment,
    ]);
    await page.reload();
    await expect(charity).toHaveValue(nameFragment);
    expect(logReads.at(-1)?.searchParams.get('charity_model')).toBe(nameFragment);
    await saveScreenshot(page, `${scenario.name}-charity-log-filter`);
    await assertPresentation(page, scenario, consoleGuard);
  });
}

for (const width of [390, 1440] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('model settings layout ' + width + ' ' + theme, async ({ context, page }) => {
      const scenario = { ...scenarios[0], theme };
      const state: FixtureState = { model: initialModel(), patchBodies: [], conflictNext: false };
      const guard = await prepare(context, page, scenario);
      await page.setViewportSize({ width, height: 900 });
      await installManagementRoutes(page, scenario, state);
      await page.goto(scenario.origin + scenario.pagePath);
      await page
        .getByRole('row')
        .filter({ hasText: MODEL_NAME })
        .getByRole('button', { name: /Manage|管理/ })
        .click();
      await page.getByRole('tab', { name: /Model settings & pricing|模型设置与定价/ }).click();
      const editor = await expectCharityModelSettings(page, MODEL_NAME);
      await saveScreenshot(page, 'charity-model-' + width + '-' + theme);
      const types = editor.getByRole('group', { name: 'Model types' });
      await types.scrollIntoViewIfNeeded();
      await saveScreenshot(page, 'charity-types-' + width + '-' + theme, false);
      if (width === 390) {
        await page.setViewportSize({ width: 320, height: 750 });
        const previous = await page.evaluate(() => {
          const style = document.documentElement.style;
          const size = style.fontSize;
          style.fontSize = '32px';
          return size;
        });
        await types.locator('details:not([open]) > summary').click();
        const choices = types.locator('.nb-choice-row');
        await expectControlsInFrame(choices, '.model-types-field');
        await expectWholeWords(choices.locator('strong'));
        const chatPath = choices.first().locator('code');
        await expect(chatPath).toHaveText('/v1/chat/completions');
        expect(
          await chatPath.evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.toString();
          }),
        ).toBe('/v1/chat/completions');
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = size;
        }, previous);
        await page.setViewportSize({ width, height: 900 });
      }
      await assertPresentation(page, scenario, guard);
    });
  }
}

for (const scenario of scenarios) {
  test(
    scenario.name + ' keeps model types on discard and persists multiple APIs',
    async ({ context, page }) => {
      const state: FixtureState = { model: initialModel(), patchBodies: [], conflictNext: false };
      const guard = await prepare(context, page, scenario);
      await installManagementRoutes(page, scenario, state);
      await page.goto(scenario.origin + scenario.pagePath);
      await page
        .getByRole('row')
        .filter({ hasText: MODEL_NAME })
        .getByRole('button', { name: /Manage|管理/ })
        .click();
      await page.getByRole('tab', { name: /Model settings & pricing|模型设置与定价/ }).click();
      const editor = await expectCharityModelSettings(page, MODEL_NAME);
      const types = editor.getByRole('group', { name: /Model types|模型类型/ });
      const chat = types.getByRole('checkbox', { name: /Chat completions|聊天补全/, exact: true });
      const responses = types.getByRole('checkbox', { name: 'Responses', exact: true });
      const embeddings = types.getByRole('checkbox', { name: /Embeddings|向量化/ });
      const images = types.getByRole('checkbox', { name: /Image generation|图像生成/ });
      const save = editor.getByRole('button', { name: /Save model|保存模型/ });
      await expect(chat).toBeChecked();
      await expect(responses).not.toBeChecked();
      await expect(embeddings).toBeChecked();
      await expect(images).not.toBeChecked();
      await images.check();
      await editor.getByRole('button', { name: /Discard edits|放弃编辑/ }).click();
      await expect(images).not.toBeChecked();
      await chat.uncheck();
      await embeddings.uncheck();
      await expect(save).toBeDisabled();
      await expect(types.getByRole('alert')).toBeVisible();
      expect(state.patchBodies).toHaveLength(0);
      await images.check();
      await embeddings.check();
      await expect(editor.getByRole('radiogroup', { name: /Streaming|流式输出/ })).toHaveCount(0);
      await types.scrollIntoViewIfNeeded();
      await saveScreenshot(page, scenario.name + '-image-types', false);
      await save.click();
      await expect.poll(() => state.patchBodies.length).toBe(1);
      expect(state.patchBodies[0]).toMatchObject({
        model_types: ['embeddings', 'images_generations'],
      });
      await page.reload();
      await expect(chat).not.toBeChecked();
      await expect(responses).not.toBeChecked();
      await expect(embeddings).toBeChecked();
      await expect(images).toBeChecked();
      await assertPresentation(page, scenario, guard);
    },
  );
}

test('level-five model editor retains its draft after denied permission and saves after a grant', async ({
  context,
  page,
}) => {
  const scenario: Scenario = { ...scenarios[1], role: 'level5' };
  const state: FixtureState = {
    model: { ...initialModel(), model_types: ['images_generations'] },
    patchBodies: [],
    conflictNext: false,
  };
  const guard = await prepare(context, page, scenario);
  await installManagementRoutes(page, scenario, state);
  const policy = defaultStewardPermissions(5);
  policy.permissions['charity.model_settings'] = true;
  policy.permissions['charity.pricing'] = true;
  const baseSession = userSession('level5');
  const granted = {
    ...baseSession,
    user: { ...baseSession.user, steward_permissions: policy },
  };
  for (const path of ['/api/session', '/api/me'])
    await mockJson(page, { origin: USER_ORIGIN, method: 'GET', path, body: granted });
  let authorized = false;
  const deniedBodies: JSONRecord[] = [];
  await page.route(
    `${scenario.origin}${scenario.root}/charity-models/${MODEL_ID}`,
    async (route) => {
      if (route.request().method() !== 'PATCH' || authorized) {
        await route.fallback();
        return;
      }
      deniedBodies.push(route.request().postDataJSON() as JSONRecord);
      await fulfillJSON(
        route,
        { error: { code: 'steward_permission_denied', message: 'Synthetic missing model grant.' } },
        403,
      );
    },
  );
  await page.goto(scenario.origin + scenario.pagePath);
  await page
    .getByRole('row')
    .filter({ hasText: MODEL_NAME })
    .getByRole('button', { name: /Manage|管理/ })
    .click();
  await page.getByRole('tab', { name: '模型设置与定价', exact: true }).click();
  const editor = await expectCharityModelSettings(page, MODEL_NAME);
  const types = editor.getByRole('group', { name: '模型类型', exact: true });
  const images = types.getByRole('checkbox', { name: '图像生成', exact: true });
  const embeddings = types.getByRole('checkbox', { name: '向量化', exact: true });
  const save = editor.getByRole('button', { name: /保存模型/ });
  await expect(images).toBeChecked();
  await expect(embeddings).not.toBeChecked();
  await expect(editor.getByRole('radiogroup', { name: '流式输出', exact: true })).toHaveCount(0);
  await embeddings.check();
  guard.beforeConflict();
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning')
      errors.push(`${message.type()}: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  await save.click();
  await expect(editor.getByRole('alert')).toContainText(commonZh.management.permissions.denied);
  expect(deniedBodies).toEqual([
    { expected_revision: '1', model_types: ['embeddings', 'images_generations'] },
  ]);
  await expect(page).toHaveURL(/charity_model=7/);
  await expect(images).toBeChecked();
  await expect(embeddings).toBeChecked();
  await expect(save).toBeEnabled();
  expect(state.patchBodies).toHaveLength(0);
  authorized = true;
  await save.click();
  await expect.poll(() => state.patchBodies.length).toBe(1);
  expect(state.patchBodies[0]).toEqual(deniedBodies[0]);
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await page.reload();
  await expect(images).toBeChecked();
  await expect(embeddings).toBeChecked();
  await editor.scrollIntoViewIfNeeded();
  await saveScreenshot(page, 'steward-level5-model-grant-390-dark', false);
  await assertPresentation(page, scenario, {
    ...guard,
    afterConflict() {
      expect(errors).toEqual([
        'error: Failed to load resource: the server responded with a status of 403 (Forbidden)',
      ]);
    },
  });
});
