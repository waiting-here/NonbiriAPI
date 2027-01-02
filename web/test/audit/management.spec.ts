import {
  fillService,
  protocolServices,
  readService,
  servicePanel,
  submitService,
} from '../service-onboarding';
import { mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { expect, test, type Browser, type BrowserContext } from '@playwright/test';
import {
  clickDisclosure,
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { assertReadablePlaceholder, assertReadableSelection } from '../e2e/support';

import en from '../../src/user/i18n/en.json' with { type: 'json' };
import zh from '../../src/user/i18n/zh.json' with { type: 'json' };
import commonEn from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import commonZh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };
import adminEn from '../../src/admin/i18n/en.json' with { type: 'json' };
import adminZh from '../../src/admin/i18n/zh.json' with { type: 'json' };

type Cookie = { Name: string; Value: string };
interface Fixture {
  admin_url: string;
  user_url: string;
  admin_cookie: Cookie;
  control_url: string;
  control_token: string;
  users: { id: string; level: number; cookie: Cookie }[];
  management: {
    gemini_endpoint_id: string;
    gemini_key_id: string;
    trainee_target_id: string;
    old_user_id: string;
    history_record_id: string;
    history_discord_id: string;
    request_ids: string[];
    charity_model_id: string;
    automatic_donation_id: string;
    pending_donation_id: string;
    binding_donation_id: string;
    binding_model_ids: string[];
    custom_binding_donation_id: string;
    multiline_review_donation_id: string;
    resource_health: { donation_id: string };
    automatic_backoff_donation_id: string;
    recurring_discount: { donation_id: string };
    model_quotas: { donation_id: string };
  };
}
function fixture(): Fixture {
  return JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
}
function evidencePath(name: string) {
  const directory = resolve(dirname(process.env.NONBIRI_AUDIT_BROWSER_STATE!), 'form-gaps');
  mkdirSync(directory, { recursive: true });
  return resolve(directory, name);
}
test.skip(
  process.env.NONBIRI_MANAGEMENT_BROWSER !== '1',
  'Requires the optional management fixture.',
);

async function session(
  browser: Browser,
  role: 'admin' | 1 | 5 | 6,
  narrow = false,
  language = 'en',
) {
  const state = fixture();
  const origin = role === 'admin' ? state.admin_url : state.user_url;
  const cookie =
    role === 'admin' ? state.admin_cookie : state.users.find((user) => user.level === role)!.cookie;
  const context = await browser.newContext({
    viewport: narrow ? { width: 390, height: 844 } : { width: 1280, height: 900 },
  });
  await context.addCookies([
    {
      name: cookie.Name,
      value: cookie.Value,
      domain: new URL(origin).hostname,
      path: role === 'admin' ? '/admin' : '/api',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await context.addInitScript((language) => {
    localStorage.setItem('nb.lang', language);
    localStorage.setItem('nb.theme', 'light');
  }, language);
  return context;
}
async function read(context: BrowserContext, origin: string, path: string) {
  const response = await context.request.get(origin + path, { headers: { Origin: origin } });
  expect(response.ok()).toBe(true);
  return response.json();
}

async function write(context: BrowserContext, origin: string, path: string, data: unknown) {
  const response = await context.request.post(origin + path, {
    headers: { Origin: origin, 'Idempotency-Key': randomUUID() },
    data,
  });
  expect(response.ok(), 'Synthetic setup ' + path + ': ' + response.status()).toBe(true);
  return response.json();
}

test('game history keeps the selected game, dataset and outcome readable', async ({ browser }) => {
  const state = fixture();
  const context = await session(browser, 'admin', false, 'en');
  try {
    const page = await context.newPage();
    for (const route of ['/games/history', '/games/blackjack/history']) {
      await page.goto(state.admin_url + route);
      const filters = page.locator('.nb-filter');
      const dataset = filters.getByRole('combobox', { name: 'Dataset' });
      await expect(dataset).toBeVisible();
      await withEnlargedView(page, 320, 'text', async () => {
        if (route === '/games/history') {
          const game = filters.getByRole('combobox', { name: 'Game' });
          await game.selectOption('gwent');
          await assertReadableSelection(game);
          const outcome = filters.getByRole('combobox', { name: 'Outcome' });
          await outcome.selectOption('system_cancelled');
          await assertReadableSelection(outcome);
          await outcome.press('Shift+Tab');
          await page.keyboard.press('Shift+Tab');
          await expect(dataset).toBeFocused();
        }
        await dataset.press('End');
        await expect(dataset).toHaveValue('anonymous');
        await assertReadableSelection(dataset);
        await dataset.press('Home');
        await expect(dataset).toHaveValue('recent');
      });
    }
  } finally {
    await context.close();
  }
});

test('operation history keeps status labels and the cleanup scope inside its panels', async ({
  browser,
}) => {
  const state = fixture();
  const context = await session(browser, 'admin');
  try {
    const page = await context.newPage();
    await page.goto(state.admin_url + '/management-operations');
    const records = page.locator('.management-history');
    const clear = records.getByRole('button', { name: 'Clear all retained records' });
    await expect(clear).toBeVisible();
    await withEnlargedView(page, 768, 'text', async () => {
      await expectControlsInFrame(records.getByRole('tab'), '.nb-panel');
      await expectControlsInFrame(records.locator('td .nb-badge:visible'), '.nb-panel');
    });
    await withEnlargedView(page, 320, 'text', async () => {
      await expectControlsInFrame(clear, '.nb-panel');
      await expectWholeWords(clear);
      const source = records.getByRole('combobox', { name: 'Source', exact: true });
      await source.selectOption('mainstream_rule');
      await expect(page).toHaveURL(/mh_source=mainstream_rule/);
      await assertReadableSelection(source);
      const outcome = records.getByRole('combobox', { name: 'Outcome', exact: true });
      await outcome.selectOption('partial');
      await expect(page).toHaveURL(/mh_outcome=partial/);
      await assertReadableSelection(outcome);
      await expect(source).toHaveValue('mainstream_rule');
    });
  } finally {
    await context.close();
  }
});

test('activity rules fit their sheet and can be abandoned without changing the filter', async ({
  browser,
}) => {
  const context = await session(browser, 'admin', true);
  const tr = adminEn.admin.activityStats;
  try {
    const page = await context.newPage();
    await page.goto(fixture().admin_url + '/activity-stats');
    const filters = page.locator('.activity-filters');
    const login = filters.getByRole('switch', { name: tr.includeLogin, exact: true });
    const custom = filters.getByRole('button', { name: tr.custom, exact: true });
    await expect(login).toBeEnabled();
    const included = await login.isChecked();
    await withEnlargedView(page, 320, 'text', async () => {
      await expectControlsInFrame(filters.locator('.nb-toggle'), '.activity-facet');
      await custom.click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('.activity-example').click();
      const rules = dialog.locator('.activity-rules');
      const add = rules.getByRole('button', { name: tr.newRule, exact: true });
      await expect(add).toBeEnabled();
      await expectControlsInFrame(rules.locator('.activity-actions button'), '.activity-rules');
      await expectWholeWords(dialog.locator('.activity-builder button'));
      await add.click();
      await expect(dialog.getByRole('button', { name: tr.apply, exact: true })).toBeDisabled();
      await dialog.getByRole('button', { name: tr.cancel, exact: true }).last().click();
    });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(login).toBeChecked({ checked: included });
    await expect(filters.locator('.activity-summary')).toHaveCount(0);
    const intervals = page.locator('.activity-intervals');
    await intervals.locator('summary').click();
    const frame = intervals.getByRole('region', { name: tr.showTable, exact: true });
    const rows = frame.locator('tbody tr');
    await expect(rows.first()).toBeVisible();
    await withEnlargedView(page, 320, 'text', async () => {
      await expectWholeWords(rows.first().locator('td'));
      const dates = rows.locator('th time');
      expect(await dates.count()).toBeGreaterThan(0);
      expect(
        await dates.evaluateAll((items) =>
          items.every((el) => {
            const range = new Range();
            range.selectNodeContents(el);
            return new Set(Array.from(range.getClientRects(), (b) => Math.round(b.top))).size === 1;
          }),
        ),
      ).toBe(true);
      await frame.focus();
      await frame.press('End');
      await expect(rows.last().locator('td').last()).toBeInViewport();
      await frame.press('Home');
      await expect(dates.first()).toBeInViewport();
    });
  } finally {
    await context.close();
  }
});

test('locked companion settings stay readable when reopened at high zoom', async ({ browser }) => {
  const context = await session(browser, 'admin', true);
  try {
    const page = await context.newPage();
    await page.goto(fixture().admin_url + '/games/companions');
    const uploads = page.locator('.companion-program-settings');
    const summary = page.locator('details').filter({ has: uploads }).locator('summary').first();
    await expect(summary).toBeVisible();
    await expect(uploads).not.toBeVisible();
    await summary.press('Enter');
    const version = uploads.getByRole('combobox');
    await expect(version).toBeDisabled();
    await expect(uploads.locator('input[type=file]')).toBeDisabled();
    await expect(uploads.getByRole('button', { name: /compile/i })).toBeDisabled();
    for (const mode of ['text', 'page'] as const) {
      await withEnlargedView(page, mode === 'text' ? 320 : 390, mode, async () => {
        await expectWholeWords(summary);
        await expectWholeWords(uploads.locator('button, legend'));
        await expectControlsInFrame(uploads.locator('select, textarea, button'), 'fieldset');
        // The disabled native picker still lays out its empty filename beyond the button.
        // Check the visible control itself and its empty, locked state.
        const picker = uploads.locator('input[type=file]');
        await expect(picker).toHaveValue('');
        expect(
          await picker.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const frame = el.closest('fieldset')!.getBoundingClientRect();
            return box.left >= frame.left - 1 && box.right <= frame.right + 1 && box.height > 0;
          }),
        ).toBe(true);
        await assertReadableSelection(version);
      });
    }
    await summary.press('Space');
    await expect(uploads).not.toBeVisible();
  } finally {
    await context.close();
  }
});

for (const role of ['admin', 6] as const) {
  test(`endpoint batch tags and actions fit before and after selection for ${role}`, async ({
    browser,
  }) => {
    const actor = await session(browser, role, true, 'en');
    try {
      const page = await actor.newPage();
      await page.goto(
        role === 'admin'
          ? fixture().admin_url + '/endpoints'
          : fixture().user_url + '/steward/endpoints',
      );
      const bar = page.locator('.endpoint-batch-bar');
      const choice = bar.getByRole('combobox');
      const buttons = bar.getByRole('button');
      await expect(buttons).toHaveCount(2);
      await expect(buttons.first()).toBeDisabled();
      const check = async () => {
        await expectControlsInFrame(choice, '.endpoint-batch-bar');
        await expectControlsInFrame(buttons, '.endpoint-batch-bar');
        await expectWholeWords(buttons);
        await expectWholeWords(bar.locator('.nb-wrapping-select__label'));
        await assertReadableSelection(choice);
      };
      await withEnlargedView(page, 320, 'page', check);
      const rows = page.locator('main tbody').getByRole('checkbox').filter({ visible: true });
      await rows.nth(0).check();
      await rows.nth(1).check();
      await expect(buttons.last()).toBeEnabled();
      await choice.selectOption('other_third_party');
      for (const mode of ['text', 'both'] as const) await withEnlargedView(page, 320, mode, check);
      await expect(choice).toHaveValue('other_third_party');
      await rows.nth(0).uncheck();
      await rows.nth(1).uncheck();
      await expect(buttons.last()).toBeDisabled();
    } finally {
      await actor.close();
    }
  });
}

test('date filters fit their fields across desktop and narrow containers', async ({ browser }) => {
  const state = fixture();
  const context = await session(browser, 'admin');
  try {
    const page = await context.newPage();
    for (const route of ['/management-operations', '/games/history']) {
      await page.goto(state.admin_url + route);
      const dates = page.locator('.nb-filter input[type="datetime-local"]');
      await expect(dates).toHaveCount(2);
      for (const theme of ['light', 'dark']) {
        await page.evaluate((mode) => {
          document.documentElement.dataset.theme = mode;
        }, theme);
        for (const width of [1440, 768, 390]) {
          await page.setViewportSize({ width, height: 900 });
          const closed = page
            .locator('.nb-filter details:not([open])')
            .filter({ has: page.locator('input[type="datetime-local"]') });
          if (await closed.count()) await closed.locator(':scope > summary').click();
          await dates.first().scrollIntoViewIfNeeded();
          for (const date of await dates.all()) {
            await expect(date).toBeVisible();
            const bounds = await date.evaluate((element) => {
              const field = element.closest('.time-input-field, .nb-field')!;
              const inputRect = element.getBoundingClientRect();
              const fieldRect = field.getBoundingClientRect();
              return {
                fitsField:
                  inputRect.left >= fieldRect.left - 1 && inputRect.right <= fieldRect.right + 1,
                fitsViewport: inputRect.left >= 0 && inputRect.right <= innerWidth,
                overflow: field.scrollWidth - field.clientWidth,
              };
            });
            expect(bounds.fitsField).toBe(true);
            expect(bounds.fitsViewport).toBe(true);
            expect(bounds.overflow).toBeLessThanOrEqual(1);
          }
          if (process.env.NONBIRI_VISUAL_DIR) {
            await page.screenshot({
              path: resolve(
                process.env.NONBIRI_VISUAL_DIR,
                `date-filters-${route.replaceAll('/', '-')}-${theme}-${width}.png`,
              ),
            });
          }
        }
      }
      await withEnlargedView(page, 320, 'text', async () => {
        const date = dates.first();
        const value =
          (await date.getAttribute('step')) === '1' ? '2026-08-10T19:42:37' : '2026-08-10T19:42';
        await date.fill(value);
        await date.blur();
        const preview = date.locator('..').locator('time');
        await expect(preview).toBeVisible();
        await expect(preview).toHaveText(value.replace('T', ' '));
        await expectControlsInFrame(preview, '.nb-date-control');
        await expect(preview).toHaveCSS('opacity', '1');
        await expectWholeWords(preview, '[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{2}:[0-9]{2}(:[0-9]{2})?');
        const next = await dates.last().boundingBox();
        await date.focus();
        expect(await dates.last().boundingBox()).toEqual(next);
        await dates.last().click();
        await expect(dates.last()).toBeFocused();
        await date.focus();
        await date.press('ArrowRight');
        await date.press('ArrowUp');
        const edited = await date.inputValue();
        expect(edited).not.toBe(value);
        await expect(preview).toHaveText(edited.replace('T', ' '));
        await date.press('Backspace');
        await expect(date).toHaveValue('');
        await expect(preview).toHaveCount(0);
        await date.fill(value);
        await date.clear();
        await expect(preview).toHaveCount(0);
      });
    }
  } finally {
    await context.close();
  }
});

test('header capacity agrees across logs and alerts within each role’s access', async ({
  browser,
}) => {
  const state = fixture();
  for (const role of ['admin', 5, 6, 1] as const) {
    const context = await session(browser, role, role === 5, 'zh');
    try {
      const admin = role === 'admin';
      const origin = admin ? state.admin_url : state.user_url;
      const api = admin ? '/admin/api' : '/api/steward';
      const page = await context.newPage();
      const path = api + '/logs/diagnostic-capacity';
      if (role === 1) {
        const denied = await context.request.get(origin + path, { headers: { Origin: origin } });
        expect([403, 404]).toContain(denied.status());
        await page.goto(origin + '/logs');
        await expect(page.locator('.nb-filter').first()).toBeVisible();
        await expect(page.getByText(/请求与响应头已用/)).toHaveCount(0);
        continue;
      }
      const [response] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === path),
        page.goto(origin + (admin ? '/logs' : '/steward?tab=logs')),
      ]);
      expect(response.status()).toBe(200);
      const { headers } = await response.json();
      expect(headers.budget_bytes).toBeGreaterThan(0);
      expect(headers.remaining_bytes).toBe(Math.max(0, headers.budget_bytes - headers.used_bytes));
      await expect(page.getByText(/请求与响应头已用/)).toBeVisible();
      if (admin) {
        const alerts = await read(
          context,
          origin,
          '/admin/api/alerts?resolved=false&page=1&page_size=20',
        );
        expect(alerts.maintenance.headers).toEqual(headers);
      }
    } finally {
      await context.close();
    }
  }
});

