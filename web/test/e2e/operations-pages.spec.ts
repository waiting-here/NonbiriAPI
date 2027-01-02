import { creditFund } from '../fixtures/creditFund';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertReadableSelection,
  assertResponsiveOperationTables,
  assertNoSensitiveBrowserPersistence,
  collectConsoleViolations,
  installURLPersistenceObserver,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
  useNarrowReducedMotion as configureNarrowReducedMotion,
} from './support';
import { expect, test } from './test';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';

type BrowserContext = Parameters<typeof installURLPersistenceObserver>[0];
type Page = Parameters<typeof collectConsoleViolations>[0];
type Locale = 'en' | 'zh';
type Theme = 'light' | 'dark';
type Viewport = 'narrow' | 'desktop';

const EPHEMERAL_MARKER = 'operations-pages-ephemeral-marker';
const REPORT_SECRET = 'sk-report-browser-only-7c4a1f9e2d';
const REPORT_ACCEPTED_MESSAGE =
  'If matching credentials exist, temporary protection will be applied and an administrator will review the report.';
const ANNOUNCEMENT_ID = `ann_${'A'.repeat(22)}`;
const ANNOUNCEMENT_EPOCH = `b1e_${'A'.repeat(22)}`;
const REPORT_ID = `rpc_${'A'.repeat(22)}`;

interface Scenario {
  station: 'user' | 'admin';
  role: 'anonymous' | 'user' | 'admin';
  locale: Locale;
  theme: Theme;
  viewport: Viewport;
  forbiddenTokens?: readonly string[];
}

