import { expectUpstreamArrow } from '../service-onboarding';
import { endpointScope } from '../fixtures/resourceScopes';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ServiceProjection } from '../../src/shared/connections';
import type {
  Binding,
  BindingCandidate,
  BindingTargetInput,
  Model,
} from '../../src/user/features/core/types';
import { numberedPage } from './numbered-fixtures';
import { USER_ORIGIN } from './ports';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { expect, test, type Page } from './test';

const cases = [
  { width: 1440, locale: 'en', theme: 'light', create: true },
  { width: 768, locale: 'zh', theme: 'dark', create: false },
  { width: 1440, locale: 'zh', theme: 'light', create: false },
  { width: 1440, locale: 'zh', theme: 'dark', create: false },
  { width: 390, locale: 'zh', theme: 'dark', create: false },
  { width: 390, locale: 'zh', theme: 'light', create: false },
] as const;
const serviceProjection = (): ServiceProjection => ({
  native_services: ['chat_completions', 'responses'],
  model_types: ['chat_completions', 'responses'],
  service_routes: [
    { operation: 'chat_completions', native_service: 'chat_completions', mode: 'native' },
    { operation: 'responses', native_service: 'responses', mode: 'native' },
  ],
  capabilities: { can_bind: true, unavailable_reason: null },
});
const candidate = (index: number): BindingCandidate => ({
  ...serviceProjection(),
  endpoint_key_id: index === 21 ? '112' : index === 22 ? '113' : '111',
  endpoint_base_url: `https://service-${index === 21 ? 12 : 11}.example.test/v1`,
  connector_type: index === 21 ? 'openai-chat-completions' : 'openai-compatible',
  endpoint_note: index === 21 ? 'Service B' : 'Service A',
  endpoint_key_display_head: 'sk-test',
  endpoint_key_display_tail: 'tail',
  endpoint_key_note: index === 22 ? 'Secondary key' : 'Primary key',
  upstream_model_id: `gpt-source-${index === 22 ? 11 : index + 1}`,
  source_types: [index === 21 ? 'manual' : 'automatic'],
});
const binding = (source: BindingCandidate, id: string, ord: number): Binding => {
  return {
    id,
    ord,
    endpoint_key_id: source.endpoint_key_id,
    endpoint_base_url: source.endpoint_base_url,
    connector_type: source.connector_type,
    endpoint_note: source.endpoint_note,
    endpoint_key_display_head: source.endpoint_key_display_head,
    endpoint_key_display_tail: source.endpoint_key_display_tail,
    endpoint_key_note: source.endpoint_key_note,
    upstream_model_id: source.upstream_model_id,
    targets: [
      {
        ...serviceProjection(),
        id: String(Number(id) + 1000),
        revision: '1',
        endpoint_id: source.endpoint_key_id === '112' ? '12' : '11',
        endpoint_key_id: source.endpoint_key_id,
        upstream_model_id: source.upstream_model_id,
        connector_type: source.connector_type,
        configuration_type: 'openai-compatible',
        base_url: source.endpoint_base_url,
        credential_id:
          source.endpoint_key_id === '112'
            ? '212'
            : source.endpoint_key_id === '113'
              ? '213'
              : '211',
        credential_version: '1',
        grant_revision: '1',
      },
    ],
  };
};
const modelPrefix = 'international-document-translation-high-throughput-release-2026-12-';
const original: Model = {
  model_types: ['chat_completions', 'embeddings'],
  id: '101',
  provider: 'team',
  model: 'assistant',
  full_name: 'team/assistant',
  route_strategy: 'ordered',
  transport_rule: 'passthrough',
  silent_retry: false,
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'direct',
  flatten_tool_calls: false,
  revision: '1',
  binding_revision: '1',
  binding_count: '25',
  role_policy: { default_action: 'native', rules: {} },
  created_at: 1700000000,
  updated_at: 1700000001,
};
async function picture(page: Page, name: string, fullPage = true) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (!process.env.NONBIRI_VISUAL_DIR) return;
  const dir = resolve(process.env.NONBIRI_VISUAL_DIR);
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: resolve(dir, `${name}.png`), fullPage });
}
async function fixture(page: Page, empty: boolean, standalone = false, selected = original) {
  let model = { ...selected, binding_count: empty ? '0' : '25' };
  let models: Model[] = empty
    ? []
    : [
        model,
        {
          ...original,
          id: '102',
          provider: 'work',
          model: modelPrefix + 'standard',
          full_name: 'work/' + modelPrefix + 'standard',
          binding_count: '0',
        },
        {
          ...original,
          id: '103',
          provider: 'work',
          model: modelPrefix + 'extended',
          full_name: 'work/' + modelPrefix + 'extended',
          binding_count: '1',
          route_strategy: 'random',
          browse: {
            available_binding_count: '1',
            preview: [
              {
                id: '226',
                model_id: '103',
                model_full_name: 'work/' + modelPrefix + 'extended',
                endpoint_id: '11',
                endpoint_key_id: '111',
                endpoint_base_url: 'https://service-11.example.test/v1',
                connector_type: 'openai-compatible',
                endpoint_note: 'Service A',
                display_head: 'sk-test',
                display_tail: 'tail',
                key_note: 'Primary key',
                upstream_model_id: modelPrefix.repeat(2) + 'extended',
                ord: 0,
                max_concurrency: 0,
                max_rpm: 0,
                state: 'available',
              },
            ],
          },
        },
      ];
  let bindings: Binding[] = empty
    ? []
    : Array.from({ length: 25 }, (_, i) => binding(candidate(i), String(201 + i), i));
  const candidates = Array.from({ length: 23 }, (_, i) => candidate(i));
  const creates: Record<string, unknown>[] = [],
    patches: Record<string, unknown>[] = [];
  const orders: Record<string, unknown>[] = [],
    manual: Record<string, unknown>[] = [];
  const adds: Record<string, unknown>[] = [],
    reads: URL[] = [];
  const keyReads: string[] = [];
  const bindingReads: { revision: string; order: string[] }[] = [];
  const endpoints = ['11', '12'].map((id) => ({
    ...endpointScope,
    id,
    connection_id: id === '11' ? '51' : standalone ? null : '52',
    connector_type: id === '12' ? 'openai-chat-completions' : 'openai-compatible',
    configuration_type: 'openai-compatible',
    native_services: serviceProjection().native_services,
    rerank_format: '',
    base_url: `https://service-${id}.example.test/v1`,
    origin: { kind: 'custom' },
    note: id === '11' ? 'Service A' : 'Service B',
    enabled: true,
    revision: '1',
    key_count: id === '11' ? '2' : '1',
    created_at: 1700000000,
    updated_at: 1700000001,
  }));
  const connections = endpoints
    .filter((row) => row.connection_id)
    .map((row) => ({
      id: row.connection_id,
      name: row.note,
      display_name: row.note,
      primary_entry: { id: row.id, base_url: row.base_url, note: row.note },
      note: '',
      revision: '1',
      entry_count: '1',
      credential_count: '1',
      created_at: row.created_at,
      updated_at: row.updated_at,
    }));
  const removedKeys = new Set<string>();
  const keysFor = (endpointId: string) =>
    (endpointId === '12' ? ['112'] : ['111', '113'])
      .filter((id) => !removedKeys.has(id))
      .map((id) => ({
        id,
        endpoint_id: endpointId,
        credential_id: id === '112' ? '212' : id === '113' ? '213' : '211',
        credential_version: '1',
        grant_revision: '1',
        credential_available: true,
        discovery_source_id: null,
        native_services: serviceProjection().native_services,
        display_head: 'sk-test',
        display_tail: 'tail',
        note: id === '113' ? 'Secondary key' : 'Primary key',
        enabled: true,
        force_store_false: false,
        max_concurrency: 0,
        max_rpm: 0,
        suspension_state: 'none',
        revision: '1',
        created_at: 1700000000,
        updated_at: 1700000001,
      }));
  await page.route(USER_ORIGIN + '/api/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    const input = () => req.postDataJSON() as Record<string, unknown>;
    const identity = () => expect(req.headers()['idempotency-key']).toBeTruthy();
    let body: unknown;
    if (path === '/api/caller-key') {
      await route.fulfill({ json: null, headers: { 'X-Nonbiri-CallerKey-Generation': '0' } });
      return;
    }
    if (path === '/api/models' && req.method() === 'POST') {
      identity();
      creates.push(input());
      model = { ...model, ...input(), full_name: 'team/assistant' };
      models = [model];
      body = model;
    } else if (path === '/api/models') body = numberedPage(models, url.searchParams);
    else if (path === '/api/models/101') {
      if (req.method() === 'PATCH') {
        identity();
        patches.push(input());
        const fields = { ...input() };
        delete fields.expected_revision;
        model = { ...model, ...fields, revision: String(Number(model.revision) + 1) };
        model.full_name = model.provider + '/' + model.model;
        models = models.map((row) => (row.id === model.id ? model : row));
      }
      body = model;
    } else if (path.endsWith('/bindings/order')) {
      identity();
      orders.push(input());
      const ids = input().order as string[];
      bindings = ids.map((id, ord) => ({ ...bindings.find((row) => row.id === id)!, ord }));
      model = { ...model, binding_revision: '2' };
      models = models.map((row) => (row.id === model.id ? model : row));
      body = { binding_revision: '2' };
    } else if (path.endsWith('/bindings/batch-receipt')) {
      identity();
      adds.push(input());
      const selections = input().selections as { targets: BindingTargetInput[] }[];
      const added = selections.map((selection, index) => {
        expect(selection.targets).toHaveLength(1);
        const target = selection.targets[0]!;
        const source = candidates.find(
          (row) =>
            row.endpoint_key_id === target.endpoint_key_id &&
            row.upstream_model_id === target.upstream_model_id,
        );
        expect(source).toBeDefined();
        expect(target.native_services).toEqual(serviceProjection().native_services);
        return binding(source!, String(201 + bindings.length + index), bindings.length + index);
      });
      bindings = [...bindings, ...added];
      model = { ...model, binding_revision: '2', binding_count: String(bindings.length) };
      models = models.map((row) => (row.id === model.id ? model : row));
      body = {
        model_id: model.id,
        binding_revision: '2',
        added_count: String(added.length),
        binding_count: String(bindings.length),
      };
    } else if (path.endsWith('/bindings')) {
      const revision = orders.length || adds.length ? '2' : '1';
      bindingReads.push({ revision, order: bindings.map((row) => row.id) });
      body = { bindings, binding_revision: revision };
    } else if (path.endsWith('/binding-candidates')) {
      reads.push(url);
      const endpointId = url.searchParams.get('endpoint_id');
      const keyId = url.searchParams.get('key_id');
      expect(endpointId).toMatch(/^(11|12)$/);
      expect(endpointId === '12' ? ['112'] : ['111', '113']).toContain(keyId);
      expect(keyReads).toContain(endpointId!);
      let rows = candidates.filter((row) =>
        row.upstream_model_id.includes(url.searchParams.get('q') ?? ''),
      );
      rows = rows.filter((row) => row.endpoint_key_id === keyId);
      const source = url.searchParams.get('source');
      if (source)
        rows = rows.filter((row) => row.source_types.includes(source as 'manual' | 'automatic'));
      body = numberedPage(rows, url.searchParams);
    } else if (/^\/api\/endpoints\/\d+\/keys\/\d+$/.test(path)) {
      const id = path.split('/')[5]!;
      if (req.method() === 'DELETE') {
        removedKeys.add(id);
        await route.fulfill({ status: 204 });
        return;
      }
      body = keysFor(path.split('/')[3]!).find((row) => row.id === id);
    } else if (/^\/api\/endpoints\/\d+$/.test(path)) {
      const endpoint = endpoints.find((row) => row.id === path.split('/')[3])!;
      if (req.method() === 'PATCH') {
        expect(input().expected_revision).toBe(endpoint.revision);
        endpoint.enabled = Boolean(input().enabled);
        endpoint.revision = String(Number(endpoint.revision) + 1);
      }
      body = endpoint;
    } else if (/^\/api\/connections\/\d+$/.test(path)) {
      body = connections.find((row) => row.id === path.split('/')[3]);
    } else if (path === '/api/connections') {
      body = numberedPage(connections, url.searchParams);
    } else if (path === '/api/endpoints' || /^\/api\/connections\/[^/]+\/entries$/.test(path)) {
      const connectionId = path.split('/')[3];
      body = numberedPage(
        path === '/api/endpoints'
          ? endpoints
          : endpoints.filter((row) => row.connection_id === connectionId),
        url.searchParams,
      );
    } else if (path.endsWith('/keys')) {
      const endpointId = path.split('/')[3]!;
      keyReads.push(endpointId);
      body = numberedPage(keysFor(endpointId), url.searchParams);
    } else if (/^\/api\/endpoints\/\d+\/keys\/\d+\/models$/.test(path)) {
      body = {
        evidence: {
          state: 'unknown',
          revision: '1',
          result: null,
          safe_class: 'none',
          observed_at: null,
          count: null,
        },
        automatic_entries: [],
        manual_entries: [],
        next_cursor: null,
        ...(url.searchParams.has('limit')
          ? {}
          : { pagination: numberedPage([], url.searchParams).pagination }),
      };
    } else if (path.endsWith('/models/manual')) {
      identity();
      manual.push(input());
      const entries = input().entries as { upstream_model_id: string; provider: string }[];
      expect(entries).toHaveLength(1);
      const entry = entries[0]!;
      candidates.push({
        ...candidate(0),
        upstream_model_id: entry.upstream_model_id,
        source_types: ['manual'],
      });
      body = {
        entries: [
          {
            id: '301',
            source_type: 'manual',
            upstream_model_id: entry.upstream_model_id,
            provider: entry.provider,
            source_revision: '1',
            pair_revision: '1',
            created_at: 1700000000,
            updated_at: 1700000001,
          },
        ],
      };
    } else {
      await route.fallback();
      return;
    }
    await route.fulfill({ status: req.method() === 'POST' ? 201 : 200, json: body });
  });
  return { creates, patches, orders, manual, adds, reads, keyReads, bindingReads };
}

