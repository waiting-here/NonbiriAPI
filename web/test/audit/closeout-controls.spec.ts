import { clickDisclosure, expectWholeWords, setControlChecked } from '../controls';
import { fillService, selectCustomService, submitService } from '../service-onboarding';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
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
import commonZh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };
import user from '../../src/user/i18n/en.json' with { type: 'json' };
import admin from '../../src/admin/i18n/en.json' with { type: 'json' };
import matching from '../../src/user/features/core/connections/matching-copy/en.json' with { type: 'json' };
import type { Endpoint, EndpointCreateOptions } from '../../src/user/features/core/types';
import type { AdminMainstreamChannel } from '../../src/admin/features/operations/channels';

type Cookie = { Name: string; Value: string };
interface Fixture {
  user_url: string;
  admin_url: string;
  admin_cookie: Cookie;
  users: { id: string; level: number; cookie: Cookie }[];
  management: { channel_id: string };
}
interface Configuration {
  revision: string;
  fixed_headers: { values: Record<string, { value?: unknown }> };
  body_defaults: { values: Record<string, { value?: unknown }> };
  body_forced: { values: Record<string, { value?: unknown }> };
}
type Edit = { action: string; value?: unknown; sensitive_paths?: string[] };
type AdaptationWrite = Record<
  'fixed_headers' | 'body_defaults' | 'body_forced',
  { values: Record<string, Edit> }
>;

const c = common.common.connections;
const native = common.common.modelTypes;
const editor = common.requestAdaptation.editor;
const service = common.requestAdaptation.service;
const channels = admin.admin.mainstreamChannels;

test.skip(process.env.NONBIRI_MANAGEMENT_BROWSER !== '1', 'Requires the management fixture.');

test('administrator artwork control persists and updates both public configurations', async ({
  browser,
}, info) => {
  const state = fixture();
  const manager = await session(browser, 'admin');
  const owner = await session(browser, 'owner');
  const key = 'artwork_r18_disabled';
  const publicValue = async (origin: string, path: string) =>
    (await api<Record<string, unknown>>(manager, origin, path))[key];
  const original = await publicValue(state.user_url, '/api/config');
  expect(original).toBe(true);
  try {
    const page = await manager.newPage();
    await page.goto(state.admin_url + '/settings?group=activities');
    const control = page.getByRole('switch', {
      name: 'Disable R-18 built-in artwork',
      exact: true,
    });
    await expect(control).toBeChecked();
    await capture(page, info, 'artwork-settings', control);
    for (const disabled of [false, true]) {
      await setControlChecked(control, disabled);
      const saved = responseFor(page, 'PATCH', '/admin/api/site-config');
      await page.getByRole('button', { name: admin.admin.settings.saveAll, exact: true }).click();
      expect((await saved).status()).toBe(200);
      expect(await publicValue(state.user_url, '/api/config')).toBe(disabled);
      expect(await publicValue(state.admin_url, '/admin/api/config')).toBe(disabled);
      await page.reload();
      await expect(control).toBeChecked({ checked: disabled });
    }
    const revision = (
      await api<{ revision: string }>(manager, state.admin_url, '/admin/api/site-config')
    ).revision;
    const denied = await owner.request.patch(state.admin_url + '/admin/api/site-config', {
      headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
      data: { expected_revision: revision, values: { [key]: false } },
    });
    expect([401, 403]).toContain(denied.status());
    expect(await publicValue(state.user_url, '/api/config')).toBe(true);
  } finally {
    if ((await publicValue(state.user_url, '/api/config')) !== original) {
      const current = await api<{ revision: string }>(
        manager,
        state.admin_url,
        '/admin/api/site-config',
      );
      await api(manager, state.admin_url, '/admin/api/site-config', 'PATCH', {
        expected_revision: current.revision,
        values: { [key]: original },
      });
    }
    await owner.close();
    await manager.close();
  }
});

test('administrator restores the built-in site name and sees both titles reflect a save', async ({
  browser,
}) => {
  const state = fixture();
  const manager = await session(browser, 'admin');
  type Snapshot = { revision: string; values: { site_name: string } };
  const read = () => api<Snapshot>(manager, state.admin_url, '/admin/api/site-config');
  const original = await read();
  try {
    const page = await manager.newPage();
    await page.goto(state.admin_url + '/settings?group=identity');
    const field = page.locator('#site-setting-site_name');
    const name = field.getByRole('textbox', { name: 'Site name', exact: true });
    const save = page.getByRole('button', { name: admin.admin.settings.saveAll, exact: true });
    await expect(name).toHaveValue(original.values.site_name);
    // 84 three-byte characters and one four-byte character fit exactly.
    const limit = '云'.repeat(84) + '𠮷';
    await name.fill(limit + 'x');
    await expect(name).toHaveValue(limit + 'x');
    await expect(save).toBeDisabled();
    const saveAndRead = async (next: string) => {
      const result = responseFor(page, 'PATCH', '/admin/api/site-config');
      await save.click();
      expect((await result).status()).toBe(200);
      expect((await read()).values.site_name).toBe(next);
      const branding = await api<{ site_name: string }>(
        manager,
        state.admin_url,
        '/admin/api/branding',
      );
      expect(branding.site_name).toBe(next);
      const display = next || common.app.name;
      await expect(page).toHaveTitle(new RegExp(display));
      const visitor = await manager.newPage();
      const loaded = responseFor(visitor, 'GET', '/api/config');
      await visitor.goto(state.user_url + '/');
      const config = await loaded;
      expect(config.status()).toBe(200);
      expect((await config.json()).site_name).toBe(next);
      await expect(visitor).toHaveTitle(new RegExp(display));
      await visitor.close();
    };
    await name.fill(limit);
    await saveAndRead(limit);
    await page.reload();
    await expect(name).toHaveValue(limit);
    await field
      .getByRole('button', { name: admin.admin.settings.restoreDefault, exact: true })
      .click();
    await expect(name).toHaveValue('');
    expect((await read()).values.site_name).toBe(limit);
    await saveAndRead('');
    await page.reload();
    await expect(name).toHaveValue('');
    await expect(page).toHaveTitle(new RegExp(common.app.name));
  } finally {
    const current = await read();
    if (current.values.site_name !== original.values.site_name) {
      await api(manager, state.admin_url, '/admin/api/site-config', 'PATCH', {
        expected_revision: current.revision,
        values: { site_name: original.values.site_name },
      });
    }
    await manager.close();
  }
});