test('independent diagnostics retain their filtered window when paging in both stations', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const state = fixture();
  const owner = await session(browser, 1);
  const prefix = `/api/endpoints/${state.management.gemini_endpoint_id}/keys/${state.management.gemini_key_id}/models`;
  const control = async (mode: string) => {
    const response = await owner.request.post(state.control_url + '/gemini-discovery', {
      headers: { Authorization: 'Bearer ' + state.control_token },
      data: { mode },
    });
    expect(response.status()).toBe(200);
  };
  try {
    await control('region');
    for (let index = 0; index < 21; index++) {
      const accepted = await owner.request.post(state.user_url + prefix + '/refresh', {
        headers: { Origin: state.user_url, 'Idempotency-Key': randomUUID() },
      });
      expect(accepted.status()).toBe(202);
      const { evidence } = await accepted.json();
      await expect
        .poll(async () => {
          const catalog = await read(owner, state.user_url, prefix + '?limit=20');
          return {
            revision: catalog.evidence.revision,
            state: catalog.evidence.state,
            safe_class: catalog.evidence.safe_class,
          };
        })
        .toEqual({ revision: evidence.revision, state: 'failed', safe_class: 'region' });
    }
    for (const role of ['admin', 6] as const) {
      const context = await session(browser, role);
      try {
        const origin = role === 'admin' ? state.admin_url : state.user_url;
        const apiPath = role === 'admin' ? '/admin/api/diagnostics' : '/api/steward/diagnostics';
        const page = await context.newPage();
        await page.clock.setFixedTime(Date.now() + (role === 'admin' ? 120_000 : -3_600_000));
        await page.goto(origin + (role === 'admin' ? '/logs' : '/steward?tab=logs'));
        await page.getByRole('tab', { name: 'Discovery and activity', exact: true }).click();
        const region = page.getByRole('region', { name: 'Discovery and activity diagnostics' });
        await region.getByLabel('Category', { exact: true }).selectOption('model_discovery');
        const userId = state.users.find((user) => user.level === 1)!.id;
        await region.getByLabel('User ID', { exact: true }).fill(userId);
        const responseFor = (before?: string) =>
          page.waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              url.pathname === apiPath &&
              url.searchParams.get('user_id') === userId &&
              url.searchParams.get('kind') === 'model_discovery' &&
              url.searchParams.get('before') === (before ?? null)
            );
          });
        const firstResponse = responseFor();
        await region.getByRole('button', { name: 'Search', exact: true }).click();
        const response = await firstResponse;
        const firstQuery = new URL(response.url()).searchParams;
        expect(firstQuery.get('lookback_hours')).toBe('24');
        expect(firstQuery.has('to')).toBe(false);
        const first = await response.json();
        expect(first.to - first.from).toBe(86400);
        expect(first.data).toHaveLength(20);
        expect(first.next_before).toBeTruthy();
        const rows = region.locator(':scope > div > details');
        await expect(rows).toHaveCount(20);
        const firstText = await rows.allTextContents();
        const previous = region.getByRole('button', { name: 'Previous', exact: true });
        const next = region.getByRole('button', { name: 'Next', exact: true });
        await expect(previous).toBeDisabled();
        const secondResponse = responseFor(first.next_before);
        await next.click();
        const continued = await secondResponse;
        const continuation = new URL(continued.url()).searchParams;
        expect(continuation.get('from')).toBe(String(first.from));
        expect(continuation.get('to')).toBe(String(first.to));
        expect(continuation.has('lookback_hours')).toBe(false);
        const second = await continued.json();
        expect(second.data.length).toBeGreaterThan(0);
        expect([second.from, second.to]).toEqual([first.from, first.to]);
        const firstIds = first.data.map((entry: { id: string }) => entry.id);
        expect(second.data.every((entry: { id: string }) => !firstIds.includes(entry.id))).toBe(
          true,
        );
        await expect(rows).toHaveCount(second.data.length);
        await expect(previous).toBeEnabled();
        const returnResponse = responseFor();
        await previous.click();
        const returned = await (await returnResponse).json();
        expect(returned).toEqual(first);
        await expect(rows).toHaveText(firstText);
        await expect(previous).toBeDisabled();
      } finally {
        await context.close();
      }
    }
  } finally {
    try {
      await control('success');
    } finally {
      await owner.close();
    }
  }
});

