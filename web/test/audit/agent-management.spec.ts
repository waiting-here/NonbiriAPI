import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import common from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import admin from '../../src/admin/i18n/en.json' with { type: 'json' };
import type { CodexStatus, CodexUsage } from '../../src/shared/agent/codexApi';
import type { DriverBinding, DriverConfiguration } from '../../src/shared/agent/driversApi';
import type { OperationFailure } from '../../src/shared/agent/operationFailure';

type Fixture = {
  admin_url: string;
  user_url: string;
  admin_cookie: { Name: string; Value: string };
  control_url: string;
  control_token: string;
  users: { id: string; level: number; cookie: { Name: string; Value: string } }[];
};

type CodexFixtureCounts = {
  models: number;
  usage: number;
  forbidden_models: number;
  forbidden_usage: number;
  denied: number;
};

async function saveBinding(page: Page, form: Locator) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === '/admin/api/ai/driver-bindings',
    ),
    form.getByRole('button', { name: common.common.save, exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  await expect(form.getByRole('combobox')).toBeEnabled();
  await expect(form.getByText(common.common.outcome.saved, { exact: true })).toBeVisible();
  await expect(form.getByRole('button', { name: common.common.save, exact: true })).toBeDisabled();
}

async function inspectLayouts(page: Page, name: string, anchor?: Locator) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      if (anchor) await anchor.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      if (process.env.NONBIRI_VISUAL_DIR) {
        mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
        await page.screenshot({
          path: resolve(process.env.NONBIRI_VISUAL_DIR, `${name}-${theme}-${width}.png`),
          animations: 'disabled',
        });
      }
    }
  }
}