test('administrator selects a smaller group of large documents without losing the others', async ({
  browser,
}) => {
  const { admin_url: origin } = fixture();
  const manager = await session(browser, 'admin');
  const path = '/admin/api/site-config';
  const read = () =>
    api<{ revision: string; values: Record<string, string> }>(manager, origin, path);
  const keys = [
    'legal_privacy_override_en',
    'legal_privacy_override_zh',
    'legal_terms_override_en',
    'legal_terms_override_zh',
  ] as const;
  const last = keys[3];
  const original = await read();
  const copy = admin.admin.settings;
  const docs = Object.fromEntries(keys.map((key, i) => [key, String(i).repeat(65536)]));
  try {
    const page = await manager.newPage();
    const requests: string[][] = [];
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && new URL(request.url()).pathname === path)
        requests.push(Object.keys(request.postDataJSON().values).sort());
    });
    const button = (scope: Page | Locator, name: string) =>
      scope.getByRole('button', { name, exact: true });
    const editor = (key: string) => page.locator('#site-setting-' + key + ' textarea');
    await page.goto(origin + '/settings?group=legal');
    await page.getByRole('searchbox', { name: copy.searchHelp, exact: true }).fill('legal_');
    for (const key of keys) await editor(key).fill(docs[key]!);
    await button(page, copy.batchChoose).click();
    const dialog = page.getByRole('alertdialog');
    await expect(button(dialog, copy.batchReview)).toBeDisabled();
    await dialog.getByRole('checkbox', { name: 'Terms override (Chinese)', exact: true }).uncheck();
    await button(dialog, copy.batchReview).click();
    await expect(dialog.getByText('Terms override (Chinese)', { exact: true })).toHaveCount(0);
    await expect(dialog.getByText('Terms override (English)', { exact: true })).toBeVisible();
    expect(requests).toEqual([]);
    const submit = async (label: string) => {
      const pending = responseFor(page, 'PATCH', path);
      await button(dialog, label).click();
      expect((await pending).status()).toBe(200);
      await expect(dialog).toHaveCount(0);
      return read();
    };
    const first = await submit(copy.batchSave);
    expect(requests).toEqual([keys.slice(0, 3).sort()]);
    expect(BigInt(first.revision)).toBe(BigInt(original.revision) + 1n);
    for (const key of keys)
      expect(first.values[key] === (key === last ? original.values[key] : docs[key])).toBe(true);
    await expect(editor(last)).toHaveValue(docs[last]!);
    await button(page, copy.saveAll).click();
    const second = await submit(copy.saveAll);
    expect(requests).toEqual([keys.slice(0, 3).sort(), [last]]);
    expect(BigInt(second.revision)).toBe(BigInt(first.revision) + 1n);
    for (const key of keys) expect(second.values[key] === docs[key]).toBe(true);
    await page.reload();
    await expect(page.locator('#site-setting-legal_privacy_override_en textarea')).toHaveValue(
      docs[keys[0]]!,
    );
  } finally {
    const latest = await read();
    if (keys.some((key) => latest.values[key] !== original.values[key]))
      await api(manager, origin, path, 'PATCH', {
        expected_revision: latest.revision,
        values: Object.fromEntries(keys.map((key) => [key, original.values[key]])),
      });
    await manager.close();
  }
});

async function withConcurrentSettings(
  browser: Browser,
  check: (props: {
    first: Page;
    second: Page;
    read: () => Promise<{ revision: string; values: Record<string, number> }>;
    keys: readonly [string, string];
    row: (page: Page, index: number) => Locator;
    save: (page: Page) => Locator;
  }) => Promise<void>,
) {
  const { admin_url: origin } = fixture();
  const manager = await session(browser, 'admin');
  const path = '/admin/api/site-config';
  const read = () =>
    api<{ revision: string; values: Record<string, number> }>(manager, origin, path);
  const keys = ['default_light_concurrency_per_user', 'default_concurrency_per_user'] as const;
  const row = (page: Page, index: number) => page.locator('#site-setting-' + keys[index]);
  const save = (page: Page) =>
    page.getByRole('button', { name: admin.admin.settings.saveAll, exact: true });
  const original = await read();
  try {
    const first = await manager.newPage(),
      second = await manager.newPage();
    for (const page of [first, second]) {
      await page.goto(origin + '/settings?group=limits');
      await expect(row(page, 0).getByRole('spinbutton')).toHaveValue(
        String(original.values[keys[0]]),
      );
    }
    await check({ first, second, read, keys, row, save });
  } finally {
    const current = await read();
    if (keys.some((key) => current.values[key] !== original.values[key]))
      await api(manager, origin, path, 'PATCH', {
        expected_revision: current.revision,
        values: Object.fromEntries(keys.map((key) => [key, original.values[key]])),
      });
    await manager.close();
  }
}