test('level 5 reads accounts and retains the lower-user ban boundary', async ({ browser }) => {
  const state = fixture();
  const context = await session(browser, 5);
  const id = state.management.trainee_target_id;
  const root = '/api/steward/users/' + id;
  const copy = commonEn.management.users;
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const before = await read(context, state.user_url, root);
    await page.goto(state.user_url + '/steward?tab=users&user=' + id);
    await expect(page.getByRole('tab', { name: copy.tabEconomy, exact: true })).toBeVisible();
    await page.getByRole('tab', { name: copy.tabLimits, exact: true }).click();
    await expect(page.getByLabel(copy.lightRPMLimit, { exact: true })).toBeEnabled();
    await expect(page.getByLabel(copy.endpointLimit, { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: copy.tabPenalties, exact: true }).click();
    await page.getByLabel(copy.banReason, { exact: true }).fill('Synthetic account restriction');
    await page.getByLabel(copy.banDurationDays, { exact: true }).fill('1');
    for (const theme of ['light', 'dark']) {
      await page.evaluate((mode) => {
        document.documentElement.dataset.theme = mode;
      }, theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.getByLabel(copy.banReason, { exact: true }).scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({
            path: resolve(process.env.NONBIRI_VISUAL_DIR, `trainee-users-${theme}-${width}.png`),
          });
      }
    }
    const denied = await context.request.patch(state.user_url + root, {
      headers: { Origin: state.user_url, 'Idempotency-Key': randomUUID() },
      data: { mode: 'profile', expected_revision: before.revision, level: 3 },
    });
    expect(denied.status()).toBe(403);
    await page.getByRole('button', { name: copy.ban, exact: true }).click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toBeVisible();
    if (process.env.NONBIRI_VISUAL_DIR)
      await page.screenshot({
        path: resolve(process.env.NONBIRI_VISUAL_DIR, 'trainee-ban-confirm.png'),
      });
    await confirmation.getByRole('button', { name: copy.banConfirm, exact: true }).click();
    await expect(confirmation).not.toBeVisible();
    const after = await read(context, state.user_url, root);
    expect(after.is_banned).toBe(true);
    expect(after.level.effective).toBe(4);
    await page.reload();
    await page.getByRole('tab', { name: copy.tabLimits, exact: true }).click();
    await expect(page.getByLabel(copy.lightRPMLimit, { exact: true })).toBeEnabled();
    await expect(page.getByLabel(copy.endpointLimit, { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: copy.tabPenalties, exact: true }).click();
    await expect(page.getByRole('button', { name: copy.unban, exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: copy.ban, exact: true })).toHaveCount(0);
    const unban = await context.request.post(state.user_url + root + '/unban', {
      headers: { Origin: state.user_url, 'Idempotency-Key': randomUUID() },
      data: { expected_revision: after.revision },
    });
    expect(unban.status()).toBe(403);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('owner reads donation keys and details from current API responses', async ({ browser }) => {
  const state = fixture(),
    context = await session(browser, 1);
  try {
    const page = await context.newPage();
    const copy = en.user.charity;
    await page.goto(state.user_url + '/charity?tab=donations');
    const panel = page.locator('.economy-owner-pages');
    const donations = await read(
      context,
      state.user_url,
      '/api/donations?view=current&page=1&page_size=20',
    );
    expect(donations.data.map((item: { id: string }) => item.id).sort()).toEqual(
      [
        state.management.automatic_donation_id,
        state.management.pending_donation_id,
        state.management.binding_donation_id,
        state.management.custom_binding_donation_id,
        state.management.multiline_review_donation_id,
        state.management.resource_health.donation_id,
        state.management.automatic_backoff_donation_id,
        state.management.recurring_discount.donation_id,
        state.management.model_quotas.donation_id,
      ].sort(),
    );
    expect(
      donations.data.every((item: { status: string }) =>
        ['pending', 'approved'].includes(item.status),
      ),
    ).toBe(true);
    for (const { id } of donations.data as { id: string }[]) {
      const detail = page.locator('a[href="/charity/donations/' + id + '"]');
      const card = panel.locator('.economy-donation-summary').filter({ has: detail });
      const response = await read(context, state.user_url, '/api/donations/' + id);
      const key = response.keys[0];
      expect(key.review).toHaveProperty('required');
      const masked = key.display_head + '…' + key.display_tail;
      await card.getByRole('link', { name: copy.manageDonation, exact: true }).click();
      await expect(page.getByText(masked, { exact: true })).toBeVisible();
      await page.getByRole('link', { name: copy.backToDonations, exact: true }).click();
    }
  } finally {
    await context.close();
  }
});

test('administrator follows retained request identity through deletion history and a Discord IP window', async ({
  browser,
}, info) => {
  const state = fixture(),
    context = await session(browser, 'admin');
  try {
    const page = await context.newPage();
    await page.goto(state.admin_url + '/logs?request_id=' + state.management.request_ids[0]);
    const dialog = page.locator('.nb-sheet:has(.log-detail-content)');
    await expect(dialog).toContainText('Original account: ' + state.management.old_user_id);
    await expect(dialog).toContainText('Original account deleted');
    const history = dialog.getByRole('link', { name: 'View deletion history' });
    await expect(history).toHaveAttribute(
      'href',
      '/users?' +
        new URLSearchParams({
          deleted: state.management.history_record_id,
          log_context: 'request_id=' + state.management.request_ids[0],
        }),
    );
    await history.click();
    await expect(page.getByRole('heading', { name: 'Deleted account', exact: true })).toBeVisible();
    await expect(page.locator('main')).toContainText(state.management.history_discord_id);
    await page.goto(state.admin_url + '/abuse-audit?audit_tab=user_ips');
    await page.getByRole('button', { name: 'Start new scan', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Discord ID: ' + state.management.history_discord_id }),
    ).toBeVisible();
    const logs = page.getByRole('link', { name: 'View original requests in this window' }).first();
    await expect(logs).toHaveAttribute('href', /user_id=/);
    await page.screenshot({
      path: info.outputPath('historical-window-desktop.png'),
      fullPage: true,
    });
    // A narrow action column can stack every word vertically without overflowing the table.
    for (const width of [1024, 768, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect
        .poll(() =>
          logs.evaluate((link) => {
            const table = link.closest('.nb-table-wrap')!;
            const range = document.createRange();
            range.selectNodeContents(link);
            const lines = new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top)));
            return table.scrollWidth <= table.clientWidth + 1 && lines.size > 0 && lines.size <= 2;
          }),
        )
        .toBe(true);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: info.outputPath('historical-window-narrow.png'),
      fullPage: true,
    });
  } finally {
    await context.close();
  }
});

test('audit thresholds support level six and an independent level five grant', async ({
  browser,
}) => {
  const state = fixture();
  const admin = await session(browser, 'admin');
  const steward = await session(browser, 6);
  const trainee = await session(browser, 5);
  const configPath = '/api/steward/abuse-audit/config';
  const adminConfigPath = '/admin/api/abuse-audit/config';
  const policyPath =
    '/admin/api/users/' + state.users.find((user) => user.level === 5)!.id + '/steward-permissions';
  const original = await read(admin, state.admin_url, adminConfigPath);
  const originalPolicy = await read(admin, state.admin_url, policyPath);
  let policyChanged = false;
  try {
    const denied = await trainee.request.put(state.user_url + configPath, {
      headers: { Origin: state.user_url },
      data: original,
    });
    expect(denied.status()).toBe(403);

    const page = await steward.newPage();
    await page.goto(state.user_url + '/steward?tab=risk&audit_tab=config');
    const threshold = page.getByLabel('Shared IP identity threshold', { exact: true });
    await expect(threshold).toBeEnabled();
    const nextThreshold = original.shared_ip_users === 5 ? 6 : 5;
    await threshold.fill(String(nextThreshold));
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === configPath && response.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    expect((await saved).status()).toBe(200);
    expect((await read(steward, state.user_url, configPath)).shared_ip_users).toBe(nextThreshold);

    for (const role of ['admin', 'steward'] as const) {
      const context = role === 'admin' ? admin : steward;
      const origin = role === 'admin' ? state.admin_url : state.user_url;
      const route = role === 'admin' ? '/abuse-audit?' : '/steward?tab=risk&';
      const view = await context.newPage();
      for (const tab of ['config', 'ips']) {
        await view.goto(origin + route + 'audit_tab=' + tab);
        if (tab === 'config')
          await expect(
            view.getByLabel('Shared IP identity threshold', { exact: true }),
          ).toHaveValue(String(nextThreshold));
        else
          await expect(
            view.getByText(
              `New scans require at least ${nextThreshold} distinct Discord identities per IP.`,
              { exact: false },
            ),
          ).toBeVisible();
        for (const theme of ['light', 'dark']) {
          await view.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          for (const width of [1440, 390]) {
            await view.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
            expect(
              await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            ).toBe(true);
            if (process.env.NONBIRI_VISUAL_DIR)
              await view.screenshot({
                path: resolve(
                  process.env.NONBIRI_VISUAL_DIR,
                  `audit-${role}-${tab}-${theme}-${width}.jpg`,
                ),
                type: 'jpeg',
                quality: 85,
                fullPage: true,
                animations: 'disabled',
              });
          }
        }
      }
      await view.close();
    }

    const permissions = Object.fromEntries(
      Object.keys(originalPolicy.permissions).map((key) => [key, key === 'risk.configure']),
    );
    const grant = await admin.request.put(state.admin_url + policyPath, {
      headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
      data: {
        expected_revision: originalPolicy.revision,
        donation_scope: originalPolicy.donation_scope,
        permissions,
        limits: originalPolicy.limits,
      },
    });
    expect(grant.status()).toBe(200);
    policyChanged = true;
    const configOnly = await trainee.newPage();
    const auditRequests: string[] = [];
    configOnly.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/steward/abuse-audit/')) auditRequests.push(path);
    });
    await configOnly.goto(
      state.user_url +
        '/steward?tab=risk&audit_tab=ips&audit_user=' +
        state.management.trainee_target_id,
    );
    await expect(
      configOnly.getByLabel('Shared IP identity threshold', { exact: true }),
    ).toBeEnabled();
    await expect(configOnly.getByRole('tab', { name: 'Account links', exact: true })).toHaveCount(
      0,
    );
    await configOnly.getByLabel('Shared IP identity threshold', { exact: true }).fill('2');
    const savedByFive = configOnly.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === configPath && response.request().method() === 'PUT',
    );
    await configOnly.getByRole('button', { name: 'Save', exact: true }).click();
    expect((await savedByFive).status()).toBe(200);
    expect((await read(trainee, state.user_url, configPath)).shared_ip_users).toBe(2);
    expect(auditRequests.length).toBeGreaterThan(0);
    expect(auditRequests.every((path) => path === configPath)).toBe(true);
    expect(
      (await trainee.request.get(state.user_url + '/api/steward/abuse-audit/users')).status(),
    ).toBe(403);
  } finally {
    if (policyChanged) {
      const current = await read(admin, state.admin_url, policyPath);
      const restored = await admin.request.put(state.admin_url + policyPath, {
        headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
        data: {
          expected_revision: current.revision,
          donation_scope: originalPolicy.donation_scope,
          permissions: originalPolicy.permissions,
          limits: originalPolicy.limits,
        },
      });
      expect(restored.status()).toBe(200);
    }
    const current = await read(admin, state.admin_url, adminConfigPath);
    const restored = await admin.request.put(state.admin_url + adminConfigPath, {
      headers: { Origin: state.admin_url },
      data: { ...original, revision: current.revision },
    });
    expect(restored.status()).toBe(200);
    await Promise.all([admin.close(), steward.close(), trainee.close()]);
  }
});

