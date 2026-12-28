import { expect, test } from './test';
import { resolve } from 'node:path';
import {
  clickDisclosure,
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import {
  assertNoSensitiveBrowserPersistence,
  collectConsoleViolations,
  installURLPersistenceObserver,
  mockPublicConfig,
  mockRoleSession,
  tabTo,
  useNarrowReducedMotion as configureNarrowReducedMotion,
} from './support';
import { FIXTURE_ORIGIN, USER_ORIGIN } from './ports';

type BrowserContext = Parameters<typeof installURLPersistenceObserver>[0];
type Page = Parameters<typeof collectConsoleViolations>[0];
type RouteHandler = NonNullable<Parameters<Page['route']>[1]>;
type Route = Parameters<RouteHandler>[0];

const SESSION_ONE = `dbs_${'A'.repeat(22)}`;
const SESSION_TWO = `dbs_${'B'.repeat(21)}Q`;
const TRACE_MARKER = 'debug-body-marker-abcdefghijkl';
const EVENT_ONE = `dbe_${'E'.repeat(21)}A`;

const LIMITS = {
  session_bytes: 4_194_304,
  traces: 32,
  events: 128,
  subscribers: 2,
  event_bytes: 524_288,
  trace_bytes: 786_432,
};

type DebugMode = 'dry' | 'live';

interface DebugFixture {
  embedding?: boolean;
  charity?: boolean;
  scenario: string;
  active: boolean;
  id: string;
  generation: string;
  revision: string;
  mode: DebugMode;
  lastEventId: string | null;
  startCalls: number;
  deleteCalls: number;
  modeWrites: Array<Record<string, unknown>>;
  eventLastIDs: string[];
  requestURLs: string[];
  eventConnections: number;
}

function metadata(fixture: DebugFixture) {
  return {
    active: true,
    id: fixture.id,
    generation: fixture.generation,
    revision: fixture.revision,
    mode: fixture.mode,
    created_at: 1,
    expires_at: 3_601,
    idle_expires_at: 601,
    inflight_count: 0,
    connected_subscribers: 0,
    last_event_id: fixture.lastEventId,
    limits: LIMITS,
  };
}

function makeFixture(scenario: string, active = false): DebugFixture {
  return {
    scenario,
    active,
    id: SESSION_ONE,
    generation: '1',
    revision: '1',
    mode: 'dry',
    lastEventId: active ? EVENT_ONE : null,
    startCalls: 0,
    deleteCalls: 0,
    modeWrites: [],
    eventLastIDs: [],
    requestURLs: [],
    eventConnections: 0,
  };
}

async function fulfillJSON(route: Route, value: unknown, status = 200) {
  await route.fulfill({
    status,
    headers: { 'cache-control': 'no-store', 'content-type': 'application/json' },
    body: JSON.stringify(value),
  });
}

async function installDebugFixture(page: Page, fixture: DebugFixture) {
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== USER_ORIGIN) {
      await route.fallback();
      return;
    }
    fixture.requestURLs.push(request.url());

    if (request.method() === 'GET' && url.pathname === '/api/debug/events') {
      fixture.eventConnections += 1;
      fixture.eventLastIDs.push(request.headers()['last-event-id'] ?? '');
      const scenario = fixture.scenario;
      if (scenario.startsWith('truncated-') && fixture.eventConnections === 1) {
        // Let the first parser failure exercise recovery; the next stream is
        // a stable local stream so the test can inspect the fail-closed view.
        fixture.scenario = 'basic-one-stream';
      }
      await route.continue({
        url: `${FIXTURE_ORIGIN}/fixture/debug-events?case=${scenario}&mode=${fixture.mode}&revision=${fixture.revision}&operation=${fixture.embedding ? 'embedding' : 'chat'}&scope=${fixture.charity ? 'charity' : 'self'}`,
      });
      return;
    }

    if (request.method() === 'GET' && url.pathname === '/api/debug/session') {
      await fulfillJSON(route, fixture.active ? metadata(fixture) : { active: false });
      return;
    }

    if (request.method() === 'POST' && url.pathname === '/api/debug/session') {
      fixture.startCalls += 1;
      fixture.active = true;
      fixture.id = fixture.startCalls === 1 ? SESSION_ONE : SESSION_TWO;
      fixture.generation = String(fixture.startCalls);
      fixture.revision = '1';
      fixture.mode = 'dry';
      fixture.lastEventId = null;
      if (
        fixture.scenario.startsWith('basic-auto-') ||
        fixture.scenario.startsWith('basic-one-') ||
        fixture.scenario.startsWith('basic-two-')
      ) {
        fixture.scenario = fixture.startCalls === 1 ? 'basic-one-stream' : 'basic-two-stream';
      }
      await fulfillJSON(route, metadata(fixture));
      return;
    }

    if (request.method() === 'POST' && url.pathname === '/api/debug/session/stop') {
      expect(request.postDataJSON()).toMatchObject({
        expected_session_id: fixture.id,
        expected_revision: fixture.revision,
      });
      fixture.deleteCalls += 1;
      fixture.active = false;
      await route.fulfill({ status: 204, headers: { 'cache-control': 'no-store' } });
      return;
    }

    if (request.method() === 'POST' && url.pathname === '/api/debug/session/replace') {
      expect(request.postDataJSON()).toMatchObject({
        expected_session_id: fixture.id,
        expected_revision: fixture.revision,
      });
      fixture.startCalls += 1;
      fixture.active = true;
      fixture.id = SESSION_TWO;
      fixture.generation = String(fixture.startCalls);
      fixture.revision = '1';
      fixture.mode = 'dry';
      fixture.lastEventId = null;
      fixture.scenario = 'basic-two-stream';
      await fulfillJSON(route, metadata(fixture));
      return;
    }

    if (request.method() === 'PUT' && url.pathname === '/api/debug/session/mode') {
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      fixture.modeWrites.push(body);
      fixture.revision = String(BigInt(fixture.revision) + 1n);
      if (body.mode === 'live') {
        fixture.mode = 'live';
      } else {
        fixture.mode = 'dry';
      }
      await fulfillJSON(route, metadata(fixture));
      return;
    }

    await route.fallback();
  });
}