async function prepare(context: BrowserContext, page: Page, scenario: Scenario) {
  const forbiddenTokens = scenario.forbiddenTokens ?? [EPHEMERAL_MARKER];
  const consoleGuard = scenario.role === 'anonymous' ? null : collectConsoleViolations(page);
  await installURLPersistenceObserver(context, forbiddenTokens);
  if (scenario.viewport === 'narrow') {
    await configureNarrowReducedMotion(page);
  } else {
    await page.setViewportSize({ width: 1_280, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
  }
  await page.addInitScript(
    ({ locale, theme }) => {
      localStorage.setItem('nb.lang', locale);
      localStorage.setItem('nb.theme', theme);
    },
    { locale: scenario.locale, theme: scenario.theme },
  );
  await mockPublicConfig(page, scenario.station);
  await mockRoleSession(page, scenario.station, scenario.role);
  return { consoleGuard, forbiddenTokens };
}

async function assertRouteClean(
  page: Page,
  setup: Awaited<ReturnType<typeof prepare>>,
  scenario: Scenario,
) {
  await assertResponsiveOperationTables(page);
  await expect(page.locator('html')).toHaveAttribute(
    'lang',
    scenario.locale === 'zh' ? 'zh-CN' : 'en',
  );
  await expect(page.locator('html')).toHaveAttribute('data-theme', scenario.theme);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await assertNoSensitiveBrowserPersistence(page, setup.forbiddenTokens);
  expect(
    setup.consoleGuard,
    'a console guard must cover the interactive route state',
  ).not.toBeNull();
  setup.consoleGuard?.assertNone();
}

async function probeQueryAndMutationCaches(page: Page, token: string) {
  return page.evaluate((forbiddenToken) => {
    interface FiberNode {
      child?: FiberNode | null;
      sibling?: FiberNode | null;
      memoizedProps?: unknown;
    }
    interface CacheEntry {
      queryKey?: unknown;
      mutationId?: unknown;
      options?: { mutationKey?: unknown };
      state?: { data?: unknown; error?: unknown; variables?: unknown };
    }
    interface CacheCollection {
      getAll(): CacheEntry[];
    }
    interface QueryClientCandidate {
      getQueryCache(): CacheCollection;
      getMutationCache(): CacheCollection;
    }

    const root = document.getElementById('root');
    const rootKey = root
      ? Object.keys(root).find((key) => key.startsWith('__reactContainer$'))
      : undefined;
    const rootFiber =
      root && rootKey ? (root as unknown as Record<string, unknown>)[rootKey] : undefined;
    const stack: unknown[] = rootFiber ? [rootFiber] : [];
    const seen = new Set<unknown>();

    while (stack.length > 0) {
      const current = stack.pop();
      if (!current || typeof current !== 'object' || seen.has(current)) continue;
      seen.add(current);
      const fiber = current as FiberNode;
      const props = fiber.memoizedProps;
      if (props && typeof props === 'object') {
        const values = props as Record<string, unknown>;
        for (const candidate of [values.client, values.value]) {
          if (!candidate || typeof candidate !== 'object') continue;
          const queryClient = candidate as Partial<QueryClientCandidate>;
          if (
            typeof queryClient.getQueryCache !== 'function' ||
            typeof queryClient.getMutationCache !== 'function'
          )
            continue;
          const queries = queryClient.getQueryCache
            .call(candidate)
            .getAll()
            .map((entry) => ({
              queryKey: entry.queryKey,
              data: entry.state?.data,
              error:
                entry.state?.error instanceof Error
                  ? { name: entry.state.error.name, message: entry.state.error.message }
                  : entry.state?.error,
            }));
          const mutations = queryClient.getMutationCache
            .call(candidate)
            .getAll()
            .map((entry) => ({
              mutationId: entry.mutationId,
              mutationKey: entry.options?.mutationKey,
              data: entry.state?.data,
              error:
                entry.state?.error instanceof Error
                  ? { name: entry.state.error.name, message: entry.state.error.message }
                  : entry.state?.error,
              variables: entry.state?.variables,
            }));
          const serialized = JSON.stringify({ queries, mutations }, (_key, value) =>
            typeof value === 'bigint' ? value.toString() : value,
          );
          return { found: true, containsToken: serialized.includes(forbiddenToken) };
        }
      }
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.child) stack.push(fiber.child);
    }
    return { found: false, containsToken: false };
  }, token);
}

function userAnnouncement(locale: 'en' | 'zh', options: { detail: boolean; fallback?: boolean }) {
  const fallback = options.fallback === true;
  const effectiveLanguage = fallback ? 'en' : locale;
  const title = fallback
    ? 'Fallback authority notice'
    : locale === 'zh'
      ? '中文权威公告'
      : 'English authority notice';
  const common = {
    epoch: ANNOUNCEMENT_EPOCH,
    id: ANNOUNCEMENT_ID,
    revision: '7',
    severity: 'important',
    pinned: true,
    dismissible: true,
    published_at: 1_800_000_000,
    expires_at: null,
    effective_language: effectiveLanguage,
    fallback_from: fallback ? 'zh' : null,
    title,
  };
  return options.detail
    ? {
        ...common,
        rendered_body: fallback
          ? '<h2>Fallback content</h2><p><strong>Safe English authority body.</strong></p>'
          : locale === 'zh'
            ? '<h2>安全正文</h2><p><strong>仅渲染允许的标签。</strong></p>'
            : '<h2>Safe content</h2><p><strong>Only allowed tags render.</strong> <a href="https://docs.example.test/notice" rel="noopener noreferrer">Documentation</a></p>',
      }
    : {
        ...common,
        excerpt: fallback
          ? 'English fallback excerpt.'
          : locale === 'zh'
            ? '中文摘要。'
            : 'English excerpt.',
      };
}

const reportSummary = {
  id: REPORT_ID,
  status: 'pending_review',
  progress_state: 'complete',
  connector_type: 'openai-compatible',
  canonical_base_url: 'https://reported.example.test/v1',
  material_version: '3',
  target_version: '4',
  deadline: 1_800_086_400,
  counts: {
    materials: '0',
    targets: '0',
    distinct_owners: '0',
    processed: '0',
    deleted: '0',
    released: '0',
  },
  retry: null,
  created_at: 1_800_000_000,
  terminal_at: null,
};

const adminAnnouncement = {
  id: ANNOUNCEMENT_ID,
  state: 'published',
  revision: '9',
  draft: {
    zh: { title: '管理员中文草稿', body: '管理员中文正文' },
    en: { title: 'Administrator authority draft', body: 'Administrator authority body' },
  },
  published: {
    revision: '8',
    published_at: 1_800_000_000,
    zh: { title: '已发布中文标题', rendered_body: '<p><strong>已发布安全正文。</strong></p>' },
    en: {
      title: 'Published English title',
      rendered_body: '<p><strong>Published safe body.</strong></p>',
    },
  },
  severity: 'warning',
  pinned: false,
  dismissible: true,
  expires_at: null,
  withdrawn_at: null,
  created_at: 1_799_000_000,
  updated_at: 1_800_000_100,
};

test('anonymous credential report keeps its secret request-only and accepts the equalized receipt', async ({
  context,
  page,
}) => {
  const scenario: Scenario = {
    station: 'user',
    role: 'anonymous',
    locale: 'en',
    theme: 'light',
    viewport: 'narrow',
    forbiddenTokens: [EPHEMERAL_MARKER, REPORT_SECRET],
  };
  const setup = await prepare(context, page, scenario);
  const observation = {
    count: 0,
    exactBody: false,
    noStore: false,
    idempotencyKey: false,
    secretInRequestURL: false,
  };
  page.on('request', (request) => {
    if (request.url().includes(REPORT_SECRET)) observation.secretInRequestURL = true;
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      url.origin !== USER_ORIGIN ||
      url.pathname !== '/api/reports/credential-theft' ||
      url.search !== '' ||
      request.method() !== 'POST'
    ) {
      await route.fallback();
      return;
    }
    observation.count += 1;
    const body = request.postDataJSON() as Record<string, unknown>;
    observation.exactBody =
      JSON.stringify(Object.keys(body).sort()) ===
        JSON.stringify(['base_url', 'connector_type', 'note', 'secret']) &&
      body.connector_type === 'openai-compatible' &&
      body.base_url === 'https://reported.example.test/v1' &&
      body.secret === REPORT_SECRET &&
      body.note === 'Synthetic reporter context without credentials.';
    const headers = request.headers();
    expect(headers['x-expected-user-id']).toBe('anonymous');
    observation.noStore =
      headers['cache-control'] === 'no-store' && headers['content-type'] === 'application/json';
    observation.idempotencyKey = /^[A-Za-z0-9_-]{22}$/.test(headers['idempotency-key'] ?? '');
    await route.fulfill({
      status: 202,
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'x-nonbiri-report-accepted': '1',
      },
      body: JSON.stringify({ accepted: true, message: REPORT_ACCEPTED_MESSAGE }),
    });
  });

  const anonymousSession = page.waitForResponse(
    (response) => response.url() === `${USER_ORIGIN}/api/session` && response.status() === 401,
  );
  await page.goto(`${USER_ORIGIN}/report`);
  await anonymousSession;
  await page.waitForTimeout(50);
  setup.consoleGuard = collectConsoleViolations(page);
  const serviceURL = page.getByLabel('Service address (URL)');
  const connector = page.locator('form select');
  await withEnlargedView(page, 320, 'text', async () => {
    await connector.selectOption('openai-chat-completions');
    await assertReadableSelection(connector);
    await expect(serviceURL).toHaveAccessibleDescription(/https:\/\/api\.example\.com\/v1/);
    await connector.press('Home');
    await expect(connector).toHaveValue('openai-compatible');
  });
  await serviceURL.fill('ftp://reported.example.test/v1');
  await page.getByLabel('Suspected leaked key or credential').fill(REPORT_SECRET);
  await page
    .getByLabel('Additional note (optional)')
    .fill('Synthetic reporter context without credentials.');
  await page.getByRole('button', { name: 'Submit report' }).click();
  await expect(serviceURL).toBeFocused();
  await expect(serviceURL).toHaveAttribute('aria-invalid', 'true');
  expect(observation.count).toBe(0);
  await serviceURL.fill('https://reported.example.test/v1');
  await page.getByRole('button', { name: 'Submit report' }).click();

  await expect(page.getByRole('heading', { name: 'Report accepted' })).toBeVisible();
  await withEnlargedView(page, 320, 'text', async () => {
    const next = page.getByRole('button', { name: 'Submit another report' });
    await expectControlsInFrame(next, '[role="status"]');
    await expectWholeWords(next);
  });
  await expect(page.locator('body')).not.toContainText(REPORT_SECRET);
  expect(observation).toEqual({
    count: 1,
    exactBody: true,
    noStore: true,
    idempotencyKey: true,
    secretInRequestURL: false,
  });
  const cacheProbe = await probeQueryAndMutationCaches(page, REPORT_SECRET);
  expect(cacheProbe.found, 'the mounted TanStack Query client must be observable').toBe(true);
  expect(cacheProbe.containsToken, 'the report secret reached a query or mutation cache').toBe(
    false,
  );
  await assertRouteClean(page, setup, scenario);
});