test('administrator compares conflicting changes across tabs before saving individual choices', async ({
  browser,
}) => {
  await withConcurrentSettings(browser, async ({ first, second, read, keys, row, save }) => {
    const path = '/admin/api/site-config';
    const writes: unknown[] = [];
    const draftLight = row(first, 0),
      draftHeavy = row(first, 1);
    await draftLight.getByRole('spinbutton').fill('17');
    await draftHeavy.getByRole('spinbutton').fill('9');
    await row(second, 0).getByRole('spinbutton').fill('21');
    await row(second, 1).getByRole('spinbutton').fill('7');
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await first.route('**' + path, async (route) => {
      if (route.request().method() === 'PATCH') {
        writes.push(route.request().postDataJSON());
        await held;
      }
      await route.continue();
    });
    const delayed = responseFor(first, 'PATCH', path);
    try {
      await save(first).click();
      await expect.poll(() => writes.length).toBe(1);
      const accepted = responseFor(second, 'PATCH', path);
      await save(second).click();
      expect((await accepted).status()).toBe(200);
    } finally {
      release();
    }
    expect((await delayed).status()).toBe(409);
    const current = await read();
    expect(keys.map((k) => current.values[k])).toEqual([21, 7]);
    await expect(draftLight.getByRole('spinbutton')).toHaveValue('17');
    await expect(draftHeavy.getByRole('spinbutton')).toHaveValue('9');
    await expect(save(first)).toBeDisabled();
    await first
      .getByRole('searchbox', { name: admin.admin.settings.searchHelp, exact: true })
      .fill('no-matches-in-this-group');
    await expect(draftLight).toHaveCount(0);
    await first
      .getByRole('button', { name: /Limits.+Default light concurrency per user/ })
      .click({ timeout: 4000 });
    await expect(draftLight.getByRole('spinbutton')).toBeFocused();
    await expect(draftLight.getByText('21', { exact: true })).toBeVisible();
    await draftLight.getByRole('button', { name: 'Use saved value' }).click();
    await expect(draftLight.getByRole('spinbutton')).toHaveValue('21');
    await expect(save(first)).toBeDisabled();
    await draftHeavy.getByRole('button', { name: 'Keep my edit' }).click();
    await expect(draftHeavy.getByRole('spinbutton')).toHaveValue('9');
    await expect(save(first)).toBeEnabled();
    expect((await read()).revision).toBe(current.revision);
    expect(writes).toHaveLength(1);
    const saved = responseFor(first, 'PATCH', path);
    await save(first).click();
    expect((await saved).status()).toBe(200);
    expect(writes[1]).toEqual({ expected_revision: current.revision, values: { [keys[1]]: 9 } });
    const after = await read();
    expect(keys.map((k) => after.values[k])).toEqual([21, 9]);
    await first.reload();
    await expect(row(first, 1).getByRole('spinbutton')).toHaveValue('9');
  });
});

test('administrator checks a missing settings reply without repeating its change', async ({
  browser,
}) => {
  await withConcurrentSettings(browser, async ({ first, second, read, keys, row, save }) => {
    const path = '/admin/api/site-config';
    const initial = await read();
    const field = row(first, 0).getByRole('spinbutton');
    await field.fill('24');
    let original = '',
      identity = '',
      writes = 0,
      same = false;
    await first.route('**' + path, async (route) => {
      const req = route.request();
      if (req.method() !== 'PATCH') return route.continue();
      writes++;
      const key = req.headers()['idempotency-key'];
      if (writes === 1) {
        original = req.postData() ?? '';
        identity = key;
        const committed = await route.fetch();
        expect(committed.status()).toBe(200);
        return route.fulfill({
          status: 503,
          json: { error: { code: 'service_unavailable', message: 'Missing reply' } },
        });
      }
      same = Boolean(identity) && key === identity && original === req.postData();
      return route.continue();
    });
    await first.setViewportSize({ width: 320, height: 844 });
    await first.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
      document.documentElement.style.zoom = '2';
    });
    await save(first).press('Enter');
    const retry = first.getByRole('button', { name: 'Retry original save' });
    await expect(retry).toBeVisible({ timeout: 5000 });
    const alert = first.getByRole('alert').filter({ has: retry });
    await expect(alert).toBeFocused();
    await expect(alert).toHaveCSS('position', 'static');
    expect(await alert.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await first.keyboard.press('Tab');
    await expect(retry).toBeFocused();
    await expect(retry).toBeInViewport({ ratio: 0.95 });
    await expectWholeWords(retry);
    await expect(field).toBeDisabled();
    expect((await read()).values[keys[0]]).toBe(24);
    expect(writes).toBe(1);
    // Change the same value after the first write but before its replay.
    await second.reload();
    await expect(row(second, 0).getByRole('spinbutton')).toHaveValue('24');
    await row(second, 0).getByRole('spinbutton').fill('25');
    const newer = responseFor(second, 'PATCH', path);
    await save(second).click();
    expect((await newer).status()).toBe(200);
    const latest = await read();
    expect(BigInt(latest.revision)).toBe(BigInt(initial.revision) + 2n);
    const replay = responseFor(first, 'PATCH', path);
    await retry.click();
    expect((await replay).status()).toBe(200);
    await expect(field).toBeEnabled();
    await expect(field).toHaveValue('25');
    await expect(retry).toHaveCount(0);
    const confirmation = first.getByRole('status').filter({ hasText: /including later changes/ });
    await expect(confirmation).toBeFocused();
    await expect
      .poll(() => confirmation.evaluate((node) => node.getBoundingClientRect().top))
      .toBeGreaterThanOrEqual(-1);
    expect(writes).toBe(2);
    expect(same).toBe(true);
    const final = await read();
    expect(final.revision).toBe(latest.revision);
    expect(final.values[keys[0]]).toBe(25);
  });
});

