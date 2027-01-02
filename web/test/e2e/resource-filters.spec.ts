import { expectWholeWords, withEnlargedView } from '../controls';
import { credentialGrant, endpointScope } from '../fixtures/resourceScopes';
import { numberedPage } from './numbered-fixtures';
import { USER_ORIGIN } from './ports';
import {
  assertReadableSelection,
  collectConsoleViolations,
  mockPublicConfig,
  mockRoleSession,
} from './support';
import { expect, test, type Locator, type Page } from './test';

const endpoints = Array.from({ length: 23 }, (_, index) => ({
  ...endpointScope,
  id: String(index + 1),
  connection_id: '19',
  connector_type: 'openai-compatible',
  configuration_type: 'openai-compatible',
  native_services: ['chat_completions'],
  rerank_format: '',
  base_url: 'https://resources.example.test/' + (index + 1) + '/v1',
  origin: { kind: 'custom' },
  note: 'Needle resource ' + (index + 1),
  enabled: true,
  revision: '1',
  key_count: index === 18 ? '12' : '0',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_001,
}));
const connectionNote =
  'Shared endpoint for the translation team. For extended documents use the version tagged December. Current release: standard.';
const connections = Array.from({ length: 23 }, (_, index) => ({
  id: String(index + 1),
  name: 'Needle connection ' + (index + 1),
  note: index === 10 ? connectionNote : '',
  revision: '1',
  entry_count: index === 18 ? String(endpoints.length) : '0',
  credential_count: index === 18 ? '12' : '0',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_001,
}));

const keys = Array.from({ length: 12 }, (_, index) => ({
  ...credentialGrant,
  id: String(101 + index),
  endpoint_id: '19',
  display_head: 'sk-fixture',
  display_tail: 'tail',
  note: 'masked-tail key ' + (index + 1),
  enabled: true,
  force_store_false: false,
  max_concurrency: 0,
  max_rpm: 0,
  suspension_state: 'security_processing',
  revision: '1',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_001,
}));

