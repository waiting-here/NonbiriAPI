import {
  expectControlsInFrame,
  expectReadableNumbers,
  expectSingleLineActions,
  expectWholeWords,
  submitPendingReview,
  withEnlargedView,
} from '../controls';
import { randomUUID } from 'node:crypto';
import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import common from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import commonZh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };
import userZh from '../../src/user/i18n/zh.json' with { type: 'json' };
import adminEn from '../../src/admin/i18n/en.json' with { type: 'json' };
import userEn from '../../src/user/i18n/en.json' with { type: 'json' };
import bindingCopy from '../../src/user/features/core/models/binding-copy/en.json' with { type: 'json' };
import type { NativeService } from '../../src/shared/nativeServices';
import type { DonationUse } from '../../src/shared/operations/donationUses';
import {
  expectUpstreamArrow,
  fillService,
  selectCustomService,
  submitService,
} from '../service-onboarding';
import {
  type Identity,
  type Credential,
  type Entry,
  type Key,
  type Source,
  type DonationKey,
  type Donation,
  type Bindings,
  type Numbered,
  fixture,
  session,
  api,
  userAPI,
  adminAPI,
  protocolServices,
  qualifyForSteward,
  responseFor,
  openFold,
  screenshot,
  baseURL,
  connection,
  entry,
  credential,
  donate,
  uses,
  endDonation,
  approve,
} from './donation-use-fixture';

const c = common.common.connections;
const native = common.common.modelTypes;
const channels = adminEn.admin.mainstreamChannels;
const services = userEn.user.services;
test.skip(
  process.env.NONBIRI_MANAGEMENT_BROWSER !== '1',
  'Requires the isolated management fixture.',
);
async function checkServiceChoice(form: Locator, label: string, value: string) {
  const choice = form.getByRole('combobox', { name: label, exact: true });
  await expect(choice).toHaveValue(value);
  await withEnlargedView(form.page(), 320, 'text', async () => {
    const submit = form.locator('.service-create > form button[type="submit"]');
    await expectControlsInFrame(submit, '.service-create');
    const visible = choice.locator('..').locator('.nb-wrapping-select__label');
    await expect(visible).toHaveText(await choice.locator('option:checked').innerText());
    await expectControlsInFrame(visible, '.service-create');
    await expectControlsInFrame(choice, '.service-create');
    await choice.focus();
    await expect(choice).toBeFocused();
    expect(
      await choice.evaluate(
        (el: HTMLSelectElement) => el.required && el.form?.id === el.getAttribute('form'),
      ),
    ).toBe(true);
  });
}

async function noSecrets(page: Page, secrets: string[]) {
  const snapshot = await page.evaluate(() =>
    JSON.stringify({
      url: location.href,
      dom: document.documentElement.outerHTML,
      inputs: [...document.querySelectorAll('input')].map((input) => input.value),
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage),
    }),
  );
  for (const secret of secrets) expect(snapshot).not.toContain(secret);
}

test('connection search exposes entry context and separate System One setup', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  try {
    const marker = 'search-' + randomUUID();
    const name = 'Recognizable provider ' + randomUUID();
    const group = await connection(owner, name);
    const origin = await baseURL(owner);
    const primaryURL = origin + '/long-path-' + 'catalog-'.repeat(18);
    const primaryNote = 'Primary endpoint ' + 'readable provider note '.repeat(12);
    for (const [base, note] of [
      [primaryURL, primaryNote],
      [origin + '/' + marker, 'Secondary ' + marker],
    ]) {
      await userAPI<Entry>(owner, '/api/endpoints', 'POST', {
        connection_id: group.id,
        source: 'custom',
        connector_type: 'openai-compatible',
        base_url: base,
        note,
        enabled: true,
        native_services: ['chat_completions', 'responses'],
      });
    }
    const page = await owner.newPage();
    await page.goto(fixture().user_url + '/endpoints');
    await page.getByRole('searchbox', { name: c.connectionSearch, exact: true }).fill(marker);
    const searchResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === 'GET' &&
        url.pathname === '/api/connections' &&
        url.searchParams.get('q') === marker
      );
    });
    await page.getByRole('button', { name: common.common.search, exact: true }).click();
    const result = await searchResponse;
    expect(result.status()).toBe(200);
    await result.finished();
    const table = page.getByRole('table', { name: c.yourConnections, exact: true });
    await expect(table.getByRole('row')).toHaveCount(2);
    const row = table.getByRole('row').filter({ hasText: name });
    await expect(row.getByText(primaryURL, { exact: true })).toBeVisible();
    const entryNote = row.locator('.connection-summary__note').filter({ hasText: primaryNote });
    await expect(entryNote).toHaveText(primaryNote);
    const moreNote = entryNote.locator('..').locator('summary');
    if (await entryNote.evaluate((el) => el.scrollHeight > el.clientHeight)) {
      await moreNote.click();
      await expect(entryNote.locator('..').locator('.nb-text-summary-full')).toHaveText(
        primaryNote,
      );
      await moreNote.click();
    }
    for (const width of [1440, 390]) {
      for (const theme of ['light', 'dark'] as const) {
        await screenshot(page, info, 'connection-identification', width, theme, row, {
          entry_count: 2,
          matched_secondary_entry: true,
        });
      }
    }
    await row.getByRole('link', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name, level: 1, exact: true })).toBeVisible();
    await page.getByRole('tab', { name: c.editConnection, exact: true }).click();
    await expect(page.getByRole('textbox', { name: c.name, exact: true })).toHaveValue(name);
    const savedName = name + ' updated';
    let releaseRead!: () => void;
    const heldRead = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let refreshStarted = false;
    const entriesPath = '/api/connections/' + group.id + '/entries';
    await page.route('**' + entriesPath + '*', async (route) => {
      refreshStarted = true;
      await heldRead;
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    });
    try {
      await page.getByRole('textbox', { name: c.name, exact: true }).fill(savedName);
      await page.getByRole('button', { name: c.save, exact: true }).click();
      await expect.poll(() => refreshStarted).toBe(true);
      await expect(
        page.getByRole('heading', { name: savedName, level: 1, exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('tab', { name: c.entries, exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    } finally {
      releaseRead();
      await page.unrouteAll({ behavior: 'wait' });
    }
    await page.reload();
    await expect(page.getByRole('heading', { name: savedName, exact: true })).toBeVisible();
    await page.getByRole('tab', { name: c.entries, exact: true }).click();
    await page.getByRole('button', { name: c.addEntry, exact: true }).click();
    const form = page.getByRole('dialog', { name: c.addEntry, exact: true });
    await selectCustomService(form);
    await form
      .getByRole('combobox', { name: c.protocol, exact: true })
      .selectOption('typesafe-systemone');
    await expect(form.getByRole('checkbox', { name: native.systemone, exact: true })).toHaveCount(
      0,
    );
    await expect(form.getByRole('checkbox', { name: native.decisions, exact: true })).toHaveCount(
      0,
    );
    await screenshot(page, info, 'system-one-entry', 390, 'dark', form, {
      protocol: 'typesafe-systemone',
    });
    await form.getByRole('button', { name: c.close, exact: true }).first().click();
    await page.getByRole('link', { name: c.backToConnections, exact: true }).click();
    await expect(
      page.getByRole('searchbox', { name: c.connectionSearch, exact: true }),
    ).toHaveValue(marker);
    await expect(page.getByRole('link', { name: savedName, exact: true })).toBeVisible();
  } finally {
    await owner.close();
  }
});

test('new System One key discovers OpenAI models before any extra save', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  const tag = 'System One default ' + randomUUID().slice(0, 8);
  let group: Identity | undefined;
  try {
    group = await connection(owner, tag);
    await credential(owner, group, tag, 'synthetic-image-credential');
    const base = await baseURL(owner);
    const page = await owner.newPage();
    await page.goto(fixture().user_url + '/endpoints?connection_id=' + group.id);
    await page.getByRole('button', { name: c.addEntry, exact: true }).click();
    const form = page.getByRole('dialog', { name: c.addEntry, exact: true });
    await selectCustomService(form);
    await form.getByLabel(services.serviceAddress, { exact: true }).fill(base);
    await form.getByLabel(userEn.user.workflows.serviceName, { exact: true }).fill(tag);
    await form
      .getByRole('combobox', { name: c.protocol, exact: true })
      .selectOption('typesafe-systemone');
    await checkServiceChoice(form, c.protocol, 'typesafe-systemone');
    await openFold(form, c.discoveryOptional);
    await expect(
      form.getByRole('checkbox', { name: userEn.user.workflows.discoverModels, exact: true }),
    ).toBeChecked();
    await expect(form.getByRole('combobox', { name: c.listFormat, exact: true })).toHaveValue(
      'openai',
    );
    await form
      .getByRole('table', { name: c.chooseCredential, exact: true })
      .getByRole('row')
      .filter({ hasText: tag })
      .getByRole('button', { name: c.select, exact: true })
      .click();
    const extraSaves: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'PATCH' && /\/(keys|discovery-sources)\//.test(path))
        extraSaves.push(path);
      if (request.method() === 'POST' && path.endsWith('/discovery-sources')) extraSaves.push(path);
    });
    await submitService(form);
    const entries = await userAPI<Numbered<Entry>>(
      owner,
      '/api/connections/' + group.id + '/entries?page=1&page_size=20',
    );
    const target = entries.data.find((row) => row.note === tag)!;
    expect(target.native_services).toEqual(['systemone']);
    const keys = await userAPI<Numbered<Key>>(
      owner,
      '/api/endpoints/' + target.id + '/keys?page=1&page_size=20',
    );
    expect(keys.data).toHaveLength(1);
    const key = keys.data[0]!;
    expect(key.discovery_source_id).not.toBeNull();
    const sourcePath = '/api/discovery-sources/' + key.discovery_source_id;
    const source = await userAPI<Source & { list_format: string }>(owner, sourcePath);
    expect(source.list_format).toBe('openai');
    const modelsPath = '/api/endpoints/' + target.id + '/keys/' + key.id + '/models';
    await expect
      .poll(
        async () =>
          (await userAPI<{ evidence: { state: string } }>(owner, modelsPath)).evidence.state,
      )
      .toBe('succeeded');
    const catalog = await userAPI<{ automatic_entries: { upstream_model_id: string }[] }>(
      owner,
      modelsPath,
    );
    expect(catalog.automatic_entries.length).toBeGreaterThan(0);
    expect(extraSaves).toEqual([]);
    await expect(
      form.getByRole('button', { name: services.fetchModels, exact: true }),
    ).toBeEnabled();
    for (const width of [1440, 390])
      for (const theme of ['light', 'dark'] as const)
        await screenshot(
          page,
          info,
          'system-one-default-models',
          width,
          theme,
          form.locator('.service-key-models'),
          {
            protocol: 'typesafe-systemone',
            list_format: source.list_format,
            discovered: catalog.automatic_entries.length,
            extra_saves: extraSaves.length,
          },
        );
    await noSecrets(page, ['synthetic-image-credential']);
  } finally {
    try {
      if (group) {
        const current = await userAPI<Identity>(owner, '/api/connections/' + group.id);
        await userAPI(
          owner,
          '/api/connections/' + group.id,
          'DELETE',
          { expected_revision: current.revision },
          204,
        );
      }
    } finally {
      await owner.close();
    }
  }
});

test('dedicated HTTP rerank service creation accepts a custom path without a format choice', async ({
  browser,
}) => {
  const owner = await session(browser, 'owner');
  const r = common.common.nativeServices;
  const tag = 'Dedicated rerank ' + randomUUID().slice(0, 8);
  try {
    const group = await connection(owner, tag);
    await credential(owner, group, tag, 'synthetic-dedicated-rerank');
    const base = await baseURL(owner);
    const page = await owner.newPage();
    await page.goto(fixture().user_url + '/endpoints?connection_id=' + group.id);
    await page.getByRole('button', { name: c.addEntry, exact: true }).click();
    const form = page.getByRole('dialog', { name: c.addEntry, exact: true });
    await fillService(form, { name: tag, url: base, discovery: false });
    await form
      .getByRole('combobox', { name: c.protocol, exact: true })
      .selectOption('cohere-rerank');
    await openFold(form, r.rerankSettings);
    await form.getByLabel(r.rerankPath, { exact: false }).fill('/custom/reranks');
    await expect(form.getByRole('combobox', { name: r.rerankFormat, exact: true })).toHaveCount(0);
    await submitService(form);
    const endpoint = (
      await userAPI<Numbered<Entry & { rerank_path: string; rerank_url: string }>>(
        owner,
        '/api/connections/' + group.id + '/entries?page=1&page_size=20',
      )
    ).data.find((row) => row.note === tag)!;
    expect(endpoint).toMatchObject({
      native_services: ['rerank'],
      rerank_path: '/custom/reranks',
      rerank_url: new URL(base).origin + '/custom/reranks',
    });
  } finally {
    await owner.close();
  }
});