async function prepareDebug(
  context: BrowserContext,
  page: Page,
  locale: 'en' | 'zh',
  theme: 'light' | 'dark',
  fixture: DebugFixture,
) {
  const consoleGuard = collectConsoleViolations(page);
  await installURLPersistenceObserver(context, [
    SESSION_ONE,
    SESSION_TWO,
    TRACE_MARKER,
    ...(fixture.embedding ? ['caller-supplied'] : []),
  ]);
  await configureNarrowReducedMotion(page);
  await page.addInitScript(
    ({ language, selectedTheme }) => {
      localStorage.setItem('nb.lang', language);
      localStorage.setItem('nb.theme', selectedTheme);
    },
    { language: locale, selectedTheme: theme },
  );
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  await installDebugFixture(page, fixture);
  return consoleGuard;
}

async function assertViewportContract(page: Page) {
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(
    true,
  );
  const overflow = await page.locator('body *').evaluateAll((nodes) =>
    nodes
      .map((node) => ({
        tag: node.tagName,
        className: node.className,
        right: node.getBoundingClientRect().right,
        width: node.getBoundingClientRect().width,
      }))
      .filter((node) => node.width > 0 && node.right > innerWidth + 1)
      .slice(0, 16),
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    JSON.stringify(overflow),
  ).toBe(true);
}

async function confirmSessionAction(page: Page, trigger: string, confirm: string) {
  await page.getByRole('button', { name: trigger }).first().click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: confirm }).click();
}

async function revealTraceMarker(page: Page, summary: RegExp) {
  const trace = page.locator('.debug-v2-trace').first();
  await trace.locator('details').first().locator('summary').first().click();
  await clickDisclosure(trace.getByText(summary));
  await expect(trace.locator('pre.debug-v2-json')).toContainText(TRACE_MARKER);
}