test('administrator edits separate light and heavy concurrency defaults', async ({
  browser,
}, info) => {
  const state = fixture();
  const manager = await session(browser, 'admin');
  type Snapshot = { revision: string; values: Record<string, number> };
  const read = () => api<Snapshot>(manager, state.admin_url, '/admin/api/site-config');
  const keys = ['default_light_concurrency_per_user', 'default_concurrency_per_user'] as const;
  const original = await read();
  try {
    expect(keys.map((key) => original.values[key])).toEqual([15, 5]);
    const page = await manager.newPage();
    await page.goto(state.admin_url + '/settings?group=limits');
    const light = page.getByRole('spinbutton', {
      name: 'Default light concurrency per user',
      exact: true,
    });
    const heavy = page.getByRole('spinbutton', {
      name: 'Default heavy concurrency per user',
      exact: true,
    });
    await expect(light).toHaveValue(String(original.values[keys[0]]));
    await expect(heavy).toHaveValue(String(original.values[keys[1]]));
    await light.fill('19');
    await heavy.fill('7');
    const saved = responseFor(page, 'PATCH', '/admin/api/site-config');
    await page.getByRole('button', { name: admin.admin.settings.saveAll, exact: true }).click();
    expect((await saved).status()).toBe(200);
    const current = await read();
    expect(keys.map((key) => current.values[key])).toEqual([19, 7]);
    await page.reload();
    await expect(light).toHaveValue('19');
    await expect(heavy).toHaveValue('7');
    await capture(page, info, 'concurrency-defaults', light);
  } finally {
    const current = await read();
    if (keys.some((key) => current.values[key] !== original.values[key])) {
      await api(manager, state.admin_url, '/admin/api/site-config', 'PATCH', {
        expected_revision: current.revision,
        values: Object.fromEntries(keys.map((key) => [key, original.values[key]])),
      });
    }
    await manager.close();
  }
});

test('administrator configures non-streaming JSON keepalives', async ({ browser }, info) => {
  const state = fixture();
  const manager = await session(browser, 'admin');
  type Snapshot = { revision: string; values: Record<string, boolean | number> };
  const read = () => api<Snapshot>(manager, state.admin_url, '/admin/api/site-config');
  const keys = ['non_stream_keepalive_enabled', 'non_stream_keepalive_interval_seconds'] as const;
  const original = await read();
  try {
    expect(keys.map((key) => original.values[key])).toEqual([false, 60]);
    const page = await manager.newPage();
    await page.goto(state.admin_url + '/settings?group=connector');
    const enabled = page.getByRole('switch', {
      name: 'Keep non-streaming JSON requests alive',
      exact: true,
    });
    const interval = page.getByRole('spinbutton', {
      name: 'Non-streaming keepalive interval',
      exact: true,
    });
    await expect(enabled).not.toBeChecked();
    await expect(interval).toHaveValue('60');
    await expect(interval).toHaveAttribute('min', '5');
    await expect(interval).toHaveAttribute('max', '120');
    await setControlChecked(enabled, true);
    await interval.fill('45');
    const saved = responseFor(page, 'PATCH', '/admin/api/site-config');
    await page.getByRole('button', { name: admin.admin.settings.saveAll, exact: true }).click();
    expect((await saved).status()).toBe(200);
    const current = await read();
    expect(keys.map((key) => current.values[key])).toEqual([true, 45]);
    await page.reload();
    await expect(enabled).toBeChecked();
    await expect(interval).toHaveValue('45');
    await capture(page, info, 'json-keepalive-settings', enabled);
  } finally {
    const current = await read();
    if (keys.some((key) => current.values[key] !== original.values[key])) {
      await api(manager, state.admin_url, '/admin/api/site-config', 'PATCH', {
        expected_revision: current.revision,
        values: Object.fromEntries(keys.map((key) => [key, original.values[key]])),
      });
    }
    await manager.close();
  }
});

function fixture(): Fixture {
  return JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
}

async function session(browser: Browser, role: 'owner' | 'admin' | 5, language = 'en') {
  const state = fixture();
  const origin = role === 'admin' ? state.admin_url : state.user_url;
  // The second ordinary user is separate from existing management journeys.
  const identity = role === 'owner' ? state.users[1] : state.users.find((u) => u.level === role);
  const cookie = role === 'admin' ? state.admin_cookie : identity!.cookie;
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
  await context.addInitScript((lang) => {
    localStorage.setItem('nb.lang', lang);
    localStorage.setItem('nb.theme', 'light');
  }, language);
  return context;
}

async function api<T>(
  context: BrowserContext,
  origin: string,
  path: string,
  method = 'GET',
  data?: unknown,
  status = method === 'POST' ? 201 : 200,
): Promise<T> {
  const response = await context.request.fetch(origin + path, {
    method,
    headers: { Origin: origin, ...(method === 'GET' ? {} : { 'Idempotency-Key': randomUUID() }) },
    data,
  });
  expect(response.status(), method + ' ' + path).toBe(status);
  return response.json() as Promise<T>;
}

function responseFor(page: Page, method: string, path: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === method && new URL(response.url()).pathname === path,
  );
}