for (const locale of ['en', 'zh'] as const) {
  test(`resource filters preserve numbered detail navigation at 320px ${locale}`, async ({
    page,
  }) => {
    const guard = collectConsoleViolations(page);
    await page.setViewportSize({ width: 320, height: 780 });
    await page.addInitScript((lang) => {
      localStorage.setItem('nb.lang', lang);
      localStorage.setItem('nb.theme', 'dark');
    }, locale);
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    const connectionSearches: URLSearchParams[] = [];
    const entrySearches: URLSearchParams[] = [];
    const keySearches: URLSearchParams[] = [];
    await page.route(USER_ORIGIN + '/api/**', async (route) => {
      const url = new URL(route.request().url());
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      let body: unknown;
      if (url.pathname === '/api/connections') {
        connectionSearches.push(url.searchParams);
        body = numberedPage(
          connections.filter((row) => (row.name + ' ' + row.note).toLowerCase().includes(q)),
          url.searchParams,
        );
      } else if (/^\/api\/connections\/[0-9]+$/.test(url.pathname)) {
        body = connections.find((row) => row.id === url.pathname.split('/').pop());
      } else if (url.pathname === '/api/connections/19/entries') {
        entrySearches.push(url.searchParams);
        body = numberedPage(
          endpoints.filter((row) => (row.note + ' ' + row.base_url).toLowerCase().includes(q)),
          url.searchParams,
        );
      } else if (/^\/api\/endpoints\/[0-9]+$/.test(url.pathname)) {
        body = endpoints.find((row) => row.id === url.pathname.split('/').pop());
      } else if (/^\/api\/endpoints\/[0-9]+\/keys$/.test(url.pathname)) {
        keySearches.push(url.searchParams);
        const endpointId = url.pathname.split('/')[3];
        const enabled = url.searchParams.get('enabled');
        const security = url.searchParams.get('suspension_state');
        const rows = keys.filter(
          (key) =>
            key.endpoint_id === endpointId &&
            key.note.toLowerCase().includes(q) &&
            (!enabled || String(key.enabled) === enabled) &&
            (!security || key.suspension_state === security) &&
            url.searchParams.get('donated') !== 'false',
        );
        body = numberedPage(rows, url.searchParams);
      } else if (/^\/api\/endpoints\/19\/keys\/[0-9]+\/models$/.test(url.pathname)) {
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
          pagination: numberedPage([], url.searchParams).pagination,
        };
      } else {
        await route.fallback();
        return;
      }
      await route.fulfill({ json: body });
    });
    const searchLabel = locale === 'en' ? 'Search' : '搜索';
    const connectionList = page.getByRole('region', {
      name: locale === 'en' ? 'My services' : '我的服务',
      exact: true,
    });
    await page.goto(USER_ORIGIN + '/endpoints?connections_page=2&connections_page_size=10');
    await expect(
      page.getByRole('link', { name: 'Needle connection 11', exact: true }),
    ).toBeVisible();
    const note = connectionList
      .locator('.connection-summary__note-group')
      .filter({ hasText: connectionNote });
    const disclosure = note.locator('summary');
    await disclosure.press('Enter');
    await expect(note.locator('p')).toHaveText(connectionNote);
    await expect(note.locator('p')).toBeVisible();
    expect(
      await note.locator('p').evaluate((item) => item.scrollWidth <= item.clientWidth + 1),
    ).toBe(true);
    await disclosure.press('Space');
    await expect(note.locator('p')).toBeHidden();
    const serviceScope =
      locale === 'en'
        ? 'Search service names, endpoint URLs or notes'
        : '搜索服务名称、端点地址或备注';
    const checkShortSearch = async (field: Locator) => {
      await withEnlargedView(page, 320, 'both', async () => {
        await field.fill(locale === 'en' ? 'Sky' : '天空');
        await expect(field).toBeFocused();
        await expect
          .poll(() => field.evaluate((el) => el.scrollWidth - el.clientWidth))
          .toBeLessThanOrEqual(1);
      });
    };
    const serviceInput = connectionList.getByRole('searchbox', { name: serviceScope, exact: true });
    await checkShortSearch(serviceInput);
    await serviceInput.fill(' Needle ');
    const serviceLabel = connectionList.locator('label').filter({ hasText: serviceScope });
    await expect(serviceLabel).toBeVisible();
    await expectWholeWords(serviceLabel, '[A-Za-z]{3,}|搜索|服务|名称|端点|地址|备注');
    const oldNext = connectionList.getByRole('button', {
      name: locale === 'en' ? 'Next' : '下一页',
      exact: true,
    });
    await expect(oldNext).toBeDisabled();
    const stale = await oldNext.evaluateHandle((next: HTMLButtonElement) => {
      const row = document.querySelector('main a[href*="connection_id=11"]');
      if (!row) throw new Error('Missing the second page before search');
      let enabled = false;
      const observer = new MutationObserver(() => {
        if (row.isConnected && next.isConnected && !next.disabled) enabled = true;
      });
      observer.observe(next, { attributes: true, attributeFilter: ['disabled'] });
      return () => {
        observer.disconnect();
        return enabled;
      };
    });
    await connectionList.getByRole('button', { name: searchLabel, exact: true }).click();
    await expect(
      connectionList.getByRole('link', { name: 'Needle connection 1', exact: true }),
    ).toBeVisible();
    expect(await stale.evaluate((read) => read())).toBe(false);
    await stale.dispose();
    await expect.poll(() => new URL(page.url()).searchParams.get('connections_page')).toBe('1');
    await expect.poll(() => new URL(page.url()).searchParams.get('connections_q')).toBe('Needle');
    await expect(connectionList.getByRole('button', { name: '2', exact: true })).toBeHidden();
    await connectionList
      .getByRole('button', { name: locale === 'en' ? 'Next' : '下一页', exact: true })
      .click();
    await expect.poll(() => new URL(page.url()).searchParams.get('connections_page')).toBe('2');
    const connectionLink = page.getByRole('link', { name: 'Needle connection 19', exact: true });
    await connectionLink.evaluate((link) =>
      link.scrollIntoView({ block: 'center', behavior: 'instant' }),
    );
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    const before = await page.evaluate(() => scrollY);
    expect(before).toBeGreaterThan(0);
    await connectionLink.click();
    await expect(
      page.getByRole('heading', { name: 'Needle connection 19', exact: true }),
    ).toBeVisible();
    expect(new URL(page.url()).searchParams.get('connection_id')).toBe('19');
    expect(new URL(page.url()).searchParams.get('connection_view')).toBe('entries');
    const endpointPicker = page.getByRole('group', {
      name: locale === 'en' ? 'Endpoints' : '端点',
      exact: true,
    });
    const endpointPagination = endpointPicker.getByRole('navigation');
    const chosenEntry = endpointPicker.locator('[aria-pressed="true"]');
    await endpointPagination
      .getByRole('combobox', {
        name: locale === 'en' ? 'Items per page' : '每页条数',
      })
      .selectOption('10');
    await expect(chosenEntry).toHaveAttribute('data-entry-id', '1');
    await endpointPagination
      .getByRole('button', {
        name: locale === 'en' ? 'Next' : '下一页',
        exact: true,
      })
      .click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('service-endpoint-switch_page'))
      .toBe('2');
    await expect(endpointPicker.locator('[data-entry-id="11"]')).toBeInViewport();
    await expect(endpointPicker).toBeFocused();
    await endpointPicker.locator('[data-entry-id="19"]').click();
    await expect(
      page.getByRole('heading', { name: 'Needle resource 19', exact: true }),
    ).toBeVisible();
    expect(new URL(page.url()).searchParams.get('endpoint_id')).toBe('19');

    // The address must still be selectable when copying is denied.
    await page.evaluate(() => {
      const writes: string[] = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            writes.push(value);
            if (writes.length === 1) throw new Error('Clipboard access denied');
          },
          readText: async () => writes.at(-1),
        },
      });
      document.execCommand = () => false;
    });
    const address = page.locator('.services-summary-facts .core-copy-value');
    const copy = address.getByRole('button');
    const feedback = address.getByRole('status');
    await copy.click();
    await expect(feedback).toContainText(locale === 'en' ? 'Copy failed' : '复制失败');
    const checkAddress = async () => {
      const value = address.locator('code');
      await expect(value).toHaveText(endpoints[18]!.base_url);
      const bounds = (await address.boundingBox())!;
      const box = (await value.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(bounds.width * 0.6);
      expect((await copy.boundingBox())!.x).toBeGreaterThanOrEqual(bounds.x - 1);
      expect(await address.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
        1,
      );
      await expectWholeWords(copy);
    };
    await checkAddress();
    await withEnlargedView(page, 320, 'both', async () => {
      await checkAddress();
      await copy.click();
      await expect(copy).toHaveText(locale === 'en' ? 'Copied' : '已复制');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        endpoints[18]!.base_url,
      );
      await checkAddress();
    });

    const keyFilters = page.getByRole('form', {
      name: locale === 'en' ? 'Resource filters' : '资源筛选',
    });
    const keyScope =
      locale === 'en'
        ? 'Search by key name, note, visible prefix or suffix'
        : '搜索密钥名称、备注或可见的首尾字符';
    const keyInput = keyFilters.getByRole('searchbox', { name: keyScope, exact: true });
    await checkShortSearch(keyInput);
    await keyInput.fill('masked-tail');
    const keyLabel = keyFilters.locator('label').filter({ hasText: keyScope });
    await expect(keyLabel).toBeVisible();
    await withEnlargedView(page, 320, 'both', async () => {
      await expectWholeWords(keyLabel, '[A-Za-z]{3,}|搜索|密钥|名称|备注|可见|首尾|字符');
      await expectWholeWords(
        keyFilters.getByRole('button', { name: searchLabel, exact: true }),
        '[A-Za-z]{3,}|搜索',
      );
      expect(await keyLabel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
        1,
      );
    });
    await keyFilters.locator('summary').click();
    await keyFilters.getByRole('button', { name: searchLabel, exact: true }).click();
    await keyFilters
      .getByRole('combobox', {
        name: locale === 'en' ? 'Enabled state' : '启用状态',
      })
      .selectOption('true');
    await keyFilters
      .getByRole('combobox', {
        name: locale === 'en' ? 'Donated' : '已捐赠',
        exact: true,
      })
      .selectOption('true');
    await keyFilters
      .getByRole('combobox', {
        name: locale === 'en' ? 'Security status' : '安全状态',
      })
      .selectOption('security_processing');
    await expect
      .poll(() =>
        keySearches.some(
          (p) =>
            p.get('q') === 'masked-tail' &&
            p.get('enabled') === 'true' &&
            p.get('donated') === 'true' &&
            p.get('suspension_state') === 'security_processing' &&
            p.get('page') === '1',
        ),
      )
      .toBe(true);
    const filteredURL = page.url();
    const backToServices = page.getByRole('link', {
      name: locale === 'en' ? 'Back to my services' : '返回我的服务',
      exact: true,
    });
    await backToServices.click();
    await expect(connectionList.getByRole('searchbox')).toHaveValue('Needle');
    await expect
      .poll(async () => Math.abs((await page.evaluate(() => scrollY)) - before))
      .toBeLessThan(100);
    await page.goBack();
    await expect(page).toHaveURL(filteredURL);
    await expect(chosenEntry).toHaveAttribute('data-entry-id', '19');
    await expect(keyFilters.getByRole('searchbox')).toHaveValue('masked-tail');
    await page.reload();
    await expect(chosenEntry).toHaveAttribute('data-entry-id', '19');
    await expect(
      endpointPagination.getByRole('combobox', {
        name: locale === 'en' ? 'Items per page' : '每页条数',
      }),
    ).toHaveValue('10');
    await expect(keyFilters.getByRole('searchbox')).toHaveValue('masked-tail');
    expect(new URL(page.url()).searchParams.get('service-endpoint-switch_page')).toBe('2');
    expect(new URL(page.url()).searchParams.get('service-endpoint-switch_page_size')).toBe('10');
    await endpointPicker.locator('[data-entry-id="20"]').click();
    await expect(chosenEntry).toHaveAttribute('data-entry-id', '20');
    await expect(
      page.getByRole('heading', { name: 'Needle resource 20', exact: true }),
    ).toBeVisible();
    await expect(keyFilters).toHaveCount(0);
    expect(
      [...new URL(page.url()).searchParams.keys()].some((key) => key.startsWith('keys_')),
    ).toBe(false);
    await page.goBack();
    await expect(page).toHaveURL(filteredURL);
    await expect(chosenEntry).toHaveAttribute('data-entry-id', '19');
    await expect(keyFilters.getByRole('searchbox')).toHaveValue('masked-tail');
    await backToServices.click();
    await expect(connectionList.getByRole('searchbox')).toHaveValue('Needle');
    await expect(
      page.getByRole('link', { name: 'Needle connection 11', exact: true }),
    ).toBeVisible();
    expect(new URL(page.url()).searchParams.get('connection_id')).toBeNull();
    expect(new URL(page.url()).searchParams.get('connections_page')).toBe('2');
    expect(new URL(page.url()).searchParams.get('connections_page_size')).toBe('10');
    expect(new URL(page.url()).searchParams.get('service-endpoint-switch_page')).toBeNull();
    expect(new URL(page.url()).searchParams.get('keys_q')).toBeNull();
    await page.reload();
    await expect(connectionList.getByRole('searchbox')).toHaveValue('Needle');
    await connectionList.getByRole('searchbox').fill('absent');
    await connectionList.getByRole('button', { name: searchLabel, exact: true }).click();
    await expect(
      connectionList.getByText(
        locale === 'en'
          ? 'No matches. Adjust your search or filters.'
          : '没有匹配结果，可调整搜索或筛选。',
        { exact: true },
      ),
    ).toBeVisible();
    await connectionList.getByRole('searchbox').fill('');
    await connectionList.getByRole('button', { name: searchLabel, exact: true }).click();
    await expect(
      page.getByRole('link', { name: 'Needle connection 1', exact: true }),
    ).toBeVisible();
    expect(
      connectionSearches.some(
        (p) => p.get('q') === 'Needle' && p.get('page') === '2' && p.get('page_size') === '10',
      ),
    ).toBe(true);
    expect(
      entrySearches.some(
        (p) => !p.has('q') && p.get('page') === '2' && p.get('page_size') === '10',
      ),
    ).toBe(true);
    expect([...connectionSearches, ...entrySearches].every((p) => !p.has('source'))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: '../tmp/resource-filters-' + locale + '-320-dark.png',
      fullPage: true,
    });
    await connectionList.getByRole('search').scrollIntoViewIfNeeded();
    await page.screenshot({ path: '../tmp/resource-filters-' + locale + '-viewport.png' });
    guard.assertNone();
  });
}

