import { clickDisclosure, setControlChecked, submitPendingReview } from '../controls';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type TestInfo,
} from '@playwright/test';
import common from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import adminEn from '../../src/admin/i18n/en.json' with { type: 'json' };
import en from '../../src/user/i18n/en.json' with { type: 'json' };
import type { DonationUse } from '../../src/shared/operations/donationUses';
import type { ManagedDonationKey } from '../../src/shared/operations/charity';

type Cookie = { Name: string; Value: string };
interface Fixture {
  admin_url: string;
  user_url: string;
  admin_cookie: Cookie;
  users: { id: string; level: number; cookie: Cookie }[];
  management: {
    automatic_backoff_key_ids: string[];
    pending_donation_id: string;
    workflow: {
      owner: { id: string; cookie: Cookie };
      models: string[];
      templates: string[];
      pending_donation_id: string;
      pending_key_id: string;
      processing_donation_id: string;
      ended_donation_id: string;
      header_request_id: string;
      shortcut_request_id: string;
      shortcut_model_id: string;
      shortcut_attempt_targets: { donation_id: string; donation_key_id: string }[];
    };
  };
}
const workflow = common.common.workflow;
const batch = common.common.bindingBatch;
const operations = common.common.operations.charity;
const pages = common.common.pageControls;
const history = en.user.charity.ownerHistory;
const connections = common.common.connections;
function fixture(): Fixture {
  return JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
}
test.skip(
  process.env.NONBIRI_WORKFLOW_BROWSER !== '1',
  'Requires the isolated large workflow fixture.',
);

async function session(browser: Browser, role: 'admin' | 'owner' | 5 | 6) {
  const state = fixture();
  const origin = role === 'admin' ? state.admin_url : state.user_url;
  const cookie =
    role === 'admin'
      ? state.admin_cookie
      : role === 'owner'
        ? state.management.workflow.owner.cookie
        : state.users.find((user) => user.level === role)!.cookie;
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
async function read(context: BrowserContext, origin: string, path: string) {
  const response = await context.request.get(origin + path, { headers: { Origin: origin } });
  expect(response.ok(), path + ': ' + response.status()).toBe(true);
  return response.json();
}
async function openUseFold(page: Page) {
  const summary = page
    .locator('summary')
    .filter({ has: page.getByText(connections.donationMaterials, { exact: true }) })
    .first();
  const fold = summary.locator('..');
  if ((await fold.getAttribute('open')) === null) await summary.click();
  return fold;
}
async function visuals(page: Page, info: TestInfo, name: string, focus: () => Promise<void>) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await focus();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const path = process.env.NONBIRI_VISUAL_DIR
        ? resolve(process.env.NONBIRI_VISUAL_DIR, `${name}-${theme}-${width}.png`)
        : info.outputPath(`${name}-${theme}-${width}.png`);
      await page.screenshot({ path, animations: 'disabled' });
    }
  }
}

test('charity request and attempt shortcuts preserve the log window for administrators and level 5', async ({
  browser,
}, info) => {
  const state = fixture(),
    data = state.management.workflow;
  for (const role of ['admin', 5] as const) {
    const context = await session(browser, role);
    try {
      const origin = role === 'admin' ? state.admin_url : state.user_url;
      const prefix = role === 'admin' ? '/admin/api' : '/api/steward';
      const page = await context.newPage();
      const model = await read(
        context,
        origin,
        `${prefix}/charity-models/${data.shortcut_model_id}`,
      );
      const detail = await read(
        context,
        origin,
        `${prefix}/logs/${data.shortcut_request_id}?attempt_page=1&attempt_page_size=20`,
      );
      expect(detail.request.charity_model_id).toBe(data.shortcut_model_id);
      expect(
        detail.attempts.data.map((attempt: { donation_id: string; donation_key_id: string }) => ({
          donation_id: attempt.donation_id,
          donation_key_id: attempt.donation_key_id,
        })),
      ).toEqual(data.shortcut_attempt_targets);
      const search = new URLSearchParams({
        charity_model: model.full_name,
        page: '1',
        page_size: '10',
        from: '',
        to: '',
        request_id: data.shortcut_request_id,
        attempt_page: '1',
        attempt_page_size: '20',
      });
      await page.goto(origin + (role === 'admin' ? '/logs?' : '/steward?') + search);
      const panel = page.locator('.nb-sheet:has(.log-detail-content)');
      await expect(
        panel.getByRole('link', { name: common.common.operations.logs.manageCharityModel }),
      ).toBeVisible();
      const original = new URL(page.url());
      if (role !== 'admin') original.searchParams.set('tab', 'logs');
      await panel
        .getByRole('link', { name: common.common.operations.logs.manageCharityModel })
        .click();
      await expect(page).toHaveURL(new RegExp(`charity_model=${data.shortcut_model_id}`));
      await expect(
        page.getByRole('heading', {
          name: `${workflow.editModel} #${data.shortcut_model_id}`,
          exact: true,
        }),
      ).toBeVisible();
      await page
        .getByRole('link', { name: common.common.operations.logs.returnToLogs, exact: true })
        .click();
      await expect(page).toHaveURL(original.href);
      for (let index = 0; index < data.shortcut_attempt_targets.length; index++) {
        const toggle = panel
          .locator('summary')
          .filter({ hasText: common.common.operations.logs.attempts });
        if ((await toggle.locator('..').getAttribute('open')) === null) await toggle.click();
        const link = panel
          .getByRole('link', { name: common.common.operations.logs.manageCharityKey })
          .nth(index);
        const target = data.shortcut_attempt_targets[index];
        const destination = new URL((await link.getAttribute('href'))!, origin);
        expect(destination.searchParams.get('managed_donation')).toBe(target.donation_id);
        expect(destination.searchParams.get('managed_key')).toBe(target.donation_key_id);
        const returnContext = new URLSearchParams(destination.searchParams.get('log_context')!);
        expect(returnContext.get('request_id')).toBe(data.shortcut_request_id);
        expect(returnContext.get('page_size')).toBe('10');
        expect(returnContext.has('charity_model')).toBe(false);
        const scopeRead =
          role === 5
            ? page.waitForResponse(
                (response) =>
                  new URL(response.url()).pathname ===
                  `/api/steward/donations/${target.donation_id}/keys/${target.donation_key_id}`,
              )
            : undefined;
        await link.click();
        const keyHeading = page.getByRole('heading', {
          name: `Manage donated key #${target.donation_key_id}`,
          exact: true,
        });
        await expect(keyHeading).toBeVisible();
        await expect(
          page.getByLabel(common.common.keyLimits.concurrency, { exact: true }),
        ).toBeVisible();
        if (scopeRead)
          expect(new URL((await scopeRead).url()).searchParams.get('charity_model_id')).toBe(
            data.shortcut_model_id,
          );
        if (role === 'admin' && index === 0)
          await visuals(page, info, 'workflow-log-key-shortcut', () =>
            page
              .getByRole('button', {
                name: common.common.operations.logs.returnToLogs,
                exact: true,
              })
              .scrollIntoViewIfNeeded(),
          );
        if (index === 1) {
          const labels = common.common.keyModels;
          await page.getByRole('button', { name: labels.title, exact: true }).click();
          const manage = page.getByRole('button', { name: labels.manage, exact: true });
          await manage.click();
          const modelHeading = page.getByRole('heading', { name: model.full_name, exact: true });
          await expect(keyHeading).toHaveCount(0);
          await expect(modelHeading).toBeInViewport();
          await expect(page.getByLabel(common.common.keyLimits.concurrency)).toHaveCount(0);
          const params = new URL(page.url()).searchParams;
          expect(params.get('charity_model')).toBe(data.shortcut_model_id);
          expect(params.has('managed_key')).toBe(false);
          await page.reload();
          await expect(modelHeading).toBeVisible();
          await page.getByRole('button', { name: labels.returnToKey, exact: true }).click();
          await expect(keyHeading).toBeVisible();
          await expect(manage).toBeVisible();
          expect(new URL(page.url()).searchParams.get('managed_key')).toBe(target.donation_key_id);
        }
        await page
          .getByRole('button', { name: common.common.operations.logs.returnToLogs, exact: true })
          .click();
        await expect(page).toHaveURL(original.href);
      }
    } finally {
      await context.close();
    }
  }
});

