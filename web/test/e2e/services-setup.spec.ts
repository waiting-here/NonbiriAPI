import { credentialGrant, endpointScope } from '../fixtures/resourceScopes';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { numberedPage } from './numbered-fixtures';
import { USER_ORIGIN } from './ports';
import {
  assertNoSensitiveBrowserPersistence,
  installURLPersistenceObserver,
  mockPublicConfig,
  mockRoleSession,
} from './support';
import { expect, test } from './test';
import { expectSingleLineActions } from '../controls';
import { createOptions, mockConnectionResources } from './connection-fixtures';
import enCommon from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import zhCommon from '../../src/shared/i18n/common/zh.json' with { type: 'json' };
import enUser from '../../src/user/i18n/en.json' with { type: 'json' };
import zhUser from '../../src/user/i18n/zh.json' with { type: 'json' };
import { expectUpstreamArrow, serviceCopy, servicePanel } from '../service-onboarding';
import type { DiscoveryEvidence } from '../../src/user/features/core/types';

const endpoint = {
  ...endpointScope,
  id: '11',
  connection_id: '1',
  native_services: ['chat_completions', 'responses'],
  connector_type: 'openai-compatible',
  base_url: 'https://provider.example.test/v1',
  origin: { kind: 'custom' },
  note: 'Browser service',
  enabled: true,
  revision: '3',
  key_count: '3',
  created_at: 1700000000,
  updated_at: 1700000001,
};
const evidence = {
  state: 'succeeded',
  revision: '1',
  result: 'nonempty',
  safe_class: 'none',
  observed_at: 1700000000,
  count: '2',
} satisfies DiscoveryEvidence;
const key = {
  ...credentialGrant,
  id: '21',
  credential_id: '31',
  credential_version: '1',
  grant_revision: '1',
  native_services: ['chat_completions', 'responses'],
  discovery_source_id: '51',
  endpoint_id: '11',
  display_head: 'head',
  display_tail: 'tail',
  note: 'Primary key',
  enabled: true,
  force_store_false: false,
  max_concurrency: 0,
  max_rpm: 0,
  suspension_state: 'none',
  revision: '4',
  created_at: 1700000000,
  updated_at: 1700000001,
  browse: {
    model_count: '0',
    binding_count: '0',
    available_binding_count: '0',
    donation_eligibility: 'eligible',
    preview: [],
    discovery: evidence,
  },
};
const entries = ['model-a', 'model-b'].map((name, i) => ({
  id: String(41 + i),
  source_type: 'automatic',
  upstream_model_id: name,
  provider: 'demo',
  source_revision: '1',
  pair_revision: '1',
  created_at: 1700000000,
  updated_at: 1700000001,
}));
function model(id: string, name: string, bound = false) {
  return {
    model_types: ['chat_completions', 'responses', 'embeddings'],
    id,
    provider: 'demo',
    model: name,
    full_name: `demo/${name}`,
    route_strategy: 'ordered',
    silent_retry: false,
    transport_rule: 'passthrough',
    cloudflare_proxy_enabled: false,
    cloudflare_proxy_mode: 'direct',
    flatten_tool_calls: false,
    revision: '1',
    binding_revision: bound ? '2' : '1',
    binding_count: bound ? '1' : '0',
    created_at: 1700000000,
    updated_at: 1700000001,
  };
}
const projection = {
  revision: '0',
  forward_headers: { mode: 'replace', values: [] },
  fixed_headers: { mode: 'replace', values: {} },
  body_defaults: { mode: 'replace', values: {} },
  body_forced: { mode: 'replace', values: {} },
  native_extension_paths: { mode: 'replace', values: [] },
};