test('custom rerank paths keep self-use separate from charity overrides and donated inheritance', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  const admin = await session(browser, 'admin');
  const junior = await session(browser, 5);
  const senior = await session(browser, 6);
  const r = common.common.nativeServices;
  const tag = 'Rerank paths ' + randomUUID().slice(0, 8);
  let donationId: string | undefined;
  try {
    const group = await connection(owner, tag);
    await credential(owner, group, tag, 'synthetic-rerank-credential');
    const base = await baseURL(owner);
    const origin = new URL(base).origin;
    const donatedPath = '/compatible-api/v1/reranks';
    const page = await owner.newPage();
    await page.goto(fixture().user_url + '/endpoints?connection_id=' + group.id);
    await page.getByRole('button', { name: c.addEntry, exact: true }).click();
    const form = page.getByRole('dialog', { name: c.addEntry, exact: true });
    await fillService(form, { name: tag, url: base, discovery: false });
    await openFold(form, r.rerankSettings);
    await form.getByLabel(r.rerankPath, { exact: false }).fill(donatedPath);
    await expect(form.getByText(origin + donatedPath, { exact: true })).toBeVisible();
    await submitService(form);
    type RerankEntry = Entry & {
      rerank_path: string;
      rerank_url: string;
      rerank_path_configurable: boolean;
    };
    const endpoint = (
      await userAPI<Numbered<RerankEntry>>(
        owner,
        '/api/connections/' + group.id + '/entries?page=1&page_size=20',
      )
    ).data.find((row) => row.note === tag)!;
    expect(endpoint).toMatchObject({
      rerank_path: donatedPath,
      rerank_url: origin + donatedPath,
      rerank_path_configurable: true,
    });
    const key = (
      await userAPI<Numbered<Key>>(
        owner,
        '/api/endpoints/' + endpoint.id + '/keys?page=1&page_size=20',
      )
    ).data[0]!;
    const donation = await donate(owner, key, ['chat_completions', 'rerank'], tag);
    donationId = donation.id;

    await page.goto(
      fixture().user_url +
        '/endpoints?connection_id=' +
        group.id +
        '&connection_view=entries&endpoint_id=' +
        endpoint.id,
    );
    const settings = await openFold(page, services.endpointSettings);
    const path = settings.getByLabel(r.rerankPath, { exact: false });
    await expect(path).toHaveValue(donatedPath);
    await path.fill('/self/reranks');
    for (const width of [1440, 390])
      for (const theme of ['light', 'dark'] as const)
        await screenshot(page, info, 'rerank-service-settings', width, theme, path, {
          source: 'self',
          baseURL: base,
        });
    const saved = responseFor(page, 'PATCH', '/api/endpoints/' + endpoint.id);
    await settings.getByRole('button', { name: c.save, exact: true }).click();
    expect((await saved).status()).toBe(200);
    expect(
      (await uses(owner, donation.id)).find((row) => row.native_service === 'rerank'),
    ).toMatchObject({ rerank_path_override: null, effective_rerank_url: origin + donatedPath });

    const reviewer = await admin.newPage();
    await reviewer.goto(
      fixture().admin_url + '/charity?charity_section=donations&donation_id=' + donation.id,
    );
    const materials = await openFold(reviewer, c.donationMaterials);
    const charity = materials
      .locator('form')
      .filter({ has: reviewer.getByRole('group', { name: r.charityRerankSettings, exact: true }) });
    await charity
      .getByRole('combobox', { name: r.charityRerankSource, exact: true })
      .selectOption('custom');
    await charity.getByLabel(r.rerankPath, { exact: false }).fill('/charity/reranks');
    for (const width of [1440, 390])
      for (const theme of ['light', 'dark'] as const)
        await screenshot(reviewer, info, 'rerank-approval-settings', width, theme, charity, {
          role: 'admin',
          scope: 'charity',
        });
    const rerankUse = (await uses(owner, donation.id)).find(
      (row) => row.native_service === 'rerank',
    )!;
    const overrideSaved = responseFor(
      reviewer,
      'PATCH',
      '/admin/api/donations/' + donation.id + '/uses/' + rerankUse.id,
    );
    await charity.getByRole('button', { name: r.saveCharityRerank, exact: true }).click();
    const overrideReceipt = await overrideSaved;
    expect(overrideReceipt.status()).toBe(200);
    expect(overrideReceipt.request().postDataJSON()).toEqual({
      expected_revision: rerankUse.revision,
      rerank_path_override: '/charity/reranks',
    });
    await expect(
      charity.getByRole('button', { name: r.saveCharityRerank, exact: true }),
    ).toBeDisabled();
    await submitPendingReview(reviewer, c.approveAllUses);
    await expect
      .poll(async () => (await userAPI<Donation>(owner, '/api/donations/' + donation.id)).status)
      .toBe('approved');
    await qualifyForSteward(admin, donation, donation.keys[0]!.id, randomUUID().slice(0, 8));

    for (const [context, level] of [
      [junior, 5],
      [senior, 6],
    ] as const) {
      const manager = await context.newPage();
      await manager.goto(
        fixture().user_url +
          '/steward?tab=charity&charity_section=donations&donation_id=' +
          donation.id,
      );
      const details = await openFold(manager, c.donationMaterials);
      const control = details.locator('form').filter({
        has: manager.getByRole('group', { name: r.charityRerankSettings, exact: true }),
      });
      const select = control.getByRole('combobox', { name: r.charityRerankSource, exact: true });
      await expect(select).toHaveValue('custom');
      await control.getByLabel(r.rerankPath, { exact: false }).fill('');
      const button = control.getByRole('button', { name: r.saveCharityRerank, exact: true });
      await button.click();
      await expect(button).toBeDisabled();
      const standard = (await uses(owner, donation.id)).find(
        (row) => row.native_service === 'rerank',
      )!;
      expect(standard).toMatchObject({
        rerank_path_override: '',
        effective_rerank_url: base.replace(/\/+$/, '') + '/rerank',
      });
      for (const width of [1440, 390])
        for (const theme of ['light', 'dark'] as const)
          await screenshot(manager, info, 'rerank-steward-' + level, width, theme, control, {
            role: level,
            scope: 'charity',
          });
      await select.selectOption('inherit');
      await button.click();
      await expect(button).toBeDisabled();
      expect(
        (await uses(owner, donation.id)).find((row) => row.native_service === 'rerank'),
      ).toMatchObject({ rerank_path_override: null, effective_rerank_url: origin + donatedPath });
      if (level === 5) {
        await select.selectOption('custom');
        await control.getByLabel(r.rerankPath, { exact: false }).fill('/senior-review/reranks');
        await button.click();
        await expect(button).toBeDisabled();
      }
    }
    expect(await userAPI<RerankEntry>(owner, '/api/endpoints/' + endpoint.id)).toMatchObject({
      rerank_path: '/self/reranks',
      rerank_url: origin + '/self/reranks',
    });
    await noSecrets(page, ['synthetic-rerank-credential']);
  } finally {
    try {
      if (donationId) await endDonation(owner, donationId);
    } finally {
      await Promise.all([owner, admin, junior, senior].map((context) => context.close()));
    }
  }
});

for (const configuredCatalog of [false, true]) {
  test(`donation catalog ${configuredCatalog ? 'configured' : 'standard'} works before and after approval without sharing consent`, async ({
    browser,
  }, info) => {
    const owner = await session(browser, 'owner');
    const admin = await session(browser, 'admin');
    const manager = configuredCatalog ? admin : await session(browser, 6);
    const tag = 'Catalog access ' + randomUUID().slice(0, 8);
    let donationId: string | undefined;
    try {
      const group = await connection(owner, tag);
      const saved = await credential(owner, group, tag, 'synthetic-image-credential');
      const value = await entry(
        owner,
        group,
        saved,
        await baseURL(owner),
        tag,
        ['chat_completions'],
        configuredCatalog,
      );
      expect(Boolean(value.key.discovery_source_id)).toBe(configuredCatalog);
      const donation = await donate(owner, value.key, ['chat_completions'], tag);
      donationId = donation.id;
      const page = await manager.newPage();
      const origin = configuredCatalog ? fixture().admin_url : fixture().user_url;
      const path = configuredCatalog
        ? '/charity?charity_section=donations&donation_id='
        : '/steward?tab=charity&charity_section=donations&donation_id=';
      const prefix = configuredCatalog ? '/admin/api' : '/api/steward';
      for (const status of ['pending', 'approved']) {
        if (status === 'approved') await approve(admin, owner, donation);
        await page.goto(origin + path + donation.id);
        const use = page.locator('.donation-discovery').filter({
          has: page.getByRole('button', {
            name: common.common.donationDiscovery.one,
            exact: true,
          }),
        });
        const fetchButton = use.getByRole('button', {
          name: common.common.donationDiscovery.one,
          exact: true,
        });
        await expect(fetchButton).toBeEnabled();
        const result = responseFor(
          page,
          'POST',
          prefix +
            '/donations/' +
            donation.id +
            '/keys/' +
            donation.keys[0]!.id +
            '/models/refresh',
        );
        await fetchButton.click();
        expect((await result).status()).toBe(202);
        const completed = use.getByRole('status');
        await expect(completed).toContainText(
          'Donation ' + donation.id + ' · key ' + donation.keys[0]!.id,
        );
        await expect(completed).toHaveText(/Models fetched \(\d+\)$/);
        await expect(use.getByText(common.common.donationDiscovery.results)).toHaveCount(0);
        if (status === 'pending')
          for (const width of [1440, 390])
            for (const theme of ['light', 'dark'] as const) {
              await screenshot(
                page,
                info,
                'donation-catalog-' + (configuredCatalog ? 'configured' : 'standard'),
                width,
                theme,
                use,
                { status, configuredCatalog },
              );
            }
      }
    } finally {
      try {
        if (donationId) await endDonation(owner, donationId);
      } finally {
        await Promise.all([...new Set([owner, admin, manager])].map((context) => context.close()));
      }
    }
  });
}

test('service keys reject cross-service reuse while shared versions preserve charity approval', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  const admin = await session(browser, 'admin');
  const tag = 'Shared ' + randomUUID().slice(0, 8);
  const secrets = [
    'synthetic-shared-' + randomUUID(),
    'synthetic-rotation-' + randomUUID(),
    'synthetic-isolated-' + randomUUID(),
  ];
  try {
    const base = await baseURL(owner);
    const first = await connection(owner, tag + ' original');
    const second = await connection(owner, tag + ' retained');
    const saved = await credential(owner, first, tag, secrets[0]!);
    const a = await entry(owner, first, saved, base, tag + ' A', ['chat_completions']);
    const b = await entry(owner, first, saved, base, tag + ' B', ['chat_completions']);
    const isolated = await credential(owner, second, tag + ' isolated key', secrets[2]!);
    const other = await entry(owner, second, isolated, base, tag + ' isolated endpoint', [
      'chat_completions',
    ]);
    await userAPI(
      owner,
      '/api/endpoints/' + other.endpoint.id + '/keys',
      'POST',
      {
        credential_id: saved.id,
        note: 'Cross-service reference',
        enabled: true,
        ownership_confirmed: true,
        force_store_false: false,
        native_services: ['chat_completions'],
      },
      404,
    );
    const page = await owner.newPage();
    await page.goto(fixture().user_url + '/endpoints?connection_id=' + second.id);
    await page.getByRole('button', { name: c.addEntry, exact: true }).click();
    const newEndpoint = page.getByRole('dialog', { name: c.addEntry, exact: true });
    const availableKeys = newEndpoint.getByRole('table', { name: c.chooseCredential, exact: true });
    await expect(availableKeys.getByText(tag + ' isolated key', { exact: true })).toBeVisible();
    await expect(availableKeys.getByText(tag, { exact: true })).toHaveCount(0);
    await newEndpoint.getByRole('button', { name: c.close, exact: true }).click();
    const source = await userAPI<Source>(
      owner,
      '/api/connections/' + first.id + '/discovery-sources',
      'POST',
      {
        name: tag + ' separate directory',
        base_url: base + '/unavailable',
        list_format: 'openai',
        credential_id: saved.id,
        enabled: true,
      },
    );
    a.key = await userAPI<Key>(
      owner,
      '/api/endpoints/' + a.endpoint.id + '/keys/' + a.key.id,
      'PATCH',
      {
        expected_revision: a.key.revision,
        discovery_source_id: source.id,
      },
    );
    await userAPI(
      owner,
      '/api/endpoints/' + b.endpoint.id + '/keys/' + b.key.id,
      'PATCH',
      {
        expected_revision: b.key.revision,
        discovery_source_id: source.id,
      },
      409,
    );
    await userAPI(
      owner,
      '/api/endpoints/' + other.endpoint.id + '/keys/' + other.key.id,
      'PATCH',
      {
        expected_revision: other.key.revision,
        discovery_source_id: source.id,
      },
      404,
    );
    const donation = await donate(owner, a.key, ['chat_completions'], tag);
    await approve(admin, owner, donation);
    const groupURL = '/endpoints?connection_id=' + first.id;
    await page.goto(
      fixture().user_url + groupURL + '&endpoint_id=' + a.endpoint.id + '&key_id=' + a.key.id,
    );
    const refreshed = responseFor(
      page,
      'POST',
      '/api/endpoints/' + a.endpoint.id + '/keys/' + a.key.id + '/models/refresh',
    );
    await page.getByRole('button', { name: services.fetchModels, exact: true }).click();
    expect((await refreshed).status()).toBe(202);
    await expect
      .poll(async () => (await userAPI<Source>(owner, '/api/discovery-sources/' + source.id)).state)
      .toBe('failed');
    await page.reload();
    await expect(page.getByText(services.retainedCatalog, { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: c.credentials, exact: true }).click();
    const serviceKeys = page.getByRole('tabpanel', { name: c.credentials, exact: true });
    await serviceKeys
      .getByRole('row')
      .filter({ hasText: tag })
      .getByRole('button', { name: c.manage, exact: true })
      .click();
    await page.getByRole('button', { name: c.rotate, exact: true }).click();
    const impact = await userAPI<{ summary: unknown }>(
      owner,
      '/api/credentials/' + saved.id + '/impact?kind=personal&page=1&page_size=20',
    );
    expect(impact.summary).toEqual({
      endpoint_keys: '2',
      donation_keys: '1',
      discovery_sources: '1',
    });
    await page.getByLabel(c.newSecret, { exact: true }).fill(secrets[1]!);
    await page.getByLabel(c.ownership, { exact: true }).check();
    const rotated = responseFor(page, 'POST', '/api/credentials/' + saved.id + '/versions');
    await page
      .locator('form')
      .filter({ has: page.getByLabel(c.newSecret, { exact: true }) })
      .getByRole('button', { name: c.rotate, exact: true })
      .click();
    expect((await rotated).status()).toBe(201);
    await expect
      .poll(
        async () =>
          (
            await userAPI<Numbered<Key>>(
              owner,
              '/api/endpoints/' + b.endpoint.id + '/keys?page=1&page_size=20',
            )
          ).data.find((row) => row.id === b.key.id)!.credential_version,
      )
      .toBe('2');
    expect(
      (await userAPI<Credential>(owner, '/api/credentials/' + isolated.id)).credential_version,
    ).toBe('1');
    expect(
      (
        await userAPI<Numbered<Key>>(
          owner,
          '/api/endpoints/' + other.endpoint.id + '/keys?page=1&page_size=20',
        )
      ).data[0]!.credential_version,
    ).toBe('1');
    const versions = await uses(owner, donation.id);
    expect(versions[0]!.approved?.credential_version).toBe('1');
    expect(versions[0]!.pending?.credential_version).toBe('2');
    expect(
      (await userAPI<Source>(owner, '/api/discovery-sources/' + source.id)).credential_version,
    ).toBe('2');
    expect(
      (
        await userAPI<{ summary: unknown }>(
          owner,
          '/api/credentials/' + saved.id + '/impact?kind=personal&page=1&page_size=20',
        )
      ).summary,
    ).toEqual(impact.summary);
    await openFold(serviceKeys, c.versionHistory);
    const oldRow = serviceKeys.getByRole('row').filter({
      has: page.getByText(c.versionNumber.replace('{{version}}', '1'), { exact: true }),
    });
    await oldRow.getByRole('button', { name: c.disable, exact: true }).click();
    const disabled = responseFor(page, 'PATCH', '/api/credentials/' + saved.id + '/versions/1');
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: c.disable, exact: true })
      .click();
    expect((await disabled).ok()).toBe(true);
    await expect
      .poll(
        async () =>
          (
            await userAPI<Numbered<{ credential_version: string; enabled: boolean }>>(
              owner,
              '/api/credentials/' + saved.id + '/versions?page=1&page_size=20',
            )
          ).data.find((row) => row.credential_version === '1')!.enabled,
      )
      .toBe(false);
    expect((await uses(owner, donation.id))[0]!.approved?.credential_version).toBe('1');
    const enabled = responseFor(page, 'PATCH', '/api/credentials/' + saved.id + '/versions/1');
    await oldRow.getByRole('button', { name: c.enable, exact: true }).click();
    expect((await enabled).ok()).toBe(true);
    await expect(oldRow.getByRole('button', { name: c.disable, exact: true })).toBeEnabled();
    await noSecrets(page, secrets);
    await screenshot(page, info, 'shared-versions', 1440, 'light', oldRow, {
      versions: await userAPI(
        owner,
        '/api/credentials/' + saved.id + '/versions?page=1&page_size=20',
      ),
      uses: await uses(owner, donation.id),
      impact: impact.summary,
    });
    await page.getByRole('button', { name: c.backToCredentials, exact: true }).click();
    await expect(
      page.getByRole('searchbox', { name: c.credentialSearch, exact: true }),
    ).toBeVisible();
    await page.getByRole('tab', { name: c.editConnection, exact: true }).click();
    await page.getByRole('button', { name: c.deleteConnection, exact: true }).click();
    const deleted = responseFor(page, 'DELETE', '/api/connections/' + first.id);
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: c.delete, exact: true })
      .click();
    expect((await deleted).status()).toBe(204);
    expect(
      (await owner.request.get(fixture().user_url + '/api/endpoints/' + a.endpoint.id)).status(),
    ).toBe(404);
    const retained = await userAPI<Credential>(owner, '/api/credentials/' + isolated.id);
    expect(retained.connection_id).toBe(second.id);
    expect(retained.credential_version).toBe('1');
    const membership = await userAPI<Numbered<Credential>>(
      owner,
      '/api/connections/' + second.id + '/credentials?page=1&page_size=20',
    );
    expect(membership.data.map((row) => row.id)).toContain(isolated.id);
    expect(membership.data.map((row) => row.id)).not.toContain(saved.id);
    const preservedKey = (
      await userAPI<Numbered<Key>>(
        owner,
        '/api/endpoints/' + other.endpoint.id + '/keys?page=1&page_size=20',
      )
    ).data[0]!;
    expect(preservedKey.credential_id).toBe(isolated.id);
    expect(preservedKey.credential_version).toBe('1');
    await page.goto(
      fixture().user_url + '/endpoints?connection_id=' + second.id + '&connection_view=credentials',
    );
    await page
      .getByRole('row')
      .filter({ hasText: tag + ' isolated key' })
      .getByRole('button', { name: c.manage, exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: tag + ' isolated key', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: c.backToCredentials, exact: true }).click();
    await page.getByRole('link', { name: c.backToConnections, exact: true }).click();
    await expect(
      page.getByRole('searchbox', { name: c.connectionSearch, exact: true }),
    ).toBeVisible();
    await noSecrets(page, secrets);
  } finally {
    await owner.close();
    await admin.close();
  }
});