test('approve pending content, page 240 targets and bind 144 cross-page selections with a compact receipt', async ({
  browser,
}, info) => {
  const state = fixture(),
    data = state.management.workflow;
  const context = await session(browser, 'admin');
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const modelId = data.models[0];
    const modelPath = '/admin/api/charity-models/' + modelId;
    const modelTypes = common.common.modelTypes;
    const bindingServices = ['chat_completions', 'embeddings', 'images_generations'] as const;
    await page.goto(state.admin_url + '/charity?charity_section=models&charity_model=' + modelId);
    await page.getByRole('tab', { name: 'Model settings & pricing', exact: true }).click();
    const types = page.getByRole('group', { name: modelTypes.title, exact: true });
    for (const type of ['chat_completions', 'responses'] as const)
      await expect(
        types.getByRole('checkbox', { name: modelTypes[type], exact: true }),
      ).toBeChecked();
    for (const service of bindingServices.slice(1)) {
      const option = types.getByRole('checkbox', { name: modelTypes[service], exact: true });
      await expect(option).not.toBeChecked();
      await option.check();
    }
    const savedInterfaces = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' && new URL(response.url()).pathname === modelPath,
    );
    await page
      .getByRole('button', {
        name: workflow.saveTarget.replace('{{id}}', modelId),
        exact: true,
      })
      .click();
    expect((await savedInterfaces).status()).toBe(200);
    expect((await read(context, state.admin_url, modelPath)).model_types).toEqual([
      ...bindingServices,
      'responses',
    ]);

    await page.goto(
      state.admin_url +
        `/charity?q=Workflow&donations_page=2&donation_id=${data.pending_donation_id}`,
    );
    const pendingUses = (
      await read(
        context,
        state.admin_url,
        '/admin/api/donations/' + data.pending_donation_id + '/uses?page=1&page_size=20',
      )
    ).data as DonationUse[];
    const availableServices = pendingUses
      .filter((use) => use.donation_key_id === data.pending_key_id)
      .map((use) => use.native_service);
    expect(availableServices).toHaveLength(3);
    const chat = pendingUses.find(
      (use) =>
        use.donation_key_id === data.pending_key_id && use.native_service === 'chat_completions',
    )!;
    expect(chat.pending).not.toBeNull();
    expect(chat.capabilities.can_review).toBe(true);
    await openUseFold(page);
    await page
      .getByLabel(connections.reviewReason, { exact: true })
      .fill('Synthetic workflow approval');
    const reviewed = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname ===
          '/admin/api/donations/' + data.pending_donation_id + '/pending-review',
    );
    await submitPendingReview(page, connections.approveAllUses);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    const reviewResponse = await reviewed;
    expect(reviewResponse.status()).toBe(200);
    const reviewedBody = reviewResponse.request().postDataJSON();
    expect(reviewedBody).toMatchObject({
      decision: 'approve',
      reason: 'Synthetic workflow approval',
    });
    expect(reviewedBody.uses).toEqual(
      pendingUses
        .filter((row) => row.pending)
        .map((row) => ({
          use_id: row.id,
          expected_revision: row.revision,
          expected_review_revision: row.pending!.expected_review_revision,
        })),
    );
    expect((await reviewResponse.json()).status).toBe('approved');
    await expect(
      page.getByRole('button', { name: common.common.connections.modelsAndBindings, exact: true }),
    ).toBeVisible();
    const partial = await read(
      context,
      state.admin_url,
      '/admin/api/donations/' + data.pending_donation_id,
    );
    expect(partial.status).toBe('approved');
    expect(partial.use_summary).toEqual({
      total: '3',
      pending: '0',
      approved: '3',
      rejected: '0',
      withdrawn: '0',
      review_status: 'approved',
    });
    expect(
      partial.keys.find((key: { id: string }) => key.id === data.pending_key_id).can_manage,
    ).toBe(true);
    await page
      .getByRole('listitem')
      .filter({ hasText: connections.reviewSaved })
      .getByRole('button', { name: connections.configureReviewedUse, exact: true })
      .click();
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('donation_id') === data.pending_donation_id &&
        url.searchParams.get('binding_key') === data.pending_key_id &&
        !url.searchParams.has('binding_use') &&
        !url.searchParams.has('binding_service'),
    );
    const search = page.getByRole('searchbox', { name: operations.searchModels, exact: true });
    await expect(search).toHaveAccessibleDescription(workflow.modelSearch);
    await search.fill('workflow');
    await search.press('Enter');
    const pager = page.getByRole('navigation', { name: common.common.pagination }).last();
    await expect(pager).toContainText('240');
    await expect(pager.getByLabel(pages.size)).toHaveValue('20');
    await pager.getByLabel(pages.size).selectOption('10');
    await expect(pager.getByLabel(pages.size)).toHaveValue('10');
    await pager.getByLabel(pages.jump).fill('24');
    await pager.getByLabel(pages.jump).press('Enter');
    await expect(page.getByRole('table', { name: workflow.chooseTarget })).toContainText(
      'model-240',
    );
    await pager.getByLabel(pages.jump).fill('1');
    await pager.getByLabel(pages.jump).press('Enter');
    await page
      .getByRole('row')
      .filter({ hasText: '[公益]workflow/model-001' })
      .getByRole('button', { name: batch.chooseUpstream, exact: true })
      .click();
    const choices = page.getByRole('region', { name: operations.chooseModels, exact: true });
    await expect(choices.getByRole('checkbox')).toHaveCount(20);
    const first = choices.getByRole('checkbox').first();
    await first.focus();
    await page.keyboard.press('Space');
    await expect(first).toBeChecked();
    await page.getByRole('button', { name: 'Select this page (20)', exact: true }).click();
    const candidatePager = page.locator('.charity-binding-picker .nb-pager').first();
    await candidatePager.getByLabel(pages.size).selectOption('100');
    await expect(choices.getByRole('checkbox')).toHaveCount(100);
    await page.getByRole('button', { name: 'Select this page (100)', exact: true }).click();
    await candidatePager.getByRole('button', { name: common.common.next, exact: true }).click();
    await expect(choices.getByRole('checkbox')).toHaveCount(44);
    await page.getByRole('button', { name: 'Select this page (44)', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Add 144 connections', exact: true }),
    ).toBeEnabled();
    await expect(
      page.getByText(
        batch.selectionCapacity.replace('{{selected}}', '144').replace('{{capacity}}', '256'),
        { exact: true },
      ),
    ).toBeVisible();
    const idSearch = page.getByPlaceholder(workflow.upstreamSearch).first();
    await idSearch.fill('model-144');
    await idSearch.press('Enter');
    await expect(choices.getByRole('checkbox')).toHaveCount(1);
    await expect(choices.getByRole('checkbox')).toBeChecked();
    await page.getByLabel(batch.searchSelected, { exact: true }).fill('model-144');
    await page
      .getByRole('button', {
        name: workflow.removeSelection.replace(
          '{{id}}',
          '[公益]workflow/model-001: provider/model-144-2026-10',
        ),
        exact: true,
      })
      .click();
    await expect(
      page.getByRole('button', { name: 'Add 143 connections', exact: true }),
    ).toBeEnabled();
    await expect(page.getByLabel(batch.searchSelected, { exact: true })).toBeFocused();
    await choices.getByRole('checkbox').check();
    const selected = page.getByRole('region', { name: batch.selected, exact: true });
    await clickDisclosure(
      selected.getByText(common.common.bindingGuide.editServices, { exact: true }),
    );
    const services = selected.getByRole('group', {
      name: common.common.nativeServices.title,
      exact: true,
    });
    for (const service of bindingServices) {
      const checkbox = services.getByRole('checkbox', { name: modelTypes[service], exact: true });
      await expect(checkbox).toBeChecked({ checked: service === 'chat_completions' });
      await setControlChecked(checkbox, true);
    }
    await idSearch.fill('');
    await idSearch.press('Enter');
    await page.getByLabel(batch.searchSelected, { exact: true }).fill('');
    await expect(choices.getByRole('checkbox')).toHaveCount(100);
    await expect(
      page.getByRole('button', { name: 'Add 144 connections', exact: true }),
    ).toBeEnabled();
    await visuals(page, info, 'workflow-binding', () =>
      candidatePager.evaluate((node) => node.scrollIntoView({ block: 'center' })),
    );
    await page.getByRole('button', { name: 'Add 144 connections', exact: true }).click();
    const preview = page.getByRole('alertdialog', {
      name: common.common.governance.reviewBindings,
    });
    await expect(preview.getByRole('listitem')).toHaveCount(144);
    const editedPreview = preview
      .getByRole('listitem')
      .filter({ hasText: 'provider/model-144-2026-10' });
    for (const service of bindingServices)
      await expect(editedPreview).toContainText(modelTypes[service]);
    await expect(editedPreview).not.toContainText('chat_completions');
    const receipt = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname ===
          `/admin/api/donations/${data.pending_donation_id}/keys/${data.pending_key_id}/bindings/batch`,
    );
    await preview.getByRole('button', { name: 'Add 144 connections', exact: true }).click();
    const response = await receipt;
    expect(response.status()).toBe(200);
    const submitted = response.request().postDataJSON() as {
      targets: { upstream_model_id: string; native_services: string[] }[];
    };
    expect(submitted.targets).toHaveLength(144);
    const editedUpstream = 'provider/model-144-2026-10';
    expect(
      submitted.targets.filter((target) => target.upstream_model_id === editedUpstream),
    ).toHaveLength(1);
    const expectedServices = (upstream: string) =>
      upstream === editedUpstream ? availableServices : ['chat_completions'];
    for (const target of submitted.targets)
      expect(target.native_services).toEqual(expectedServices(target.upstream_model_id));
    expect(await response.json()).toEqual({
      items: [
        {
          donation_key_id: data.pending_key_id,
          results: Array.from({ length: 144 }, () => 'added'),
        },
      ],
      models: [{ charity_model_id: data.models[0], binding_revision: '1' }],
      added_count: '144',
    });
    await expect(page.getByRole('region', { name: batch.results })).toContainText(
      batch.resultSummary.replace('{{count}}', '144'),
    );
    const saved = await read(
      context,
      state.admin_url,
      `/admin/api/charity-models/${data.models[0]}/bindings`,
    );
    expect(saved.bindings).toHaveLength(144);
    for (const binding of saved.bindings)
      expect(binding.targets).toEqual([
        expect.objectContaining({ native_services: expectedServices(binding.upstream_model_id) }),
      ]);
    expect(
      new Set(saved.bindings.map((entry: { upstream_model_id: string }) => entry.upstream_model_id))
        .size,
    ).toBe(144);
    await expect(choices.getByRole('checkbox')).toHaveCount(100);
    await expect(choices.locator('input[type=checkbox]:enabled')).toHaveCount(0);
    await expect(choices.getByText(batch.boundHere, { exact: true })).toHaveCount(100);
    await page.getByRole('button', { name: workflow.returnDonation, exact: true }).click();
    await page.getByRole('button', { name: operations.returnToList, exact: true }).first().click();
    await expect(page).toHaveURL(/donations_page=2/);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('create with a carried key returns to its fixed binding target and preserves the donation queue page', async ({
  browser,
}) => {
  const state = fixture(),
    data = state.management.workflow;
  const context = await session(browser, 'admin');
  try {
    const page = await context.newPage();
    await page.goto(
      state.admin_url +
        `/charity?q=Workflow&donations_page=2&donation_id=${data.pending_donation_id}&binding_key=${data.pending_key_id}`,
    );
    await page.getByRole('button', { name: workflow.createThenBind, exact: true }).click();
    await expect(page.getByRole('heading', { name: workflow.newModel, exact: true })).toBeVisible();
    await expect(page.getByLabel('Provider', { exact: true })).toHaveValue('');
    await page.getByLabel('Provider', { exact: true }).fill('workflow');
    await page.getByLabel('Model', { exact: true }).fill('carried-key-model');
    const created = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/admin/api/charity-models',
    );
    await page.getByRole('button', { name: 'Add charity model', exact: true }).click();
    const result = await created;
    expect(result.status()).toBe(201);
    const model = await result.json();
    await expect(
      page.getByRole('heading', { name: '[公益]workflow/carried-key-model', exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`binding_key=${data.pending_key_id}`));
    await page
      .getByRole('region', { name: operations.chooseModels, exact: true })
      .getByRole('checkbox')
      .first()
      .check();
    await page.getByRole('button', { name: 'Add 1 connection', exact: true }).click();
    await page
      .getByRole('alertdialog', { name: common.common.governance.reviewBindings })
      .getByRole('button', { name: 'Add 1 connection', exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (await read(context, state.admin_url, `/admin/api/charity-models/${model.id}/bindings`))
            .bindings.length,
      )
      .toBe(1);
    await page.getByRole('button', { name: workflow.returnDonation, exact: true }).click();
    await page.getByRole('button', { name: operations.returnToList, exact: true }).first().click();
    await expect(page).toHaveURL(/donations_page=2/);
  } finally {
    await context.close();
  }
});

test('edit keeps its identity through complete template and model-reference fills, undo, save and new draft', async ({
  browser,
}, info) => {
  const state = fixture(),
    data = state.management.workflow;
  const context = await session(browser, 'admin');
  try {
    const page = await context.newPage();
    const root = `/admin/api/charity-models/${data.models[1]}`;
    const original = await read(context, state.admin_url, root);
    const managedHeaders = [
      { name: 'x-workflow-session', idle_seconds: 0, format: 'opencode_message' },
    ];
    const configured = await context.request.patch(state.admin_url + root, {
      headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
      data: { expected_revision: original.revision, session_headers: managedHeaders },
    });
    expect(configured.ok()).toBe(true);
    const before = await read(context, state.admin_url, root);
    expect(before.session_headers).toEqual(managedHeaders);
    const headerCopy = common.common.operations.charity.sessionHeaders;
    const expectManagedHeader = async () => {
      await expect(
        page.getByLabel(headerCopy.name.replace('{{n}}', '1'), { exact: true }),
      ).toHaveValue(managedHeaders[0].name);
      await expect(page.getByLabel(headerCopy.idle, { exact: true })).toHaveValue('0');
      await expect(page.getByLabel(headerCopy.format, { exact: true })).toHaveValue(
        'opencode_message',
      );
    };
    await page.goto(
      state.admin_url + `/charity?charity_section=models&charity_model=${data.models[1]}`,
    );
    await page.getByRole('tab', { name: 'Model settings & pricing', exact: true }).click();
    const provider = page.getByLabel('Provider', { exact: true });
    const model = page.getByLabel('Model', { exact: true });
    await expect(provider).toHaveValue('workflow');
    await expect(model).toHaveValue('model-002');
    await expectManagedHeader();
    await page.getByRole('button', { name: workflow.openPriceReference, exact: true }).click();
    await page
      .locator('summary')
      .filter({ has: page.getByText(workflow.templates, { exact: true }) })
      .click();
    await page
      .getByRole('row')
      .filter({ hasText: 'Workflow token complete' })
      .getByRole('button', { name: workflow.viewPrice, exact: true })
      .click();
    await page.getByRole('button', { name: workflow.fillTemplate, exact: true }).click();
    await expectManagedHeader();
    await expect(page.getByRole('combobox', { name: 'Pricing mode', exact: true })).toHaveValue(
      'per_token',
    );
    for (const [label, value] of [
      ['Uncached input user price', '20'],
      ['Cache-write input user price', '24'],
      ['Cache-read input user price', '2'],
      ['Output user price', '60'],
      ['Uncached input donor reward', '10'],
      ['Cache-write input donor reward', '12'],
      ['Cache-read input donor reward', '1'],
      ['Output donor reward', '30'],
    ]) {
      await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
    }
    await page
      .locator('summary')
      .filter({ has: page.getByText(operations.quotaReserve, { exact: true }) })
      .click();
    await expect(page.getByLabel(operations.tokenReserveCredits, { exact: true })).toHaveValue(
      '25.125',
    );
    await page.getByRole('button', { name: workflow.undoPrice, exact: true }).click();
    await expectManagedHeader();
    await expect(page.getByRole('combobox', { name: 'Pricing mode', exact: true })).toHaveValue(
      'per_request',
    );
    await expect(provider).toHaveValue('workflow');
    await page.getByRole('button', { name: workflow.openPriceReference, exact: true }).click();
    await page
      .locator('summary')
      .filter({ has: page.getByText(workflow.reference, { exact: true }) })
      .click();
    const reference = page.getByRole('region', { name: workflow.priceReferencePanel, exact: true });
    const modelSearch = reference.getByRole('searchbox', {
      name: operations.searchModels,
      exact: true,
    });
    await expect(modelSearch).toHaveAccessibleDescription(workflow.modelSearch);
    await modelSearch.fill('workflow/model-240');
    await modelSearch.press('Enter');
    await reference
      .getByRole('table', { name: workflow.reference })
      .getByRole('button', { name: workflow.viewPrice, exact: true })
      .click();
    await expect(
      reference.getByRole('region', { name: workflow.readOnlyPrice }).last(),
    ).toContainText('25.125');
    await visuals(page, info, 'workflow-price-reference', () => reference.scrollIntoViewIfNeeded());
    await reference.getByRole('button', { name: workflow.fillReference, exact: true }).click();
    await expectManagedHeader();
    await expect(model).toHaveValue('model-002');
    const tokenSave = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' && new URL(response.url()).pathname === root,
    );
    await page.getByRole('button', { name: `Save model #${data.models[1]}`, exact: true }).click();
    expect((await tokenSave).ok()).toBe(true);
    const token = await read(context, state.admin_url, root);
    expect(token.session_headers).toEqual(managedHeaders);
    const referenceModel = await read(
      context,
      state.admin_url,
      `/admin/api/charity-models/${data.models[239]}`,
    );
    for (const key of ['pricing', 'token_reserve_credits', 'discount', 'recurring_discount'])
      expect(token[key]).toEqual(referenceModel[key]);
    for (const key of ['id', 'provider', 'model', 'enabled', 'route_strategy', 'allowed_levels'])
      expect(token[key]).toEqual(before[key]);
    await page.getByRole('button', { name: workflow.openPriceReference, exact: true }).click();
    // Reopen the lazy panel if it was closed; retained panel state preserves its search.
    const toggle = page
      .locator('summary')
      .filter({ has: page.getByText(workflow.templates, { exact: true }) });
    if (!(await toggle.evaluate((node) => (node.parentElement as HTMLDetailsElement).open)))
      await toggle.click();
    await page
      .getByRole('row')
      .filter({ hasText: 'Workflow request zero discount' })
      .getByRole('button', { name: workflow.viewPrice, exact: true })
      .click();
    await page.getByRole('button', { name: workflow.fillTemplate, exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Pricing mode', exact: true })).toHaveValue(
      'per_request',
    );
    await page.getByRole('button', { name: `Save model #${data.models[1]}`, exact: true }).click();
    await expect
      .poll(async () => (await read(context, state.admin_url, root)).pricing.mode)
      .toBe('per_request');
    const request = await read(context, state.admin_url, root);
    expect(request.session_headers).toEqual(managedHeaders);
    await expectManagedHeader();
    expect(request.token_reserve_credits).toBeNull();
    expect(request.discount).toEqual({ enabled: false, percent: 0, start_at: null, end_at: null });
    expect(request.pricing.long_context).toBeUndefined();
    expect(request.pricing.context_penalty).toBeUndefined();
    await page.getByRole('button', { name: workflow.openPriceReference, exact: true }).click();
    await page.getByRole('button', { name: workflow.maintainTemplates, exact: true }).click();
    await page.getByRole('button', { name: workflow.createTemplate, exact: true }).click();
    const templateEditor = page.locator('.nb-template-editor');
    await templateEditor
      .getByLabel(workflow.templateName, { exact: true })
      .fill('Workflow disposable template');
    await templateEditor
      .getByLabel(workflow.templateDescription, { exact: true })
      .fill('Browser complete price snapshot');
    await setControlChecked(
      templateEditor.getByRole('switch', { name: workflow.templateEnabled, exact: true }),
      false,
    );
    await templateEditor
      .getByLabel('Request user price', { exact: true })
      .fill(request.pricing.user_price);
    await templateEditor
      .getByLabel('Request donor reward', { exact: true })
      .fill(request.pricing.donor_reward);
    const made = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/admin/api/charity-price-templates',
    );
    await templateEditor
      .getByRole('button', { name: workflow.createTemplate, exact: true })
      .click();
    const madeResponse = await made;
    expect(madeResponse.status()).toBe(201);
    const template = await madeResponse.json();
    expect(template.enabled).toBe(false);
    expect(template.pricing).toEqual(request.pricing);
    await setControlChecked(
      templateEditor.getByRole('switch', { name: workflow.templateEnabled, exact: true }),
      true,
    );
    const priceLabels = adminEn.admin.charity;
    await templateEditor
      .getByLabel(priceLabels.pricingMode, { exact: true })
      .selectOption('per_token');
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: workflow.changePriceModeConfirm, exact: true })
      .click();
    for (const [field, userLabel, rewardLabel] of [
      [
        'uncached_input',
        priceLabels.uncached_user_price_milli,
        priceLabels.uncached_donor_reward_milli,
      ],
      [
        'cache_write_input',
        priceLabels.cache_write_user_price_milli,
        priceLabels.cache_write_donor_reward_milli,
      ],
      [
        'cache_read_input',
        priceLabels.cache_read_user_price_milli,
        priceLabels.cache_read_donor_reward_milli,
      ],
      ['output', priceLabels.output_user_price_milli, priceLabels.output_donor_reward_milli],
    ]) {
      await templateEditor
        .getByLabel(userLabel, { exact: true })
        .fill(referenceModel.pricing.user_prices[field]);
      await templateEditor
        .getByLabel(rewardLabel, { exact: true })
        .fill(referenceModel.pricing.donor_rewards[field]);
    }
    await templateEditor.locator('summary').filter({ hasText: operations.quotaReserve }).click();
    await templateEditor
      .getByLabel(operations.tokenReserveCredits, { exact: true })
      .fill(referenceModel.token_reserve_credits);
    await templateEditor
      .locator('summary')
      .filter({ hasText: operations.context.settings })
      .click();
    await setControlChecked(
      templateEditor.getByRole('switch', { name: operations.context.long, exact: true }),
      true,
    );
    await templateEditor
      .getByLabel(operations.context.longThreshold, { exact: true })
      .fill(referenceModel.pricing.long_context.input_threshold);
    for (const [field, label] of [
      ['uncached_input', priceLabels.uncached_user_price_milli],
      ['cache_write_input', priceLabels.cache_write_user_price_milli],
      ['cache_read_input', priceLabels.cache_read_user_price_milli],
      ['output', priceLabels.output_user_price_milli],
    ])
      await templateEditor
        .getByLabel(workflow.longPriceField.replace('{{field}}', label), { exact: true })
        .fill(referenceModel.pricing.long_context.user_prices[field]);
    await setControlChecked(
      templateEditor.getByRole('switch', { name: operations.context.penalty, exact: true }),
      true,
    );
    await templateEditor
      .getByLabel(operations.context.penaltyThreshold, { exact: true })
      .fill(referenceModel.pricing.context_penalty.input_threshold);
    await templateEditor
      .getByLabel(operations.context.fine, { exact: true })
      .fill(referenceModel.pricing.context_penalty.fine);
    await templateEditor
      .locator('summary')
      .filter({ has: page.getByText(common.common.recurringDiscount.fixedTitle, { exact: true }) })
      .click();
    await setControlChecked(
      templateEditor.getByRole('switch', { name: priceLabels.discountEnabled, exact: true }),
      true,
    );
    await templateEditor.getByLabel(priceLabels.discountPercent, { exact: true }).fill('80');

    const changed = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname.endsWith('/charity-price-templates/' + template.id),
    );
    await page
      .getByRole('button', { name: 'Save template “Workflow disposable template”', exact: true })
      .click();
    expect((await changed).ok()).toBe(true);
    const currentTemplate = await read(
      context,
      state.admin_url,
      '/admin/api/charity-price-templates/' + template.id,
    );
    for (const field of ['pricing', 'token_reserve_credits', 'discount', 'recurring_discount'])
      expect(currentTemplate[field]).toEqual(referenceModel[field]);
    expect(currentTemplate).toMatchObject({
      enabled: true,
      revision: '2',
      description: 'Browser complete price snapshot',
    });
    await page.getByRole('button', { name: workflow.deleteTemplate, exact: true }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: workflow.deleteTemplate, exact: true })
      .click();
    await expect
      .poll(async () =>
        (
          await context.request.get(
            state.admin_url + '/admin/api/charity-price-templates/' + template.id,
          )
        ).status(),
      )
      .toBe(404);
    const unchangedModel = await read(context, state.admin_url, root);
    expect(unchangedModel.server_now).toBeGreaterThanOrEqual(request.server_now);
    expect({ ...unchangedModel, server_now: request.server_now }).toEqual(request);
    await page.getByRole('button', { name: 'Return to model draft', exact: true }).click();
    await page.getByRole('button', { name: workflow.returnPriceDraft, exact: true }).click();
    await page.getByRole('button', { name: operations.returnToList, exact: true }).first().click();
    await page.getByRole('button', { name: workflow.newModel, exact: true }).click();
    await expect(provider).toHaveValue('');
    await expect(model).toHaveValue('');
    await expect(
      page.getByLabel(headerCopy.name.replace('{{n}}', '1'), { exact: true }),
    ).toHaveCount(0);
    expect((await read(context, state.admin_url, root)).session_headers).toEqual(managedHeaders);
    await model.fill('unsaved-workflow-draft');
    await page.getByRole('button', { name: operations.returnToList, exact: true }).first().click();
    const leave = page.getByRole('alertdialog');
    await expect(leave).toBeVisible();
    await leave.getByRole('button', { name: common.common.leave.stay, exact: true }).click();
    await expect(model).toHaveValue('unsaved-workflow-draft');
    await page.getByRole('button', { name: operations.returnToList, exact: true }).first().click();
    await leave.getByRole('button', { name: common.common.leave.confirm, exact: true }).click();
    await expect(page.getByRole('heading', { name: workflow.models, exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('owner current and ended defaults, mobile numbered controls, single and batched history restore', async ({
  browser,
}, info) => {
  const state = fixture(),
    data = state.management.workflow;
  const context = await session(browser, 'owner');
  try {
    const page = await context.newPage();
    await page.goto(state.user_url + '/charity?tab=donations');
    const panel = page.locator('.economy-owner-pages');
    await expect(panel.getByRole('tab', { name: history.current, exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(panel.getByText('Workflow ended donation', { exact: true })).toHaveCount(0);
    await panel.getByRole('tab', { name: history.history, exact: true }).click();
    const pager = panel.getByRole('navigation', { name: common.common.pagination }).first();
    await expect(pager).toContainText('167');
    await expect(pager.getByLabel(pages.size)).toBeVisible();
    await visuals(page, info, 'workflow-owner-history', async () => {
      await pager.scrollIntoViewIfNeeded();
      await expect(pager.getByLabel(pages.size)).toBeVisible();
      await expect(pager.getByLabel(pages.jump)).toBeVisible();
    });
    await pager.getByLabel(pages.size).selectOption('10');
    await expect(pager.getByLabel(pages.size)).toHaveValue('10');
    await pager.getByLabel(pages.jump).fill('2');
    await pager.getByLabel(pages.jump).press('Enter');
    await expect(page).toHaveURL(/donations_page=2/);
    await expect(pager.locator('[aria-current="page"]')).toHaveText('2');
    const card = panel.locator('.economy-donation-summary').first();
    await card.getByRole('button', { name: history.hideOne, exact: true }).click();
    await panel.getByRole('tab', { name: history.hidden, exact: true }).click();
    await expect(panel.locator('.economy-donation-summary')).toHaveCount(1);
    await panel.getByRole('button', { name: history.restoreOne, exact: true }).click();
    await expect(panel.locator('.economy-donation-summary')).toHaveCount(0);
    await panel.getByRole('tab', { name: history.history, exact: true }).click();
    await panel.getByRole('button', { name: history.hideAll, exact: true }).click();
    await expect(panel.getByText(/Hide.*167 changed.*170 checked.*Complete/)).toBeVisible();
    const hidden = await read(
      context,
      state.user_url,
      '/api/donations?view=hidden&page=1&page_size=100',
    );
    expect(hidden.pagination.total_items).toBe('167');
    expect(
      (await read(context, state.user_url, '/api/donations?view=current&page=1&page_size=20'))
        .pagination.total_items,
    ).toBe('3');
    await panel.getByRole('tab', { name: history.hidden, exact: true }).click();
    await panel.getByRole('button', { name: history.restoreAll, exact: true }).click();
    await expect
      .poll(
        async () =>
          (await read(context, state.user_url, '/api/donations?view=hidden&page=1&page_size=20'))
            .pagination.total_items,
      )
      .toBe('0');
    await page.goto(
      state.user_url +
        `/charity?tab=donations&donation_view=history&donation_expanded=${data.ended_donation_id}`,
    );
    await expect(page).toHaveURL(new RegExp(`/charity/donations/${data.ended_donation_id}$`));
    const ended = await read(context, state.user_url, `/api/donations/${data.ended_donation_id}`);
    const mask = ended.keys[0].display_head + '…' + ended.keys[0].display_tail;
    const keyPanel = page.locator('.economy-owner-keys');
    await expect(
      keyPanel.getByRole('tab', { name: history.keys.ended, exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    await expect(keyPanel.getByText(mask, { exact: true }).first()).toBeVisible();
    const keyPager = keyPanel.getByRole('navigation', { name: common.common.pagination });
    await expect(keyPager.getByLabel(pages.size)).toBeVisible();
    await expect(keyPager.getByLabel(pages.jump)).toBeVisible();
    await keyPager.getByLabel(pages.size).selectOption('10');
    await expect(keyPager.getByLabel(pages.size)).toHaveValue('10');
    await keyPager.getByLabel(pages.jump).fill('2');
    await keyPager.getByLabel(pages.jump).press('Enter');
    await expect(page).toHaveURL(/donation_keys_page=2/);
    await expect(keyPager.locator('[aria-current="page"]')).toHaveText('2');
    await visuals(page, info, 'workflow-owner-detail', () => keyPager.scrollIntoViewIfNeeded());
  } finally {
    await context.close();
  }
});

test('level 5 with full donation scope handles four custom-source keys and edits shared limits; level 6 applies templates', async ({
  browser,
}) => {
  const state = fixture(),
    data = state.management.workflow;
  const context = await session(browser, 5);
  const policyAdmin = await session(browser, 'admin');
  const policyPath = `/admin/api/users/${state.users.find((user) => user.level === 5)!.id}/steward-permissions`;
  const originalPolicy = await read(policyAdmin, state.admin_url, policyPath);
  try {
    expect(originalPolicy.donation_scope).toBe('standard');
    const outsideScope = await context.request.get(
      state.user_url + '/api/steward/donations/' + data.processing_donation_id,
    );
    expect(outsideScope.status()).toBe(404);
    expect((await outsideScope.json()).error.code).toBe('not_found');
    const granted = await policyAdmin.request.put(state.admin_url + policyPath, {
      headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
      data: {
        expected_revision: originalPolicy.revision,
        donation_scope: 'full',
        permissions: originalPolicy.permissions,
        limits: originalPolicy.limits,
      },
    });
    expect(granted.ok()).toBe(true);
    expect((await granted.json()).donation_scope).toBe('full');
    const page = await context.newPage();
    const snapshot = (key: ManagedDonationKey) => ({
      id: key.id,
      charity_state: key.charity_state,
      physical_enabled: key.physical_enabled,
      streak: key.streak,
      limits: key.limits,
      usage: key.usage,
      token_reserve: key.token_reserve,
      input_token_reserve: key.input_token_reserve,
      output_token_reserve: key.output_token_reserve,
      binding_count: key.binding_count,
    });
    let memberSnapshot: ReturnType<typeof snapshot>[] = [];
    const reviewContext = await session(browser, 'admin');
    try {
      const donationPath = '/admin/api/donations/' + data.processing_donation_id;
      const original = await read(reviewContext, state.admin_url, donationPath);
      expect(original.status).toBe('approved');
      expect(original.keys).toHaveLength(4);
      expect(original.use_summary.approved).toBe('0');
      const members = original.keys as ManagedDonationKey[];
      memberSnapshot = members.map(snapshot);
      for (const key of members) {
        expect(key.charity_state).toBe('disabled');
        expect(key.physical_enabled).toBe(true);
        expect(key.streak.failure_disabled).toBe(false);
        expect(key.binding_count).toBe('0');
      }
      const pending = (
        await read(
          context,
          state.user_url,
          '/api/steward/donations/' + data.processing_donation_id + '/uses?page=1&page_size=20',
        )
      ).data as DonationUse[];
      const chats = pending.filter((row) => row.native_service === 'chat_completions');
      expect(pending).toHaveLength(12);
      for (const row of pending) {
        expect(row.pending).not.toBeNull();
        expect(row.capabilities.can_review).toBe(true);
      }
      expect(chats).toHaveLength(4);
      expect(chats.map((row) => row.donation_key_id).sort()).toEqual(
        members.map((row) => row.id).sort(),
      );
      await page.goto(
        state.user_url +
          `/steward?tab=charity&charity_section=donations&donation_id=${data.processing_donation_id}`,
      );
      const materials = await openUseFold(page);
      await expect(materials.getByRole('checkbox')).toHaveCount(0);
      for (const row of chats) {
        expect(row.pending).not.toBeNull();
        expect(row.capabilities.can_review).toBe(true);
        const material = row.pending!;
        await expect(
          materials.locator('strong.nb-mono').filter({
            hasText: material.display_head + '…' + material.display_tail,
          }),
        ).toHaveCount(1);
      }
      await page
        .getByLabel(connections.reviewReason, { exact: true })
        .fill('Synthetic paused member service approval');
      const approval = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname ===
            '/api/steward/donations/' + data.processing_donation_id + '/pending-review',
      );
      await submitPendingReview(page, connections.approveAllUses);
      const response = await approval;
      expect(response.status()).toBe(200);
      expect(response.request().headers()['idempotency-key']).toBeTruthy();
      expect(response.request().postDataJSON()).toEqual({
        expected_revision: original.revision,
        decision: 'approve',
        reason: 'Synthetic paused member service approval',
        uses: pending.map((row) => ({
          use_id: row.id,
          expected_revision: row.revision,
          expected_review_revision: row.pending!.expected_review_revision,
        })),
      });
      expect(await response.json()).toMatchObject({
        id: data.processing_donation_id,
        status: 'approved',
        use_summary: { pending: '0', approved: '12' },
      });
      const prepared = await read(reviewContext, state.admin_url, donationPath);
      expect(prepared.status).toBe(original.status);
      expect(prepared.use_summary.approved).toBe('12');
      expect(prepared.keys.map(snapshot)).toEqual(members.map(snapshot));
    } finally {
      await reviewContext.close();
    }
    await page.goto(
      state.user_url +
        `/steward?tab=charity&charity_section=donations&donation_id=${data.processing_donation_id}`,
    );
    await expect(
      page.getByRole('heading', { name: common.common.donationReview.title, exact: true }),
    ).toBeVisible();
    const handling = page.getByRole('region', {
      name: common.common.donationHandling.title,
      exact: true,
    });
    const processed = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname ===
          `/api/steward/donations/${data.processing_donation_id}/handling/processed`,
    );
    await handling
      .getByRole('button', { name: common.common.donationHandling.process, exact: true })
      .click();
    const processResponse = await processed;
    expect(processResponse.status()).toBe(200);
    expect(await processResponse.json()).toMatchObject({
      donation_id: data.processing_donation_id,
      handling: { state: 'processed' },
    });
    const admin = await session(browser, 'admin');
    try {
      await expect
        .poll(
          async () =>
            (
              await read(
                admin,
                state.admin_url,
                '/admin/api/donations/' + data.processing_donation_id,
              )
            ).handling.state,
        )
        .toBe('processed');
      const handled = await read(
        admin,
        state.admin_url,
        '/admin/api/donations/' + data.processing_donation_id,
      );
      expect(handled.keys).toHaveLength(4);
      expect(handled.keys.map(snapshot)).toEqual(memberSnapshot);

      const history = await admin.newPage();
      const search = new URLSearchParams({
        mh_view: 'operations',
        mh_domain: 'donations',
        mh_action: 'handling.processed',
        mh_target_kind: 'donations',
        mh_target_id: data.processing_donation_id,
      });
      await history.goto(state.admin_url + '/management-operations?' + search);
      await history.getByRole('button', { name: /^Details · [0-9]+$/ }).click();
      const target = history.locator(
        `a[href="/charity?charity_section=donations&donation_id=${data.processing_donation_id}"]`,
      );
      await expect(target).toBeVisible();
      const from = history.url();
      const opened = history.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
          '/admin/api/donations/' + data.processing_donation_id,
      );
      await target.click();
      expect((await opened).status()).toBe(200);
      await expect(
        history.getByRole('heading', { name: common.common.donationReview.title, exact: true }),
      ).toBeVisible();
      await history.goBack();
      await expect(history).toHaveURL(from);
      await expect(target).toBeVisible();
    } finally {
      await admin.close();
    }
    await page.goto(
      state.user_url +
        `/steward?tab=charity&charity_section=models&charity_model=${data.models[0]}`,
    );
    await expect(page.getByRole('button', { name: workflow.newModel, exact: true })).toHaveCount(0);
    await page.getByRole('tab', { name: 'Model settings & pricing', exact: true }).click();
    await expect(
      page.getByRole('button', { name: workflow.openPriceReference, exact: true }),
    ).toBeVisible();
    const denied = await context.request.get(
      state.user_url + '/api/steward/charity-price-templates?page=1&page_size=20',
    );
    expect(denied.status()).toBe(403);
    await page.getByRole('tab', { name: 'Connection pool & routing', exact: true }).click();
    const sourceState = page.getByRole('combobox', { name: workflow.keyState, exact: true }).last();
    await expect(sourceState).toHaveValue('all');
    await sourceState.selectOption('disabled');
    const browserSource = page
      .locator('.charity-source-browser__source-button')
      .filter({ has: page.getByText('Mainstream channel: Browser service', { exact: true }) });
    const sourceKeysRead = (keyState: string, keyID?: string) =>
      page.waitForResponse(async (response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === 'GET' &&
          /^\/api\/steward\/donation-sources\/[^/]+\/keys$/.test(url.pathname) &&
          url.searchParams.get('key_state') === keyState &&
          url.searchParams.get('charity_model_id') === data.models[0] &&
          (!keyID ||
            ((await response.json()).data as { key_id: string }[]).some(
              (row) => row.key_id === keyID,
            ))
        );
      });
    const disabledRead = sourceKeysRead('disabled');
    await browserSource.click();
    const disabledResponse = await disabledRead;
    expect(disabledResponse.status()).toBe(200);
    const pausedID = state.management.automatic_backoff_key_ids[1];
    const paused = (
      (await disabledResponse.json()).data as { key_id: string; donation_id: string }[]
    ).find((row) => row.key_id === pausedID)!;
    expect(paused).toMatchObject({
      key_id: pausedID,
      charity_state: 'disabled',
      can_manage: true,
      physical_enabled: true,
      endpoint_key_id: null,
      streak: { failure_disabled: false },
    });
    const sourceKeys = page.locator('.charity-source-browser');
    const pendingDonation = await read(
      context,
      state.user_url,
      '/api/steward/donations/' + state.management.pending_donation_id,
    );
    const pendingKeyID = pendingDonation.keys[0].id;
    expect(pendingDonation.keys[0].charity_state).toBe('pending');
    await expect(
      sourceKeys.getByRole('button', {
        name: `Manage donated key #${state.management.automatic_backoff_key_ids[1]}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      sourceKeys.getByRole('button', { name: `Manage donated key #${pendingKeyID}`, exact: true }),
    ).toHaveCount(0);
    const backToSources = sourceKeys
      .getByRole('region', { name: operations.sourceBrowser.sourceKeys, exact: true })
      .getByRole('button', { name: operations.sourceBrowser.backToSources, exact: true });
    const pendingSource = pendingDonation.keys[0].safe_source;
    await backToSources.click();
    await expect(browserSource).toBeVisible();
    await sourceState.selectOption('pending');
    const pendingSourceButton = page.locator('.charity-source-browser__source-button').filter({
      has: page.getByText(
        pendingSource.kind === 'mainstream'
          ? operations.sourceBrowser.mainstreamSource.replace('{{name}}', pendingSource.name)
          : operations.sourceBrowser.customSource.replace('{{baseUrl}}', pendingSource.base_url),
        { exact: true },
      ),
    });
    const pendingRead = sourceKeysRead('pending', pendingKeyID);
    await pendingSourceButton.click();
    const pendingResponse = await pendingRead;
    expect(pendingResponse.status()).toBe(200);
    expect((await pendingResponse.json()).data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key_id: pendingKeyID,
          donation_id: pendingDonation.id,
          charity_state: 'pending',
          can_manage: false,
          endpoint_key_id: null,
        }),
      ]),
    );
    await expect(browserSource).toHaveCount(1);
    await expect(
      sourceKeys.getByRole('button', { name: `Manage donated key #${pendingKeyID}`, exact: true }),
    ).toBeVisible();
    await expect(
      sourceKeys.getByRole('button', { name: `Manage donated key #${pausedID}`, exact: true }),
    ).toHaveCount(0);
    await backToSources.click();
    await expect(pendingSourceButton).toBeVisible();
    await sourceState.selectOption('disabled');
    await browserSource.click();
    await sourceKeys
      .getByRole('button', { name: `Manage donated key #${pausedID}`, exact: true })
      .click();
    const concurrency = page.getByLabel(common.common.keyLimits.concurrency, { exact: true });
    const rpm = page.getByLabel(common.common.keyLimits.rpm, { exact: true });
    await concurrency.fill('-1');
    await expect(
      page.getByRole('button', { name: common.common.keyLimits.save, exact: true }),
    ).toBeDisabled();
    await concurrency.fill('3');
    await rpm.fill('77');
    await page
      .getByLabel(common.common.keyLimits.concurrencyOverflow, { exact: true })
      .selectOption('queue');
    await page
      .getByLabel(common.common.keyLimits.concurrencyQueueLimit, { exact: true })
      .fill('13');
    const keyPath = `/api/steward/donations/${paused.donation_id}/keys/${pausedID}`;
    const scopePath = `${keyPath}?charity_model_id=${data.models[0]}`;
    const unscoped = await context.request.get(state.user_url + keyPath);
    expect(unscoped.status()).toBe(200);
    expect(await unscoped.json()).toMatchObject({
      key_id: pausedID,
      donation_id: paused.donation_id,
      can_manage: true,
      endpoint_key_id: null,
    });
    const before = await read(context, state.user_url, scopePath);
    expect(before).toMatchObject({
      key_id: pausedID,
      donation_id: paused.donation_id,
      charity_state: 'disabled',
      can_manage: true,
      physical_enabled: true,
      endpoint_key_id: null,
      streak: { failure_disabled: false },
    });
    let firstKey = '';
    let firstBody: unknown;
    let interrupted = false;
    await page.route(
      (url) => url.pathname === scopePath.split('?')[0],
      async (route) => {
        if (route.request().method() !== 'PATCH' || interrupted) return route.continue();
        interrupted = true;
        firstKey = route.request().headers()['idempotency-key'];
        firstBody = route.request().postDataJSON();
        expect(firstBody).toEqual({
          expected_revision: before.donation_revision,
          expected_key_limits_revision: before.key_limits_revision,
          max_concurrency: 3,
          max_rpm: 77,
          concurrency_overflow: 'queue',
          concurrency_queue_limit: 13,
        });
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        await route.abort('connectionfailed');
      },
    );
    await page.getByRole('button', { name: common.common.keyLimits.save, exact: true }).click();
    const retry = page.getByRole('button', {
      name: common.common.donationReview.retrySame,
      exact: true,
    });
    await expect(retry).toBeVisible();
    await expect(concurrency).toHaveValue('3');
    const retried = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname === scopePath.split('?')[0],
    );
    await retry.click();
    const response = await retried;
    expect(response.ok()).toBe(true);
    expect(response.request().headers()['idempotency-key']).toBe(firstKey);
    expect(response.request().postDataJSON()).toEqual(firstBody);
    expect(new URL(response.url()).searchParams.get('charity_model_id')).toBe(data.models[0]);
    const saved = await read(context, state.user_url, scopePath);
    expect(saved.max_concurrency).toBe(3);
    expect(saved.max_rpm).toBe(77);
    expect(saved.concurrency_overflow).toBe('queue');
    expect(saved.concurrency_queue_limit).toBe(13);
    expect(saved.key_limits_revision).not.toBe(before.key_limits_revision);
    expect(saved).toMatchObject({
      id: before.id,
      key_id: pausedID,
      donation_id: before.donation_id,
      charity_state: 'disabled',
      physical_enabled: before.physical_enabled,
      can_manage: true,
      limits: before.limits,
      usage: before.usage,
      token_reserve: before.token_reserve,
      input_token_reserve: before.input_token_reserve,
      output_token_reserve: before.output_token_reserve,
      streak: before.streak,
      expires_at: before.expires_at,
      authorized_expires_at: before.authorized_expires_at,
      rate_limited_until: before.rate_limited_until,
      safe_note: before.safe_note,
      binding_count: before.binding_count,
    });
  } finally {
    try {
      const currentPolicy = await read(policyAdmin, state.admin_url, policyPath);
      const restored = await policyAdmin.request.put(state.admin_url + policyPath, {
        headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
        data: {
          expected_revision: currentPolicy.revision,
          donation_scope: originalPolicy.donation_scope,
          permissions: originalPolicy.permissions,
          limits: originalPolicy.limits,
        },
      });
      expect.soft(restored.ok(), `Restore donation scope: HTTP ${restored.status()}`).toBe(true);
    } finally {
      await Promise.all([context.close(), policyAdmin.close()]);
    }
  }
  const six = await session(browser, 6);
  try {
    const page = await six.newPage();
    await page.goto(
      state.user_url +
        `/steward?tab=charity&charity_section=models&charity_model=${data.models[2]}`,
    );
    await page.getByRole('tab', { name: 'Model settings & pricing', exact: true }).click();
    await page.getByRole('button', { name: workflow.openPriceReference, exact: true }).click();
    await page
      .locator('summary')
      .filter({ has: page.getByText(workflow.templates, { exact: true }) })
      .click();
    await page
      .getByRole('row')
      .filter({ hasText: 'Workflow token complete' })
      .getByRole('button', { name: workflow.viewPrice, exact: true })
      .click();
    await expect(
      page
        .locator('summary')
        .filter({ has: page.getByText(workflow.maintainTemplates, { exact: true }) }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: workflow.fillTemplate, exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Pricing mode', exact: true })).toHaveValue(
      'per_token',
    );
  } finally {
    await six.close();
  }
});

test('a steward retries the original note after read access changes and reads the current note separately', async ({
  browser,
}) => {
  const state = fixture();
  const data = state.management.workflow;
  const { donation_id, donation_key_id } = data.shortcut_attempt_targets[0]!;
  const steward = await session(browser, 5);
  const admin = await session(browser, 'admin');
  const path = `/donations/${donation_id}/keys/${donation_key_id}`;
  const keyPath = '/api/steward' + path;
  const scopePath = keyPath + '?charity_model_id=' + data.shortcut_model_id;
  const policyPath = `/admin/api/users/${state.users.find((u) => u.level === 5)!.id}/steward-permissions`;
  const policy = await read(admin, state.admin_url, policyPath);
  const before = await read(steward, state.user_url, scopePath);
  const firstNote = 'Reviewed by the steward';
  const laterNote = 'Updated by the administrator';
  const setReadAccess = async (allowed: boolean) => {
    const current = await read(admin, state.admin_url, policyPath);
    const saved = await admin.request.put(state.admin_url + policyPath, {
      headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
      data: {
        expected_revision: current.revision,
        donation_scope: current.donation_scope,
        permissions: { ...current.permissions, 'donations.read_all': allowed },
        limits: current.limits,
      },
    });
    expect(saved.status()).toBe(200);
  };
  const adminNote = async (note: string) => {
    const current = await read(admin, state.admin_url, '/admin/api/donations/' + donation_id);
    const saved = await admin.request.patch(state.admin_url + '/admin/api' + path, {
      headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
      data: { expected_revision: current.revision, safe_note: note },
    });
    expect(saved.status()).toBe(200);
  };
  let release!: () => void;
  const pendingRead = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    expect(policy.permissions['donations.read_all']).toBe(false);
    expect(before.can_manage).toBe(true);
    const page = await steward.newPage();
    const writes: { key: string; body: string | null }[] = [];
    await page.route(
      (url) => url.pathname === keyPath,
      async (route) => {
        const request = route.request();
        if (request.method() === 'PATCH') {
          writes.push({ key: request.headers()['idempotency-key']!, body: request.postData() });
          if (writes.length === 1) {
            const committed = await route.fetch();
            expect(committed.status()).toBe(200);
            expect(await committed.json()).toMatchObject({ key: { safe_note: firstNote } });
            return route.abort('connectionfailed');
          }
        } else if (request.method() === 'GET' && writes.length === 2) {
          await pendingRead;
        }
        return route.continue();
      },
    );
    const query = new URLSearchParams({
      tab: 'charity',
      charity_section: 'models',
      charity_model: data.shortcut_model_id,
      managed_donation: donation_id,
      managed_key: donation_key_id,
    });
    await page.goto(state.user_url + '/steward?' + query);
    await page.getByLabel(operations.safeNote, { exact: true }).fill(firstNote);
    await page.getByRole('button', { name: 'Save key limits', exact: true }).click();
    const retry = page.getByRole('button', { name: operations.retrySavedModel, exact: true });
    await expect(retry).toBeVisible();

    await adminNote(laterNote);
    await setReadAccess(true);
    const samePath = (url: string) => new URL(url).pathname === keyPath;
    const replay = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && samePath(r.url()),
    );
    const detail = page.waitForResponse((r) => r.request().method() === 'GET' && samePath(r.url()));
    await retry.click();
    const response = await replay;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      receipt_kind: 'key_management_result',
      donation_id,
      key_id: donation_key_id,
      result: { safe_note: firstNote },
    });
    expect(writes).toHaveLength(2);
    expect(writes[0]!.key).toBeTruthy();
    expect(JSON.parse(writes[0]!.body!)).toMatchObject({
      expected_revision: before.donation_revision,
      safe_note: firstNote,
    });
    expect(writes[1]).toEqual(writes[0]);
    const receipt = page.getByRole('table', { name: operations.keyReceipt.title });
    await expect(receipt.getByRole('cell', { name: firstNote, exact: true })).toBeVisible();
    await expect(
      receipt.getByRole('columnheader', { name: operations.keyReceipt.current }),
    ).toHaveCount(0);
    release();
    const current = await detail;
    expect(current.status()).toBe(200);
    expect(await current.json()).toMatchObject({ key_id: donation_key_id, safe_note: laterNote });
    const row = receipt.getByRole('row').filter({ hasText: operations.safeNote });
    await expect(row.getByRole('cell')).toHaveText([operations.safeNote, firstNote, laterNote]);
  } finally {
    release();
    try {
      await setReadAccess(policy.permissions['donations.read_all']);
      await adminNote(before.safe_note);
    } finally {
      await Promise.all([steward.close(), admin.close()]);
    }
  }
});