for (const locale of ['en', 'zh'] as const) {
  test(`focused donated key follows model checks and fits its actions ${locale}`, async ({
    page,
  }) => {
    const { core, services } = (locale === 'zh' ? zhUser : enUser).user;
    await page.addInitScript((language) => localStorage.setItem('nb.lang', language), locale);
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    await mockConnectionResources(page, () => [endpoint]);
    const detail = '/api/endpoints/11/keys/21';
    const successful = { ...evidence, revision: '2', last_success_at: 1700000000 };
    const checking: DiscoveryEvidence = {
      state: 'checking',
      revision: '2',
      result: null,
      safe_class: 'none',
      observed_at: 1700000000,
      count: null,
    };
    let current: DiscoveryEvidence = checking;
    let fetched = false;
    let starts = 0;
    const backup = {
      ...key,
      id: '22',
      note: 'Backup key',
      discovery_source_id: null,
      browse: {
        ...key.browse,
        discovery: { ...checking, state: 'unknown', revision: '1', observed_at: null },
      },
    };
    const donated = () => ({
      ...key,
      max_concurrency: 8,
      max_rpm: 120,
      concurrency_overflow: 'queue',
      concurrency_queue_limit: 7,
      browse: { ...key.browse, donation_eligibility: 'already_donated', discovery: current },
    });
    await page.route(`${USER_ORIGIN}/api/endpoints/11**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/endpoints/11')
        return route.fulfill({ json: { ...endpoint, key_count: '2' } });
      if (url.pathname === '/api/endpoints/11/keys')
        return route.fulfill({ json: numberedPage([donated(), backup], url.searchParams) });
      if (url.pathname === detail) return route.fulfill({ json: donated() });
      if (url.pathname === '/api/endpoints/11/keys/22') return route.fulfill({ json: backup });
      if (url.pathname === detail + '/models/refresh') {
        starts++;
        current = { ...checking, revision: '3', last_success_at: successful.last_success_at };
        return route.fulfill({
          status: 202,
          json: { operation_id: 'op_000000000000000000000A', evidence: current },
        });
      }
      if ([detail + '/models', '/api/endpoints/11/keys/22/models'].includes(url.pathname)) {
        const primary = url.pathname.startsWith(detail);
        const models =
          primary && fetched && url.searchParams.get('source') !== 'manual' ? entries : [];
        return route.fulfill({
          json: {
            evidence: primary ? current : backup.browse.discovery,
            automatic_entries: models,
            manual_entries: [],
            next_cursor: null,
            ...(url.searchParams.has('page')
              ? { pagination: numberedPage(models, url.searchParams).pagination }
              : {}),
          },
        });
      }
      return route.fallback();
    });
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${USER_ORIGIN}/endpoints?connection_id=1&endpoint_id=11&focus_key_id=21`);
    const row = page.getByRole('row').filter({ has: page.getByText(key.note, { exact: true }) });
    const rowRefresh = row.getByRole('button', {
      name: core['endpoints.refreshDiscovery'],
      exact: true,
    });
    const viewModels = row.getByRole('button', { name: services.viewModels, exact: true });
    const panel = page.getByRole('region', { name: `${services.viewModels} · ${key.note}` });
    const fetchModels = panel.getByRole('button', { name: services.fetchModels, exact: true });
    await expect(viewModels).toBeVisible();
    await expect(rowRefresh).toHaveCount(0);
    await expect(fetchModels).toBeDisabled();
    await expect(panel.getByText(core['endpoints.discoveryChecking'])).toBeVisible();
    for (const width of [390, 768, 960, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const largeText = width === 960 || width === 1024;
      await page.evaluate((large) => {
        document.documentElement.style.fontSize = large ? '22px' : '';
      }, largeText);
      await expect
        .poll(
          () =>
            viewModels.evaluate((button) => {
              const text = document.createRange();
              text.selectNodeContents(button);
              const bounds = button.getBoundingClientRect();
              const label = text.getBoundingClientRect();
              const menu = button
                .parentElement!.querySelector('.nb-more button')!
                .getBoundingClientRect();
              return {
                labelFits:
                  label.left >= bounds.left &&
                  label.right <= bounds.right &&
                  label.top >= bounds.top &&
                  label.bottom <= bounds.bottom,
                alignedActions: bounds.right + 7 <= menu.left && Math.abs(bounds.y - menu.y) <= 1,
                tableFits:
                  button.closest('.nb-table-wrap')!.scrollWidth <=
                  button.closest('.nb-table-wrap')!.clientWidth,
                pageFits: document.documentElement.scrollWidth <= innerWidth,
              };
            }),
          { message: `${locale} ${width}px key actions` },
        )
        .toEqual({ labelFits: true, alignedActions: true, tableFits: true, pageFits: true });
      if (!largeText && width !== 768 && process.env.NONBIRI_VISUAL_DIR) {
        const out = process.env.NONBIRI_VISUAL_DIR;
        await mkdir(out, { recursive: true });
        await row.evaluate((element) => element.scrollIntoView({ block: 'center' }));
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
          await row.screenshot({ path: join(out, `focused-key-${locale}-${width}-${theme}.png`) });
        }
      }
    }

    fetched = true;
    current = successful;
    const successText = core['endpoints.discoveryNonempty'].replace('{{count}}', '2');
    await expect(panel.getByText(successText)).toBeVisible();
    await expect(fetchModels).toBeEnabled();
    await expect(row.locator('.services-key-discovery .nb-num')).toHaveText('2');
    await expect(panel.getByText(services.lastSuccessfulFetch, { exact: false })).toBeVisible();

    await panel.getByRole('tab', { name: services.manualModels }).click();
    await fetchModels.click();
    await expect(fetchModels).toBeDisabled();
    await expect(panel.getByText(core['endpoints.discoveryChecking'])).toBeVisible();
    await expect(panel.getByText(successText)).toHaveCount(0);
    current = {
      ...checking,
      state: 'failed',
      revision: '3',
      safe_class: 'transport',
      last_success_at: successful.last_success_at,
    };
    await expect(panel.getByText(core['endpoints.discoveryFailedTitle'])).toBeVisible();
    await expect(
      row.getByRole('button', { name: core['endpoints.discoveryFailedTitle'] }),
    ).toBeVisible();
    await expect(fetchModels).toBeEnabled();
    await expect(panel.getByText(successText)).toHaveCount(0);
    await expect(panel.getByText(services.retainedCatalog)).toBeVisible();
    await panel.getByRole('tab', { name: services.pulledModels }).click();
    await expect(panel.getByRole('checkbox', { name: 'model-a' })).toBeVisible();
    expect(starts).toBe(1);

    await page.getByRole('link', { name: services.backToAllKeys }).click();
    await page
      .getByRole('row')
      .filter({ hasText: backup.note })
      .getByRole('button', { name: services.viewModels })
      .click();
    const backupPanel = page.getByRole('region', {
      name: `${services.viewModels} · ${backup.note}`,
    });
    await expect(backupPanel.getByText(core['endpoints.discoveryUnknown'])).toBeVisible();
    await expect(page.getByText(services.retainedCatalog)).toHaveCount(0);
    await expect(backupPanel.getByRole('button', { name: services.fetchModels })).toHaveCount(0);
    await expect(backupPanel.getByText(services.pulledListEmpty)).toBeVisible();
    expect(services.pulledListEmpty).toContain(services.manualModels);
    await backupPanel.getByRole('tab', { name: services.manualModels }).click();
    await expect(
      backupPanel.getByLabel(core['endpoints.manualModel'], { exact: true }),
    ).toBeVisible();
    expect(starts).toBe(1);
  });
}