test('level 5 saves only message-role fields, reads logs and cannot open abuse audits', async ({
  browser,
}, info) => {
  const state = fixture(),
    context = await session(browser, 5, true);
  try {
    const page = await context.newPage();
    await page.goto(
      state.user_url +
        '/steward?tab=charity&charity_section=models&charity_model=' +
        state.management.charity_model_id,
    );
    await page.getByRole('tab', { name: 'Model settings & pricing', exact: true }).click();
    const fallback = page.getByLabel('Default action for unlisted roles');
    await expect(fallback).toBeAttached();
    for (const fold of await page.locator('details').filter({ has: fallback }).all()) {
      if ((await fold.getAttribute('open')) === null)
        await fold.locator(':scope > summary').click();
    }
    await expect(fallback).toBeVisible();
    await expect(fallback).toHaveValue('native');
    await page.getByRole('button', { name: 'Add a role rule', exact: true }).click();
    await expect(page.getByLabel('Role name', { exact: true })).toBeFocused();
    await page.keyboard.type('developer');
    await expect(page.getByLabel('Role name', { exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'Handling action', exact: true }).selectOption('user');
    await fallback.selectOption('reject');
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname.endsWith(
          '/charity-models/' + state.management.charity_model_id,
        ),
    );
    await page
      .getByRole('button', {
        name: commonEn.common.workflow.saveTarget.replace(
          '{{id}}',
          state.management.charity_model_id,
        ),
        exact: true,
      })
      .click();
    const result = await saved;
    expect(result.ok()).toBe(true);
    const intent = result.request().postDataJSON();
    expect(Object.keys(intent).sort()).toEqual(['expected_revision', 'role_policy']);
    expect(intent.role_policy).toEqual({ default_action: 'reject', rules: { developer: 'user' } });
    await expect(fallback).toHaveValue('reject');
    await fallback.selectOption('native');
    await expect(fallback).toHaveValue('native');
    await page.screenshot({ path: info.outputPath('steward-role-narrow.png'), fullPage: true });
    const model = await read(
      context,
      state.user_url,
      '/api/steward/charity-models/' + state.management.charity_model_id,
    );
    expect(model.role_policy ?? model.data?.role_policy).toEqual(intent.role_policy);
    const logs = await context.request.get(state.user_url + '/api/steward/logs');
    expect(logs.status()).toBe(200);
    const forbidden = await context.request.get(state.user_url + '/api/steward/abuse-audit/users');
    expect(forbidden.status()).toBe(403);
    await expect(page.getByRole('tab', { name: 'Request logs', exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('level 6 forcibly rejects an automatic donation through one consequence confirmation', async ({
  browser,
}) => {
  const state = fixture(),
    context = await session(browser, 6);
  try {
    const page = await context.newPage();
    await page.goto(
      state.user_url + '/steward?tab=charity&donation_id=' + state.management.automatic_donation_id,
    );
    const action = page.getByRole('button', {
      name: 'Force reject donation',
      exact: true,
    });
    await expect(action).toBeDisabled();
    await page.getByLabel('Reason', { exact: true }).fill('Synthetic review finding');
    await action.click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('New community calls will stop');
    await expect(dialog).toContainText('Synthetic review finding');
    const response = page.waitForResponse(
      (item) =>
        item.request().method() === 'POST' &&
        new URL(item.url()).pathname.endsWith(
          '/donations/' + state.management.automatic_donation_id + '/review',
        ),
    );
    await dialog.getByRole('button', { name: 'Force reject donation', exact: true }).click();
    const completed = await response;
    expect(completed.ok()).toBe(true);
    expect(completed.request().postDataJSON().decision).toBe('force_reject');
    expect(completed.request().postDataJSON()).not.toHaveProperty('key_settings');
    await expect(dialog).toHaveCount(0);

    for (const role of ['admin', 6] as const) {
      for (const language of ['en', 'zh'] as const) {
        const management = await session(browser, role, false, language);
        try {
          const origin = role === 'admin' ? state.admin_url : state.user_url;
          const prefix = role === 'admin' ? '/admin/api' : '/api/steward';
          const result = await read(
            management,
            origin,
            prefix + '/donations/' + state.management.automatic_donation_id,
          );
          expect(result.review_result).toMatchObject({
            decision: 'force_reject',
            reason: 'Synthetic review finding',
          });
          expect(result.reviewer).toMatchObject({ role: 'steward' });
          const managementPage = await management.newPage();
          const route = role === 'admin' ? '/charity?' : '/steward?tab=charity&';
          await managementPage.goto(
            origin + route + 'charity_section=donations&donation_id=' + result.id,
          );
          const copy = (language === 'zh' ? commonZh : commonEn).common.operations.charity;
          const resultValue = managementPage
            .locator('dt')
            .filter({ hasText: new RegExp(`^${copy.review}$`) })
            .locator('xpath=following-sibling::dd[1]');
          await expect(resultValue).toContainText(`${copy.decision.force_reject} · `);
          await expect(resultValue).toContainText(/ · \D*\d/);
          await expect(
            resultValue.getByText('Synthetic review finding', { exact: true }),
          ).toBeVisible();

          if (
            process.env.NONBIRI_VISUAL_DIR &&
            ((role === 'admin' && language === 'en') || (role === 6 && language === 'zh'))
          ) {
            for (const theme of ['light', 'dark']) {
              await managementPage.evaluate((mode) => {
                document.documentElement.dataset.theme = mode;
              }, theme);
              for (const width of [1440, 390]) {
                await managementPage.setViewportSize({ width, height: 900 });
                await resultValue.scrollIntoViewIfNeeded();
                expect(
                  await managementPage.evaluate(
                    () => document.documentElement.scrollWidth - innerWidth,
                  ),
                ).toBeLessThanOrEqual(1);
                await managementPage.screenshot({
                  path: resolve(
                    process.env.NONBIRI_VISUAL_DIR,
                    `donation-result-${role}-${language}-${theme}-${width}.png`,
                  ),
                });
              }
            }
          }
        } finally {
          await management.close();
        }
      }
    }
    for (const language of ['en', 'zh'] as const) {
      const owner = await session(browser, 1, false, language);
      try {
        const result = await read(
          owner,
          state.user_url,
          '/api/donations/' + state.management.automatic_donation_id,
        );
        expect(result.review_result).toMatchObject({
          decision: 'force_reject',
          reason: 'Synthetic review finding',
        });
        expect(result).not.toHaveProperty('reviewer');
        const ownerPage = await owner.newPage();
        await ownerPage.goto(state.user_url + '/charity/donations/' + result.id);
        const copy = (language === 'zh' ? zh : en).user.charity;
        const ownerReview = ownerPage.locator('.economy-review-result');
        await expect(ownerReview).toContainText(copy.reviewResult);
        await expect(ownerReview).toContainText(copy.status.rejected);
        await expect(ownerReview).toContainText('Synthetic review finding');
        await expect(ownerReview).not.toContainText(
          (language === 'zh' ? commonZh : commonEn).common.operations.charity.decision.force_reject,
        );
      } finally {
        await owner.close();
      }
    }
  } finally {
    await context.close();
  }
});

test('verified denial grants show current-language automatic labels and preserve manual notes', async ({
  browser,
  request,
}) => {
  const state = fixture();
  const issued = await request.post(state.control_url + '/management-denial-grants', {
    headers: { Authorization: 'Bearer ' + state.control_token },
  });
  expect(issued.ok()).toBe(true);
  const grants = (await issued.json()) as Record<'client_rules' | 'charity' | 'manual', Cookie>;
  for (const kind of ['client_rules', 'charity', 'manual'] as const) {
    const context = await browser.newContext();
    try {
      const cookie = grants[kind];
      await context.addCookies([
        {
          name: cookie.Name,
          value: cookie.Value,
          domain: new URL(state.user_url).hostname,
          path: '/api/auth',
          httpOnly: true,
          sameSite: 'Lax',
        },
      ]);
      await context.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
      const page = await context.newPage();
      await page.goto(state.user_url + '/access-denied#restrictions=untrusted');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Access not allowed', exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Current access restriction reasons' }),
      ).toBeVisible();
      await expect(page).toHaveURL(state.user_url + '/access-denied');
      if (kind === 'client_rules')
        await expect(
          page.getByText('The following client usage rules were matched:', { exact: true }),
        ).toBeVisible();
      const facts = await read(context, state.user_url, '/api/auth/access-denied-reasons');
      for (const item of facts.items)
        if (item.automatic_reason?.manual_text)
          await expect(page.locator('main')).toContainText(item.automatic_reason.manual_text);
      if (kind === 'manual')
        for (const item of facts.items)
          await expect(page.locator('main')).toContainText(item.reason);
      await page.getByRole('button', { name: /中文|Chinese/ }).click();
      if (kind === 'client_rules')
        await expect(page.getByText('匹配了以下客户端使用规则：', { exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  }
});

test('administrator can distinguish and change servers in the last nested rule at double text size', async ({
  browser,
}) => {
  const context = await session(browser, 'admin', true, 'zh');
  const copy = adminZh.admin.discord;
  try {
    const page = await context.newPage();
    await page.goto(fixture().admin_url + '/settings?group=access');
    const panel = page.locator('.dc-editor');
    const action = (name: string) => panel.getByRole('button', { name, exact: true });
    const names = panel.getByLabel(copy.serverName, { exact: true });
    await expect(names).toHaveCount(1);
    await withEnlargedView(page, 320, 'text', async () => {
      await expectSingleLineActions(action(copy.addServer));
      await expectSingleLineActions(action(copy.addGroup));
      await action(copy.addServer).click();
      const prefix = 'CommunityWithALongSharedName_';
      await names.first().fill(prefix + 'A');
      await names.last().fill(prefix + 'B');
      const mode = panel.getByLabel(copy.mode, { exact: true }).last();
      await mode.selectOption('events');
      await assertReadableSelection(mode);
      for (let depth = 2; depth <= 7; depth++) {
        await panel
          .locator('.dc-group')
          .last()
          .getByRole('button', { name: copy.addGroup, exact: true })
          .click();
        await expect(panel.locator('.dc-group')).toHaveCount(depth);
      }
      const branch = panel.locator('.dc-group').last();
      const add = branch.getByRole('button', { name: copy.addCondition, exact: true });
      await expect(branch.getByRole('button', { name: copy.addGroup, exact: true })).toHaveCount(0);
      await expectSingleLineActions(add);
      await add.click();
      const condition = branch.locator('.dc-leaf').last();
      const guild = condition.getByLabel(copy.server, { exact: true });
      const rule = condition.getByLabel(copy.requirement, { exact: true });
      await guild.selectOption({ label: prefix + 'B' });
      await assertReadableSelection(guild);
      await rule.selectOption('excluded');
      await assertReadableSelection(rule);
      await assertReadablePlaceholder(condition.getByLabel(copy.roleId, { exact: true }));
      await expectControlsInFrame(condition.locator('input, select, button'), '.dc-leaf');
      await condition.getByRole('button', { name: copy.removeCondition, exact: true }).click();
      await expect(branch.locator('.dc-leaf')).toHaveCount(1);
      await branch.getByRole('button', { name: copy.removeGroup, exact: true }).click();
      await expect(panel.locator('.dc-group')).toHaveCount(6);
      await expect(names.last()).toHaveValue(prefix + 'B');
      await expect(mode).toHaveValue('events');
    });
  } finally {
    await context.close();
  }
});

test('maintenance and legal hold choices remain legible in narrow settings', async ({
  browser,
}) => {
  const context = await session(browser, 'admin', true);
  try {
    const page = await context.newPage();
    await page.goto(fixture().admin_url + '/settings?group=maintenance');
    const enable = page.getByRole('button', {
      name: commonEn.common.operations.maintenance.enableAction,
      exact: true,
    });
    await expect(enable).toBeVisible();
    await withEnlargedView(page, 320, 'text', async () => {
      await expectWholeWords(enable);
    });
    await page.goto(fixture().admin_url + '/settings?group=legal-hold');
    const create = page.locator('.legal-hold-card--danger').last().getByRole('combobox');
    await create.selectOption('announcement_audit');
    await withEnlargedView(page, 320, 'text', async () => {
      await assertReadableSelection(create);
      await expectWholeWords(create.locator('..'));
      await create.selectOption('maintenance_event');
      await assertReadableSelection(create);
    });
    await expect(create).toHaveValue('maintenance_event');
  } finally {
    await context.close();
  }
});

test('administrator creates and releases a legal hold with one confirmation in wide Chinese', async ({
  browser,
}, info) => {
  const state = fixture(),
    context = await session(browser, 'admin', false, 'zh');
  const copy = adminZh.admin.legalHolds,
    target = state.management.pending_donation_id;
  const basis = 'Synthetic retention basis',
    reason = 'Synthetic retention completed';
  // The fixed disposable fixture account from auditConfig().
  const password = 'correct horse battery staple';
  try {
    const donation = await read(context, state.admin_url, '/admin/api/donations/' + target);
    expect(donation.id).toBe(target);
    const page = await context.newPage();
    await page.goto(state.admin_url + '/settings?group=legal-hold');
    await expect(page.getByRole('heading', { name: copy.title, exact: true })).toBeVisible();
    const list = page
      .locator('section.card')
      .filter({ has: page.getByRole('heading', { name: copy.title, exact: true }) });
    await list.getByLabel(copy.filters.state).selectOption('active');
    await list.getByLabel(copy.filters.objectKind).selectOption('donation');
    await expect(page).toHaveURL(/hold_state=active/);
    const create = page
      .locator('section.card')
      .filter({ has: page.getByRole('heading', { name: copy.create.title, exact: true }) });
    await create.getByLabel(copy.create.objectKind).selectOption('donation');
    await create.getByLabel(copy.create.objectReference, { exact: true }).fill(target);
    await create.getByLabel(copy.create.days, { exact: true }).fill('2');
    await create.getByLabel(copy.create.basis).fill(basis);
    await create.getByLabel(copy.create.password, { exact: true }).fill('synthetic-wrong-password');
    await create.getByRole('button', { name: copy.actions.create, exact: true }).click();
    let dialog = page.getByRole('alertdialog');
    await expect(dialog).toHaveCount(1);
    const failedElevation = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/admin/api/auth/elevate',
    );
    await dialog.getByRole('button', { name: copy.confirm.createAction, exact: true }).click();
    expect((await failedElevation).ok()).toBe(false);
    await expect(dialog).toHaveCount(0);
    await expect(create.getByLabel(copy.create.objectReference, { exact: true })).toHaveValue(
      target,
    );
    await expect(create.getByLabel(copy.create.basis)).toHaveValue(basis);
    await create.getByLabel(copy.create.password, { exact: true }).fill(password);
    await create.getByRole('button', { name: copy.actions.create, exact: true }).click();
    dialog = page.getByRole('alertdialog');
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toContainText(target);
    await expect(dialog).toContainText(basis);
    const screenshot = evidencePath('legal-hold-zh-1280.png');
    await page.screenshot({ path: screenshot });
    await info.attach('Legal hold Chinese wide', { path: screenshot, contentType: 'image/png' });
    const elevating = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/admin/api/auth/elevate',
    );
    const creating = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/admin/api/legal-holds',
    );
    await dialog.getByRole('button', { name: copy.confirm.createAction, exact: true }).click();
    const elevated = await elevating;
    expect(elevated.ok()).toBe(true);
    const created = await creating;
    expect(created.ok()).toBe(true);
    const hold = await created.json();
    await expect(dialog).toHaveCount(0);
    expect(await read(context, state.admin_url, '/admin/api/legal-holds/' + hold.id)).toMatchObject(
      { object_kind: 'donation', object_ref: target, basis, state: 'active' },
    );
    const detail = page
      .locator('section.card')
      .filter({ has: page.getByRole('heading', { name: copy.detail.title, exact: true }) });
    await expect(detail).toContainText(basis);
    await detail.getByLabel(copy.release.reason, { exact: true }).fill(reason);
    await detail.getByLabel(copy.release.password, { exact: true }).fill(password);
    await detail.getByRole('button', { name: copy.actions.release, exact: true }).click();
    dialog = page.getByRole('alertdialog');
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toContainText(target);
    await expect(dialog).toContainText(reason);
    const releasing = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/admin/api/legal-holds/' + hold.id + '/release',
    );
    await dialog.getByRole('button', { name: copy.confirm.releaseAction, exact: true }).click();
    expect((await releasing).ok()).toBe(true);
    await expect(dialog).toHaveCount(0);
    await list.getByLabel(copy.filters.state).selectOption('released');
    await expect(page).toHaveURL(/hold_state=released/);
    const table = page
      .locator('section.card')
      .filter({ has: page.getByRole('heading', { name: copy.title, exact: true }) })
      .locator('table');
    await expect(table.getByRole('row').filter({ hasText: target })).toContainText(
      copy.state.released,
    );
    expect(await read(context, state.admin_url, '/admin/api/legal-holds/' + hold.id)).toMatchObject(
      { object_ref: target, basis, state: 'released', end_reason: reason },
    );
  } finally {
    await context.close();
  }
});

test('level 6 can enable maintenance but only the administrator can restore service', async ({
  browser,
}) => {
  const state = fixture(),
    steward = await session(browser, 6, true),
    admin = await session(browser, 'admin');
  const copy = commonEn.common.operations.maintenance;
  let restoreMaintenance = false;
  try {
    const page = await steward.newPage();
    await page.goto(state.user_url + '/steward?tab=maintenance');
    await page.getByLabel(copy.reasonLabel).fill('Synthetic emergency pause');
    await page.getByRole('button', { name: copy.enableAction, exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toHaveCount(1);
    const enabling = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/steward/maintenance/enable',
    );
    restoreMaintenance = true;
    await dialog.getByRole('button', { name: copy.enableAction, exact: true }).click();
    expect((await enabling).ok()).toBe(true);
    await page.reload();
    await expect(
      page.getByRole('heading', { name: commonEn.common.maintenanceTitle, exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: copy.disableAction, exact: true })).toHaveCount(
      0,
    );
    const enabled = await read(admin, state.admin_url, '/admin/api/maintenance');
    expect(enabled.enabled).toBe(true);
    const forbidden = await steward.request.post(
      state.user_url + '/api/steward/maintenance/disable',
      {
        headers: { Origin: state.user_url, 'Idempotency-Key': 'browser-maintenance-deny-0001' },
        data: { expected_revision: enabled.revision, reason: 'Unpermitted synthetic restore' },
      },
    );
    expect(forbidden.status()).toBe(404);
    expect(await read(admin, state.admin_url, '/admin/api/maintenance')).toEqual(enabled);
    const adminPage = await admin.newPage();
    await adminPage.goto(state.admin_url + '/settings?group=maintenance');
    const panel = adminPage
      .locator('section.nb-panel')
      .filter({ has: adminPage.getByRole('heading', { name: copy.adminTitle, exact: true }) });
    await panel.getByLabel(copy.reasonLabel).fill('Synthetic service restored');
    await panel.getByRole('button', { name: copy.disableAction, exact: true }).click();
    const restoring = adminPage.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/admin/api/maintenance/disable',
    );
    await adminPage
      .getByRole('alertdialog')
      .getByRole('button', { name: copy.disableAction, exact: true })
      .click();
    expect((await restoring).ok()).toBe(true);
    await expect(adminPage.getByRole('alertdialog')).toHaveCount(0);
    expect((await read(admin, state.admin_url, '/admin/api/maintenance')).enabled).toBe(false);
    restoreMaintenance = false;
    await page.reload();
    await expect(page.getByRole('button', { name: copy.enableAction, exact: true })).toBeVisible();
  } finally {
    try {
      if (restoreMaintenance) {
        const current = await read(admin, state.admin_url, '/admin/api/maintenance');
        if (current.enabled)
          await write(admin, state.admin_url, '/admin/api/maintenance/disable', {
            expected_revision: current.revision,
            reason: 'Restore isolated service after the maintenance test',
          });
      }
    } finally {
      await Promise.all([steward.close(), admin.close()]);
    }
  }
});

for (const connectorType of ['ai-sdk-gateway-v3', 'ai-sdk-gateway-v4'] as const) {
  test(`administrator saves automatic Gateway cache defaults and level 6 reads the effective binding (${connectorType})`, async ({
    browser,
  }) => {
    const state = fixture(),
      admin = await session(browser, 'admin'),
      owner = await session(browser, 1),
      steward = await session(browser, 6, true);
    const baseURL =
        connectorType === 'ai-sdk-gateway-v4'
          ? 'https://cache.example.test/v4/ai'
          : 'https://cache.example.test/ai',
      upstream = 'anthropic/browser-cache';
    try {
      let endpoint: { id: string }, key: { id: string };
      if (connectorType === 'ai-sdk-gateway-v4') {
        const ownerPage = await owner.newPage();
        await ownerPage.goto(state.user_url + '/endpoints?quickstart=1');
        const panel = servicePanel(ownerPage);
        await fillService(panel, {
          name: 'Synthetic Gateway v4',
          url: baseURL,
          protocol: connectorType,
          secret: 'synthetic-gateway-cache-key',
        });
        const created = ownerPage.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/connections/setup' &&
            response.request().method() === 'POST',
        );
        await submitService(panel);
        const response = await created;
        expect(response.status()).toBe(201);
        expect(response.request().postDataJSON()).toMatchObject({
          endpoint: { connector_type: connectorType, base_url: baseURL },
        });
        const saved = await readService(ownerPage, 'Synthetic Gateway v4');
        endpoint = saved.endpoint;
        key = saved.key;
        expect(saved.endpoint.native_services.slice().sort()).toEqual(
          (await protocolServices(ownerPage, connectorType)).slice().sort(),
        );
        expect(saved.key.native_services.slice().sort()).toEqual(
          saved.endpoint.native_services.slice().sort(),
        );
        expect(await read(owner, state.user_url, '/api/endpoints/' + endpoint.id)).toMatchObject({
          connector_type: connectorType,
          base_url: baseURL,
        });
        await ownerPage.goto(state.user_url + '/endpoints/' + endpoint.id);
        await expect(
          ownerPage.getByText('AI SDK Gateway v4', { exact: true }).first(),
        ).toBeVisible();
        await expect(ownerPage.getByText(baseURL, { exact: true }).first()).toBeVisible();
      } else {
        endpoint = await write(owner, state.user_url, '/api/endpoints', {
          source: 'custom',
          connector_type: connectorType,
          base_url: baseURL,
          note: 'Synthetic Gateway',
          enabled: true,
        });
        key = await write(owner, state.user_url, '/api/endpoints/' + endpoint.id + '/keys', {
          secret: 'synthetic-gateway-cache-key',
          note: 'Synthetic cache credential',
          enabled: true,
          force_store_false: false,
          ownership_confirmed: true,
        });
      }
      const donation = await write(owner, state.user_url, '/api/donations', {
        description: 'Synthetic Gateway cache source',
        discord_public_thanks: false,
        ownership_authorized: true,
        keys: [{ endpoint_key_id: key.id, expires_at: null }],
      });
      const donated = await read(admin, state.admin_url, '/admin/api/donations/' + donation.id);
      const keyID = donated.keys[0].id;
      if (donated.status === 'pending')
        await write(admin, state.admin_url, '/admin/api/donations/' + donation.id + '/review', {
          decision: 'approve',
          expected_revision: donated.revision,
          reason: 'Synthetic Gateway cache setup',
          key_settings: [
            {
              donation_key_id: keyID,
              enabled: true,
              price_limit: null,
              calls_limit: null,
              tokens_limit: null,
              token_reserve: 0,
              safe_note: '',
              expires_at: null,
            },
          ],
        });
      const candidatesPath = '/admin/api/donations/' + donation.id + '/keys/' + keyID + '/models';
      const candidates = await read(admin, state.admin_url, candidatesPath);
      await write(admin, state.admin_url, candidatesPath + '/manual', {
        expected_manual_catalog_revision: candidates.manual_catalog_revision,
        entries: [upstream],
      });
      const model = await write(admin, state.admin_url, '/admin/api/charity-models', {
        provider: 'browser',
        model: connectorType === 'ai-sdk-gateway-v4' ? 'cache-v4' : 'cache',
        enabled: true,
        is_mainstream: false,
        transport_rule: 'passthrough',
        flatten_tool_calls: false,
        pricing: { mode: 'per_request', user_price: '0', donor_reward: '0' },
        discount: { enabled: false, percent: 100, start_at: null, end_at: null },
      });
      const modelPath = '/admin/api/charity-models/' + model.id;
      const bindings = await read(admin, state.admin_url, modelPath + '/bindings');
      const added = await write(admin, state.admin_url, modelPath + '/bindings/batch', {
        expected_binding_revision: bindings.binding_revision,
        selections: [{ donation_key_id: keyID, upstream_model_id: upstream }],
      });
      const binding = added.bindings[0];
      const page = await admin.newPage();
      await page.goto(
        state.admin_url + '/charity?charity_section=models&charity_model=' + model.id,
      );
      if (connectorType === 'ai-sdk-gateway-v4') {
        await page.getByRole('tab', { name: 'Model settings & pricing', exact: true }).click();
        for (const label of [
          commonEn.common.modelTypes.chat_completions,
          commonEn.common.modelTypes.responses,
          'Image generation',
          'Embeddings',
          'Rerank',
        ]) {
          const more = page.locator('details.model-types-field__more:not([open]) > summary');
          if (await more.count()) await more.click();
          await page.getByRole('checkbox', { name: label, exact: true }).check();
        }
        const advanced = page
          .locator('details:not([open]) > summary')
          .filter({ hasText: commonEn.common.operations.charity.advancedRequests });
        if (await advanced.count()) await advanced.click();
        const autoIgnore = page.getByRole('switch', { name: commonEn.samplingPolicy.label });
        await expect(autoIgnore).not.toBeChecked();
        await page.getByText(commonEn.samplingPolicy.label, { exact: true }).click();
        await expect(autoIgnore).toBeChecked();
        const savingTypes = page.waitForResponse(
          (response) =>
            response.request().method() === 'PATCH' &&
            new URL(response.url()).pathname === modelPath,
        );
        await page.getByRole('button', { name: `Save model #${model.id}`, exact: true }).click();
        expect((await savingTypes).ok()).toBe(true);
        expect((await read(admin, state.admin_url, modelPath)).model_types).toEqual(
          expect.arrayContaining([
            'chat_completions',
            'responses',
            'images_generations',
            'embeddings',
            'rerank',
          ]),
        );
        await page.reload();
        await expect(autoIgnore).toBeChecked();
        expect(
          (await read(admin, state.admin_url, modelPath)).auto_ignore_unsupported_parameters,
        ).toBe(true);
        for (const label of [
          commonEn.common.modelTypes.chat_completions,
          commonEn.common.modelTypes.responses,
          'Image generation',
          'Embeddings',
          'Rerank',
        ])
          await expect(page.getByRole('checkbox', { name: label, exact: true })).toBeChecked();
        await page.getByRole('tab', { name: 'Connection pool & routing', exact: true }).click();
      }
      const row = page.getByRole('row').filter({ hasText: upstream });
      await row.getByRole('button', { name: 'Request headers and body', exact: true }).click();
      await page
        .getByText(commonEn.common.operations.charity.adaptationSettings, { exact: true })
        .click();
      const editor = page.locator('section.core-card').last();
      const defaults = editor.getByRole('group', {
        name: 'Body defaults (only when absent)',
        exact: true,
      });
      await defaults.getByLabel('Configuration source').selectOption('replace');
      await defaults.getByLabel(commonEn.requestAdaptation.cache.label).selectOption('5m');
      await expect(
        defaults.getByText(commonEn.requestAdaptation.cache.supported, { exact: true }),
      ).toBeVisible();
      const adaptationPath = modelPath + '/bindings/' + binding.id + '/request-adaptation';
      const saving = page.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          new URL(response.url()).pathname === adaptationPath,
      );
      await editor.getByRole('button', { name: 'Save request adaptation', exact: true }).click();
      const saved = await saving;
      expect(saved.ok()).toBe(true);
      expect(saved.request().postDataJSON().body_defaults.values['/cache_control']).toEqual({
        action: 'replace',
        value: { type: 'ephemeral', ttl: '5m' },
      });
      await expect(defaults.getByLabel(commonEn.requestAdaptation.cache.label)).toHaveValue('5m');
      await expect(editor.getByText('Request adaptation saved.', { exact: true })).toBeVisible();
      expect(await read(admin, state.admin_url, adaptationPath)).toMatchObject({
        body_defaults: { mode: 'replace', values: { '/cache_control': { has_value: true } } },
        effective: {
          body_defaults: { source: 'binding', values: { '/cache_control': { has_value: true } } },
        },
      });

      const stewardPage = await steward.newPage();
      await stewardPage.goto(
        state.user_url + '/steward?tab=charity&charity_section=models&charity_model=' + model.id,
      );
      const stewardRow = stewardPage.getByRole('row').filter({ hasText: upstream });
      await stewardRow
        .getByRole('button', { name: 'Request headers and body', exact: true })
        .click();
      await stewardPage
        .getByText(commonEn.common.operations.charity.adaptationSettings, { exact: true })
        .click();
      const stewardEditor = stewardPage.locator('section.core-card').last();
      await expect(stewardEditor.getByLabel(commonEn.requestAdaptation.cache.label)).toBeEnabled();
      await expect(stewardEditor.getByLabel(commonEn.requestAdaptation.cache.label)).toHaveValue(
        '5m',
      );
      await expect(
        stewardEditor.getByText(commonEn.requestAdaptation.cache.supported, { exact: true }),
      ).toBeVisible();
      await expect(
        stewardEditor.getByRole('button', { name: 'Save request adaptation', exact: true }),
      ).toBeVisible();
      expect(
        await read(
          steward,
          state.user_url,
          '/api/steward/charity-models/' +
            model.id +
            '/bindings/' +
            binding.id +
            '/request-adaptation',
        ),
      ).toMatchObject({
        effective: {
          body_defaults: { source: 'binding', values: { '/cache_control': { has_value: true } } },
        },
      });
      const concurrent = await admin.newPage();
      await concurrent.goto(page.url());
      await concurrent
        .getByRole('row')
        .filter({ hasText: upstream })
        .getByRole('button', { name: 'Request headers and body', exact: true })
        .click();
      await concurrent
        .getByText(commonEn.common.operations.charity.adaptationSettings, { exact: true })
        .click();
      const later = concurrent.locator('section.core-card').last();
      const pending = later.getByLabel(commonEn.requestAdaptation.cache.label);
      await expect(pending).toHaveValue('5m');
      await pending.selectOption('1h');
      await defaults.getByLabel(commonEn.requestAdaptation.cache.label).selectOption('off');
      await expect(defaults.getByText(commonEn.requestAdaptation.cache.pending)).toBeVisible();
      await expect(defaults.getByText(commonEn.requestAdaptation.cache.empty)).toBeVisible();
      await expect(editor.getByText('Request adaptation saved.', { exact: true })).toHaveCount(0);
      const clearing = page.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          new URL(response.url()).pathname === adaptationPath,
      );
      await editor.getByRole('button', { name: 'Save request adaptation', exact: true }).click();
      expect((await clearing).ok()).toBe(true);
      await later.getByRole('button', { name: 'Save request adaptation', exact: true }).click();
      await expect(later.getByText(commonEn.requestAdaptation.editor.conflict)).toBeVisible();
      await expect(pending).toHaveValue('1h');
      await expect(
        later.getByRole('button', { name: 'Save request adaptation', exact: true }),
      ).toBeDisabled();
      const cleared = await read(admin, state.admin_url, adaptationPath);
      expect(cleared.body_defaults.values).toEqual({});
      expect(cleared.effective.body_defaults.values).toEqual({});
    } finally {
      await admin.close();
      await owner.close();
      await steward.close();
    }
  });
}

