import { credentialGrant, endpointScope } from '../fixtures/resourceScopes';
import {
  assertNoSensitiveBrowserPersistence,
  collectConsoleViolations,
  installURLPersistenceObserver,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
} from './support';
import { USER_ORIGIN } from './ports';
import { expect, test } from './test';
import { numberedPage } from './numbered-fixtures';

const EPHEMERAL_MARKER = 'resource-return-browser-marker';

const endpoint = {
  ...endpointScope,
  id: '11',
  connection_id: '11',
  configuration_type: 'openai-compatible',
  native_services: ['chat_completions'],
  rerank_format: '',
  connector_type: 'openai-compatible',
  base_url: 'https://endpoint.example.test/v1',
  origin: { kind: 'custom' },
  note: 'resource return fixture',
  enabled: true,
  revision: '3',
  key_count: '1',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_010,
};

const endpoints = Array.from({ length: 21 }, (_, index) => ({
  ...endpoint,
  id: String(index + 1),
  note: index + 1 === 11 ? endpoint.note : 'resource return fixture ' + (index + 1),
  key_count: index + 1 === 11 ? '1' : '0',
}));
const connections = Array.from({ length: 21 }, (_, index) => ({
  id: String(index + 1),
  name: 'Return connection ' + (index + 1),
  note: '',
  revision: '1',
  entry_count: index === 10 ? String(endpoints.length) : '0',
  credential_count: index === 10 ? '1' : '0',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_010,
}));

function binding(index: number) {
  return {
    id: String(100 + index),
    model_id: String(200 + index),
    model_full_name: `Vendor/Model-${index}`,
    endpoint_id: endpoint.id,
    endpoint_key_id: '2',
    endpoint_base_url: endpoint.base_url,
    connector_type: endpoint.connector_type,
    endpoint_note: endpoint.note,
    display_head: 'sk-a',
    display_tail: 'tail',
    key_note: 'resource return key',
    upstream_model_id: `Vendor/Model-${index}`,
    ord: index,
    max_concurrency: 0,
    max_rpm: 0,
    state: 'available',
  };
}

const bindings = Array.from({ length: 11 }, (_, index) => binding(index + 1));
const endpointKey = {
  ...credentialGrant,
  id: '2',
  endpoint_id: endpoint.id,
  display_head: 'sk-a',
  display_tail: 'tail',
  note: 'resource return key',
  enabled: true,
  force_store_false: false,
  max_concurrency: 0,
  max_rpm: 0,
  suspension_state: 'none',
  revision: '4',
  created_at: 1_700_000_001,
  updated_at: 1_700_000_011,
  browse: {
    donation_eligibility: 'eligible',
    model_count: '11',
    binding_count: '11',
    available_binding_count: '11',
    discovery: {
      state: 'succeeded',
      revision: '1',
      result: 'nonempty',
      safe_class: 'none',
      observed_at: 1_700_000_012,
      count: '11',
    },
    preview: bindings.slice(0, 3),
  },
};