for (const locale of ['en', 'zh'] as const) {
  test(`service secret markers remain editable without revealing values ${locale}`, async ({
    page,
  }) => {
    await page.addInitScript((language) => localStorage.setItem('nb.lang', language), locale);
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    await mockConnectionResources(page, () => [endpoint]);
    const protectedProjection = {
      ...projection,
      fixed_headers: {
        mode: 'replace',
        values: { 'X-Token': { has_value: true, mask: '••••', sensitive_paths: [''] } },
      },
      body_forced: {
        mode: 'replace',
        values: { '/vendor': { has_value: true, mask: '••••', sensitive_paths: ['/token'] } },
      },
    };
    const writes: Record<string, unknown>[] = [];
    await page.route(`${USER_ORIGIN}/api/**`, async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.pathname === '/api/endpoint-create-options')
        return route.fulfill({ json: createOptions });
      if (url.pathname === '/api/endpoints/11') return route.fulfill({ json: endpoint });
      if (url.pathname === '/api/endpoints/11/keys')
        return route.fulfill({ json: numberedPage([], url.searchParams) });
      if (url.pathname === '/api/endpoints/11/request-adaptation') {
        if (request.method() === 'PUT')
          writes.push(request.postDataJSON() as Record<string, unknown>);
        return route.fulfill({ json: protectedProjection });
      }
      return route.fallback();
    });
    const user = (locale === 'zh' ? zhUser : enUser).user;
    const { editor, service } = (locale === 'zh' ? zhCommon : enCommon).requestAdaptation;
    await page.goto(`${USER_ORIGIN}/endpoints/11`);
    const fold = page.locator('details').filter({
      has: page.getByText(user.services.adaptation, { exact: true }),
    });
    await fold.locator('summary').press('Enter');
    const protection = fold.getByRole('combobox', {
      name: `${editor.protection}: X-Token`,
      exact: true,
    });
    await expect(protection).toHaveValue('whole');
    const region = fold.getByRole('region', { name: service.title, exact: true });
    await expect(region.getByRole('button', { name: editor.refresh, exact: true })).toBeEnabled();
    await expect(fold.getByRole('heading', { name: service.title, exact: true })).toHaveCount(0);
    const paths = fold.getByLabel(editor.protectedPaths, {
      exact: true,
    });
    await expect(paths).toHaveValue('/token');
    for (const width of [1440, 390])
      for (const theme of ['light', 'dark']) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
        await protection.scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({
            path: join(
              process.env.NONBIRI_VISUAL_DIR,
              `secret-markers-${locale}-${theme}-${width}.png`,
            ),
            fullPage: true,
          });
      }
    await protection.selectOption('off');
    await paths.fill('/credentials/0/token\n/token');
    await fold.getByRole('button', { name: service.save, exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].fixed_headers).toEqual({
      mode: 'replace',
      values: { 'X-Token': { action: 'keep', sensitive_paths: [] } },
    });
    expect(writes[0].body_forced).toEqual({
      mode: 'replace',
      values: {
        '/vendor': { action: 'keep', sensitive_paths: ['/credentials/0/token', '/token'] },
      },
    });
  });
}