async function openAdaptation(page: Page) {
  const fold = page
    .locator('details')
    .filter({ has: page.getByText(user.user.services.adaptation, { exact: true }) });
  if ((await fold.getAttribute('open')) === null) await fold.locator('summary').click();
  await expect(fold.getByRole('button', { name: service.save, exact: true })).toBeEnabled();
  return fold;
}

async function capture(page: Page, info: TestInfo, name: string, focus: Locator) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await focus.scrollIntoViewIfNeeded();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        .toBe(true);
      const file = name + '-' + theme + '-' + width + '.png';
      const path = process.env.NONBIRI_VISUAL_DIR
        ? resolve(process.env.NONBIRI_VISUAL_DIR, file)
        : resolve(dirname(process.env.NONBIRI_AUDIT_BROWSER_STATE!), 'closeout-controls', file);
      mkdirSync(dirname(path), { recursive: true });
      await page.screenshot({ path });
      await info.attach(file, { path, contentType: 'image/png' });
    }
  }
}

function expectPrivateEqual(actual: unknown, expected: unknown) {
  expect(isDeepStrictEqual(actual, expected)).toBe(true);
}

function expectNoMarkers(value: unknown, markers: string[]) {
  expect(markers.some((marker) => JSON.stringify(value).includes(marker))).toBe(false);
}

async function noPersistentSecrets(page: Page, markers: string[]) {
  const result = await page.evaluate(async (values) => {
    const stored = JSON.stringify({
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage),
      url: location.href,
      history: history.state,
    });
    return {
      leaked: values.some((value) => stored.includes(value)),
      databases: (await indexedDB.databases()).length,
      caches: (await caches.keys()).length,
      serviceWorkers: (await navigator.serviceWorker.getRegistrations()).length,
    };
  }, markers);
  expect(result).toEqual({ leaked: false, databases: 0, caches: 0, serviceWorkers: 0 });
  // Authenticated harness sessions legitimately retain their own HttpOnly cookie.
  expectNoMarkers(await page.context().cookies(), markers);
}

async function baseURL(context: BrowserContext) {
  const state = fixture();
  const options = await api<EndpointCreateOptions>(
    context,
    state.user_url,
    '/api/endpoint-create-options',
  );
  const seed = options.mainstream_channels.find(
    (channel) => channel.id === state.management.channel_id,
  )!;
  return seed.entries![0].base_url;
}

test('personal rewriting reads ordinary values and preserves protected keep and replace edits', async ({
  browser,
}, info) => {
  const state = fixture();
  const owner = await session(browser, 'owner');
  try {
    const connection = await api<{ id: string }>(
      owner,
      state.user_url,
      '/api/connections',
      'POST',
      {
        name: 'Readable rewriting ' + randomUUID().slice(0, 8),
      },
    );
    const endpoint = await api<Endpoint>(owner, state.user_url, '/api/endpoints', 'POST', {
      connection_id: connection.id,
      source: 'custom',
      connector_type: 'openai-compatible',
      base_url: await baseURL(owner),
      note: 'Readable rewriting',
      enabled: true,
      native_services: ['chat_completions'],
    });
    const path = '/api/endpoints/' + endpoint.id + '/request-adaptation';
    const header = 'synthetic-header-' + randomUUID();
    const token = 'synthetic-token-' + randomUUID();
    const replacement = 'synthetic-replacement-' + randomUUID();
    const markers = [header, token, replacement];
    const page = await owner.newPage();
    await page.goto(state.user_url + '/endpoints/' + endpoint.id);
    let fold = await openAdaptation(page);
    const headers = () => fold.getByRole('group', { name: service.fixedHeaders, exact: true });
    const defaults = () => fold.getByRole('group', { name: service.bodyDefaults, exact: true });
    const forced = () => fold.getByRole('group', { name: service.bodyForced, exact: true });
    const save = async () => {
      const written = responseFor(page, 'PUT', path);
      const refreshed = responseFor(page, 'GET', path);
      await fold.getByRole('button', { name: service.save, exact: true }).click();
      const response = await written;
      expect(response.status()).toBe(200);
      expectNoMarkers(await response.json(), markers);
      const read = await refreshed;
      expect(read.status()).toBe(200);
      await expect(fold.getByRole('button', { name: service.save, exact: true })).toBeEnabled();
      return {
        input: response.request().postDataJSON() as AdaptationWrite,
        view: (await read.json()) as Configuration,
      };
    };
    for (const [group, name, value] of [
      [headers(), 'X-Token', header],
      [defaults(), '/temperature', '0.25'],
      [forced(), '/vendor', JSON.stringify({ token, mode: 'high' })],
    ] as const) {
      await group.getByRole('button', { name: editor.add, exact: true }).click();
      await group.getByLabel(editor.name, { exact: true }).fill(name);
      await group.getByLabel(editor.value, { exact: true }).fill(value);
    }
    const first = await save();
    expect(first.view.fixed_headers.values['X-Token'].value === header).toBe(true);
    expect(first.view.body_defaults.values['/temperature'].value).toBe(0.25);
    expectPrivateEqual(first.view.body_forced.values['/vendor'].value, { token, mode: 'high' });
    const refresh = responseFor(page, 'GET', path);
    await fold.getByRole('button', { name: editor.refresh, exact: true }).click();
    expect((await refresh).status()).toBe(200);
    await page.reload();
    fold = await openAdaptation(page);
    await expect
      .poll(
        async () =>
          (await headers().getByLabel(editor.value, { exact: true }).inputValue()) === header,
      )
      .toBe(true);
    await expect(defaults().getByLabel(editor.value, { exact: true })).toHaveValue('0.25');
    await expect
      .poll(async () =>
        (await forced().getByLabel(editor.value, { exact: true }).inputValue()).includes(token),
      )
      .toBe(true);
    await noPersistentSecrets(page, markers);

    await headers()
      .getByLabel(editor.protection + ': X-Token', { exact: true })
      .selectOption('whole');
    await forced()
      .getByLabel(editor.protection + ': /vendor', { exact: true })
      .selectOption('leaves');
    await forced().getByLabel(editor.protectedPaths, { exact: true }).fill('/token');
    const protectedSave = await save();
    expectPrivateEqual(protectedSave.input.fixed_headers.values['X-Token'], {
      action: 'keep',
      sensitive_paths: [''],
    });
    expectPrivateEqual(protectedSave.input.body_forced.values['/vendor'], {
      action: 'keep',
      sensitive_paths: ['/token'],
    });
    expect(Object.hasOwn(protectedSave.view.fixed_headers.values['X-Token'], 'value')).toBe(false);
    expect(Object.hasOwn(protectedSave.view.body_forced.values['/vendor'], 'value')).toBe(false);
    expect(protectedSave.view.body_defaults.values['/temperature'].value).toBe(0.25);
    expectNoMarkers(protectedSave.view, markers);
    await page.reload();
    fold = await openAdaptation(page);
    await expect(headers().getByText(editor.masked, { exact: true })).toBeVisible();
    await expect(forced().getByText(editor.masked, { exact: true })).toBeVisible();
    await expect(headers().getByLabel(editor.value, { exact: true })).toHaveCount(0);
    await expect(forced().getByLabel(editor.value, { exact: true })).toHaveCount(0);
    expectNoMarkers(await page.locator('body').innerText(), markers);
    await capture(page, info, 'protected-rewriting', headers());
    await headers().getByLabel(editor.action, { exact: true }).selectOption('replace');
    await headers().getByLabel(editor.value, { exact: true }).fill(replacement);
    const changed = await save();
    expect(changed.input.fixed_headers.values['X-Token'].action).toBe('replace');
    expect(changed.input.fixed_headers.values['X-Token'].value === replacement).toBe(true);
    expectPrivateEqual(changed.input.body_forced.values['/vendor'], { action: 'keep' });
    expectNoMarkers(changed.view, markers);

    // Disabling protection with keep proves the hidden saved values were retained.
    await headers()
      .getByLabel(editor.protection + ': X-Token', { exact: true })
      .selectOption('off');
    await forced()
      .getByLabel(editor.protection + ': /vendor', { exact: true })
      .selectOption('off');
    const revealed = await save();
    expectPrivateEqual(revealed.input.fixed_headers.values['X-Token'], {
      action: 'keep',
      sensitive_paths: [],
    });
    expect(revealed.view.fixed_headers.values['X-Token'].value === replacement).toBe(true);
    expectPrivateEqual(revealed.view.body_forced.values['/vendor'].value, { token, mode: 'high' });
    expect(revealed.view.body_defaults.values['/temperature'].value).toBe(0.25);
    await noPersistentSecrets(page, markers);
  } finally {
    await owner.close();
  }
});

