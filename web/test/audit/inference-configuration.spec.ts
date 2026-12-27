import {
  setControlChecked,
  expectControlsInFrame,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import {
  fillService,
  protocolServices,
  readService,
  servicePanel,
  submitService,
} from '../service-onboarding';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import common from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import userEn from '../../src/user/i18n/en.json' with { type: 'json' };
import type { AdminUser } from '../../src/shared/operations/managedUsers';
import type { CharityModel, TokenPrices } from '../../src/shared/operations/charity';
import type { CharityPriceTemplate } from '../../src/shared/operations/charityPriceTemplates';

type Cookie = { Name: string; Value: string };
interface Fixture {
  admin_url: string;
  user_url: string;
  admin_cookie: Cookie;
  users: { id: string; level: number; cookie: Cookie }[];
  management: { trainee_target_id: string };
}
const limits = common.management.users;
const prices = common.common.modalityPricing;
const workflow = common.common.workflow;
const operations = common.common.operations.charity;
const fields = [
  ['global_rpm_limit', limits.globalRPMLimit, '96'],
  ['rpm_limit', limits.rpmLimit, '72'],
  ['light_rpm_limit', limits.lightRPMLimit, '36'],
  ['concurrency_limit', limits.concurrencyLimit, '7'],
  ['light_concurrency_limit', limits.lightConcurrencyLimit, '21'],
] as const;
const zero: TokenPrices = {
  uncached_input: '0',
  cache_write_input: '0',
  cache_read_input: '0',
  output: '0',
};
function fixture(): Fixture {
  return JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
}
test.skip(
  process.env.NONBIRI_MANAGEMENT_BROWSER !== '1',
  'Requires the isolated management fixture.',
);

async function session(browser: Browser, role: 'admin' | 1 | 5) {
  const state = fixture();
  const origin = role === 'admin' ? state.admin_url : state.user_url;
  const cookie =
    role === 'admin' ? state.admin_cookie : state.users.find((item) => item.level === role)!.cookie;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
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
  await context.addInitScript(() => {
    localStorage.setItem('nb.lang', 'en');
    localStorage.setItem('nb.theme', 'light');
  });
  return { context, origin };
}
async function read<T>(context: BrowserContext, origin: string, path: string): Promise<T> {
  const response = await context.request.get(origin + path, { headers: { Origin: origin } });
  expect(response.ok(), path + ': ' + response.status()).toBe(true);
  return response.json() as Promise<T>;
}
async function post<T>(
  context: BrowserContext,
  origin: string,
  path: string,
  data: unknown,
): Promise<T> {
  const response = await context.request.post(origin + path, {
    headers: { Origin: origin, 'Idempotency-Key': randomUUID() },
    data,
  });
  expect(response.ok(), path + ': ' + response.status()).toBe(true);
  return response.json() as Promise<T>;
}
async function save(page: Page, control: Locator, path: string, method = 'PATCH') {
  const pending = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === path && response.request().method() === method,
  );
  await control.click();
  const response = await pending;
  expect(response.ok(), path + ': ' + response.status()).toBe(true);
  return response;
}
async function fold(scope: Page | Locator, title: string) {
  const exactTitle = new RegExp('^' + title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
  const summary = scope
    .locator('summary .nb-fold__title > strong')
    .filter({ hasText: exactTitle })
    .locator('xpath=ancestor::summary[1]');
  const panel = summary.locator('..');
  if ((await panel.getAttribute('open')) === null) await summary.click();
  return panel;
}
async function visuals(
  page: Page,
  info: TestInfo,
  name: string,
  focus: Locator,
  widths: readonly number[] = [1440, 390],
) {
  const directory = process.env.NONBIRI_VISUAL_DIR;
  if (directory) mkdirSync(directory, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const width of widths) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await focus.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: directory
          ? resolve(directory, name + '-' + theme + '-' + width + '.png')
          : info.outputPath(name + '-' + theme + '-' + width + '.png'),
        animations: 'disabled',
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
}

test('administrator saves inherited five-limit profiles and batches only the selected current-page users', async ({
  browser,
}, info) => {
  const { context, origin } = await session(browser, 'admin');
  try {
    const id = fixture().users[0].id;
    const path = '/admin/api/users/' + id;
    const before = await read<AdminUser>(context, origin, path);
    const page = await context.newPage();
    await page.goto(origin + '/users?user=' + id);
    await page.getByRole('tab', { name: limits.tabLimits, exact: true }).click();
    for (const [, label, value] of fields)
      await page.getByLabel(label, { exact: true }).fill(value);
    await save(page, page.getByRole('button', { name: limits.saveProfile, exact: true }), path);
    const saved = await read<AdminUser>(context, origin, path);
    for (const [key, , value] of fields) {
      expect(saved[key]).toBe(value);
      expect(saved[('effective_' + key) as keyof AdminUser]).toBe(value);
    }
    await page.reload();
    await page.getByRole('tab', { name: limits.tabLimits, exact: true }).click();
    for (const [, label, value] of fields) {
      await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
      await page.getByLabel(label, { exact: true }).fill('');
    }
    await save(page, page.getByRole('button', { name: limits.saveProfile, exact: true }), path);
    const inherited = await read<AdminUser>(context, origin, path);
    for (const [key] of fields) {
      expect(inherited[key]).toBeNull();
      expect(inherited[('effective_' + key) as keyof AdminUser]).toBe(
        before[('effective_' + key) as keyof AdminUser],
      );
    }
    await expect(page.getByLabel(limits.globalRPMLimit, { exact: true })).toHaveValue('');
    await expect(
      page.getByLabel(limits.globalRPMLimit, { exact: true }),
    ).toHaveAccessibleDescription(/Inherited; currently/);
    await expect(page.locator('.user-list-balance-heading')).toHaveAttribute(
      'title',
      limits.creditsBalance,
    );
    await visuals(
      page,
      info,
      'user-limits-inherited',
      page.getByLabel(limits.globalRPMLimit, { exact: true }),
    );
    // Other journeys add users. A deleted record may no longer be on the first page.
    await page.goto(origin + '/users?account_state=deleted');
    const deletedRow = page
      .getByRole('row')
      .filter({ has: page.locator('.status-badge.is-inactive') })
      .first();
    await expect(deletedRow).toBeVisible();
    const statusFitsBeforeBalance = await deletedRow.evaluate((row) => {
      const range = document.createRange();
      range.selectNodeContents(row.querySelector('.status-badge')!);
      const status = range.getBoundingClientRect();
      const balance = row.querySelector('.user-list-balance')!.getBoundingClientRect();
      return status.right <= balance.left || status.bottom <= balance.top;
    });
    expect(statusFitsBeforeBalance).toBe(true);

    const listQuery = '?account_state=active&page=1&page_size=10';
    const list = await read<{ data: AdminUser[]; pagination: { total_pages: string } }>(
      context,
      origin,
      '/admin/api/users' + listQuery,
    );
    expect(BigInt(list.pagination.total_pages)).toBeGreaterThan(1n);
    const [first, second, untouched] = list.data.filter((item) => !item.is_admin);
    const unchanged = await read<AdminUser>(context, origin, '/admin/api/users/' + untouched.id);
    await page.goto(origin + '/users' + listQuery);
    const listName = page.getByRole('button', { name: first.username, exact: true });
    const listRow = page.getByRole('row').filter({ has: listName });
    await expect(listName).toHaveAttribute('title', first.username);
    await page.setViewportSize({ width: 390, height: 844 });
    const selectionTarget = listRow.getByRole('checkbox').locator('..');
    const selectPage = page.getByRole('checkbox', { name: limits.selectPageLimits, exact: true });
    await expect(selectPage).toBeVisible();
    await expect(listRow.getByRole('checkbox')).toHaveAccessibleDescription(
      new RegExp('^#' + first.id + ' '),
    );
    await selectPage.check();
    await expect(listRow.getByRole('checkbox')).toBeChecked();
    await selectPage.uncheck();
    await expect(listRow.getByRole('checkbox')).not.toBeChecked();
    await expect(selectionTarget).toBeVisible();
    const selectionBox = await selectionTarget.boundingBox();
    expect(selectionBox?.width).toBeGreaterThanOrEqual(40);
    expect(selectionBox?.height).toBeGreaterThanOrEqual(40);
    expect(
      await page
        .locator('.nb-table-wrap')
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    await visuals(page, info, 'user-list-mobile', listRow, [390]);
    await page
      .getByRole('checkbox', {
        name: limits.selectLimitUser.replace('{{user}}', first.username),
        exact: true,
      })
      .check();
    await page.getByRole('button', { name: common.common.next, exact: true }).click();
    await expect(page).toHaveURL(/page=2/);
    await page.getByRole('button', { name: common.common.previous, exact: true }).click();
    await expect(
      page.getByRole('checkbox', {
        name: limits.selectLimitUser.replace('{{user}}', first.username),
        exact: true,
      }),
    ).not.toBeChecked();
    for (const user of [first, second])
      await page
        .getByRole('checkbox', {
          name: limits.selectLimitUser.replace('{{user}}', user.username),
          exact: true,
        })
        .check();
    const batch = await fold(page, limits.batchLimits);
    await withEnlargedView(page, 320, 'text', async () => {
      const choices = batch.locator('.user-limit-batch-fields .nb-wrapping-select__label');
      await expect(choices).toHaveCount(5);
      await expectWholeWords(choices);
      await expectControlsInFrame(
        batch.locator('.user-limit-batch-fields select'),
        '.user-limit-batch-fields',
      );
      await expect(choices).toHaveText(Array(5).fill(limits.batchLimitKeep));
    });
    await batch
      .getByLabel(limits.batchLimitAction.replace('{{label}}', limits.lightRPMLimit), {
        exact: true,
      })
      .selectOption('set');
    await batch.getByLabel(limits.lightRPMLimit, { exact: true }).fill('45');
    await batch
      .getByLabel(limits.batchLimitAction.replace('{{label}}', limits.globalRPMLimit), {
        exact: true,
      })
      .selectOption('inherit');
    const writes: { path: string; body: Record<string, unknown> }[] = [];
    page.on('request', (request) => {
      if (
        request.method() === 'PATCH' &&
        new URL(request.url()).pathname.startsWith('/admin/api/users/')
      )
        writes.push({
          path: new URL(request.url()).pathname,
          body: request.postDataJSON() as Record<string, unknown>,
        });
    });
    await batch.getByRole('button', { name: limits.batchLimitApply, exact: true }).click();
    const confirmation = page.getByRole('alertdialog', { name: limits.batchLimitApply });
    await expect(confirmation.getByRole('listitem')).toHaveCount(2);
    await confirmation.getByRole('button', { name: limits.batchLimitApply, exact: true }).click();
    await expect(
      batch
        .getByRole('listitem')
        .filter({ hasText: new RegExp(' · ' + limits.batchLimitSaved + '$') }),
    ).toHaveCount(2);
    expect(writes.map((write) => write.path).sort()).toEqual(
      [first, second].map((user) => '/admin/api/users/' + user.id).sort(),
    );
    for (const write of writes) {
      expect(write.body).toMatchObject({ global_rpm_limit: null, light_rpm_limit: '45' });
      expect(Object.keys(write.body).sort()).toEqual(
        ['mode', 'expected_revision', 'global_rpm_limit', 'light_rpm_limit'].sort(),
      );
    }
    for (const user of [first, second])
      expect(await read<AdminUser>(context, origin, '/admin/api/users/' + user.id)).toMatchObject({
        global_rpm_limit: null,
        light_rpm_limit: '45',
        effective_light_rpm_limit: '45',
      });
    expect(await read<AdminUser>(context, origin, '/admin/api/users/' + untouched.id)).toEqual(
      unchanged,
    );
    const trainee = await session(browser, 5);
    try {
      const traineePage = await trainee.context.newPage();
      await traineePage.goto(
        trainee.origin + '/steward?tab=users&user=' + fixture().management.trainee_target_id,
      );
      await traineePage.getByRole('tab', { name: limits.tabLimits, exact: true }).click();
      await visuals(
        traineePage,
        info,
        'trainee-inference-limits',
        traineePage.getByLabel(limits.lightConcurrencyLimit, { exact: true }),
      );
    } finally {
      await trainee.context.close();
    }
  } finally {
    await context.close();
  }
});

test('another tab changing one limit requires a fresh review for that user only', async ({
  browser,
}) => {
  const { context, origin } = await session(browser, 'admin');
  try {
    const query = '?account_state=active&page=1&page_size=10';
    const base = '/admin/api/users';
    const list = await read<{ data: AdminUser[] }>(context, origin, base + query);
    const [a, b] = list.data.filter((u) => !u.is_admin);
    const path = base + '/' + b.id;
    const page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + '/users' + query);
    const select = (u: AdminUser) =>
      page.getByRole('checkbox', {
        name: limits.selectLimitUser.replace('{{user}}', u.username),
        exact: true,
      });
    await select(a).check();
    await select(b).check();
    const batch = await fold(page, limits.batchLimits);
    const apply = (parent: Locator) =>
      parent.getByRole('button', { name: limits.batchLimitApply, exact: true });
    await batch
      .getByLabel(limits.batchLimitAction.replace('{{label}}', limits.globalRPMLimit), {
        exact: true,
      })
      .selectOption('set');
    const field = batch.getByLabel(limits.globalRPMLimit, { exact: true });
    await field.fill('63');
    await apply(batch).click();
    const confirm = page.getByRole('alertdialog', { name: limits.batchLimitApply });
    await expect(confirm.getByRole('listitem')).toHaveCount(2);

    const other = await context.newPage();
    await other.goto(origin + '/users?user=' + b.id);
    await other.getByRole('tab', { name: limits.tabLimits, exact: true }).click();
    await other.getByLabel(limits.globalRPMLimit, { exact: true }).fill('65');
    await save(other, other.getByRole('button', { name: limits.saveProfile, exact: true }), path);
    const changed = await read<AdminUser>(context, origin, path);
    expect(changed.global_rpm_limit).toBe('65');

    const writes: { path: string; revision: string; key?: string }[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && new URL(r.url()).pathname.startsWith(base + '/')) {
        writes.push({
          path: new URL(r.url()).pathname,
          revision: r.postDataJSON().expected_revision,
          key: r.headers()['idempotency-key'],
        });
      }
    });
    const conflict = page.waitForResponse(
      (r) => new URL(r.url()).pathname === path && r.request().method() === 'PATCH',
    );
    await apply(confirm).click();
    expect((await conflict).status()).toBe(409);
    const report = batch.getByRole('list', { name: limits.batchResultList });
    await expect(
      report.getByRole('listitem').filter({ hasText: '#' + a.id + ' · ' + limits.batchLimitSaved }),
    ).toHaveCount(1);
    const rejected = report
      .getByRole('listitem')
      .filter({ hasText: '#' + b.id + ' · ' + limits.batchLimitFailed });
    await expect(rejected).toContainText('65');
    await expect(rejected).toContainText('63');
    await expect(batch.getByRole('button', { name: limits.batchLimitRetry })).toHaveCount(0);
    expect((await read<AdminUser>(context, origin, path)).global_rpm_limit).toBe('65');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);

    await batch.getByRole('button', { name: limits.batchLimitNew }).click();
    await expect(select(a)).not.toBeChecked();
    await expect(select(b)).toBeChecked();
    await expect(field).toHaveValue('63');
    await apply(batch).click();
    await expect(confirm.getByRole('listitem')).toHaveCount(1);
    await expect(confirm.getByRole('listitem')).toContainText(b.username);
    await save(page, apply(confirm), path);
    await expect(report.getByRole('listitem')).toContainText(
      '#' + b.id + ' · ' + limits.batchLimitSaved,
    );
    expect(writes.map((w) => w.path)).toEqual([base + '/' + a.id, path, path]);
    expect(writes.map((w) => w.revision)).toEqual([a.revision, b.revision, changed.revision]);
    expect(writes[2].key).toBeTruthy();
    expect(writes[2].key).not.toBe(writes[1].key);
    expect((await read<AdminUser>(context, origin, path)).global_rpm_limit).toBe('63');
  } finally {
    await context.close();
  }
});