test('additional services stay pending with their old budget and redacted steward management', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  const admin = await session(browser, 'admin');
  const trainee = await session(browser, 5);
  const tag = 'Uses ' + randomUUID().slice(0, 8);
  try {
    const group = await connection(owner, tag);
    const saved = await credential(owner, group, tag, 'synthetic-uses-' + randomUUID());
    const value = await entry(
      owner,
      group,
      saved,
      await baseURL(owner),
      tag,
      ['chat_completions', 'responses', 'embeddings'],
      true,
    );
    const donation = await donate(owner, value.key, ['chat_completions'], tag);
    const manager = await admin.newPage();
    await manager.goto(
      fixture().admin_url + '/charity?charity_section=donations&donation_id=' + donation.id,
    );
    expect(
      (await adminAPI<Donation>(admin, '/admin/api/donations/' + donation.id)).keys[0]!.can_manage,
    ).toBe(false);
    await expect(
      manager.getByRole('button', { name: c.modelsAndBindings, exact: true }),
    ).toHaveCount(0);
    await approve(admin, owner, donation);
    await qualifyForSteward(admin, donation, donation.keys[0]!.id, randomUUID().slice(0, 8));
    let current = await adminAPI<Donation>(admin, '/admin/api/donations/' + donation.id);
    await adminAPI(
      admin,
      '/admin/api/donations/' + donation.id + '/keys/' + current.keys[0]!.id,
      'PATCH',
      { expected_revision: current.revision, enabled: false, calls_limit: '7' },
    );
    current = await adminAPI<Donation>(admin, '/admin/api/donations/' + donation.id);
    const member = current.keys[0]!;
    const budget = (row: DonationKey) => ({
      id: row.id,
      state: row.charity_state,
      limits: row.limits,
      usage: row.usage,
      reserve: row.token_reserve,
    });
    const before = budget(member);
    expect(value.key.discovery_source_id).not.toBeNull();
    const sharedSource = await userAPI<Source>(
      owner,
      '/api/discovery-sources/' + value.key.discovery_source_id,
    );
    const page = await owner.newPage();
    await page.goto(fixture().user_url + '/charity/donations/' + donation.id);
    const chat = page.locator('.economy-donation-key').first();
    const paused = responseFor(
      page,
      'PATCH',
      '/api/donations/' + donation.id + '/uses/' + (await uses(owner, donation.id))[0]!.id,
    );
    await chat.getByRole('button', { name: c.pauseSharedKey, exact: true }).click();
    expect((await paused).ok()).toBe(true);
    await page.reload();
    const addition = await openFold(page, c.addServices);
    await expect(addition.getByRole('checkbox')).toHaveCount(0);
    const form = addition;
    const submitted = responseFor(page, 'POST', '/api/donations/' + donation.id + '/uses');
    await form.getByRole('button', { name: c.submitServices, exact: true }).click();
    const response = await submitted;
    expect(response.status()).toBe(201);
    const input = response.request().postDataJSON() as {
      items: { native_service: string; expected_revision: null }[];
      discovery_source_id: string;
      discovery_source_revision: string;
      credential_version: string;
    };
    const fullServices = await protocolServices(owner);
    expect(input.items.map((row) => row.native_service)).toEqual(fullServices);
    expect(
      input.items.find((row) => row.native_service === 'chat_completions')!.expected_revision,
    ).not.toBeNull();
    expect(
      input.items
        .filter((row) => row.native_service !== 'chat_completions')
        .every((row) => row.expected_revision === null),
    ).toBe(true);
    expect(input.discovery_source_id).toBeNull();
    expect(input.discovery_source_revision).toBeNull();
    const addedUses = await uses(owner, donation.id);
    for (const use of addedUses.filter((row) => row.native_service !== 'chat_completions')) {
      expect(use.pending?.discovery_source_id).toBe(sharedSource.id);
      expect(use.pending?.discovery_source_revision).toBe(sharedSource.discovery_source_revision);
    }
    expect(input.credential_version).toBe('1');
    expect(
      budget((await adminAPI<Donation>(admin, '/admin/api/donations/' + donation.id)).keys[0]!),
    ).toEqual(before);
    expect(
      (await uses(owner, donation.id)).find((row) => row.native_service === 'chat_completions')!
        .enabled,
    ).toBe(false);
    const reviewer = await trainee.newPage();
    await reviewer.goto(
      fixture().user_url +
        '/steward?tab=charity&charity_section=donations&donation_id=' +
        donation.id,
    );
    await expect(
      reviewer.getByRole('tab', { name: userEn.user.steward.donationsTitle, exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    const projected = await userAPI<Numbered<DonationUse>>(
      trainee,
      '/api/steward/donations/' + donation.id + '/uses?page=1&page_size=20',
    );
    expect(projected.data).toHaveLength(fullServices.length);
    for (const row of projected.data) {
      expect(row.endpoint_key_id).toBeNull();
      expect(row.capabilities.can_review).toBe(true);
      expect(row.capabilities.can_manage).toBe(true);
    }
    await expect(reviewer.getByRole('button', { name: c.pauseSharedKey, exact: true })).toHaveCount(
      0,
    );
    await expect(
      reviewer.getByRole('button', { name: c.modelsAndBindings, exact: true }),
    ).toBeEnabled();
    await openFold(reviewer, c.donationMaterials);
    await reviewer.getByLabel(c.reviewReason, { exact: true }).fill('Synthetic pending approval');
    const accepted = responseFor(
      reviewer,
      'POST',
      '/api/steward/donations/' + donation.id + '/pending-review',
    );
    await submitPendingReview(reviewer, c.approveAllUses);
    const acceptedResponse = await accepted;
    expect(acceptedResponse.status()).toBe(200);
    expect(acceptedResponse.request().postDataJSON()).toMatchObject({
      decision: 'approve',
      reason: 'Synthetic pending approval',
      uses: projected.data
        .filter((row) => row.pending)
        .map((row) => ({
          use_id: row.id,
          expected_revision: row.revision,
          expected_review_revision: row.pending!.expected_review_revision,
        })),
    });
    const currentCredential = await userAPI<Credential>(owner, '/api/credentials/' + saved.id);
    await userAPI(owner, '/api/credentials/' + saved.id + '/versions', 'POST', {
      expected_revision: currentCredential.revision,
      secret: 'synthetic-replacement-' + randomUUID(),
      ownership_confirmed: true,
    });
    const replacements = (await uses(owner, donation.id)).filter((row) => row.pending);
    expect(replacements).toHaveLength(fullServices.length);
    await reviewer.reload();
    await openFold(reviewer, c.donationMaterials);
    await reviewer
      .getByLabel(c.reviewReason, { exact: true })
      .fill('Synthetic pending replacement return');
    await screenshot(
      reviewer,
      info,
      'use-only-review',
      390,
      'dark',
      reviewer.getByLabel(c.reviewReason, { exact: true }),
      {
        projection: projected.data.map((row) => ({
          id: row.id,
          endpoint_key_id: row.endpoint_key_id,
          capabilities: row.capabilities,
        })),
      },
    );
    const rejected = responseFor(
      reviewer,
      'POST',
      '/api/steward/donations/' + donation.id + '/pending-review',
    );
    await submitPendingReview(reviewer, c.rejectAllUses);
    const rejectedResponse = await rejected;
    expect(rejectedResponse.status()).toBe(200);
    expect(rejectedResponse.request().postDataJSON()).toMatchObject({
      decision: 'reject',
      reason: 'Synthetic pending replacement return',
      uses: replacements.map((row) => ({
        use_id: row.id,
        expected_revision: row.revision,
        expected_review_revision: row.pending!.expected_review_revision,
      })),
    });
    const decided = await uses(owner, donation.id);
    expect(decided.find((row) => row.native_service === 'embeddings')!.approved?.status).toBe(
      'approved',
    );
    expect(decided.find((row) => row.native_service === 'responses')!.latest?.status).toBe(
      'rejected',
    );
    expect(decided.every((row) => row.approved?.credential_version === '1' && !row.pending)).toBe(
      true,
    );
    expect(
      decided.find((row) => row.native_service === 'chat_completions')!.approved
        ?.credential_version,
    ).toBe('1');
    expect(
      budget((await adminAPI<Donation>(admin, '/admin/api/donations/' + donation.id)).keys[0]!),
    ).toEqual(before);
    await manager.goto(
      fixture().admin_url + '/charity?charity_section=donations&donation_id=' + donation.id,
    );
    await expect(
      manager.getByRole('button', { name: c.modelsAndBindings, exact: true }),
    ).toBeEnabled();
    await manager.getByRole('button', { name: c.modelsAndBindings, exact: true }).click();
    expect(member.endpoint_key_id).toBe(value.key.id);
    await expect(manager).toHaveURL(
      (url) =>
        url.pathname === '/charity' &&
        url.searchParams.get('donation_id') === donation.id &&
        url.searchParams.get('binding_key') === member.id,
    );
    await manager
      .getByRole('button', { name: common.common.workflow.returnDonation, exact: true })
      .click();
    await expect(
      manager.getByRole('button', { name: c.modelsAndBindings, exact: true }),
    ).toBeVisible();
    const live = await userAPI<Donation>(owner, '/api/donations/' + donation.id);
    expect(live.status).toBe('approved');
    const ended = await userAPI<
      Donation & { use_summary: { total: string; pending: string; approved: string } }
    >(
      owner,
      '/api/donations/' + donation.id + '/terminate',
      'POST',
      { expected_revision: live.revision, confirmation: 'End synthetic donation' },
      200,
    );
    expect(ended.id).toBe(donation.id);
    expect(ended.status).toBe('deleted');
    expect(ended.use_summary).toEqual({
      total: String(fullServices.length),
      pending: '0',
      approved: '0',
      rejected: String(fullServices.length),
      withdrawn: '0',
      review_status: 'rejected',
    });
    expect(ended.keys).toHaveLength(1);
    const endedMember = ended.keys.find((row) => row.id === member.id)!;
    expect(endedMember.ended_reason).toBe('terminated');
    expect(budget(endedMember)).toEqual({ ...before, state: 'ended' });
    await manager.reload();
    await expect(
      manager.getByRole('button', { name: c.modelsAndBindings, exact: true }),
    ).toHaveCount(0);
    const closed = await adminAPI<Donation>(admin, '/admin/api/donations/' + donation.id);
    expect(closed.keys).toHaveLength(1);
    expect(closed.keys[0]!.id).toBe(member.id);
    expect(closed.keys[0]!.can_manage).toBe(false);
    const terminal = await uses(owner, donation.id);
    expect(terminal).toHaveLength(fullServices.length);
    expect(terminal.map((row) => row.id).sort()).toEqual(decided.map((row) => row.id).sort());
    for (const row of terminal) {
      expect(row.donation_key_id).toBe(member.id);
      expect(row.native_service).toBe(
        decided.find((previous) => previous.id === row.id)!.native_service,
      );
      expect(row.approved).toBeNull();
      expect(row.pending).toBeNull();
      expect(row.enabled).toBe(false);
      expect(row.discovery_enabled).toBe(false);
      expect(row.capabilities).toEqual({
        can_review: false,
        can_manage: false,
        can_edit_rerank_path: false,
        can_reset_failures: false,
        can_discover: false,
        can_bind: false,
        unavailable_reason: 'ended',
      });
    }
    const priorDecision = decided.find((row) => row.native_service === 'responses')!.latest!;
    expect(terminal.find((row) => row.native_service === 'responses')!.latest).toMatchObject({
      status: 'rejected',
      review_note: priorDecision.review_note,
      reviewed_at: priorDecision.reviewed_at,
      credential_id: priorDecision.credential_id,
      credential_version: priorDecision.credential_version,
      grant_revision: priorDecision.grant_revision,
      discovery_source_id: priorDecision.discovery_source_id,
      discovery_source_revision: priorDecision.discovery_source_revision,
    });
    await page.reload();
    await expect(page.locator('.economy-donation-card')).toBeVisible();
    await expect(page.getByText(c.addServices, { exact: true })).toHaveCount(0);
  } finally {
    await owner.close();
    await admin.close();
    await trainee.close();
  }
});

const targetRows = (editor: Locator) =>
  editor
    .locator('fieldset')
    .filter({ has: editor.page().getByRole('button', { name: c.removeTarget, exact: true }) });
async function saveTargets(page: Page, editor: Locator, path: string, status = 200) {
  const saveLabel = path.startsWith('/api/models/') ? bindingCopy.saveCombination : c.saveTargets;
  const response = responseFor(page, 'PUT', path);
  await editor.getByRole('button', { name: saveLabel, exact: true }).click();
  const saved = await response;
  expect(saved.status()).toBe(status);
  if (status === 200) {
    const receipt = (await saved.json()) as {
      binding_id: string;
      binding_revision: string;
      targets: { id: string; revision: string }[];
    };
    expect(receipt.binding_id).toBe(path.split('/').at(-2));
    expect(receipt.binding_revision).toMatch(/^[1-9][0-9]*$/);
    expect(receipt.targets.length).toBeGreaterThan(0);
    await expect(editor.getByRole('button', { name: saveLabel, exact: true })).toBeEnabled();
  }
}
async function openTargetEditor(page: Page, title: string, charity: boolean) {
  if (!charity) return openFold(await openFold(page, bindingCopy.advanced), title);
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: c.editBindingSources, exact: true }) })
    .first()
    .getByRole('button', { name: c.editBindingSources, exact: true })
    .click();
  return page.getByRole('dialog', { name: new RegExp('^' + c.editBindingSources) });
}
async function addGroup(
  page: Page,
  name: string,
  charity: boolean,
  path: string,
  source?: { endpoint: Entry; key: Key },
) {
  let editor: Locator;
  if (charity) {
    const mode = page.getByRole('combobox', { name: c.addBindingMode, exact: true });
    await mode.selectOption('group');
    editor = mode
      .locator('xpath=ancestor::section[1]')
      .locator(':scope > div')
      .filter({ has: page.getByRole('table', { name: c.availableTargets, exact: true }) });
  } else
    editor = await openFold(await openFold(page, bindingCopy.advanced), bindingCopy.addCombination);
  if (charity) {
    await editor.getByLabel(c.modelSearch, { exact: true }).fill(name);
    const row = editor.getByRole('row').filter({ hasText: name });
    await row.getByRole('button', { name: c.addTarget, exact: true }).click();
  } else {
    expect(source).toBeDefined();
    const candidates = await openFold(editor, bindingCopy.addSources);
    const picker = candidates.locator('.personal-binding-picker');
    await expect(
      picker.getByRole('combobox', { name: bindingCopy.filterService, exact: true }),
    ).toBeVisible();
    if (
      !(await picker
        .getByRole('searchbox', { name: bindingCopy.endpoints, exact: true })
        .isVisible())
    )
      await picker.getByRole('button', { name: bindingCopy.changeEndpoint, exact: true }).click();
    await picker
      .getByRole('searchbox', { name: bindingCopy.endpoints, exact: true })
      .fill(source!.endpoint.note);
    await picker
      .locator('.personal-binding-picker__browse')
      .getByRole('button')
      .filter({ hasText: source!.endpoint.note })
      .click();
    await picker.getByRole('searchbox', { name: bindingCopy.searchModels, exact: true }).fill(name);
    await picker
      .locator('.personal-binding-picker__model')
      .filter({ has: page.getByText(name, { exact: true }) })
      .getByRole('checkbox')
      .check();
  }
  const selected = targetRows(editor);
  await expect(selected).toHaveCount(1);
  if (charity) await openFold(selected, common.common.bindingGuide.editServices);
  const chat = selected.getByLabel(native.chat_completions, { exact: true });
  await expect(chat).toBeChecked();
  const response = responseFor(page, 'POST', path + '/batch-receipt');
  await editor
    .getByRole('button', {
      name: charity ? c.addTargetGroup : bindingCopy.addCombination,
      exact: true,
    })
    .click();
  const saved = await response;
  expect(saved.status()).toBe(201);
  expect(saved.request().postDataJSON().selections[0].targets[0].native_services).toEqual([
    'chat_completions',
  ]);
  await expect(targetRows(editor)).toHaveCount(0);
}