test('the compact model editor reopens at its heading without dropping a draft', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const state = await fixture(page, true);
  await page.goto(USER_ORIGIN + '/models');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const create = page.getByRole('button', { name: 'Create model', exact: true }).first();
  await create.click();
  const sheet = page.getByRole('dialog', { name: 'Create model' });
  await expect(sheet).toBeVisible();
  const choose = sheet.getByRole('button', { name: /Choose service & key/ });
  await expect(choose).toBeVisible();
  expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await choose.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await sheet.locator('label').filter({ hasText: 'Custom name and sources' }).click();
  const fields = sheet.locator('.model-editor input.core-mono');
  await fields.first().fill('team');
  await fields.nth(1).fill('draft');
  await page.setViewportSize({ width: 390, height: 850 });
  const save = sheet.locator('.model-editor').getByRole('button', { name: 'Save', exact: true });
  for (const zoom of ['1.25', '2']) {
    await page.evaluate((factor) => {
      document.documentElement.style.fontSize = '';
      document.documentElement.style.zoom = factor;
    }, zoom);
    await save.evaluate((el) => el.scrollIntoView({ block: 'end', behavior: 'instant' }));
    await expect(save).toBeInViewport({ ratio: 0.99 });
    await expect(save).toBeEnabled();
    await save.focus();
    await expect(save).toBeFocused();
  }
  await page.evaluate(() => {
    document.documentElement.style.zoom = '';
    document.documentElement.style.fontSize = '200%';
  });
  await page.setViewportSize({ width: 667, height: 320 });
  await sheet
    .locator('.model-editor')
    .getByRole('button', { name: 'Save', exact: true })
    .scrollIntoViewIfNeeded();
  await page.keyboard.press('Escape');
  await expect(create).toBeFocused();
  await create.click();
  const heading = sheet.getByRole('heading', { name: 'Create model' });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect(fields.first()).toHaveValue('team');
  await expect(fields.nth(1)).toHaveValue('draft');
  expect(state.creates).toHaveLength(0);
});