test('user announcements render English safe content on the real list and detail routes', async ({
  context,
  page,
}) => {
  const scenario: Scenario = {
    station: 'user',
    role: 'user',
    locale: 'en',
    theme: 'dark',
    viewport: 'desktop',
  };
  const setup = await prepare(context, page, scenario);
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/announcements?page=1&page_size=20',
    body: {
      data: [userAnnouncement('en', { detail: false })],
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
    },
  });
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: `/api/announcements/${ANNOUNCEMENT_ID}`,
    body: userAnnouncement('en', { detail: true }),
  });

  await page.goto(`${USER_ORIGIN}/announcements`);
  await expect(page.getByText('English authority notice')).toBeVisible();
  await page.locator(`a[href="/announcements/${ANNOUNCEMENT_ID}"]`).click();
  await expect(page).toHaveURL(`${USER_ORIGIN}/announcements/${ANNOUNCEMENT_ID}`);
  await expect(page.getByRole('heading', { name: 'Safe content' })).toBeVisible();
  const documentation = page.getByRole('link', { name: 'Documentation' });
  await expect(documentation).toHaveAttribute('href', 'https://docs.example.test/notice');
  await expect(documentation).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(page.locator('.nb-announcement-body script')).toHaveCount(0);
  await assertRouteClean(page, setup, scenario);
});