test('charity settings keep grouped controls, readable model sources, and actionable reset errors', async ({
  browser,
}) => {
  const state = fixture();
  for (const role of ['admin', 6] as const) {
    const language = role === 'admin' ? 'zh' : 'en';
    const copy = (language === 'zh' ? commonZh : commonEn).common;
    const context = await session(browser, role, false, language);
    const origin = role === 'admin' ? state.admin_url : state.user_url;
    const prefix = role === 'admin' ? '/admin/api' : '/api/steward';
    const route = role === 'admin' ? '/charity?' : '/steward?tab=charity&';
    const donationID = state.management.binding_donation_id;
    const donation = await read(context, origin, prefix + '/donations/' + donationID);
    const limitsPath =
      prefix + '/donations/' + donationID + '/keys/' + donation.keys[0].id + '/recurring-limits';
    try {
      const page = await context.newPage();
      const capture = async (name: string, focus: () => Promise<void>) => {
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
            await focus();
            expect(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            ).toBe(true);
            if (process.env.NONBIRI_VISUAL_DIR) {
              await page.screenshot({
                path: resolve(
                  process.env.NONBIRI_VISUAL_DIR,
                  `settings-${role}-${name}-${theme}-${width}.jpg`,
                ),
                type: 'jpeg',
                quality: 82,
                animations: 'disabled',
              });
            }
          }
        }
      };
      await page.goto(
        origin +
          route +
          'charity_section=models&charity_model=' +
          state.management.binding_model_ids[0],
      );
      await page
        .getByRole('tab', { name: copy.operations.charity.modelSettings, exact: true })
        .click();
      const settings = page.locator('.charity-model-access-routing');
      await expect(settings).toBeVisible();
      const advanced = page
        .locator('details')
        .filter({ has: page.getByText(copy.operations.charity.advancedRequests, { exact: true }) })
        .last();
      if ((await advanced.getAttribute('open')) === null)
        await advanced.locator(':scope > summary').click();
      await capture('groups', async () => {
        await settings.scrollIntoViewIfNeeded();
        const groups = await settings
          .locator(':scope > .nb-fields__grid > fieldset')
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const bounds = node.getBoundingClientRect();
              return { x: bounds.x, y: bounds.y, width: bounds.width, bottom: bounds.bottom };
            }),
          );
        expect(groups).toHaveLength(2);
        if (page.viewportSize()!.width === 1440) {
          expect(Math.abs(groups[0]!.y - groups[1]!.y)).toBeLessThanOrEqual(1);
          expect(Math.abs(groups[0]!.width - groups[1]!.width)).toBeLessThanOrEqual(1);
        } else {
          expect(groups[1]!.y).toBeGreaterThanOrEqual(groups[0]!.bottom);
        }
        const overflow = await settings
          .locator('input, select, textarea, .nb-field, .nb-toggle, .nb-seg')
          .evaluateAll((nodes) =>
            nodes
              .filter((node) => node.scrollWidth > node.clientWidth + 1)
              .map((node) => node.tagName),
          );
        expect(overflow).toEqual([]);
        const segmented = page.getByRole('radiogroup', {
          name: copy.transportRule.label,
          exact: true,
        });
        await segmented.scrollIntoViewIfNeeded();
        const choices = await segmented.evaluate((node) => {
          const bounds = node.getBoundingClientRect();
          return Array.from(node.querySelectorAll('label')).map((label) => {
            const option = label.getBoundingClientRect();
            return option.left >= bounds.left && option.right <= bounds.right;
          });
        });
        expect(choices).toEqual([true, true, true]);
        const previous = await segmented.locator('input:checked').inputValue();
        for (const option of await segmented.locator('label').all()) {
          await option.click();
          await expect(option.getByRole('radio')).toBeChecked();
        }
        await segmented
          .locator(`input[value="${previous}"]`)
          .locator('xpath=ancestor::label[1]')
          .click();
      });
      await capture('access', async () => {
        await settings
          .locator(':scope > .nb-fields__grid > fieldset')
          .last()
          .scrollIntoViewIfNeeded();
      });
      await page
        .getByRole('tab', { name: copy.operations.charity.tabConnections, exact: true })
        .click();
      const picker = page.locator('.charity-binding-picker');
      await picker
        .getByRole('searchbox', { name: copy.operations.charity.searchSources })
        .fill('Binding browser service');
      await picker
        .getByRole('searchbox', { name: copy.operations.charity.searchSources })
        .press('Enter');
      await picker.getByRole('button').filter({ hasText: 'Binding browser service' }).click();
      await picker
        .getByRole('region', { name: copy.operations.charity.chooseKey })
        .getByRole('button', { name: /Binding browser key 1/ })
        .click();
      await capture('sources', async () => {
        const row = picker.locator('.nb-choice-list__items .nb-choice-row').first();
        await row.scrollIntoViewIfNeeded();
        const placement = await row.evaluate((node) => {
          const label = node
            .querySelector('.nb-choice-row__content > strong')!
            .getBoundingClientRect();
          const source = node
            .querySelector('.nb-choice-row__content > span')!
            .getBoundingClientRect();
          return {
            labelX: label.x,
            sourceX: source.x,
            labelWidth: label.width,
            sourceWidth: source.width,
          };
        });
        expect(Math.abs(placement.labelX - placement.sourceX)).toBeLessThanOrEqual(1);
        expect(placement.sourceWidth).toBeGreaterThanOrEqual(placement.labelWidth - 1);
      });
      await page.goto(origin + route + 'charity_section=donations&donation_id=' + donationID);
      const key = page.locator('.donation-key-editor').filter({
        has: page.getByRole('heading', {
          level: 4,
          name: new RegExp(`^#${donation.keys[0].id}\\s*·`),
        }),
      });
      await expect(key).toHaveCount(1);
      const details = key.locator('.donation-key-details');
      await expect(details).toHaveJSProperty('open', false);
      await clickDisclosure(details.getByText(copy.operations.charity.keyDetails, { exact: true }));
      const disclosure = details.locator('.recurring-limits-disclosure');
      await disclosure.locator(':scope > summary').click();
      const limits = disclosure.locator('.recurring-limits');
      await limits
        .getByRole('button', {
          name: language === 'zh' ? '添加循环规则' : 'Add recurring rule',
          exact: true,
        })
        .click();
      await limits
        .getByLabel(language === 'zh' ? '计量维度' : 'Measure', { exact: true })
        .selectOption('credits');
      await limits
        .getByLabel(language === 'zh' ? '周期' : 'Period', { exact: true })
        .selectOption('month');
      await limits
        .getByLabel(language === 'zh' ? '起算方式' : 'Starts at', { exact: true })
        .selectOption('exact_time');
      const anchor = limits.getByLabel(
        language === 'zh' ? '刷新日期与时间' : 'Reset date and time',
        { exact: true },
      );
      await anchor.fill('2026-10-30T23:59:59');
      await limits
        .getByLabel(language === 'zh' ? '时区' : 'Time zone', { exact: true })
        .fill('America/Indianapolis');
      // Leaving the combo box restores the rest of the form to the accessibility tree.
      await page.keyboard.press('Tab');
      const amount = limits.getByLabel(language === 'zh' ? '上限' : 'Limit', { exact: true });
      await expect(amount).toBeFocused();
      await amount.fill('240000');
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const overflow = await limits.locator('.recurring-limits__rule-body').evaluate((body) =>
          Array.from(body.querySelectorAll('.nb-fields, .nb-field, .nb-field__help'))
            .filter((node) => node.scrollWidth > node.clientWidth + 1)
            .map((node) => node.className),
        );
        expect(overflow, `Nested rule fields at ${width}px`).toEqual([]);
        if (process.env.NONBIRI_VISUAL_DIR) {
          await anchor.evaluate((node) => node.scrollIntoView({ block: 'center' }));
          await page.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              `settings-${role}-reset-time-${width}.png`,
            ),
            animations: 'disabled',
          });
        }
        await expect(anchor).toHaveValue('2026-10-30T23:59:59');
      }
      const save = limits.getByRole('button', {
        name: language === 'zh' ? '保存循环限量' : 'Save recurring limits',
        exact: true,
      });
      const rejected = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === limitsPath && response.request().method() === 'PUT',
      );
      await save.click();
      expect((await rejected).status()).toBe(400);
      await expect(limits.getByRole('alert')).toContainText(
        language === 'zh' ? '首次刷新必须在未来' : 'The first reset must be in the future',
      );
      await expect(anchor).toHaveValue('2026-10-30T23:59:59');
      await expect(amount).toHaveValue('240000');
      await capture('reset-error', async () => {
        await limits.getByRole('alert').scrollIntoViewIfNeeded();
      });
      const future = new Date(Date.now() + 40 * 86400_000).toISOString().slice(0, 10) + 'T23:59:59';
      await anchor.fill(future);
      const accepted = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === limitsPath && response.request().method() === 'PUT',
      );
      await save.click();
      expect((await accepted).status()).toBe(200);
      await expect(limits.getByRole('alert')).toHaveCount(0);
      const saved = await read(context, origin, limitsPath);
      expect(saved.rules).toHaveLength(1);
      expect(saved.rules[0]).toMatchObject({
        anchor_local: future,
        time_zone: 'America/Indianapolis',
        metric: 'credits',
        limit: '240000',
      });
    } finally {
      const current = await read(context, origin, limitsPath);
      if (current.rules.length > 0) {
        const restored = await context.request.put(origin + limitsPath, {
          headers: { Origin: origin, 'Idempotency-Key': randomUUID() },
          data: { expected_revision: current.donation_revision, rules: [] },
        });
        expect(restored.status()).toBe(200);
      }
      await context.close();
    }
  }
});