for (const locale of ['en', 'zh'] as const)
  for (const theme of ['light', 'dark'] as const)
    for (const width of [390, 1280])
      test(`Embedding Debug keeps private input in memory at ${locale} ${theme} ${width}`, async ({
        context,
        page,
      }) => {
        const fixture = makeFixture('basic-one-stream', true);
        fixture.embedding = true;
        fixture.charity = width === 390;
        fixture.mode = theme === 'dark' ? 'live' : 'dry';
        const guard = await prepareDebug(context, page, locale, theme, fixture);
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${USER_ORIGIN}/debug`);
        await clickDisclosure(
          page.getByText(
            locale === 'zh'
              ? '调试时客户端会收到什么？'
              : 'What does the client receive during debugging?',
            { exact: true },
          ),
        );
        await expect(page.locator('td').filter({ hasText: 'debug_live_cancelled' })).toContainText(
          '(409)',
        );
        const label =
          locale === 'zh'
            ? fixture.charity
              ? '公益向量嵌入'
              : '自用向量嵌入'
            : fixture.charity
              ? 'Charity embedding'
              : 'Personal embedding';
        const trace = page.locator('.debug-v2-trace').first();
        await expect(trace.locator('summary').first()).toContainText(label);
        await trace.locator('summary').first().click();
        const fields = trace.locator('.debug-v2-presence').first();
        await expect(fields.locator(':scope > div > dt')).toHaveText([
          'model',
          'input',
          'encoding_format',
          'dimensions',
          'user',
        ]);
        await expect(fields.locator('.nb-message-field > dt')).toHaveText([
          'model',
          'input',
          'encoding_format',
          'dimensions',
          'user',
        ]);
        await expect(fields).toContainText('base64');
        await expect(fields).toContainText('caller-supplied');
        await expect(trace).toContainText(
          fixture.mode === 'live' ? 'debug_live_result_captured' : 'debug_dry_run_intercepted',
        );
        await expect(trace.locator('textarea')).toHaveCount(0);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(page.locator('html')).toHaveAttribute(
          'lang',
          locale === 'zh' ? 'zh-CN' : 'en',
        );
        await assertViewportContract(page);
        const status = page.locator('.debug-v2-status');
        await expect(status.locator('.nb-stat')).toHaveCount(3);
        expect(
          await status
            .locator('.nb-stat')
            .evaluateAll((cells) =>
              cells.every((cell) => cell.scrollWidth <= cell.clientWidth + 1),
            ),
        ).toBe(true);
        if (process.env.NONBIRI_VISUAL_DIR)
          await status.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              `debug-status-${locale}-${theme}-${width}.png`,
            ),
          });
        if (process.env.NONBIRI_VISUAL_DIR)
          await trace.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              `embedding-debug-${locale}-${theme}-${width}.png`,
            ),
          });
        const stop = locale === 'zh' ? '停止会话' : 'Stop session';
        if (width === 390 && theme === 'light') {
          await trace
            .locator('summary')
            .filter({ hasText: locale === 'zh' ? /原始请求正文/ : /Raw request body/ })
            .click();
          const json = trace.locator('pre.debug-v2-json');
          await expect(json).toBeVisible();
          const buttons = page.locator('.debug-v2-actions button');
          const stopButton = page.getByRole('button', { name: stop, exact: true });
          const copy = trace.locator('.nb-actions .nb-copy-value button');
          for (const enlarged of [320, 768]) {
            await withEnlargedView(page, enlarged, 'page', async () => {
              await assertViewportContract(page);
              await expectControlsInFrame(buttons, '.card');
              await expectWholeWords(buttons);
              await expectWholeWords(status.locator('.nb-badge'), '[A-Za-z]{3,}|已连接');
              await expectControlsInFrame(
                trace.locator(
                  '.debug-v2-sections, .debug-v2-presence, .nb-message-field pre, .debug-v2-json, .nb-actions button',
                ),
                '.debug-v2-trace',
              );
              await expectSingleLineActions(copy);
              if (enlarged === 320) {
                await stopButton.click();
                await expect(page.getByRole('alertdialog')).toBeVisible();
                await page.keyboard.press('Escape');
                await expect(stopButton).toBeFocused();
                expect(fixture.deleteCalls).toBe(0);
              }
            });
          }
        }
        await confirmSessionAction(page, stop, stop);
        await expect(page.locator('.debug-v2-trace')).toHaveCount(0);
        await expect(page.getByText('caller-supplied')).toHaveCount(0);
        await assertNoSensitiveBrowserPersistence(page, [
          SESSION_ONE,
          SESSION_TWO,
          TRACE_MARKER,
          'caller-supplied',
        ]);
        guard.assertNone();
      });

for (const revision of ['1', '9223372036854775807']) {
  test(`Debug dates stay paired with their labels at revision ${revision}`, async ({
    context,
    page,
  }) => {
    const fixture = makeFixture('basic-one-stream', true);
    fixture.revision = revision;
    const guard = await prepareDebug(context, page, 'en', 'light', fixture);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(USER_ORIGIN + '/debug');
    await page.evaluate(() => (document.documentElement.style.fontSize = '28px'));
    const lifetime = page.locator('.debug-v2-lifetime');
    await expect(lifetime.locator('dt')).toHaveText(['Expires', 'Idle expiry', 'Version']);
    const values = lifetime.locator('dd');
    await expect(values.last()).toHaveText(revision);
    const dates = await values.allTextContents();
    expect(dates[0]).toMatch(/\d/);
    expect(dates[1]).toMatch(/\d/);
    expect(dates[0]).not.toBe(dates[1]);
    await expectControlsInFrame(lifetime.locator('dt, dd'), '.card');
    if (revision === '1') {
      const label = await lifetime.locator('dt').last().boundingBox();
      const value = await values.last().boundingBox();
      expect(Math.max(label!.y, value!.y)).toBeLessThan(
        Math.min(label!.y + label!.height, value!.y + value!.height),
      );
    }
    await assertViewportContract(page);
    guard.assertNone();
  });
}

test('retries a failed Debug start and copies only the explicitly formatted trace', async ({
  context,
  page,
}) => {
  const fixture = makeFixture('basic-auto-stream');
  await prepareDebug(context, page, 'en', 'light', fixture);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: USER_ORIGIN });
  let starts = 0;
  await page.route('**/api/debug/session', async (route) => {
    if (route.request().method() === 'POST' && ++starts === 1) {
      await fulfillJSON(
        route,
        { error: { code: 'invalid_request', message: 'Fixture start declined' } },
        400,
      );
    } else await route.fallback();
  });
  await page.goto(USER_ORIGIN + '/debug');
  const start = page.getByRole('button', { name: 'Start Debug', exact: true }).first();
  await start.click();
  await expect(page.getByRole('alert')).toContainText(/Fixture start declined|invalid|could not/i);
  await expect(page.getByRole('heading', { name: 'No active Debug session' })).toBeVisible();
  await start.click();
  const trace = page.locator('.debug-v2-trace').first();
  const summary = trace.locator('summary').first();
  await expect(summary).toContainText('HTTP 422');
  await expect(summary).toContainText('debug_dry_run_intercepted');
  await expect(trace.locator('pre.debug-v2-json')).toHaveCount(0);
  await revealTraceMarker(page, /Raw request body/);
  const body = trace.locator('pre.debug-v2-json');
  const raw = await body.innerText();
  const format = trace.getByRole('button', { name: 'Format JSON' });
  await format.click();
  const pretty = JSON.stringify(JSON.parse(raw), null, 2);
  await expect(body).toHaveText(pretty, { useInnerText: true });
  await expect(format).toHaveCSS('text-decoration-line', 'underline');
  await trace.getByRole('button', { name: 'Copy Request', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n')),
    )
    .toBe(pretty);
  await format.click();
  expect(await body.innerText()).toBe(raw);
  await expect(format).not.toHaveCSS('text-decoration-line', 'underline');
  expect(starts).toBe(2);
});

test('Debug route starts dry, replaces, confirms live, and stops without retaining secrets', async ({
  context,
  page,
}) => {
  const fixture = makeFixture('basic-auto-stream');
  const consoleGuard = await prepareDebug(context, page, 'en', 'light', fixture);

  await page.goto(`${USER_ORIGIN}/debug`);
  await expect(page.getByRole('heading', { name: 'Records', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No active Debug session' })).toBeVisible();
  const start = page.getByRole('button', { name: 'Start Debug' }).first();
  await tabTo(page, start);
  await expect(start).toBeFocused();
  await start.press('Enter');

  const connection = page.locator('.card').filter({
    has: page.getByRole('heading', { name: 'Connection and mode' }),
  });
  await expect(connection.getByText('Connected', { exact: true })).toBeVisible();
  await expect(
    connection.getByText('Preview (Dry, no provider call)', { exact: true }),
  ).toBeVisible();
  await revealTraceMarker(page, /Raw request body/);
  await expect(page.getByText(SESSION_ONE)).toHaveCount(0);
  expect(fixture.modeWrites).toEqual([]);

  const stop = page.getByRole('button', { name: 'Stop session' }).first();
  await tabTo(page, stop);
  await expect(stop).toBeFocused();

  await page.getByRole('button', { name: 'Start over' }).press('Enter');
  const replaceDialog = page.getByRole('alertdialog');
  await expect(replaceDialog).toBeVisible();
  await replaceDialog.getByRole('button', { name: 'Replace session' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Connection and mode' })).toBeVisible();
  await expect(page.getByText(SESSION_TWO)).toHaveCount(0);
  await expect(page.getByText(SESSION_ONE)).toHaveCount(0);
  await expect.poll(() => fixture.eventConnections).toBe(2);
  await expect(connection.getByText('Connected', { exact: true })).toBeVisible();
  await expect(
    connection.getByText('Preview (Dry, no provider call)', { exact: true }),
  ).toBeVisible();

  const live = page.getByRole('button', { name: 'Enable live mode' });
  await live.focus();
  await page.keyboard.press('Space');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole('button', { name: 'Send live requests' });
  await confirm.focus();
  await page.keyboard.press('Enter');
  await expect(connection.getByText('Send to provider (Live)', { exact: true })).toBeVisible();
  expect(fixture.modeWrites).toContainEqual({
    mode: 'live',
    expected_revision: '1',
    expected_session_id: SESSION_TWO,
    live_confirmation: true,
  });

  await confirmSessionAction(page, 'Stop session', 'Stop session');
  await expect(page.getByRole('heading', { name: 'No active Debug session' })).toBeVisible();
  expect(fixture.startCalls).toBe(2);
  expect(fixture.deleteCalls).toBe(1);
  expect(
    fixture.requestURLs.every(
      (url) => ![SESSION_ONE, SESSION_TWO, TRACE_MARKER].some((token) => url.includes(token)),
    ),
  ).toBe(true);
  await assertViewportContract(page);
  await assertNoSensitiveBrowserPersistence(page, [SESSION_ONE, SESSION_TWO, TRACE_MARKER]);
  consoleGuard.assertNone();
});

test('Debug retires a pending confirmation and keeps the session change notice reachable', async ({
  context,
  page,
}) => {
  const fixture = makeFixture('basic-one-stream', true);
  const consoleGuard = await prepareDebug(context, page, 'en', 'light', fixture);
  let end!: () => void;
  const ready = new Promise<void>((resolve) => {
    end = resolve;
  });
  await page.route(
    '**/api/debug/events',
    async (route) => {
      await ready;
      const terminal = {
        version: 2,
        event_id: EVENT_ONE,
        session_id: SESSION_ONE,
        generation: '1',
        kind: 'session_end',
        occurred_at: 2,
        data: { reason: 'replaced', cancelled_inflight_count: 0 },
      };
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `id: ${EVENT_ONE}\nevent: session_end\ndata: ${JSON.stringify(terminal)}\n\n`,
      });
    },
    { times: 1 },
  );
  const live = page.getByRole('button', { name: 'Enable live mode' });
  try {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto(`${USER_ORIGIN}/debug`);
    await page.evaluate(() => (document.documentElement.style.fontSize = '28px'));
    await live.press('Enter');
    await expect(page.getByRole('alertdialog')).toBeVisible();
    fixture.scenario = 'basic-two-stream';
    fixture.generation = '2';
    fixture.id = SESSION_TWO;
  } finally {
    end();
  }
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  const notice = page.getByRole('alert').filter({ hasText: 'The session changed' });
  await expect(notice).toBeFocused();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  await expect(page.locator('.debug-v2-lifetime')).toBeVisible();
  await expect(notice).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  await expect(live).toBeFocused();
  await live.press('Enter');
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(live).toBeFocused();
  expect(fixture.modeWrites).toEqual([]);
  await assertViewportContract(page);
  await assertNoSensitiveBrowserPersistence(page, [SESSION_ONE, SESSION_TWO, TRACE_MARKER]);
  consoleGuard.assertNone();
});

test('Debug reconnect accepts a fresh bounded snapshot after stream closure', async ({
  context,
  page,
}) => {
  const fixture = makeFixture('reconnect-stream', true);
  const consoleGuard = await prepareDebug(context, page, 'en', 'dark', fixture);

  await page.goto(`${USER_ORIGIN}/debug`);
  await expect(page.getByRole('heading', { name: 'Records', exact: true })).toBeVisible();
  const connection = page.locator('.card').filter({
    has: page.getByRole('heading', { name: 'Connection and mode' }),
  });
  await expect(connection.getByText('Connected', { exact: true })).toBeVisible();
  await revealTraceMarker(page, /Raw request body/);
  await expect.poll(() => fixture.eventLastIDs.length).toBeGreaterThanOrEqual(2);
  expect(fixture.eventLastIDs[0]).toBe('');
  await expect(
    connection.getByText('Preview (Dry, no provider call)', { exact: true }),
  ).toBeVisible();

  await confirmSessionAction(page, 'Stop session', 'Stop session');
  await expect(page.getByRole('heading', { name: 'No active Debug session' })).toBeVisible();
  expect(fixture.deleteCalls).toBe(1);
  expect(
    fixture.requestURLs.every(
      (url) => ![SESSION_ONE, SESSION_TWO, TRACE_MARKER].some((token) => url.includes(token)),
    ),
  ).toBe(true);
  await assertViewportContract(page);
  await assertNoSensitiveBrowserPersistence(page, [SESSION_ONE, SESSION_TWO, TRACE_MARKER]);
  consoleGuard.assertNone();
});

test('Debug gap and truncated-event recovery stays visibly safe in Chinese dark mode', async ({
  context,
  page,
}) => {
  const fixture = makeFixture('gap-stream');
  const consoleGuard = await prepareDebug(context, page, 'zh', 'dark', fixture);

  await page.goto(`${USER_ORIGIN}/debug`);
  await expect(page.getByRole('heading', { name: '记录', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '开始调试' }).first().click();
  const connection = page.locator('.card').filter({
    has: page.getByRole('heading', { name: '连接与模式' }),
  });
  await expect(connection.getByText('已连接', { exact: true })).toBeVisible();
  await expect(connection.getByText(/实时更新中断（更新记录已清除）/)).toBeVisible();
  await expect(connection.getByText('预览（Dry，不发往服务商）', { exact: true })).toBeVisible();
  expect(await page.locator('html').getAttribute('lang')).toBe('zh-CN');
  expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');

  await confirmSessionAction(page, '停止会话', '停止会话');
  await expect(page.getByText('没有进行中的调试会话')).toBeVisible();
  await assertViewportContract(page);
  await page.setViewportSize({ width: 780, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '200%';
  });
  await expect(page.getByRole('heading', { name: '记录', exact: true })).toBeVisible();
  expect(fixture.eventConnections).toBe(1);
  expect(
    fixture.requestURLs.every(
      (url) => ![SESSION_ONE, SESSION_TWO, TRACE_MARKER].some((token) => url.includes(token)),
    ),
  ).toBe(true);
  await assertNoSensitiveBrowserPersistence(page, [SESSION_ONE, SESSION_TWO, TRACE_MARKER]);
  consoleGuard.assertNone();
});

test('Debug mismatched SSE event requires explicit safe recovery without browser persistence', async ({
  context,
  page,
}) => {
  const fixture = makeFixture('truncated-stream');
  const consoleGuard = await prepareDebug(context, page, 'en', 'light', fixture);

  await page.goto(`${USER_ORIGIN}/debug`);
  await page.getByRole('button', { name: 'Start Debug' }).first().click();
  await expect(page.getByRole('alert')).toContainText('The service returned an invalid response.');
  await page.getByRole('button', { name: 'Retry' }).click();
  const connection = page.locator('.card').filter({
    has: page.getByRole('heading', { name: 'Connection and mode' }),
  });
  await expect(connection.getByText('Connected', { exact: true })).toBeVisible();
  await expect(
    connection.getByText('Preview (Dry, no provider call)', { exact: true }),
  ).toBeVisible();
  await expect.poll(() => fixture.eventConnections).toBeGreaterThanOrEqual(2);
  await confirmSessionAction(page, 'Stop session', 'Stop session');
  await expect(page.getByRole('heading', { name: 'No active Debug session' })).toBeVisible();
  expect(fixture.eventLastIDs[0]).toBe('');
  expect(
    fixture.requestURLs.every(
      (url) => ![SESSION_ONE, SESSION_TWO, TRACE_MARKER].some((token) => url.includes(token)),
    ),
  ).toBe(true);
  await assertNoSensitiveBrowserPersistence(page, [SESSION_ONE, SESSION_TWO, TRACE_MARKER]);
  consoleGuard.assertNone();
});