for (const locale of ['en', 'zh'] as const) {
  test(`service setup keeps drafts, ownership and partial results ${locale}`, async ({
    page,
    context,
  }) => {
    test.setTimeout(180000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (
        (message.type() === 'error' || message.type() === 'warning') &&
        ![
          'Failed to load resource: the server responded with a status of 400 (Bad Request)',
          'Failed to load resource: the server responded with a status of 409 (Conflict)',
        ].includes(message.text())
      )
        errors.push(message.text());
    });
    await installURLPersistenceObserver(context, ['synthetic-setup-secret']);
    await page.addInitScript((lang) => {
      localStorage.setItem('nb.lang', lang);
      localStorage.setItem('nb.theme', 'light');
    }, locale);
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    let count = 3,
      empty = false,
      failedRead = false,
      failedModel = false;
    let discoveryRefreshes = 0;
    const bound = new Set<string>();
    const manualEntries: (typeof entries)[number][] = [];
    const c = (locale === 'zh' ? zhCommon : enCommon).common.connections;
    const workflow = serviceCopy(locale);
    const { core, services: serviceUI, models: modelUI } = (locale === 'zh' ? zhUser : enUser).user;
    const chatLabel = (locale === 'zh' ? zhCommon : enCommon).common.modelTypes.chat_completions;
    const nativeResponse = (locale === 'zh' ? zhCommon : enCommon).common.modelTypes.responses;
    const source = () => ({
      id: '51',
      connection_id: '1',
      name: 'Shared catalog',
      base_url: endpoint.base_url + '/models',
      models_url: endpoint.base_url + '/models',
      list_format: 'openai',
      credential_id: '31',
      credential_version: '1',
      revision: '1',
      discovery_source_revision: '1',
      enabled: true,
      state: failedRead ? 'failed' : 'succeeded',
      checked_at: 1700000000,
      safe_class: failedRead ? 'transport' : 'none',
      safe_diag: '',
      created_at: 1700000000,
      updated_at: 1700000001,
    });
    await mockConnectionResources(
      page,
      () => [endpoint],
      () =>
        empty
          ? []
          : [
              {
                id: '1',
                name: 'Browser connection',
                note: '',
                revision: '1',
                entry_count: '1',
                credential_count: '1',
                created_at: 1700000000,
                updated_at: 1700000001,
              },
            ],
    );

    const writes: { path: string; body: Record<string, unknown>; identity: string | undefined }[] =
      [];
    await page.route(`${USER_ORIGIN}/api/**`, async (route) => {
      const request = route.request(),
        url = new URL(request.url()),
        path = url.pathname;
      const input =
        request.method() === 'POST'
          ? (request.postDataJSON() as Record<string, unknown> | null)
          : null;
      const fulfill = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      if (path === '/api/models/name-check' && input) {
        const names = input.names as { provider: string; model: string }[];
        return fulfill({
          data: names.map(({ provider, model }) =>
            provider === 'demo' && model === 'model-a'
              ? {
                  suggested_model: 'model-a-2',
                  existing: {
                    id: '51',
                    full_name: 'demo/model-a',
                    binding_revision: bound.has('51') ? '2' : '1',
                    browse: { available_binding_count: '0', preview: [] },
                  },
                }
              : { suggested_model: model },
          ),
        });
      }
      if (request.method() === 'POST')
        writes.push({ path, body: input ?? {}, identity: request.headers()['idempotency-key'] });
      if (path === '/api/endpoint-create-options') return fulfill(createOptions);
      if (path === '/api/connections/setup' && input)
        return fulfill({ endpoint: { ...endpoint, key_count: '1' }, key }, 201);
      if (path === '/api/connections/1/discovery-sources' && input) return fulfill(source(), 201);
      if (path === '/api/discovery-sources/51') return fulfill(source());
      if (path === '/api/discovery-sources/51/refresh') {
        discoveryRefreshes++;
        if (discoveryRefreshes === 2) failedRead = false;
        return fulfill(
          {
            operation_id: 'op_000000000000000000000A',
            discovery_source: { ...source(), state: 'checking' },
          },
          202,
        );
      }
      if (path === '/api/discovery-sources/51/models')
        return fulfill(
          numberedPage(
            failedRead
              ? []
              : entries.map((row) => ({
                  id: row.id,
                  upstream_model_id: row.upstream_model_id,
                  provider: row.provider,
                  native_services: [],
                  service_evidence: 'unknown',
                  needs_service_selection: true,
                })),
            url.searchParams,
          ),
        );
      if (/\/keys\/\d+\/models\/manual$/.test(path)) {
        const created = (input?.entries as { upstream_model_id: string }[]).map((entry, index) => ({
          ...entries[0],
          id: String(91 + manualEntries.length + index),
          source_type: 'manual',
          upstream_model_id: entry.upstream_model_id,
        }));
        manualEntries.push(...created);
        return fulfill({ entries: created }, 201);
      }
      if (path === '/api/endpoints')
        return request.method() === 'POST'
          ? fulfill({ ...endpoint, ...input }, 201)
          : fulfill(
              numberedPage(
                empty
                  ? []
                  : [endpoint, { ...endpoint, id: '12', note: 'Backup service', enabled: false }],
                url.searchParams,
              ),
            );
      if (path === '/api/endpoints/11') return fulfill({ ...endpoint, key_count: String(count) });
      if (path === '/api/endpoints/11/request-adaptation') return fulfill(projection);
      if (path === '/api/endpoints/11/keys')
        return request.method() === 'POST'
          ? fulfill({ ...key, ...input }, 201)
          : fulfill(
              numberedPage(
                Array.from({ length: count }, (_, i) => ({
                  ...key,
                  id: String(21 + i),
                  note: i ? `Backup ${i}` : key.note,
                })),
                url.searchParams,
              ),
            );
      if (path === '/api/endpoints/11/keys/21') return fulfill(key);
      if (/\/keys\/\d+\/models\/refresh$/.test(path)) {
        discoveryRefreshes++;
        if (discoveryRefreshes === 2) failedRead = false;
        return fulfill(
          {
            operation_id: 'op_000000000000000000000A',
            evidence: { ...evidence, state: 'checking', result: null, count: null },
          },
          202,
        );
      }
      if (/\/keys\/\d+\/models$/.test(path)) {
        const current = failedRead
          ? { ...evidence, state: 'failed', result: null, count: null, safe_class: 'transport' }
          : evidence;
        const source = url.searchParams.get('source');
        const rows = [
          ...(source === 'manual' ? [] : entries),
          ...(source === 'automatic' ? [] : manualEntries),
        ];
        const window = url.searchParams.has('limit') ? null : numberedPage(rows, url.searchParams);
        const visible = window?.data ?? rows;
        return fulfill({
          evidence: current,
          automatic_entries: visible.filter((entry) => entry.source_type === 'automatic'),
          manual_entries: visible.filter((entry) => entry.source_type === 'manual'),
          next_cursor: null,
          ...(window ? { pagination: window.pagination } : {}),
        });
      }
      if (path === '/api/models' && input) {
        if (input.model === 'model-a')
          return fulfill(
            { error: { code: 'conflict', message: 'Calling name already exists' } },
            409,
          );
        if (!failedModel && input.model === 'model-b') {
          failedModel = true;
          return fulfill(
            { error: { code: 'invalid_request', message: 'Synthetic model failure' } },
            400,
          );
        }
        return fulfill(
          { ...model('52', String(input.model)), model_types: input.model_types },
          201,
        );
      }
      if (path === '/api/models')
        return fulfill(
          numberedPage(
            'demo/model-a'.includes(url.searchParams.get('q') ?? '')
              ? [model('51', 'model-a')]
              : [],
            url.searchParams,
          ),
        );
      if (/^\/api\/models\/\d+\/bindings(?:\/batch(?:-receipt)?)?$/.test(path)) {
        const id = path.split('/')[3];
        if (input) bound.add(id);
        if (input && path.endsWith('/batch-receipt'))
          return fulfill(
            { model_id: id, binding_revision: '2', added_count: '1', binding_count: '1' },
            201,
          );
        return fulfill(
          {
            binding_revision: bound.has(id) ? '2' : '1',
            bindings: bound.has(id)
              ? [
                  {
                    targets: [],
                    id: `${id}1`,
                    endpoint_key_id: '21',
                    endpoint_base_url: endpoint.base_url,
                    connector_type: endpoint.connector_type,
                    endpoint_note: endpoint.note,
                    endpoint_key_display_head: key.display_head,
                    endpoint_key_display_tail: key.display_tail,
                    endpoint_key_note: key.note,
                    upstream_model_id: id === '51' ? 'model-a' : 'model-b',
                    ord: 0,
                  },
                ]
              : [],
          },
          input ? 201 : 200,
        );
      }
      if (/^\/api\/models\/\d+$/.test(path)) {
        const id = path.split('/').pop()!;
        return fulfill(model(id, id === '51' ? 'model-a' : 'model-b', bound.has(id)));
      }
      return route.fallback();
    });
    const metrics: Record<string, unknown>[] = [];
    async function shot(name: string) {
      const out = process.env.NONBIRI_VISUAL_DIR;
      if (!out) return;
      await mkdir(out, { recursive: true });
      for (const width of [1440, 768, 390])
        for (const theme of ['light', 'dark']) {
          await page.setViewportSize({ width, height: 900 });
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
            document.documentElement.style.colorScheme = value;
          }, theme);
          await page.waitForTimeout(250);
          await page.screenshot({
            path: join(out, `${name}-${locale}-${theme}-${width}.png`),
            fullPage: true,
          });
          const size = await page.evaluate(() => ({
            width: innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            height: document.documentElement.scrollHeight,
            sections: [
              ...document.querySelectorAll(
                '.services-detail > *, .services-key-table tr.core-key-card > td',
              ),
            ].map((e) => ({
              class: e.className,
              tag: e.tagName,
              height: e.getBoundingClientRect().height,
              padding: getComputedStyle(e).padding,
              gap: getComputedStyle(e).gap,
            })),
            overflowing: [...document.querySelectorAll('body *')]
              .filter((e) => {
                const r = e.getBoundingClientRect();
                return r.width && r.right > innerWidth + 0.5;
              })
              .map((e) => ({
                tag: e.tagName,
                class: e.className,
                right: e.getBoundingClientRect().right,
                width: e.getBoundingClientRect().width,
              }))
              .slice(0, 8),
          }));
          metrics.push({ name, locale, theme, ...size });
          await writeFile(join(out, `metrics-${locale}.json`), JSON.stringify(metrics, null, 2));
          expect(size.scrollWidth, `${name} ${locale} ${width} overflow`).toBeLessThanOrEqual(
            width,
          );
        }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
      await writeFile(join(out, `metrics-${locale}.json`), JSON.stringify(metrics, null, 2));
    }
    await page.goto(`${USER_ORIGIN}/endpoints`);
    await expect(page.getByText('Browser connection', { exact: true })).toBeVisible();
    await shot('list');
    await page.getByRole('searchbox').fill('Browser');
    await page
      .getByRole('button', {
        name: (locale === 'zh' ? zhCommon : enCommon).common.search,
        exact: true,
      })
      .click();
    await shot('filter');
    empty = true;
    await page.reload();
    await expect(page.getByText(c.emptyTitle, { exact: true })).toBeVisible();
    await shot('empty');
    empty = false;
    for (const n of [1, 3, 12]) {
      count = n;
      await page.goto(`${USER_ORIGIN}/endpoints/11`);
      await expect(
        page.locator('.core-key-card strong').filter({ hasText: /^Primary key$/ }),
      ).toBeVisible();
      await shot(`detail-${n}`);
      if (n === 1) {
        const size = page.viewportSize()!;
        for (const [width, font] of [
          [305, 32],
          [320, 24],
          [320, 32],
          [390, 32],
          [480, 32],
          [390, 16],
          [768, 16],
          [768, 32],
          [1024, 32],
          [1366, 32],
        ]) {
          await page.setViewportSize({ width, height: 800 });
          const overflow = await page.evaluate((px) => {
            document.documentElement.style.fontSize = px + 'px';
            const items = document.querySelectorAll(
              '.services-key-table,.core-key-card,.core-key-card td,.core-key-card button,.core-key-card .nb-badge,.nb-filter__more > summary,.core-row-actions > button',
            );
            const issues = [document.documentElement, ...items]
              .filter((node) => node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
              .map((node) => node.tagName + '.' + node.className);
            for (const row of document.querySelectorAll('.core-key-card')) {
              const state = row.querySelector('[data-cell="status"]')!.getBoundingClientRect();
              const actions = row.querySelector('[data-cell="action"]')!.getBoundingClientRect();
              if (state.top > actions.bottom) issues.push('key state below actions');
              for (const button of row.querySelectorAll('[data-cell="action"] button')) {
                const box = button.getBoundingClientRect();
                if (box.width && (box.left < actions.left - 1 || box.right > actions.right + 1))
                  issues.push('button outside actions');
              }
            }
            return issues;
          }, font);
          expect(overflow, `endpoint keys at ${width}px and ${font}px text`).toEqual([]);
        }
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '';
        });
        await page.setViewportSize(size);
      }
    }
    const openPrimaryModels = page
      .getByRole('row')
      .filter({ has: page.getByText(key.note, { exact: true }) })
      .getByRole('button', { name: serviceUI.viewModels, exact: true });
    await openPrimaryModels.click();
    await expect(page).toHaveURL(/[?&]focus_key_id=21(?:&|$)/);
    const modelPanel = page.getByRole('region', {
      name: `${serviceUI.viewModels} · ${key.note}`,
      exact: true,
    });
    await expect(modelPanel).toBeVisible();
    await shot('models-panel');
    const previousSize = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 900 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
    });
    const settings = modelPanel.getByRole('button', {
      name: serviceUI.modelListSettings,
      exact: true,
    });
    if (locale === 'zh') await expectSingleLineActions(settings);
    await settings.click();
    const settingsSheet = page.getByRole('dialog', { name: serviceUI.modelListSettings });
    const format = settingsSheet.getByRole('combobox');
    const currentLabel = settingsSheet.locator('.nb-wrapping-select__label');
    const selected = format.locator('option:checked');
    await expect(format).toBeVisible();
    await expect(currentLabel).toHaveText(await selected.innerText());
    const previousFormat = await format.inputValue();
    await format.press('End');
    await expect(format).not.toHaveValue(previousFormat);
    await expect(currentLabel).toHaveText(await selected.innerText());
    expect(
      await currentLabel.evaluate((label) => label.scrollWidth - label.clientWidth),
    ).toBeLessThanOrEqual(1);
    if (locale === 'zh')
      await expectSingleLineActions(
        settingsSheet.getByRole('button', { name: serviceUI.saveListSettings }),
      );
    await page.keyboard.press('Escape');
    await expect(settingsSheet).toBeHidden();
    await modelPanel.getByRole('tab', { name: serviceUI.manualModels }).click();
    const manual = modelPanel.getByLabel(core['endpoints.manualModel'], {
      exact: true,
    });
    const closeModels = modelPanel.getByRole('button', { name: core['common.close'], exact: true });
    await manual.fill('draft-model');
    if (locale === 'zh')
      await expectSingleLineActions(
        modelPanel.getByRole('button', { name: core['endpoints.manualAdd'], exact: true }),
      );
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('font-size');
    });
    await page.setViewportSize(previousSize);
    await modelPanel.getByRole('button', { name: serviceUI.chooseManualModels }).click();
    await expect(manual).toBeHidden();
    await expect(modelPanel.getByText(serviceUI.manualListEmpty)).toBeVisible();
    expect(serviceUI.manualListEmpty).toContain(serviceUI.manageManualModels);
    await modelPanel.getByRole('button', { name: serviceUI.manageManualModels }).click();
    await expect(manual).toHaveValue('draft-model');
    await modelPanel.getByRole('tab', { name: serviceUI.pulledModels }).click();
    await expect(manual).toBeHidden();
    await page
      .getByRole('button', { name: `${serviceUI.more} · ${key.note}`, exact: true })
      .click();
    await page.getByRole('menuitem', { name: core['endpoints.manualTitle'], exact: true }).click();
    await expect(modelPanel.getByRole('tab', { name: serviceUI.manualModels })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(
      modelPanel.getByRole('heading', { name: core['endpoints.manualTitle'] }),
    ).toBeInViewport();
    await expect(manual).toHaveValue('draft-model');
    await closeModels.click();
    await expect(modelPanel).toBeHidden();
    await openPrimaryModels.click();
    await expect(modelPanel).toBeVisible();
    await expect(manual).toHaveValue('draft-model');
    await closeModels.click();
    await page.locator('summary').filter({ hasText: serviceUI.adaptation }).click();
    await shot('adaptation');
    await page.goto(`${USER_ORIGIN}/endpoints?quickstart=1`);
    const entryPanel = servicePanel(page, locale);
    await entryPanel.getByLabel(workflow.serviceName, { exact: true }).fill('Browser connection');
    await entryPanel.getByLabel(serviceUI.serviceAddress, { exact: true }).fill(endpoint.base_url);
    await shot('step-1');
    const secret = entryPanel.getByLabel(c.secret, { exact: true });
    await secret.fill('synthetic-setup-secret');
    const saveService = entryPanel.getByRole('button', {
      name: serviceUI.addAndFetch,
      exact: true,
    });
    await expect(saveService).toBeEnabled();
    await expect(entryPanel.getByRole('checkbox', { name: c.ownership, exact: true })).toHaveCount(
      0,
    );
    failedRead = true;
    await saveService.click();
    await expect(entryPanel.getByText(workflow.serviceReady, { exact: true })).toBeVisible();
    await expect(secret).toHaveCount(0);
    await shot('step-2');
    await expect(entryPanel.getByText(serviceUI.retainedCatalog, { exact: true })).toBeVisible();
    await shot('read-failed');
    expect(discoveryRefreshes).toBe(1);
    await entryPanel.getByRole('button', { name: serviceUI.fetchModels, exact: true }).click();
    await expect(entryPanel.getByText(serviceUI.retainedCatalog, { exact: true })).toHaveCount(0);
    expect(discoveryRefreshes).toBe(2);
    for (const name of ['model-a', 'model-b'])
      await entryPanel.locator('.service-key-models').getByLabel(name, { exact: true }).check();
    const rowFor = (name: string) =>
      entryPanel.locator(`.connection-model-batch .connection-model-row[aria-label="${name}"]`);
    for (const name of ['model-a', 'model-b']) {
      const row = rowFor(name);
      if ((await row.locator('details').first().getAttribute('open')) === null) {
        await row.locator('summary').first().click();
      }
      await row
        .getByRole('group', {
          name: (locale === 'zh' ? zhCommon : enCommon).common.nativeServices.title,
          exact: true,
        })
        .getByRole('checkbox', { name: nativeResponse, exact: true })
        .check();
      await row
        .getByRole('group', {
          name: (locale === 'zh' ? zhCommon : enCommon).common.modelTypes.title,
          exact: true,
        })
        .getByRole('checkbox', { name: chatLabel, exact: true })
        .check();
    }
    const rowA = rowFor('model-a');
    await expect(rowA.getByLabel(modelUI.callName, { exact: true })).toHaveValue('demo/model-a-2');
    await shot('step-3');
    await rowA.getByText(modelUI.attachExisting, { exact: true }).click();
    await expect(rowA.getByRole('radio', { name: modelUI.attachExisting })).toBeChecked();
    await shot('name-conflict');
    if (locale === 'zh') await page.setViewportSize({ width: 390, height: 844 });
    await page
      .getByRole('button', { name: c.saveSelectedModels.replace('{{count}}', '2'), exact: true })
      .click();
    await expect(
      page.getByRole('button', {
        name: c.retryUnfinishedModels.replace('{{count}}', '1'),
        exact: true,
      }),
    ).toBeEnabled();
    expect(
      writes.filter(({ path }) => path === '/api/models').map(({ body }) => body.model),
    ).toEqual(['model-b']);
    const issue = rowFor('model-b').getByRole('alert');
    await expect(issue).toContainText(serviceUI.mappingError.replace('{{name}}', 'model-b'));
    await expect(issue).toBeInViewport({ ratio: 0.9 });
    await expect(rowA.getByText(modelUI.noSource, { exact: true })).toHaveCount(0);
    await expect(rowA.getByText(modelUI.sourcePath, { exact: true })).toBeVisible();
    // The route can wrap even on a phone where the rest of the form fits.
    if (locale === 'zh') await page.setViewportSize({ width: 320, height: 844 });
    const firstRoute = rowA.locator('.personal-route__new .personal-route__source').first();
    await expectUpstreamArrow(firstRoute);
    if (locale === 'zh') await page.setViewportSize({ width: 390, height: 844 });
    await shot('partial');
    const retry = page.getByRole('button', {
      name: c.retryUnfinishedModels.replace('{{count}}', '1'),
      exact: true,
    });
    const partialSize = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 900 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
    });
    expect(
      await retry.evaluate((button) => {
        const range = document.createRange();
        range.selectNodeContents(button);
        return range.getClientRects().length;
      }),
    ).toBeLessThanOrEqual(2);
    await retry.click();
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('font-size');
    });
    await page.setViewportSize(partialSize);
    await expect(page.getByText(c.mappingSaved, { exact: true })).toHaveCount(2);
    await expect(
      entryPanel.getByRole('link', { name: serviceUI.viewModels, exact: true }),
    ).toBeInViewport({ ratio: 0.9 });
    await shot('complete');
    await entryPanel.getByRole('button', { name: c.close, exact: true }).click();
    await page.getByRole('button', { name: workflow.addService, exact: true }).click();
    await expect(entryPanel.getByLabel(serviceUI.serviceAddress, { exact: true })).toHaveValue('');
    await expect(secret).toHaveValue('');
    const setup = writes.filter(({ path }) =>
      [
        '/api/connections/setup',
        '/api/connections',
        '/api/endpoints',
        '/api/connections/1/credentials',
        '/api/endpoints/11/keys',
        '/api/connections/1/discovery-sources',
      ].includes(path),
    );
    expect(setup.map(({ path }) => path)).toEqual(['/api/connections/setup']);
    const nativeServices = createOptions.native_service_options.find(
      (row) => row.connector_type === 'openai-compatible',
    )!.native_services;
    expect(setup[0]?.body).toEqual({
      name: 'Browser connection',
      endpoint: {
        source: 'custom',
        connector_type: 'openai-compatible',
        base_url: endpoint.base_url,
        note: 'Browser connection',
        enabled: true,
        native_services: nativeServices,
        rerank_format: '',
      },
      key: {
        ownership_confirmed: true,
        max_concurrency: 0,
        max_rpm: 0,
        secret: 'synthetic-setup-secret',
      },
    });
    expect(
      writes.filter((write) => write.path === '/api/models/51/bindings/batch-receipt'),
    ).toHaveLength(1);
    expect(writes.every((write) => Boolean(write.identity))).toBe(true);
    await assertNoSensitiveBrowserPersistence(page, ['synthetic-setup-secret']);
    expect(errors).toEqual([]);
  });
}