test('complete headers stay lazy, preserve duplicates and physical responses, and apply level 5 IPv4 redaction', async ({
  browser,
}, info) => {
  const state = fixture(),
    id = state.management.workflow.header_request_id;
  for (const role of ['admin', 5] as const) {
    const context = await session(browser, role);
    try {
      const origin = role === 'admin' ? state.admin_url : state.user_url;
      const page = await context.newPage();
      const reads: string[] = [];
      page.on('request', (request) => {
        if (/\/headers$/.test(new URL(request.url()).pathname)) reads.push(request.url());
      });
      await page.goto(
        origin + (role === 'admin' ? '/logs?request_id=' : '/steward?tab=logs&request_id=') + id,
      );
      const detail = page.locator('.nb-sheet:has(.log-detail-content)');
      await expect(detail).toBeVisible();
      const requestToggle = detail
        .locator('summary')
        .filter({ hasText: common.common.headers.request });
      await expect(requestToggle.locator('..')).not.toHaveAttribute('open');
      expect(reads).toHaveLength(0);
      await requestToggle.focus();
      await page.keyboard.press('Enter');
      const requestHeaders = detail.getByRole('region', {
        name: common.common.headers.request,
        exact: true,
      });
      await expect(requestHeaders).toContainText('WorkflowBrowser/1.0');
      await expect(requestHeaders).toContainText('[redacted]');
      if (role === 5) {
        await expect(requestHeaders).not.toContainText('198.51.100.71');
        await expect(requestHeaders).toContainText(common.common.headers.ipv4);
      } else {
        await expect(requestHeaders).toContainText('198.51.100.71');
        await expect(requestHeaders).toContainText('198.51.100.72');
      }
      await expect(
        detail
          .locator('summary')
          .filter({ hasText: common.common.operations.logs.attempts })
          .locator('..'),
      ).toHaveAttribute('open', '');
      await detail.locator('summary').filter({ hasText: common.common.headers.response }).click();
      const responses = detail.getByRole('region', {
        name: common.common.headers.response,
        exact: true,
      });
      await expect(
        responses.getByRole('heading', { name: 'Response 1', exact: true }),
      ).toBeVisible();
      await expect(
        responses.getByRole('heading', { name: 'Response 2', exact: true }),
      ).toBeVisible();
      await expect(responses).not.toContainText('synthetic-response-credential');
      if (role === 'admin') {
        await expect(responses.getByText('198.51.100.91', { exact: true })).toHaveCount(2);
        await visuals(page, info, 'workflow-log-headers', () => responses.scrollIntoViewIfNeeded());
      } else {
        await expect(responses).not.toContainText('198.51.100.91');
        await expect(detail).toContainText('127.0.0.1');
      }
      expect(reads).toHaveLength(2);
    } finally {
      await context.close();
    }
  }
});

