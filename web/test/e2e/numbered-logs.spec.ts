import { resolve } from 'node:path';
import { expect, test, type Page } from './test';
import {
  clickDisclosure,
  expectControlsInFrame,
  expectWholeWords,
  expectSingleLineActions,
  withEnlargedView,
} from '../controls';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertVisibleTabRoundTrip,
  collectConsoleViolations,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';

type Role = 'admin' | 'user' | 'steward';
function logExportControl(page: Page, role: Role, format: string) {
  return page.locator(
    role === 'admin'
      ? '.log-export a[download][href*="export.' + format + '"]'
      : '.log-export button[data-download="' + format + '"]',
  );
}
const usage = {
  uncached_input_tokens: '0',
  cache_write_input_tokens: '0',
  cache_read_input_tokens: '0',
  output_tokens: '1',
  total_tokens: '1',
  usage_unknown: false,
  charge: '0',
};
const requestID = (index: number) => `req_${String(index).padStart(21, '0')}Q`;
const copy = {
  en: {
    details: 'Details',
    close: 'Close',
    size: 'Items per page',
    jump: 'Go to page',
    go: 'Go',
    previous: 'Previous',
  },
  zh: {
    details: '详情',
    close: '关闭',
    size: '每页条数',
    jump: '跳转页码',
    go: '跳转',
    previous: '上一页',
  },
};

async function expectPageToFit(page: Page) {
  const overflow = await page.evaluate(() => {
    const width = document.documentElement.scrollWidth;
    if (width <= innerWidth) return null;
    const elements = [...document.querySelectorAll('body *')]
      .filter((element) => {
        const right = element.getBoundingClientRect().right;
        return right > innerWidth && right <= width + 1 && element.checkVisibility();
      })
      .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)
      .slice(0, 6)
      .map((element) => ({
        tag: element.tagName.toLowerCase(),
        class: element.className,
        parent: element.parentElement?.className,
        text: element.textContent?.trim().slice(0, 28),
        right: Math.round(element.getBoundingClientRect().right),
      }));
    return { viewport: innerWidth, width, elements };
  });
  expect(overflow).toBeNull();
}

function row(role: Role, index: number, charity = false) {
  const common = {
    id: requestID(index),
    route_kind:
      role === 'steward' || charity
        ? index % 2
          ? 'charity_embeddings'
          : 'charity_chat_completions'
        : index % 2
          ? 'openai_embeddings'
          : 'openai_chat_completions',
    phase: 'handler' as const,
    rejection_stage: null,
    rejection_reason: null,
    request_method: null,
    request_path: null,
    caller_result_class: 'success',
    caller_status: 200,
    caller_error_code: null,
    started_at: 1_800_000_000,
    completed_at: 1_800_000_001,
    usage:
      index % 2
        ? { ...usage, uncached_input_tokens: '1', output_tokens: '0', usage_unknown: index === 21 }
        : usage,
  };
  if (role === 'admin')
    return {
      ...common,
      user_id: '7',
      caller_identity: null,
      attempt_count: '23',
      usage_total_mismatch: false,
    };
  if (role === 'steward')
    return {
      ...common,
      user_id: '7',
      caller_identity: { discord_nickname: 'Shared caller', discord_id: '111111111111111111' },
      attempt_count: '23',
      usage_total_mismatch: false,
    };
  return {
    ...common,
    model: 'saved-model-with-a-long-readable-name',
    ...(charity ? {} : { attempt_count: '23' }),
  };
}

function attempt(role: Role, index: number) {
  return {
    attempt_seq: String(index),
    result_kind: 'response',
    endpoint_key_id: '2',
    endpoint_base_url: 'https://api.example.test/' + 'long-segment/'.repeat(12),
    connector_type: 'openai-compatible',
    upstream_model_id: `upstream-${index}`,
    status_code: 200,
    upstream_code: null,
    diag: null,
    usage,
    ...(role === 'user' ? {} : { usage_total_mismatch: false }),
    started_at: 1_800_000_000,
    completed_at: 1_800_000_001,
    ...(role === 'user' ? { endpoint_note: 'Personal endpoint', key_note: 'Personal key' } : {}),
  };
}

function windowFor(total: number, page: number, size: number) {
  const pages = Math.max(1, Math.ceil(total / size));
  const actual = Math.min(page, pages);
  return {
    page: String(actual),
    page_size: size,
    total_items: String(total),
    total_pages: String(pages),
  };
}

async function prepare(page: Page, role: Role, locale: 'en' | 'zh', width: number) {
  const station = role === 'admin' ? 'admin' : 'user';
  const origin = station === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
  const guard = collectConsoleViolations(page);
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript((lang) => {
    localStorage.setItem('nb.lang', lang);
    localStorage.setItem('nb.theme', lang === 'zh' ? 'dark' : 'light');
  }, locale);
  await mockPublicConfig(page, station);
  await mockRoleSession(page, station, role === 'steward' ? 'level6' : role);
  if (station === 'user') {
    const session = userSession(role === 'steward' ? 'level6' : 'user');
    session.user.lang = locale;
    for (const path of ['/api/session', '/api/me'])
      await mockJson(page, { origin, method: 'GET', path, body: session });
  } else
    await mockJson(page, {
      origin,
      method: 'GET',
      path: '/admin/api/maintenance',
      body: { enabled: false, revision: '1' },
    });
  await mockJson(page, {
    origin,
    method: 'GET',
    path: station === 'admin' ? '/admin/api/time-zones' : '/api/time-zones',
    body: { version: 'go1.26.6-zoneinfo', zones: ['UTC'] },
  });
  return { origin, guard };
}

for (const locale of ['zh', 'en'] as const) {
  test(`steward result badges keep longer words together under zoom (${locale})`, async ({
    page,
  }) => {
    const { origin, guard } = await prepare(page, 'steward', locale, 390);
    const cases = [
      [
        429,
        'rate_limited',
        'model',
        'the model connection has reached both its per-minute and concurrent request limits',
      ],
      [
        429,
        'rate_limited',
        'model',
        'the model connections were unavailable for different reasons',
      ],
      [
        503,
        'service_unavailable',
        'model',
        'the request deadline expired while waiting for a model connection',
      ],
      [503, 'unbound_model', 'model', 'the model usage budget could not cover this request'],
      [500, 'internal', 'request', 'the accounting service has no room for a new reservation'],
      [
        503,
        'service_unavailable',
        'request',
        'the accounting service was busy while processing this request',
      ],
    ] as const;
    const data = cases.map(([caller_status, caller_error_code, field, reason], index) => ({
      ...row('steward', 2),
      id: requestID(index + 1),
      caller_result_class: 'failed',
      attempt_count: '0',
      usage: { ...usage, total_tokens: '0', output_tokens: '0' },
      caller_status,
      caller_error_code,
      requested_streaming: [null, true, false][index % 3],
      rejection_detail: { field, reason },
    }));
    await page.route(origin + '/api/steward/logs?*', (route) =>
      route.fulfill({
        json: { data, next_cursor: null, pagination: windowFor(data.length, 1, 20) },
      }),
    );
    await page.goto(origin + '/steward?tab=logs&from=&to=');
    const badges = page.locator('.log-table .log-result .nb-badge');
    const zh = locale === 'zh';
    await expect(badges).toHaveText(
      zh
        ? [/频率和并发/, /多种原因/, /等待模型连接/, /额度不足/, /预留空间不足/, /记账服务繁忙/]
        : [
            /concurrency/,
            /different reasons/,
            /waiting for a model connection/,
            /model quota/,
            /accounting reservation/,
            /Accounting service busy/,
          ],
    );
    const modes = page.locator('.log-model__kind');
    await expect(modes.first()).toContainText(zh ? '请求方式未知' : 'Request mode unknown');
    await withEnlargedView(page, 280, 'both', async () => {
      await expectWholeWords(
        badges,
        '[A-Za-z]{3,}|429|503|500|模型|连接|频率|并发|上限|多种|原因|不可用|额度|预留|空间|不足|繁忙|等待|超时',
      );
      if (zh) await expectWholeWords(modes, '请求|方式|未知|非流式|流式');
      await expectPageToFit(page);
    });
    guard.assertNone();
  });
}
test('a narrow log filter keeps the entire site UTC offset together', async ({ page }) => {
  const { origin, guard } = await prepare(page, 'steward', 'zh', 390);
  await mockJson(page, {
    origin,
    method: 'GET',
    path: '/api/steward/time-context',
    body: { mode: 'site', offset_minutes: -210 },
  });
  await page.route(origin + '/api/steward/logs?*', (route) =>
    route.fulfill({ json: { data: [], next_cursor: null, pagination: windowFor(0, 1, 20) } }),
  );
  await page.goto(origin + '/steward?tab=logs&from=&to=');
  const notice = page.locator('.log-filters .time-context-notice');
  await expect(notice).toContainText('UTC-03:30');
  await withEnlargedView(page, 320, 'both', async () => {
    await expectWholeWords(notice, 'UTC-03:30');
  });
  guard.assertNone();
});

for (const locale of ['zh', 'en'] as const) {
  test('steward can read and cancel a log refresh under zoom in ' + locale, async ({ page }) => {
    const { origin, guard } = await prepare(page, 'steward', locale, 390);
    const job = { status: 'running', search_id: 'refresh' };
    const list = { data: [row('steward', 2)], next_cursor: null, pagination: windowFor(1, 1, 20) };
    let reads = 0;
    await page.route(origin + '/api/steward/logs?*', (route) =>
      ++reads === 2 ? route.fulfill({ status: 202, json: job }) : route.fulfill({ json: list }),
    );
    await page.route(origin + '/api/steward/log-searches/refresh**', (route) =>
      route.request().method() === 'DELETE'
        ? route.fulfill({ status: 204 })
        : route.fulfill({ status: 202, json: job }),
    );
    await page.goto(origin + '/steward?tab=logs&from=&to=');
    const tools = page.locator('.log-results-tools');
    const feedback = tools.locator('[data-log-search-state]');
    const action = feedback.getByRole('button');
    await expect(feedback).toHaveAttribute('data-log-search-state', 'complete');
    await tools.getByRole('button', { name: locale === 'zh' ? '刷新' : 'Refresh' }).click();
    await expect(feedback).toHaveAttribute('data-log-search-state', 'long');
    await expect(feedback).toContainText(locale === 'zh' ? '上一次' : 'earlier results');
    await withEnlargedView(page, 280, 'both', async () => {
      const trigger = tools.locator('.log-export summary');
      await trigger.press('Enter');
      await expectWholeWords(tools.locator('.log-export button'));
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
    });
    await withEnlargedView(page, 320, 'both', async () => {
      await expectWholeWords(tools.locator('[data-log-search-state], .log-results-notice'));
      if (locale === 'zh') await expectSingleLineActions(action);
      await action.click();
      await expect(feedback).toHaveAttribute('data-log-search-state', 'canceled');
      if (locale === 'zh') await expectSingleLineActions(action);
      await action.click();
    });
    await expect(feedback).toHaveAttribute('data-log-search-state', 'complete');
    await expect(tools.locator('.log-results-notice')).toHaveCount(0);
    expect(reads).toBe(3);
    guard.assertNone();
  });
}