async function exerciseTargets(
  page: Page,
  context: BrowserContext,
  origin: string,
  path: string,
  destination: string,
  names: string[],
  charity: boolean,
  info: TestInfo,
  personalSources?: { endpoint: Entry; key: Key }[],
) {
  await page.goto(origin + destination);
  const title = charity ? c.editBindingSources : bindingCopy.combination + ' 1';
  let editor = await openTargetEditor(page, title, charity);
  await expect(targetRows(editor)).toHaveCount(2);
  const before = await api<Bindings>(context, origin, path);
  const binding = before.bindings[0]!;
  const targetPath = path + '/' + binding.id + '/targets';
  const checkDonationOrder = async (positions: number[]) => {
    if (!charity) return;
    const legends = targetRows(editor).locator(':scope > legend');
    for (const [index, position] of positions.entries()) {
      const id = binding.targets[position]!.donation_key_id!;
      const label = common.common.bindingBatch.keyNumber.replace('{{id}}', id);
      await expect(legends.nth(index)).toContainText(label);
    }
    await withEnlargedView(page, 320, 'text', async () => {
      await expectControlsInFrame(legends, '.nb-sheet__body');
      const title = editor.getByRole('heading', { name: /\[公益\]/, level: 2 });
      await expectWholeWords(title, '\\[公益\\]');
      await expectWholeWords(
        editor.getByText(c.bindingEditScope, { exact: true }),
        '来源|模型|接口',
      );
    });
  };
  await checkDonationOrder([0, 1]);
  await targetRows(editor).first().getByRole('button', { name: c.moveDown, exact: true }).click();
  await checkDonationOrder([1, 0]);
  await saveTargets(page, editor, targetPath);
  await expect
    .poll(async () =>
      (await api<Bindings>(context, origin, path)).bindings[0]!.targets.map(
        (row) => row.upstream_model_id,
      ),
    )
    .toEqual([names[1], names[0]]);
  await targetRows(editor).first().getByRole('button', { name: c.moveDown, exact: true }).click();
  await saveTargets(page, editor, targetPath);
  await expect
    .poll(async () =>
      (await api<Bindings>(context, origin, path)).bindings[0]!.targets.map(
        (row) => row.upstream_model_id,
      ),
    )
    .toEqual([names[0], names[1]]);
  const current = await api<Bindings>(context, origin, path);
  const external = current.bindings[0]!.targets.slice()
    .reverse()
    .map((row) => ({
      [charity ? 'donation_key_id' : 'endpoint_key_id']: charity
        ? row.donation_key_id
        : row.endpoint_key_id,
      upstream_model_id: row.upstream_model_id,
      native_services: row.native_services,
    }));
  await api(context, origin, targetPath, 'PUT', {
    expected_binding_revision: current.binding_revision,
    targets: external,
  });
  await targetRows(editor)
    .first()
    .getByRole('button', { name: c.removeTarget, exact: true })
    .click();
  await saveTargets(page, editor, targetPath, 409);
  await expect(editor.getByText(c.conflictDraft, { exact: true })).toBeVisible();
  await expect(targetRows(editor)).toHaveCount(1);
  await expect(targetRows(editor).first()).toContainText(names[1]!);
  const persisted = await api<Bindings>(context, origin, path);
  expect(persisted.bindings[0]!.targets).toHaveLength(2);
  const draft = targetRows(editor).first();
  if (charity) {
    await withEnlargedView(page, 320, 'text', async () => {
      const order = editor.locator('.charity-target-order > li');
      await expect(order).toHaveCount(2);
      await expectWholeWords(order, '聊天补全|捐赠密钥');
      const review = editor.getByRole('button', { name: c.useCurrentRevision, exact: true });
      await expectWholeWords(review, '当前|版本|继续');
    });
  }
  if (!charity)
    await screenshot(
      page,
      info,
      'target-conflict-draft',
      1440,
      'dark',
      editor.getByRole('button', { name: c.useCurrentRevision, exact: true }),
      {
        binding_revision: persisted.binding_revision,
        persisted: persisted.bindings[0]!.targets.map((row) => row.upstream_model_id),
        draft: [names[1]],
      },
    );
  await editor.getByRole('button', { name: c.useCurrentRevision, exact: true }).click();
  await expect(draft).toContainText(names[1]!);
  await saveTargets(page, editor, targetPath);
  await expect
    .poll(async () =>
      (await api<Bindings>(context, origin, path)).bindings[0]!.targets.map(
        (row) => row.upstream_model_id,
      ),
    )
    .toEqual([names[1]]);
  if (charity) await editor.getByRole('button', { name: c.returnToBindings, exact: true }).click();
  await addGroup(page, names[2]!, charity, path, personalSources?.[0]);
  await addGroup(page, names[3]!, charity, path, personalSources?.[1]);
  await expect
    .poll(async () => (await api<Bindings>(context, origin, path)).bindings.length)
    .toBe(3);
  await page.reload();
  editor = await openTargetEditor(page, title, charity);
  await expect(targetRows(editor)).toHaveCount(1);
  await expect(targetRows(editor).first()).toContainText(names[1]!);
  if (charity) await editor.getByRole('button', { name: c.returnToBindings, exact: true }).click();
  else await editor.locator(':scope > summary').click();
  editor = await openTargetEditor(page, title, charity);
  await expect(targetRows(editor).first()).toContainText(names[1]!);
  const final = await api<Bindings>(context, origin, path);
  expect(
    final.bindings.map((row) => row.targets.map((target) => target.upstream_model_id)),
  ).toEqual([[names[1]], [names[2]], [names[3]]]);
}

test('two tabs keep the grant choices and review a newer call combination before saving', async ({
  browser,
}) => {
  const owner = await session(browser, 'owner');
  const tag = randomUUID().slice(0, 8);
  const name = 'source-' + tag;
  let group: Identity | undefined;
  let model: Identity | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    group = await connection(owner, 'Editable ' + tag);
    const saved = await credential(owner, group, 'Key ' + tag, 'local-test-' + randomUUID());
    const upstream = await entry(owner, group, saved, await baseURL(owner), 'Entry ' + tag, [
      'chat_completions',
      'responses',
    ]);
    await userAPI(
      owner,
      '/api/endpoints/' + upstream.endpoint.id + '/keys/' + upstream.key.id + '/models/manual',
      'POST',
      { entries: [{ upstream_model_id: name, provider: 'synthetic' }] },
    );
    model = await userAPI<Identity>(owner, '/api/models', 'POST', {
      provider: 'synthetic',
      model: 'choice-' + tag,
      model_types: ['chat_completions'],
      route_strategy: 'ordered',
      silent_retry: false,
      flatten_tool_calls: false,
    });
    const path = '/api/models/' + model.id + '/bindings';
    const url = fixture().user_url + '/models?model_id=' + model.id;
    const read = () => userAPI<Bindings>(owner, path);
    const all = ['chat_completions', 'responses'];
    await userAPI(owner, path + '/batch-receipt', 'POST', {
      expected_binding_revision: (await read()).binding_revision,
      selections: [
        {
          targets: [
            { endpoint_key_id: upstream.key.id, upstream_model_id: name, native_services: all },
          ],
        },
      ],
    });
    const initial = (await read()).bindings[0]!;
    const resource = path + '/' + initial.id + '/targets';
    const writes: string[] = [];
    let candidateReads = 0;
    const inspect = async () => {
      const state = await read();
      expect(state.bindings).toHaveLength(1);
      expect(state.bindings[0]!.id).toBe(initial.id);
      expect(state.bindings[0]!.targets).toHaveLength(1);
      const target = state.bindings[0]!.targets[0]!;
      expect(target.upstream_model_id).toBe(name);
      return target.native_services;
    };
    const open = async (p: Page, width: number) => {
      await p.setViewportSize({ width, height: 860 });
      await p.goto(url);
      await p.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
      });
      const editor = await openTargetEditor(p, bindingCopy.combination + ' 1', false);
      const response = editor.getByRole('checkbox', { name: 'Responses', exact: true });
      await expect(response).toBeVisible();
      await expect(
        editor.getByRole('checkbox', { name: 'Chat completions', exact: true }),
      ).toBeChecked();
      const save = editor.getByRole('button', { name: bindingCopy.saveCombination, exact: true });
      const update = editor.getByRole('button', { name: c.useCurrentRevision, exact: true });
      await expect(save).toBeEnabled();
      return { response, save, update };
    };
    const a = await owner.newPage();
    const b = await owner.newPage();
    for (const p of [a, b])
      p.on('request', (req) => {
        const url = new URL(req.url());
        if (req.method() === 'PUT' && url.pathname === resource)
          writes.push(req.postDataJSON().expected_binding_revision);
        if (url.pathname.endsWith('/binding-candidates')) candidateReads++;
      });
    const first = await open(a, 320);
    await expect(first.response).toBeChecked();
    await first.response.uncheck();
    let held = false;
    // Keep the first tab's refresh behind the other tab's real write.
    // Both requests and responses still go through the local server.
    await a.route('**' + path, async (route) => {
      if (route.request().method() === 'GET' && writes.length > 0) {
        held = true;
        await gate;
      }
      await route.continue();
    });
    const one = responseFor(a, 'PUT', resource);
    await first.save.click();
    expect((await one).status()).toBe(200);
    await expect.poll(() => held).toBe(true);
    expect(await inspect()).toEqual(['chat_completions']);
    const second = await open(b, 390);
    await expect(second.response).not.toBeChecked();
    await second.response.check();
    expect(await inspect()).toEqual(['chat_completions']);
    const two = responseFor(b, 'PUT', resource);
    await second.save.click();
    expect((await two).status()).toBe(200);
    expect(await inspect()).toEqual(all);
    release();
    await a.bringToFront();
    await expect(first.update).toBeEnabled();
    await expect(first.save).toBeDisabled();
    await expect(first.response).not.toBeChecked();
    expect(writes).toEqual(['1', '2']);
    await first.update.click();
    await expect(first.save).toBeEnabled();
    expect(await inspect()).toEqual(all);
    const three = responseFor(a, 'PUT', resource);
    await first.save.click();
    expect((await three).status()).toBe(200);
    expect(writes).toEqual(['1', '2', '3']);
    expect(await inspect()).toEqual(['chat_completions']);
    const final = await open(b, 390);
    await expect(final.response).not.toBeChecked();
    expect(candidateReads).toBe(0);
    await a.close();
    await b.close();
  } finally {
    release();
    try {
      if (model) {
        const m = await userAPI<Identity>(owner, '/api/models/' + model.id);
        await userAPI(
          owner,
          '/api/models/' + m.id,
          'DELETE',
          { expected_revision: m.revision },
          204,
        );
      }
    } finally {
      try {
        if (group) {
          const saved = await userAPI<Identity>(owner, '/api/connections/' + group.id);
          await userAPI(
            owner,
            '/api/connections/' + saved.id,
            'DELETE',
            { expected_revision: saved.revision },
            204,
          );
        }
      } finally {
        await owner.close();
      }
    }
  }
});

test('self and charity target groups save repeatedly and preserve drafts across a real conflict', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  const admin = await session(browser, 'admin');
  const tag = randomUUID().slice(0, 8);
  const names = ['a-', 'b-', 'c-', 'd-'].map((prefix) => prefix + tag);
  try {
    const base = await baseURL(owner);
    const group = await connection(owner, 'Targets ' + tag);
    const saved = await credential(
      owner,
      group,
      'Targets ' + tag,
      'synthetic-targets-' + randomUUID(),
    );
    const a = await entry(owner, group, saved, base, 'Targets A ' + tag, ['chat_completions']);
    const secondCredential = await credential(
      owner,
      group,
      'Targets B ' + tag,
      'synthetic-targets-b-' + randomUUID(),
    );
    const b = await entry(owner, group, secondCredential, base, 'Targets B ' + tag, [
      'chat_completions',
    ]);
    for (const [value, models] of [
      [a, [names[0], names[2]]],
      [b, [names[1], names[3]]],
    ] as const) {
      await userAPI(
        owner,
        '/api/endpoints/' + value.endpoint.id + '/keys/' + value.key.id + '/models/manual',
        'POST',
        {
          entries: models.map((upstream_model_id) => ({
            upstream_model_id,
            provider: 'synthetic',
          })),
        },
      );
    }
    const model = await userAPI<Identity>(owner, '/api/models', 'POST', {
      provider: 'synthetic',
      model: 'targets-' + tag,
      model_types: ['chat_completions'],
      route_strategy: 'ordered',
      silent_retry: false,
      flatten_tool_calls: false,
    });
    const selfPath = '/api/models/' + model.id + '/bindings';
    const initial = await userAPI<Bindings>(owner, selfPath);
    await userAPI(owner, selfPath + '/batch-receipt', 'POST', {
      expected_binding_revision: initial.binding_revision,
      selections: [
        {
          targets: [
            {
              endpoint_key_id: a.key.id,
              upstream_model_id: names[0],
              native_services: ['chat_completions'],
            },
            {
              endpoint_key_id: b.key.id,
              upstream_model_id: names[1],
              native_services: ['chat_completions'],
            },
          ],
        },
      ],
    });
    await exerciseTargets(
      await owner.newPage(),
      owner,
      fixture().user_url,
      selfPath,
      '/models?model_id=' + model.id,
      names,
      false,
      info,
      [a, b],
    );
    const donation = await userAPI<Donation>(owner, '/api/donations', 'POST', {
      description: 'Targets ' + tag,
      ownership_authorized: true,
      discord_public_thanks: false,
      keys: [a.key, b.key].map((key) => ({
        endpoint_key_id: key.id,
        credential_id: key.credential_id,
        credential_version: key.credential_version,
        grant_revision: key.grant_revision,
        native_services: ['chat_completions'],
        expires_at: null,
      })),
    });
    await approve(admin, owner, donation);
    const members = (await userAPI<Donation>(owner, '/api/donations/' + donation.id)).keys;
    expect(members.map((row) => row.endpoint_key_id)).toEqual([a.key.id, b.key.id]);
    for (const [member, models] of [
      [members[0]!, [names[0], names[2]]],
      [members[1]!, [names[1], names[3]]],
    ] as const) {
      const manualPath = '/admin/api/donations/' + donation.id + '/keys/' + member.id + '/models';
      const catalog = await adminAPI<{ manual_catalog_revision: string }>(
        admin,
        manualPath + '?page=1&page_size=20',
      );
      await adminAPI(
        admin,
        manualPath + '/manual',
        'POST',
        { expected_manual_catalog_revision: catalog.manual_catalog_revision, entries: models },
        200,
      );
    }
    const charity = await adminAPI<Identity>(admin, '/admin/api/charity-models', 'POST', {
      provider: 'synthetic',
      model: 'targets-' + tag,
      enabled: true,
      is_mainstream: false,
      flatten_tool_calls: false,
      model_types: ['chat_completions'],
      pricing: { mode: 'per_request', user_price: '0', donor_reward: '0' },
      discount: { enabled: false, percent: 100, start_at: null, end_at: null },
    });
    const charityPath = '/admin/api/charity-models/' + charity.id + '/bindings';
    const charityInitial = await adminAPI<Bindings>(admin, charityPath);
    await adminAPI(admin, charityPath + '/batch-receipt', 'POST', {
      expected_binding_revision: charityInitial.binding_revision,
      selections: [
        {
          targets: [
            {
              donation_key_id: members[0]!.id,
              upstream_model_id: names[0],
              native_services: ['chat_completions'],
            },
            {
              donation_key_id: members[1]!.id,
              upstream_model_id: names[1],
              native_services: ['chat_completions'],
            },
          ],
        },
      ],
    });
    await exerciseTargets(
      await admin.newPage(),
      admin,
      fixture().admin_url,
      charityPath,
      '/charity?charity_section=models&charity_model=' + charity.id,
      names,
      true,
      info,
    );
    const ended = await endDonation(owner, donation.id);
    expect(ended.status).toBe('deleted');
  } finally {
    await owner.close();
    await admin.close();
  }
});