async function installEndpointRoutes(
  page: Parameters<typeof mockJson>[0],
  entryRequests: URLSearchParams[],
  bindingRequests: URLSearchParams[],
  keys = [endpointKey],
  manualCount = 0,
): Promise<void> {
  await page.route(USER_ORIGIN + '/api/connections**', async (route) => {
    const url = new URL(route.request().url());
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    let body: unknown;
    if (url.pathname === '/api/connections') {
      body = numberedPage(
        connections.filter((row) => (row.name + ' ' + row.note).toLowerCase().includes(q)),
        url.searchParams,
      );
    } else if (url.pathname === '/api/connections/11') {
      body = connections[10];
    } else if (url.pathname === '/api/connections/11/entries') {
      entryRequests.push(url.searchParams);
      body = numberedPage(
        endpoints.filter((row) => (row.note + ' ' + row.base_url).toLowerCase().includes(q)),
        url.searchParams,
      );
    } else {
      await route.fallback();
      return;
    }
    await route.fulfill({ json: body });
  });
  await page.route(`${USER_ORIGIN}/api/endpoints/*`, async (route) => {
    const url = new URL(route.request().url());
    const selected = endpoints.find((row) => row.id === url.pathname.split('/').pop());
    if (!selected || !/^\/api\/endpoints\/[0-9]+$/.test(url.pathname)) {
      await route.fallback();
      return;
    }
    await route.fulfill({ json: selected });
  });
  await page.route(`${USER_ORIGIN}/api/endpoints/*/keys?**`, (route) => {
    const url = new URL(route.request().url());
    const endpointId = url.pathname.split('/')[3];
    return route.fulfill({
      json: numberedPage(endpointId === endpoint.id ? keys : [], url.searchParams),
    });
  });
  await page.route(`${USER_ORIGIN}/api/endpoints/11/keys/2/models?**`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const { data, pagination } = numberedPage(
      Array.from({ length: params.get('source') === 'manual' ? manualCount : 0 }, (_, index) => ({
        id: String(index + 1),
        source_type: 'manual',
        upstream_model_id: 'Manual-' + (index + 1),
        provider: '',
        source_revision: '1',
        pair_revision: '1',
        created_at: 1_700_000_000,
        updated_at: 1_700_000_001,
      })),
      params,
    );
    return route.fulfill({
      json: {
        evidence: {
          state: 'unknown',
          revision: '1',
          result: null,
          safe_class: 'none',
          observed_at: null,
          count: null,
        },
        automatic_entries: [],
        manual_entries: data,
        next_cursor: null,
        pagination,
      },
    });
  });

  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/endpoint-create-options',
    body: {
      native_service_options: [],
      base_connector_types: ['openai-compatible', 'anthropic-compatible'],
      mainstream_channels: [],
    },
  });
  await page.route(`${USER_ORIGIN}/api/endpoints/11/keys/2/bindings?**`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    bindingRequests.push(params);
    return route.fulfill({ json: numberedPage(bindings, params) });
  });
}