for (const role of ['user', 'admin', 'steward'] as const) {
  if (role !== 'user') {
    test(role + ' can read and close missing log records inside the panel', async ({ page }) => {
      const { origin, guard } = await prepare(page, role, role === 'steward' ? 'zh' : 'en', 390);
      const api = role === 'admin' ? '/admin/api' : '/api/steward';
      await page.route(origin + api + '/logs?*', (route) =>
        route.fulfill({
          headers: { 'X-Nonbiri-Log-Window': '1799999101,1800000001' },
          json: { data: [row(role, 1)], next_cursor: null, pagination: windowFor(1, 1, 20) },
        }),
      );
      await mockJson(page, {
        origin,
        method: 'GET',
        path: api + '/logs/diagnostic-capacity',
        body: {
          budget_bytes: 2097152,
          used_bytes: 1000,
          capacity_omissions: 2,
          unavailable: 0,
          current_missing: 1,
        },
      });
      const reads: string[] = [];
      await page.route(origin + api + '/diagnostics?*', (route) => {
        const params = new URL(route.request().url()).searchParams;
        reads.push(params.get('storage') + ' ' + params.get('lookback_hours'));
        return route.fulfill({
          json: { data: [], next_before: null, from: 1800000001 - 30 * 86400, to: 1800000001 },
        });
      });
      await page.goto(origin + (role === 'admin' ? '/logs' : '/steward?tab=logs'));
      const fold = page.locator('.log-storage');
      await fold.locator('details > summary').first().click();
      const toggle = fold.locator('.nb-fold__body > button').first();
      const check = async () => {
        await expectControlsInFrame(toggle, '.log-storage');
        await expectWholeWords(toggle, '[A-Za-z]{3,}|查看|收起|保存|记录');
      };
      await withEnlargedView(page, 390, 'page', async () => {
        await check();
        expect(reads).toHaveLength(0);
        await toggle.click();
        await expect(fold.locator('.independent-diagnostics')).toBeVisible();
        await expect.poll(() => reads).toEqual(['missing 720']);
        await check();
      });
      await withEnlargedView(page, 320, 'both', async () => {
        await check();
        await expectControlsInFrame(fold.locator('.independent-diagnostics'), '.log-storage');
        await toggle.click();
        await expect(fold.locator('.independent-diagnostics')).toHaveCount(0);
        await check();
      });
      guard.assertNone();
    });
  }

  test(
    role + ' keeps log downloads inside a narrow screen at large text sizes',
    async ({ page }) => {
      const locale = role === 'steward' ? 'zh' : 'en';
      const { origin, guard } = await prepare(page, role, locale, 320);
      const path =
        role === 'user' ? '/api/logs' : role === 'admin' ? '/admin/api/logs' : '/api/steward/logs';
      await page.route(origin + path + '?*', async (route) =>
        route.fulfill({
          headers: { 'X-Nonbiri-Log-Window': '1799999101,1800000001' },
          json: { data: [row(role, 1)], next_cursor: null, pagination: windowFor(1, 1, 20) },
        }),
      );
      await page.goto(origin + (role === 'steward' ? '/steward?tab=logs' : '/logs'));
      const trigger = page.locator('.log-export summary');
      const panel = page.locator('.log-export .nb-more__menu');
      await expect(trigger).toBeVisible();
      const visibleTargets = () =>
        panel.evaluate((node) =>
          Array.from(node.querySelectorAll('button, a[download]'), (item) => {
            const r = item.getBoundingClientRect();
            return item.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          }),
        );
      for (const mode of ['page', 'both'] as const) {
        await withEnlargedView(page, 568, mode, async () => {
          await page.setViewportSize({ width: 568, height: 320 });
          await trigger.evaluate((node) =>
            node.scrollIntoView({ block: 'center', behavior: 'instant' }),
          );
          await trigger.click();
          expect(await visibleTargets()).toEqual([true, true]);
          expect(
            await panel.evaluate((el) => el.scrollHeight - el.clientHeight),
          ).toBeLessThanOrEqual(1);
          await page.keyboard.press('Escape');
          await expect(trigger).toBeFocused();
          await expect(panel).toBeHidden();
        });
      }
      await withEnlargedView(page, 320, 'both', async () => {
        const tools = page.locator('.log-results-tools');
        await expectControlsInFrame(
          tools.locator('.log-results-actions > button, summary'),
          '.log-results-tools',
        );
        await trigger.evaluate((node) =>
          node.scrollIntoView({ block: 'center', behavior: 'instant' }),
        );
        await trigger.press('Enter');
        expect(await visibleTargets()).toEqual([true, true]);
        const formats = panel.locator('button, a[download]');
        await expect(formats).toHaveCount(2);
        await expectControlsInFrame(formats, '.log-panel');
        await expectWholeWords(formats);
        await page.keyboard.press('Escape');
        await expect(trigger).toBeFocused();
        await expect(panel).toBeHidden();
      });
      await page.evaluate(() => document.fonts.ready);
      for (const [width, height, font] of [
        [320, 568, 28],
        [568, 320, 20],
      ]) {
        await page.setViewportSize({ width, height });
        await trigger.evaluate((node, f) => {
          document.documentElement.style.fontSize = f + 'px';
          node.scrollIntoView({ block: 'center', behavior: 'instant' });
        }, font);
        await trigger.press('Enter');
        await expect(panel).toBeVisible();
        const bounds = await panel.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
        // Tab can scroll a clipped item into view. Check the initial tap
        // targets before moving focus or scrolling the menu.
        expect(await visibleTargets()).toEqual([true, true]);
        if (locale === 'zh' && width === 320) {
          for (const format of ['csv', 'json']) {
            const rows = await logExportControl(page, role, format).evaluate((item) => {
              const text = item.firstChild!;
              const range = document.createRange();
              range.selectNodeContents(text);
              range.setStart(text, text.textContent!.indexOf('（'));
              return new Set(Array.from(range.getClientRects(), (box) => Math.round(box.top))).size;
            });
            expect(rows).toBe(1);
          }
        }
        // A layout change above the open disclosure can move both targets
        // outside the viewport without causing any horizontal overflow.
        if (width > height) {
          await page.setViewportSize({ width: height, height: width });
          await expect.poll(visibleTargets, { timeout: 2000 }).toEqual([true, true]);
        }
        for (const format of ['csv', 'json']) {
          const action = logExportControl(page, role, format);
          await page.keyboard.press('Tab');
          await expect(action).toBeFocused();
          await expect
            .poll(() =>
              action.evaluate((item) => {
                const box = item.getBoundingClientRect();
                return (
                  item.scrollWidth <= item.clientWidth + 1 &&
                  item.contains(
                    document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
                  )
                );
              }),
            )
            .toBe(true);
        }
        await page.keyboard.press('Escape');
        await expect(panel).toBeHidden();
        await expect(trigger).toBeFocused();
        await expect(trigger).toBeInViewport({ ratio: 0.95 });
        await expect
          .poll(() =>
            trigger.evaluate((el) => {
              const r = el.getBoundingClientRect();
              return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            }),
          )
          .toBe(true);
      }
      guard.assertNone();
    },
  );

  test(
    role + ' filters cancelled requests by service and keeps the selection in exports',
    async ({ page }) => {
      const locale = role === 'admin' ? 'zh' : 'en';
      const { origin, guard } = await prepare(page, role, locale, 320);
      const path =
        role === 'user' ? '/api/logs' : role === 'admin' ? '/admin/api/logs' : '/api/steward/logs';
      const screen = role === 'steward' ? '/steward?tab=logs&' : '/logs?';
      const queries: URLSearchParams[] = [];
      await page.route(origin + path + '?*', async (route) => {
        const query = new URL(route.request().url()).searchParams;
        queries.push(query);
        const data = [
          { ...row(role, 1), caller_result_class: 'cancelled', caller_status: null },
          row(role, 3),
        ].filter((r) => !query.has('outcome') || r.caller_result_class === query.get('outcome'));
        await route.fulfill({
          json: { data, next_cursor: null, pagination: windowFor(data.length, 1, 10) },
        });
      });
      const expected: Record<string, string> = {
        operation: 'embeddings',
        ...(role === 'user' ? {} : { error_phase: 'wait_headers' }),
      };
      await page.goto(origin + screen + new URLSearchParams({ ...expected, page_size: '10' }));
      const outcome = page.getByTestId('log-filters').locator('select[name=outcome]');
      await expect(outcome).toHaveValue('');
      await expect(page.locator('[data-log-search-state=complete]')).toBeVisible();
      await outcome.selectOption('cancelled');
      const label = locale === 'zh' ? '已取消' : 'Cancelled';
      await expect(outcome.locator('option:checked')).toHaveText(label);
      await expect(page.locator('.log-table [data-inspect-id]')).toHaveCount(1);
      await expect(page.locator('.log-table')).toContainText(label);
      expect(Object.fromEntries(queries.at(-1)!)).toMatchObject({
        ...expected,
        page: '1',
        outcome: 'cancelled',
      });
      await expectPageToFit(page);
      await page.locator('.log-export summary').click();
      for (const format of ['csv', 'json']) {
        const href = await logExportControl(page, role, format).getAttribute(
          role === 'admin' ? 'href' : 'value',
        );
        const query = new URL(href!, origin).searchParams;
        expect(Object.fromEntries(query)).toMatchObject({ ...expected, outcome: 'cancelled' });
        expect(query.has('page')).toBe(false);
      }
      await page.reload();
      await expect(outcome).toHaveValue('cancelled');
      await expect(page.locator('.log-table')).toContainText(label);
      await outcome.selectOption('failed');
      await expect(page.locator('.log-table [data-inspect-id]')).toHaveCount(0);
      await outcome.selectOption('');
      await expect(page.locator('.log-table [data-inspect-id]')).toHaveCount(2);
      expect(queries.at(-1)?.has('outcome')).toBe(false);
      guard.assertNone();
    },
  );

  test(
    role + ' preserves rejected filters and drafts while filtering from a request',
    async ({ page }) => {
      const { origin, guard } = await prepare(page, role, 'en', role === 'admin' ? 1440 : 390);
      const path =
        role === 'user' ? '/api/logs' : role === 'admin' ? '/admin/api/logs' : '/api/steward/logs';
      const link = origin + (role === 'steward' ? '/steward?tab=logs&' : '/logs?');
      const queries: URLSearchParams[] = [];
      const request = {
        ...row(role, 1),
        ...(role === 'user' ? {} : { caller_identity: null }),
        phase: 'pre_handler',
        rejection_stage: 'preflight',
        rejection_reason: 'invalid_request',
        request_method: 'POST',
        request_path: '/v1/chat/completions',
        route_kind: 'openai_chat_completions',
        caller_result_class: 'failed',
        caller_status: 400,
        caller_error_code: 'invalid_request',
        attempt_count: '0',
        usage: { ...usage, output_tokens: '0', total_tokens: '0' },
      };
      await page.route(
        (url) => url.origin === origin && url.pathname.startsWith(path),
        async (route) => {
          const url = new URL(route.request().url());
          if (role !== 'admin' && url.pathname === path + '/export.csv') {
            expect(route.request().headers()['x-expected-user-id']).toBeTruthy();
            return route.fulfill({
              status: 200,
              headers: {
                'content-type': 'text/csv',
                'content-disposition': 'attachment; filename="nonbiri-logs.csv"',
              },
              body: 'request_id\n',
            });
          }
          if (url.pathname === path + '/' + request.id)
            return route.fulfill({
              json: {
                request,
                attempts: { data: [], next_cursor: null },
                attempt_pagination: windowFor(0, 1, 20),
              },
            });
          if (url.pathname === path) {
            queries.push(url.searchParams);
            return route.fulfill({
              headers: { 'X-Nonbiri-Log-Window': '1799999101,1800000001' },
              json: { data: [request], next_cursor: null, pagination: windowFor(1, 1, 20) },
            });
          }
          return route.fallback();
        },
      );
      const form = page.getByTestId('log-filters');
      const code = form.locator('[name=error_code]');
      const status = form.locator('[name=status]');
      const other = form.locator(role === 'user' ? '[name=model]' : '[name=user_id]');
      const lookup = page.locator('.log-lookup input');
      await page.goto(
        link + 'from=1797100040&to=1797100000&status=401&status=402&error_code=x&error_code=y',
      );
      await expect(code).toHaveAttribute('aria-invalid', 'true');
      await expect(status).toHaveAttribute('aria-invalid', 'true');
      await lookup.fill(request.id);
      await lookup.press('Enter');
      const dialog = page.getByRole('dialog');
      const choose = dialog.getByRole('button', { name: 'Filter by this value' });
      await clickDisclosure(dialog.getByText('Technical information', { exact: true }));
      await choose.click();
      await expect(dialog).toHaveCount(0);
      await expect(code).toHaveValue('invalid_request');
      await expect(status).toHaveAttribute('aria-invalid', 'true');
      await expect(form.locator('[name=to]')).toHaveAttribute('aria-invalid', 'true');
      expect(new URL(page.url()).searchParams.getAll('status')).toEqual(['401', '402']);
      await page.getByRole('button', { name: 'Last 15 minutes' }).click();
      await expect(status).toHaveAttribute('aria-invalid', 'true');
      await expect(page.locator('.log-export')).toHaveCount(0);
      expect(queries).toEqual([]);
      await status.fill('400');
      await status.press('Enter');
      await expect(page.locator('.log-table tbody tr')).toHaveCount(1);
      await other.fill(role === 'user' ? 'unsubmitted' : '17');
      await code.fill('pending');
      await page.locator('.log-table [data-inspect-id]').click();
      await clickDisclosure(dialog.getByText('Technical information', { exact: true }));
      await choose.click();
      await expect(dialog).toHaveCount(0);
      await expect(code).toHaveValue('pending');
      await expect(other).toHaveValue(role === 'user' ? 'unsubmitted' : '17');
      await expect(form.locator('.log-filters__pending')).toContainText('Your edit is still');
      await expect(page.locator('[data-log-search-state=complete]')).toBeVisible();
      for (const q of queries) {
        expect(q.get('error_code')).toBe('invalid_request');
        expect(q.get('lookback_seconds')).toBe('900');
        expect(q.has('model') || q.has('user_id')).toBe(false);
      }
      expect(new URL(page.url()).searchParams.has('error_code')).toBe(false);
      const trigger = page.locator('.log-export summary');
      await trigger.click();
      const anchor = logExportControl(page, role, 'csv');
      await trigger.press('Tab');
      await expect(anchor).toBeFocused();
      const transfer =
        role === 'admin'
          ? undefined
          : page.waitForRequest((r) => new URL(r.url()).pathname === path + '/export.csv');
      const download = page.waitForEvent('download');
      await anchor.click();
      const result = await download;
      if (transfer) {
        expect(result.suggestedFilename()).toBe('nonbiri-logs.csv');
        expect(await result.failure()).toBeNull();
      }
      const file = new URL(transfer ? (await transfer).url() : result.url());
      await expect(trigger).toBeFocused();
      expect(file.origin + file.pathname).toBe(origin + path + '/export.csv');
      expect([...file.searchParams]).toHaveLength(4);
      expect(Object.fromEntries(file.searchParams)).toEqual({
        from: '1799999101',
        to: '1800000001',
        status: '400',
        error_code: 'invalid_request',
      });
      guard.assertNone();
    },
  );

  test(
    role + ' log filters keep complete pasted values and block invalid links',
    async ({ page }) => {
      const { origin, guard } = await prepare(
        page,
        role,
        'en',
        role === 'user' ? 360 : role === 'admin' ? 1280 : 390,
      );
      const path =
        role === 'user' ? '/api/logs' : role === 'admin' ? '/admin/api/logs' : '/api/steward/logs';
      const link = origin + (role === 'steward' ? '/steward?tab=logs&' : '/logs?');
      const queries: URLSearchParams[] = [];
      await page.route(origin + path + '?*', async (route) => {
        queries.push(new URL(route.request().url()).searchParams);
        await route.fulfill({
          json: { data: [], next_cursor: null, pagination: windowFor(0, 1, 20) },
        });
      });
      const field =
        role === 'user' ? 'model' : role === 'admin' ? 'endpoint_base_url' : 'upstream_model';
      const value =
        role === 'user'
          ? '🐳'.repeat(128)
          : role === 'admin'
            ? 'https://test.example/' + 'x'.repeat(600)
            : '模'.repeat(682) + 'ab';
      const form = page.getByTestId('log-filters');
      const box = form.locator('input[name="' + field + '"]');
      await page.goto(link + (role === 'user' ? 'status=66' : 'user_id=7&user_id=8'));
      const error = form.locator(role === 'user' ? 'input[name=status]' : 'input[name=user_id]');
      await expect(error).toBeVisible();
      await expect(error).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByText('Export ▾')).toHaveCount(0);
      expect(queries).toEqual([]);
      await error.fill(role === 'user' ? '200' : '8');
      await box.focus();
      await page.keyboard.insertText(value);
      await expect(box).toHaveValue(value);
      await box.press('Enter');
      await expect.poll(() => queries.at(-1)?.get(field)).toBe(value);
      expect(queries.every((q) => q.get(field) === value)).toBe(true);
      expect(new URL(page.url()).searchParams.has(field)).toBe(false);
      await expectPageToFit(page);
      const preview = form.getByRole('button', { name: /Show full value/ });
      await expect(preview).toHaveAttribute('aria-expanded', 'false');
      await preview.click();
      await expect(form.getByText(value, { exact: true })).toBeVisible();
      await expectPageToFit(page);
      await form.getByRole('button', { name: /Collapse/ }).click();
      await expect(preview).toHaveAttribute('aria-expanded', 'false');
      await page.getByText('Export ▾').click();
      for (const format of ['csv', 'json']) {
        const target = await logExportControl(page, role, format).getAttribute(
          role === 'admin' ? 'href' : 'value',
        );
        expect(new URL(target!, origin).searchParams.get(field)).toBe(value);
      }
      await page.goBack();
      await expect(error).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByText('Export ▾')).toHaveCount(0);
      await page.goForward();
      await expect(box).toHaveValue(value);
      await page.reload();
      await expect(box).toHaveValue(value);
      await expectPageToFit(page);
      expect(queries.every((q) => q.get(field) === value)).toBe(true);
      guard.assertNone();
    },
  );
}