test('connection lists return to the requested page and mainstream mappings use saved entry IDs', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  const admin = await session(browser, 'admin');
  const tag = 'Navigation ' + randomUUID().slice(0, 8);
  try {
    for (let index = 0; index < 11; index++)
      await connection(owner, tag + ' ' + String(index).padStart(2, '0'));
    const page = await owner.newPage();
    await page.goto(fixture().user_url + '/endpoints');
    const search = page.getByRole('searchbox', { name: c.connectionSearch, exact: true });
    const table = page.getByRole('table', { name: c.yourConnections, exact: true });
    const pagination = page.getByRole('navigation', {
      name: common.common.pagination,
      exact: true,
    });
    const expectList = async (number: string, size: string, rows: number) => {
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === '/endpoints' &&
          !url.searchParams.has('connection_id') &&
          url.searchParams.get('connections_q') === tag &&
          (url.searchParams.get('connections_page') ?? '1') === number &&
          url.searchParams.get('connections_page_size') === size,
      );
      await expect(search).toHaveValue(tag);
      await expect(table.getByRole('row')).toHaveCount(rows);
      const sizeControl = page.getByLabel(common.common.pageControls.size, { exact: true });
      await expect(sizeControl).toHaveValue(size);
      await expect(sizeControl).toBeEnabled();
      if (size === '10') {
        const current = pagination.getByRole('button', { name: number, exact: true });
        await expect(current).toHaveAttribute('aria-current', 'page');
        await expect(current).toBeEnabled();
      }
    };
    await search.fill(tag);
    const filteredResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === 'GET' &&
        url.pathname === '/api/connections' &&
        url.searchParams.get('q') === tag
      );
    });
    await page.getByRole('button', { name: common.common.search, exact: true }).click();
    expect((await filteredResponse).status()).toBe(200);
    await expect(page).toHaveURL((url) => url.searchParams.get('connections_q') === tag);
    await expect(table.getByRole('row')).toHaveCount(12);
    await page.getByLabel(common.common.pageControls.size, { exact: true }).selectOption('10');
    await expectList('1', '10', 11);
    await pagination.getByRole('button', { name: common.common.next, exact: true }).click();
    await expectList('2', '10', 2);
    await pagination.getByRole('button', { name: common.common.previous, exact: true }).click();
    await expectList('1', '10', 11);
    await pagination.getByRole('button', { name: '2', exact: true }).click();
    await expectList('2', '10', 2);
    const selected = table.getByRole('link').filter({ hasText: tag }).first();
    const selectedName = await selected.innerText();
    const selectedHref = (await selected.getAttribute('href'))!;
    const selectedURL = new URL(selectedHref, fixture().user_url);
    const selectedID = selectedURL.searchParams.get('connection_id')!;
    expect(selectedID).toMatch(/^[1-9][0-9]*$/);
    expect(selectedURL.searchParams.get('connections_q')).toBe(tag);
    expect(selectedURL.searchParams.get('connections_page')).toBe('2');
    const detailResponse = responseFor(page, 'GET', '/api/connections/' + selectedID);
    const exactLink = table.getByRole('link', { name: selectedName, exact: true });
    await expect(exactLink).toHaveAttribute('href', selectedHref);
    await exactLink.click();
    const read = await detailResponse;
    expect(read.status()).toBe(200);
    const detail = (await read.json()) as Identity & { name: string };
    expect(detail.id).toBe(selectedID);
    expect(detail.name).toBe(selectedName);
    const expectDetail = async () => {
      await expect(page).toHaveURL(selectedURL.href);
      await expect(page.getByRole('heading', { name: detail.name, exact: true })).toBeVisible();
    };
    await expectDetail();
    await page.reload();
    await expectDetail();
    await page.getByRole('link', { name: c.backToConnections, exact: true }).click();
    await expectList('2', '10', 2);
    await page.goBack();
    await expectDetail();
    await page.goForward();
    await expectList('2', '10', 2);
    await page.reload();
    await expectList('2', '10', 2);
    await page.getByLabel(common.common.pageControls.size, { exact: true }).selectOption('20');
    await expectList('1', '20', 12);
    await search.fill(tag + ' no match');
    await page.getByRole('button', { name: common.common.search, exact: true }).click();
    await expect(page).toHaveURL(
      (url) => url.searchParams.get('connections_q') === tag + ' no match',
    );
    await expect(page.getByText(c.noMatches, { exact: true })).toBeVisible();
    await search.fill(tag);
    await page.getByRole('button', { name: common.common.search, exact: true }).click();
    await expectList('1', '20', 12);
    const missing = responseFor(page, 'GET', '/api/connections/9223372036854775807');
    await page.goto(
      fixture().user_url +
        '/endpoints?connection_id=9223372036854775807&connections_q=' +
        encodeURIComponent(tag) +
        '&connections_page_size=20',
    );
    expect((await missing).status()).toBe(404);
    await expect(page.locator('.core-state--error[role="alert"]')).toBeVisible();
    await page.getByRole('link', { name: c.backToConnections, exact: true }).click();
    await expectList('1', '20', 12);
    const manager = await admin.newPage();
    const name = 'Multi entry ' + randomUUID().slice(0, 8);
    const base = await baseURL(owner);
    await manager.goto(fixture().admin_url + '/mainstream-channels');
    await manager.getByRole('button', { name: channels.actions.new, exact: true }).click();
    let form = manager
      .locator('form')
      .filter({ has: manager.getByLabel(channels.form.name, { exact: true }) });
    await form.getByLabel(channels.form.name, { exact: true }).fill(name);
    await form.getByRole('button', { name: c.addEntry, exact: true }).click();
    await form.getByRole('button', { name: c.addEntry, exact: true }).click();
    for (const index of [0, 1]) {
      const group = form
        .locator('details')
        .filter({ has: manager.getByLabel(c.entryURL, { exact: true }) })
        .nth(index);
      await group.getByLabel(c.name, { exact: true }).fill(name + ' ' + String(index + 1));
      await openFold(group, c.protocolSettings);
      const protocol = group.getByLabel(c.protocol, { exact: true });
      await protocol.selectOption({ label: channels.connector.openaiCompatible });
      await expect(protocol.locator('option:checked')).toHaveText(
        channels.connector.openaiCompatible,
      );
      await group.getByLabel(c.entryURL, { exact: true }).fill(base);
      await expect(
        group.getByRole('group', { name: common.common.nativeServices.title, exact: true }),
      ).toHaveCount(0);
    }
    const mappings = await openFold(form, c.modelMappings);
    await expect(mappings.getByRole('button', { name: c.addMapping, exact: true })).toBeDisabled();
    await expect(mappings.getByText(c.saveEntriesBeforeMappings, { exact: true })).toBeVisible();
    const suggestion = await openFold(form, c.discoverySuggestion);
    await suggestion.getByLabel(c.addDiscoverySuggestion, { exact: true }).check();
    await suggestion.getByLabel(c.discoveryBaseURL, { exact: true }).fill(base + '/models');
    await suggestion.getByLabel(c.listFormat, { exact: true }).selectOption('openai');
    const firstEntry = form
      .locator('details')
      .filter({ has: manager.getByLabel(c.entryURL, { exact: true }) })
      .first();
    const entryURL = firstEntry.getByLabel(c.entryURL, { exact: true });
    await entryURL.fill('invalid-url');
    await firstEntry.locator(':scope > summary').click();
    await form.getByRole('button', { name: channels.actions.create, exact: true }).click();
    await expect(firstEntry).toHaveAttribute('open');
    await expect(entryURL).toBeFocused();
    expect(await entryURL.evaluate((input: HTMLInputElement) => input.validationMessage)).not.toBe(
      '',
    );
    await entryURL.fill(base);
    const created = responseFor(manager, 'POST', '/admin/api/mainstream-channels');
    await form.getByRole('button', { name: channels.actions.create, exact: true }).click();
    const createdResponse = await created;
    expect(createdResponse.status()).toBe(201);
    const payload = createdResponse.request().postDataJSON() as Record<string, unknown>;
    expect(payload).not.toHaveProperty('connector_type');
    expect(payload).not.toHaveProperty('base_url');
    expect(payload.entries).toHaveLength(2);
    expect(
      (payload.entries as { native_services: NativeService[] }[]).map((row) => row.native_services),
    ).toEqual([await protocolServices(owner), await protocolServices(owner)]);
    expect(payload.model_mappings).toEqual([]);
    const channel = (await createdResponse.json()) as Identity & {
      entries: { id: string; name: string; native_services: NativeService[] }[];
    };
    expect(channel.entries.every((row) => /^[1-9][0-9]*$/.test(row.id))).toBe(true);
    form = manager
      .locator('form')
      .filter({ has: manager.getByLabel(channels.form.name, { exact: true }) });
    await expect(
      form.getByRole('button', { name: channels.actions.save, exact: true }),
    ).toBeVisible();
    const mappingEditor = await openFold(form, c.modelMappings);
    await mappingEditor.getByRole('button', { name: c.addMapping, exact: true }).click();
    await mappingEditor
      .getByLabel(c.catalogModel, { exact: true })
      .fill('synthetic-' + randomUUID().slice(0, 8));
    await mappingEditor.getByLabel(channel.entries[0]!.name, { exact: true }).check();
    await mappingEditor.getByLabel(c.upstreamModel, { exact: true }).first().fill('mapped-chat');
    const firstSelection = mappingEditor
      .getByRole('group', { name: common.common.nativeServices.title, exact: true })
      .first();
    for (const option of await firstSelection.getByRole('checkbox').all()) await option.uncheck();
    await firstSelection.getByLabel(native.chat_completions, { exact: true }).check();
    await mappingEditor.getByLabel(channel.entries[1]!.name, { exact: true }).check();
    await mappingEditor
      .getByLabel(c.upstreamModel, { exact: true })
      .nth(1)
      .fill('mapped-responses');
    const secondSelection = mappingEditor
      .getByRole('group', { name: common.common.nativeServices.title, exact: true })
      .nth(1);
    for (const option of await secondSelection.getByRole('checkbox').all()) await option.uncheck();
    await secondSelection.getByLabel(native.responses, { exact: true }).check();
    expect(await firstSelection.getByRole('checkbox').count()).toBeGreaterThan(4);
    for (const theme of ['light', 'dark'] as const)
      for (const width of [1440, 390]) {
        await screenshot(
          manager,
          info,
          'mainstream-all-native-interfaces',
          width,
          theme,
          firstSelection,
          { options: await firstSelection.getByRole('checkbox').count() },
        );
        const boxes = await firstSelection
          .locator('.model-types-field__choices > label')
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const { x, y, width, height } = node.getBoundingClientRect();
              return { x, y, width, height };
            }),
          );
        expect(boxes.every((box) => box.width > 150 && box.height > 40)).toBe(true);
        if (width === 390) expect(new Set(boxes.map((box) => Math.round(box.x))).size).toBe(1);
      }
    const edited = responseFor(manager, 'PATCH', '/admin/api/mainstream-channels/' + channel.id);
    await form.getByRole('button', { name: channels.actions.save, exact: true }).click();
    const savedResponse = await edited;
    expect(savedResponse.status()).toBe(200);
    const submitted = savedResponse.request().postDataJSON() as {
      expected_revision: string;
      entries: { id: string }[];
      model_mappings: { entries: { entry_id: string; native_services: NativeService[] }[] }[];
    };
    expect(submitted).not.toHaveProperty('connector_type');
    expect(submitted).not.toHaveProperty('base_url');
    expect(submitted.expected_revision).toBe(channel.revision);
    expect(submitted.model_mappings[0]!.entries.map((row) => row.entry_id)).toEqual(
      channel.entries.map((row) => row.id),
    );
    expect(submitted.model_mappings[0]!.entries.map((row) => row.native_services)).toEqual([
      ['chat_completions'],
      ['responses'],
    ]);
    const saved = await adminAPI<{
      entries: { id: string }[];
      discovery_source: { base_url: string; list_format: string };
      model_mappings: unknown[];
    }>(admin, '/admin/api/mainstream-channels/' + channel.id);
    expect(saved.entries.map((row) => row.id)).toEqual(channel.entries.map((row) => row.id));
    expect(saved.discovery_source).toEqual({ base_url: base + '/models', list_format: 'openai' });
    expect(saved.model_mappings).toEqual(submitted.model_mappings);
    await manager.reload();
    await expect(manager.getByRole('table', { name: channels.title, exact: true })).toBeVisible();
    const pageSize = manager.getByLabel(common.common.pageControls.size, { exact: true });
    if (await pageSize.count()) await pageSize.selectOption('100');
    await manager
      .getByRole('row')
      .filter({ hasText: name })
      .getByRole('button', { name: channels.actions.view, exact: true })
      .click();
    form = manager
      .locator('form')
      .filter({ has: manager.getByLabel(channels.form.name, { exact: true }) });
    await expect(form.getByLabel(channels.form.name, { exact: true })).toHaveValue(name);
    const reread = await openFold(form, c.modelMappings);
    const savedMapping = reread.getByRole('group', {
      name: c.modelMapping.replace('{{number}}', '1'),
      exact: true,
    });
    const mappedEntry = (name: string) =>
      savedMapping
        .locator(':scope > div.nb-stack')
        .filter({ has: manager.getByLabel(name, { exact: true }) });
    const savedChat = mappedEntry(channel.entries[0]!.name);
    const savedResponses = mappedEntry(channel.entries[1]!.name);
    await expect(savedChat.getByLabel(c.upstreamModel, { exact: true })).toHaveValue('mapped-chat');
    await expect(savedChat.getByLabel(native.chat_completions, { exact: true })).toBeChecked();
    await expect(savedChat.getByLabel(native.responses, { exact: true })).not.toBeChecked();
    await expect(savedResponses.getByLabel(c.upstreamModel, { exact: true })).toHaveValue(
      'mapped-responses',
    );
    await expect(
      savedResponses.getByLabel(native.chat_completions, { exact: true }),
    ).not.toBeChecked();
    await expect(savedResponses.getByLabel(native.responses, { exact: true })).toBeChecked();
    await screenshot(
      manager,
      info,
      'mainstream-mapped-entries',
      390,
      'light',
      reread.getByLabel(c.catalogModel, { exact: true }),
      {
        channel_id: channel.id,
        entries: channel.entries,
        model_mappings: saved.model_mappings,
        discovery_source: saved.discovery_source,
      },
    );
  } finally {
    await owner.close();
    await admin.close();
  }
});