test('Chinese management confirmation revokes only the selected site key and respects steward levels', async ({
  browser,
}, info) => {
  const state = fixture();
  const target = state.users[1].id;
  const owner = await session(browser, 'owner');
  const manager = await session(browser, 'admin', 'zh');
  const steward = await session(browser, 5);
  const userPath = '/admin/api/users/' + target;
  const keyPath = userPath + '/caller-key';
  const copy = commonZh.management.users;
  let restoreLevel: number | null | undefined;
  const setLevel = async (level: number | null) => {
    const current = await api<{ revision: string }>(manager, state.admin_url, userPath);
    await api(manager, state.admin_url, userPath, 'PATCH', {
      mode: 'profile',
      expected_revision: current.revision,
      level,
    });
  };
  try {
    const original = await api<{ level: { manual: number | null } }>(
      manager,
      state.admin_url,
      userPath,
    );
    const currentKey = await owner.request.get(state.user_url + '/api/caller-key');
    expect(currentKey.status()).toBe(200);
    const generation = currentKey.headers()['x-nonbiri-callerkey-generation'];
    expect(generation).toMatch(/^\d+$/);
    const issued = await api<{ secret: string; metadata: { generation: string } }>(
      owner,
      state.user_url,
      '/api/caller-key/regenerate',
      'POST',
      { expected_generation: generation },
      200,
    );
    const call = () =>
      owner.request.get(state.user_url + '/v1/models', {
        headers: { Authorization: 'Bearer ' + issued.secret },
      });
    expect((await call()).status()).toBe(200);

    restoreLevel = original.level.manual;
    await setLevel(5);
    const trainee = await steward.newPage();
    for (const id of [target, state.users.find((entry) => entry.level === 6)!.id]) {
      const metadataRequests: string[] = [];
      const observe = (request: import('@playwright/test').Request) => {
        if (new URL(request.url()).pathname === '/api/steward/users/' + id + '/caller-key')
          metadataRequests.push(request.method());
      };
      trainee.on('request', observe);
      await trainee.goto(state.user_url + '/steward?tab=users&user=' + id);
      await expect(
        trainee.getByRole('tab', { name: common.management.users.tabOverview, exact: true }),
      ).toBeVisible();
      await expect(
        trainee.getByRole('heading', { name: common.management.users.callerKeyTitle, exact: true }),
      ).toHaveCount(0);
      await expect(
        trainee.getByRole('button', { name: common.management.users.callerKeyRevoke, exact: true }),
      ).toHaveCount(0);
      expect(metadataRequests).toEqual([]);
      trainee.off('request', observe);
    }
    await setLevel(restoreLevel);
    restoreLevel = undefined;
    await trainee.goto(state.user_url + '/steward?tab=users&user=' + target);
    await expect(
      trainee.getByRole('button', { name: common.management.users.callerKeyRevoke, exact: true }),
    ).toBeEnabled();

    const page = await manager.newPage();
    const metadataRead = responseFor(page, 'GET', keyPath);
    let revocations = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === keyPath + '/revoke')
        revocations++;
    });
    await page.goto(state.admin_url + '/users?user=' + target);
    const metadataResponse = await metadataRead;
    expect(metadataResponse.status()).toBe(200);
    const metadata = (await metadataResponse.json()) as { generation: string; active: boolean };
    expect(Object.keys(metadata).sort()).toEqual([
      'active',
      'created_at',
      'generation',
      'updated_at',
      'user_id',
    ]);
    expect(metadata.active).toBe(true);
    expect(metadata.generation).toBe(issued.metadata.generation);
    expectNoMarkers(metadata, [issued.secret]);
    await expect(page.getByText(copy.callerKeyActive, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: copy.callerKeyRevoke, exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: copy.callerKeyConfirmTitle, exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: commonZh.common.cancel, exact: true }).click();
    await expect(dialog).toBeHidden();
    expect((await api<{ active: boolean }>(manager, state.admin_url, keyPath)).active).toBe(true);
    expect(revocations).toBe(0);
    expect((await call()).status()).toBe(200);
    await page.getByRole('button', { name: copy.callerKeyRevoke, exact: true }).click();
    await capture(page, info, 'caller-key-confirm-zh', dialog);
    const revoked = responseFor(page, 'POST', keyPath + '/revoke');
    await dialog.getByRole('button', { name: copy.callerKeyRevoke, exact: true }).click();
    const response = await revoked;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toEqual({
      expected_generation: issued.metadata.generation,
    });
    expectPrivateEqual(await response.json(), {
      generation: String(BigInt(issued.metadata.generation) + 1n),
      revoked: true,
    });
    await expect(page.getByText(copy.callerKeyRevoked, { exact: true })).toBeVisible();
    await expect(page.getByText(copy.callerKeyEmpty, { exact: true })).toBeVisible();
    expect(revocations).toBe(1);
    expect((await call()).status()).toBe(401);
    // The same authenticated context still reads the account's own key metadata.
    expect(await api(owner, state.user_url, '/api/caller-key')).toBeNull();
    expectNoMarkers(await page.locator('body').innerText(), [issued.secret]);
    await noPersistentSecrets(page, [issued.secret]);
  } finally {
    try {
      if (restoreLevel !== undefined) await setLevel(restoreLevel);
    } finally {
      await owner.close();
      await steward.close();
      await manager.close();
    }
  }
});

