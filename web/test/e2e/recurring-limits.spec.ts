import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type {
  RecurringLimitRuleView,
  RecurringLimitsWritePayload,
} from '../../src/shared/operations/recurringLimits';
import {
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { expect, test, type Page } from './test';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertNoSensitiveBrowserPersistence,
  assertReadableSelection,
  installURLPersistenceObserver,
  mockPublicConfig,
  mockRoleSession,
} from './support';
import { numberedPage, numberedResponse } from './numbered-fixtures';

type BrowserContext = Parameters<typeof installURLPersistenceObserver>[0];
type Route = Parameters<Parameters<Page['route']>[1]>[0];

const NOW = 1_800_000_000;
const RULE_ID = `qlr_${'A'.repeat(21)}Q`;
const MARKER = 'quota-draft-ephemeral-7e49a2c1';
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

test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus || !process.env.NONBIRI_VISUAL_DIR) return;
  const dir = resolve(process.env.NONBIRI_VISUAL_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(
    resolve(dir, 'quota-failure-page.txt'),
    await page.locator('body').ariaSnapshot(),
  );
  await page.screenshot({ path: resolve(dir, 'quota-failure-page.png'), fullPage: true });
});

const KEY = {
  id: '11',
  endpoint_key_id: '21',
  display_head: 'safe-head',
  display_tail: 'safe-tail',
  safe_source: {
    kind: 'custom',
    connector_type: 'openai-compatible',
    base_url: 'https://donor.example.test/v1',
  },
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
  expires_at: null,
  failure_disable_threshold: '10',
  smart_backoff: null,
  streak: { generation: '1', count: '0', failure_disabled: false },
  ended_reason: null,
};

function rule(overrides: Partial<RecurringLimitRuleView> = {}): RecurringLimitRuleView {
  return {
    id: RULE_ID,
    mode: 'reset',
    interval: '5h',
    alignment: 'first_success',
    time_zone: 'UTC',
    week_starts_on: null,
    metric: 'calls',
    limit: '100',
    used: '90',
    reserved: '5',
    remaining: '5',
    state: 'available',
    period_start: NOW,
    period_end: NOW + 18_000,
    next_transition_at: NOW + 18_000,
    ...overrides,
  };
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify(body),
  });
}