const unbound = {
  model_types: ['chat_completions', 'embeddings'],
  id: '7',
  provider: 'Vendor',
  model: 'Logical',
  full_name: 'Vendor/Logical',
  route_strategy: 'ordered',
  silent_retry: false,
  transport_rule: 'passthrough',
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'direct',
  flatten_tool_calls: false,
  revision: '1',
  binding_revision: '1',
  binding_count: '0',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_001,
};

test('an explicit return to model page one starts at the first model on a phone', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const models = Array.from({ length: 21 }, (_, index) => ({
    ...unbound,
    binding_count: index === 1 ? '2' : '0',
    id: String(index + 1),
    model: 'Logical' + (index + 1),
    full_name: 'Vendor/Logical' + (index + 1),
  }));
  await page.route(`${USER_ORIGIN}/api/models?**`, (route) =>
    route.fulfill({ json: numberedPage(models, new URL(route.request().url()).searchParams) }),
  );
  for (const resource of ['connections', 'endpoints']) {
    await page.route(`${USER_ORIGIN}/api/${resource}?**`, (route) =>
      route.fulfill({ json: numberedPage([], new URL(route.request().url()).searchParams) }),
    );
  }
  await page.goto(`${USER_ORIGIN}/models?page=1&page_size=20`);
  const first = page.locator('button[title="Vendor/Logical1"]');
  const last = page.locator('button[title="Vendor/Logical21"]');
  const empty = page.getByRole('row').filter({ has: first });
  await expect(empty.getByText('No connections configured', { exact: true })).toBeVisible();
  await expect(empty.locator('[data-column="sources"]')).toBeHidden();
  await expect(empty.getByRole('button', { name: 'Connect & preflight' })).toBeVisible();
  const connected = page
    .getByRole('row')
    .filter({ has: page.locator('button[title="Vendor/Logical2"]') });
  await expect(connected.locator('[data-column="sources"]')).toHaveText('2 total');
  await expect(connected.getByText('Unknown', { exact: true })).toBeVisible();
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await next.scrollIntoViewIfNeeded();
  await expect(first).not.toBeInViewport();
  await next.click();
  await expect(last).toBeInViewport();
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(first).toBeInViewport();
  await expect(page.locator('[data-page-results]').filter({ has: first })).toBeFocused();

  await page.setViewportSize({ width: 1440, height: 900 });
  const sourceHeading = page.getByRole('columnheader', {
    name: 'Service and key → Upstream model',
  });
  await expect(sourceHeading).toBeVisible();
  await next.click();
  await expect(last).toBeInViewport();
  await expect(sourceHeading).toHaveCount(0);
  await expect(
    page
      .getByRole('row')
      .filter({ has: last })
      .getByText('No connections configured', { exact: true }),
  ).toBeVisible();
  guard.assertNone();
});