test('bulk use review covers hidden pages and updates rejected and approved summaries', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  const admin = await session(browser, 'admin');
  const createdDonationIDs: string[] = [];
  const tag = 'Bulk uses ' + randomUUID().slice(0, 8);
  const services: NativeService[] = [
    'chat_completions',
    'responses',
    'embeddings',
    'images_generations',
    'audio_speech',
    'audio_transcriptions',
    'rerank',
    'moderations',
  ];
  try {
    const group = await connection(owner, tag);
    const base = await baseURL(owner);
    const keys: Key[] = [];
    for (let index = 0; index < 3; index++) {
      const saved = await credential(owner, group, tag + index, 'synthetic-bulk-' + randomUUID());
      keys.push((await entry(owner, group, saved, base, tag + index, services)).key);
    }
    const donation = await userAPI<Donation>(owner, '/api/donations', 'POST', {
      description: tag,
      ownership_authorized: true,
      discord_public_thanks: false,
      keys: keys.map((key) => ({
        endpoint_key_id: key.id,
        credential_id: key.credential_id,
        credential_version: key.credential_version,
        grant_revision: key.grant_revision,
        native_services: services,
        expires_at: null,
      })),
    });
    createdDonationIDs.push(donation.id);
    const page = await admin.newPage();
    await page.goto(
      fixture().admin_url +
        '/charity?charity_section=donations&donation_id=' +
        donation.id +
        '&uses_page_size=10',
    );
    await page.getByLabel(c.reviewReason, { exact: true }).fill('Synthetic complete rejection');
    for (const [width, theme] of [
      [1440, 'light'],
      [1440, 'dark'],
      [390, 'light'],
      [390, 'dark'],
    ] as const) {
      await screenshot(
        page,
        info,
        'bulk-use-review',
        width,
        theme,
        page.getByLabel(c.reviewReason, { exact: true }),
        {
          pending: 24,
          visiblePageSize: 10,
          scope: 'entire donation',
        },
      );
    }
    const reviewed = responseFor(
      page,
      'POST',
      '/admin/api/donations/' + donation.id + '/pending-review',
    );
    await submitPendingReview(page, c.rejectAllUses);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    const receipt = await reviewed;
    expect(receipt.status()).toBe(200);
    expect((receipt.request().postDataJSON() as { uses: unknown[] }).uses).toHaveLength(24);
    await expect(page.getByText(c.reviewSaved, { exact: true }).first()).toBeVisible();
    const rejected = await adminAPI<
      Numbered<{ id: string; use_summary: { review_status: string } }>
    >(admin, '/admin/api/donations?page=1&page_size=100&review_status=rejected');
    expect(rejected.data.find((row) => row.id === donation.id)?.use_summary.review_status).toBe(
      'rejected',
    );
    const ownerPage = await owner.newPage();
    await ownerPage.goto(fixture().user_url + '/charity/donations/' + donation.id);
    const ownerDetail = ownerPage.locator('.economy-donation-card').filter({
      has: ownerPage.getByRole('heading', {
        name: userEn.user.charity.donationNumber.replace('{{id}}', donation.id),
      }),
    });
    await expect(
      ownerDetail.getByText(c.donationStates.rejected, { exact: true }).first(),
    ).toBeVisible();

    const saved = await credential(
      owner,
      group,
      tag + ' approve',
      'synthetic-approve-' + randomUUID(),
    );
    const value = await entry(owner, group, saved, base, tag + ' approve', services.slice(0, 2));
    const approved = await donate(owner, value.key, services.slice(0, 2), tag + ' approve');
    createdDonationIDs.push(approved.id);
    await page.goto(
      fixture().admin_url + '/charity?charity_section=donations&donation_id=' + approved.id,
    );
    await submitPendingReview(
      page,
      c.approveAllUses,
      page.getByRole('button', { name: c.approveAllUses, exact: true }).first(),
    );
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByText(c.reviewSaved, { exact: true }).first()).toBeVisible();
    const rows = await uses(owner, approved.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.approved?.status === 'approved' && !row.pending)).toBe(true);
    await page
      .getByLabel(common.common.operations.charity.reason, { exact: true })
      .fill('Synthetic review of the approved services');
    await page
      .getByRole('button', { name: common.common.donationReview.forceTitle, exact: true })
      .click();
    const rejection = page.getByRole('alertdialog', {
      name: common.common.donationReview.forceTitle,
      exact: true,
    });
    const rejectedResponse = responseFor(
      page,
      'POST',
      '/admin/api/donations/' + approved.id + '/review',
    );
    await rejection
      .getByRole('button', { name: common.common.donationReview.forceTitle, exact: true })
      .click();
    const forcedRejection = await rejectedResponse;
    expect(forcedRejection.status()).toBe(200);
    expect(forcedRejection.request().postDataJSON().decision).toBe('force_reject');
    expect(forcedRejection.request().postDataJSON()).not.toHaveProperty('key_settings');
    expect((await uses(owner, approved.id)).every((row) => !row.approved && !row.pending)).toBe(
      true,
    );
    createdDonationIDs.splice(createdDonationIDs.indexOf(approved.id), 1);
  } finally {
    try {
      for (const id of createdDonationIDs) {
        await endDonation(owner, id);
      }
    } finally {
      await Promise.all([owner.close(), admin.close()]);
    }
  }
});

test('returned request alerts show source details and unresolved review state', async ({
  browser,
}, info) => {
  const admin = await session(browser, 'admin');
  try {
    const page = await admin.newPage();
    const state = fixture();
    await page.goto(state.admin_url + '/alerts?resolved=false&alert_id=' + state.return_alert_id);
    await expect(
      page.getByText(adminEn.admin.alerts.kindDescription.returnDetected).first(),
    ).toBeVisible();
    await expect(
      page.getByText(adminEn.admin.alerts.returnDetectedFacts.source_request_id, { exact: true }),
    ).toBeVisible();
    const detail = await adminAPI<{ alert: { subtype: string; resolved: boolean } }>(
      admin,
      '/admin/api/alerts/' + state.return_alert_id,
    );
    expect(detail.alert.subtype).toBe('return_detected');
    expect(detail.alert.resolved).toBe(false);
    for (const [width, theme] of [
      [1440, 'light'],
      [1440, 'dark'],
      [390, 'light'],
      [390, 'dark'],
    ] as const) {
      await screenshot(
        page,
        info,
        'returned-request-alert',
        width,
        theme,
        page.getByText(adminEn.admin.alerts.returnDetectedFacts.source_request_id, { exact: true }),
        { subtype: detail.alert.subtype, resolved: false },
      );
    }
  } finally {
    await admin.close();
  }
});

test('mainstream authorization isolates endpoint catalogs and lets users decline the suggestion', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  const admin = await session(browser, 'admin');
  const tag = 'Catalog default ' + randomUUID().slice(0, 8);
  let group: Identity | undefined;
  let channel: (Identity & { entries: { id: string; name: string }[] }) | undefined;
  try {
    group = await connection(owner, tag);
    const saved = await credential(owner, group, tag, 'synthetic-catalog-' + randomUUID());
    const base = await baseURL(owner);
    channel = await adminAPI<Identity & { entries: { id: string; name: string }[] }>(
      admin,
      '/admin/api/mainstream-channels',
      'POST',
      {
        name: tag,
        category: 'api_platform',
        enabled: true,
        entries: [1, 2, 3].map((index) => ({
          name: tag + ' ' + index,
          connector_type: 'openai-compatible',
          base_url: base,
          native_services: ['chat_completions', 'responses'],
          rerank_format: '',
          enabled: true,
        })),
        discovery_source: { base_url: base + '/models', list_format: 'openai' },
        model_mappings: [],
      },
    );
    const page = await owner.newPage();
    await page.goto(fixture().user_url + '/endpoints?connection_id=' + group.id);
    await page.getByRole('button', { name: c.addEntry, exact: true }).click();
    const form = page.getByRole('dialog', { name: c.addEntry, exact: true });
    const mainstreamMode = form.getByRole('radio', { name: c.mainstream, exact: true });
    await mainstreamMode.locator('xpath=ancestor::label[1]').click();
    await expect(mainstreamMode).toBeChecked();
    await page.emulateMedia({ forcedColors: 'active' });
    await expect(form.locator('.nb-option[data-selected] strong')).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await expect(form.locator('.nb-option:not([data-selected]) strong')).not.toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await page.emulateMedia({ forcedColors: 'none' });
    await form.getByRole('combobox', { name: c.mainstream, exact: true }).selectOption(channel.id);
    const filter = form.getByLabel(services.filterChannels, { exact: true });
    if (await filter.count()) {
      await filter.fill('missing-' + tag);
      await expect(form.getByText(services.noMatchingChannels, { exact: true })).toBeVisible();
    }
    await checkServiceChoice(form, c.mainstream, channel.id);
    if (await filter.count()) await filter.clear();
    const entryChoices = await openFold(form, c.entries);
    for (const [index, item] of channel.entries.entries()) {
      const selectedEntry = entryChoices.getByRole('checkbox', { name: item.name, exact: true });
      await expect(selectedEntry).toBeChecked();
      const option = selectedEntry.locator(
        'xpath=ancestor::div[contains(@class, "nb-stack--sm")][1]',
      );
      await expect(option.getByLabel(native.chat_completions, { exact: true })).toHaveCount(0);
      await expect(option.getByLabel(native.responses, { exact: true })).toHaveCount(0);
      const defaultCatalog = option.getByLabel(c.useSuggestedCatalog, { exact: true });
      await expect(defaultCatalog).toBeChecked();
      if (index === 2) await defaultCatalog.uncheck();
      if (index === 0) {
        for (const width of [1440, 390])
          for (const theme of ['light', 'dark'] as const)
            await screenshot(
              page,
              info,
              'suggested-catalog-authorization',
              width,
              theme,
              defaultCatalog,
              { credential_version: saved.credential_version, default_selected: true },
            );
      }
    }
    await expect(
      form.getByRole('radio', { name: c.existingCredential, exact: true }),
    ).toBeChecked();
    await form
      .getByRole('table', { name: c.chooseCredential, exact: true })
      .getByRole('row')
      .filter({ hasText: tag })
      .getByRole('button', { name: c.select, exact: true })
      .click();
    const grantResponses: { path: string; status: number }[] = [];
    page.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (response.request().method() === 'POST' && /^\/api\/endpoints\/[^/]+\/keys$/.test(path))
        grantResponses.push({ path, status: response.status() });
    });
    await submitService(form);
    await expect(form.getByText(userEn.user.workflows.serviceReady, { exact: true })).toBeVisible();
    await expect(form.locator('.service-key-models')).toHaveCount(3);
    await expect(
      form.getByRole('link', { name: userEn.user.workflows.donateService, exact: true }),
    ).toBeVisible();
    const entries = (
      await userAPI<Numbered<Entry & { note: string }>>(
        owner,
        '/api/connections/' + group.id + '/entries?page=1&page_size=20',
      )
    ).data;
    expect(entries).toHaveLength(3);
    expect(grantResponses.map((response) => response.status)).toEqual([201, 201, 201]);
    expect(grantResponses.map((response) => response.path).sort()).toEqual(
      entries.map((entry) => '/api/endpoints/' + entry.id + '/keys').sort(),
    );
    const granted: Key[] = [];
    for (const [index, item] of channel.entries.entries()) {
      const target = entries.find((row) => row.note === item.name)!;
      const keys = await userAPI<Numbered<Key>>(
        owner,
        '/api/endpoints/' + target.id + '/keys?page=1&page_size=20',
      );
      expect(keys.data).toHaveLength(1);
      const grant = keys.data[0]!;
      expect(grant.credential_id).toBe(saved.id);
      expect(grant.credential_version).toBe(saved.credential_version);
      expect(grant.native_services).toEqual(await protocolServices(owner));
      if (index < 2) expect(grant.discovery_source_id).not.toBeNull();
      else expect(grant.discovery_source_id).toBeNull();
      granted.push(grant);
    }
    expect(granted[1]!.discovery_source_id).not.toBe(granted[0]!.discovery_source_id);
    const sources = (
      await userAPI<
        Numbered<Source & { credential_id: string; base_url: string; list_format: string }>
      >(owner, '/api/connections/' + group.id + '/discovery-sources?page=1&page_size=20')
    ).data;
    expect(sources).toHaveLength(2);
    for (const key of granted.slice(0, 2))
      expect(sources.find((source) => source.id === key.discovery_source_id)).toMatchObject({
        credential_id: saved.id,
        credential_version: saved.credential_version,
        base_url: base + '/models',
        list_format: 'openai',
      });

    const draft = await owner.newPage();
    const first = entries.find((row) => row.note === channel!.entries[0]!.name)!;
    await draft.goto(
      fixture().user_url +
        '/charity?tab=donate&endpoint_id=' +
        first.id +
        '&endpoint_q=' +
        encodeURIComponent(first.note),
    );
    await draft
      .getByRole('button', { name: userEn.user.charity.presentation.openPicker, exact: true })
      .click();
    const picker = draft.locator('.donation-resource-picker');
    await picker.locator('.donation-resource-picker__key-list').getByRole('checkbox').check();
    const selected = picker.getByRole('region', {
      name: userEn.user.charity.resourcePicker.selectedTitle,
      exact: true,
    });
    await expect(selected.getByLabel(native.chat_completions, { exact: true })).toHaveCount(0);
    await expect(selected.getByLabel(native.responses, { exact: true })).toHaveCount(0);
    for (const width of [1440, 390])
      for (const theme of ['light', 'dark'] as const)
        await screenshot(draft, info, 'suggested-catalog-donation-draft', width, theme, selected, {
          services: granted[0]!.native_services,
          discovery_source_id: granted[0]!.discovery_source_id,
          submitted: false,
        });
    await draft.route('**/api/appearance', (route) =>
      route.fulfill({
        json: {
          selected: 'celestial',
          moment: 'cover:h',
          moments: ['cover:h'],
          unlocked: ['default', 'celestial'],
          visible: ['default', 'celestial'],
          updated_at: 1800000000,
        },
      }),
    );
    await draft.reload();
    await expect(draft.locator('html')).toHaveAttribute('data-appearance', 'celestial');
    await draft
      .getByRole('button', { name: userEn.user.charity.presentation.openPicker, exact: true })
      .click();
    await picker.locator('.donation-resource-picker__key-list').getByRole('checkbox').check();
    for (const width of [1440, 390])
      await screenshot(
        draft,
        info,
        'suggested-catalog-donation-appearance',
        width,
        'dark',
        selected,
        {
          appearance: 'celestial',
          submitted: false,
        },
      );
  } finally {
    try {
      if (group) {
        const current = await userAPI<Identity>(owner, '/api/connections/' + group.id);
        await userAPI(
          owner,
          '/api/connections/' + group.id,
          'DELETE',
          { expected_revision: current.revision },
          204,
        );
      }
      if (channel) {
        const current = await adminAPI<Identity>(
          admin,
          '/admin/api/mainstream-channels/' + channel.id,
        );
        await adminAPI(
          admin,
          '/admin/api/mainstream-channels/' + channel.id,
          'DELETE',
          { expected_revision: current.revision, confirmation: 'retire' },
          204,
        );
      }
    } finally {
      await owner.close();
      await admin.close();
    }
  }
});

async function closeTestConnection(owner: BrowserContext, group?: Identity) {
  try {
    if (!group) return;
    const path = '/api/connections/' + group.id;
    const current = await userAPI<Identity>(owner, path);
    await userAPI(owner, path, 'DELETE', { expected_revision: current.revision }, 204);
  } finally {
    await owner.close();
  }
}