test('user announcement detail explains the Chinese-to-English authority fallback', async ({
  context,
  page,
}) => {
  const scenario: Scenario = {
    station: 'user',
    role: 'user',
    locale: 'zh',
    theme: 'light',
    viewport: 'narrow',
  };
  const setup = await prepare(context, page, scenario);
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: `/api/announcements/${ANNOUNCEMENT_ID}`,
    body: userAnnouncement('zh', { detail: true, fallback: true }),
  });

  await page.goto(`${USER_ORIGIN}/announcements/${ANNOUNCEMENT_ID}`);
  await expect(page.locator('.inline-notice')).toContainText('英文');
  await expect(page.getByRole('heading', { name: 'Fallback content' })).toBeVisible();
  await expect(page.locator('.nb-announcement-body script')).toHaveCount(0);
  await assertRouteClean(page, setup, scenario);
});

test('cleanup status and dates stay distinct across resolution filters', async ({
  context,
  page,
}) => {
  const scenario: Scenario = {
    role: 'admin',
    station: 'admin',
    locale: 'zh',
    theme: 'dark',
    viewport: 'desktop',
  };
  const setup = await prepare(context, page, scenario);
  for (const paused of [false, true]) {
    const alert = {
      id: '2',
      kind: 'worker_checkpoint_failed',
      message: 'Account lifecycle worker failed: internal_retryable',
      ref: 'lifecycle_retention_v1',
      subject_user_id: null,
      created_at: 1799999990,
      resolved: paused,
      resolved_at: paused ? 1800000010 : null,
    };
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/alerts/2',
      body: {
        alert,
        context_version: 1,
        occurred_facts: [
          { key: 'worker_module', value: 'account_lifecycle' },
          { key: 'worker_stage', value: 'retention' },
          { key: 'worker_domain', value: 'lake_notes' },
          { key: 'safe_error_code', value: 'internal_retryable' },
          { key: 'worker_failure', value: 'lake_notes / deadline_exceeded' },
        ],
        targets: [
          {
            kind: 'worker_checkpoint',
            id: alert.ref,
            available: true,
            status: paused ? 'partially_blocked' : 'scheduled',
          },
        ],
        current_state: [
          { key: 'last_error_class', value: paused ? 'invariant_violation' : '' },
          ...(paused
            ? [
                { key: 'worker_failure', value: 'lake_notes / deadline_exceeded' },
                { key: 'worker_failure', value: 'audits / invariant_violation' },
              ]
            : []),
          { key: 'attempt_count', value: paused ? '2' : '0' },
          { key: 'last_success_at', value: '1800000000' },
          { key: 'next_attempt_at', value: '1800021600' },
        ],
        related_logs: null,
        resolution_kind: paused ? 'manual' : '',
      },
    });
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: `/admin/api/alerts?resolved=${paused}&page=1&page_size=20`,
      body: {
        data: [
          {
            id: '1',
            kind: 'issue_projection_incomplete',
            message: '问题记录尚未完整汇总，请查看详情。',
            ref: null,
            subject_user_id: '2',
            created_at: 1800000000,
            resolved: paused,
            resolved_at: paused ? 1800000010 : null,
          },
          alert,
        ],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '2', total_pages: '1' },
        maintenance: {
          headers: {
            used_bytes: paused ? 1048576 : 0,
            budget_bytes: 1048576,
            remaining_bytes: paused ? 0 : 1048576,
            near_limit: paused,
          },
          retention: {
            status: paused ? 'partially_blocked' : 'scheduled',
            revision: paused ? '8' : undefined,
            last_success_at: 1800000000,
            next_attempt_at: 1800021600,
            failures: paused
              ? [
                  { domain: 'lake_notes', code: 'deadline_exceeded' },
                  { domain: 'audits', code: 'invariant_violation' },
                ]
              : [],
          },
        },
      },
    });
    await page.goto(`${ADMIN_ORIGIN}/alerts?resolved=${paused}`);
    await expect(page.getByRole('cell', { name: '后台任务执行失败', exact: true })).toBeVisible();
    if (paused) await expect(page.getByText('垂钓手记 · 执行超时')).toBeVisible();
    const schedule = page.locator('.alerts-schedule');
    await expect(schedule).toContainText('上次全部完成');
    await expect(schedule).toContainText('下次调度');
    await expect(page.getByRole('button', { name: '恢复清理' })).toHaveCount(paused ? 1 : 0);
    if (paused) await expect(page.getByRole('link', { name: '查看容量设置' })).toBeVisible();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      if (width === 1280) {
        const title = page.getByRole('cell', { name: '问题汇总不全' });
        expect(
          await title.evaluate((cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return range.getClientRects().length;
          }),
        ).toBe(1);
        if (paused) {
          const kind = (await page.getByLabel('告警类型').boundingBox())!;
          const reset = (await page
            .getByRole('button', { name: '重置', exact: true })
            .boundingBox())!;
          expect(Math.abs(reset.y - kind.y)).toBeLessThan(2);
          expect(reset.x).toBeGreaterThan(kind.x + kind.width);
        }
      }
      const boxes = await schedule
        .locator('span')
        .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
      for (let i = 1; i < boxes.length; i++) {
        const previous = boxes[i - 1];
        const current = boxes[i];
        expect(
          Math.max(current.left - previous.right, current.top - previous.bottom),
        ).toBeGreaterThanOrEqual(4);
      }
      await assertRouteClean(page, setup, scenario);
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path:
            process.env.NONBIRI_VISUAL_DIR +
            `/cleanup-${paused ? 'paused' : 'scheduled'}-${width}.png`,
        });
      await page.getByRole('button', { name: '详情', exact: true }).last().click();
      const close = page.getByRole('button', { name: '关闭详情', exact: true });
      await expect(close).toBeVisible();
      await expect(page.getByText(paused ? /管理员手动处理/ : /这项任务已恢复正常/)).toBeVisible();
      await expect(page.getByText('垂钓手记 · 执行超时', { exact: true }).last()).toBeVisible();
      if (paused) {
        const drawer = page.getByRole('dialog');
        await expect(drawer.getByRole('button', { name: '恢复清理' })).toBeVisible();
        await expect(drawer.getByText('需手动恢复', { exact: true }).locator('..')).toContainText(
          '管理操作记录 · 一致性检查失败',
        );
        await expect(drawer.getByText('自动重试', { exact: true }).locator('..')).toContainText(
          '垂钓手记 · 执行超时',
        );
        await expect(drawer.getByText('下次调度', { exact: true })).toBeVisible();
      }
      await expect(page.getByText('临时错误', { exact: true })).toBeVisible();
      await expect(page.getByText('internal_retryable', { exact: true })).toHaveCount(0);
      await assertRouteClean(page, setup, scenario);
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path:
            process.env.NONBIRI_VISUAL_DIR +
            `/cleanup-detail-${paused ? 'paused' : 'scheduled'}-${width}.png`,
        });
      await close.click();
      await expect(close).toHaveCount(0);
    }
  }
  await page.getByRole('button', { name: '重置', exact: true }).click();
  await expect(page.getByLabel('解决状态')).toHaveValue('false');
  await expect(page.getByRole('button', { name: '重置', exact: true })).toHaveCount(0);
  await expect(page.locator('.alerts-schedule')).toContainText('按计划运行');
  await withEnlargedView(page, 320, 'text', async () => {
    for (const name of ['解决状态', '告警类型']) {
      const select = page.getByLabel(name, { exact: true });
      await assertReadableSelection(select);
      const sizes = await select.evaluate((el) => {
        const caption = el.closest('.nb-field')!.querySelector('.nb-field__label')!;
        return {
          label: parseFloat(getComputedStyle(caption).fontSize),
          value: parseFloat(getComputedStyle(el.nextElementSibling!).fontSize),
        };
      });
      expect(sizes.value).toBeGreaterThanOrEqual(sizes.label);
    }
  });
  await assertRouteClean(page, setup, scenario);
});

