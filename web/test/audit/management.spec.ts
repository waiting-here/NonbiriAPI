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

import en from '../../src/user/i18n/en.json' with { type: 'json' };
import zh from '../../src/user/i18n/zh.json' with { type: 'json' };
import commonEn from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import commonZh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };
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
          const more = page.locator('.nb-filter__more');
          if (await more.locator('summary').isVisible()) {
            if (!(await more.evaluate((element) => (element as HTMLDetailsElement).open))) {
              await more.locator('summary').click();
            }
          }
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
    }
  } finally {
    await context.close();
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
    // The UI searches an exclusive end time at whole-second precision.
    const completedAt = Math.floor(Date.now() / 1000);
    await expect.poll(() => Math.floor(Date.now() / 1000)).toBeGreaterThan(completedAt);
    for (const role of ['admin', 6] as const) {
      const context = await session(browser, role);
      try {
        const origin = role === 'admin' ? state.admin_url : state.user_url;
        const apiPath = role === 'admin' ? '/admin/api/diagnostics' : '/api/steward/diagnostics';
        const page = await context.newPage();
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
        const first = await (await firstResponse).json();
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
        const second = await (await secondResponse).json();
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
      await card.getByRole('button', { name: copy.ownerPages.keys, exact: true }).click();
      const keys = panel.getByRole('region', { name: copy.ownerPages.keys, exact: true });
      const response = await read(context, state.user_url, '/api/donations/' + id);
      const key = response.keys[0];
      expect(key.review).toHaveProperty('required');
      const masked = key.display_head + '…' + key.display_tail;
      await expect(keys.getByText(masked, { exact: true })).toBeVisible();
      await card.getByRole('link', { name: copy.openDonationDetail, exact: true }).click();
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
    const dialog = page.locator('.inspection-dock, .nb-sheet:has(.log-detail-content)');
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
    await expect(
      page.getByRole('link', { name: 'View original requests in this window' }).first(),
    ).toHaveAttribute('href', /user_id=/);
    await page.screenshot({
      path: info.outputPath('historical-window-desktop.png'),
      fullPage: true,
    });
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
          await expect(resultValue).toContainText(
            `${copy.decision.force_reject} · Synthetic review finding ·`,
          );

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

test('administrator saves, edits and deletes Gateway capabilities in narrow English', async ({
  browser,
}, info) => {
  const state = fixture(),
    context = await session(browser, 'admin', true);
  const copy = commonEn.gatewayCapabilities,
    path = '/admin/api/gateway-model-capabilities';
  const model = 'anthropic/browser-form-check',
    baseURL = 'https://gateway.example.test/ai';
  try {
    const page = await context.newPage();
    await page.goto(state.admin_url + '/settings?group=gateway');
    const panel = page
      .locator('section.card')
      .filter({ has: page.getByRole('heading', { name: copy.title, exact: true }) });
    await panel.getByRole('button', { name: copy.add, exact: true }).click();
    const form = panel.locator('form');
    await form.getByLabel(copy.baseUrl, { exact: true }).fill(baseURL + '/');
    await form.getByLabel(copy.model, { exact: true }).fill(model);
    await form.getByLabel(copy.adapter, { exact: true }).selectOption('anthropic_always_adaptive');
    await form.getByRole('checkbox', { name: copy.effort.high, exact: true }).check();
    await form.getByLabel(copy.output, { exact: true }).fill('128000');
    await form.locator('summary').filter({ hasText: copy.advanced }).click();
    await form.getByLabel(copy.cache, { exact: true }).selectOption('anthropic');
    const creating = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && new URL(response.url()).pathname === path,
    );
    await form.getByRole('button', { name: commonEn.common.save, exact: true }).click();
    const created = await creating;
    expect(created.ok()).toBe(true);
    const row = await created.json();
    await expect(
      form.getByText(commonEn.common.operation.confirmed, { exact: true }),
    ).toBeVisible();
    expect((await read(context, state.admin_url, path)).data).toContainEqual(
      expect.objectContaining({
        id: row.id,
        base_url: baseURL,
        model,
        max_output_tokens: 128000,
        cache: 'anthropic',
      }),
    );
    await form.getByLabel(copy.output, { exact: true }).fill('127999');
    await expect(form.getByText(commonEn.common.operation.confirmed, { exact: true })).toHaveCount(
      0,
    );
    const updating = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === path + '/' + row.id,
    );
    await form.getByRole('button', { name: commonEn.common.save, exact: true }).click();
    expect((await updating).ok()).toBe(true);
    await expect(
      form.getByText(commonEn.common.operation.confirmed, { exact: true }),
    ).toBeVisible();
    expect((await read(context, state.admin_url, path)).data).toContainEqual(
      expect.objectContaining({ id: row.id, max_output_tokens: 127999 }),
    );
    const screenshot = evidencePath('gateway-en-390.png');
    await panel.screenshot({ path: screenshot });
    await info.attach('Gateway English narrow', { path: screenshot, contentType: 'image/png' });
    await page.reload();
    await panel
      .getByRole('button', { name: copy.editTarget.replace('{{model}}', model), exact: true })
      .click();
    await expect(form.getByLabel(copy.output, { exact: true })).toHaveValue('127999');
    const remove = panel.getByRole('button', {
      name: copy.deleteTarget.replace('{{model}}', model),
      exact: true,
    });
    await remove.click();
    let dialog = page.getByRole('alertdialog');
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toContainText(model);
    await expect(dialog).toContainText(baseURL);
    await dialog.getByRole('button', { name: commonEn.common.cancel, exact: true }).click();
    expect((await read(context, state.admin_url, path)).data).toContainEqual(
      expect.objectContaining({ id: row.id }),
    );
    await remove.click();
    dialog = page.getByRole('alertdialog');
    const deleting = page.waitForResponse(
      (response) =>
        response.request().method() === 'DELETE' &&
        new URL(response.url()).pathname === path + '/' + row.id,
    );
    await dialog.getByRole('button', { name: commonEn.common.remove, exact: true }).click();
    expect((await deleting).ok()).toBe(true);
    await expect(dialog).toHaveCount(0);
    expect((await read(context, state.admin_url, path)).data).not.toContainEqual(
      expect.objectContaining({ id: row.id }),
    );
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
            new URL(response.url()).pathname === '/api/endpoints' &&
            response.request().method() === 'POST',
        );
        await submitService(panel);
        const response = await created;
        expect(response.status()).toBe(201);
        expect(response.request().postDataJSON()).toMatchObject({
          connector_type: connectorType,
          base_url: baseURL,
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
      const policy = {
        adapter: 'anthropic_always_adaptive',
        efforts: ['high'],
        max_output_tokens: 128000,
        storage: 'reject',
        cache: 'anthropic',
      };
      await write(admin, state.admin_url, '/admin/api/gateway-model-capabilities', {
        expected_revision: '0',
        entry: { base_url: baseURL, model: upstream, ...policy },
      });
      expect(
        (await read(admin, state.admin_url, modelPath + '/bindings')).bindings[0]
          .gateway_capabilities,
      ).toEqual(policy);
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
      await expect(row).toContainText(
        commonEn.gatewayCapabilities.adapters.anthropic_always_adaptive,
      );
      await expect(row).toContainText(commonEn.gatewayCapabilities.cacheOptions.anthropic);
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
      await expect(stewardRow).toContainText(
        commonEn.gatewayCapabilities.adapters.anthropic_always_adaptive,
      );
      await expect(stewardRow).toContainText(commonEn.gatewayCapabilities.cacheOptions.anthropic);
      await stewardRow
        .getByRole('button', { name: 'Request headers and body', exact: true })
        .click();
      await stewardPage
        .getByText(commonEn.common.operations.charity.adaptationSettings, { exact: true })
        .click();
      const stewardEditor = stewardPage.locator('section.core-card').last();
      await expect(stewardEditor.getByLabel(commonEn.requestAdaptation.cache.label)).toBeEnabled();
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
      await defaults.getByLabel(commonEn.requestAdaptation.cache.label).selectOption('off');
      await expect(editor.getByText('Request adaptation saved.', { exact: true })).toHaveCount(0);
      const clearing = page.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          new URL(response.url()).pathname === adaptationPath,
      );
      await editor.getByRole('button', { name: 'Save request adaptation', exact: true }).click();
      expect((await clearing).ok()).toBe(true);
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

test('saved Gateway capabilities keep target actions inside the narrow card', async ({
  browser,
}, info) => {
  const state = fixture(),
    context = await session(browser, 'admin', true);
  const copy = commonEn.gatewayCapabilities,
    model = 'anthropic/browser-form-check';
  try {
    await write(context, state.admin_url, '/admin/api/gateway-model-capabilities', {
      expected_revision: '0',
      entry: {
        base_url: 'https://gateway.example.test/ai',
        model,
        adapter: 'anthropic_always_adaptive',
        efforts: ['high'],
        max_output_tokens: 127999,
        storage: 'reject',
        cache: 'anthropic',
      },
    });
    const page = await context.newPage();
    await page.goto(state.admin_url + '/settings?group=gateway');
    const panel = page
      .locator('section.card')
      .filter({ has: page.getByRole('heading', { name: copy.title, exact: true }) });
    const remove = panel.getByRole('button', {
      name: copy.deleteTarget.replace('{{model}}', model),
      exact: true,
    });
    await remove.scrollIntoViewIfNeeded();
    const card = await panel.boundingBox();
    expect(card).not.toBeNull();
    for (const action of [
      remove,
      panel.getByRole('button', { name: copy.editTarget.replace('{{model}}', model), exact: true }),
    ]) {
      const box = await action.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(card!.x);
      expect(box!.x + box!.width).toBeLessThanOrEqual(card!.x + card!.width);
    }
    const screenshot = evidencePath('gateway-en-390-layout.png');
    await panel.screenshot({ path: screenshot });
    await info.attach('Gateway English narrow header', {
      path: screenshot,
      contentType: 'image/png',
    });
  } finally {
    await context.close();
  }
});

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
      const disclosure = page.locator('.recurring-limits-disclosure').first();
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
      await limits.getByLabel(language === 'zh' ? '上限' : 'Limit', { exact: true }).fill('240000');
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
      await expect(
        limits.getByLabel(language === 'zh' ? '上限' : 'Limit', { exact: true }),
      ).toHaveValue('240000');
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