test('entry detail keeps connection list return state through nested paging, refresh, and POP', async ({
  context,
  page,
}) => {
  const consoleGuard = collectConsoleViolations(page);
  await installURLPersistenceObserver(context, [EPHEMERAL_MARKER]);
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const entryRequests: URLSearchParams[] = [];
  const bindingRequests: URLSearchParams[] = [];
  await installEndpointRoutes(page, entryRequests, bindingRequests);

  const listURL =
    USER_ORIGIN + '/endpoints?connections_q=Return&connections_page=2&connections_page_size=10';
  await page.goto(listURL);
  await expect(
    page.getByRole('heading', { name: 'My services', level: 1, exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Return connection 11', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Return connection 11', exact: true }),
  ).toBeVisible();
  const endpointPicker = page.getByRole('group', { name: 'Endpoints', exact: true });
  const endpointPagination = endpointPicker.getByRole('navigation');
  const entry = (id: string) => endpointPicker.locator(`[data-entry-id="${id}"]`);
  const chosen = endpointPicker.locator('[aria-pressed="true"]');
  await entry('2').click();
  await entry('1').click();
  await endpointPagination.getByRole('combobox', { name: 'Items per page' }).selectOption('10');
  await expect
    .poll(() => new URL(page.url()).searchParams.get('service-endpoint-switch_page_size'))
    .toBe('10');
  const firstEndpointPageURL = page.url();
  await endpointPagination.getByRole('button', { name: '2', exact: true }).click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('service-endpoint-switch_page'))
    .toBe('2');
  await expect(entry('11')).toBeInViewport();
  await expect(endpointPicker).toBeFocused();
  const secondEndpointPageURL = page.url();
  await page.goBack();
  await expect(page).toHaveURL(firstEndpointPageURL);
  await expect(chosen).toHaveAttribute('data-entry-id', '1');
  await expect(entry('11')).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(secondEndpointPageURL);
  await expect(entry('11')).toHaveCount(1);
  const beforeSelectionURL = page.url();
  await entry('11').click();
  await expect(page.getByRole('heading', { name: endpoint.note, exact: true })).toBeVisible();
  const entryURL = page.url();
  expect(new URL(entryURL).searchParams.get('endpoint_id')).toBe('11');
  expect(new URL(entryURL).searchParams.get('connections_q')).toBe('Return');
  expect(new URL(entryURL).searchParams.get('service-endpoint-switch_page_size')).toBe('10');

  await page.goBack();
  await expect(page).toHaveURL(beforeSelectionURL);
  await expect(chosen).toHaveAttribute('data-entry-id', '1');
  await page.goForward();
  await expect(page).toHaveURL(entryURL);
  await expect(chosen).toHaveAttribute('data-entry-id', '11');
  await page.reload();
  await expect(chosen).toHaveAttribute('data-entry-id', '11');
  await expect(endpointPagination.getByRole('combobox', { name: 'Items per page' })).toHaveValue(
    '10',
  );
  expect(new URL(page.url()).searchParams.get('service-endpoint-switch_page')).toBe('2');
  await expect(page.getByRole('heading', { name: endpoint.note, exact: true })).toBeVisible();

  await page.getByRole('button', { name: /Add key$/ }).click();
  await page.locator('input[type="password"]').fill(EPHEMERAL_MARKER);
  await assertNoSensitiveBrowserPersistence(page, [EPHEMERAL_MARKER]);

  // Both ends have the same name. Check the link to the actual model, not the upstream label.
  const linkedModel = (index: number) =>
    page.getByRole('link', { name: `Vendor/Model-${index}`, exact: true });
  const showAll = page.getByRole('button', { name: 'Linked models (11)', exact: true });
  await showAll.click();
  await expect.poll(() => new URL(page.url()).searchParams.get('routes_2_page')).toBe('1');
  await expect(linkedModel(1)).toBeInViewport();
  await expect(linkedModel(1)).toHaveAttribute('href', '/models?model_id=201');

  const routingCard = page
    .locator('section.core-card')
    .filter({
      has: page.getByRole('heading', { name: 'Source status', exact: true }),
    })
    .last();
  const nestedPagination = routingCard.locator('.page-pagination');
  const nestedSize = nestedPagination.getByRole('combobox', { name: 'Items per page' });
  await expect(routingCard.locator('[data-page-results]')).toBeFocused();
  await expect(nestedSize).toHaveValue('20');
  await nestedSize.selectOption('10');
  await expect.poll(() => new URL(page.url()).searchParams.get('routes_2_page_size')).toBe('10');
  expect(new URL(page.url()).searchParams.get('routes_2_page')).toBe('1');
  await expect(linkedModel(10)).toBeVisible();
  await nestedPagination.getByRole('button', { name: 'Next', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('routes_2_page')).toBe('2');
  await expect(linkedModel(11)).toBeInViewport();
  const historyAtPageTwo = await page.evaluate(() => history.length);
  await showAll.click();
  await expect(linkedModel(11)).toBeInViewport();
  expect(await page.evaluate(() => history.length)).toBe(historyAtPageTwo);
  await expect(routingCard.locator('[data-page-results]')).toBeFocused();
  expect(new URL(page.url()).searchParams.get('endpoint_id')).toBe('11');
  expect(new URL(page.url()).searchParams.get('service-endpoint-switch_page')).toBe('2');
  expect(new URL(page.url()).searchParams.get('connections_q')).toBe('Return');

  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get('routes_2_page')).toBe('1');
  await expect(linkedModel(10)).toBeVisible();
  await page.goForward();
  await expect.poll(() => new URL(page.url()).searchParams.get('routes_2_page')).toBe('2');
  await expect(linkedModel(11)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: endpoint.note, exact: true })).toBeVisible();
  await expect(linkedModel(11)).toBeVisible();
  await expect(chosen).toHaveAttribute('data-entry-id', '11');
  expect(new URL(page.url()).searchParams.get('service-endpoint-switch_page')).toBe('2');
  expect(new URL(page.url()).searchParams.get('routes_2_page_size')).toBe('10');
  await page
    .locator('.nb-expandable-panel:not([hidden])')
    .locator('.nb-expandable-panel__head')
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await page.getByRole('link', { name: 'Back to my services', exact: true }).click();
  await expect(page).toHaveURL(listURL);
  await expect(page.getByRole('searchbox')).toHaveValue('Return');
  await expect(page.getByRole('link', { name: 'Return connection 11', exact: true })).toBeVisible();
  expect(
    entryRequests.some((params) => params.get('page') === '2' && params.get('page_size') === '10'),
  ).toBe(true);
  expect(entryRequests.every((params) => !params.has('q') && !params.has('source'))).toBe(true);
  expect(
    bindingRequests.some(
      (params) => params.get('page') === '2' && params.get('page_size') === '10',
    ),
  ).toBe(true);

  await page.goto(`${USER_ORIGIN}/endpoints/11?routes_2_page=1&routes_2_page_size=10`);
  await expect(page.getByRole('heading', { name: 'resource return fixture' })).toBeVisible();
  await page
    .locator('.nb-expandable-panel:not([hidden])')
    .locator('.nb-expandable-panel__head')
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await page
    .getByRole('main')
    .getByRole('link', { name: 'Back to my services', exact: true })
    .click();
  await expect(page).toHaveURL(`${USER_ORIGIN}/endpoints`);
  await assertNoSensitiveBrowserPersistence(page, [EPHEMERAL_MARKER]);
  consoleGuard.assertNone();
});

