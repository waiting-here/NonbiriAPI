import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import type { NativeService } from '../../src/shared/nativeServices';
import type { DonationUse } from '../../src/shared/operations/donationUses';

type Cookie = { Name: string; Value: string };
interface Fixture {
  user_url: string;
  admin_url: string;
  admin_cookie: Cookie;
  return_alert_id: string;
  users: { id: string; level: number; cookie: Cookie }[];
  management: { endpoint_id: string };
}
export type Identity = { id: string; revision: string };
export type Credential = Identity & { credential_version: string; connection_id: string | null };
export type Entry = Identity & { base_url: string; note: string; native_services: NativeService[] };
export type Key = Identity & {
  credential_id: string;
  credential_version: string;
  grant_revision: string;
  native_services: NativeService[];
  discovery_source_id: string | null;
};
export type Source = Identity & {
  discovery_source_revision: string;
  credential_version: string;
  state: string;
  models_url: string;
};
export type DonationKey = {
  id: string;
  can_manage?: boolean;
  endpoint_key_id?: string | null;
  charity_state: string;
  ended_reason: string | null;
  limits: unknown;
  usage: unknown;
  token_reserve: number;
};
export type Donation = Identity & { status: string; keys: DonationKey[] };
type Target = {
  id: string;
  endpoint_key_id?: string;
  donation_key_id?: string;
  upstream_model_id: string;
  native_services: NativeService[];
};
export type Bindings = { binding_revision: string; bindings: { id: string; targets: Target[] }[] };
export type Numbered<T> = { data: T[] };
export function fixture(): Fixture {
  return JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
}

export async function session(browser: Browser, role: 'owner' | 'admin' | 5 | 6) {
  const state = fixture();
  const origin = role === 'admin' ? state.admin_url : state.user_url;
  const cookie =
    role === 'admin'
      ? state.admin_cookie
      : role === 'owner'
        ? state.users[0]!.cookie
        : state.users.find((row) => row.level === role)!.cookie;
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
  return context;
}
export async function api<T>(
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
    ...(data === undefined ? {} : { data }),
  });
  expect(response.status(), method + ' ' + path).toBe(status);
  return status === 204 ? (undefined as T) : ((await response.json()) as T);
}
export const userAPI = <T>(
  context: BrowserContext,
  path: string,
  method = 'GET',
  data?: unknown,
  status?: number,
) => api<T>(context, fixture().user_url, path, method, data, status);
export const adminAPI = <T>(
  context: BrowserContext,
  path: string,
  method = 'GET',
  data?: unknown,
  status?: number,
) => api<T>(context, fixture().admin_url, path, method, data, status);
export async function protocolServices(owner: BrowserContext) {
  const options = await userAPI<{
    native_service_options: { connector_type: string; native_services: NativeService[] }[];
  }>(owner, '/api/endpoint-create-options');
  return options.native_service_options.find((row) => row.connector_type === 'openai-compatible')!
    .native_services;
}
export async function qualifyForSteward(
  admin: BrowserContext,
  donation: Donation,
  member: string,
  name: string,
) {
  const path = `/admin/api/donations/${donation.id}/keys/${member}/models`;
  const catalog = await adminAPI<{ manual_catalog_revision: string }>(
    admin,
    path + '?page=1&page_size=20',
  );
  await adminAPI(
    admin,
    path + '/manual',
    'POST',
    {
      expected_manual_catalog_revision: catalog.manual_catalog_revision,
      entries: ['synthetic-scope-model'],
    },
    200,
  );
  const model = await adminAPI<Identity>(admin, '/admin/api/charity-models', 'POST', {
    provider: 'synthetic',
    model: 'scope-' + name,
    enabled: true,
    is_mainstream: true,
    flatten_tool_calls: false,
    model_types: ['chat_completions'],
    pricing: { mode: 'per_request', user_price: '0', donor_reward: '0' },
    discount: { enabled: false, percent: 100, start_at: null, end_at: null },
  });
  const bindingPath = `/admin/api/charity-models/${model.id}/bindings`;
  const before = await adminAPI<Bindings>(admin, bindingPath);
  await adminAPI(admin, bindingPath + '/batch-receipt', 'POST', {
    expected_binding_revision: before.binding_revision,
    selections: [
      {
        targets: [
          {
            donation_key_id: member,
            upstream_model_id: 'synthetic-scope-model',
            native_services: ['chat_completions'],
          },
        ],
      },
    ],
  });
}
export function responseFor(page: Page, method: string, path: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === method && new URL(response.url()).pathname === path,
  );
}
export async function openFold(scope: Page | Locator, name: string) {
  const page = 'goto' in scope ? scope : scope.page();
  const fold = scope
    .locator('details')
    .filter({ has: page.getByText(name, { exact: true }) })
    .last();
  if ((await fold.getAttribute('open')) === null) await fold.locator(':scope > summary').click();
  return fold;
}
export async function screenshot(
  page: Page,
  info: TestInfo,
  name: string,
  width: number,
  theme: 'light' | 'dark',
  focus: Locator,
  summary: unknown,
) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.evaluate((value) => {
    document.documentElement.dataset.theme = value;
  }, theme);
  await focus.scrollIntoViewIfNeeded();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
  const directory = resolve(
    process.env.NONBIRI_VISUAL_DIR ?? 'test-results/connection-experience-evidence',
  );
  mkdirSync(directory, { recursive: true });
  const stem = name + '-' + width + '-' + theme;
  await page.screenshot({ path: resolve(directory, stem + '.png'), fullPage: false });
  writeFileSync(resolve(directory, stem + '.json'), JSON.stringify(summary, null, 2) + '\n');
  await info.attach(stem, { path: resolve(directory, stem + '.png'), contentType: 'image/png' });
}