test('administrator dashboard accepts the runtime activity day contract', async ({
  context,
  page,
}) => {
  const scenario: Scenario = {
    station: 'admin',
    role: 'admin',
    locale: 'zh',
    theme: 'light',
    viewport: 'desktop',
  };
  const setup = await prepare(context, page, scenario);
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/usage?group_by=site',
    body: {
      total_requests: '0',
      total_uncached_input_tokens: '0',
      total_cache_write_input_tokens: '0',
      total_cache_read_input_tokens: '0',
      total_output_tokens: '0',
      total_prompt_tokens: '0',
      total_completion_tokens: '0',
      total_unknown_usage_requests: '0',
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/activity?limit=50',
    body: {
      enabled: true,
      data: [
        {
          day: 1_788_451_200,
          product_active: true,
          api_requests: '0',
          uncached_input_tokens: '0',
          cache_write_input_tokens: '0',
          cache_read_input_tokens: '0',
          output_tokens: '0',
          checkins: '1',
          game_checkins: '0',
          console_writes: '0',
          game_active: false,
          game_rounds: '0',
          distinct_product_users: null,
        },
      ],
      next_cursor: null,
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/site-config',
    body: {
      revision: '32',
      values: { site_timezone_offset_minutes: 480, unrelated_setting: true },
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
    body: {
      data: [],
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/overview/endpoints?page=1&page_size=20',
    body: {
      data: [],
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
    },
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

  await page.goto(`${ADMIN_ORIGIN}/`);
  await expect(page.getByRole('link', { name: '查看活跃人数' })).toHaveAttribute(
    'href',
    '/activity-stats',
  );
  await expect(page.getByRole('link', { name: '查看积分收支' })).toHaveAttribute(
    'href',
    '/economy-audit',
  );
  const activity = page
    .locator('.nb-fold')
    .filter({ has: page.locator('summary').filter({ hasText: '近期签到与游戏记录' }) });
  await activity.locator('summary').click();
  await expect(activity).toBeVisible();
  await expect(page.getByText('2026-09-04')).toBeVisible();
  await expect(page.getByText('有活动')).toBeVisible();
  await expect(page.getByText('无活动')).toBeVisible();
  await expect(page.getByText('出了点问题')).toHaveCount(0);
  await assertRouteClean(page, setup, scenario);
});

test('administrator activities route reads the singleton and unbound Thursday pools', async ({
  context,
  page,
}) => {
  const scenario: Scenario = {
    station: 'admin',
    role: 'admin',
    locale: 'zh',
    theme: 'dark',
    viewport: 'narrow',
  };
  const setup = await prepare(context, page, scenario);
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/credit-fund',
    body: {
      ...creditFund,
      thursday: { id: `pol_${'P'.repeat(21)}A`, balance_milli: '0', can_in: true, can_out: true },
    },
  });

  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/activities/config',
    body: {
      revision: '5',
      master_enabled: true,
      loan_enabled: false,
      loan_tiers: ['10000', '100000', '1000000'],
      loan_a: '0.9',
      loan_b: '1.3',
      welfare: { enabled: true, threshold: '12345678901234567890', cap: '22345678901234567890' },
      thursday: { enabled: true },
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/activities/thursday',
    body: { period: null },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/pools?page=1&page_size=20',
    body: {
      data: [
        {
          id: `pol_${'P'.repeat(21)}A`,
          pool_type: 'thursday',
          period_id: null,
          period_date: null,
          state: 'open',
          revision: '1',
          balance: '0',
          created_at: 1_800_000_000,
          closed_at: null,
        },
      ],
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
    },
  });

  await page.goto(`${ADMIN_ORIGIN}/activities`);
  await expect(page.locator('input[value="12345678901234567890"]')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: '星期四活动池' })).toContainText('已开放');
  await expect(page.getByText('尚未绑定周期')).toBeVisible();
  await expect(page.getByRole('link', { name: '划转积分', exact: true })).toHaveAttribute(
    'href',
    '/credit-fund#thursday',
  );
  await expect(page.getByRole('link', { name: '调配低保池', exact: true })).toHaveAttribute(
    'href',
    '/credit-fund#welfare',
  );
  await expect(
    page.getByRole('status').filter({ hasText: '暂时没有待开或待恢复的活动' }),
  ).toBeVisible();
  await assertRouteClean(page, setup, scenario);
});