test('key and catalog details leave room for the actual actions in each table', async ({
  browser,
}) => {
  const owner = await session(browser, 'owner');
  const tag = 'Details ' + randomUUID().slice(0, 8);
  let group: Identity | undefined;
  try {
    group = await connection(owner, tag);
    const saved = await credential(owner, group, tag, 'synthetic-details');
    const value = await entry(
      owner,
      group,
      saved,
      await baseURL(owner),
      tag,
      ['chat_completions'],
      true,
    );
    expect(value.key.discovery_source_id).toBeTruthy();
    const base = fixture().user_url + '/endpoints';
    const direct = await owner.newPage();
    const button = (scope: Page | Locator, name: string) =>
      scope.getByRole('button', { name, exact: true });
    await direct.goto(base + '?discovery_source_id=' + value.key.discovery_source_id);
    const picker = await openFold(direct, c.associateEntries);
    const endpoints = picker.getByRole('table', { name: c.chooseEntry, exact: true });
    await button(endpoints, c.select).first().click();
    await expectSingleLineActions(button(picker, c.detachSource));
    await withEnlargedView(direct, 320, 'text', async () => {
      await expectControlsInFrame(button(direct, c.backToSources), 'main');
      await expectWholeWords(button(picker, c.detachSource));
      await button(picker, c.changeEntry).click();
      await expect(button(endpoints, c.select).first()).toBeVisible();
    });
    await direct.goto(base + '?connection_id=' + group.id + '&credential_id=' + saved.id);
    await withEnlargedView(direct, 320, 'text', async () => {
      for (const label of [
        c.backToCredentials,
        c.rotate,
        c.disableCredential,
        c.deleteCredential,
        services.deleteKeyAndEntries,
      ]) {
        const action = button(direct, label);
        await expectControlsInFrame(action, 'main');
        await expectWholeWords(action);
      }
    });
    const page = await owner.newPage();
    const copy = commonZh.common.connections;
    const keys = userZh.user.services;
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
    await page.goto(base + '/' + value.endpoint.id);
    await button(page, keys.more + ' · ' + tag).click();
    await page.getByRole('menuitem', { name: keys.editKey, exact: true }).click();
    const detail = await openFold(
      page.getByRole('region', { name: keys.editKey, exact: true }),
      keys.manageServiceKey,
    );
    const scope = detail.getByRole('link', { name: copy.viewScope, exact: true });
    await expectSingleLineActions(scope);
    const history = await openFold(detail, copy.versionHistory);
    const disable = button(history, copy.disable);
    await expectSingleLineActions(disable);
    await disable.press('Enter');
    const review = page.getByRole('alertdialog', { name: copy.disableVersion, exact: true });
    await button(review, commonZh.common.cancel).click();
    await expect(review).toBeHidden();
    await expect(disable).toBeFocused();
    await button(detail, copy.editName).click();
    const note = detail.getByRole('region', { name: copy.editName, exact: true });
    await withEnlargedView(page, 1024, 'text', () =>
      expectSingleLineActions(button(note, copy.save)),
    );
    await withEnlargedView(page, 640, 'text', async () => {
      const last = detail.getByRole('tab', { name: copy.discoverySources, exact: true });
      await expect(last).toBeVisible();
      await expectControlsInFrame(page.getByRole('tab'), '[role="tablist"]');
    });
    await withEnlargedView(page, 320, 'text', async () => {
      await expectSingleLineActions(button(note, copy.save));
      await expectSingleLineActions(disable);
      await expectWholeWords(scope, '查看|使用|范围');
      const remove = button(detail, copy.deleteCredential);
      await expectWholeWords(remove, '密钥|保留|端点|记录');
      await remove.press('Enter');
      const prompt = page.getByRole('alertdialog', { name: copy.deleteCredential, exact: true });
      await expectWholeWords(prompt.getByRole('heading'), '密钥|保留|端点|记录');
      await expectWholeWords(button(prompt, copy.deleteCredential), '密钥|保留|端点|记录');
      await button(prompt, commonZh.common.cancel).click();
      await expect(remove).toBeFocused();
    });
    await withEnlargedView(page, 320, 'both', async () => {
      const limits = page.locator('.core-key-limits');
      for (const choice of await limits.getByRole('combobox').all()) {
        await choice.selectOption('queue');
      }
      const numbers = limits.locator('input[inputmode="numeric"]');
      await expect(numbers).toHaveCount(4);
      for (const field of await numbers.all()) await field.fill('1234');
      await expectReadableNumbers(numbers, '.nb-key-limits');
      await expectSingleLineActions(disable);
      await expectSingleLineActions(button(note, copy.save));
      await expectWholeWords(button(detail, copy.editName), '修改|备注');
    });

    await direct.goto(base + '/' + value.endpoint.id);
    await button(direct, '＋ ' + userEn.user.core['endpoints.addKey'])
      .first()
      .click();
    const editor = direct.getByRole('region', {
      name: userEn.user.core['endpoints.addKey'],
      exact: true,
    });
    const settings = await openFold(editor, services.keySettings);
    const limits = settings.locator('.nb-key-limits');
    for (const choice of await limits.getByRole('combobox').all()) {
      await choice.selectOption('queue');
    }
    const numbers = limits.locator('input[inputmode="numeric"]');
    await expect(numbers).toHaveCount(4);
    for (const field of await numbers.all()) await field.fill('2147483647');
    await withEnlargedView(direct, 320, 'both', async () => {
      await expectReadableNumbers(numbers, '.nb-key-limits');
      await expectWholeWords(limits.locator('legend, .nb-field__label, .nb-key-limits__hint'));
    });
  } finally {
    await closeTestConnection(owner, group);
  }
});

for (const resource of ['service', 'key', 'endpoint'] as const) {
  test(`two tabs review the latest ${resource} settings before saving a retained draft`, async ({
    browser,
  }) => {
    const owner = await session(browser, 'owner');
    const tag = 'Review ' + randomUUID().slice(0, 8);
    let group: Identity | undefined;
    try {
      group = await connection(owner, tag);
      const key = await credential(owner, group, tag, 'synthetic-compare');
      const { endpoint } = await entry(owner, group, key, await baseURL(owner), tag, [
        'chat_completions',
      ]);
      const base = fixture().user_url + '/endpoints';
      const service = base + '?connection_id=' + group.id;
      const path =
        resource === 'service'
          ? '/api/connections/' + group.id
          : resource === 'key'
            ? '/api/credentials/' + key.id
            : '/api/endpoints/' + endpoint.id;
      const current = () => userAPI<Identity & { name?: string; note: string }>(owner, path);
      const before = await current();
      const open = async () => {
        const page = await owner.newPage();
        let form: Locator;
        if (resource === 'service') {
          await page.goto(service);
          await page.getByRole('tab', { name: c.editConnection, exact: true }).click();
          form = page.getByRole('tabpanel', { name: c.editConnection, exact: true });
        } else if (resource === 'key') {
          await page.goto(service + '&credential_id=' + key.id);
          await page.getByRole('button', { name: c.editName, exact: true }).click();
          form = page.getByRole('region', { name: c.editName, exact: true });
        } else {
          await page.goto(base + '/' + endpoint.id);
          form = await openFold(page, services.endpointSettings);
        }
        const note = form.getByRole('textbox').nth(resource === 'service' ? 1 : 0);
        const save = form.getByRole('button', { name: c.save, exact: true });
        const review = form.getByRole('button', { name: c.useCurrentRevision, exact: true });
        await expect(note).toHaveValue(before.note);
        return { page, form, note, save, review };
      };
      const first = await open();
      const second = await open();
      const other = 'Other ' + tag;
      const mine = 'Draft ' + tag;
      const name = 'Renamed ' + tag;
      await first.note.fill(mine);
      await second.note.fill(other);
      if (resource === 'service') await second.form.getByRole('textbox').first().fill(name);
      const updated = responseFor(second.page, 'PATCH', path);
      await second.save.click();
      expect((await updated).status()).toBe(200);
      const writes: string[] = [];
      let unavailable = true;
      const parent = '/api/connections/' + group.id;
      await first.page.route(
        (url) => url.pathname === path || url.pathname === parent,
        async (route) => {
          const req = route.request();
          if (req.method() === 'PATCH') writes.push(req.postDataJSON().expected_revision);
          if (unavailable && req.method() === 'GET')
            return route.fulfill({
              status: 503,
              json: { error: { code: 'unavailable', message: 'Temporary failure' } },
            });
          return route.continue();
        },
      );
      const stale = responseFor(first.page, 'PATCH', path);
      await first.save.click();
      expect((await stale).status()).toBe(409);
      const retry = first.form.getByRole('button', { name: common.common.retry, exact: true });
      await expect(retry).toBeVisible();
      await expect(first.note).toHaveValue(mine);
      await expect(first.review).toBeDisabled();
      await expect(first.save).toBeDisabled();
      if (resource === 'service')
        await expect(
          first.form.getByRole('button', { name: c.deleteConnection, exact: true }),
        ).toBeDisabled();
      if (resource === 'key') {
        for (const name of [
          c.rotate,
          c.disableCredential,
          c.deleteCredential,
          services.deleteKeyAndEntries,
        ])
          await expect(first.page.getByRole('button', { name, exact: true })).toBeHidden();
      }
      await first.note.press('Enter');
      unavailable = false;
      await retry.click();
      await expect(first.review).toBeEnabled();
      await expect(first.form.getByText(other, { exact: true })).toBeVisible();
      await expect(first.note).toHaveValue(mine);
      await expect(first.save).toBeDisabled();
      await withEnlargedView(first.page, 320, 'text', async () => {
        await expectControlsInFrame(first.review, 'form');
        await expectWholeWords(first.review);
        await expectWholeWords(first.save);
      });
      await first.review.click();
      await expect(first.note).toHaveValue(mine);
      if (resource === 'service')
        await expect(first.form.getByRole('textbox').first()).toHaveValue(name);
      expect(writes).toEqual([before.revision]);
      expect((await current()).note).toBe(other);
      const saved = responseFor(first.page, 'PATCH', path);
      await first.save.click();
      expect((await saved).status()).toBe(200);
      expect(writes).toEqual([before.revision, String(BigInt(before.revision) + 1n)]);
      expect(await current()).toMatchObject({
        ...(resource === 'service' ? { name } : {}),
        note: mine,
        revision: String(BigInt(before.revision) + 2n),
      });
    } finally {
      await closeTestConnection(owner, group);
    }
  });
}

test('catalog edits in two tabs retain the address and format until explicit review', async ({
  browser,
}) => {
  const owner = await session(browser, 'owner');
  const tag = 'Catalog ' + randomUUID().slice(0, 8);
  let group: Identity | undefined;
  try {
    group = await connection(owner, tag);
    const saved = await credential(owner, group, tag, 'synthetic-catalog-edit');
    const base = await baseURL(owner);
    const value = await entry(owner, group, saved, base, tag, ['chat_completions'], true);
    expect(value.key.discovery_source_id).toBeTruthy();
    const path = '/api/discovery-sources/' + value.key.discovery_source_id;
    const current = () => userAPI<Source & { list_format: string }>(owner, path);
    const before = await current();
    const first = await owner.newPage();
    const second = await owner.newPage();
    const destination = fixture().user_url + '/endpoints/' + value.endpoint.id;
    await first.goto(destination);
    await first.getByRole('button', { name: services.viewModels, exact: true }).click();
    await first.getByRole('button', { name: services.modelListSettings, exact: true }).click();
    const sheet = first.getByRole('dialog', { name: services.modelListSettings, exact: true });
    const address = (target: Locator) => target.getByLabel(c.discoveryBaseURL, { exact: true });
    const format = (target: Locator) =>
      target.getByRole('combobox', { name: c.listFormat, exact: true });
    const save = (target: Locator) =>
      target.getByRole('button', { name: services.saveListSettings, exact: true });
    const draft = base + '/draft';
    const latest = base + '/second-' + 'list'.repeat(56);
    await address(sheet).fill(draft);
    await format(sheet).selectOption('anthropic');

    await second.goto(destination);
    await second.getByRole('button', { name: services.more + ' · ' + tag, exact: true }).click();
    await second.getByRole('menuitem', { name: services.editKey, exact: true }).click();
    const inline = await openFold(
      second.getByRole('region', { name: services.editKey, exact: true }),
      services.modelListSettings,
    );
    await address(inline).fill(latest);
    await format(inline).selectOption('gemini');
    const updated = responseFor(second, 'PATCH', path);
    await save(inline).click();
    expect((await updated).status()).toBe(200);

    const conflict = responseFor(first, 'PATCH', path);
    await save(sheet).click();
    expect((await conflict).status()).toBe(409);
    const review = sheet.getByRole('button', { name: c.useCurrentRevision, exact: true });
    await expect(review).toBeEnabled();
    await expect(save(sheet)).toBeDisabled();
    await expect(address(sheet)).toHaveValue(draft);
    await expect(format(sheet)).toHaveValue('anthropic');
    const savedAddress = sheet.getByText(latest, { exact: true });
    await expect(savedAddress).toBeVisible();
    await expect(
      sheet.getByText(c.discoveryFormats.gemini, { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await withEnlargedView(first, 320, 'text', async () => {
      await expectControlsInFrame(savedAddress, '.nb-sheet__body');
      await expectControlsInFrame(review, '.nb-sheet__body');
      await expectWholeWords(review);
    });
    await review.click();
    expect((await current()).models_url).toBe(latest);
    const result = responseFor(first, 'PATCH', path);
    await save(sheet).click();
    expect((await result).status()).toBe(200);
    expect(await current()).toMatchObject({
      models_url: draft,
      list_format: 'anthropic',
      revision: String(BigInt(before.revision) + 2n),
    });
  } finally {
    await closeTestConnection(owner, group);
  }
});

test('a key without a catalog can recover, show a readable failure and load models', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  const tag = 'Catalog recovery ' + randomUUID().slice(0, 8);
  let group: Identity | undefined;
  try {
    group = await connection(owner, tag);
    const saved = await credential(owner, group, tag, 'synthetic-image-credential');
    const base = await baseURL(owner);
    const value = await entry(owner, group, saved, base, tag, ['chat_completions']);
    const page = await owner.newPage();
    const keyPath = '/api/endpoints/' + value.endpoint.id + '/keys/' + value.key.id;
    const refreshPath = keyPath + '/models/refresh';
    const core = userEn.user.core;
    await page.goto(fixture().user_url + '/endpoints/' + value.endpoint.id);
    await expect(
      page.getByRole('button', { name: core['endpoints.refreshDiscovery'], exact: true }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: userEn.user.services.viewModels, exact: true }).click();
    await expect(page.getByRole('button', { name: services.fetchModels, exact: true })).toHaveCount(
      0,
    );
    await page.getByRole('tab', { name: services.manualModels, exact: true }).click();
    await page
      .getByLabel(core['endpoints.manualModel'], { exact: true })
      .fill('vendor/manual-before-discovery');
    const manualCreated = responseFor(page, 'POST', keyPath + '/models/manual');
    await page.getByRole('button', { name: core['endpoints.manualAdd'], exact: true }).click();
    expect((await manualCreated).status()).toBe(201);
    await expect(page.getByText('vendor/manual-before-discovery', { exact: true })).toBeVisible();
    await page
      .getByRole('region', { name: userEn.user.services.viewModels + ' · ' + tag, exact: true })
      .getByRole('button', { name: core['common.close'], exact: true })
      .click();
    await page
      .getByRole('button', { name: userEn.user.services.chooseCatalog, exact: true })
      .click();
    const grant = await openFold(page, services.modelListSettings);
    await expect(grant.getByLabel(c.discoveryBaseURL, { exact: true })).toHaveValue(
      base + '/models',
    );
    await expect(grant.getByRole('table', { name: c.chooseCredential, exact: true })).toHaveCount(
      0,
    );
    const createdSource = responseFor(
      page,
      'POST',
      '/api/connections/' + group.id + '/discovery-sources',
    );
    const patched = responseFor(page, 'PATCH', keyPath);
    await grant.getByRole('button', { name: services.saveListSettings, exact: true }).click();
    const sourceResponse = await createdSource;
    expect(sourceResponse.status()).toBe(201);
    const source = (await sourceResponse.json()) as Source;
    const patchResponse = await patched;
    expect(patchResponse.status()).toBe(200);
    expect(((await patchResponse.json()) as Key).discovery_source_id).toBe(source.id);
    await page
      .getByRole('region', { name: userEn.user.services.editKey, exact: true })
      .getByRole('button', { name: core['common.close'], exact: true })
      .click();

    const failure = 'The selected model catalog changed. Choose the current catalog and try again.';
    await page.route('**' + refreshPath, (route) =>
      route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'invalid_request', message: failure } }),
      }),
    );
    await page
      .getByRole('button', { name: core['endpoints.refreshDiscovery'], exact: true })
      .click();
    const feedback = page.locator('.core-key-feedback');
    await expect(feedback).toContainText(failure);
    await expect(feedback.locator('td')).toHaveAttribute('colspan', '6');
    for (const width of [1440, 390])
      for (const theme of ['light', 'dark'] as const)
        await screenshot(page, info, 'key-operation-error', width, theme, feedback, {
          error: 'invalid_request',
          catalog_linked: true,
        });
    await page.unroute('**' + refreshPath);
    const refreshed = responseFor(page, 'POST', refreshPath);
    await page
      .getByRole('button', { name: core['endpoints.refreshDiscovery'], exact: true })
      .click();
    expect((await refreshed).status()).toBe(202);
    await expect
      .poll(
        async () =>
          (await userAPI<{ evidence: { state: string } }>(owner, keyPath + '/models')).evidence
            .state,
      )
      .toBe('succeeded');
    const catalog = await userAPI<{
      automatic_entries: { upstream_model_id: string }[];
      manual_entries: { upstream_model_id: string }[];
    }>(owner, keyPath + '/models');
    expect(catalog.automatic_entries.length).toBeGreaterThan(0);
    expect(catalog.manual_entries.map((row) => row.upstream_model_id)).toContain(
      'vendor/manual-before-discovery',
    );
    await page.getByRole('tab', { name: services.pulledModels, exact: true }).click();
    await expect(
      page.getByRole('checkbox', {
        name: catalog.automatic_entries[0]!.upstream_model_id,
        exact: true,
      }),
    ).toBeVisible();
    await page.getByRole('tab', { name: services.manualModels, exact: true }).click();
    await page.getByLabel(core['endpoints.manualModel'], { exact: true }).fill('vendor/recovered');
    await page.getByRole('button', { name: core['endpoints.manualAdd'], exact: true }).click();
    await expect(page.getByText('vendor/recovered', { exact: true })).toBeVisible();
  } finally {
    try {
      if (group) {
        const current = await userAPI<Identity>(owner, '/api/connections/' + group.id);
        await userAPI(
          owner,
          '/api/connections/' + group.id,
          'DELETE',
          { expected_revision: current.revision },
          204,
        );
      }
    } finally {
      await owner.close();
    }
  }
});