test('level five sees read-only profile fields and edits lower-user limits within its hierarchy', async ({
  browser,
}, info) => {
  const { context, origin } = await session(browser, 5);
  try {
    const id = fixture().management.trainee_target_id;
    const path = '/api/steward/users/' + id;
    const before = await read<AdminUser>(context, origin, path);
    const page = await context.newPage();
    await page.goto(origin + '/steward?tab=users&user=' + id);
    await page.getByRole('tab', { name: limits.tabLimits, exact: true }).click();
    const endpointLimit = page.getByLabel(limits.endpointLimit, { exact: true });
    await expect(endpointLimit).toBeDisabled();
    await expect(page.getByLabel(limits.language, { exact: true })).toBeDisabled();
    const denied = await context.request.patch(origin + path, {
      headers: { Origin: origin, 'Idempotency-Key': randomUUID() },
      data: {
        mode: 'profile',
        expected_revision: before.revision,
        endpoint_limit: before.endpoint_limit === '123' ? '124' : '123',
      },
    });
    expect(denied.status()).toBe(403);
    expect((await denied.json()).error.code).toBe('steward_permission_denied');
    expect(await read<AdminUser>(context, origin, path)).toEqual(before);
    await expect(endpointLimit).toHaveValue(before.endpoint_limit ?? '');
    for (const [, label, value] of fields)
      await page.getByLabel(label, { exact: true }).fill(value);
    const response = await save(
      page,
      page.getByRole('button', { name: limits.saveProfile, exact: true }),
      path,
    );
    expect(Object.keys(response.request().postDataJSON()).sort()).toEqual(
      ['mode', 'expected_revision', ...fields.map(([key]) => key)].sort(),
    );
    const changed = await read<AdminUser>(context, origin, path);
    for (const [key, , value] of fields) expect(changed[key]).toBe(value);
    expect(changed.endpoint_limit).toBe(before.endpoint_limit);
    expect(changed.level).toEqual(before.level);
    await visuals(
      page,
      info,
      'trainee-inference-limits',
      page.getByLabel(limits.lightConcurrencyLimit, { exact: true }),
    );
    await page.getByLabel(limits.globalRPMLimit, { exact: true }).fill('');
    await save(page, page.getByRole('button', { name: limits.saveProfile, exact: true }), path);
    expect((await read<AdminUser>(context, origin, path)).global_rpm_limit).toBeNull();

    const higher = fixture().users.find((user) => user.level === 6)!;
    await page.goto(origin + '/steward?tab=users&user=' + higher.id);
    await page.getByRole('tab', { name: limits.tabLimits, exact: true }).click();
    await expect(page.getByRole('button', { name: limits.saveProfile, exact: true })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole('textbox', { name: limits.globalRPMLimit, exact: true }),
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
});

async function modality(
  scope: Page | Locator,
  title: string,
  kind: string,
  input: boolean,
  output: boolean,
  rates: Partial<TokenPrices>,
) {
  const panel = await fold(scope, title);
  await setControlChecked(panel.getByRole('switch', { name: prices.input, exact: true }), input);
  await setControlChecked(panel.getByRole('switch', { name: prices.output, exact: true }), output);
  const group = panel.getByRole('group', { name: kind, exact: true });
  await setControlChecked(group.getByRole('switch', { name: prices.configure, exact: true }), true);
  const labels = {
    uncached_input: prices.uncached_input,
    cache_write_input: prices.cache_write_input,
    cache_read_input: prices.cache_read_input,
    output: prices.outputRate,
  };
  for (const [key, value] of Object.entries(rates))
    await group.getByLabel(labels[key as keyof TokenPrices], { exact: true }).fill(value);
  return panel;
}
async function openModel(page: Page, origin: string, id: string) {
  await page.goto(origin + '/charity?charity_section=models&charity_model=' + id);
  const settingsTab = page.getByRole('tab', { name: 'Model settings & pricing', exact: true });
  if ((await settingsTab.getAttribute('aria-selected')) !== 'true') await settingsTab.click();
  await expect(page.getByLabel('Model', { exact: true })).toBeVisible();
}
async function saveModel(page: Page, id: string) {
  return save(
    page,
    page.getByRole('button', { name: workflow.saveTarget.replace('{{id}}', id), exact: true }),
    '/admin/api/charity-models/' + id,
  );
}

test('modality prices, long-context rewards, template application and search-unit prices survive actual saves', async ({
  browser,
}, info) => {
  const { context, origin } = await session(browser, 'admin');
  try {
    const model = await post<CharityModel>(context, origin, '/admin/api/charity-models', {
      provider: 'browser',
      model: 'modality-' + randomUUID().slice(0, 8),
      enabled: true,
      is_mainstream: false,
      model_types: ['rerank'],
      flatten_tool_calls: false,
      pricing: { mode: 'per_token', user_prices: zero, donor_rewards: zero },
      discount: { enabled: false, percent: 100, start_at: null, end_at: null },
    });
    const path = '/admin/api/charity-models/' + model.id;
    const page = await context.newPage();
    await openModel(page, origin, model.id);
    await modality(page, prices.user, prices.text, true, false, {
      uncached_input: '10.00',
      cache_write_input: '2.000',
      cache_read_input: '1.0',
    });
    await modality(page, prices.user, prices.image, true, false, {});
    const donor = await modality(page, prices.donor, prices.audio, false, true, { output: '3' });
    await expect(donor.getByLabel(prices.uncached_input, { exact: true })).toHaveCount(0);
    const long = await fold(page, operations.context.settings);
    await setControlChecked(
      long.getByRole('switch', { name: operations.context.long, exact: true }),
      true,
    );
    await long.getByLabel(operations.context.longThreshold, { exact: true }).fill('1000');
    await setControlChecked(
      long.getByRole('switch', { name: prices.longReward, exact: true }),
      true,
    );
    await long.getByLabel('Output donor reward', { exact: true }).fill('11.00');
    await modality(long, prices.longUser, prices.text, true, true, {
      uncached_input: '20',
      cache_write_input: '4',
      cache_read_input: '2',
      output: '30',
    });
    await setControlChecked(
      long.getByRole('switch', { name: prices.longDonorOverride, exact: true }),
      true,
    );
    const longDonor = await modality(long, prices.longDonor, prices.audio, false, true, {
      output: '13.000',
    });
    const audio = longDonor.getByRole('group', { name: prices.audio, exact: true });
    const useAudio = audio.getByRole('switch', { name: prices.configure, exact: true });
    await setControlChecked(useAudio, false);
    await expect(audio.getByLabel(prices.outputRate, { exact: true })).toHaveCount(0);
    await setControlChecked(useAudio, true);
    await expect(audio.getByLabel(prices.outputRate, { exact: true })).toHaveValue('13.000');
    for (const name of [prices.longDonorOverride, prices.longReward, operations.context.long]) {
      const control = long.getByRole('switch', { name, exact: true });
      await setControlChecked(control, false);
      await setControlChecked(control, true);
    }
    await expect(long.getByLabel('Output donor reward', { exact: true })).toHaveValue('11.00');
    await expect(longDonor.getByLabel(prices.outputRate, { exact: true })).toHaveValue('13.000');
    await expect(long.getByLabel(operations.context.longThreshold, { exact: true })).toHaveValue(
      '1000',
    );
    await saveModel(page, model.id);
    const saved = await read<CharityModel>(context, origin, path);
    expect(saved.pricing).toMatchObject({
      mode: 'per_token',
      user_modalities: {
        input_enabled: true,
        output_enabled: false,
        text: { ...zero, uncached_input: '10', cache_write_input: '2', cache_read_input: '1' },
      },
      donor_modalities: {
        input_enabled: false,
        output_enabled: true,
        audio: { ...zero, output: '3' },
      },
      long_context: {
        input_threshold: '1000',
        donor_rewards: { ...zero, output: '11' },
        user_modalities: {
          input_enabled: true,
          output_enabled: true,
          text: {
            uncached_input: '20',
            cache_write_input: '4',
            cache_read_input: '2',
            output: '30',
          },
        },
        donor_modalities: {
          input_enabled: false,
          output_enabled: true,
          audio: { ...zero, output: '13' },
        },
      },
    });
    expect(saved.pricing.user_modalities?.image).toEqual(zero);
    expect(saved.pricing.user_modalities?.video).toBeUndefined();
    await visuals(
      page,
      info,
      'long-context-modality-pricing',
      longDonor.getByLabel(prices.outputRate, { exact: true }),
    );
    await page.reload();
    const reloaded = await fold(page, prices.user);
    await expect(reloaded.getByRole('switch', { name: prices.input, exact: true })).toBeChecked();
    await expect(
      reloaded.getByRole('switch', { name: prices.output, exact: true }),
    ).not.toBeChecked();

    const template = await post<CharityPriceTemplate>(
      context,
      origin,
      '/admin/api/charity-price-templates',
      {
        name: 'Modality ' + randomUUID().slice(0, 8),
        description: 'Synthetic complete prices',
        enabled: true,
        pricing: saved.pricing,
        token_reserve_credits: saved.token_reserve_credits,
        discount: saved.discount,
        recurring_discount: saved.recurring_discount,
      },
    );
    await page.goto(origin + '/charity?charity_section=templates&price_template=' + template.id);
    const templateDonor = await fold(page, prices.donor);
    await templateDonor
      .getByRole('group', { name: prices.audio, exact: true })
      .getByLabel(prices.outputRate, { exact: true })
      .fill('4.5');
    const templateResponse = await save(
      page,
      page.getByRole('button', {
        name: common.common.templateManagement.save.replace('{{name}}', template.name),
        exact: true,
      }),
      '/admin/api/charity-price-templates/' + template.id,
      'PUT',
    );
    const updated = (await templateResponse.json()) as CharityPriceTemplate;
    await openModel(page, origin, model.id);
    await page.getByRole('button', { name: workflow.openPriceReference, exact: true }).click();
    await fold(page, workflow.templates);
    const tools = page.getByRole('region', { name: workflow.priceReferencePanel, exact: true });
    const templateSearch = tools.getByRole('searchbox', {
      name: workflow.searchTemplates,
      exact: true,
    });
    await expect(templateSearch).toHaveAccessibleDescription(workflow.templateSearch);
    await templateSearch.fill(updated.name);
    await templateSearch.press('Enter');
    await tools
      .getByRole('row')
      .filter({ hasText: updated.name })
      .getByRole('button', { name: workflow.viewPrice, exact: true })
      .click();
    await tools.getByRole('button', { name: workflow.fillTemplate, exact: true }).click();
    await page.getByRole('button', { name: workflow.returnPriceDraft, exact: true }).click();
    await saveModel(page, model.id);
    expect((await read<CharityModel>(context, origin, path)).pricing).toEqual(updated.pricing);

    await page.getByLabel('Pricing mode', { exact: true }).selectOption('per_search_unit');
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: workflow.changePriceModeConfirm, exact: true })
      .click();
    await page.getByLabel(prices.searchCharge, { exact: true }).fill('1.125');
    await page.getByLabel(prices.searchReward, { exact: true }).fill('0.250');
    await expect(page.getByRole('switch', { name: prices.input, exact: true })).toHaveCount(0);
    await expect(
      page.getByRole('switch', { name: operations.context.long, exact: true }),
    ).toHaveCount(0);
    await saveModel(page, model.id);
    expect((await read<CharityModel>(context, origin, path)).pricing).toEqual({
      mode: 'per_search_unit',
      user_price: '1.125',
      donor_reward: '0.25',
    });
    await page.reload();
    await expect(page.getByLabel(prices.searchCharge, { exact: true })).toHaveValue('1.125');
    await expect(page.getByLabel(prices.searchReward, { exact: true })).toHaveValue('0.25');
    await visuals(
      page,
      info,
      'search-unit-pricing',
      page.getByLabel(prices.searchCharge, { exact: true }),
    );
  } finally {
    await context.close();
  }
});