test('administrator report inbox opens an authoritative empty case detail', async ({
  context,
  page,
}) => {
  const scenario: Scenario = {
    station: 'admin',
    role: 'admin',
    locale: 'en',
    theme: 'light',
    viewport: 'desktop',
  };
  const setup = await prepare(context, page, scenario);
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/reports/badge',
    body: {
      total: '1',
      by_status: { pending_indexing: '0', pending_review: '1', approved_processing: '0' },
    },
  });
  const privateFilter = 'reported.example.test';
  for (const query of ['', 'search=' + privateFilter + '&']) {
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/reports?' + query + 'page=1&page_size=20',
      body: {
        data: [reportSummary],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
      },
    });
  }
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: `/admin/api/reports/${REPORT_ID}?materials_page=1&materials_page_size=20`,
    body: {
      ...reportSummary,
      materials: { data: [], next_cursor: null },
      materials_pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
      decision: null,
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: `/admin/api/reports/${REPORT_ID}/targets?page=1&page_size=20`,
    body: {
      data: [],
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
    },
  });

  await page.goto(`${ADMIN_ORIGIN}/reports`);
  await withEnlargedView(page, 320, 'text', async () => {
    const stats = page.locator('.reports-stats button');
    await expect(stats).toHaveCount(4);
    await expectWholeWords(stats);
    await expectControlsInFrame(stats, '.reports-stats');
  });
  const filter = page.getByRole('searchbox', {
    name: 'Search report ID, connector or service URL',
  });
  await filter.fill(privateFilter);
  await Promise.all([
    page.waitForResponse(
      (response) => new URL(response.url()).searchParams.get('search') === privateFilter,
    ),
    filter.press('Enter'),
  ]);
  expect(page.url()).not.toContain(privateFilter);
  await expect(page.getByText('https://reported.example.test/v1')).toBeVisible();
  await page.locator(`a[href="/reports/${REPORT_ID}"]`).click();
  await expect(page).toHaveURL(`${ADMIN_ORIGIN}/reports/${REPORT_ID}`);
  await expect(page.getByText('https://reported.example.test/v1')).toBeVisible();
  await expect(page.locator('.empty-state')).toHaveCount(2);
  await page.getByRole('link', { name: 'Back to report inbox' }).click();
  await expect(filter).toHaveValue(privateFilter);
  await page.reload();
  await expect(filter).toHaveValue(privateFilter);
  expect(page.url()).not.toContain(privateFilter);
  await assertRouteClean(page, setup, scenario);
});