async function openPersonalModels(page: Page) {
  const guard = collectConsoleViolations(page);
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const model = unbound;
  const requests: URLSearchParams[] = [];
  await page.route(`${USER_ORIGIN}/api/endpoints?**`, (route) =>
    route.fulfill({ json: numberedPage([], new URL(route.request().url()).searchParams) }),
  );
  await page.route(`${USER_ORIGIN}/api/connections?**`, (route) =>
    route.fulfill({ json: numberedPage([], new URL(route.request().url()).searchParams) }),
  );
  await page.route(`${USER_ORIGIN}/api/models**`, async (route) => {
    const url = new URL(route.request().url());
    let body: unknown;
    if (url.pathname === '/api/models') {
      requests.push(url.searchParams);
      body = numberedPage([model], url.searchParams);
    } else if (url.pathname === '/api/models/7') body = model;
    else if (url.pathname === '/api/models/7/bindings')
      body = { binding_revision: '1', bindings: [] };
    else if (url.pathname === '/api/models/7/binding-candidates')
      body = numberedPage([], url.searchParams);
    else {
      await route.fallback();
      return;
    }
    await route.fulfill({ json: body });
  });
  await page.goto(`${USER_ORIGIN}/models`);
  return { guard, requests };
}

test('enlarged personal model search keeps Chinese names together', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  const { guard, requests } = await openPersonalModels(page);
  const form = page.getByRole('form', { name: '资源筛选' });
  const field = form.getByRole('searchbox', { name: '搜索调用名或上游模型名' });
  await field.fill('天空');
  for (const mode of ['page', 'text', 'both'] as const) {
    await withEnlargedView(page, 320, mode, async () => {
      await expectWholeWords(
        form.locator('label').filter({ hasText: '搜索调用名' }),
        '搜索|调用名|上游|模型名',
      );
      await expectWholeWords(
        form.locator('.nb-field__help').filter({ hasText: '搜索' }),
        '搜索|生效',
      );
      await expect(field).toHaveValue('天空');
    });
  }
  await form.getByRole('button', { name: '搜索', exact: true }).click();
  await expect.poll(() => requests.some((params) => params.get('q') === '天空')).toBe(true);
  guard.assertNone();
});