function donationPageItem(
  value: Record<string, unknown>,
  role: 'admin' | 'steward' | 'owner',
): Record<string, unknown> {
  const keys = Array.isArray(value.keys)
    ? value.keys.filter(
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
  const common = {
    id: value.id,
    status: value.status,
    revision: value.revision,
    description: value.description,
    review_result: value.review_result,
    created_at: value.created_at,
    updated_at: value.updated_at,
    key_count: String(keys.length),
    state_counts: stateCounts,
    source_count: String(sources.length),
    sources,
  };
  if (role === 'owner') return common;
  const owner = value.owner;
  return {
    ...common,
    handling: value.handling,
    reviewer: value.reviewer ?? null,
    owner: owner === null || typeof owner !== 'object' || Array.isArray(owner) ? null : owner,
  };
}

function donationKeyPageItem(
  value: Record<string, unknown>,
  role: 'admin' | 'steward' | 'owner',
  rules: RecurringLimitRuleView[],
): Record<string, unknown> {
  const keys = Array.isArray(value.keys) ? value.keys : [];
  const key = keys[0];
  if (key === null || typeof key !== 'object' || Array.isArray(key)) {
    throw new Error('Recurring-limit fixture donation has no key.');
  }
  return {
    ...(key as Record<string, unknown>),
    donation_id: value.id,
    key_id: (key as Record<string, unknown>).id,
    donation_revision: value.revision,
    rule_count: String(rules.length),
    rules: [...rules]
      .sort((left, right) => Number(right.state === 'limited') - Number(left.state === 'limited'))
      .slice(0, 3),
    ...(role === 'owner' ? {} : { handling: value.handling, max_concurrency: 2, max_rpm: 30 }),
  };
}

async function prepare(
  context: BrowserContext,
  page: Page,
  role: 'admin' | 'steward' | 'owner',
  locale: 'en' | 'zh',
  theme: 'light' | 'dark',
  width: number,
) {
  const station = role === 'admin' ? 'admin' : 'user';
  const origin = role === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
  const base = role === 'admin' ? '/admin/api' : role === 'steward' ? '/api/steward' : '/api';
  const path = `${base}/donations/7/keys/11/recurring-limits`;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error' && message.type() !== 'warning') return;
    if (message.location().url === `${origin}${path}` && /status of 409/.test(message.text()))
      return;
    errors.push(message.text());
  });
  await installURLPersistenceObserver(context, [MARKER]);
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
  await mockRoleSession(
    page,
    station,
    role === 'steward' ? 'level6' : role === 'owner' ? 'user' : 'admin',
  );
  const state = {
    revision: '7',
    rules: [rule()],
    reads: 0,
    writes: [] as Array<{ payload: RecurringLimitsWritePayload; key: string }>,
    firstReadInvalid: false,
    firstWriteUnknown: false,
    firstWriteConflict: false,
    releaseSave: null as null | (() => void),
    pauseSave: false,
  };
  const receipts = new Map<
    string,
    { donation_id: string; key_id: string; donation_revision: string }
  >();
  const donation = () => {
    const common = {
      id: '7',
      status: 'approved',
      revision: state.revision,
      description: 'Synthetic recurring quota donation',
      review_result: { decision: 'approve', reason: 'Reviewed', reviewed_at: NOW },
      created_at: NOW - 60,
      updated_at: NOW,
    };
    return role === 'owner'
      ? { ...common, keys: [KEY] }
      : {
          ...common,
          keys: [
            { ...KEY, binding_count: '0', idle: true, authorized_expires_at: null, safe_note: '' },
          ],
          owner:
            role === 'steward'
              ? null
              : { user_id: '42', discord_id: null, display_name: 'Synthetic donor' },
          reviewer: { user_id: null, role: 'admin' },
          handling: {
            state: 'pending',
            revision: '1',
            processed_at: null,
            processed_by_role: null,
            closed_at: null,
            closed_reason: null,
          },
        };
  };
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.fallback();
    if (request.method() === 'GET' && url.pathname === `${base}/donations/7/uses`) {
      expect([...url.searchParams.entries()]).toEqual([
        ['page', '1'],
        ['page_size', '100'],
        ['donation_key_id', '11'],
      ]);
      return json(route, numberedResponse([], '1', 100));
    }
    if (request.method() === 'GET' && url.pathname === `${base}/donations`) {
      return json(
        route,
        numberedResponse(
          [donationPageItem(donation(), role)],
          url.searchParams.get('page') ?? '1',
          Number(url.searchParams.get('page_size') ?? '20'),
        ),
      );
    }
    if (request.method() === 'GET' && url.pathname === `${base}/donations/7/keys`) {
      return json(
        route,
        numberedPage([donationKeyPageItem(donation(), role, state.rules)], url.searchParams),
      );
    }
    if (request.method() === 'GET' && url.pathname === `${base}/donations/7`) {
      return json(route, donation());
    }
    if (url.pathname !== path) return route.fallback();
    if (request.method() === 'GET') {
      state.reads++;
      if (state.firstReadInvalid && state.reads === 1) return json(route, { invalid: true });
      return json(route, {
        donation_id: '7',
        key_id: '11',
        donation_revision: state.revision,
        server_now: NOW,
        rules: state.rules,
      });
    }
    if (request.method() === 'PUT') {
      const payload = request.postDataJSON() as RecurringLimitsWritePayload;
      const key = request.headers()['idempotency-key'] ?? '';
      state.writes.push({ payload, key });
      const prior = receipts.get(key);
      if (prior) return json(route, prior);
      if (state.firstWriteConflict && state.writes.length === 1) {
        state.revision = '8';
        state.rules = [
          rule({
            time_zone: 'Asia/Tokyo',
            interval: 'week',
            alignment: 'calendar',
            week_starts_on: 7,
            period_start: Date.UTC(2027, 0, 9, 15) / 1000,
            period_end: Date.UTC(2027, 0, 16, 15) / 1000,
            next_transition_at: Date.UTC(2027, 0, 16, 15) / 1000,
          }),
        ];
        return json(
          route,
          {
            error: { code: 'conflict', source: 'platform', message: 'Synthetic concurrent edit.' },
          },
          409,
        );
      }
      if (state.pauseSave) {
        await new Promise<void>((done) => {
          state.releaseSave = done;
        });
      }
      state.revision = String(BigInt(state.revision) + 1n);
      const previousRules = state.rules;
      state.rules = payload.rules.map((input, index) => {
        const previous = previousRules.find((entry) => entry.id === input.id);
        const structural =
          !previous ||
          (
            ['mode', 'interval', 'alignment', 'time_zone', 'week_starts_on', 'metric'] as const
          ).some((field) => previous[field] !== input[field]);
        const retained = structural ? 0n : 95n;
        const reset = structural
          ? {
              used: '0',
              reserved: '0',
              state:
                input.alignment === 'first_success'
                  ? ('waiting_first_success' as const)
                  : ('available' as const),
              period_start:
                input.alignment === 'calendar' ? Date.UTC(2027, 0, 12, 18, 30) / 1000 : null,
              period_end:
                input.alignment === 'calendar' ? Date.UTC(2027, 0, 19, 18, 30) / 1000 : null,
              next_transition_at:
                input.alignment === 'calendar' ? Date.UTC(2027, 0, 19, 18, 30) / 1000 : null,
            }
          : {};
        return rule({
          ...input,
          ...reset,
          id: input.id ?? `qlr_${String.fromCharCode(66 + index).repeat(21)}Q`,
          remaining:
            input.metric === 'calls'
              ? String(BigInt(input.limit) > retained ? BigInt(input.limit) - retained : 0n)
              : '0',
        });
      });
      const receipt = { donation_id: '7', key_id: '11', donation_revision: state.revision };
      receipts.set(key, receipt);
      if (state.firstWriteUnknown && state.writes.length === 1)
        return json(route, { invalid: true });
      return json(route, receipt);
    }
    return route.fallback();
  });
  const open = async () => {
    if (role === 'owner') {
      await page.goto(`${origin}/charity/donations/7`);
    } else {
      await page.goto(role === 'admin' ? `${origin}/charity` : `${origin}/steward?tab=charity`);
      await page
        .getByRole('button', { name: locale === 'zh' ? '审核' : 'Review', exact: true })
        .click();
    }
    await expect(page.locator('.recurring-limits-disclosure')).toHaveCount(1);
  };
  const expand = () => page.locator('.recurring-limits-disclosure > summary').click();
  const check = async (name: string) => {
    await expect(page.locator('html')).toHaveAttribute('lang', locale === 'zh' ? 'zh-CN' : 'en');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await assertNoSensitiveBrowserPersistence(page, [MARKER]);
    expect(errors).toEqual([]);
    if (process.env.NONBIRI_VISUAL_DIR) {
      const dir = resolve(process.env.NONBIRI_VISUAL_DIR);
      await mkdir(dir, { recursive: true });
      await page
        .locator('.recurring-limits-disclosure')
        .screenshot({ path: resolve(dir, `${name}.png`) });
    }
  };
  return { state, open, expand, check };
}