// Read the painted lines across text nodes, including any inserted word breaks.
function paintedLines(el: Element) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const rows = new Map<number, string>();
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? '';
    for (let index = 0; index < text.length; index++) {
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      const y = Math.round(range.getBoundingClientRect().top);
      rows.set(y, (rows.get(y) ?? '') + text[index]);
    }
  }
  return [...rows.values()];
}

for (const { provider, rows } of [
  { provider: 'team', rows: ['team/assistant'] },
  { provider: 'playground', rows: ['playground/', 'assistant'] },
]) {
  test(`call name for ${provider} wraps only as needed and copies intact`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    const fullName = provider + '/' + original.model;
    await fixture(page, true, false, { ...original, provider, full_name: fullName });
    await page.goto(USER_ORIGIN + '/models?model_id=101');
    const title = page.getByRole('heading', { name: fullName, exact: true });
    await expect(title).toBeVisible();
    await page.evaluate(async () => {
      document.documentElement.style.fontSize = '32px';
      await document.fonts.ready;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            document.body.dataset.copied = text;
          },
        },
      });
    });
    const lines = await title.evaluate(paintedLines);
    expect(lines).toEqual(rows);
    expect(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const actions = page.locator('.model-detail-actions');
    const clipped = await actions
      .locator('button')
      .evaluateAll((els) =>
        els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
      );
    expect(clipped).toEqual([]);
    await actions.locator('.nb-copy-value button').click();
    await expect(page.locator('body')).toHaveAttribute('data-copied', fullName);
    await expect(title).toHaveText(fullName);
  });
}