test('opening linked models from a list returns to that key and discards only its paging', async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 650 });
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const calls: URLSearchParams[] = [];
  await installEndpointRoutes(page, [], calls, [
    endpointKey,
    {
      ...endpointKey,
      id: '3',
      note: 'Additional key',
      browse: { ...endpointKey.browse, preview: [] },
    },
  ]);
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/endpoints/11/keys/2',
    body: endpointKey,
  });
  await page.goto(USER_ORIGIN + '/endpoints/11?keys_page_size=20');
  const usage = page
    .locator('.core-key-card')
    .filter({ hasText: endpointKey.note })
    .getByRole('button', { name: 'Linked models (11)' });
  await expect(usage).toBeVisible();
  expect(
    await usage.evaluate((button) => Math.min(button.clientWidth, button.clientHeight)),
  ).toBeGreaterThanOrEqual(40);
  const outer = page.url();
  await usage.click();
  const first = page.getByRole('link', { name: 'Vendor/Model-1', exact: true });
  await expect(first).toBeInViewport();
  const sources = page.getByRole('group', { name: 'Source status' });
  await expect(sources).toBeFocused();
  await sources.getByRole('combobox', { name: 'Items per page' }).selectOption('10');
  await expect.poll(() => new URL(page.url()).searchParams.get('routes_2_page_size')).toBe('10');
  await page.getByRole('link', { name: 'Back to all keys' }).click();
  await expect(page).toHaveURL(outer);
  await expect(usage).toBeFocused();
  await usage.press('Enter');
  await expect(first).toBeInViewport();
  const view = page.getByRole('button', { name: 'View models', exact: true });
  await view.click();
  const heading = page.getByRole('heading', { name: /^View models/ });
  await expect(heading).toBeInViewport();
  await expect(heading).toBeFocused();
  await page.goBack();
  await expect(usage).toBeFocused();

  await page.getByRole('button', { name: 'More actions · resource return key' }).click();
  await page.getByRole('menuitem', { name: 'Manually added models' }).click();
  const manual = page.getByRole('tab', { name: 'Manual models' });
  await expect(manual).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('No models have been added manually for this key.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Manually added models' })).toBeInViewport();
  await usage.click();
  await expect(sources).toBeFocused();
  await page.reload();
  await expect(sources).toBeFocused();
  await expect(first).toBeInViewport();
  await page.getByRole('link', { name: 'Back to all keys' }).click();
  await expect(page).toHaveURL(outer);
});

test('refresh restores the manual page only for the selected key and catalog', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  await installEndpointRoutes(page, [], [], [endpointKey], 21);
  await page.goto(USER_ORIGIN + '/endpoints/11?keys_page_size=20');
  const manual = page.getByRole('tab', { name: 'Manual models' });
  const fetched = page.getByRole('tab', { name: 'Fetched models' });
  const last = page.getByText('Manual-21', { exact: true });
  await expect(fetched).toHaveAttribute('aria-selected', 'true');
  const length = await page.evaluate(() => history.length);
  await manual.click();
  const list = page.getByRole('group', { name: 'Manually added models', exact: true });
  await list.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(last).toBeInViewport();
  expect(await page.evaluate(() => history.length)).toBe(length + 1);
  await page.reload();
  await expect(manual).toHaveAttribute('aria-selected', 'true');
  await expect(last).toBeInViewport();
  await fetched.click();
  await expect(fetched).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expect(manual).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Manual-1', { exact: true })).toBeVisible();
  await page.goForward();
  await expect(fetched).toHaveAttribute('aria-selected', 'true');
  await page.reload();
  await expect(fetched).toHaveAttribute('aria-selected', 'true');
  await expect(last).toBeHidden();
  await manual.click();
  await expect(last).toBeVisible();
  expect(new URL(page.url()).searchParams.get('keys_page_size')).toBe('20');
});