test('administrator announcement list opens the strict published authority detail', async ({
  context,
  page,
}) => {
  const scenario: Scenario = {
    station: 'admin',
    role: 'admin',
    locale: 'zh',
    theme: 'dark',
    viewport: 'desktop',
  };
  const setup = await prepare(context, page, scenario);
  const privateFilter = 'authority';
  for (const query of ['', 'title=' + privateFilter + '&']) {
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/announcements?' + query + 'page=1&page_size=20',
      body: {
        data: [adminAnnouncement],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
      },
    });
  }
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: `/admin/api/announcements/${ANNOUNCEMENT_ID}`,
    body: adminAnnouncement,
  });

  await page.goto(`${ADMIN_ORIGIN}/announcements`);
  await page.getByRole('button', { name: '创建草稿', exact: true }).click();
  const newTitle = page.getByLabel('中文标题', { exact: true });
  await newTitle.fill('未保存的标题');
  const filter = page.getByRole('searchbox', { name: '搜索公告标题' });
  await filter.fill(privateFilter);
  await Promise.all([
    page.waitForResponse(
      (response) => new URL(response.url()).searchParams.get('title') === privateFilter,
    ),
    filter.press('Enter'),
  ]);
  expect(page.url()).not.toContain(privateFilter);
  const row = page.locator('tr').filter({ hasText: 'Administrator authority draft' });
  await expect(row).toBeVisible();
  await expect(newTitle).toHaveValue('未保存的标题');
  await row.locator('button').click();
  const leave = page.getByRole('alertdialog');
  await leave.getByRole('button', { name: '留在这里' }).click();
  await expect(newTitle).toHaveValue('未保存的标题');
  await expect(filter).toHaveValue(privateFilter);
  await row.locator('button').click();
  await leave.getByRole('button', { name: '离开页面' }).click();
  await expect(page).toHaveURL(`${ADMIN_ORIGIN}/announcements/${ANNOUNCEMENT_ID}`);
  await expect(page.locator('input[value="Administrator authority draft"]')).toBeVisible();
  await expect(page.getByText('Published safe body.')).toBeVisible();
  await expect(page.locator('.nb-announcement-body script')).toHaveCount(0);
  await page.getByRole('link', { name: '返回公告列表' }).click();
  await expect(filter).toHaveValue(privateFilter);
  await page.reload();
  await expect(filter).toHaveValue(privateFilter);
  expect(page.url()).not.toContain(privateFilter);
  await assertRouteClean(page, setup, scenario);
});