test('personal logs wait for a verified session and retry without losing the requested page', async ({
  page,
}) => {
  const { origin, guard } = await prepare(page, 'user', 'en', 393);
  let checks = 0;
  const seen: string[] = [];
  let finishRetry!: () => void;
  const retryGate = new Promise<void>((resolve) => {
    finishRetry = resolve;
  });
  await page.route(origin + '/api/session', async (route) => {
    checks++;
    if (checks > 2) return route.fallback();
    if (checks === 2) await retryGate;
    return route.fulfill({
      status: 503,
      json: { error: { code: 'service_unavailable', message: 'Unable to read your session.' } },
    });
  });
  await page.route(origin + '/api/logs?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    seen.push([params.get('operation'), params.get('page')].join('/'));
    const data = Array.from({ length: 20 }, (_, index) => row('user', index + 61));
    return route.fulfill({
      json: { data, next_cursor: null, pagination: windowFor(100, 4, 20) },
    });
  });
  await page.goto(origin + '/logs?operation=chat_completions&page=4');
  const issue = page.getByRole('alert').filter({ hasText: 'Unable to read your session.' });
  const retry = issue.getByRole('button', { name: 'Retry' });
  await expect(retry).toBeVisible();
  expect(seen).toEqual([]);
  await retry.press('Enter');
  await expect.poll(() => checks).toBe(2);
  await expect(retry).toHaveAttribute('aria-busy', 'true');
  await expect(retry).toBeDisabled();
  await expect(retry).toBeFocused();
  await page.keyboard.press('Space');
  expect(checks).toBe(2);
  expect(seen).toEqual([]);
  finishRetry();
  await expect(retry).toBeEnabled();
  await expect(retry).toBeFocused();
  expect(seen).toEqual([]);
  await page.keyboard.press('Space');
  await expect.poll(() => seen).toEqual(['chat_completions/4']);
  await expect(issue).toHaveCount(0);
  await expect(page.getByLabel('Model', { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('page')).toBe('4');
  expect(checks).toBe(3);
  guard.assertResourceErrors([503, 503]);
});

test('cold opening personal logs replaces a legacy private model once and restores it on forward', async ({
  page,
}) => {
  const { origin } = await prepare(page, 'user', 'en', 1440);
  const marker = 'legacy-test-model';
  let releaseSession!: () => void;
  const sessionGate = new Promise<void>((resolve) => {
    releaseSession = resolve;
  });
  const sessionRequest = page.waitForRequest(
    (request) => request.url() === origin + '/api/session',
  );
  await page.route(origin + '/api/session', async (route) => {
    await sessionGate;
    await route.fallback();
  });
  const before = origin + '/before-log-migration';
  await page.route(before, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Before request logs</title>' }),
  );
  await page.addInitScript(() => {
    const replace = history.replaceState.bind(history);
    history.replaceState = (state, title, url) => {
      if (
        url &&
        location.pathname === '/logs' &&
        new URL(location.href).searchParams.has('model') &&
        !new URL(String(url), location.href).searchParams.has('model')
      ) {
        const root = document.documentElement;
        root.dataset.privateLogReplacements = String(
          Number(root.dataset.privateLogReplacements ?? 0) + 1,
        );
      }
      replace(state, title, url);
    };
  });
  const seen: (string | null)[] = [];
  await page.route(origin + '/api/logs?*', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    seen.push(params.get('model'));
    const data = Array.from({ length: 20 }, (_, index) => ({
      ...row('user', index + 61),
      model: marker,
    }));
    await route.fulfill({
      json: {
        data,
        next_cursor: null,
        pagination: windowFor(100, Number(params.get('page') ?? 1), 20),
      },
    });
  });
  await page.goto(before);
  const initialHistory = await page.evaluate(() => history.length);
  await page.goto(origin + '/logs?model=' + marker + '&operation=chat_completions&page=4', {
    waitUntil: 'domcontentloaded',
  });
  await sessionRequest;
  expect(seen).toEqual([]);
  releaseSession();
  const expectRestored = async () => {
    await expect.poll(() => new URL(page.url()).searchParams.has('model')).toBe(false);
    const restored = new URL(page.url());
    expect(restored.searchParams.get('page')).toBe('4');
    expect(restored.searchParams.get('operation')).toBe('chat_completions');
    await expect(page.getByLabel('Model', { exact: true })).toHaveValue(marker);
    expect(await page.evaluate(() => history.state?.usr?.logPrivate)).toEqual({
      scope: 'user:1',
      filters: { model: marker },
    });
  };
  await expectRestored();
  await expect.poll(() => seen.length).toBeGreaterThan(0);
  expect(seen.every((value) => value === marker)).toBe(true);
  expect(await page.evaluate(() => history.length)).toBe(initialHistory + 1);
  await expect(page.locator('html')).toHaveAttribute('data-private-log-replacements', '1');
  await page.goBack();
  await expect(page).toHaveURL(before);
  await page.goForward();
  await expectRestored();
  await page.reload();
  await expectRestored();
  expect(seen.every((value) => value === marker)).toBe(true);
});