test.describe('recurring limits in the complete charity pages', () => {
  test.use({ timezoneId: 'America/New_York' });

  for (const locale of ['en', 'zh'] as const) {
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1440, 390]) {
        test(`recurring token units in ${locale} ${theme} at ${width}px`, async ({
          context,
          page,
        }) => {
          const flow = await prepare(context, page, 'admin', locale, theme, width);
          flow.state.rules = [
            rule({
              metric: 'input_tokens',
              interval: '1h',
              limit: '832500',
              used: '1234',
              reserved: '56',
              remaining: '831210',
              period_start: NOW,
              period_end: NOW + 3600,
              next_transition_at: NOW + 3600,
            }),
          ];
          await flow.open();
          await flow.expand();
          const card = page.locator('.recurring-limits__rule');
          const expected =
            locale === 'zh'
              ? ['1,234 Token', '56 Token', '831,210 Token', '832,500 Token']
              : ['1,234 tokens', '56 tokens', '831,210 tokens', '832,500 tokens'];
          await expect(card.locator('.recurring-limits__metrics dd')).toHaveText(expected);
          const summary = card.locator('.recurring-limits__summary-text');
          if (locale === 'en' && theme === 'light') {
            await assertReadableSelection(card.getByLabel('Starts at', { exact: true }));
          }
          const progress = `${expected[0]} / ${expected[3]}`;
          await expect(summary).toContainText(progress);
          await expect(card.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0.15');
          const numberBounds = await card
            .locator('.recurring-limits__metrics dd')
            .evaluateAll((nodes) =>
              nodes.map((node) => {
                const range = document.createRange();
                range.selectNodeContents(node);
                return {
                  text: node.textContent,
                  lines: range.getClientRects().length,
                  width: node.clientWidth,
                  scrollWidth: node.scrollWidth,
                };
              }),
            );
          const name = `quota-units-${locale}-${theme}-${width}`;
          await flow.check(name);
          expect(
            numberBounds.every((node) => node.lines === 1 && node.scrollWidth <= node.width),
            JSON.stringify(numberBounds),
          ).toBe(true);
          await card.scrollIntoViewIfNeeded();
          if (process.env.NONBIRI_VISUAL_DIR) {
            await page.screenshot({
              path: resolve(process.env.NONBIRI_VISUAL_DIR, `${name}-viewport.png`),
            });
          }
          const toggle = card.locator('.recurring-limits__toggle');
          await toggle.click();
          await expect(toggle).toHaveAttribute('aria-expanded', 'false');
          await expect(card.locator('.recurring-limits__metrics')).toHaveCount(0);
          await expect(summary).toContainText(progress);
          await toggle.click();
          await card
            .getByRole('combobox', { name: locale === 'zh' ? '计量维度' : 'Measure', exact: true })
            .selectOption('credits');
          await expect(summary).toContainText(locale === 'zh' ? '832,500积分' : '832,500 credits');
          await expect(card.locator('.recurring-limits__metrics dd')).toHaveText(expected);
        });
      }
    }
  }

  test('admin retries the initial read, edits one key, and retains the saved rules through refresh', async ({
    context,
    page,
  }) => {
    const flow = await prepare(context, page, 'admin', 'en', 'light', 1280);
    flow.state.firstReadInvalid = true;
    flow.state.pauseSave = true;
    await flow.open();
    expect(flow.state.reads).toBe(0);
    await flow.expand();
    await page
      .locator('.recurring-limits-disclosure')
      .getByRole('button', { name: 'Retry', exact: true })
      .click();
    const editor = page.locator('.recurring-limits');
    await editor.getByLabel('Limit', { exact: true }).fill('999');
    await editor.getByRole('button', { name: 'Discard changes', exact: true }).click();
    await expect(editor.getByLabel('Limit', { exact: true })).toHaveValue('100');
    await editor.getByLabel('Limit', { exact: true }).fill('150');
    await editor.getByRole('combobox', { name: 'Period', exact: true }).selectOption('week');
    await editor.getByRole('combobox', { name: 'Starts at', exact: true }).selectOption('calendar');
    await editor.getByRole('combobox', { name: 'Week starts on', exact: true }).selectOption('3');
    await editor.getByLabel('Time zone', { exact: true }).fill(MARKER);
    await expect(
      editor.getByRole('button', { name: 'Save recurring limits', exact: true }),
    ).toBeDisabled();
    const zone = editor.getByRole('combobox', { name: 'Time zone', exact: true });
    await zone.fill('Asia/Kol');
    await zone.press('ArrowDown');
    await page.getByRole('option', { name: 'Asia/Kolkata', exact: true }).click();
    await expect(editor).toContainText('UTC+5:30');
    await expect(editor).toContainText('changes structure');
    await editor.getByRole('button', { name: 'Save recurring limits', exact: true }).click();
    await expect.poll(() => flow.state.writes.length).toBe(1);
    await expect(editor.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled();
    await expect(editor.getByLabel('Limit', { exact: true })).toBeDisabled();
    const skip = page.locator('.skip-link');
    await skip.focus();
    await expect(skip).toBeInViewport();
    flow.state.releaseSave?.();
    await expect(editor).toContainText('Recurring limits saved.');
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    expect(flow.state.writes[0]?.payload).toEqual({
      expected_revision: '7',
      rules: [
        {
          id: RULE_ID,
          mode: 'reset',
          interval: 'week',
          alignment: 'calendar',
          anchor_local: null,
          time_zone: 'Asia/Kolkata',
          week_starts_on: 3,
          metric: 'calls',
          limit: '150',
        },
      ],
    });
    expect(flow.state.writes[0]?.key).toMatch(/^[A-Za-z0-9_-]{22,128}$/);
    await editor.getByRole('button', { name: /^Collapse rule:/ }).click();
    await expect(editor.locator('.recurring-limits__summary-text')).toContainText(
      '0 calls / 150 calls',
    );
    await flow.check('quota-admin-1280-light-en');
    await page.setViewportSize({ width: 320, height: 900 });
    await flow.check('quota-admin-320-light-en');
    await flow.open();
    await flow.expand();
    await expect(editor.getByLabel('Limit', { exact: true })).toHaveValue('150');
    await expect(editor.getByLabel('Time zone', { exact: true })).toHaveValue('Asia/Kolkata');
    expect(flow.state.writes).toHaveLength(1);
  });

  for (const locale of ['en', 'zh'] as const) {
    test(`model quota controls and rule order survive zoom in ${locale}`, async ({
      context,
      page,
    }) => {
      const zh = locale === 'zh';
      const flow = await prepare(context, page, zh ? 'steward' : 'admin', locale, 'light', 390);
      const name = 'example/model';
      const chosen = zh ? 'America/Indiana/Indianapolis' : 'Asia/Kolkata';
      await page.route('**/api/time-zones', (route) =>
        json(route, {
          version: 'go1.26.6-zoneinfo',
          zones: ['America/Indiana/Indianapolis', 'America/New_York', 'Asia/Kolkata', 'UTC'],
        }),
      );
      await page.route('**/donations/7/keys/11/model-limits?*', async (route) => {
        expect(route.request().method()).toBe('GET');
        const params = new URL(route.request().url()).searchParams;
        const limits = {
          credits: null,
          calls: '100',
          tokens: null,
          input_tokens: null,
          output_tokens: null,
        };
        const zero = {
          credits: '0',
          calls: '0',
          tokens: '0',
          input_tokens: '0',
          output_tokens: '0',
        };
        const model = {
          upstream_model_id: name,
          limits,
          remaining: limits,
          used: zero,
          reserved: zero,
          unattributed_total_tokens: '0',
          tracking_started_at: NOW,
          historical_costs_partial: false,
        };
        return json(route, {
          ...numberedPage([model], params),
          donation_id: '7',
          key_id: '11',
          donation_revision: flow.state.revision,
        });
      });
      await flow.open();
      const panel = page.locator('.model-limits');
      await panel.locator(':scope > summary').click();
      const button = (label: string) => panel.getByRole('button', { name: label, exact: true });
      const edit = button(zh ? '配置' : 'Configure');
      await expect(edit).toBeVisible();
      await withEnlargedView(page, 280, 'both', async () => {
        await expectSingleLineActions(edit);
        await edit.click();
        await expect(panel.locator('h3.model-limits__model')).toHaveText(name);
        const sections = panel.locator('.nb-actions[role="group"] > button');
        await expectWholeWords(sections.or(button(zh ? '返回模型列表' : 'Back to models')));
        await expectWholeWords(
          panel.locator('form .nb-field__help:visible, form .nb-fields__legend:visible'),
          '[A-Za-z]{3,}|已用|预留|剩余',
        );
        await button(zh ? '周期额度' : 'Recurring quotas').click();
        const rule = panel.locator('.recurring-limits__rule');
        await expect(rule).toHaveCount(1);
        const summary = rule.locator('.recurring-limits__summary-text');
        const toggle = rule.locator('.recurring-limits__toggle');
        const summaryText = zh
          ? '规则 1 · 刷新 · 周期: 5 小时 · 调用次数 · 90次 / 100次'
          : 'Rule 1 · Reset · Period: 5 hours · Calls · 90 calls / 100 calls';
        await expect(summary).toHaveText(summaryText);
        await expect(toggle).toHaveAccessibleName(
          (zh ? '收起规则: ' : 'Collapse rule: ') + summaryText,
        );
        await expectWholeWords(
          summary,
          zh ? '规则 1|5 小时|90次|100次' : 'Rule 1|5 hours|90 calls|100 calls',
        );
        const zone = panel.locator('.recurring-limits__account-scope');
        await expect(zone).toHaveText(/America\/New_York$/);
        await expectWholeWords(zone, '[A-Za-z]{3,}|浏览器|时区');
        const arrows = rule.getByRole('button', { name: zh ? /^(上移|下移)$/ : /^Move / });
        if (zh) await expectSingleLineActions(arrows, 2);
        await expectWholeWords(rule.locator('button, dt'), '[A-Za-z]{3,}|上移|下移|删除|规则');
        await expectWholeWords(rule.locator('.nb-wrapping-select__label, .nb-field__help'));
        await button(zh ? '+ 每日重置' : '+ Daily reset').click();
        await expect(rule).toHaveCount(2);
        const added = rule.last();
        if (zh) {
          const note = added.locator('.recurring-limits__new-note');
          await expect(note).toHaveText('已发出的请求仍按原规则结算。');
          await expectWholeWords(note, '发出|请求|原规则|结算');
          await expectWholeWords(
            rule.first().locator('.recurring-limits__time'),
            '周期|时间|重置|恢复|时区|首次|成功|公益|调用',
          );
        }
        const timeZone = added.getByRole('combobox', {
          name: zh ? '时区' : 'Time zone',
          exact: true,
        });
        await timeZone.fill(chosen.slice(0, 8));
        await expect(timeZone).toHaveAccessibleDescription(
          zh
            ? '从列表选择时区后可查看当地时间。'
            : 'Choose a time zone from the list to see local time.',
        );
        if (zh) {
          await expectWholeWords(
            added.locator('.nb-field__help').filter({ hasText: '从列表' }),
            '选择|时区|当地|时间',
          );
        }
        await timeZone.press('ArrowDown');
        const city = page.getByRole('option', { name: chosen, exact: true });
        await expect(city).toBeInViewport({ ratio: 0.8 });
        await expect(timeZone).toBeInViewport({ ratio: 0.5 });
        await expectWholeWords(city);
        if (zh) await city.click();
        else await timeZone.press('Enter');
        await expect(timeZone).toHaveValue(chosen);
        const hint = added.locator('.nb-field__help').filter({ hasText: chosen });
        await expect(hint).toContainText(zh ? '当前偏移' : 'UTC+5:30');
        await expectWholeWords(hint, '[A-Za-z]{3,}|当前偏移|当地示例');
        await added.getByLabel(zh ? '上限' : 'Limit', { exact: true }).fill('20');

        // Reopen the selected value in landscape. A moving option could receive the pointer up.
        await page.setViewportSize({ width: 720, height: 320 });
        await timeZone.evaluate((input) => {
          input.scrollIntoView({ block: 'center', behavior: 'instant' });
          const rect = input.getBoundingClientRect();
          window.scrollBy({ top: rect.top + (rect.height - innerHeight) / 2, behavior: 'instant' });
        });
        const box = (await timeZone.boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(city).toBeInViewport({ ratio: 0.9 });
        await expect(timeZone).toBeFocused();
        expect(Math.abs((await timeZone.boundingBox())!.y - box.y)).toBeLessThan(3);
        await timeZone.press('Escape');
        await expect(city).toHaveCount(0);
        await expect(timeZone).toHaveValue(chosen);
        await page.setViewportSize({ width: 280, height: 840 });
        await added.getByRole('button', { name: zh ? '上移' : 'Move up' }).click();
        const changes = panel.locator('.recurring-limits__changes');
        await expectWholeWords(changes, '[A-Za-z]{3,}|新请求|保存|发出|原规则|规则|结算');
        await expectControlsInFrame(changes.locator('li'), '.recurring-limits__changes');
        await button(zh ? '保存循环限量' : 'Save recurring limits').click();
        await expect(panel.locator('.recurring-limits__saved')).toBeInViewport({ ratio: 0.95 });
      });
      await expect.poll(() => flow.state.writes.length).toBe(1);
      await expect(panel).toContainText(zh ? '循环限量已保存' : 'Recurring limits saved.');
      expect(flow.state.writes[0]?.payload).toMatchObject({
        upstream_model_id: name,
        rules: [
          { interval: 'day', limit: '20', time_zone: chosen },
          { id: RULE_ID, interval: '5h', limit: '100' },
        ],
      });
      await flow.check('model-quota-order-' + locale);
    });
  }

  test('stewards can read rule counts and presets with enlarged text', async ({
    context,
    page,
  }) => {
    const flow = await prepare(context, page, 'steward', 'zh', 'light', 320);
    await flow.open();
    await flow.expand();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
    });
    const toolbar = page.locator('.recurring-limits__toolbar');
    await expect(toolbar.getByText('1/16 条规则')).toBeVisible();
    const actions = toolbar.getByRole('button');
    await expectSingleLineActions(toolbar.locator(':scope > span'));
    await expectSingleLineActions(actions, 4);
    for (const mode of ['page', 'both'] as const) {
      await withEnlargedView(page, 280, mode, async () => {
        await expectSingleLineActions(actions, 4);
      });
    }
    await withEnlargedView(page, 265, 'both', async () => {
      await expectWholeWords(actions, '\\+ (?:每日|每周|每小时)|添加|循环|规则|限量|重置');
      await expectControlsInFrame(actions, '.recurring-limits__toolbar');
    });
    await toolbar.getByRole('button', { name: '添加循环规则' }).click();
    await expect(toolbar.getByText('2/16 条规则')).toBeVisible();
    const summary = page.locator('.recurring-limits__summary-text').last();
    await expect(summary).toHaveText(/— \/ —$/);
    await page.setViewportSize({ width: 265, height: 650 });
    await page.evaluate(async () => {
      document.documentElement.style.fontSize = '16px';
      await document.fonts.ready;
    });
    // Measure both placeholders, even when the slash has its own text node.
    const dashLines = await summary.evaluate((label) => {
      const tree = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      const lines: number[] = [];
      const range = document.createRange();
      for (let node = tree.nextNode(); node; node = tree.nextNode()) {
        for (const dash of (node.textContent ?? '').matchAll(/—/gu)) {
          range.setStart(node, dash.index);
          range.setEnd(node, dash.index + 1);
          lines.push(Math.round(range.getBoundingClientRect().top));
        }
      }
      return lines;
    });
    expect(dashLines).toHaveLength(2);
    expect(dashLines[0]).toBe(dashLines[1]);
    expect(flow.state.writes).toHaveLength(0);
  });

  test('rule actions stay inside the card beside a wide sidebar', async ({ context, page }) => {
    const flow = await prepare(context, page, 'admin', 'en', 'light', 1152);
    await flow.open();
    await flow.expand();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
    });
    const card = page.locator('.recurring-limits__rule');
    const actions = card.locator('.recurring-limits__rule-actions');
    await expect(actions.getByRole('button', { name: 'Delete rule', exact: true })).toBeVisible();
    const inside = await card.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return Array.from(node.querySelectorAll('.recurring-limits__rule-actions button')).every(
        (button) => {
          const rect = button.getBoundingClientRect();
          return (
            rect.left >= box.left &&
            rect.right <= box.right &&
            button.scrollWidth <= button.clientWidth + 1
          );
        },
      );
    });
    expect(inside).toBe(true);
    await actions.getByRole('button', { name: 'Delete rule', exact: true }).click();
    await expect(card).toHaveCount(0);
    expect(flow.state.writes).toHaveLength(0);
  });

  test('rule time and reference time have distinct labels', async ({ context, page }) => {
    const flow = await prepare(context, page, 'admin', 'en', 'light', 1440);
    await flow.open();
    await flow.expand();
    const usage = page.locator('.recurring-limits__usage');
    await expect(usage).toContainText('Site time');
    await expect(usage).not.toContainText('browser-local');
    await expect(usage).not.toContainText('UTC UTC');
    await expect(usage).toContainText('first successful charity call');
    const zone = page.getByRole('combobox', { name: 'Time zone', exact: true });
    const timeParts = String.raw`UTC[+−-]\d{1,2}(?::\d{2}){0,2}\)?|\d{1,2}:\d{2}(?::\d{2})?\s+(?:AM|PM)`;
    for (const [city, offset] of [
      ['America/New_York', 'UTC-5'],
      ['Asia/Kolkata', 'UTC+5:30'],
    ] as const) {
      await zone.fill(city);
      await zone.press('Tab');
      const hint = page.locator('.nb-field__help').filter({ hasText: city });
      await expect(hint).toContainText(offset);
      await expect(hint).toContainText(/\d{1,2}:\d{2}:\d{2}\s+(?:AM|PM)/);
      for (const width of [320, 393, 620]) {
        await page.setViewportSize({ width, height: 740 });
        await expectWholeWords(hint, timeParts);
        await expectWholeWords(usage, timeParts);
      }
    }
    expect(flow.state.writes).toHaveLength(0);
  });

  test('one key keeps the exact reset field and its help inside the rule', async ({
    context,
    page,
  }) => {
    const flow = await prepare(context, page, 'admin', 'en', 'light', 320);
    await flow.open();
    await flow.expand();
    const editor = page.locator('.recurring-limits');
    await editor.getByLabel('Period', { exact: true }).selectOption('month');
    await editor.getByLabel('Starts at', { exact: true }).selectOption('exact_time');
    const reset = editor.getByLabel('Reset date and time', { exact: true });
    await reset.fill('2036-10-29T23:59:58');
    for (const width of [320, 360, 390, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await reset.evaluate((node) => node.scrollIntoView({ block: 'center' }));
      // A native picker can hide the seconds or AM/PM even without overflowing its grid cell.
      const room = await reset.evaluate((node) => {
        const style = getComputedStyle(node);
        const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
        return (node.clientWidth - padding) / parseFloat(style.fontSize);
      });
      expect(room, `Date, seconds, AM/PM and calendar at ${width}px`).toBeGreaterThanOrEqual(13);
      const help = editor.getByText('Enter the reset time in UTC.', { exact: false });
      await expect(help).toBeVisible();
      expect(await help.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      if (process.env.NONBIRI_VISUAL_DIR) {
        await page.screenshot({
          path: resolve(process.env.NONBIRI_VISUAL_DIR, `quota-one-key-${width}.png`),
          animations: 'disabled',
        });
      }
      await expect(reset).toHaveValue('2036-10-29T23:59:58');
    }
    await page.setViewportSize({ width: 320, height: 850 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
    });
    const local = editor.locator('time[datetime="2036-10-29T23:59:58"]');
    await expect(local).toBeVisible();
    await expect(local).toHaveText('2036-10-29 23:59:58');
    expect(await local.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await reset.fill('2036-10-30T00:01:02');
    await expect(local).toHaveCount(0);
    await expect(editor.getByText('2036-10-30 00:01:02', { exact: true })).toBeVisible();
    await reset.clear();
    await expect(editor.getByText('2036-10-30 00:01:02', { exact: true })).toHaveCount(0);
    expect(flow.state.writes).toHaveLength(0);
  });

  test('admin adds a one-hour rule while preserving the 5h default and legal mode switches', async ({
    context,
    page,
  }) => {
    const flow = await prepare(context, page, 'admin', 'en', 'light', 1280);
    await flow.open();
    await flow.expand();
    const editor = page.locator('.recurring-limits');
    await editor.getByRole('button', { name: 'Add recurring rule', exact: true }).click();

    const newRule = editor.locator('.recurring-limits__rule').last();
    const interval = newRule.getByRole('combobox', { name: 'Period', exact: true });
    const mode = newRule.getByRole('combobox', { name: 'Mode', exact: true });
    await expect(interval).toHaveValue('5h');
    await expect(newRule.getByRole('combobox', { name: 'Starts at', exact: true })).toHaveValue(
      'first_success',
    );

    await interval.selectOption('1h');
    await expect(newRule.getByRole('combobox', { name: 'Starts at', exact: true })).toHaveValue(
      'first_success',
    );
    await expect(
      newRule.getByRole('option', { name: 'Calendar boundary', exact: true }),
    ).toHaveCount(0);
    await mode.selectOption('sliding');
    await expect(newRule.getByRole('combobox', { name: 'Starts at', exact: true })).toHaveCount(0);
    await mode.selectOption('reset');
    await expect(newRule.getByRole('combobox', { name: 'Starts at', exact: true })).toHaveValue(
      'first_success',
    );

    await newRule.getByLabel('Time zone', { exact: true }).fill('UTC');
    await newRule.getByLabel('Limit', { exact: true }).fill('20');
    await editor.getByRole('button', { name: 'Save recurring limits', exact: true }).click();
    await expect(editor).toContainText('Recurring limits saved.');

    expect(flow.state.writes).toHaveLength(1);
    expect(flow.state.writes[0]?.payload.rules.at(-1)).toEqual({
      id: null,
      mode: 'reset',
      interval: '1h',
      alignment: 'first_success',
      anchor_local: null,
      time_zone: 'UTC',
      week_starts_on: null,
      metric: 'calls',
      limit: '20',
    });
    await flow.check('quota-admin-1280-light-en-1h');
  });

  test('admin folds an unknown save and safely retries the original command', async ({
    context,
    page,
  }) => {
    const flow = await prepare(context, page, 'admin', 'en', 'dark', 390);
    flow.state.firstWriteUnknown = true;
    await flow.open();
    await flow.expand();
    const editor = page.locator('.recurring-limits');
    await editor.getByLabel('Limit', { exact: true }).fill('120');
    await editor.getByRole('button', { name: 'Save recurring limits', exact: true }).click();
    await expect(editor).toContainText('The save result is unknown.');
    await expect(
      editor.getByRole('button', { name: 'Save recurring limits', exact: true }),
    ).toBeDisabled();
    await flow.expand();
    await flow.expand();
    await expect(editor).toContainText('The save result is unknown.');
    await withEnlargedView(page, 280, 'both', async () => {
      const retry = editor.getByRole('button', { name: 'Retry the same save', exact: true });
      await retry.click();
      await expect(editor).toContainText('Recurring limits saved.');
      await expect(editor.locator('.recurring-limits__saved')).toBeInViewport({ ratio: 0.95 });
    });
    expect(flow.state.writes).toHaveLength(2);
    expect(flow.state.writes[1]).toEqual(flow.state.writes[0]);
    expect(flow.state.revision).toBe('8');
    await flow.check('quota-admin-390-dark-en');
  });

  test('steward compares a concurrent edit and explicitly keeps the Chinese draft', async ({
    context,
    page,
  }) => {
    const flow = await prepare(context, page, 'steward', 'zh', 'dark', 320);
    flow.state.firstWriteConflict = true;
    await flow.open();
    await flow.expand();
    const editor = page.locator('.recurring-limits');
    await editor.getByLabel('上限', { exact: true }).fill('130');
    await editor.getByRole('button', { name: '保存循环限量', exact: true }).click();
    const comparison = editor.locator('.recurring-limits__comparison');
    await expect(comparison).toContainText('Asia/Tokyo');
    await expect(comparison).toContainText('UTC');
    await expect(editor.getByRole('button', { name: '保存循环限量', exact: true })).toBeDisabled();
    await flow.check('quota-steward-conflict-320-dark-zh');
    await withEnlargedView(page, 280, 'both', async () => {
      await page.setViewportSize({ width: 280, height: 656 });
      await editor.getByRole('button', { name: '保留我的草稿', exact: true }).click();
      const save = editor.getByRole('button', { name: '保存循环限量', exact: true });
      await expect(save).toBeInViewport({ ratio: 0.95 });
      await save.click();
      await expect(editor).toContainText('循环限量已保存');
      await expect(editor.locator('.recurring-limits__saved')).toBeInViewport({ ratio: 0.95 });
    });
    expect(flow.state.writes[1]?.payload.expected_revision).toBe('8');
    expect(flow.state.writes[1]?.payload.rules[0]?.time_zone).toBe('UTC');
    expect(flow.state.writes[1]?.key).not.toBe(flow.state.writes[0]?.key);
    await flow.check('quota-steward-saved-320-dark-zh');
  });
});

test.describe('ordinary donor quota details', () => {
  test.use({ timezoneId: 'Asia/Kolkata' });
  test('owner reads exact large usage and business times without any write controls', async ({
    context,
    page,
  }) => {
    const flow = await prepare(context, page, 'owner', 'en', 'dark', 320);
    const maximum = ((1n << 128n) - 1n).toString();
    flow.state.rules = [
      rule({ limit: maximum, used: maximum, reserved: '0', remaining: '0', state: 'limited' }),
    ];
    await flow.open();
    expect(flow.state.reads).toBe(0);
    await flow.expand();
    const editor = page.locator('.recurring-limits');
    await expect(editor).toContainText('Read-only view for this key owner.');
    await expect(editor).toContainText('Browser time');
    await expect(editor).toContainText('UTC');
    await expect(editor.getByTitle(maximum)).toHaveCount(2);
    await expect(
      editor.getByRole('button', { name: 'Save recurring limits', exact: true }),
    ).toHaveCount(0);
    await expect(editor.locator('input,select')).toHaveCount(0);
    await flow.check('quota-owner-320-dark-en');
    await page.setViewportSize({ width: 1280, height: 900 });
    await flow.check('quota-owner-1280-dark-en');
    expect(flow.state.writes).toHaveLength(0);
  });
});