for (const locale of ['zh', 'en'] as const) {
  test(`database and disk readings stay distinct (${locale})`, async ({ context, page }) => {
    const scenario: Scenario = {
      station: 'admin',
      role: 'admin',
      locale,
      theme: locale === 'zh' ? 'dark' : 'light',
      viewport: 'desktop',
    };
    const setup = await prepare(context, page, scenario);
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
      body: {
        data: [],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
        maintenance: {
          storage: {
            page_bytes: 18149818368,
            reusable_bytes: 4993601536,
            main_file_bytes: 18149744640,
            wal_file_bytes: locale === 'zh' ? 2401088 : 0,
            volume_available_bytes: locale === 'zh' ? 29658595328 : 0,
          },
          retention: {
            status: 'scheduled',
            last_success_at: 1800000000,
            next_attempt_at: 1800021600,
          },
        },
      },
    });
    await page.goto(`${ADMIN_ORIGIN}/alerts`);
    const toggle = page.getByRole('button', {
      name: locale === 'zh' ? /数据库空间/ : /Database space/,
    });
    const panel = page.getByRole('region', {
      name: locale === 'zh' ? '数据库空间' : 'Database space',
    });
    await expect(toggle).toContainText(locale === 'zh' ? '29.66 GB' : '0 B');
    await page.setViewportSize({ width: 1440, height: 960 });
    const lookup = page.getByRole('textbox', {
      name: locale === 'zh' ? '查找管理页面' : 'Find a page',
    });
    await lookup.fill(locale === 'zh' ? '磁盘' : 'disk');
    await lookup.press('Enter');
    await expect(panel).toContainText('13.16 GB');
    await toggle.press('Enter');
    await expect(panel).toBeHidden();
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.press('Enter');
      await expect(panel).toContainText('13.16 GB');
      await expect(panel).toContainText('4.99 GB');
      await expect(panel).toContainText(locale === 'zh' ? '2.4 MB' : '0 B');
      await assertRouteClean(page, setup, scenario);
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: process.env.NONBIRI_VISUAL_DIR + `/alert-space-${locale}-${width}.png`,
        });
      await toggle.press('Space');
      await expect(panel).toBeHidden();
    }
  });
}