test('manages an embedded endpoint while a key is focused on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  await fixture(page, true);
  const focused = '/endpoints?connection_id=51&endpoint_id=11&focus_key_id=111';
  await page.goto(USER_ORIGIN + focused);
  const section = page
    .locator(
      '.services-detail.services-detail--enabled, .services-detail.services-detail--disabled',
    )
    .last();
  const more = section.getByRole('button', { name: 'More actions', exact: true });
  for (const enabled of [false, true]) {
    await more.click();
    const action = page.getByRole('menuitem', {
      name: enabled ? 'Enable endpoint' : 'Disable endpoint',
    });
    const write = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/endpoints/11') && response.request().method() === 'PATCH',
    );
    await action.click();
    expect((await write).request().postDataJSON()).toMatchObject({
      enabled,
      expected_revision: enabled ? '2' : '1',
    });
    await expect(section).toHaveClass(
      new RegExp('services-detail--' + (enabled ? 'enabled' : 'disabled')),
    );
  }
  await section.getByRole('button', { name: /Add key/ }).click();
  const adding = section.getByRole('region', { name: 'Add key', exact: true });
  await expect(adding).toBeVisible();
  await adding.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(adding).toBeHidden();
  await expect(page).toHaveURL(USER_ORIGIN + focused);
  const row = section
    .getByRole('row')
    .filter({ has: page.getByText('Primary key', { exact: true }) });
  await row.getByRole('button', { name: /More actions/ }).click();
  await expect(
    page.getByRole('menuitem', { name: 'Delete key from service…', exact: true }),
  ).toBeVisible();
  await page.getByRole('menuitem', { name: 'Remove key from endpoint…', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  const deletion = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/endpoints/11/keys/111') &&
      response.request().method() === 'DELETE',
  );
  await dialog.getByRole('button', { name: 'Remove key from endpoint', exact: true }).click();
  expect((await deletion).status()).toBe(204);
  await expect(page).toHaveURL(USER_ORIGIN + '/endpoints?connection_id=51&endpoint_id=11');
  await expect(section.getByText('Secondary key', { exact: true })).toBeVisible();
  await expect(section.getByText('Primary key', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('model source controls fit their panel when text is enlarged', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const state = await fixture(page, true);
  await page.goto(USER_ORIGIN + '/models?model_id=101');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  const picker = page.locator('.personal-binding-picker');
  const browse = picker.locator('.personal-binding-picker__browse');
  const results = picker.locator('.personal-binding-picker__models');
  await expect(browse.getByRole('searchbox')).toHaveAccessibleDescription(
    'Endpoint name or address',
  );
  await browse.getByRole('button', { name: /Service A/ }).click();
  await expect(browse.getByRole('searchbox')).toHaveAccessibleDescription(
    'Key name or visible prefix/suffix',
  );
  await browse.getByRole('button', { name: /Primary key/ }).click();
  const selected = results.getByRole('checkbox', { name: /gpt-source-1\b/ }).first();
  await expect(selected).toBeEnabled();
  await selected.check();
  for (const width of [768, 320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(
      (size) => {
        document.documentElement.style.fontSize = size + 'px';
      },
      width === 1440 ? 16 : 32,
    );
    const left = (await browse.boundingBox())!;
    const right = (await results.boundingBox())!;
    if (width === 1440) expect(right.x).toBeGreaterThanOrEqual(left.x + left.width - 1);
    else expect(right.y).toBeGreaterThanOrEqual(left.y + left.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const controls = results.locator(
      '.nb-seg label, .nb-seg label > span, summary strong, a.nb-btn',
    );
    expect(
      await controls.evaluateAll((nodes) =>
        nodes
          .filter((el) => el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.textContent),
      ),
    ).toEqual([]);
    await expect(selected).toBeChecked();
    if (width === 320) {
      const arrows = results.locator('.nb-pager__stepper > button');
      await expect(arrows).toHaveCount(2);
      await page.evaluate(() => {
        document.documentElement.style.zoom = '2';
      });
      const prev = (await arrows.first().boundingBox())!;
      const next = (await arrows.last().boundingBox())!;
      expect(prev.x + prev.width).toBeLessThanOrEqual(next.x);
      expect(prev.width).toBeGreaterThanOrEqual(40);
      expect(next.width).toBeGreaterThanOrEqual(40);
      expect(next.x + next.width).toBeLessThanOrEqual(width);
      await arrows.last().click();
      await expect(results.getByRole('checkbox', { name: /gpt-source-21\b/ })).toBeVisible();
      await arrows.first().click();
      await expect(selected).toBeChecked();
      await page.evaluate(() => {
        document.documentElement.style.zoom = '';
      });
      const selection = page.locator('.core-selection-list > li');
      const details = selection.locator('summary');
      await details.click();
      const choices = selection.locator('.nb-choice-row strong');
      await expect(choices).toHaveText(['Chat completions', 'Responses']);
      for (const label of await choices.all()) {
        const lines = await label.evaluate(paintedLines);
        for (const word of (await label.innerText()).split(/\s+/))
          expect(lines.some((line) => line.includes(word))).toBe(true);
      }
      const responses = selection.getByRole('checkbox', { name: 'Responses' });
      await expect(responses).not.toBeChecked();
      await choices.last().click();
      await expect(responses).toBeChecked();
      await details.click();
      await details.click();
      await expect(responses).toBeChecked();
      await responses.press('Space');
      await expect(responses).not.toBeChecked();
    }
  }
  await results
    .getByRole('radio', { name: 'Manually added', exact: true })
    .locator('xpath=ancestor::label[1]')
    .click();
  await expect.poll(() => state.reads.at(-1)?.searchParams.get('source')).toBe('manual');
  await results
    .getByRole('radio', { name: 'All models', exact: true })
    .locator('xpath=ancestor::label[1]')
    .click();
  await expect(selected).toBeChecked();
  await selected.uncheck();
  await expect(selected).not.toBeChecked();
  expect(state.adds).toEqual([]);
});

test('call combination controls fit an expanded source list and preserve API choices', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 840 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const state = await fixture(page, true);
  await page.goto(USER_ORIGIN + '/models?model_id=101');
  const combinations = page.locator('.model-call-combinations');
  await combinations
    .locator('summary')
    .filter({ hasText: 'Configure sources by call type' })
    .click();
  await combinations.locator('summary').filter({ hasText: 'Add call combination' }).click();
  await combinations.locator('summary').filter({ hasText: 'Add model sources' }).click();
  const picker = combinations.locator('.personal-binding-picker');
  await picker.getByRole('button', { name: /Service A/ }).click();
  await picker.getByRole('button', { name: /Primary key/ }).click();
  await picker.getByRole('checkbox', { name: /gpt-source-1\b/ }).check();
  await picker.getByRole('checkbox', { name: /gpt-source-2\b/ }).check();
  await combinations.locator('summary').filter({ hasText: 'Choose APIs in bulk' }).click();
  const apply = combinations.getByRole('button', {
    name: 'Apply to targets without selected APIs',
  });
  const save = combinations.getByRole('button', { name: 'Add call combination', exact: true });
  const first = combinations.getByRole('group', {
    name: '1. Service A · Primary key · sk-test…tail #111',
    exact: true,
  });
  const second = combinations.getByRole('group', {
    name: '2. Service A · Primary key · sk-test…tail #111',
    exact: true,
  });
  const down = first.getByRole('button', { name: 'Move down' });
  const remove = first.getByRole('button', { name: 'Remove target' });
  const keyPath = picker.getByRole('button', { name: /^Keys · Primary key · sk-test…tail #111$/ });
  for (const [width, size] of [
    [320, 16],
    [390, 16],
    [320, 32],
  ] as const) {
    await page.setViewportSize({ width, height: 840 });
    await page.evaluate((px) => {
      document.documentElement.style.fontSize = px + 'px';
    }, size);
    const pathLines = await keyPath.evaluate(paintedLines);
    for (const word of ['Keys', 'Primary', 'key', '#111'])
      expect(pathLines.some((line) => line.includes(word))).toBe(true);
    for (const button of [apply, save, down, remove]) {
      await expect(button).toBeVisible();
      expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const lines = await button.evaluate(paintedLines);
      for (const word of (await button.innerText()).split(/\s+/))
        expect(lines.some((line) => line.includes(word))).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await first.getByRole('checkbox', { name: 'Chat completions' }).uncheck();
  await expect(save).toBeDisabled();
  await apply
    .locator('xpath=ancestor::details[1]')
    .getByRole('checkbox', { name: 'Responses' })
    .check();
  await apply.click();
  await expect(first.getByRole('checkbox', { name: 'Responses' })).toBeChecked();
  await expect(second.getByRole('checkbox', { name: 'Responses' })).not.toBeChecked();
  await down.click();
  await expect(first).toContainText('gpt-source-2');
  await remove.click();
  await expect(first).toContainText('gpt-source-1');
  await expect(first.getByRole('checkbox', { name: 'Responses' })).toBeChecked();
  await first.getByRole('checkbox', { name: 'Chat completions' }).check();
  await save.click();
  await expect(first).toHaveCount(0);
  await expect(save).toBeDisabled();
  expect(state.adds).toHaveLength(1);
});

test('manual model entry keeps the original retry readable and bound to its operation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 840 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const state = await fixture(page, true);
  const attempted: string[] = [];
  const checked: string[] = [];
  await page.route('**/api/resource-operation-status', (route) => {
    checked.push(route.request().postDataJSON().operation_key);
    return route.fulfill({ json: { status: 'not_recorded' } });
  });
  await page.route('**/models/manual', (route) => {
    attempted.push(route.request().headers()['idempotency-key']!);
    if (attempted.length > 1) return route.fallback();
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{' });
  });
  await page.goto(USER_ORIGIN + '/models?model_id=101');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  const picker = page.locator('.personal-binding-picker');
  await picker.getByRole('button', { name: /Service A/ }).click();
  await picker.getByRole('button', { name: /Primary key/ }).click();
  const panel = picker.locator('details').filter({ hasText: 'Add a model manually' });
  await panel.locator('summary').click();
  await panel.getByRole('textbox', { name: 'Service model name' }).fill('typed-model');
  await panel.getByRole('button', { name: 'Add by name' }).click();
  const retry = panel.getByRole('button', { name: 'Retry the original action' });
  await expect(retry).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Check again' })).toBeVisible();
  expect(attempted).toHaveLength(1);
  expect(attempted[0]).toBeTruthy();
  expect(checked).toEqual(attempted);
  expect(await retry.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const lines = await retry.evaluate(paintedLines);
  for (const word of ['Retry', 'original', 'action'])
    expect(lines.some((line) => line.includes(word))).toBe(true);
  await retry.click();
  await expect(picker.getByRole('checkbox', { name: /typed-model/ })).toBeChecked();
  expect(attempted).toEqual([attempted[0], attempted[0]]);
  expect(checked).toEqual(attempted);
  expect(state.manual).toHaveLength(1);
  expect(state.adds).toHaveLength(0);
});

test('model sources keep key names, order controls and manual actions readable at twice the font size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 840 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const state = await fixture(page, false);
  await page.goto(USER_ORIGIN + '/models?model_id=101');
  const rows = page.locator('.core-binding-list .core-binding-row');
  const second = rows.nth(1);
  await expect(second).toContainText('gpt-source-2');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  for (const width of [768, 320]) {
    await page.setViewportSize({ width, height: 840 });
    const path = second.locator('.model-source-main');
    expect(
      await path.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    const buttons = second.locator('.nb-actions > button');
    await expect(buttons).toHaveCount(2);
    expect(
      await buttons.evaluateAll((els) =>
        els.every((e) => e.clientWidth >= 40 && e.scrollWidth <= e.clientWidth + 1),
      ),
    ).toBe(true);
  }
  await second.locator('.nb-actions > button').first().click();
  await expect(rows.first()).toContainText('gpt-source-2');
  await rows.first().locator('.nb-actions > button').nth(1).click();
  await expect(second).toContainText('gpt-source-2');
  expect(state.orders).toHaveLength(0);

  const picker = page.locator('.personal-binding-picker');
  await picker.getByRole('button', { name: /Service A/ }).click();
  await picker.getByRole('button', { name: /Primary key/ }).click();
  const manage = picker.getByRole('link', { name: '管理此密钥的模型' });
  await expect(manage).toBeVisible();
  const lines = await manage.evaluate(paintedLines);
  expect(lines.join('')).toBe('管理此密钥的模型');
  for (const term of ['管理', '密钥', '模型'])
    expect(lines.some((line) => line.includes(term))).toBe(true);
  expect(await manage.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('keeps a full source query and selected models through invalid searches and a return visit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const state = await fixture(page, true);
  await page.goto(USER_ORIGIN + '/models?model_id=101');
  const picker = page.locator('.personal-binding-picker');
  const browse = picker.locator('.personal-binding-picker__browse');
  const results = picker.locator('.personal-binding-picker__models');
  for (const input of [
    picker.getByRole('searchbox', { name: 'Search service names' }),
    browse.getByRole('searchbox'),
  ]) {
    const long = 'a'.repeat(129);
    await input.fill(long);
    await expect(input).toHaveValue(long);
    await expect(input).toHaveAccessibleDescription(/128/);
    await input.fill('');
  }
  await browse.getByRole('button', { name: /Service A/ }).click();
  await browse.getByRole('button', { name: /Primary key/ }).click();
  const model = results.getByRole('searchbox');
  await model.fill('gpt-source-17');
  await results.getByRole('checkbox', { name: /gpt-source-17/ }).check();
  const selected = page.locator('.core-selection-list');
  await expect(selected).toContainText('gpt-source-17');
  const full = 'm'.repeat(511) + '🐬';
  await model.fill(' ' + full + ' ');
  await model.press('Enter');
  await expect.poll(() => state.reads.at(-1)?.searchParams.get('q')).toBe(full);
  await expect(results.getByText(/No matching models/)).toBeVisible();
  await model.fill(full + 'X');
  await expect(model).toHaveValue(full + 'X');
  await expect(model).toHaveAccessibleDescription(/512/);
  await expect(results.getByRole('button', { name: 'Search', exact: true })).toBeDisabled();
  const keys = browse.getByRole('searchbox');
  await keys.fill('two\tcolumns');
  await expect(keys).toHaveAccessibleDescription(/tab/i);
  await results.getByRole('link', { name: "Manage this key's models" }).click();
  await page.getByRole('link', { name: 'Back to model sources' }).click();
  await expect(model).toHaveValue(full + 'X');
  await expect(keys).toHaveAccessibleDescription(/tab/i);
  await expect(selected).toContainText('gpt-source-17');
  await expect(results.getByRole('checkbox')).toHaveCount(0);
  await keys.fill('');
  await model.fill('');
  await expect(results.getByRole('checkbox', { name: /gpt-source-17/ })).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(state.adds).toEqual([]);
});

for (const kind of ['service', 'standalone'] as const) {
  test(`restores the selected model sources after managing a ${kind} endpoint`, async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    const state = await fixture(page, true, kind === 'standalone');
    const modelPath = '/models?model_id=101&page=2&q=assistant';
    await page.goto(USER_ORIGIN + modelPath);
    const picker = page.locator('.personal-binding-picker');
    const browse = picker.locator('.personal-binding-picker__browse');
    const modelList = picker.locator('.personal-binding-picker__models');
    const modelSearch = modelList.getByRole('searchbox');
    const serviceSearch = picker.getByRole('searchbox', {
      name: 'Search service names',
      exact: true,
    });
    await serviceSearch.fill('Service');
    const serviceFilter = picker.getByRole('combobox', { name: 'Filter by service', exact: true });
    if (kind === 'service') {
      await serviceFilter.selectOption('52');
    } else {
      await browse.getByRole('searchbox').fill('Service B');
      await browse.getByRole('button', { name: /Service B/ }).click();
    }
    await expect(modelSearch).toBeVisible();
    await modelSearch.fill('gpt-source-22');
    const manual = modelList.getByRole('radio', { name: 'Manually added', exact: true });
    await manual.locator('xpath=ancestor::label[1]').click();
    const candidate = modelList.getByRole('checkbox', { name: /gpt-source-22/ });
    await candidate.check();
    const selectedSources = page.locator('.core-selection-list');
    await expect(selectedSources).toContainText('gpt-source-22');
    const callTypes = selectedSources.locator('summary').filter({ hasText: 'Call types' });
    await callTypes.click();
    const chat = selectedSources.getByRole('checkbox', { name: 'Chat completions', exact: true });
    const responses = selectedSources.getByRole('checkbox', { name: 'Responses', exact: true });
    await expect(chat).toBeChecked();
    await expect(responses).not.toBeChecked();
    await responses.check();
    await chat.uncheck();
    await picker
      .locator('.personal-binding-picker__path')
      .getByRole('button', { name: /Endpoints/ })
      .click();
    const originalSearch = kind === 'standalone' ? 'Service B' : '';
    const manage = modelList.getByRole('link', { name: "Manage this key's models" });
    for (const returnBy of ['interface', 'history']) {
      await manage.click();
      const pairPath =
        kind === 'standalone'
          ? '/endpoints/12?focus_key_id=112'
          : '/endpoints?connection_id=52&endpoint_id=12&focus_key_id=112';
      await expect(page).toHaveURL(USER_ORIGIN + pairPath);
      await expect(page.getByRole('link', { name: 'Back to all keys' })).toBeVisible();
      const back = page.getByRole('link', { name: 'Back to model sources' });
      await expect(back).toHaveAttribute('href', modelPath);
      if (returnBy === 'history') await page.goBack();
      else await back.click();
      await expect(page).toHaveURL(USER_ORIGIN + modelPath);
      await expect(serviceSearch).toHaveValue('Service');
      await expect(browse.getByRole('searchbox')).toHaveValue(originalSearch);
      await expect(modelSearch).toHaveValue('gpt-source-22');
      await expect(manual).toBeChecked();
      await expect(candidate).toBeChecked();
      await expect(selectedSources).toContainText('gpt-source-22');
      await callTypes.click();
      await expect(
        selectedSources.getByRole('checkbox', { name: 'Responses', exact: true }),
      ).toBeChecked();
      await expect(
        selectedSources.getByRole('checkbox', { name: 'Chat completions', exact: true }),
      ).not.toBeChecked();
      if (kind === 'service') await expect(serviceFilter).toHaveValue('52');
    }
    expect(state.adds).toHaveLength(0);
  });
}

for (const scenario of cases) {
  test(`model layout and source actions ${scenario.width} ${scenario.locale} ${scenario.theme}`, async ({
    page,
  }) => {
    const copy = JSON.parse(
      await readFile(resolve(process.cwd(), `src/user/i18n/${scenario.locale}.json`), 'utf8'),
    ).user;
    const core = (key: string) => copy.core[key] as string;
    const text = copy.models;
    const bindingCopy = JSON.parse(
      await readFile(
        resolve(
          process.cwd(),
          `src/user/features/core/models/binding-copy/${scenario.locale}.json`,
        ),
        'utf8',
      ),
    );
    const nativeServices = JSON.parse(
      await readFile(
        resolve(process.cwd(), `src/shared/i18n/common/${scenario.locale}.json`),
        'utf8',
      ),
    ).common.modelTypes;
    const guard = collectConsoleViolations(page);
    const failedRoutes: string[] = [];
    page.on('response', (response) => {
      if (response.status() >= 400) failedRoutes.push(new URL(response.url()).pathname);
    });
    await page.setViewportSize({ width: scenario.width, height: 900 });
    await page.addInitScript(({ locale, theme }) => {
      localStorage.setItem('nb.lang', locale);
      localStorage.setItem('nb.theme', theme);
    }, scenario);
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'level6');
    const state = await fixture(page, scenario.create);
    await page.goto(USER_ORIGIN + '/models');
    if (scenario.create) {
      await expect(page.getByText(text.emptyBody)).toBeVisible();
      await expect(page.getByRole('link', { name: text.addService })).toHaveAttribute(
        'href',
        '/endpoints?quickstart=1',
      );
      await picture(page, '1440-en-light-empty');
      await page
        .getByRole('button', { name: core('models.create'), exact: true })
        .first()
        .click();
      await page
        .getByRole('radio', { name: core('modelsCreate.customTab'), exact: true })
        .locator('xpath=ancestor::label[1]')
        .click();
      await page
        .locator('.model-editor')
        .getByRole('textbox', { name: core('models.provider'), exact: true })
        .fill('team');
      await page
        .getByRole('textbox', { name: core('models.model'), exact: true })
        .fill('assistant');
      await page
        .locator('.model-editor')
        .getByRole('button', { name: core('common.save'), exact: true })
        .click();
      await expect(
        page.getByRole('searchbox', { name: bindingCopy.searchServices, exact: true }),
      ).toBeFocused();
      expect(state.reads).toHaveLength(0);
      expect(state.keyReads).toHaveLength(0);
      expect(state.creates[0]).toMatchObject({
        model_types: ['chat_completions'],
        route_strategy: 'cache_balanced',
        silent_retry: false,
        flatten_tool_calls: false,
        transport_rule: 'passthrough',
        role_policy: { default_action: 'native', rules: {} },
      });
      const picker = page.locator('.personal-binding-picker');
      const serviceFilter = picker.getByRole('combobox', {
        name: bindingCopy.filterService,
        exact: true,
      });
      await expect(serviceFilter).toBeVisible();
      await picker
        .locator('.personal-binding-picker__browse')
        .getByRole('button', { name: /Service A/ })
        .click();
      await picker
        .locator('.personal-binding-picker__browse')
        .getByRole('button', { name: /Primary key/ })
        .click();
      const results = picker.getByRole('region', { name: bindingCopy.models, exact: true });
      await expect(results.locator('.personal-binding-picker__model')).toHaveCount(20);
      await results.getByRole('combobox').selectOption('10');
      await expect(results.locator('.personal-binding-picker__model')).toHaveCount(10);
      await results.getByRole('button', { name: /Next|下一页/ }).click();
      await results.getByRole('checkbox', { name: /gpt-source-11\b/ }).check();
      await results.getByRole('link', { name: bindingCopy.managePair, exact: true }).click();
      await page.getByRole('link', { name: 'Back to model sources' }).click();
      await expect(results.getByRole('checkbox', { name: /gpt-source-11\b/ })).toBeChecked();
      await expect(results.locator('.personal-binding-picker__model')).toHaveCount(10);
      await expect(results.getByRole('checkbox', { name: /gpt-source-1\b/ })).toHaveCount(0);
      await results
        .getByRole('searchbox', { name: bindingCopy.searchModels, exact: true })
        .fill('gpt-source-1');
      await expect.poll(() => state.reads.at(-1)?.searchParams.get('page')).toBe('1');
      await expect(results.getByRole('checkbox', { name: /gpt-source-11\b/ })).toBeChecked();
      await serviceFilter.selectOption('52');
      await expect(results.locator('.personal-binding-picker__model')).toHaveCount(1);
      await results
        .getByRole('radio', { name: bindingCopy.manual, exact: true })
        .locator('xpath=ancestor::label[1]')
        .click();
      await expect.poll(() => state.reads.at(-1)?.searchParams.get('source')).toBe('manual');
      await expect(
        results.getByRole('link', { name: bindingCopy.managePair, exact: true }),
      ).toHaveAttribute('href', '/endpoints?connection_id=52&endpoint_id=12&focus_key_id=112');
      expect(state.adds).toHaveLength(0);
      await results.getByRole('checkbox', { name: /gpt-source-22\b/ }).check();
      await serviceFilter.selectOption('51');
      await picker
        .locator('.personal-binding-picker__browse')
        .getByRole('button', { name: /Secondary key/ })
        .click();
      await results
        .getByRole('radio', { name: bindingCopy.allModels, exact: true })
        .locator('xpath=ancestor::label[1]')
        .click();
      await results.getByRole('checkbox', { name: /gpt-source-11\b/ }).check();
      await picker
        .locator('.personal-binding-picker__path')
        .getByRole('button', { name: new RegExp('^' + bindingCopy.keys) })
        .click();
      await picker
        .locator('.personal-binding-picker__browse')
        .getByRole('button', { name: /Primary key/ })
        .click();
      await results
        .getByRole('searchbox', { name: bindingCopy.searchModels, exact: true })
        .fill('gpt-source-11');
      await expect(results.getByRole('checkbox', { name: /gpt-source-11\b/ })).toBeChecked();
      const manualEntry = results.locator('details').filter({
        has: page.locator('summary').getByText(bindingCopy.addManual, { exact: true }),
      });
      await manualEntry.locator(':scope > summary').click();
      await manualEntry
        .getByRole('textbox', { name: text.modelName, exact: true })
        .fill('typed-model');
      await manualEntry
        .getByRole('button', { name: core('endpoints.manualAdd'), exact: true })
        .click();
      await expect(manualEntry.getByText(text.manualSaved, { exact: true })).toBeVisible();
      expect(state.manual).toEqual([
        { entries: [{ upstream_model_id: 'typed-model', provider: '' }] },
      ]);
      await expect(results.getByRole('checkbox', { name: /typed-model/ })).toBeChecked();
      const selections = page.locator('.core-selection-list > li');
      await expect(selections).toHaveCount(4);
      for (const selection of await selections.all()) {
        await selection.locator('summary').filter({ hasText: bindingCopy.calls }).click();
      }
      const addSelected = page.getByRole('button', {
        name: core('models.addSelected').replace('{{count}}', '4'),
        exact: true,
      });
      await expect(addSelected).toBeEnabled();
      const firstSelection = selections.filter({ hasText: 'Primary key' }).filter({
        has: page.getByText('gpt-source-11', { exact: true }),
      });
      const chatChoice = firstSelection.getByRole('checkbox', {
        name: nativeServices.chat_completions,
        exact: true,
      });
      await expect(chatChoice).toBeChecked();
      await expect(
        firstSelection.getByRole('checkbox', { name: nativeServices.responses, exact: true }),
      ).not.toBeChecked();
      await chatChoice.uncheck();
      await expect(addSelected).toBeDisabled();
      for (const selection of await selections.all()) {
        for (const service of ['chat_completions', 'responses'] as const) {
          await selection
            .getByRole('checkbox', { name: nativeServices[service], exact: true })
            .check();
        }
      }
      await addSelected.click();
      await expect.poll(() => state.adds.length).toBe(1);
      expect(state.adds[0]).toMatchObject({
        expected_binding_revision: '1',
        selections: [
          {
            targets: [
              {
                endpoint_key_id: '111',
                upstream_model_id: 'gpt-source-11',
                native_services: ['chat_completions', 'responses'],
              },
            ],
          },
          {
            targets: [
              {
                endpoint_key_id: '112',
                upstream_model_id: 'gpt-source-22',
                native_services: ['chat_completions', 'responses'],
              },
            ],
          },
          {
            targets: [
              {
                endpoint_key_id: '113',
                upstream_model_id: 'gpt-source-11',
                native_services: ['chat_completions', 'responses'],
              },
            ],
          },
          {
            targets: [
              {
                endpoint_key_id: '111',
                upstream_model_id: 'typed-model',
                native_services: ['chat_completions', 'responses'],
              },
            ],
          },
        ],
      });
      await expect
        .poll(() => state.bindingReads.at(-1))
        .toEqual({ revision: '2', order: ['201', '202', '203', '204'] });
      expect(state.manual).toHaveLength(1);
      await expect(results.getByRole('checkbox', { name: /typed-model/ })).toBeDisabled();
      await picture(page, '1440-en-light-sources');
    } else {
      await expect(page.locator('.nb-table tbody tr')).toHaveCount(3);
      await expectUpstreamArrow(page.locator('.personal-route__destination'));
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async (text: string) => {
              document.body.dataset.copied = text;
            },
          },
        });
      });
      for (const suffix of ['standard', 'extended']) {
        const expected = 'work/' + modelPrefix + suffix;
        const name = page.getByRole('button', { name: expected, exact: true });
        await expect(name).toBeVisible();
        expect(
          await name.evaluate(
            (node) =>
              node.scrollWidth <= node.clientWidth + 1 &&
              node.scrollHeight <= node.clientHeight + 1,
          ),
        ).toBe(true);
        await page.locator('tr').filter({ has: name }).locator('.nb-copy-value button').click();
        await expect(page.locator('body')).toHaveAttribute('data-copied', expected);
      }
      await picture(page, `${scenario.width}-zh-${scenario.theme}-list`);
      if (scenario.width === 768)
        await page.locator('.nb-table tbody tr').first().locator('[data-cell=meta]').click();
      else {
        const edit = page
          .locator('.nb-table tbody tr')
          .first()
          .getByRole('button', { name: text.open, exact: true });
        await edit.focus();
        await page.keyboard.press('Enter');
      }
      const rows = page.locator('.core-binding-list .core-binding-row');
      await expect(rows).toHaveCount(20);
      await rows
        .first()
        .getByRole('button', { name: core('models.moveDown'), exact: true })
        .click();
      await expect(rows.first()).toContainText('gpt-source-2');
      await page.getByRole('button', { name: core('models.saveOrder'), exact: true }).click();
      await expect.poll(() => state.orders.length).toBe(1);
      const savedOrder = ['202', '201', ...Array.from({ length: 23 }, (_, i) => String(203 + i))];
      expect(state.orders[0]).toEqual({
        expected_binding_revision: '1',
        order: savedOrder,
        response: 'receipt',
      });
      await expect
        .poll(() => state.bindingReads.at(-1))
        .toEqual({
          revision: '2',
          order: savedOrder,
        });
      await expect(rows).toHaveCount(20);
      await expect(rows.first()).toContainText('gpt-source-2');
      await picture(page, `${scenario.width}-zh-${scenario.theme}-sources`);
    }
    await page.getByRole('button', { name: core('models.editModel'), exact: true }).click();
    await page.locator('summary').filter({ hasText: text.advanced }).click();
    await page
      .locator('.model-editor')
      .getByRole('textbox', { name: core('models.provider'), exact: true })
      .fill('changed');
    await page
      .getByRole('radio', { name: core('models.random'), exact: true })
      .locator('xpath=ancestor::label[1]')
      .click();
    await page
      .getByRole('switch', { name: core('models.silentRetry'), exact: true })
      .locator('xpath=ancestor::label[1]')
      .click();
    await page
      .getByRole('switch', { name: core('models.flattenTools'), exact: true })
      .locator('xpath=ancestor::label[1]')
      .click();
    await page
      .getByRole('radio', {
        name: scenario.locale === 'en' ? 'Always fetch as a stream' : '总是用流式取回',
        exact: true,
      })
      .locator('xpath=ancestor::label[1]')
      .click();
    await picture(page, `${scenario.width}-${scenario.locale}-${scenario.theme}-advanced`);
    await page.getByRole('button', { name: core('common.save'), exact: true }).click();
    await expect.poll(() => state.patches.length).toBe(1);
    expect(state.patches[0]).toMatchObject({
      expected_revision: '1',
      provider: 'changed',
      route_strategy: 'random',
      silent_retry: true,
      flatten_tool_calls: true,
      transport_rule: 'force_stream',
    });
    await page.getByRole('button', { name: core('models.editModel'), exact: true }).click();
    const editor = page.locator('.model-editor');
    const types = editor.getByRole('group', { name: /Model types|模型类型/ });
    const chat = types.getByRole('checkbox', {
      name: nativeServices.chat_completions,
      exact: true,
    });
    const responses = types.getByRole('checkbox', { name: nativeServices.responses, exact: true });
    const embeddings = types.getByRole('checkbox', { name: /Embeddings|向量化/ });
    const images = types.getByRole('checkbox', { name: /Image generation|图像生成/ });
    await expect(chat).toBeChecked();
    await expect(responses).not.toBeChecked();
    await expect(embeddings).toBeChecked({ checked: !scenario.create });
    await images.check();
    await editor.getByRole('button', { name: core('common.cancel'), exact: true }).click();
    await page.getByRole('button', { name: core('models.editModel'), exact: true }).click();
    await expect(images).not.toBeChecked();
    await chat.uncheck();
    await responses.uncheck();
    await embeddings.uncheck();
    await images.check();
    const advanced = editor
      .locator('.nb-fold')
      .filter({ has: page.locator('summary', { hasText: text.advanced }) });
    if (!(await advanced.evaluate((element) => (element as HTMLDetailsElement).open))) {
      await advanced.locator(':scope > summary').click();
    }
    await expect(
      editor.getByRole('switch', { name: core('models.silentRetry'), exact: true }),
    ).toBeVisible();
    await expect(
      editor.getByRole('switch', { name: core('models.flattenTools'), exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole('radio', { name: core('models.cacheBalanced'), exact: true })
      .locator('xpath=ancestor::label[1]')
      .click();
    await types.scrollIntoViewIfNeeded();
    await picture(
      page,
      String(scenario.width) + '-' + scenario.locale + '-' + scenario.theme + '-image-types',
      false,
    );
    await editor.getByRole('button', { name: core('common.save'), exact: true }).click();
    await expect.poll(() => state.patches.length).toBe(2);
    expect(state.patches[1]).toMatchObject({
      model_types: ['images_generations'],
      route_strategy: 'cache_balanced',
    });
    await page.getByRole('button', { name: core('models.editModel'), exact: true }).click();
    await expect(images).toBeChecked();
    await expect(chat).not.toBeChecked();
    await expect(responses).not.toBeChecked();
    await expect(embeddings).not.toBeChecked();
    await expect(
      page.getByRole('radio', { name: core('models.cacheBalanced'), exact: true }),
    ).toBeChecked();
    expect(failedRoutes).toEqual([]);
    guard.assertNone();
  });
}