test('administrator configures a source, edits personal memory and cleans retained operations', async ({
  browser,
}) => {
  const state = JSON.parse(
    readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8'),
  ) as Fixture;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([
    {
      name: state.admin_cookie.Name,
      value: state.admin_cookie.Value,
      domain: new URL(state.admin_url).hostname,
      path: '/admin',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await context.addInitScript(() => {
    localStorage.setItem('nb.lang', 'en');
    localStorage.setItem('nb.theme', 'light');
  });
  const copy = common.common.agent;
  const history = admin.admin.managementHistory;
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(state.admin_url + '/ai?ai_tab=settings');
    await page.getByRole('button', { name: copy.drivers.addSource, exact: true }).click();
    const form = page.getByRole('form', { name: copy.drivers.editSource, exact: true });
    await form.getByLabel(copy.drivers.provider, { exact: true }).selectOption('chatgpt');
    await form.getByLabel(copy.drivers.name, { exact: true }).fill('Browser ChatGPT source');
    await form.getByLabel(common.common.connections.model, { exact: true }).fill('fixture-model');
    await form.getByLabel(copy.reasoningEffort.label, { exact: true }).selectOption('high');
    await form.getByRole('button', { name: common.common.save, exact: true }).click();
    await expect(
      page
        .getByRole('table', { name: copy.drivers.sources, exact: true })
        .getByText('Browser ChatGPT source', { exact: true }),
    ).toBeVisible();
    const response = await context.request.get(state.admin_url + '/admin/api/ai/drivers');
    expect(response.ok()).toBe(true);
    const config = await response.json();
    const profile = config.profiles.find(
      (item: { name: string }) => item.name === 'Browser ChatGPT source',
    );
    expect(profile.settings.extra_parameters).toEqual({ reasoning: { effort: 'high' } });
    expect(profile.settings.max_output_tokens).toBe(0);
    await page.reload();
    await page
      .getByRole('table', { name: copy.drivers.sources, exact: true })
      .getByRole('row')
      .filter({ hasText: 'Browser ChatGPT source' })
      .getByRole('button', { name: common.common.edit, exact: true })
      .click();
    await expect(form.getByLabel(copy.reasoningEffort.label, { exact: true })).toHaveValue('high');
    await inspectLayouts(
      page,
      'assistant-reasoning',
      form.getByLabel(copy.reasoningEffort.label, { exact: true }),
    );
    const assignment = page
      .locator('form')
      .filter({ has: page.getByLabel(copy.drivers.scopes.admin_chat, { exact: true }) });
    await assignment
      .getByLabel(copy.drivers.scopes.admin_chat, { exact: true })
      .selectOption(profile.id);
    await saveBinding(page, assignment);
    await page
      .getByRole('heading', { name: copy.drivers.sources, exact: true })
      .scrollIntoViewIfNeeded();
    await inspectLayouts(page, 'assistant-sources');

    await page.goto(state.admin_url + '/ai?ai_tab=memories');
    const content = page.getByLabel(copy.memoryContent, { exact: true });
    await content.fill('Prefer a brief explanation before changing donation settings.');
    await page.getByRole('button', { name: common.common.save, exact: true }).click();
    await expect(page.getByText(common.common.outcome.saved, { exact: true })).toBeVisible();
    await page.reload();
    await expect(content).toHaveValue(
      'Prefer a brief explanation before changing donation settings.',
    );

    await page.goto(state.admin_url + '/management-operations');
    await page.getByLabel(history.fields.domain, { exact: true }).selectOption('ai');
    await expect(page.getByRole('table', { name: history.groups, exact: true })).toBeVisible();
    await page.getByRole('heading', { name: history.title, exact: true }).scrollIntoViewIfNeeded();
    await inspectLayouts(page, 'management-history');
    await page
      .getByRole('button', { name: /^Open \d/ })
      .first()
      .click();
    await page
      .getByRole('button', { name: /^Details · / })
      .first()
      .click();
    await expect(
      page.getByRole('button', { name: history.closeDetails, exact: true }),
    ).toBeVisible();
    const selectedID = new URL(page.url()).searchParams.get('mh_detail');
    expect(selectedID).toMatch(/^[1-9][0-9]*$/);
    await page.getByRole('button', { name: history.backToGroups, exact: true }).click();
    const search = page.getByRole('searchbox', { name: history.fields.search, exact: true });
    await search.fill(selectedID!);
    await search.press('Enter');
    const match = { name: 'Details · ' + selectedID, exact: true };
    await expect(page.getByRole('button', match)).toBeVisible();
    const address = new URL(page.url());
    expect(address.searchParams.has('mh_search')).toBe(false);
    expect(address.searchParams.get('mh_local')).toBe('1');
    const other = await context.newPage();
    try {
      const lists: URL[] = [];
      other.on('request', (request) => {
        const url = new URL(request.url());
        if (url.pathname === '/admin/api/management-operations') lists.push(url);
      });
      await other.goto(address.href);
      await expect(other.getByText(history.missingSearch, { exact: true })).toBeVisible();
      await expect(
        other.getByRole('button', { name: history.cleanupFiltered, exact: true }),
      ).toBeDisabled();
      await expect(other.getByRole('table')).toHaveCount(0);
      expect(lists).toHaveLength(0);
      const fillIn = other.getByRole('searchbox', { name: history.fields.search, exact: true });
      await fillIn.fill(selectedID!);
      await fillIn.press('Enter');
      await expect(other.getByRole('button', match)).toBeVisible();
      expect(lists.length).toBeGreaterThan(0);
      for (const list of lists) {
        expect(list.searchParams.get('domain')).toBe('ai');
        expect(list.searchParams.get('search')).toBe(selectedID);
      }
    } finally {
      await other.close();
    }
    await page.reload();
    await expect(search).toHaveValue(selectedID!);
    await expect(page.getByRole('button', match)).toBeVisible();
    await page.getByRole('tab', { name: history.clearForGroups, exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(page.getByLabel(history.fields.domain, { exact: true })).toHaveValue('ai');
    await expect(page.getByRole('table', { name: history.groups, exact: true })).toBeVisible();
    const cleanup = page.getByRole('button', { name: history.cleanupFiltered, exact: true });
    await page.locator('summary').filter({ hasText: common.common.moreFilters }).click();
    await page.getByLabel(history.fields.time_to, { exact: true }).fill('2099-12-31T23:59:59');
    await expect(cleanup).toBeDisabled();
    await expect(page.getByText(admin.admin.audit.cleanupDraft, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: common.common.search, exact: true }).click();
    await expect(cleanup).toBeEnabled();
    const [preparedResponse, countResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith('/cleanup/prepare') &&
          response.request().method() === 'POST',
      ),
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === '/admin/api/management-operations' &&
          url.searchParams.get('view') === 'operations' &&
          url.searchParams.has('snapshot_max_id') &&
          url.searchParams.get('page_size') === '10'
        );
      }),
      cleanup.click(),
    ]);
    const prepared = await preparedResponse.json();
    const count = await countResponse.json();
    expect(prepared.all).toBe(false);
    expect(prepared.filter.domain).toBe('ai');
    expect(prepared.filter.time_to).toBeGreaterThan(Date.now());
    const countParams = new URL(countResponse.url()).searchParams;
    expect(countParams.get('time_to')).toBe(String(prepared.filter.time_to));
    expect(countParams.get('snapshot_max_id')).toBe(prepared.cutoff_max_id);
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(
      history.cleanupScope
        .replace('{{value}}', count.total)
        .replace('{{cutoff}}', prepared.cutoff_max_id),
    );
    await dialog.getByRole('button', { name: history.cleanupStart, exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(
      page.locator('p').filter({ hasText: new RegExp(`^${history.cleanupStates.completed} ·`) }),
    ).toBeVisible();
    await expect(page.getByRole('table', { name: history.groups, exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('administrator assigns Codex individually and retains readable changes after deleting its source', async ({
  browser,
}) => {
  const state = JSON.parse(
    readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8'),
  ) as Fixture;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([
    {
      name: state.admin_cookie.Name,
      value: state.admin_cookie.Value,
      domain: new URL(state.admin_url).hostname,
      path: '/admin',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await context.addInitScript(() => {
    localStorage.setItem('nb.lang', 'en');
    localStorage.setItem('nb.theme', 'light');
  });
  const copy = common.common.agent;
  const history = admin.admin.managementHistory;
  const originalName = 'Browser Codex source';
  const revisedName = 'Renamed Codex source';
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    const authorizationRequests: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      if (new URL(request.url()).hostname === 'auth.openai.com')
        authorizationRequests.push(request.method());
    });
    await page.goto(state.admin_url + '/ai?ai_tab=settings');
    await page.getByRole('tab', { name: copy.connectedAccounts, exact: true }).click();
    const codex = page.getByRole('region', { name: copy.codex.title, exact: true });
    await expect(codex.getByText(copy.codex.disconnected, { exact: true })).toBeVisible();
    await expect(
      codex.getByRole('button', { name: copy.codex.connect, exact: true }),
    ).toBeEnabled();
    await inspectLayouts(page, 'codex-disconnected', codex);
    await page.getByRole('tab', { name: copy.driverSourcesAndBindings, exact: true }).click();
    await page.getByRole('button', { name: copy.drivers.addSource, exact: true }).click();
    const form = page.getByRole('form', { name: copy.drivers.editSource, exact: true });
    await form.getByLabel(copy.drivers.provider, { exact: true }).selectOption('codex');
    await form.getByLabel(copy.drivers.name, { exact: true }).fill(originalName);
    await form.getByLabel(common.common.connections.model, { exact: true }).fill('original-model');
    const reasoningEffort = form.getByLabel(copy.reasoningEffort.label, { exact: true });
    await expect(
      reasoningEffort.getByRole('option', { name: copy.reasoningEffort.max }),
    ).toHaveCount(0);
    await reasoningEffort.selectOption('xhigh');
    await expect(form.getByLabel(common.common.connections.entryURL, { exact: true })).toHaveCount(
      0,
    );
    await expect(form.getByLabel(common.common.connections.secret, { exact: true })).toHaveCount(0);
    await form.getByRole('button', { name: common.common.save, exact: true }).click();
    const sources = page.getByRole('table', { name: copy.drivers.sources, exact: true });
    await expect(sources.getByText(originalName, { exact: true })).toBeVisible();
    const readConfiguration = async () => {
      const response = await context.request.get(state.admin_url + '/admin/api/ai/drivers');
      expect(response.ok()).toBe(true);
      return response.json();
    };
    const configuration = await readConfiguration();
    const profile = configuration.profiles.find(
      (entry: { name: string }) => entry.name === originalName,
    );
    expect(profile.settings.provider).toBe('codex');
    expect(profile.settings.extra_parameters).toEqual({ reasoning: { effort: 'xhigh' } });
    const bindings = page.getByRole('region', { name: copy.drivers.bindings, exact: true });
    for (const scope of ['default', 'auto_review', 'steward_chat'] as const) {
      await expect(
        bindings.getByLabel(copy.drivers.scopes[scope], { exact: true }).locator('option', {
          hasText: originalName,
        }),
      ).toHaveCount(0);
    }
    const administrator = bindings.locator('form').filter({
      has: page.getByLabel(copy.drivers.scopes.admin_chat, { exact: true }),
    });
    await administrator.getByRole('combobox').selectOption(profile.id);
    await saveBinding(page, administrator);
    const individual = bindings.locator('details').filter({
      has: page.locator('summary', { hasText: copy.drivers.individual }),
    });
    await individual.locator('summary').click();
    const steward = state.users.find((entry) => entry.level === 5)!;
    await individual.getByLabel(copy.drivers.steward, { exact: true }).selectOption(steward.id);
    const personal = individual.locator('form');
    await personal.getByRole('combobox').selectOption(profile.id);
    await saveBinding(page, personal);
    const assigned = (await readConfiguration()).bindings.filter(
      (entry: { driver_id: string }) => entry.driver_id === profile.id,
    );
    expect(
      assigned
        .map((entry: { scope: string; actor_id: string }) => [entry.scope, entry.actor_id])
        .sort(),
    ).toEqual(
      [
        ['admin_chat', '0'],
        ['steward_chat', steward.id],
      ].sort(),
    );
    await inspectLayouts(page, 'codex-individual-source', individual);

    await form.getByLabel(copy.drivers.name, { exact: true }).fill(revisedName);
    await form.getByLabel(common.common.connections.model, { exact: true }).fill('revised-model');
    await form.getByRole('button', { name: common.common.save, exact: true }).click();
    await expect(sources.getByText(revisedName, { exact: true })).toBeVisible();
    for (const binding of [administrator, personal]) {
      await binding.getByRole('combobox').selectOption('');
      await saveBinding(page, binding);
    }
    await form.getByRole('button', { name: common.common.connections.delete, exact: true }).click();
    await form
      .getByRole('button', { name: common.common.connections.delete, exact: true })
      .last()
      .click();
    await expect(sources.getByText(revisedName, { exact: true })).toHaveCount(0);
    expect(
      (await readConfiguration()).profiles.some((entry: { id: string }) => entry.id === profile.id),
    ).toBe(false);

    const root = '/admin/api/management-operations';
    const query = `target_kind=agent_driver&target_id=${profile.id}`;
    const response = await context.request.get(
      state.admin_url + root + '?view=operations&' + query,
    );
    expect(response.ok()).toBe(true);
    const operations = (await response.json()).operations as { id: string; action: string }[];
    const renamed = operations.find((entry) => entry.action.endsWith('.update'))!;
    const deleted = operations.find((entry) => entry.action.endsWith('.delete'))!;
    expect(renamed).toBeDefined();
    expect(deleted).toBeDefined();
    await page.goto(
      state.admin_url +
        `/management-operations?mh_view=operations&mh_target_kind=agent_driver&mh_target_id=${profile.id}`,
    );
    const search = page.getByRole('searchbox', { name: history.fields.search, exact: true });
    await search.fill(originalName);
    await page.getByRole('button', { name: common.common.search, exact: true }).click();
    await page
      .getByRole('button', { name: `${history.details} · ${renamed.id}`, exact: true })
      .click();
    const targets = page.getByRole('table', { name: history.targets, exact: true });
    await expect(targets).toContainText(revisedName);
    await expect(targets).toContainText(
      history.snapshot.previousName.replace('{{name}}', originalName),
    );
    const nameChange = targets.locator('.management-history__changes > div').filter({
      has: page.locator('dt[title="name"]'),
    });
    await expect(nameChange).toContainText(originalName);
    await expect(nameChange).toContainText(revisedName);
    const modelChange = targets.locator('.management-history__changes > div').filter({
      has: page.locator('dt[title="settings_json.model"]'),
    });
    await expect(modelChange).toContainText('original-model');
    await expect(modelChange).toContainText('revised-model');
    await inspectLayouts(page, 'management-renamed-snapshot', nameChange);
    await page.getByRole('button', { name: history.closeDetails, exact: true }).click();
    await search.fill(revisedName);
    await page.getByRole('button', { name: common.common.search, exact: true }).click();
    await page
      .getByRole('button', { name: `${history.details} · ${deleted.id}`, exact: true })
      .click();
    await expect(targets).toContainText(revisedName);
    const deletedState = targets.getByText(history.snapshot.states.deleted, { exact: true });
    await expect(deletedState).toBeVisible();
    await inspectLayouts(page, 'management-deleted-snapshot', deletedState);
    expect(authorizationRequests).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('connected Codex retains its catalogue, saves a model and recovers quota after upstream refusal', async ({
  browser,
}) => {
  test.skip(
    process.env.NONBIRI_MANAGEMENT_BROWSER !== '1',
    'Requires the management fixture with a synthetic Codex upstream',
  );
  const state = JSON.parse(
    readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8'),
  ) as Fixture;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([
    {
      name: state.admin_cookie.Name,
      value: state.admin_cookie.Value,
      domain: new URL(state.admin_url).hostname,
      path: '/admin',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await context.addInitScript(() => {
    localStorage.setItem('nb.lang', 'en');
    localStorage.setItem('nb.theme', 'light');
  });
  const copy = common.common.agent;
  const sourceName = 'Synthetic Codex recovery source';
  const modelA = 'synthetic-codex-model-a';
  const modelB = 'synthetic-codex-model-b';
  const requestID = 'synthetic-codex-browser-upstream';
  const privateMarkers = [
    'synthetic-codex-browser-access',
    'synthetic-codex-browser-refresh',
    'synthetic-codex-private-account',
    'synthetic-codex-block-page',
    '<html>',
  ];
  const control = async (action: 'connect' | 'forbidden' | 'success' | 'stats') => {
    const response = await context.request.fetch(state.control_url + '/codex-fixture/' + action, {
      method: action === 'stats' ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + state.control_token },
    });
    expect(response.status()).toBe(200);
    return (await response.json()) as CodexFixtureCounts;
  };
  const readConfiguration = async () => {
    const response = await context.request.get(state.admin_url + '/admin/api/ai/drivers');
    expect(response.status()).toBe(200);
    return (await response.json()) as DriverConfiguration;
  };
  const readStatus = async () => {
    const response = await context.request.get(state.admin_url + '/admin/api/ai/codex');
    expect(response.status()).toBe(200);
    return (await response.json()) as CodexStatus;
  };
  const safeFailure = async (failure: OperationFailure, container: Locator) => {
    expect(failure.id).toMatch(/^[a-f0-9]{32}$/);
    expect(failure.site_status).toBe(502);
    expect(failure.saved).toBe(true);
    expect(failure.details.headers_received).toBe(true);
    expect(failure.details.upstream_status).toBe(403);
    expect(JSON.stringify(failure.details.correlation)).toContain(requestID);
    for (const marker of privateMarkers) expect(JSON.stringify(failure)).not.toContain(marker);
    const response = await context.request.get(
      state.admin_url + '/admin/api/ai/diagnostics/' + failure.id,
    );
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual(failure);
    await container.locator('summary').filter({ hasText: copy.diagnostic.details }).click();
    await expect(container.getByText(failure.id, { exact: true })).toBeVisible();
    await expect(container).toContainText(copy.diagnostic.siteStatus.replace('{{status}}', '502'));
    await expect(
      container.getByText(copy.diagnostic.upstreamStatus.replace('{{status}}', '403'), {
        exact: true,
      }),
    ).toBeVisible();
    await container.locator('summary').filter({ hasText: common.common.failure.technical }).click();
    await expect(container.getByText(requestID, { exact: true })).toBeVisible();
  };
  const initialCounts = await control('stats');
  let previousAdminBinding: DriverBinding | undefined;
  let seeded = false;
  try {
    previousAdminBinding = (await readConfiguration()).bindings.find(
      (entry) => entry.scope === 'admin_chat' && entry.actor_id === '0',
    );
    await control('connect');
    seeded = true;
    const connected = await readStatus();
    expect(connected.connected).toBe(true);
    const page = await context.newPage();
    const errors: string[] = [];
    const externalBrowserRequests: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      if (['auth.openai.com', 'chatgpt.com'].includes(new URL(request.url()).hostname))
        externalBrowserRequests.push(request.method());
    });
    const usagePath = '/admin/api/ai/codex/usage';
    const initialUsageResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === usagePath,
    );
    await page.goto(state.admin_url + '/ai?ai_tab=settings');
    await page.getByRole('tab', { name: copy.connectedAccounts, exact: true }).click();
    const initialResponse = await initialUsageResponse;
    expect(initialResponse.status()).toBe(200);
    const initialUsage = (await initialResponse.json()) as CodexUsage;
    expect(initialUsage.official.availability).toBe('available');
    expect(initialUsage.official.data?.plan_type).toBe('synthetic-browser-plan');
    expect(initialUsage.official.data?.buckets[0]?.windows[0]?.window_seconds).toBe(1200);
    expect(initialUsage.local.availability).toBe('available');
    expect(initialUsage.local.data).not.toBeNull();
    const codex = page.getByRole('region', { name: copy.codex.title, exact: true });
    await expect(codex).toContainText('Synthetic browser connection');
    await expect(codex).toContainText('Synthetic quota workspace');
    await expect(codex.getByRole('progressbar', { name: copy.quota.primary })).toHaveAttribute(
      'value',
      '25',
    );
    const local = codex.locator('details').filter({
      has: page.locator('summary', { hasText: copy.quota.localTitle }),
    });
    await expect(local.getByText(copy.quota.localScope, { exact: true })).toBeVisible();
    await expect(local.getByRole('button', { name: copy.quota.records })).toBeVisible();
    const localNumbers = await local.locator('.agent-token-grid strong').allTextContents();
    expect(localNumbers).toHaveLength(7);

    await page.getByRole('tab', { name: copy.driverSourcesAndBindings, exact: true }).click();
    await page.getByRole('button', { name: copy.drivers.addSource, exact: true }).click();
    const form = page.getByRole('form', { name: copy.drivers.editSource, exact: true });
    await form.getByLabel(copy.drivers.provider, { exact: true }).selectOption('codex');
    await form.getByLabel(copy.drivers.name, { exact: true }).fill(sourceName);
    const model = form.getByLabel(common.common.connections.model, { exact: true });
    await model.fill(modelA);
    await form.getByRole('button', { name: common.common.save, exact: true }).click();
    await expect
      .poll(async () =>
        (await readConfiguration()).profiles.some((entry) => entry.name === sourceName),
      )
      .toBe(true);
    const profile = (await readConfiguration()).profiles.find(
      (entry) => entry.name === sourceName,
    )!;
    const bindings = page.getByRole('region', { name: copy.drivers.bindings, exact: true });
    const administrator = bindings.locator('form').filter({
      has: page.getByLabel(copy.drivers.scopes.admin_chat, { exact: true }),
    });
    await administrator.getByRole('combobox').selectOption(profile.id);
    await administrator.getByRole('button', { name: common.common.save, exact: true }).click();
    await expect(
      administrator.getByRole('button', { name: common.common.save, exact: true }),
    ).toBeDisabled();
    await expect
      .poll(
        async () =>
          (await readConfiguration()).bindings.find(
            (entry) => entry.scope === 'admin_chat' && entry.actor_id === '0',
          )?.driver_id,
      )
      .toBe(profile.id);
    const savedBindings = (await readConfiguration()).bindings;
    expect(savedBindings).toContainEqual(
      expect.objectContaining({ scope: 'admin_chat', driver_id: profile.id }),
    );

    const modelsPath = '/admin/api/ai/drivers/' + profile.id + '/models';
    const fetchModels = async (label = copy.discoverModels) => {
      const pending = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === modelsPath && response.request().method() === 'POST',
      );
      await form.getByRole('button', { name: label, exact: true }).click();
      return pending;
    };
    const firstModels = await fetchModels();
    expect(firstModels.status()).toBe(200);
    expect((await firstModels.json()).models.map((entry: { id: string }) => entry.id)).toEqual([
      modelA,
      modelB,
    ]);
    await model.fill('');
    await model.press('ArrowDown');
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(2);
    await model.press('Escape');
    await model.fill(modelA);
    await model.press('Escape');
    const catalogue = form.locator('p').filter({
      hasText: copy.quota.catalogueUpdated.replace('{{count}}', '2'),
    });
    await expect(catalogue).toBeVisible();
    const catalogueTime = await catalogue.locator('.agent-number').innerText();
    await control('forbidden');
    const failedModels = await fetchModels();
    expect(failedModels.status()).toBe(502);
    const modelError = (await failedModels.json()).error as {
      request_id: string;
      operation_diagnostic: OperationFailure;
    };
    expect(modelError.request_id).toBe(modelError.operation_diagnostic.id);
    expect(modelError.operation_diagnostic.operation).toBe('model_catalogue');
    await safeFailure(modelError.operation_diagnostic, form);
    await expect(model).toHaveValue(modelA);
    await expect(form.getByLabel(copy.drivers.name, { exact: true })).toHaveValue(sourceName);
    await model.fill('');
    await model.press('ArrowDown');
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(2);
    await model.press('Escape');
    await model.fill(modelA);
    await model.press('Escape');
    await expect(catalogue.locator('.agent-number')).toHaveText(catalogueTime);
    await expect(catalogue).toContainText(copy.quota.stale);
    await inspectLayouts(page, 'codex-catalogue-failure', form);

    await model.fill(modelB);
    await model.press('ArrowDown');
    await page.getByRole('option', { name: modelB, exact: true }).click();
    await expect(model).toHaveValue(modelB);
    const retriedModels = await fetchModels(copy.drivers.retryCatalogue);
    expect(retriedModels.status()).toBe(502);
    await expect(model).toHaveValue(modelB);
    const unchanged = (await readConfiguration()).profiles.find((entry) => entry.id === profile.id);
    expect(unchanged?.settings.model).toBe(modelA);
    expect(unchanged?.settings.revision).toBe(profile.settings.revision);
    await form.getByRole('button', { name: common.common.save, exact: true }).click();
    await expect
      .poll(
        async () =>
          (await readConfiguration()).profiles.find((entry) => entry.id === profile.id)?.settings
            .model,
      )
      .toBe(modelB);
    expect((await readConfiguration()).bindings).toEqual(savedBindings);

    const refreshUsage = async () => {
      const pending = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === usagePath && url.searchParams.get('refresh') === '1';
      });
      await codex.getByRole('button', { name: copy.quota.refresh, exact: true }).click();
      const response = await pending;
      expect(response.status()).toBe(200);
      return (await response.json()) as CodexUsage;
    };
    await page.getByRole('tab', { name: copy.connectedAccounts, exact: true }).click();
    const failedUsage = await refreshUsage();
    expect(failedUsage.official.availability).toBe('unavailable');
    expect(failedUsage.official.stale).toBe(true);
    expect(failedUsage.official.fetched_at).toBe(initialUsage.official.fetched_at);
    expect(failedUsage.official.data).toEqual(initialUsage.official.data);
    expect(failedUsage.official.error?.operation).toBe('codex_quota');
    await safeFailure(failedUsage.official.error!, codex);
    await expect(codex.getByText(copy.quota.stale, { exact: true })).toBeVisible();
    await expect(codex.getByRole('progressbar', { name: copy.quota.primary })).toHaveAttribute(
      'value',
      '25',
    );
    expect(failedUsage.local.error).toBeUndefined();
    expect(failedUsage.local.data?.requests).toBe(initialUsage.local.data?.requests);
    await expect(local.getByText(copy.quota.localScope, { exact: true })).toBeVisible();
    await expect(local.locator('.agent-token-grid strong')).toHaveText(localNumbers);
    await expect(
      codex.getByRole('button', { name: copy.codex.disconnect, exact: true }),
    ).toBeEnabled();
    expect(await readStatus()).toMatchObject({ connected: true, revision: connected.revision });
    for (const marker of privateMarkers)
      await expect(page.locator('body')).not.toContainText(marker);
    await inspectLayouts(page, 'codex-quota-failure', codex);

    const beforeRecovery = await control('success');
    const recovered = await refreshUsage();
    expect(recovered.official.availability).toBe('available');
    expect(recovered.official.stale).toBe(false);
    expect(recovered.official.error).toBeUndefined();
    await expect(codex.getByText(copy.quota.stale, { exact: true })).toHaveCount(0);
    await expect(codex.locator('summary').filter({ hasText: copy.diagnostic.details })).toHaveCount(
      0,
    );
    await expect(codex.getByRole('progressbar', { name: copy.quota.primary })).toHaveAttribute(
      'value',
      '40',
    );
    await expect(local.locator('.agent-token-grid strong')).toHaveText(localNumbers);
    await inspectLayouts(page, 'codex-quota-recovered', codex);
    expect(await control('stats')).toEqual({
      models: initialCounts.models + 3,
      usage: beforeRecovery.usage + 1,
      forbidden_models: initialCounts.forbidden_models + 2,
      forbidden_usage: initialCounts.forbidden_usage + 1,
      denied: initialCounts.denied,
    });
    expect(beforeRecovery.usage).toBe(initialCounts.usage + 2);
    expect(externalBrowserRequests).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    try {
      for (const page of context.pages()) await page.close();
      const configuration = await readConfiguration();
      const profile = configuration.profiles.find((entry) => entry.name === sourceName);
      const current = configuration.bindings.find(
        (entry) => entry.scope === 'admin_chat' && entry.actor_id === '0',
      );
      if (profile && current?.driver_id === profile.id) {
        const response = await context.request.put(
          state.admin_url + '/admin/api/ai/driver-bindings',
          {
            headers: { Origin: state.admin_url },
            data: {
              scope: 'admin_chat',
              actor_id: '0',
              driver_id: previousAdminBinding?.driver_id ?? null,
              expected_revision: current.revision,
            },
          },
        );
        expect(response.status()).toBe(200);
      }
      if (profile) {
        const response = await context.request.delete(
          state.admin_url + '/admin/api/ai/drivers/' + profile.id,
          {
            headers: { Origin: state.admin_url },
            data: { expected_revision: profile.settings.revision },
          },
        );
        expect(response.status()).toBe(200);
      }
      if (seeded) {
        const status = await readStatus();
        if (status.connected) {
          const response = await context.request.post(
            state.admin_url + '/admin/api/ai/codex/logout',
            {
              headers: { Origin: state.admin_url },
              data: { expected_revision: status.revision },
            },
          );
          expect(response.status()).toBe(200);
        }
        expect((await readStatus()).connected).toBe(false);
        expect.soft((await control('stats')).denied).toBe(initialCounts.denied);
      }
    } finally {
      await context.close();
    }
  }
});