for (const [role, locale] of [
  ['admin', 'en'],
  ['steward', 'en'],
  ['steward', 'zh'],
] as const) {
  test(`${role} log inspector preserves list width and restores row focus in ${locale}`, async ({
    page,
  }) => {
    const { origin } = await prepare(page, role, locale, 3840);
    const zh = locale === 'zh';
    const path = role === 'admin' ? '/admin/api/logs' : '/api/steward/logs';
    const rows = [1, 2].map((v) => row(role, v, role === 'steward'));
    Object.assign(rows[1], {
      caller_result_class: 'failed',
      caller_error_code: 'upstream',
      caller_status: 502,
      attempt_count: '1',
      usage: {
        ...usage,
        usage_unknown: true,
        total_tokens: '0',
        output_tokens: '0',
        charge: '1234567.891',
      },
    });
    const reportedError = {
      ...attempt(role, 1),
      upstream_code: 'rate_limit_exceeded',
      error_diagnostics: {
        category: 'upstream',
        phase: 'upstream_response',
        code: 'upstream_error',
        headers_received: true,
        upstream_status: 200,
        protocol_complete: false,
      },
    };
    await page.route('**' + path + '**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === path)
        return route.fulfill({
          json: { data: rows, next_cursor: null, pagination: windowFor(2, 1, 20) },
        });
      if (url.pathname === path + '/' + rows[1].id + '/source')
        return route.fulfill({ contentType: 'application/json', body: 'null' });
      const selected = rows.find((entry) => path + '/' + entry.id === url.pathname);
      if (selected)
        return route.fulfill({
          json: {
            request: selected,
            delivery: { http_status: 200, bytes: 12345, failed: false },
            attempts: {
              data: [selected === rows[1] ? reportedError : attempt(role, 1)],
              next_cursor: null,
            },
            attempt_pagination: windowFor(1, 1, 20),
          },
        });
      return route.fallback();
    });
    await page.goto(origin + (role === 'admin' ? '/logs' : '/steward?tab=logs'));
    const first = page.locator('[data-inspect-id="' + rows[0].id + '"]');
    await first.focus();
    await page.keyboard.press('Enter');
    const workspace = page.locator('.log-panel .inspection-workspace');
    const reader = page.getByRole('dialog');
    const title = reader.getByRole('heading', { name: new RegExp(rows[0].id) });
    const delivery = zh ? '请求结果与响应交付' : 'Request outcome and delivery';
    const toggle = reader.getByText(delivery, { exact: true });
    await clickDisclosure(toggle);
    const labels = reader.getByRole('region', { name: delivery }).locator('dt');
    await expect(labels).toHaveCount(3);
    for (const [width, zoom] of [
      [3840, 1],
      [1920, 1],
      [1440, 1],
      [1440, 2],
      [390, 1],
      [378, 1],
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((value) => {
        document.documentElement.style.zoom = String(value);
      }, zoom);
      await expect(reader).toBeVisible();
      await expectWholeWords(title, zh ? '日志详情' : 'Log details');
      await expectWholeWords(labels, zh ? 'HTTP 状态|字节' : undefined);
      await expect
        .poll(() =>
          workspace.evaluate((node) =>
            Math.abs(node.clientWidth - node.querySelector('.inspection-list')!.clientWidth),
          ),
        )
        .toBeLessThanOrEqual(1);
      expect(
        await reader.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      const box = (await reader.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(-1);
      expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
    }
    await withEnlargedView(page, 644, 'both', async () => {
      const values = reader.getByRole('region', { name: delivery }).locator('dd');
      await expectWholeWords(values, zh ? '成功|200' : undefined);
      expect(
        await values.evaluateAll((items) =>
          items.every((item) => item.scrollWidth <= item.clientWidth + 1),
        ),
      ).toBe(true);
    });
    // A 280px window can lose two 15px gutters to the page and the scrolling sheet.
    await withEnlargedView(page, 250, 'both', async () => {
      await expectWholeWords(title, zh ? '日志|详情' : 'Log|details');
      await expectWholeWords(toggle, zh ? '请求|交付' : undefined);
      await expectWholeWords(labels, zh ? 'HTTP|状态|字节' : undefined);
      await expectWholeWords(
        reader.locator('.nb-sheet__foot button'),
        zh ? '上一条|下一条|记录' : undefined,
      );
      await expectWholeWords(
        reader.locator('.log-detail-content > button'),
        zh ? '复制|本页|请求|摘要' : undefined,
      );
    });
    await page.getByRole('button', { name: zh ? '下一条记录' : 'Next record' }).click();
    await expect(reader).toContainText(rows[1].id);
    const warning = reader.locator('.failure-diagnostics .nb-note');
    await expect(warning).toContainText(zh ? '随后在响应中报告错误' : 'then reported an error');
    await withEnlargedView(page, 250, 'both', async () => {
      const notice = reader.locator('.log-detail-content > .nb-note');
      await expect(notice).toContainText('HTTP 200');
      await expect(notice).toContainText('1,234,567.891');
      await expectWholeWords(notice.locator('p'), 'HTTP\\s200|[0-9]{3}');
      await expectWholeWords(
        notice.locator('strong, p'),
        zh ? '失败|发送|回复|状态码|本站|最终|核对|调用费|积分|服务商|用量|付费' : undefined,
      );
      const facts = reader.locator('.log-detail-facts');
      const source = facts.getByText(
        zh ? '没有已记录的来源详情。' : 'No source details recorded.',
        { exact: true },
      );
      await expectWholeWords(source, zh ? '记录|来源|详情' : undefined);
      const charge = facts.locator('dd > .nb-amount');
      await expect(charge).toHaveText('1,234,567.891');
      await expectWholeWords(charge, '[0-9]+');
      await expectWholeWords(facts.locator('.status-badge'));
      if (!zh) {
        await expectWholeWords(facts.getByText('Call processing', { exact: true }));
        await expectWholeWords(facts.locator('dd').filter({ hasText: 'chat completions' }));
      }
      expect(
        await facts
          .locator('dd')
          .evaluateAll((items) =>
            items
              .filter((item) => item.scrollWidth > item.clientWidth + 1)
              .map((item) => item.textContent),
          ),
      ).toEqual([]);
      expect(
        await reader.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      await expectWholeWords(
        warning.locator('strong,p'),
        zh ? '上游|随后|报告|错误|环节|响应|重试|HTTP|200' : undefined,
      );
      await expectWholeWords(
        reader.locator('.failure-diagnostics:has(> .nb-note) > dl dt'),
        zh ? '确认|上游|HTTP|状态|协议|完成' : undefined,
      );
      expect(
        await warning.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
    });
    await page.getByRole('button', { name: zh ? '上一条记录' : 'Previous record' }).click();
    await page.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }).click();
    await expect(first).toBeFocused();
  });
}

for (const locale of ['zh', 'en'] as const) {
  test(`attempt totals stay readable in log rows and enlarged cards (${locale})`, async ({
    page,
  }) => {
    const { origin, guard } = await prepare(page, 'steward', locale, 320);
    const rows = ['1', '0', '23'].map((attempt_count, i) => {
      const record = row('steward', i + 1);
      return { ...record, attempt_count, completed_at: record.started_at + (i === 2 ? 1248 : i) };
    });
    await page.route(origin + '/api/steward/logs?*', (route) =>
      route.fulfill({
        json: { data: rows, next_cursor: null, pagination: windowFor(3, 1, 20) },
      }),
    );
    await page.goto(origin + '/steward?tab=logs');
    const totals = page.locator('.log-table td[data-column="elapsed"] .nb-sub');
    await expect(totals).toHaveText(
      locale === 'zh'
        ? ['尝试 1 次', '尝试 0 次', '尝试 23 次']
        : ['1 attempt', '0 attempts', '23 attempts'],
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    const elapsed = page.locator('.log-table td[data-column="elapsed"]');
    await expect(elapsed.last()).toContainText(locale === 'zh' ? '1248 秒' : '1248 seconds');
    await expectWholeWords(elapsed, '\\d+\\s+(?:秒|seconds?|次|attempts?)');
    await withEnlargedView(page, 320, 'both', async () => {
      await expectWholeWords(totals, '\\d+\\s+(?:次|attempts?)');
      await expectControlsInFrame(totals, 'td');
      await expectPageToFit(page);
    });
    guard.assertNone();
  });
}

for (const locale of ['zh', 'en'] as const) {
  test(`enlarged log cards keep operation and action labels readable (${locale})`, async ({
    page,
  }) => {
    const { origin, guard } = await prepare(page, 'steward', locale, 320);
    const rows = [
      { ...row('steward', 1), requested_streaming: null },
      {
        ...row('steward', 2),
        requested_streaming: false,
        automatic_actions: ['short_content_suspension', 'short_content_deduction'],
      },
      { ...row('steward', 3), route_kind: 'charity_audio_transcriptions' },
    ];
    await page.route(origin + '/api/steward/logs?*', (route) =>
      route.fulfill({
        json: { data: rows, next_cursor: null, pagination: windowFor(3, 1, 20) },
      }),
    );
    await page.goto(origin + '/steward?tab=logs');
    const operations = page.locator('.log-table td[data-column="model"]');
    const results = page.locator('.log-table td[data-column="result"]');
    await expect(operations).toHaveCount(3);
    await expect(operations.nth(1)).toContainText(locale === 'zh' ? '非流式' : 'Non-streaming');
    await expect(results.nth(1)).toContainText(locale === 'zh' ? '短请求扣分' : 'deduction');
    await withEnlargedView(page, 320, 'both', async () => {
      await expectWholeWords(operations, '非流式|请求方式未知|语音转写|[A-Za-z]{3,}');
      await expectWholeWords(results, '处罚情况未知|短请求扣分|[A-Za-z]{3,}');
      await expectPageToFit(page);
    });
    guard.assertNone();
  });
}

test('enlarged log cards keep the charge and its credit unit together', async ({ page }) => {
  const { origin, guard } = await prepare(page, 'steward', 'zh', 320);
  await page.route(origin + '/api/steward/logs?*', (route) =>
    route.fulfill({
      json: { data: [row('steward', 1)], next_cursor: null, pagination: windowFor(1, 1, 20) },
    }),
  );
  await page.goto(origin + '/steward?tab=logs');
  const charge = page.locator('.log-table td[data-column="charge"]');
  await expect(charge).toBeVisible();
  await expect(charge).toHaveAttribute('data-label', /积分/);
  for (const width of [320, 305]) {
    await withEnlargedView(page, width, 'both', async () => {
      // The card heading comes from ::before and has no text node to select with Range.
      const lines = await charge.evaluate((cell) => {
        const label = getComputedStyle(cell, '::before');
        return parseFloat(label.height) / parseFloat(label.lineHeight);
      });
      expect(lines).toBeCloseTo(1, 1);
      await expectPageToFit(page);
    });
  }
  guard.assertNone();
});

test('request and attempt counters and copied values fit the enlarged log inspector', async ({
  page,
}) => {
  const { origin, guard } = await prepare(page, 'admin', 'en', 390);
  const input = '9007199254740993';
  const measured = {
    ...usage,
    uncached_input_tokens: input,
    cache_write_input_tokens: '201',
    cache_read_input_tokens: '1010',
    total_tokens: '9007199254742205',
  };
  const request = { ...row('admin', 1), usage: measured, attempt_count: '1' };
  const path = '/admin/api/logs';
  await page.route(origin + path + '**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === path) {
      return route.fulfill({
        json: { data: [request], next_cursor: null, pagination: windowFor(1, 1, 20) },
      });
    }
    if (pathname === path + '/' + request.id) {
      return route.fulfill({
        json: {
          request,
          attempts: { data: [{ ...attempt('admin', 1), usage: measured }], next_cursor: null },
          attempt_pagination: windowFor(1, 1, 20),
        },
      });
    }
    return route.fallback();
  });
  await page.goto(origin + '/logs');
  const summary = page.locator('.log-table .log-usage');
  await expect(summary).toContainText('Total input 9007199254742204');
  await expect(summary).toContainText('Cache read 1010');
  await expect(summary).toContainText('Cache write 201');
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const dialog = page.locator('.nb-sheet:has(.log-detail-content)');
  await clickDisclosure(dialog.locator('summary').filter({ hasText: 'Service call attempts' }));
  const groups = dialog.locator('.token-buckets');
  await expect(groups).toHaveCount(2);
  for (const list of await groups.all()) {
    await expect(list.locator('li .token-bucket-label')).toHaveText([
      'Uncached input',
      'Cache write',
      'Cache read',
      'Output',
    ]);
    await expect(list.locator('li .mono')).toHaveText([input, '201', '1010', '1']);
  }
  const copies = dialog.locator('.log-attempt-facts .nb-copy-value > button');
  await expect(copies).toHaveCount(3);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        async writeText(text: string) {
          if (text !== '2') throw new Error('Unexpected key ID');
        },
      },
    });
    document.execCommand = () => false;
  });
  await withEnlargedView(page, 320, 'both', async () => {
    await expectControlsInFrame(groups, 'dd');
    await expectWholeWords(groups.locator('.token-bucket-label'));
    await expectControlsInFrame(copies, 'dd');
    await copies.nth(1).click();
    await expect(copies.nth(1)).toHaveText('Copied');
    await expectWholeWords(copies);
    await expectControlsInFrame(copies, 'dd');
    expect(
      await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
  });
  guard.assertNone();
});