test('level 5 reviews independent pending sources, retains receipts after refresh failure and checks a lost reply without resubmitting', async ({
  browser,
}, info) => {
  const state = fixture();
  const owner = await session(browser, 'owner');
  const steward = await session(browser, 5);
  const admin = await session(browser, 'admin');
  const write = async (context: BrowserContext, origin: string, path: string, data: unknown) => {
    const response = await context.request.post(origin + path, {
      headers: { Origin: origin, 'Idempotency-Key': randomUUID() },
      data,
    });
    expect(response.ok(), path + ': ' + response.status()).toBe(true);
    return response.json();
  };
  try {
    for (const decision of ['approve', 'reject'] as const) {
      const endpoint = await write(owner, state.user_url, '/api/endpoints', {
        source: 'custom',
        connector_type: 'openai-compatible',
        native_services: ['chat_completions'],
        base_url: `https://pending-${decision}.example.test/v1`,
        note: 'Synthetic pending review',
        enabled: true,
      });
      const key = await write(owner, state.user_url, `/api/endpoints/${endpoint.id}/keys`, {
        secret: `synthetic-pending-browser-${decision}`,
        note: 'Synthetic review key',
        enabled: true,
        force_store_false: false,
        ownership_confirmed: true,
        native_services: ['chat_completions'],
      });
      const donation = await write(owner, state.user_url, '/api/donations', {
        description: `Independent pending ${decision}`,
        ownership_authorized: true,
        discord_public_thanks: false,
        keys: [
          { endpoint_key_id: key.id, native_services: ['chat_completions'], expires_at: null },
        ],
      });
      expect(donation.status).toBe('pending');
      const initialUses = (
        await read(
          admin,
          state.admin_url,
          `/admin/api/donations/${donation.id}/uses?page=1&page_size=100&state=pending`,
        )
      ).data as DonationUse[];
      expect(initialUses).toHaveLength(1);
      expect(initialUses[0]!.pending).not.toBeNull();
      const initialApproval = await write(
        admin,
        state.admin_url,
        `/admin/api/donations/${donation.id}/pending-review`,
        {
          expected_revision: donation.revision,
          decision: 'approve',
          reason: 'Synthetic initial approval',
          uses: initialUses.map((row) => ({
            use_id: row.id,
            expected_revision: row.revision,
            expected_review_revision: row.pending!.expected_review_revision,
          })),
        },
      );
      expect(initialApproval.id).toBe(donation.id);
      expect(initialApproval.status).toBe('approved');
      const catalogPath = `/admin/api/donations/${donation.id}/keys/${donation.keys[0].id}/models`;
      const catalog = await read(admin, state.admin_url, catalogPath + '?page=1&page_size=20');
      await write(admin, state.admin_url, catalogPath + '/manual', {
        expected_manual_catalog_revision: catalog.manual_catalog_revision,
        entries: ['synthetic-scope-model'],
      });
      const scopedModel = await write(admin, state.admin_url, '/admin/api/charity-models', {
        provider: 'synthetic',
        model: 'scope-' + randomUUID().slice(0, 8),
        enabled: true,
        is_mainstream: true,
        flatten_tool_calls: false,
        model_types: ['chat_completions'],
        pricing: { mode: 'per_request', user_price: '0', donor_reward: '0' },
        discount: { enabled: false, percent: 100, start_at: null, end_at: null },
      });
      const bindingPath = `/admin/api/charity-models/${scopedModel.id}/bindings`;
      const binding = await read(admin, state.admin_url, bindingPath);
      await write(admin, state.admin_url, bindingPath + '/batch-receipt', {
        expected_binding_revision: binding.binding_revision,
        selections: [
          {
            targets: [
              {
                donation_key_id: donation.keys[0].id,
                upstream_model_id: 'synthetic-scope-model',
                native_services: ['chat_completions'],
              },
            ],
          },
        ],
      });
      const currentCredential = await read(
        owner,
        state.user_url,
        `/api/credentials/${key.credential_id}`,
      );
      await write(owner, state.user_url, `/api/credentials/${key.credential_id}/versions`, {
        expected_revision: currentCredential.revision,
        secret: 'synthetic-pending-replacement-' + decision,
        ownership_confirmed: true,
      });
      const pendingDonation = await read(
        admin,
        state.admin_url,
        `/admin/api/donations/${donation.id}`,
      );

      const projected = (
        await read(
          steward,
          state.user_url,
          `/api/steward/donations/${donation.id}/uses?page=1&page_size=20`,
        )
      ).data as DonationUse[];
      expect(projected).toHaveLength(1);
      const pending = projected[0]!;
      expect(pending.native_service).toBe('chat_completions');
      expect(pending.endpoint_key_id).toBeNull();
      expect(pending.capabilities.can_review).toBe(true);
      expect(pending.capabilities.can_manage).toBe(true);
      expect(pending.pending).not.toBeNull();
      const expectedBody = {
        expected_revision: pendingDonation.revision,
        decision,
        reason: 'Synthetic independent pending review',
        uses: [
          {
            use_id: pending.id,
            expected_revision: pending.revision,
            expected_review_revision: pending.pending!.expected_review_revision,
          },
        ],
      };
      const page = await steward.newPage();
      let committed = false,
        failList = false,
        interrupted = false,
        writes = 0;
      let committedUse: DonationUse | undefined;
      const identities: string[] = [];
      const bodies: unknown[] = [];
      const reviewPath = `/api/steward/donations/${donation.id}/pending-review`;
      const checks: string[] = [];
      const detailStatuses: number[] = [];
      page.on('response', (response) => {
        const request = response.request();
        if (
          committed &&
          request.method() === 'GET' &&
          new URL(request.url()).pathname === `/api/steward/donations/${donation.id}`
        )
          detailStatuses.push(response.status());
      });
      await page.route(state.user_url + '/api/steward/donations**', async (route) => {
        const request = route.request(),
          url = new URL(request.url());
        if (url.pathname === reviewPath + '/status') {
          expect(request.method()).toBe('POST');
          expect(interrupted).toBe(true);
          expect(request.headers()['idempotency-key']).toBe(identities[0]);
          expect(request.postDataJSON()).toEqual(bodies[0]);
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          checks.push((await response.json()).status);
          await route.fulfill({ response });
          return;
        }
        if (request.method() === 'POST' && url.pathname === reviewPath) {
          writes++;
          identities.push(request.headers()['idempotency-key']);
          bodies.push(request.postDataJSON());
          expect(request.postDataJSON()).toEqual(expectedBody);
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          const receipt = await response.json();
          expect(receipt.id).toBe(donation.id);
          expect(receipt.status).toBe('approved');
          if (!committed) {
            committedUse = (
              await read(
                admin,
                state.admin_url,
                `/admin/api/donations/${donation.id}/uses?page=1&page_size=20`,
              )
            ).data[0] as DonationUse;
            committed = true;
          }
          if (decision === 'reject' && !interrupted) {
            interrupted = true;
            await route.abort('connectionfailed');
            return;
          }
          failList = decision === 'approve';
          await route.fulfill({ response });
          return;
        }
        if (request.method() === 'GET' && url.pathname === '/api/steward/donations' && failList) {
          await route.fulfill({
            status: 503,
            json: { error: { code: 'temporary_failure', message: 'Synthetic refresh failure' } },
          });
          return;
        }
        await route.continue();
      });
      await page.goto(
        state.user_url +
          `/steward?tab=charity&charity_section=donations&donation_id=${donation.id}`,
      );
      await expect(
        page.getByRole('tab', { name: en.user.steward.donationsTitle, exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('tab', { name: workflow.templates, exact: true })).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: common.common.donationReview.forceTitle, exact: true }),
      ).toHaveCount(0);
      await openUseFold(page);
      await page
        .getByLabel(connections.reviewReason, { exact: true })
        .fill('Synthetic independent pending review');
      if (decision === 'approve') {
        await visuals(page, info, 'pending-review', () =>
          page.getByLabel(connections.reviewReason, { exact: true }).scrollIntoViewIfNeeded(),
        );
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      await submitPendingReview(
        page,
        decision === 'approve' ? connections.approveAllUses : connections.rejectAllUses,
      );
      const savedText = connections.reviewSaved;
      if (decision === 'reject') {
        await expect.poll(() => checks).toEqual(['applied']);
        expect(interrupted).toBe(true);
        expect(identities).toHaveLength(1);
        expect(identities[0]).toBeTruthy();
      } else {
        await expect(page.getByText(savedText, { exact: true }).first()).toBeVisible();
        const refreshError = page
          .getByRole('alert')
          .filter({ hasText: 'Synthetic refresh failure' });
        await expect(refreshError).toBeVisible();
        failList = false;
        const refreshed = page.waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname === '/api/steward/donations' &&
            response.status() === 200,
        );
        await refreshError.getByRole('button', { name: common.common.retry, exact: true }).click();
        expect((await refreshed).status()).toBe(200);
      }

      await expect(page.getByText(savedText, { exact: true }).first()).toBeVisible();
      const result = page.locator('.donation-review-results').filter({ hasText: savedText });
      await expect(result).not.toContainText(common.common.modelTypes.chat_completions);
      await expect(result).toContainText(
        pending.pending!.display_head + '…' + pending.pending!.display_tail,
      );
      await expect(
        page.getByRole('button', { name: connections.configureReviewedUse, exact: true }),
      ).toHaveCount(decision === 'approve' ? 1 : 0);

      await expect(
        page.getByRole('button', {
          name: decision === 'approve' ? connections.approveAllUses : connections.rejectAllUses,
          exact: true,
        }),
      ).toHaveCount(0);
      expect(detailStatuses.every((status) => status === 200)).toBe(true);
      expect(writes).toBe(1);
      expect(checks).toEqual(decision === 'approve' ? [] : ['applied']);
      const current = await read(admin, state.admin_url, `/admin/api/donations/${donation.id}`);
      expect(current.status).toBe('approved');
      expect(current.first_approval_origin).toBe('manual');
      expect(current.use_summary.pending).toBe('0');
      const finalUses = (
        await read(
          admin,
          state.admin_url,
          `/admin/api/donations/${donation.id}/uses?page=1&page_size=20`,
        )
      ).data as DonationUse[];
      expect(finalUses).toHaveLength(1);
      const finalUse = finalUses[0]!;
      expect(finalUse.id).toBe(pending.id);
      expect(finalUse.revision).toBe(committedUse!.revision);
      expect(finalUse.pending).toBeNull();
      const finalVersion = decision === 'approve' ? finalUse.approved : finalUse.latest;
      const recordedVersion =
        decision === 'approve' ? committedUse!.approved : committedUse!.latest;
      expect(finalVersion!.status).toBe(decision === 'approve' ? 'approved' : 'rejected');
      expect(finalVersion!.review_note).toBe('Synthetic independent pending review');
      expect(finalVersion!.reviewed_at).toBe(recordedVersion!.reviewed_at);
      expect(current.keys[0].id).toBe(donation.keys[0].id);
      expect(current.keys[0].limits).toEqual(pendingDonation.keys[0].limits);
      expect(current.keys[0].usage).toEqual(pendingDonation.keys[0].usage);
      expect(current.keys[0].token_reserve).toBe(pendingDonation.keys[0].token_reserve);
      await page.getByRole('button', { name: operations.returnToList, exact: true }).click();
      await expect(page).toHaveURL((url) => !url.searchParams.has('donation_id'));
      await expect(
        page.getByRole('tab', {
          name: en.user.steward.donationsTitle,
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.getByText(savedText, { exact: true }).first()).toBeVisible();
      expect(writes).toBe(1);
      expect(checks).toEqual(decision === 'approve' ? [] : ['applied']);
      if (decision === 'approve') {
        const correctionID = state.management.workflow.processing_donation_id;
        const beforeCorrection = await read(
          admin,
          state.admin_url,
          `/admin/api/donations/${correctionID}`,
        );
        expect(beforeCorrection.status).toBe('approved');
        expect(beforeCorrection.first_approval_origin).toBe('manual');
        expect(beforeCorrection.can_force_reject).toBe(true);
        expect(beforeCorrection.handling.state).toBe('processed');
        expect(beforeCorrection.use_summary.approved).toBe('12');
        const preparedChats = (
          (
            await read(
              admin,
              state.admin_url,
              `/admin/api/donations/${correctionID}/uses?page=1&page_size=20`,
            )
          ).data as DonationUse[]
        ).filter((row) => row.native_service === 'chat_completions');
        expect(preparedChats).toHaveLength(4);
        expect(preparedChats.map((row) => row.donation_key_id).sort()).toEqual(
          beforeCorrection.keys.map((key: { id: string }) => key.id).sort(),
        );
        expect(preparedChats.every((row) => row.approved !== null && row.pending === null)).toBe(
          true,
        );
        const senior = await session(browser, 6);
        try {
          const correction = await senior.newPage();
          await correction.goto(
            state.user_url +
              `/steward?tab=charity&charity_section=donations&donation_id=${correctionID}`,
          );
          await correction
            .getByLabel(operations.reason, { exact: true })
            .fill('Synthetic manual-approval correction');
          await correction
            .getByRole('button', { name: common.common.donationReview.forceTitle, exact: true })
            .click();
          await correction
            .getByRole('alertdialog')
            .getByRole('button', { name: common.common.donationReview.forceTitle, exact: true })
            .click();
          await expect
            .poll(
              async () =>
                (await read(admin, state.admin_url, `/admin/api/donations/${correctionID}`)).status,
            )
            .toBe('rejected');
          expect(
            (await read(admin, state.admin_url, `/admin/api/donations/${correctionID}`))
              .first_approval_origin,
          ).toBe('manual');
        } finally {
          await senior.close();
        }
      }

      await page.close();
    }
  } finally {
    await owner.close();
    await steward.close();
    await admin.close();
  }
});