export async function baseURL(context: BrowserContext) {
  return (await userAPI<Entry>(context, '/api/endpoints/' + fixture().management.endpoint_id))
    .base_url;
}
export async function connection(context: BrowserContext, name: string) {
  return userAPI<Identity>(context, '/api/connections', 'POST', { name });
}

export async function entry(
  context: BrowserContext,
  group: Identity,
  credential: Credential,
  base: string,
  name: string,
  services: NativeService[],
  defaultSource = false,
) {
  const endpoint = await userAPI<Entry>(context, '/api/endpoints', 'POST', {
    connection_id: group.id,
    source: 'custom',
    connector_type: 'openai-compatible',
    base_url: base,
    note: name,
    enabled: true,
    native_services: services,
    ...(services.includes('rerank') ? { rerank_format: 'generic' } : {}),
  });
  const key = await userAPI<Key>(context, '/api/endpoints/' + endpoint.id + '/keys', 'POST', {
    credential_id: credential.id,
    note: name,
    enabled: true,
    ownership_confirmed: true,
    force_store_false: false,
    native_services: services,
    ...(defaultSource ? {} : { discovery_source_id: null }),
  });
  return { endpoint, key };
}
export async function credential(
  context: BrowserContext,
  group: Identity,
  name: string,
  secret: string,
) {
  const value = await userAPI<Credential>(
    context,
    '/api/connections/' + group.id + '/credentials',
    'POST',
    { note: name, secret, ownership_confirmed: true },
  );
  expect(JSON.stringify(value)).not.toContain(secret);
  return value;
}
export async function donate(
  context: BrowserContext,
  key: Key,
  services: NativeService[],
  description: string,
  source?: Source,
) {
  return userAPI<Donation>(context, '/api/donations', 'POST', {
    description,
    ownership_authorized: true,
    discord_public_thanks: false,
    keys: [
      {
        endpoint_key_id: key.id,
        credential_id: key.credential_id,
        credential_version: key.credential_version,
        grant_revision: key.grant_revision,
        native_services: services,
        expires_at: null,
        ...(source
          ? {
              discovery_source_id: source.id,
              discovery_source_revision: source.discovery_source_revision,
            }
          : {}),
      },
    ],
  });
}
export async function uses(context: BrowserContext, id: string) {
  return (
    await userAPI<Numbered<DonationUse>>(
      context,
      '/api/donations/' + id + '/uses?page=1&page_size=20',
    )
  ).data;
}
export async function endDonation(context: BrowserContext, id: string): Promise<Donation> {
  const live = await userAPI<Donation>(context, '/api/donations/' + id);
  if (live.status === 'pending' || live.status === 'approved')
    return userAPI<Donation>(
      context,
      '/api/donations/' + id + (live.status === 'pending' ? '/withdraw' : '/terminate'),
      'POST',
      {
        expected_revision: live.revision,
        ...(live.status === 'approved' ? { confirmation: 'End synthetic donation' } : {}),
      },
      200,
    );
  expect(['rejected', 'deleted', 'expired']).toContain(live.status);
  return live;
}
export async function approve(context: BrowserContext, owner: BrowserContext, donation: Donation) {
  const rows = await uses(owner, donation.id);
  const current = await adminAPI<Donation>(context, '/admin/api/donations/' + donation.id);
  const result = await adminAPI<Donation>(
    context,
    '/admin/api/donations/' + donation.id + '/pending-review',
    'POST',
    {
      expected_revision: current.revision,
      decision: 'approve',
      reason: 'Synthetic initial approval',
      uses: rows
        .filter((row) => row.pending)
        .map((row) => ({
          use_id: row.id,
          expected_revision: row.revision,
          expected_review_revision: row.pending!.expected_review_revision,
        })),
    },
    200,
  );
  expect(result.status).toBe('approved');
}