test('complete header lists fetch lazily and remain usable in light and dark desktop and mobile views', async ({
  page,
}) => {
  const { origin } = await prepare(page, 'admin', 'en', 1440);
  const messages: { type: string; text: string }[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning')
      messages.push({ type: message.type(), text: message.text() });
  });
  page.on('pageerror', (error) => messages.push({ type: 'pageerror', text: error.message }));
  const path = '/admin/api/logs';
  const root = `${path}/${requestID(1)}`;
  let requestReads = 0;
  let responseReads = 0;
  const headers = Array.from({ length: 125 }, (_, index) => ({
    name: 'X-Header-' + index,
    name_encoding: 'utf-8',
    value:
      index === 124 ? 'long-value-'.repeat(30) + 'full-tail' : index === 0 ? '' : 'value-' + index,
    value_encoding: 'utf-8',
  }));
  const snapshot = {
    save_state: 'saved',
    captured_at: 1_800_000_000,
    http_status: 200,
    bytes_saved: 5000,
    credentials_redacted: true,
    ipv4_redacted: true,
    headers,
  };
  await page.route(`**${path}**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === path)
      return route.fulfill({
        json: {
          data: [row('admin', 1)],
          next_cursor: null,
          pagination: windowFor(1, 1, 20),
        },
      });
    if (url.pathname === root)
      return route.fulfill({
        json: {
          request: row('admin', 1),
          attempts: { data: [attempt('admin', 1)], next_cursor: null },
          attempt_pagination: windowFor(1, 1, 20),
        },
      });
    if (url.pathname === root + '/source')
      return route.fulfill({
        json: {
          effective_ip: '192.0.2.17',
          ip_quality: 'direct_peer',
          user_agent: 'Saved browser agent',
        },
      });
    if (url.pathname === root + '/headers') {
      requestReads++;
      return route.fulfill(
        requestReads === 1
          ? {
              status: 503,
              json: {
                error: {
                  code: 'upstream_unavailable',
                  message: 'Header read temporarily unavailable',
                },
              },
            }
          : { json: snapshot },
      );
    }
    if (url.pathname === root + '/attempts/1/headers') {
      responseReads++;
      return route.fulfill({
        json: {
          save_state: 'saved',
          responses: [
            { ...snapshot, response_index: 1, headers: [headers[0]] },
            {
              ...snapshot,
              response_index: 2,
              http_status: 503,
              captured_at: 1_800_000_002,
              headers: [
                {
                  name: 'Binary',
                  name_encoding: 'utf-8',
                  value: '/wD+',
                  value_encoding: 'base64',
                },
              ],
            },
          ],
        },
      });
    }
    return route.fallback();
  });
  await page.goto(`${origin}/logs?from=&to=`);
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const dialog = page.locator('.nb-sheet:has(.log-detail-content)');
  await expect(dialog.getByText('192.0.2.17', { exact: true })).toBeVisible();
  expect(requestReads).toBe(0);
  expect(responseReads).toBe(0);
  await dialog.locator('summary').filter({ hasText: 'Complete request headers' }).click();
  await expect(dialog.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({
      path: resolve(process.env.NONBIRI_VISUAL_DIR, 'headers-retry.png'),
    });
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
  const request = dialog.getByRole('region', {
    name: 'Complete request headers',
  });
  await expect(request.getByText('(empty value)', { exact: true })).toBeVisible();
  await request.getByRole('textbox', { name: 'Go to page' }).fill('7');
  await request.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(request.getByText('X-Header-124', { exact: true })).toBeVisible();
  await dialog.locator('summary').filter({ hasText: 'Service call attempts' }).click();
  expect(responseReads).toBe(0);
  await dialog.locator('summary').filter({ hasText: 'Complete response headers' }).click();
  const response = dialog.getByRole('region', {
    name: 'Complete response headers',
  });
  await expect(response.getByRole('heading', { name: 'Response 2' })).toBeVisible();
  await expect(response.getByText('/wD+', { exact: true })).toBeVisible();
  const headerSearch = request.getByRole('searchbox');
  const responseSearch = response.getByRole('searchbox');
  await withEnlargedView(page, 320, 'both', async () => {
    await responseSearch.fill('wD+');
    await expect(responseSearch).toHaveAccessibleDescription(/Base64/);
    await expectControlsInFrame(responseSearch, '.nb-filter');
    await expectSingleLineActions(response.locator('.nb-filter__actions button'), 2);
    await expect(response.getByText('/wD+', { exact: true })).toBeVisible();
    await responseSearch.fill('');
  });
  await headerSearch.fill('full-tail');
  await expect(headerSearch).toHaveAccessibleDescription(/Base64/);
  await headerSearch.focus();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(dialog).toBeVisible();
    await expect(headerSearch).toHaveValue('full-tail');
    await expect(headerSearch).toBeFocused();
    await expect(response.getByText('/wD+', { exact: true })).toBeVisible();
    if (width === 390) {
      const sheet = page.locator('.nb-sheet');
      await sheet.getByRole('button').last().focus();
      await page.keyboard.press('Tab');
      await expect
        .poll(() => sheet.evaluate((node) => node.contains(document.activeElement)))
        .toBe(true);
      await headerSearch.focus();
    }
  }
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      localStorage.setItem('nb.theme', value);
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await request.getByRole('searchbox').fill('full-tail');
      await expect(request.locator('tbody tr')).toHaveCount(1);
      await request.getByRole('searchbox').focus();
      await request.evaluate((element) => {
        element.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -80);
      });
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: resolve(process.env.NONBIRI_VISUAL_DIR, `headers-search-${theme}-${width}.png`),
        });
      await request.getByRole('searchbox').fill('');
      await expect(request.getByRole('combobox', { name: 'Items per page' })).toBeVisible();
      await request.getByRole('combobox', { name: 'Items per page' }).selectOption('10');
      await request.getByRole('textbox', { name: 'Go to page' }).fill('13');
      await request.getByRole('button', { name: 'Go', exact: true }).click();
      await expect(request.getByText('X-Header-124', { exact: true })).toBeVisible();
      await request.getByRole('navigation').scrollIntoViewIfNeeded();
      await expectPageToFit(page);
      expect(await request.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: resolve(process.env.NONBIRI_VISUAL_DIR, `headers-${theme}-${width}.png`),
        });
      await response.scrollIntoViewIfNeeded();
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: resolve(process.env.NONBIRI_VISUAL_DIR, `headers-response-${theme}-${width}.png`),
        });
    }
  }
  expect(requestReads).toBe(2);
  expect(responseReads).toBe(1);
  expect(messages).toHaveLength(1);
  expect(messages[0].type).toBe('error');
  expect(messages[0].text).toMatch(/Failed to load resource:.*503/);
});

for (const scenario of [
  { role: 'admin', locale: 'en', width: 390 },
  { role: 'admin', locale: 'zh', width: 1280 },
  { role: 'user', locale: 'zh', width: 320 },
  { role: 'user', locale: 'en', width: 390 },
  { role: 'steward', locale: 'en', width: 1280 },
  { role: 'steward', locale: 'zh', width: 390 },
] as const)
  test(`${scenario.role} ${scenario.locale} keeps independent log and attempt pages through refresh and return`, async ({
    page,
  }) => {
    const { role, locale } = scenario;
    const { origin, guard } = await prepare(page, role, locale, scenario.width);
    const labels = copy[locale];
    const path =
      role === 'admin' ? '/admin/api/logs' : role === 'steward' ? '/api/steward/logs' : '/api/logs';
    const screenPath = role === 'steward' ? '/steward' : '/logs';
    let total = 21;
    const requests: URL[] = [];
    const metadataReads: string[] = [];
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname === `${path}/${requestID(21)}/attempts/1/errors`) {
        expect(role).not.toBe('user');
        metadataReads.push(url.search);
        return route.fulfill({ json: { data: [], next_after: null } });
      }
      if (url.origin !== origin || ![path, `${path}/${requestID(21)}`].includes(url.pathname))
        return route.fallback();
      expect(route.request().method()).toBe('GET');
      expect(url.searchParams.has('cursor')).toBe(false);
      expect(url.searchParams.has('limit')).toBe(false);
      expect(url.searchParams.has('from')).toBe(false);
      expect(url.searchParams.has('to')).toBe(false);
      requests.push(url);
      let body: unknown;
      if (url.pathname === path) {
        expect(url.searchParams.get('status')).toBe('200');
        const meta = windowFor(
          total,
          Number(url.searchParams.get('page')),
          Number(url.searchParams.get('page_size')),
        );
        const start = (Number(meta.page) - 1) * meta.page_size;
        body = {
          data: Array.from({ length: Math.min(meta.page_size, total - start) }, (_, index) =>
            row(role, start + index + 1),
          ),
          next_cursor: null,
          pagination: meta,
        };
      } else {
        expect(url.searchParams.has('attempt_cursor')).toBe(false);
        expect(url.searchParams.has('attempt_limit')).toBe(false);
        const meta = windowFor(
          23,
          Number(url.searchParams.get('attempt_page')),
          Number(url.searchParams.get('attempt_page_size')),
        );
        const start = (Number(meta.page) - 1) * meta.page_size;
        body = {
          request: row(role, 21),
          attempts: {
            data: Array.from({ length: Math.min(meta.page_size, 23 - start) }, (_, index) => ({
              ...attempt(role, start + index + 1),
              ...(meta.page_size === 10 && start === 0 && index === 0 ? { status_code: 503 } : {}),
            })),
            next_cursor: null,
          },
          attempt_pagination: meta,
        };
      }
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto(`${origin}${screenPath}?page=3&page_size=10&status=200`);
    await page.getByRole('button', { name: labels.details, exact: true }).click();
    const dialog = page.locator('.nb-sheet:has(.log-detail-content)');
    await dialog
      .locator('summary')
      .filter({ hasText: locale === 'zh' ? '服务调用记录' : 'Service call attempts' })
      .click();
    await expect(dialog.locator('.log-attempt')).toHaveCount(20);
    const embeddingLabel =
      locale === 'zh'
        ? role === 'steward'
          ? '公益向量嵌入'
          : '自用向量嵌入'
        : role === 'steward'
          ? 'Charity embedding'
          : 'Personal embedding';
    await expect(page.getByText(embeddingLabel, { exact: true }).first()).toBeVisible();
    if (scenario.width < 640) {
      await expect(dialog.getByLabel(labels.size)).toBeVisible();
      await expect(dialog.getByLabel(labels.size)).toBeEnabled();
    }
    await dialog.getByLabel(labels.size).selectOption('10');
    await page.setViewportSize({ width: scenario.width, height: 900 });
    await expect(dialog.locator('.log-attempt')).toHaveCount(10);
    const firstAttempt = dialog.locator('.log-attempts > .log-attempt h3').first();
    const results = dialog
      .locator('[data-page-results]')
      .filter({ has: page.locator('.log-attempts') });
    await expect(firstAttempt).toBeInViewport();
    await expect(results).toBeFocused();
    const attempts = dialog.getByRole('list', {
      name: locale === 'zh' ? '本页尝试摘要' : 'Attempts on this page',
    });
    const failure = attempts.getByRole('button', { name: /HTTP 503/ });
    await expect(attempts.getByRole('listitem')).toHaveCount(10);
    await withEnlargedView(page, 320, 'both', async () => {
      const labels = '第 \\d+ 次调用|Attempt \\d+|HTTP \\d{3}';
      await expectWholeWords(dialog.locator('.log-attempt-heading h3'), labels);
      await expectWholeWords(attempts.getByRole('listitem'), labels);
      await expectControlsInFrame(failure, 'li');
      await expectWholeWords(
        dialog.locator('.log-detail-content > .nb-note strong'),
        '成功|Success',
      );
    });
    await failure.click();
    await expect(firstAttempt).toBeFocused();
    if (role !== 'user') await expect.poll(() => metadataReads).toEqual(['?after=0']);
    for (let step = 0; step < 2; step++) {
      await dialog
        .getByRole('button', { name: locale === 'zh' ? '下一页' : 'Next', exact: true })
        .click();
      await expect(
        dialog.locator('.log-attempts + .page-pagination [aria-current="page"]'),
      ).toHaveText(String(step + 2));
      await expect(firstAttempt).toBeInViewport();
      await expect(results).toBeFocused();
      await expect(dialog.locator('.log-focused-attempt-heading[role="status"]')).toHaveCount(0);
    }
    await expect(dialog.locator('.log-attempt')).toHaveCount(3);
    expect(new URL(page.url()).searchParams.get('page')).toBe('3');
    expect(new URL(page.url()).searchParams.get('attempt_page')).toBe('3');
    await page.reload();
    await dialog
      .locator('summary')
      .filter({ hasText: locale === 'zh' ? '服务调用记录' : 'Service call attempts' })
      .click();
    await expect(dialog.locator('.log-attempt')).toHaveCount(3);
    await expect(dialog.getByText('upstream-23', { exact: true })).toBeVisible();
    await expectPageToFit(page);
    if (process.env.NONBIRI_VISUAL_DIR)
      await page.screenshot({
        path: resolve(
          process.env.NONBIRI_VISUAL_DIR,
          `logs-${role}-${locale}-${scenario.width}.png`,
        ),
      });
    await dialog.getByRole('button', { name: labels.close, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).searchParams.has('attempt_page')).toBe(false);
    const restored = new URL(page.url()).searchParams;
    expect(restored.get('page')).toBe('3');
    expect(restored.get('page_size')).toBe('10');
    expect(restored.get('status')).toBe('200');
    expect(restored.has('attempt_page')).toBe(false);
    if (role !== 'user') {
      await page.evaluate(() => scrollTo(0, 0));
      await page.locator('.log-export summary').click();
      for (const format of ['csv', 'json']) {
        const link = page.getByRole(role === 'admin' ? 'link' : 'button', {
          name: `${locale === 'zh' ? '导出' : 'Export'} ${format.toUpperCase()}`,
        });
        await expect(link).toBeVisible();
        const exportURL = new URL(
          (await link.getAttribute(role === 'admin' ? 'href' : 'value'))!,
          origin,
        );
        expect(exportURL.pathname).toBe(`${path}/export.${format}`);
        expect(Object.fromEntries(exportURL.searchParams)).toEqual({
          status: '200',
        });
        expect(restored.has('from')).toBe(false);
        expect(restored.has('to')).toBe(false);
        if (role === 'admin') await expect(link).toHaveAttribute('download', '');
        else await expect(link).toHaveAttribute('data-download', format);
        await link.click({ trial: true });
        const bounds = await link.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual((await page.viewportSize())!.width);
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual((await page.viewportSize())!.height);
        await expectPageToFit(page);
      }
    }
    await page.getByRole('button', { name: labels.previous, exact: true }).click();
    await expect(page.getByRole('button', { name: labels.details, exact: true })).toHaveCount(10);
    await expect(page.locator('.log-results-tools')).toBeFocused();
    await expect(page.locator('.log-results-tools')).toBeInViewport();
    await page.goBack();
    await expect(page.getByRole('button', { name: labels.details, exact: true })).toHaveCount(1);
    total = 5;
    await page.reload();
    await expect(page.getByRole('button', { name: labels.details, exact: true })).toHaveCount(5);
    await expect(page.getByLabel(labels.jump)).toHaveCount(0);
    await expect(page.getByLabel(labels.size)).toHaveCount(0);
    await expect(page.locator('.page-pagination [role="status"]')).toContainText(
      locale === 'zh' ? '1' : 'page 1',
    );
    expect(requests.some((url) => url.searchParams.get('attempt_page') === '3')).toBe(true);
    expect(metadataReads).toEqual(role === 'user' ? [] : ['?after=0']);
    guard.assertNone();
  });

test('long log filter selections remain readable and keyboard changes retain other filters', async ({
  page,
}) => {
  const { origin, guard } = await prepare(page, 'admin', 'en', 390);
  const path = '/admin/api/logs';
  const queries: URLSearchParams[] = [];
  await page.route(
    (url) => url.origin === origin && url.pathname === path,
    async (route) => {
      queries.push(new URL(route.request().url()).searchParams);
      await route.fulfill({
        json: { data: [], next_cursor: null, pagination: windowFor(0, 1, 20) },
      });
    },
  );
  const filters = page.getByTestId('log-filters');
  const operation = filters.locator('select[name="operation"]');
  const values = {
    outcome: 'actual_backoff',
    operation: 'responses_input_tokens',
    phase: 'handler',
    error_category: 'configuration',
    error_phase: 'tls',
    usage_total_mismatch: 'false',
  };
  await page.goto(origin + '/logs?' + new URLSearchParams(values));
  await filters.locator('.nb-filter__more > summary').click();
  for (const [width, font] of [
    [390, 16],
    [320, 32],
    [1280, 16],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((size) => {
      document.documentElement.style.setProperty('font-size', size + 'px', 'important');
    }, font);
    for (const [name, value] of Object.entries(values)) {
      const field = filters.locator('select[name="' + name + '"]');
      await expect(field).toHaveValue(value);
      const label = field.locator('+ .nb-wrapping-select__label');
      await expect(label).toBeVisible();
      expect(await label.innerText()).toBe(
        await field.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]!.text),
      );
      expect(
        await label.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el.firstChild!);
          const arrow = el.querySelector('svg')!.getBoundingClientRect();
          const frame = el.getBoundingClientRect();
          return [...range.getClientRects()].every(
            (r) =>
              r.left >= frame.left - 1 &&
              r.right <= arrow.left + 1 &&
              r.top >= frame.top - 1 &&
              r.bottom <= frame.bottom + 1,
          );
        }),
      ).toBe(true);
    }
    if (width === 390) {
      const outcome = filters.locator('select[name="outcome"]');
      await outcome.selectOption('failed');
      const short = (await outcome.boundingBox())!;
      const long = (await operation.boundingBox())!;
      expect(Math.abs(short.y - long.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(short.height - long.height)).toBeLessThanOrEqual(1);
      await outcome.selectOption(values.outcome);
    }
    await expectPageToFit(page);
  }
  await operation.focus();
  await operation.press('Home');
  await expect(operation).toHaveValue('');
  await expect.poll(() => queries.at(-1)?.has('operation')).toBe(false);
  for (const [name, value] of Object.entries(values)) {
    if (name !== 'operation') expect(queries.at(-1)?.get(name)).toBe(value);
  }
  guard.assertNone();
});

test('ordinary charity log detail exposes no attempt list or attempt pagination', async ({
  page,
}) => {
  const { origin, guard } = await prepare(page, 'user', 'en', 390);
  await page.route('**/api/logs?**', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname !== '/api/logs') return route.fallback();
    expect(route.request().method()).toBe('GET');
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('page_size')).toBe('20');
    expect(url.searchParams.has('from')).toBe(false);
    expect(url.searchParams.has('to')).toBe(false);
    await route.fulfill({
      json: { data: [row('user', 1, true)], next_cursor: null, pagination: windowFor(1, 1, 20) },
    });
  });
  await mockJson(page, {
    origin,
    method: 'GET',
    path: `/api/logs/${requestID(1)}?attempt_page=1&attempt_page_size=20`,
    body: { request: row('user', 1, true), caller_safe_result: { class: 'success' } },
  });
  await page.goto(`${origin}/logs`);
  await expect(page.locator('.log-table td[data-column="elapsed"]')).toHaveText('1 second');
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const dialog = page.locator('.nb-sheet:has(.log-detail-content)');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Success', { exact: true }).first()).toBeVisible();
  await expect(dialog.locator('.log-attempts')).toHaveCount(0);
  await expect(dialog.getByLabel('Items per page')).toHaveCount(0);
  await expect(dialog.getByText('Personal key', { exact: true })).toHaveCount(0);
  guard.assertNone();
});

for (const role of ['admin', 'steward', 'user'] as const)
  test(`${role} responsive log presentation preserves results and touch controls`, async ({
    page,
  }) => {
    if (role === 'user') {
      await page.addInitScript(() => {
        Object.defineProperty(AbortSignal, 'any', { value: undefined });
        Object.defineProperty(AbortSignal.prototype, 'throwIfAborted', { value: undefined });
      });
    }
    const { origin, guard } = await prepare(page, role, 'en', 1440);
    const path =
      role === 'admin' ? '/admin/api/logs' : role === 'steward' ? '/api/steward/logs' : '/api/logs';
    const rows = [1, 2, 3].map((index) => ({
      ...row(role, index, role === 'steward'),
      completed_at: 1_800_000_000 + index,
      ...(role === 'user'
        ? {}
        : {
            origin_user_id: '7',
            origin_discord_id: '111111111111111111',
            origin_unknown: false,
            origin_deleted: index === 3,
            history_record_id: index === 3 ? '9' : null,
            charity_model: role === 'steward' ? 'shared-model' : null,
            charity_model_id: role === 'steward' ? '356' : null,
          }),
      ...(index === 2
        ? { caller_result_class: 'failed', caller_status: 503, caller_error_code: 'upstream' }
        : {}),
      usage: {
        ...usage,
        uncached_input_tokens: '1204',
        output_tokens: '388',
        total_tokens: '1592',
        charge: index === 2 ? '123456789012.987' : '0',
        usage_unknown: index === 3,
      },
    }));
    await page.route(`**${path}**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === path)
        return route.fulfill({
          json: { data: rows, next_cursor: null, pagination: windowFor(3, 1, 20) },
        });
      const requested = rows.find((item) => url.pathname === `${path}/${item.id}`);
      if (requested)
        return route.fulfill({
          json: {
            request: requested,
            attempts: { data: [attempt(role, 1)], next_cursor: null },
            attempt_pagination: windowFor(1, 1, 20),
          },
        });
      return route.fallback();
    });
    for (const theme of ['light', 'dark']) {
      await page.goto(origin + (role === 'steward' ? '/steward?tab=logs' : '/logs'));
      await page.evaluate((value) => {
        localStorage.setItem('nb.theme', value);
        document.documentElement.dataset.theme = value;
      }, theme);
      await expect(page.locator('.log-table tbody tr')).toHaveCount(3);
      await expect(page.locator('.log-table tbody tr').first()).toContainText(/1 second(?!s)/);
      await expect(page.locator('.log-table tbody tr').nth(1)).toContainText('2 seconds');
      await expect(
        page.locator('.log-table .nb-badge').filter({ hasText: 'Provider error 503' }),
      ).toHaveCount(1);
      if (role === 'user') {
        await page.setViewportSize({ width: 816, height: 900 });
        const times = page.locator('.log-table tbody tr time');
        const clock = /\d{2}:\d{2}:\d{2}\s[AP]M/;
        await expect(times).toHaveText([clock, clock, clock]);
        await expectWholeWords(times, clock.source);
        expect(
          await page
            .locator('.log-table .nb-table-wrap')
            .evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
      if (theme === 'light') {
        await page.setViewportSize({ width: 320, height: 720 });
        const requestID = page.locator('.log-lookup').getByRole('textbox', { name: 'Request ID' });
        await assertVisibleTabRoundTrip(requestID, 10);
        if (role === 'user') {
          await page.evaluate(() => (document.documentElement.style.zoom = '2'));
          await assertVisibleTabRoundTrip(requestID, 10);
          await page.evaluate(() => document.documentElement.style.removeProperty('zoom'));
        }
        await page.evaluate(() => window.scrollTo(0, 0));
      }
      for (const width of [1440, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await expectPageToFit(page);
        await expect(page.locator('.log-filters .nb-filter__more > summary')).toBeVisible();
        await expect(page.locator('.log-filters .nb-filter__fields')).toBeHidden();
        if (width === 390) {
          const outcome = await page.locator('.log-filters select[name=outcome]').boundingBox();
          const operation = await page.locator('.log-filters select[name=operation]').boundingBox();
          expect(Math.abs(outcome!.y - operation!.y)).toBeLessThanOrEqual(1);
          expect(outcome!.x + outcome!.width).toBeLessThan(operation!.x);
        }
        if (role !== 'user') {
          const filters = page.getByTestId('log-filters');
          const discord = filters.getByRole('textbox', { name: 'Discord ID', exact: true });
          const charity = filters.getByRole('textbox', {
            name: 'Called charity model',
            exact: true,
          });
          const upstream = filters.getByRole('textbox', { name: 'Model used', exact: true });
          await expect(discord).toBeVisible();
          const siteUser = filters.getByLabel('User ID', { exact: true });
          await expect(siteUser).toBeHidden();
          await expect(charity).toBeVisible();
          await expect(upstream).toBeHidden();
          if (width < 640) {
            const deleted = page.locator('.log-origin-compact .nb-badge');
            await expect(deleted).toBeVisible();
            expect(
              await deleted.evaluate((badge) => {
                const cell = badge.closest('td')!.getBoundingClientRect();
                const box = badge.getBoundingClientRect();
                return box.left >= cell.left - 1 && box.right <= cell.right + 1;
              }),
            ).toBe(true);
          }
          if (role === 'steward') {
            const tools = page.getByRole('button', { name: 'Tools', exact: true });
            const nav = page.getByRole('navigation', { name: 'Steward modules' });
            if (width < 640) {
              await expect(nav).toBeHidden();
              await discord.fill('111111111111111111');
              await tools.press('Enter');
              await expect(tools).toHaveAttribute('aria-expanded', 'true');
              await expect(nav.getByRole('link', { name: 'Binding presets' })).toBeVisible();
              await expect(nav.getByRole('link', { name: 'AI assistant' })).toBeVisible();
              await expectPageToFit(page);
              if (process.env.NONBIRI_VISUAL_DIR)
                await page.locator('.steward-context').screenshot({
                  path: resolve(
                    process.env.NONBIRI_VISUAL_DIR,
                    `steward-tools-${theme}-${width}.png`,
                  ),
                });
              await tools.press('Space');
              await expect(nav).toBeHidden();
              await expect(discord).toHaveValue('111111111111111111');
              await discord.clear();
            } else {
              await expect(nav).toBeVisible();
              await expect(tools).toBeHidden();
            }
          }
          if (width === 1440 || width === 390) {
            if (process.env.NONBIRI_VISUAL_DIR)
              await filters.screenshot({
                path: resolve(
                  process.env.NONBIRI_VISUAL_DIR,
                  `logs-filters-${role}-${theme}-${width}.png`,
                ),
                animations: 'disabled',
              });
            const more = filters.locator('.nb-filter__more > summary');
            await more.click();
            await expect(siteUser).toBeVisible();
            await expect(upstream).toBeVisible();
            await expect(discord).toBeVisible();
            await expect(charity).toBeVisible();
            await expectPageToFit(page);
            if (process.env.NONBIRI_VISUAL_DIR)
              await filters.screenshot({
                path: resolve(
                  process.env.NONBIRI_VISUAL_DIR,
                  `logs-filters-more-${role}-${theme}-${width}.png`,
                ),
                animations: 'disabled',
              });
            await more.click();
            await expect(upstream).toBeHidden();
          }
        }
        if (width === 390) {
          const lookup = page.locator('.log-lookup');
          const id = await lookup.getByRole('textbox', { name: 'Request ID' }).boundingBox();
          const open = await lookup.getByRole('button', { name: 'Open request' }).boundingBox();
          expect(id && open && Math.abs(id.y - open.y) < 2).toBe(true);
          const ranges = page.getByRole('group', { name: 'Quick time ranges' }).getByRole('button');
          await expect(ranges).toHaveCount(4);
          const tops = await ranges.evaluateAll((buttons) =>
            buttons.map((button) => button.getBoundingClientRect().top),
          );
          expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(2);
          expect(
            await page
              .locator('.log-table tbody button')
              .evaluateAll((nodes) =>
                nodes.every((node) => node.getBoundingClientRect().height >= 40),
              ),
          ).toBe(true);
          expect(
            await page
              .locator('.log-table tbody tr')
              .first()
              .evaluate((node) => getComputedStyle(node).display),
          ).toBe('grid');
        }
        if (process.env.NONBIRI_VISUAL_DIR) {
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          await page.screenshot({
            path: resolve(process.env.NONBIRI_VISUAL_DIR, `logs-${role}-${theme}-${width}.png`),
            fullPage: true,
          });
        }
      }
      await page.setViewportSize({ width: 320, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      await expectPageToFit(page);
      const lookup = page.locator('.log-lookup');
      const field = lookup.getByRole('textbox', { name: 'Request ID' });
      const open = lookup.getByRole('button', { name: 'Open request' });
      const bounds = (await field.boundingBox())!;
      expect(bounds.width).toBeGreaterThan(160);
      expect((await open.boundingBox())!.y).toBeGreaterThanOrEqual(bounds.y + bounds.height - 1);
      await field.click();
      await expect(field).toBeFocused();
      const overflowing = await page
        .locator(
          '.log-lookup, .log-table .nb-table-wrap, .log-table tbody :is(tr, td, .nb-badge, button)',
        )
        .evaluateAll((nodes) =>
          nodes
            .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
            .map((n) => n.className),
        );
      expect(overflowing).toEqual([]);
      await page.setViewportSize({ width: 667, height: 320 });
      const detailButtons = page.locator('.log-table tbody tr td.is-action button');
      await detailButtons.first().click();
      const compact = page.locator('.nb-sheet:has(.log-detail-content)');
      const summary = compact.getByRole('button', { name: 'Copy request summary for this page' });
      await summary.evaluate((n) => n.scrollIntoView({ block: 'center' }));
      expect(
        await summary.evaluate((n) => {
          const r = n.getBoundingClientRect();
          return n.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }),
      ).toBe(true);
      await expect(compact.locator('.log-detail-content')).toBeVisible();
      expect(await compact.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
      await compact.getByRole('button', { name: 'Next record' }).click();
      await expect(compact.locator('h2')).toContainText(requestID(2));
      await expect(compact.locator('h2')).toBeFocused();
      await expect(compact.locator('h2')).toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(compact).toHaveCount(0);
      await expect(detailButtons.nth(1)).toBeFocused();
      await page.evaluate(() => {
        document.documentElement.style.removeProperty('font-size');
      });
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.locator('.log-table tbody button').first().click();
        const drawer = page.locator('.nb-sheet:has(.log-detail-content)');
        await expect(drawer).toContainText(/1 second(?!s)/);
        await expect(
          drawer.locator('summary').filter({ hasText: 'Technical information' }),
        ).toBeVisible();
        expect(await drawer.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(
          true,
        );
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              `logs-${role}-panel-${theme}-${width}.png`,
            ),
          });
        await drawer.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(drawer).toHaveCount(0);
      }
    }
    guard.assertNone();
  });

for (const role of ['admin', 'steward', 'user'] as const)
  for (const locale of ['zh', 'en'] as const)
    test(
      role + ' ' + locale + ' distinguishes missing models from unavailable keys',
      async ({ page }) => {
        const { origin, guard } = await prepare(page, role, locale, 1440);
        const path =
          role === 'admin'
            ? '/admin/api/logs'
            : role === 'steward'
              ? '/api/steward/logs'
              : '/api/logs';
        const missing = locale === 'zh' ? '模型不存在' : 'Model not found';
        const unavailable = locale === 'zh' ? '模型暂无可用来源' : 'No available model source';
        await mockJson(page, {
          origin,
          method: 'GET',
          path: path + '?page=1&page_size=20',
          body: {
            data: [
              {
                ...row(role, 1, true),
                caller_result_class: 'failed',
                caller_status: 404,
                caller_error_code: 'not_found',
                ...(role === 'user' ? {} : { attempt_count: '0' }),
              },
              {
                ...row(role, 2, true),
                caller_result_class: 'failed',
                caller_status: 503,
                caller_error_code: 'unbound_model',
                ...(role === 'user' ? {} : { attempt_count: '0' }),
              },
            ],
            next_cursor: null,
            pagination: windowFor(2, 1, 20),
          },
        });
        await page.goto(origin + (role === 'steward' ? '/steward?tab=logs' : '/logs'));
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => {
            localStorage.setItem('nb.theme', value);
            document.documentElement.dataset.theme = value;
          }, theme);
          for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: 900 });
            const results = page.locator('.log-table .log-result');
            await expect(results).toHaveCount(2);
            await expect(results.nth(0)).toHaveText(missing);
            await expect(results.nth(1)).toHaveText(unavailable);
            await expectPageToFit(page);
            if (process.env.NONBIRI_VISUAL_DIR)
              await page.screenshot({
                path: resolve(
                  process.env.NONBIRI_VISUAL_DIR,
                  ['log-availability', role, locale, theme, width].join('-') + '.png',
                ),
                fullPage: true,
              });
          }
        }
        guard.assertNone();
      },
    );