test('matching presets remain suggestions until an entry is explicitly selected', async ({
  browser,
}, info) => {
  const state = fixture();
  const owner = await session(browser, 'owner');
  const manager = await session(browser, 'admin');
  try {
    const suffix = randomUUID().slice(0, 8);
    const address = (await baseURL(owner)).replace(/\/$/, '') + '/matching-' + suffix;
    const presets: AdminMainstreamChannel[] = [];
    const adminPage = await manager.newPage();
    const options = await api<EndpointCreateOptions>(
      owner,
      state.user_url,
      '/api/endpoint-create-options',
    );
    const services = options.native_service_options!.find(
      (option) => option.connector_type === 'openai-compatible',
    )!.native_services;
    expect(services.length).toBeGreaterThan(0);
    for (const index of [0, 1]) {
      await adminPage.goto(state.admin_url + '/mainstream-channels');
      await adminPage.getByRole('button', { name: channels.actions.new, exact: true }).click();
      const form = adminPage.locator('form').filter({
        has: adminPage.getByLabel(channels.form.name, { exact: true }),
      });
      await form
        .getByLabel(channels.form.name, { exact: true })
        .fill('Matching preset ' + suffix + ' ' + index);
      await form.getByRole('button', { name: c.addEntry, exact: true }).click();
      const group = form
        .locator('details')
        .filter({ has: adminPage.getByLabel(c.entryURL, { exact: true }) });
      await group.getByLabel(c.name, { exact: true }).fill('Matching entry ' + index);
      await clickDisclosure(group.getByText(c.protocolSettings, { exact: true }));
      await group
        .getByLabel(c.protocol, { exact: true })
        .selectOption({ label: channels.connector.openaiCompatible });
      await group.getByLabel(c.entryURL, { exact: true }).fill(address);
      const saved = responseFor(adminPage, 'POST', '/admin/api/mainstream-channels');
      await form.getByRole('button', { name: channels.actions.create, exact: true }).click();
      const response = await saved;
      expect(response.status()).toBe(201);
      presets.push((await response.json()) as AdminMainstreamChannel);
    }
    const connection = await api<{ id: string }>(
      owner,
      state.user_url,
      '/api/connections',
      'POST',
      {
        name: 'Preset choices ' + suffix,
      },
    );
    const donations = () =>
      api<{ data: { id: string; status: string }[] }>(
        owner,
        state.user_url,
        '/api/donations?view=current&page=1&page_size=20',
      );
    const beforeDonations = await donations();
    const page = await owner.newPage();
    const writes: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      // Loading the page also saves the foreground language, independently of the draft.
      if (request.method() === 'PUT' && path === '/api/me/foreground-language') return;
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()))
        writes.push(request.method() + ' ' + path);
    });
    const url =
      state.user_url + '/endpoints?connection_id=' + connection.id + '&connection_view=entries';
    const beginCustom = async () => {
      await page.goto(url);
      await page.getByRole('button', { name: c.addEntry, exact: true }).first().click();
      const panel = page.getByRole('dialog', { name: c.addEntry, exact: true });
      await selectCustomService(panel);
      await panel.getByLabel(user.user.services.serviceAddress, { exact: true }).fill(address);
      await panel
        .getByLabel(c.protocol, { exact: true })
        .selectOption({ label: user.user.core['connector.openai'] });
      const suggestions = panel.getByRole('region', { name: matching.title, exact: true });
      await expect(
        suggestions.getByRole('button', { name: matching.usePreset, exact: false }),
      ).toHaveCount(2);
      for (const preset of presets) {
        const entry = preset.entries![0];
        const detail = suggestions.locator('details').filter({
          has: page.getByText(preset.name + ' · ' + entry.name, { exact: true }),
        });
        await expect(detail.getByText(address, { exact: true })).toBeVisible();
        await expect(detail).toContainText(channels.connector.openaiCompatible);
        await expect(detail).toContainText(
          native[entry.native_services[0] as 'chat_completions' | 'responses'],
        );
      }
      await expect(panel.getByRole('radio', { name: c.custom, exact: true })).toBeChecked();
      return { panel, suggestions };
    };
    const first = await beginCustom();
    expect(writes).toEqual([]);
    await capture(page, info, 'matching-preset-choices', first.suggestions);
    const customSaved = responseFor(page, 'POST', '/api/endpoints');
    await fillService(first.panel, {
      name: 'Custom preset choice ' + suffix,
      url: address,
      secret: 'synthetic-matching-' + suffix,
      discovery: false,
    });
    await submitService(first.panel);
    const customResponse = await customSaved;
    expect(customResponse.status()).toBe(201);
    expect(customResponse.request().postDataJSON()).toMatchObject({
      source: 'custom',
      base_url: address,
      connection_id: connection.id,
      native_services: services,
    });
    const custom = (await customResponse.json()) as Endpoint;
    expect(custom.origin).toEqual({ kind: 'custom' });

    const second = await beginCustom();
    const chosen = presets[1];
    const chosenEntry = chosen.entries![0];
    await second.suggestions
      .getByRole('button', {
        name: matching.usePreset + ': ' + chosen.name + ' · ' + chosenEntry.name,
        exact: true,
      })
      .click();
    await expect(
      second.panel.getByRole('radio', { name: c.mainstream, exact: true }),
    ).toBeChecked();
    await expect(
      second.panel.getByRole('combobox', { name: c.mainstream, exact: true }),
    ).toHaveValue(chosen.id);
    await second.panel
      .locator('summary')
      .filter({ has: page.getByText(c.entries, { exact: true }) })
      .click();
    await expect(
      second.panel.getByRole('checkbox', { name: chosenEntry.name, exact: true }),
    ).toBeChecked();
    const selectedSaved = responseFor(page, 'POST', '/api/endpoints');
    await second.panel
      .getByRole('table', { name: c.chooseCredential, exact: true })
      .getByRole('button', { name: c.select, exact: true })
      .click();
    await submitService(second.panel);
    const selectedResponse = await selectedSaved;
    expect(selectedResponse.status()).toBe(201);
    expect(selectedResponse.request().postDataJSON()).toMatchObject({
      source: 'mainstream',
      channel_id: chosen.id,
      channel_entry_id: chosenEntry.id,
      channel_revision: chosen.revision,
      connection_id: connection.id,
      native_services: services,
    });
    const selected = (await selectedResponse.json()) as Endpoint;
    const entries = await api<{ data: Endpoint[] }>(
      owner,
      state.user_url,
      '/api/connections/' + connection.id + '/entries?page=1&page_size=20',
    );
    expect(entries.data.map((entry) => entry.id).sort()).toEqual([custom.id, selected.id].sort());
    expect(entries.data.find((entry) => entry.id === custom.id)?.origin).toEqual({
      kind: 'custom',
    });
    expect(entries.data.find((entry) => entry.id === selected.id)).toMatchObject({
      origin: { kind: 'mainstream', channel_id: chosen.id, name: chosen.name },
      native_services: services,
      base_url: address,
      configuration_type: 'openai-compatible',
    });
    let selectedKeyId = '';
    for (const entry of entries.data) {
      const keys = await api<{ data: { id: string; native_services: string[] }[] }>(
        owner,
        state.user_url,
        '/api/endpoints/' + entry.id + '/keys',
      );
      expect(keys.data).toHaveLength(1);
      expect(keys.data[0]).toMatchObject({ native_services: services });
      if (entry.id === selected.id) selectedKeyId = keys.data[0].id;
    }
    expect(await donations()).toEqual(beforeDonations);
    expect(selectedKeyId).toMatch(/^[1-9][0-9]*$/);
    await expect
      .poll(() => writes)
      .toEqual([
        'POST /api/endpoints',
        'POST /api/connections/' + connection.id + '/credentials',
        'POST /api/endpoints/' + custom.id + '/keys',
        'POST /api/endpoints',
        'POST /api/endpoints/' + selected.id + '/keys',
        'POST /api/endpoints/' + selected.id + '/keys/' + selectedKeyId + '/models/refresh',
      ]);
  } finally {
    await owner.close();
    await manager.close();
  }
});