async function expectLabelToFit(control: Locator) {
  await expect(control).toBeVisible();
  const { left, right, width, scroll } = await control.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const text = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return {
      left: text.left - box.left,
      right: box.right - text.right,
      width: element.clientWidth,
      scroll: element.scrollWidth,
    };
  });
  expect(scroll).toBeLessThanOrEqual(width + 1);
  expect(Math.min(left, right)).toBeGreaterThanOrEqual(6);
}

test('the authorized directory keeps cross-page choices and rejects a changed 200-model scope', async ({
  browser,
}) => {
  const owner = await session(browser, 'owner');
  const tag = 'Directory ' + randomUUID().slice(0, 8);
  const group = await connection(owner, tag);
  const modelName = (i: number) => 'scope-' + String(i).padStart(3, '0');
  let modelId: string | undefined;
  try {
    const saved = await credential(owner, group, tag, 'synthetic-directory-' + randomUUID());
    const target = await entry(owner, group, saved, await baseURL(owner), tag, [
      'chat_completions',
    ]);
    const path = '/api/endpoints/' + target.endpoint.id + '/keys/' + target.key.id + '/models';
    type CatalogRow = { id: string; pair_revision: string; upstream_model_id: string };
    const rows: CatalogRow[] = [];
    for (const start of [0, 100]) {
      const entries = Array.from({ length: 100 }, (_, i) => ({
        upstream_model_id: modelName(start + i),
        provider: 'scope',
      }));
      const result = await userAPI<{ entries: CatalogRow[] }>(owner, path + '/manual', 'POST', {
        entries,
      });
      rows.push(...result.entries);
    }
    const page = await owner.newPage();
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(
      fixture().user_url + '/endpoints/' + target.endpoint.id + '?focus_key_id=' + target.key.id,
    );
    const directory = page.locator('.service-key-models');
    await directory.getByRole('tab', { name: services.manualModels, exact: true }).click();
    const choose = directory.getByRole('button', {
      name: services.chooseManualModels,
      exact: true,
    });
    await expectLabelToFit(choose);
    await choose.click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await directory
      .getByRole('button', { name: services.selectPage.replace('{{count}}', '20') })
      .click();
    await directory.getByRole('button', { name: common.common.next, exact: true }).click();
    await directory.getByRole('checkbox', { name: modelName(25), exact: true }).check();
    const search = directory.getByRole('searchbox');
    await search.fill(modelName(199));
    await search.press('Enter');
    const last = directory.getByRole('checkbox', { name: modelName(199), exact: true });
    await last.check();
    const selected = (count: number) =>
      directory.getByText(services.selectedModels.replace('{{count}}', String(count)), {
        exact: true,
      });
    await expect(selected(22)).toBeVisible();
    await last.uncheck();
    await expect(selected(21)).toBeVisible();
    await directory.getByRole('button', { name: services.clearSelected, exact: true }).click();
    await directory.getByRole('button', { name: common.common.resetFilter, exact: true }).click();
    const all = directory.getByRole('button', {
      name: services.selectMatches.replace('{{count}}', '200'),
    });
    await expect(all).toBeEnabled();
    const original = rows[199]!;
    const replace = () =>
      userAPI<{ entries: CatalogRow[] }>(owner, path + '/manual', 'POST', {
        entries: [{ upstream_model_id: original.upstream_model_id, provider: 'scope' }],
      });
    const remove = (row: CatalogRow) =>
      userAPI(
        owner,
        path + '/manual/' + row.id,
        'DELETE',
        { expected_pair_revision: row.pair_revision, replacements: [] },
        204,
      );
    await remove(original);
    const replacement = (await replace()).entries[0]!;
    const first = responseFor(page, 'GET', path + '/selection');
    await all.click();
    expect((await first).status()).toBe(409);
    const fresh = responseFor(page, 'GET', path + '/selection');
    await all.click();
    expect((await fresh).status()).toBe(200);
    await expect(selected(200)).toBeVisible();
    await expect(directory.locator('.connection-model-row')).toHaveCount(200);
    await expect(directory.locator('.connection-model-row details[open]')).toHaveCount(0);
    await directory.getByRole('button', { name: services.clearSelected }).click();
    await search.fill(modelName(199));
    await search.press('Enter');
    await last.check();
    const mapping = directory.getByRole('group', { name: modelName(199), exact: true });
    const saveSelected = directory.getByRole('button', {
      name: c.saveSelectedModels.replace('{{count}}', '1'),
      exact: true,
    });
    const retry = directory.getByRole('button', {
      name: c.retryUnfinishedModels.replace('{{count}}', '1'),
      exact: true,
    });
    await expect(mapping.getByLabel(userEn.user.models.callName, { exact: true })).toHaveValue(
      'scope/' + modelName(199),
    );
    await page.setViewportSize({ width: 320, height: 844 });
    await expectLabelToFit(saveSelected);
    await remove(replacement);
    const create = responseFor(page, 'POST', '/api/models');
    const stale = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/bindings/batch-receipt'),
    );
    await saveSelected.click();
    modelId = ((await (await create).json()) as Identity).id;
    expect((await stale).status()).toBe(409);
    await expect(mapping.getByText(services.selectionChanged, { exact: true })).toBeVisible();
    expect(
      (await userAPI<Bindings>(owner, '/api/models/' + modelId + '/bindings')).bindings,
    ).toHaveLength(0);
    const checkSource = mapping.getByRole('button', {
      name: services.checkSourceAgain,
      exact: true,
    });
    const missing = mapping.getByText(services.catalogModelMissing, { exact: true });
    await expect(
      mapping.getByText(c.modelSaved.replace('{{name}}', 'scope/' + modelName(199)), {
        exact: true,
      }),
    ).toBeVisible();
    await checkSource.click();
    // The retry button is disabled both during the check and when the source is gone.
    // Wait for the result before the other tab restores the directory entry.
    await expect(missing).toBeVisible();
    await expect(mapping.getByText(services.selectionChanged, { exact: true })).toHaveCount(0);
    await expect(retry).toBeDisabled();
    await expectLabelToFit(retry);
    await expectLabelToFit(
      directory.getByRole('button', {
        name: services.reviewIncompleteModels.replace('{{count}}', '1'),
        exact: true,
      }),
    );
    const upstream = mapping.getByRole('textbox', { name: c.upstreamModel });
    await upstream.fill('manual-alternative');
    await expect(missing).toHaveCount(0);
    await expect(retry).toBeEnabled();
    await upstream.fill(modelName(199));
    await expect(missing).toBeVisible();
    await expect(retry).toBeDisabled();
    await replace();
    await checkSource.click();
    await expect(missing).toHaveCount(0);
    await expect(retry).toBeEnabled();
    expect(
      (await userAPI<Bindings>(owner, '/api/models/' + modelId + '/bindings')).bindings,
    ).toHaveLength(0);
    await retry.click();
    await expect(mapping.getByText(c.mappingSaved, { exact: true })).toBeVisible();
    expect(
      (await userAPI<Bindings>(owner, '/api/models/' + modelId + '/bindings')).bindings,
    ).toHaveLength(1);
    await expectLabelToFit(directory.getByRole('link', { name: services.apiKeyLink, exact: true }));
    // The source status below the form also shows the model pair in a narrower card.
    const preview = page.locator('.core-routing-list li').filter({
      has: page.getByRole('link', { name: 'scope/' + modelName(199), exact: true }),
    });
    await expect(preview).toBeVisible();
    await expectUpstreamArrow(preview);
  } finally {
    try {
      if (modelId) {
        const current = await userAPI<Identity>(owner, '/api/models/' + modelId);
        await userAPI(
          owner,
          '/api/models/' + modelId,
          'DELETE',
          { expected_revision: current.revision },
          204,
        );
      }
      const current = await userAPI<Identity>(owner, '/api/connections/' + group.id);
      await userAPI(
        owner,
        '/api/connections/' + group.id,
        'DELETE',
        { expected_revision: current.revision },
        204,
      );
    } finally {
      await owner.close();
    }
  }
});

test('model imports reuse manual support after reopening and resume after a model conflict', async ({
  browser,
}) => {
  const owner = await session(browser, 'owner');
  const tag = 'Import reuse ' + randomUUID().slice(0, 8);
  const provider = 'import-reuse-' + randomUUID().slice(0, 8);
  const models: string[] = [];
  let group: Identity | undefined;
  try {
    group = await connection(owner, tag);
    const saved = await credential(owner, group, tag, 'synthetic-import-' + randomUUID());
    const base = await baseURL(owner);
    const target = await entry(owner, group, saved, base, tag, ['chat_completions']);
    const catalogPath =
      '/api/endpoints/' + target.endpoint.id + '/keys/' + target.key.id + '/models';
    const upstream = 'existing-' + randomUUID().slice(0, 8);
    const original = await userAPI<{
      entries: { id: string; provider: string; source_revision: string; pair_revision: string }[];
    }>(owner, catalogPath + '/manual', 'POST', {
      entries: [{ upstream_model_id: upstream, provider: 'Original provider' }],
    });
    const page = await owner.newPage();
    const manualWrites: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === catalogPath + '/manual'
      )
        manualWrites.push(request.postData() ?? '');
    });
    const destination =
      fixture().user_url +
      '/endpoints?connection_id=' +
      group.id +
      '&endpoint_id=' +
      target.endpoint.id +
      '&key_id=' +
      target.key.id;
    const saveSelection = page
      .getByRole('button', { name: c.saveSelectedModels.replace('{{count}}', '1'), exact: true })
      .or(
        page.getByRole('button', {
          name: c.retryUnfinishedModels.replace('{{count}}', '1'),
          exact: true,
        }),
      );
    const prepare = async (upstreamName: string, modelName: string) => {
      await page.goto(destination);
      const pairModels = page.locator('.service-key-models');
      await expect(pairModels).toHaveCount(1);
      await pairModels.getByRole('tab', { name: services.manualModels, exact: true }).click();
      await pairModels
        .getByRole('button', { name: services.chooseManualModels, exact: true })
        .click();
      await pairModels.getByRole('checkbox', { name: upstream, exact: true }).check();
      const row = pairModels.getByRole('group', { name: upstream, exact: true });
      if (upstreamName !== upstream) {
        await row.locator('summary').first().click();
        await row.getByLabel(c.upstreamModel + ' · ' + tag, { exact: true }).fill(upstreamName);
      }
      await row
        .getByLabel(userEn.user.models.callName, { exact: true })
        .fill(provider + '/' + modelName);
      return row;
    };
    const save = async (row: Locator, upstreamName: string) => {
      const written = responseFor(page, 'POST', '/api/models');
      await saveSelection.click();
      const response = await written;
      expect(response.status()).toBe(201);
      const model = (await response.json()) as Identity;
      models.push(model.id);
      await expect(row.getByText(c.mappingSaved, { exact: true })).toBeVisible();
      const bindings = await userAPI<Bindings>(owner, '/api/models/' + model.id + '/bindings');
      expect(bindings.bindings).toHaveLength(1);
      expect(bindings.bindings[0]!.targets).toMatchObject([
        {
          endpoint_key_id: target.key.id,
          upstream_model_id: upstreamName,
          native_services: ['chat_completions'],
        },
      ]);
    };
    const firstName = 'first-' + randomUUID().slice(0, 8);
    await save(await prepare(upstream, firstName), upstream);
    await save(await prepare(upstream, 'reopened-' + randomUUID().slice(0, 8)), upstream);
    expect(manualWrites).toHaveLength(0);
    const reused = await userAPI<{ manual_entries: unknown[] }>(
      owner,
      catalogPath + '?page=1&page_size=100&source=manual',
    );
    expect(reused.manual_entries).toEqual(original.entries);

    const fresh = 'fresh-' + randomUUID().slice(0, 8);
    const row = await prepare(fresh, firstName);
    await expect(row.getByRole('radio', { name: userEn.user.models.attachExisting })).toBeVisible();
    await expect(saveSelection).toBeDisabled();
    expect(manualWrites).toHaveLength(0);
    // A second tab takes a free name after the preview, before submission.
    const contested = 'contested-' + randomUUID().slice(0, 8);
    const callName = row.getByLabel(userEn.user.models.callName, { exact: true });
    await callName.fill(provider + '/' + contested);
    await expect(saveSelection).toBeEnabled();
    const competitor = await userAPI<Identity>(owner, '/api/models', 'POST', {
      provider,
      model: contested,
    });
    models.push(competitor.id);
    const failed = responseFor(page, 'POST', '/api/models');
    await saveSelection.click();
    expect((await failed).status()).toBe(409);
    await expect(row.getByText(c.mappingSaved, { exact: true })).toHaveCount(0);
    expect(manualWrites).toHaveLength(1);
    await expect(row.getByRole('radio', { name: userEn.user.models.attachExisting })).toBeVisible();
    await expect(callName).toHaveValue(provider + '/' + contested);
    await callName.fill(provider + '/recovered-' + randomUUID().slice(0, 8));
    await save(row, fresh);
    expect(manualWrites).toHaveLength(1);
    const final = await userAPI<{ manual_entries: { upstream_model_id: string }[] }>(
      owner,
      catalogPath + '?page=1&page_size=100&source=manual',
    );
    expect(final.manual_entries.map((item) => item.upstream_model_id).sort()).toEqual(
      [upstream, fresh].sort(),
    );
  } finally {
    try {
      try {
        for (const id of models) {
          const current = await userAPI<Identity>(owner, '/api/models/' + id);
          await userAPI(
            owner,
            '/api/models/' + id,
            'DELETE',
            { expected_revision: current.revision },
            204,
          );
        }
      } finally {
        if (group) {
          const current = await userAPI<Identity>(owner, '/api/connections/' + group.id);
          await userAPI(
            owner,
            '/api/connections/' + group.id,
            'DELETE',
            { expected_revision: current.revision },
            204,
          );
        }
      }
    } finally {
      await owner.close();
    }
  }
});