test('personal models send all filters before pagination and preserve them through details', async ({
  page,
}) => {
  const { guard, requests } = await openPersonalModels(page);
  const form = page.getByRole('form', { name: 'Resource filters' });
  await form.getByRole('searchbox').fill('upstream-identifier');
  await form.getByRole('textbox', { name: 'Prefix', exact: true }).fill('Vendor');
  await form.getByRole('button', { name: 'Search', exact: true }).click();
  await form.getByRole('combobox', { name: 'Order' }).selectOption('ordered');
  const sources = form.getByRole('combobox', { name: 'Sources', exact: true });
  await sources.selectOption('unconfigured');
  await assertReadableSelection(sources);
  await expect
    .poll(() =>
      requests.some(
        (p) =>
          p.get('q') === 'upstream-identifier' &&
          p.get('provider') === 'Vendor' &&
          p.get('route_strategy') === 'ordered' &&
          p.get('connection_state') === 'unconfigured',
      ),
    )
    .toBe(true);
  await page.getByRole('button', { name: 'View model', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('model_id')).toBe('7');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(form.getByRole('searchbox')).toHaveValue('upstream-identifier');
  await expect(form.getByRole('textbox', { name: 'Prefix', exact: true })).toHaveValue('Vendor');
  guard.assertNone();
});