test('native Chat services retain storage policy and combined platform support alongside other services', async ({
  browser,
}, info) => {
  const { context, origin } = await session(browser, 1);
  const core = userEn.user.core;
  try {
    const page = await context.newPage();
    await page.goto(origin + '/endpoints?quickstart=1');
    const panel = servicePanel(page);
    await fillService(panel, {
      name: 'Native Chat connection',
      url: 'https://native-chat.example.test/v1',
      secret: 'synthetic-native-chat-secret',
    });
    await submitService(panel);
    const { endpoint, key } = await readService(page, 'Native Chat connection');
    expect(endpoint.configuration_type).toBe('openai-compatible');
    expect(endpoint.native_services.slice().sort()).toEqual(
      (await protocolServices(page, 'openai-compatible')).slice().sort(),
    );
    expect(endpoint.native_services).toEqual(
      expect.arrayContaining(['chat_completions', 'responses']),
    );
    expect(key.native_services.slice().sort()).toEqual(endpoint.native_services.slice().sort());
    expect(key.force_store_false).toBe(false);
    const keyLabel = key.note || key.display_head + '…' + key.display_tail;
    await page.goto(origin + '/endpoints/' + endpoint.id);
    await page
      .getByRole('button', { name: userEn.user.services.more + ' · ' + keyLabel, exact: true })
      .click();
    await save(
      page,
      page.getByRole('menuitem', { name: core['endpoints.storePolicyOn'], exact: true }),
      '/api/endpoints/' + endpoint.id + '/keys/' + key.id,
    );
    expect(
      (
        await read<{ data: { id: string; force_store_false: boolean }[] }>(
          context,
          origin,
          '/api/endpoints/' + endpoint.id + '/keys?page=1&page_size=20',
        )
      ).data.find((row) => row.id === key.id)?.force_store_false,
    ).toBe(true);
    await page.goto(origin + '/endpoints/' + endpoint.id);
    await page
      .getByRole('button', {
        name: userEn.user.services.more + ' · ' + keyLabel,
        exact: true,
      })
      .click();
    await save(
      page,
      page.getByRole('menuitem', { name: core['endpoints.storePolicyOff'], exact: true }),
      '/api/endpoints/' + endpoint.id + '/keys/' + key.id,
    );
    const keys = await read<{ data: { id: string; force_store_false: boolean }[] }>(
      context,
      origin,
      '/api/endpoints/' + endpoint.id + '/keys?page=1&page_size=20',
    );
    expect(keys.data.find((item) => item.id === key.id)?.force_store_false).toBe(false);

    await page.goto(origin + '/models');
    await page
      .locator('[data-component="page-header"]')
      .getByRole('button', { name: 'Create model', exact: true })
      .click();
    await page
      .getByRole('radio', { name: userEn.user.core['modelsCreate.customTab'], exact: true })
      .locator('xpath=ancestor::label[1]')
      .click();
    const editor = page.locator('form.model-editor');
    await editor.getByLabel('Prefix', { exact: true }).fill('browser');
    await editor
      .getByLabel('Model name', { exact: true })
      .fill('services-' + randomUUID().slice(0, 8));
    const choices = editor.getByRole('group', {
      name: common.common.modelTypes.title,
      exact: true,
    });
    await expect(
      choices.getByRole('checkbox', {
        name: common.common.modelTypes.chat_completions,
        exact: true,
      }),
    ).toHaveCount(1);
    await expect(
      choices.getByRole('checkbox', { name: common.common.modelTypes.responses, exact: true }),
    ).toHaveCount(1);
    for (const label of [
      common.common.modelTypes.chat_completions,
      common.common.modelTypes.responses,
      common.common.modelTypes.images_generations,
      common.common.modelTypes.images_edits,
      common.common.modelTypes.systemone,
    ]) {
      const more = choices.locator('details.model-types-field__more:not([open]) > summary');
      if (await more.count()) await more.click();
      await choices.getByRole('checkbox', { name: label, exact: true }).check();
    }
    await visuals(page, info, 'model-service-groups', choices);
    const saved = await save(
      page,
      editor.getByRole('button', { name: 'Save', exact: true }),
      '/api/models',
      'POST',
    );
    const model = (await saved.json()) as { id: string; model_types: string[] };
    expect(model.model_types).toEqual([
      'chat_completions',
      'images_generations',
      'responses',
      'images_edits',
      'systemone',
    ]);
    expect(
      (await read<{ model_types: string[] }>(context, origin, '/api/models/' + model.id))
        .model_types,
    ).toEqual(model.model_types);
  } finally {
    await context.close();
  }
});
