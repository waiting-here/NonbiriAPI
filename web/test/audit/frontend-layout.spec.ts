import { mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { assertReadablePlaceholder, assertReadableSelection } from '../e2e/support';
import {
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  setControlChecked,
  withEnlargedView,
} from '../controls';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import common from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import userCopy from '../../src/user/i18n/en.json' with { type: 'json' };
import adminCopy from '../../src/admin/i18n/en.json' with { type: 'json' };
import commonZh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };
import adminZh from '../../src/admin/i18n/zh.json' with { type: 'json' };
import userZh from '../../src/user/i18n/zh.json' with { type: 'json' };

type Cookie = { Name: string; Value: string };
interface Fixture {
  admin_url: string;
  user_url: string;
  admin_cookie: Cookie;
  users: { id: string; level: number; cookie: Cookie }[];
  management: { binding_model_ids: string[] };
}
interface Policy {
  revision: string;
  donation_scope: string;
  permissions: Record<string, boolean>;
  limits: Record<string, string>;
}
const fixture = () =>
  JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
const workflow = common.common.workflow;
const adaptation = common.requestAdaptation.editor;
test.skip(
  process.env.NONBIRI_MANAGEMENT_BROWSER !== '1',
  'Requires the isolated management fixture.',
);

async function session(browser: Browser, role: 'admin' | 1 | 5 | 6, language = 'en') {
  const state = fixture();
  const origin = role === 'admin' ? state.admin_url : state.user_url;
  const cookie =
    role === 'admin' ? state.admin_cookie : state.users.find((row) => row.level === role)!.cookie;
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
  await context.addInitScript((language) => {
    localStorage.setItem('nb.lang', language);
    localStorage.setItem('nb.theme', 'light');
  }, language);
  return context;
}
async function api(
  context: BrowserContext,
  origin: string,
  path: string,
  method = 'GET',
  data?: unknown,
) {
  const response = await context.request.fetch(origin + path, {
    method,
    headers: { Origin: origin, ...(method === 'GET' ? {} : { 'Idempotency-Key': randomUUID() }) },
    ...(data === undefined ? {} : { data }),
  });
  expect(response.ok(), method + ' ' + path + ': ' + response.status()).toBe(true);
  return response.status() === 204 ? undefined : response.json();
}
async function openFold(scope: Page | Locator, title: string) {
  const fold = scope
    .locator('details > summary')
    .getByText(title, { exact: true })
    .last()
    .locator('xpath=ancestor::details[1]');
  if ((await fold.getAttribute('open')) === null) await fold.locator(':scope > summary').click();
  return fold;
}
async function saveResponse(page: Page, method: string, path: string, click: () => Promise<void>) {
  const waiting = page.waitForResponse(
    (response) =>
      response.request().method() === method && new URL(response.url()).pathname === path,
  );
  await click();
  const response = await waiting;
  expect(response.ok(), method + ' ' + path + ': ' + response.status()).toBe(true);
  return response;
}
async function visuals(
  page: Page,
  name: string,
  focus: Locator,
  check?: (width: number) => Promise<void>,
) {
  const directory = process.env.NONBIRI_VISUAL_DIR ?? test.info().outputPath('layout');
  mkdirSync(directory, { recursive: true });
  for (const theme of ['light', 'dark'])
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await focus.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await check?.(width);
      await page.screenshot({
        path: resolve(directory, `${name}-${theme}-${width}.png`),
        animations: 'disabled',
      });
    }
}
async function saveAdaptation(page: Page, modelID: string, bindingID?: string) {
  if (bindingID) {
    await page
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: adaptation.title, exact: true }) })
      .first()
      .getByRole('button', { name: adaptation.title, exact: true })
      .click();
  }
  const fold = bindingID
    ? page.getByRole('dialog', {
        name: common.common.operations.charity.adaptationSettings,
        exact: true,
      })
    : await openFold(page, common.requestAdaptation.model.title);
  const defaults = fold.getByRole('group', { name: adaptation.bodyDefaults, exact: true });
  await expect(defaults).toBeVisible();
  const mode = defaults.getByLabel(adaptation.mode, { exact: true });
  if (bindingID) await mode.selectOption('replace');
  await defaults.getByRole('button', { name: adaptation.add, exact: true }).click();
  await defaults
    .getByRole('textbox', { name: adaptation.name, exact: true })
    .last()
    .fill('/temperature');
  await defaults.getByRole('textbox', { name: adaptation.value, exact: true }).last().fill('0.7');
  const protection = defaults
    .getByRole('combobox', {
      name: adaptation.protection + ': /temperature',
      exact: true,
    })
    .last();
  await protection.selectOption('leaves');
  await withEnlargedView(page, 320, 'text', async () => {
    const editor = defaults.locator('xpath=ancestor::form[1]');
    const frame = bindingID ? '[role="dialog"]' : '.nb-fold__body';
    const help = editor.getByText(common.adaptationPresets.help, { exact: true });
    await expectWholeWords(help);
    await expectControlsInFrame(help, frame);
    await expectControlsInFrame(
      editor.locator('button:visible, select:visible, legend:visible'),
      frame,
    );
    const selected = defaults
      .locator('.nb-wrapping-select__label')
      .filter({ hasText: adaptation.protectionLeaves });
    await expect(selected).toHaveText(adaptation.protectionLeaves);
    await expectWholeWords(selected);
    await expectControlsInFrame(selected, frame);
    await protection.focus();
    await expect(protection).toBeFocused();
  });
  await protection.selectOption('off');
  const path = `/api/steward/charity-models/${modelID}${bindingID ? '/bindings/' + bindingID : ''}/request-adaptation`;
  const response = await saveResponse(page, 'PUT', path, () =>
    fold.getByRole('button', { name: adaptation.save, exact: true }).click(),
  );
  expect(response.request().postDataJSON().body_defaults.values['/temperature']).toMatchObject({
    action: 'replace',
    value: 0.7,
  });
  if (bindingID) {
    await fold
      .getByRole('button', { name: common.common.connections.returnToBindings, exact: true })
      .click();
    await expect(fold).toBeHidden();
  }
}
async function maintainTemplate(page: Page, origin: string, suffix: string) {
  await page.goto(origin + '/steward?tab=charity&charity_section=templates&price_template=new');
  const name = 'Synthetic layout ' + suffix;
  await page.getByLabel(workflow.templateName, { exact: true }).fill(name);
  await setControlChecked(
    page.getByRole('switch', { name: workflow.templateEnabled, exact: true }),
    false,
  );
  const root = '/api/steward/charity-price-templates';
  const created = await saveResponse(page, 'POST', root, () =>
    page.getByRole('button', { name: workflow.createTemplate, exact: true }).click(),
  );
  const template = await created.json();
  await page
    .getByLabel(workflow.templateDescription, { exact: true })
    .fill('Synthetic updated template');
  await saveResponse(page, 'PUT', root + '/' + template.id, () =>
    page
      .getByRole('button', {
        name: common.common.templateManagement.save.replace('{{name}}', name),
        exact: true,
      })
      .click(),
  );
  expect((await api(page.context(), origin, root + '/' + template.id)).description).toBe(
    'Synthetic updated template',
  );
  await page.getByRole('button', { name: workflow.deleteTemplate, exact: true }).click();
  await saveResponse(page, 'DELETE', root + '/' + template.id, () =>
    page
      .getByRole('alertdialog')
      .getByRole('button', { name: workflow.deleteTemplate, exact: true })
      .click(),
  );
}

test('senior stewards save adaptation, affinity and templates; single level-5 grants include their reads', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const state = fixture();
  const admin = await session(browser, 'admin'),
    senior = await session(browser, 6),
    five = await session(browser, 5);
  const fiveID = state.users.find((row) => row.level === 5)!.id;
  const policyPath = `/admin/api/users/${fiveID}/steward-permissions`;
  const original = (await api(admin, state.admin_url, policyPath)) as Policy;
  const keys = ['charity.request_adaptation', 'charity.affinity', 'charity.price_templates.manage'];
  async function policy(permissions: Record<string, boolean>) {
    const current = (await api(admin, state.admin_url, policyPath)) as Policy;
    await api(admin, state.admin_url, policyPath, 'PUT', {
      expected_revision: current.revision,
      donation_scope: 'full',
      permissions,
      limits: original.limits,
    });
  }
  try {
    const model = await api(admin, state.admin_url, '/admin/api/charity-models', 'POST', {
      provider: 'synthetic',
      model: 'layout-' + randomUUID().slice(0, 8),
      enabled: true,
      is_mainstream: true,
      model_types: ['chat_completions', 'responses'],
      flatten_tool_calls: false,
      pricing: { mode: 'per_request', user_price: '1', donor_reward: '0' },
      discount: { enabled: false, percent: 100, start_at: null, end_at: null },
    });
    const source = await api(
      admin,
      state.admin_url,
      `/admin/api/charity-models/${state.management.binding_model_ids[0]}/bindings`,
    );
    const sourceBinding = source.bindings[0];
    const targets = (sourceBinding.targets ?? [sourceBinding]).map(
      (target: {
        donation_key_id: string;
        upstream_model_id: string;
        native_services?: string[];
      }) => ({
        donation_key_id: target.donation_key_id,
        upstream_model_id: target.upstream_model_id,
        native_services: target.native_services ?? ['chat_completions'],
      }),
    );
    const added = await api(
      admin,
      state.admin_url,
      `/admin/api/charity-models/${model.id}/bindings/batch-receipt`,
      'POST',
      { expected_binding_revision: model.binding_revision, selections: [{ targets }] },
    );
    const bindings = await api(
      senior,
      state.user_url,
      `/api/steward/charity-models/${model.id}/bindings`,
    );
    expect(added).toBeTruthy();
    const bindingID = bindings.bindings[0].id;
    const destination =
      state.user_url + `/steward?tab=charity&charity_section=models&charity_model=${model.id}`;
    const page = await senior.newPage();
    await page.goto(destination);
    await page
      .getByRole('tab', { name: common.common.operations.charity.modelSettings, exact: true })
      .click();
    await page
      .getByLabel(common.common.operations.charity.routeAffinityTTL, { exact: true })
      .fill('420');
    await saveResponse(page, 'PATCH', `/api/steward/charity-models/${model.id}`, () =>
      page
        .getByRole('button', { name: workflow.saveTarget.replace('{{id}}', model.id), exact: true })
        .click(),
    );
    expect(
      (await api(senior, state.user_url, `/api/steward/charity-models/${model.id}`))
        .affinity_ttl_seconds,
    ).toBe(420);
    await page
      .getByRole('tab', { name: common.common.operations.charity.tabConnections, exact: true })
      .click();
    await saveAdaptation(page, model.id);
    await saveAdaptation(page, model.id, bindingID);
    await page
      .getByRole('tab', { name: common.common.operations.charity.modelSettings, exact: true })
      .click();
    const price = page.getByLabel(userCopy.user.steward.request_user_price_milli, { exact: true });
    await price.fill('2.75');
    await page.getByRole('button', { name: workflow.openPriceReference, exact: true }).click();
    await openFold(page, workflow.templates);
    await page.getByRole('button', { name: workflow.maintainTemplates, exact: true }).click();
    await expect(
      page.getByRole('heading', { name: workflow.templates, exact: true }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: common.common.templateManagement.backModel, exact: true })
      .click();
    await page
      .getByRole('button', { name: workflow.returnPriceDraft, exact: true })
      .first()
      .click();
    await expect(price).toHaveValue('2.75');
    await maintainTemplate(page, state.user_url, 'senior-' + randomUUID().slice(0, 8));

    await policy({
      ...original.permissions,
      ...Object.fromEntries(keys.map((key) => [key, false])),
    });
    const trainee = await five.newPage();
    await trainee.goto(destination);
    await expect(
      trainee.getByRole('heading', { name: `${workflow.editModel} #${model.id}`, exact: true }),
    ).toBeVisible();
    await expect(
      trainee.getByLabel(common.common.operations.charity.routeAffinityTTL, { exact: true }),
    ).toHaveCount(0);
    await expect(trainee.getByRole('tab', { name: workflow.templates, exact: true })).toHaveCount(
      0,
    );
    await expect(trainee.getByRole('button', { name: adaptation.save, exact: true })).toHaveCount(
      0,
    );
    await policy({
      ...original.permissions,
      'charity.model_settings': true,
      ...Object.fromEntries(keys.map((key) => [key, false])),
    });
    await trainee.reload();
    await trainee
      .getByRole('tab', { name: common.common.operations.charity.tabConnections, exact: true })
      .click();
    const readOnly = await openFold(trainee, common.requestAdaptation.model.title);
    await expect(readOnly.getByText(adaptation.readOnly, { exact: true })).toBeVisible();

    for (const key of keys) {
      await policy(
        Object.fromEntries(Object.keys(original.permissions).map((name) => [name, name === key])),
      );
      await trainee.goto(destination);
      if (key === 'charity.affinity') {
        await trainee
          .getByRole('tab', { name: common.common.operations.charity.modelSettings, exact: true })
          .click();
        const ttl = trainee.getByLabel(common.common.operations.charity.routeAffinityTTL, {
          exact: true,
        });
        await ttl.fill('600');
        const saved = await saveResponse(
          trainee,
          'PATCH',
          `/api/steward/charity-models/${model.id}`,
          () =>
            trainee
              .getByRole('button', {
                name: workflow.saveTarget.replace('{{id}}', model.id),
                exact: true,
              })
              .click(),
        );
        expect(saved.request().postDataJSON()).toMatchObject({ affinity_ttl_seconds: 600 });
      } else if (key === 'charity.request_adaptation') {
        // A fresh path avoids editing the inherited/saved row while proving both PUT routes.
        await trainee.reload();
        const modelFold = await openFold(trainee, common.requestAdaptation.model.title);
        await expect(
          modelFold.getByRole('button', { name: adaptation.save, exact: true }),
        ).toBeVisible();
        const path = `/api/steward/charity-models/${model.id}/request-adaptation`;
        const view = await api(five, state.user_url, path);
        await api(five, state.user_url, path, 'PUT', {
          expected_revision: view.revision,
          forward_headers: { mode: 'replace', values: [] },
          fixed_headers: { mode: 'replace', values: {} },
          body_defaults: { mode: 'replace', values: {} },
          body_forced: { mode: 'replace', values: {} },
          native_extension_paths: { mode: 'replace', values: [] },
        });
        await trainee.reload();
        await saveAdaptation(trainee, model.id);
        const bindingPath = `/api/steward/charity-models/${model.id}/bindings/${bindingID}/request-adaptation`;
        const bindingView = await api(five, state.user_url, bindingPath);
        await api(five, state.user_url, bindingPath, 'PUT', {
          expected_revision: bindingView.revision,
          forward_headers: { mode: 'inherit', values: [] },
          fixed_headers: { mode: 'inherit', values: {} },
          body_defaults: { mode: 'inherit', values: {} },
          body_forced: { mode: 'inherit', values: {} },
          native_extension_paths: { mode: 'inherit', values: [] },
        });
        await saveAdaptation(trainee, model.id, bindingID);
      } else await maintainTemplate(trainee, state.user_url, 'trainee-' + randomUUID().slice(0, 8));
    }
  } finally {
    try {
      const current = (await api(admin, state.admin_url, policyPath)) as Policy;
      await api(admin, state.admin_url, policyPath, 'PUT', {
        expected_revision: current.revision,
        donation_scope: original.donation_scope,
        permissions: original.permissions,
        limits: original.limits,
      });
    } finally {
      await admin.close();
      await senior.close();
      await five.close();
    }
  }
});

test('administrator forms keep basic fields, discounts, session rules and credit actions readable', async ({
  browser,
}) => {
  const state = fixture(),
    admin = await session(browser, 'admin');
  try {
    const modelID = state.management.binding_model_ids[0];
    const page = await admin.newPage();
    await page.goto(state.admin_url + `/charity?charity_section=models&charity_model=${modelID}`);
    await page
      .getByRole('tab', { name: common.common.operations.charity.modelSettings, exact: true })
      .click();
    const provider = page.getByLabel(adminCopy.admin.charity.provider, { exact: true });
    const model = page.getByLabel(adminCopy.admin.charity.model, { exact: true });
    await expect(provider).toBeVisible();
    await visuals(page, 'admin-charity-basic', provider, async (width) => {
      const a = await provider.boundingBox(),
        b = await model.boundingBox();
      expect(a && b).toBeTruthy();
      if (width === 1440) {
        expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
        const charity = page.locator('.nb-admin-sidebar__row .nb-admin-sidebar__label');
        await expect(charity).toBeVisible();
        await expect(
          page.locator('.nb-admin-sidebar__row .donation-pending-badge a'),
        ).toBeVisible();
        const wrapped = await charity.evaluate(
          (label) =>
            label.getBoundingClientRect().height >
            parseFloat(getComputedStyle(label).lineHeight) + 1,
        );
        expect(wrapped).toBe(false);
      } else expect(b!.y).toBeGreaterThan(a!.y);
    });
    const discount = await openFold(page, common.common.recurringDiscount.fixedTitle);
    const percentage = discount.getByLabel(adminCopy.admin.charity.discountPercent, {
      exact: true,
    });
    await visuals(page, 'admin-charity-discount', discount, async () => {
      expect((await percentage.boundingBox())!.width).toBeLessThanOrEqual(256);
    });
    await openFold(page, common.common.operations.charity.advancedRequests);
    const headers = await openFold(page, common.common.operations.charity.sessionHeaders.title);
    await headers
      .getByRole('button', {
        name: common.common.operations.charity.sessionHeaders.add,
        exact: true,
      })
      .click();
    await headers
      .getByLabel(common.common.operations.charity.sessionHeaders.name.replace('{{n}}', '1'), {
        exact: true,
      })
      .fill('X-Synthetic-Session');
    await visuals(page, 'admin-charity-session-rule', headers);
    await page
      .getByRole('tab', { name: common.common.operations.charity.tabConnections, exact: true })
      .click();
    const trigger = page
      .getByRole('button', { name: common.common.connections.editBindingSources, exact: true })
      .first();
    await trigger.click();
    const dialog = page.getByRole('dialog', {
      name: new RegExp('^' + common.common.connections.editBindingSources),
    });
    await expect(
      dialog.getByText(common.common.connections.bindingEditScope, { exact: true }),
    ).toBeVisible();
    const serviceEditor = await openFold(dialog, common.common.bindingGuide.editServices);
    const service = serviceEditor.getByRole('checkbox').first();
    const card = service.locator('..');
    const saved = await service.isChecked();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const bounds = (await card.boundingBox())!;
      await card.click({
        position: { x: Math.floor(bounds.width) - 8, y: Math.floor(bounds.height) - 8 },
      });
      await expect(service).toBeChecked({ checked: !saved });
      await service.press('Space');
      await expect(service).toBeChecked({ checked: saved });
    }
    await visuals(page, 'admin-charity-edit-connection', dialog);
    await dialog
      .getByRole('button', { name: common.common.connections.returnToBindings, exact: true })
      .click();
    await expect(trigger).toBeFocused();
    await page.goto(
      state.admin_url + '/users?user=' + state.users.find((row) => row.level === 1)!.id,
    );
    await page.getByRole('tab', { name: common.management.users.tabEconomy, exact: true }).click();
    const credits = page.getByRole('tabpanel').filter({
      has: page.getByRole('heading', { name: common.management.users.economyTitle, exact: true }),
    });
    await expect(
      credits.getByRole('group', { name: common.management.users.economyTarget, exact: true }),
    ).toBeVisible();
    await expect(
      credits.getByRole('group', { name: common.management.users.economyDirection, exact: true }),
    ).toBeVisible();
    await visuals(page, 'admin-credit-adjustment', credits);
  } finally {
    await admin.close();
  }
});

test('personal model sheets preserve dismissed drafts and create two fresh models in sequence', async ({
  browser,
}) => {
  const state = fixture(),
    owner = await session(browser, 1);
  try {
    const page = await owner.newPage();
    await page.goto(state.user_url + '/models');
    const create = page.getByRole('button', { name: 'Create model', exact: true }).first();
    await create.click();
    let dialog = page.getByRole('dialog', { name: 'Create model', exact: true });
    await dialog
      .getByRole('radio', { name: userCopy.user.core['modelsCreate.customTab'], exact: true })
      .locator('xpath=ancestor::label[1]')
      .click();
    const tag = 'layout-' + randomUUID().slice(0, 8);
    await dialog.getByLabel('Prefix', { exact: true }).fill(tag);
    await dialog.getByLabel('Model name', { exact: true }).fill('first');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).first().click();
    await expect(create).toBeFocused();
    await create.click();
    await expect(dialog.getByLabel('Prefix', { exact: true })).toHaveValue(tag);
    await dialog.locator('.model-types-field__more > summary').click();
    await visuals(
      page,
      'personal-model-all-interfaces',
      dialog.locator('.model-types-field'),
      async (width) => {
        const options = dialog.locator('.model-types-field__choices > label');
        expect(await options.count()).toBeGreaterThan(4);
        const boxes = await options.evaluateAll((nodes) =>
          nodes.map((node) => {
            const r = node.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width };
          }),
        );
        expect(boxes.every((box) => box.width > 150)).toBe(true);
        if (width === 390) expect(new Set(boxes.map((box) => Math.round(box.x))).size).toBe(1);
        const option = options.first();
        const checkbox = option.getByRole('checkbox');
        const original = await checkbox.isChecked();
        await option.locator('code').click();
        await expect(checkbox).toBeChecked({ checked: !original });
        await checkbox.press('Space');
        await expect(checkbox).toBeChecked({ checked: original });
      },
    );
    const ids: string[] = [];
    for (const name of ['first', 'second']) {
      if (name === 'second') {
        await page.getByRole('button', { name: 'Back', exact: true }).click();
        await create.click();
        dialog = page.getByRole('dialog', { name: 'Create model', exact: true });
        await dialog
          .getByRole('radio', { name: userCopy.user.core['modelsCreate.customTab'], exact: true })
          .locator('xpath=ancestor::label[1]')
          .click();
        await expect(dialog.getByLabel('Prefix', { exact: true })).toHaveValue('');
        await expect(dialog.getByLabel('Model name', { exact: true })).toHaveValue('');
        await dialog.getByLabel('Prefix', { exact: true }).fill(tag);
        await dialog.getByLabel('Model name', { exact: true }).fill(name);
      }
      const response = await saveResponse(page, 'POST', '/api/models', () =>
        dialog.getByRole('button', { name: 'Save', exact: true }).click(),
      );
      const model = await response.json();
      ids.push(model.id);
      await expect(
        page.getByRole('heading', { name: tag + '/' + name, exact: true }).first(),
      ).toBeVisible();
    }
    expect(new Set(ids).size).toBe(2);
  } finally {
    await owner.close();
  }
});

test('Chinese shared task forms remain readable in both stations', async ({ browser }) => {
  const state = fixture(),
    admin = await session(browser, 'admin', 'zh'),
    owner = await session(browser, 1, 'zh');
  try {
    const page = await admin.newPage();
    await page.goto(
      state.admin_url +
        `/charity?charity_section=models&charity_model=${state.management.binding_model_ids[0]}`,
    );
    await page
      .getByRole('tab', { name: commonZh.common.operations.charity.modelSettings, exact: true })
      .click();
    const provider = page.getByLabel(adminZh.admin.charity.provider, { exact: true });
    await expect(provider).toBeVisible();
    await visuals(page, 'zh-admin-charity-basic', provider);
    await page
      .getByRole('tab', { name: commonZh.common.operations.charity.tabConnections, exact: true })
      .click();
    await page
      .getByRole('button', { name: commonZh.common.connections.editBindingSources, exact: true })
      .first()
      .click();
    const connection = page.getByRole('dialog', {
      name: new RegExp('^' + commonZh.common.connections.editBindingSources),
    });
    await visuals(page, 'zh-admin-edit-connection', connection);
    await connection
      .getByRole('button', { name: commonZh.common.connections.returnToBindings, exact: true })
      .click();
    const personal = await owner.newPage();
    await personal.goto(state.user_url + '/models');
    const title = userZh.user.core['models.create'];
    await personal.getByRole('button', { name: title, exact: true }).click();
    const dialog = personal.getByRole('dialog', { name: title, exact: true });
    await dialog
      .getByRole('radio', { name: userZh.user.core['modelsCreate.customTab'], exact: true })
      .locator('xpath=ancestor::label[1]')
      .click();
    await dialog.locator('.model-types-field__more > summary').click();
    await visuals(personal, 'zh-personal-all-interfaces', dialog.locator('.model-types-field'));
  } finally {
    await admin.close();
    await owner.close();
  }
});

for (const language of ['zh', 'en'] as const) {
  test(`overview queue names, counts and actions do not overlap in ${language}`, async ({
    browser,
  }) => {
    const ctx = await session(browser, 'admin', language);
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().admin_url + '/');
      const links = page.locator('.overview-attention__card');
      await expect(links).toHaveCount(3);
      await expect(links.first().locator('.overview-attention__count')).toHaveText(/\d/);
      const path = await links.first().getAttribute('href');
      const check = async () => {
        await expectControlsInFrame(links, '.overview-attention__grid');
        await expectControlsInFrame(
          page.locator('.overview-attention__card > *'),
          '.overview-attention__card',
        );
        const intersections = await links.evaluateAll((rows) =>
          rows.flatMap((row) => {
            const parts = Array.from(row.children);
            const boxes = parts.map((p) => {
              const range = document.createRange();
              range.selectNodeContents(p);
              return [p.getBoundingClientRect(), ...Array.from(range.getClientRects())];
            });
            return boxes.flatMap((rects, i) =>
              boxes
                .slice(i + 1)
                .some((rest) =>
                  rects.some((a) =>
                    rest.some(
                      (b) =>
                        Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
                        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1,
                    ),
                  ),
                )
                ? [parts[i].className]
                : [],
            );
          }),
        );
        expect(intersections).toEqual([]);
      };
      await page.setViewportSize({ width: 320, height: 844 });
      await check();
      for (const mode of ['text', 'page', 'both'] as const)
        await withEnlargedView(page, 320, mode, check);
      await links.first().click();
      await expect(page).toHaveURL(new URL(path!, fixture().admin_url).href);
      await page.goBack();
      await expect(links.first()).toBeVisible();
    } finally {
      await ctx.close();
    }
  });
}

test('account review lookup keeps the input usable and returns from the matching record', async ({
  browser,
}) => {
  const ctx = await session(browser, 'admin');
  try {
    const page = await ctx.newPage();
    await page.goto(fixture().admin_url + '/abuse-audit');
    const form = page.locator('.review-lookup');
    const search = form.getByRole('textbox');
    await expect(search).toBeVisible();
    await withEnlargedView(page, 320, 'both', async () => {
      await expectControlsInFrame(search, '.review-lookup');
      await expectControlsInFrame(form.getByRole('button'), '.review-lookup');
      await search.fill('invalid');
      await search.press('Enter');
      await expect(form.getByRole('alert')).toBeVisible();
      const id = fixture().users[0].id;
      await search.fill(id);
      await expect(form.getByRole('alert')).toBeHidden();
      await form.getByRole('button').click();
      await expect(page.locator('.review-user-title')).toBeVisible();
      expect(new URL(page.url()).searchParams.get('audit_user')).toBe(id);
      await page.goBack();
      await expect(search).toBeVisible();
    });
  } finally {
    await ctx.close();
  }
});

test('account activity shares and filters stay inside the panel at high zoom', async ({
  browser,
}) => {
  const ctx = await session(browser, 'admin');
  try {
    const page = await ctx.newPage();
    await page.goto(fixture().admin_url + '/activity-stats');
    const meter = page.locator('.activity-share meter').first();
    await expect(meter).toBeVisible();
    const initial = await meter.evaluate((el: HTMLMeterElement) => [el.value, el.max]);
    for (const mode of ['page', 'text', 'both'] as const) {
      await withEnlargedView(page, 320, mode, async () => {
        await expectControlsInFrame(meter, '.activity-share');
        await expectControlsInFrame(
          page.locator('.activity-facet > span:first-child'),
          '.activity-facet',
        );
        await expectControlsInFrame(
          page.locator('.activity-actions .nb-btn:visible'),
          '.activity-actions',
        );
        expect(await meter.evaluate((el: HTMLMeterElement) => [el.value, el.max])).toEqual(initial);
        await expectControlsInFrame(
          page.locator('.activity-ticks > span:visible'),
          '.activity-graph',
        );
        await expectControlsInFrame(page.locator('.activity-stats'), 'main');
      });
    }
    const cursor = page.locator('.activity-plot input[type=range]').first();
    await cursor.press('End');
    const last = await cursor.inputValue();
    await cursor.press('ArrowLeft');
    expect(Number(await cursor.inputValue())).toBe(Number(last) - 1);
    await cursor.press('ArrowRight');
    await expect(cursor).toHaveValue(last);
    await page.locator('.activity-intervals > summary').first().click();
    await expect(page.locator('.activity-intervals table').first()).toBeVisible();
  } finally {
    await ctx.close();
  }
});

test('API setup keeps key confirmation, model selection and copy controls available', async ({
  browser,
}) => {
  const ctx = await session(browser, 1);
  try {
    const page = await ctx.newPage();
    await page.goto(fixture().user_url + '/keys');
    const swap = page.locator('.api-key-summary > button');
    const metadata = page.locator('.api-key-facts code');
    await expect(metadata).toBeVisible();
    const saved = await metadata.textContent();
    await withEnlargedView(page, 320, 'both', async () => {
      await expectControlsInFrame(swap, '.api-key-summary');
      await expectWholeWords(swap);
      await swap.click();
      await expect(page.getByRole('dialog').or(page.getByRole('alertdialog'))).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog').or(page.getByRole('alertdialog'))).toBeHidden();
      await expect(metadata).toHaveText(saved!);
      const pick = page.locator(
        '.api-client-row__value .nb-actions > button[aria-haspopup="dialog"]',
      );
      await expectControlsInFrame(pick, '.nb-actions');
      await expectWholeWords(pick);
      await pick.click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(pick).toBeFocused();
      await page.locator('.api-reference > details > summary').click();
      const copy = page.locator('.api-access-check .nb-copy-value');
      await expectControlsInFrame(copy.locator('button'), '.nb-copy-value');
      await expect(copy).toContainText('Bearer $NONBIRI_KEY');
      await page.locator('.personal-automation-guide > details > summary').click();
      const example = page.locator('.personal-automation-guide .core-copy-value').first();
      await expectControlsInFrame(example.locator('code,button'), '.core-copy-value');
      await expect(example.locator('code')).toContainText('YOUR_CALLER_KEY');
    });
  } finally {
    await ctx.close();
  }
});

for (const language of ['zh', 'en'] as const) {
  test(`redemption hint and claim stay readable in ${language}`, async ({ browser }) => {
    const ctx = await session(browser, 1, language);
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().user_url + '/rewards');
      const fields = page.locator('.reward-form__controls');
      const code = fields.locator('input');
      const claim = fields.getByRole('button');
      await expect(claim).toBeDisabled();
      for (const mode of ['text', 'page', 'both'] as const)
        await withEnlargedView(page, 320, mode, async () => {
          await expectControlsInFrame(claim, '.reward-form__controls');
          await expectWholeWords(claim, '[A-Za-z]{3,}|领取|奖励');
          await assertReadablePlaceholder(code);
          await code.fill('Sample-Case');
          await expect(claim).toBeEnabled();
          await code.clear();
          await expect(claim).toBeDisabled();
        });
    } finally {
      await ctx.close();
    }
  });
}

test('reward editor preserves the first quantity when adding and removing another item', async ({
  browser,
}) => {
  const ctx = await session(browser, 'admin');
  try {
    const page = await ctx.newPage();
    await page.goto(fixture().admin_url + '/rewards');
    const first = page
      .locator('.reward-stack')
      .filter({ has: page.locator(':scope > .reward-item') })
      .first();
    const rows = first.locator(':scope > .reward-item');
    await expect(rows).toHaveCount(1);
    const quantity = rows.first().locator('input[inputmode]');
    const add = page.locator('.reward-stack > div:not(.reward-item) > .nb-btn').first();
    await withEnlargedView(page, 320, 'both', async () => {
      await expectControlsInFrame(add, '.reward-stack');
      await quantity.fill('3');
      await add.click();
      await expect(rows).toHaveCount(2);
      await expectControlsInFrame(rows.locator(':scope > button'), '.reward-item');
      await expectControlsInFrame(rows.locator('input[inputmode]'), '.reward-item');
      await rows.last().locator(':scope > button').click();
      await expect(rows).toHaveCount(1);
      await expect(quantity).toHaveValue('3');
      await expect(rows.locator(':scope > button')).toBeDisabled();
    });
  } finally {
    await ctx.close();
  }
});

test('donation history keeps the amount and the route back from management', async ({
  browser,
}) => {
  const ctx = await session(browser, 1, 'zh');
  try {
    const page = await ctx.newPage();
    const start = fixture().user_url + '/charity?tab=donations&donation_view=history';
    await page.goto(start);
    const manage = page.locator('.donation-summary-actions > a').first();
    await expect(manage).toBeVisible();
    const href = await manage.getAttribute('href');
    const balance = page.locator('.economy-donation-credit-bar strong');
    await withEnlargedView(page, 320, 'both', async () => {
      await expectControlsInFrame(balance, '.economy-donation-credit-bar');
      await expectControlsInFrame(
        page.locator('.donation-summary-actions > .nb-btn'),
        '.donation-summary-actions',
      );
      await expectWholeWords(manage, '管理');
      await manage.click();
      await expect(page).toHaveURL(new URL(href!, start).href);
      await page.goBack();
      await expect(manage).toHaveAttribute('href', href!);
      expect(new URL(page.url()).searchParams.get('donation_view')).toBe('history');
    });
  } finally {
    await ctx.close();
  }
});

for (const role of ['admin', 6] as const) {
  test(`charity source address and counts stay with the selected endpoint for ${role}`, async ({
    browser,
  }) => {
    const ctx = await session(browser, role, 'zh');
    try {
      const page = await ctx.newPage();
      await page.goto(
        role === 'admin'
          ? fixture().admin_url + '/charity?charity_section=sources'
          : fixture().user_url + '/steward?tab=charity&charity_section=sources',
      );
      const row = page.locator('.charity-source-browser__source-button').first();
      await expect(row).toBeVisible();
      const heading = row.locator('.charity-source-browser__source-heading');
      const origin = await heading.textContent();
      await withEnlargedView(page, 320, 'both', async () => {
        await expectControlsInFrame(row, '.charity-source-browser__source');
        await expectControlsInFrame(
          row.locator(':scope > *'),
          '.charity-source-browser__source-button',
        );
        await row.click();
        const header = page.locator('.charity-source-browser__keys-header');
        await expect(header).toBeVisible();
        await header.getByRole('button').click();
        await expect(heading).toHaveText(origin!);
        await expect(row).toBeVisible();
      });
    } finally {
      await ctx.close();
    }
  });
}

for (const [role, path] of [
  ['admin', '/charity/channel-presets'],
  [6, '/steward/ai'],
  [6, '/endpoint-policies'],
] as const) {
  test(`return link fits and leads back from ${path}`, async ({ browser }) => {
    const ctx = await session(browser, role);
    try {
      const page = await ctx.newPage();
      const start = (role === 'admin' ? fixture().admin_url : fixture().user_url) + path;
      await page.goto(start);
      const link = page.locator('.nb-page-header__back > a').first();
      await expect(link).toBeVisible();
      const to = await link.getAttribute('href');
      await withEnlargedView(page, 320, 'both', async () => {
        await expectControlsInFrame(link, '.nb-page-header__back');
        await expectWholeWords(link);
        await link.click();
        await expect(page).toHaveURL(new URL(to!, start).href);
      });
    } finally {
      await ctx.close();
    }
  });
}

test('fund and management history refresh controls remain reachable', async ({ browser }) => {
  const ctx = await session(browser, 'admin');
  try {
    const page = await ctx.newPage();
    for (const [path, frame, selector] of [
      ['/credit-fund', '.fund-toolbar', '.fund-toolbar .nb-btn'],
      [
        '/management-operations',
        '.management-history__toolbar',
        '.management-history__toolbar > .nb-btn',
      ],
    ]) {
      await page.goto(fixture().admin_url + path);
      const refresh = page.locator(selector).first();
      await expect(refresh).toBeEnabled();
      await withEnlargedView(page, 320, 'both', async () => {
        await expectControlsInFrame(refresh, frame);
        await expectWholeWords(refresh);
        if (path === '/credit-fund') {
          await expectControlsInFrame(page.locator('.fund-toolbar .nb-small'), frame);
          await expectWholeWords(page.locator('.fund-columns .nb-panel__body > a'));
        }
        const before = page.url();
        await refresh.click();
        await expect(refresh).toBeEnabled();
        await expect(page).toHaveURL(before);
      });
    }
    await page.goto(fixture().admin_url + '/economy-audit');
    const heading = page.locator('.audit-driver-group h4').first();
    await expect(heading).toBeVisible();
    await withEnlargedView(page, 320, 'both', async () => {
      await expectWholeWords(heading);
      await expectControlsInFrame(heading, '.audit-driver-group');
    });
  } finally {
    await ctx.close();
  }
});

test('alert filters, time zone and page selection stay readable in narrow cards', async ({
  browser,
}) => {
  const ctx = await session(browser, 'admin');
  try {
    const page = await ctx.newPage();
    await page.goto(fixture().admin_url + '/alerts');
    const bar = page.locator('.alerts-bulk-bar');
    const zone = bar.locator('.time-context-notice');
    await expect(zone).toContainText('UTC');
    const all = page.locator('th.is-select .nb-table-check');
    const status = bar.getByRole('combobox').first();
    for (const mode of ['page', 'both'] as const)
      await withEnlargedView(page, 320, mode, async () => {
        await expectControlsInFrame(zone, '.alerts-bulk-bar');
        await expectControlsInFrame(all, 'th.is-select');
        await expectWholeWords(all);
        await setControlChecked(all.locator('input'), true);
        await setControlChecked(all.locator('input'), false);
        // Return from the table as a keyboard user would. Programmatic selection
        // alone leaves the focus and scroll position on the table checkbox.
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Shift+Tab');
        await expect(status).toBeFocused();
        await assertReadableSelection(status);
        await status.press('ArrowDown');
        await expect(status).toHaveValue('true');
        await assertReadableSelection(status);
        expect(new URL(page.url()).searchParams.get('resolved')).toBe('true');
        await status.press('ArrowDown');
        await expect(status).toHaveValue('all');
        await assertReadableSelection(status);
        expect(new URL(page.url()).searchParams.get('resolved')).toBe('all');
        await status.press('Home');
        await status.click();
        await page.keyboard.press('Escape');
        await expect(status).toBeFocused();
        await expect(status).toHaveValue('false');
        await assertReadableSelection(status);
        await expect(all.locator('input')).not.toBeChecked();
      });
  } finally {
    await ctx.close();
  }
});

test('settings and activity legends reflow after resizing a populated form', async ({
  browser,
}) => {
  const ctx = await session(browser, 'admin');
  try {
    const page = await ctx.newPage();
    for (const [path, selector] of [
      ['/settings', '.settings-composite'],
      ['/activities', '.activity-tiers'],
    ]) {
      await page.goto(fixture().admin_url + path);
      const headings = page.locator(selector + ' > legend:visible');
      await expect(headings.first()).toBeVisible();
      const before = await headings.allTextContents();
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expectControlsInFrame(headings, 'fieldset');
        await withEnlargedView(page, width, 'page', async () => {
          await expectControlsInFrame(headings, 'fieldset');
        });
      }
      await withEnlargedView(page, 320, 'both', async () => {
        await expectControlsInFrame(headings, 'fieldset');
        await expectWholeWords(headings, 'allocation|display');
      });
      await expect(headings).toHaveText(before);
    }
  } finally {
    await ctx.close();
  }
});

test('database space opens and folds without resetting the alert filters or splitting amounts', async ({
  browser,
}) => {
  const ctx = await session(browser, 'admin');
  try {
    const page = await ctx.newPage();
    await page.goto(fixture().admin_url + '/alerts?resolved=all');
    const toggle = page.locator('.alerts-storage-toggle');
    const details = page.locator('.alerts-storage');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const label = await toggle.locator('span').first().textContent();
    for (const mode of ['page', 'both'] as const)
      await withEnlargedView(page, 320, mode, async () => {
        await expectControlsInFrame(toggle, '.nb-page-header__actions');
        await expectWholeWords(toggle);
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await expect(details).toBeVisible();
        await expectControlsInFrame(details, '.alerts-page');
        await expectControlsInFrame(
          details.locator('dd, .alerts-space-totals > strong'),
          '.alerts-storage',
        );
        await expectWholeWords(details.locator('dd, strong'), '[0-9]+(?:[.][0-9]+)? [kMGT]?B');
        await expect(toggle).toContainText(label!);
        await expect(toggle).toContainText(/[0-9]+(?:[.][0-9]+)? [kMGTP]?B/);
        await toggle.click();
        await expect(details).toBeHidden();
        expect(new URL(page.url()).searchParams.get('resolved')).toBe('all');
      });
  } finally {
    await ctx.close();
  }
});

test('official companion heading and program controls fit without cropping', async ({
  browser,
}) => {
  const ctx = await session(browser, 'admin');
  try {
    const page = await ctx.newPage();
    await page.goto(fixture().admin_url + '/games/companions');
    const section = page.locator('.companion-program-settings');
    const title = section.locator('.duel-actions h3').first();
    await expect(title).toBeVisible();
    const before = await title.textContent();
    await withEnlargedView(page, 320, 'both', async () => {
      await expectControlsInFrame(title, '.duel-actions');
      await expectWholeWords(title);
      await expectControlsInFrame(
        section.locator('.nb-btn:visible'),
        '.companion-program-settings',
      );
    });
    await expect(title).toHaveText(before!);
  } finally {
    await ctx.close();
  }
});

async function readChoice(control: Locator, expected: string) {
  await expect(control).toBeEnabled();
  await expect(control).toHaveValue(expected);
  await control.evaluate((el) =>
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }),
  );
  await assertReadableSelection(control);
}

test.describe('compact actions', () => {
  for (const role of [1, 'admin'] as const) {
    test(`refresh returns to the same reward history for ${role}`, async ({ browser }) => {
      const ctx = await session(browser, role, 'zh');
      try {
        const page = await ctx.newPage();
        const origin = role === 1 ? fixture().user_url : fixture().admin_url;
        const path = role === 1 ? '/api/rewards/history' : '/admin/api/rewards';
        await page.goto(origin + '/rewards');
        const refresh = page
          .locator('main .nb-panel__head')
          .getByRole('button', { name: '刷新', exact: true });
        await expect(refresh).toBeEnabled();
        for (const mode of ['page', 'both'] as const) {
          await withEnlargedView(page, 320, mode, async () => {
            await expectControlsInFrame(refresh, '.nb-panel__head');
            await expectWholeWords(refresh, '刷新');
            const before = page.url();
            await saveResponse(page, 'GET', path, () => refresh.click());
            await expect(refresh).toBeEnabled();
            await expectWholeWords(refresh, '刷新');
            await expect(page).toHaveURL(before);
          });
        }
      } finally {
        await ctx.close();
      }
    });
  }

  for (const role of ['admin', 6] as const) {
    test(`batch trigger and both choices fit for ${role}`, async ({ browser }) => {
      const ctx = await session(browser, role, 'zh');
      try {
        const page = await ctx.newPage();
        await page.goto(
          role === 'admin'
            ? fixture().admin_url + '/charity'
            : fixture().user_url + '/steward?tab=charity',
        );
        const button = page
          .locator('.charity-batch-menu')
          .getByRole('button', { name: '批量操作' });
        const actions = page.locator('.charity-batch-options').getByRole('menuitem');
        for (const mode of ['page', 'both'] as const) {
          await withEnlargedView(page, 320, mode, async () => {
            await expectWholeWords(button, '批量操作');
            await expectControlsInFrame(button, '.charity-batch-menu');
            await button.click();
            await expect(actions).toHaveCount(2);
            await expectControlsInFrame(actions, '.charity-batch-options');
            await expectWholeWords(actions, '批量|重置|失败|次数|捐赠|全部|模型');
            await page.keyboard.press('Escape');
            await expect(actions.first()).toBeHidden();
            await expect(button).toBeFocused();
          });
        }
      } finally {
        await ctx.close();
      }
    });

    test(`AI chat header keeps the clear action together for ${role}`, async ({ browser }) => {
      const ctx = await session(browser, role, 'zh');
      try {
        const page = await ctx.newPage();
        await page.goto(
          role === 'admin' ? fixture().admin_url + '/ai' : fixture().user_url + '/steward/ai',
        );
        const clear = page.getByRole('button', { name: '清空对话', exact: true });
        await withEnlargedView(page, 320, 'page', async () => {
          await expectWholeWords(clear, '清空对话');
          await expectControlsInFrame(clear, '.nb-panel__head');
        });
      } finally {
        await ctx.close();
      }
    });

    test(`deleted name and page size survive changing pages for ${role}`, async ({ browser }) => {
      const ctx = await session(browser, role);
      try {
        const page = await ctx.newPage();
        await page.goto(
          role === 'admin'
            ? fixture().admin_url + '/users'
            : fixture().user_url + '/steward?tab=users',
        );
        const deleted = page.locator('.user-list-identity.is-deleted .user-list-name').first();
        const pager = page
          .locator('main .nb-pager')
          .filter({ has: page.locator('.nb-pager__size') })
          .first();
        const size = pager.getByRole('combobox');
        const next = pager.getByRole('button', { name: common.common.next, exact: true });
        await expect(size).toHaveValue('20');
        await page.setViewportSize({ width: 320, height: 844 });
        await expectControlsInFrame(deleted, '.user-list-identity');
        await withEnlargedView(page, 320, 'both', async () => {
          await expectControlsInFrame(deleted, '.user-list-identity');
          await expectWholeWords(deleted);
          await readChoice(size, '20');
          await size.selectOption('100');
          await readChoice(size, '100');
          await size.selectOption('10');
          await readChoice(size, '10');
          await expect(next).toBeEnabled();
          await next.click();
          await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('2');
          await readChoice(size, '10');
          await size.selectOption('20');
          await readChoice(size, '20');
        });
      } finally {
        await ctx.close();
      }
    });
  }

  test('copy shows a complete address and keeps the client guide usable', async ({ browser }) => {
    const ctx = await session(browser, 1, 'zh');
    try {
      const page = await ctx.newPage();
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async (text: string) => {
              document.documentElement.dataset.copied = text;
            },
          },
        });
      });
      await page.goto(fixture().user_url + '/');
      const address = page.locator('.home-checklist .home-address-copy');
      const copy = address.locator('button');
      const guide = page.locator('.home-checklist a[href$="/keys#client"]');
      const expected = fixture().user_url + '/v1';
      await expect(address.locator('code')).toHaveText(expected);
      await withEnlargedView(page, 320, 'both', async () => {
        await expectControlsInFrame(copy, '.home-address-copy');
        await expectWholeWords(copy, '复制');
        await copy.click();
        await expect(page.locator('html')).toHaveAttribute('data-copied', expected);
        await expect(copy).toHaveText('已复制');
        await expectWholeWords(copy, '已复制');
        await expectWholeWords(guide, '查看|填写|方法');
        await guide.click();
        await expect(page).toHaveURL(fixture().user_url + '/keys#client');
        await expect(page.locator('#client')).toBeVisible();
      });
    } finally {
      await ctx.close();
    }
  });

  test('closed activity keeps its badge when collapsed and reopened', async ({ browser }) => {
    const ctx = await session(browser, 1, 'zh');
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().user_url + '/activities');
      const summary = page.locator('main details > summary').filter({ hasText: '未开放' }).first();
      const badge = summary.locator('.nb-fold__meta .nb-badge');
      const fold = summary.locator('..');
      await expect(badge).toHaveText('未开放');
      const wasOpen = await fold.evaluate((el: HTMLDetailsElement) => el.open);
      await withEnlargedView(page, 320, 'both', async () => {
        for (const open of [!wasOpen, wasOpen]) {
          await expectControlsInFrame(badge, 'summary');
          await expectWholeWords(badge, '未开放');
          await summary.click();
          await expect(fold).toHaveJSProperty('open', open);
          await expect(badge).toHaveText('未开放');
        }
      });
    } finally {
      await ctx.close();
    }
  });
});

test.describe('compact choices', () => {
  test('nested reward rules stay editable up to the last supported group', async ({ browser }) => {
    const ctx = await session(browser, 'admin');
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().admin_url + '/rewards');
      const fold = await openFold(page, common.common.rewards.conditions);
      const groups = fold.locator('fieldset.reward-condition');
      const logic = groups.last().getByRole('combobox').first();
      const fields = groups.last().locator('.reward-condition-fields');
      await withEnlargedView(page, 320, 'page', async () => {
        for (let depth = 0; depth < 8; depth++) {
          await logic.selectOption(depth % 2 === 0 ? 'and' : 'not');
          await expect(groups).toHaveCount(depth + 2);
        }
        for (const option of ['not', 'and', 'or']) {
          await expect(logic.locator('option[value="' + option + '"]')).toBeDisabled();
        }
        const actions = fold.locator('.reward-condition > button');
        await expectControlsInFrame(actions, '.reward-condition');
        await expectWholeWords(actions);
        const field = fields.getByRole('combobox').first();
        await field.selectOption('registered_at');
        const date = fields.locator('input[type=datetime-local]');
        await date.fill('2026-12-24T12:34:56');
        await field.focus();
        await expect(date).toHaveValue('2026-12-24T12:34:56');
        const preview = fields.locator('time');
        await expect(preview).toContainText('12:34:56');
        await expectControlsInFrame(preview, '.time-input-field');
        await expectWholeWords(preview, '[0-9]{2}:[0-9]{2}:[0-9]{2}');
        await field.selectOption('asset');
        const choose = fields.locator('.reward-picker-trigger');
        await expectWholeWords(choose);
        await expectControlsInFrame(choose, '.reward-condition');
        await field.selectOption('registered_days');
        const number = fields.locator('input');
        await number.fill('365');
        await expect(number).toHaveValue('365');
        await expectControlsInFrame(number, '.reward-condition');
        await expectControlsInFrame(fold.locator('select'), '.reward-condition');
        await expectWholeWords(fold.locator('.nb-wrapping-select__label'));
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBeLessThanOrEqual(1);
      });
    } finally {
      await ctx.close();
    }
  });
  test('editing a draft severity leaves the announcement filter unchanged', async ({ browser }) => {
    const ctx = await session(browser, 'admin');
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().admin_url + '/announcements?severity=warning');
      const create = page.getByRole('button', {
        name: common.management.announcements.createDraft,
        exact: true,
      });
      await create.click();
      const severity = page.locator('fieldset.nb-fieldset select:has(option[value=important])');
      await withEnlargedView(page, 320, 'both', async () => {
        await readChoice(severity, 'info');
        await severity.selectOption('important');
        await readChoice(severity, 'important');
        await readChoice(page.locator('.nb-filter select:has(option[value=important])'), 'warning');
        await severity.selectOption('info');
        await page
          .getByRole('button', { name: common.management.announcements.closeCreator })
          .click();
        await expect(severity).toBeHidden();
        expect(new URL(page.url()).searchParams.get('severity')).toBe('warning');
      });
    } finally {
      await ctx.close();
    }
  });

  test('choosing a category for a new channel leaves the listing alone', async ({ browser }) => {
    const ctx = await session(browser, 'admin');
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().admin_url + '/mainstream-channels?state=retired');
      await page
        .getByRole('button', { name: adminCopy.admin.mainstreamChannels.actions.new })
        .click();
      const category = page.locator('select:has(option[value=api_platform])');
      await withEnlargedView(page, 320, 'both', async () => {
        await readChoice(category, 'subscription');
        await category.selectOption('api_platform');
        await readChoice(category, 'api_platform');
        await category.selectOption('subscription');
        await readChoice(category, 'subscription');
        expect(new URL(page.url()).searchParams.get('state')).toBe('retired');
      });
    } finally {
      await ctx.close();
    }
  });

  test('pool filters show their whole value and keep the other selection', async ({ browser }) => {
    const ctx = await session(browser, 'admin');
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().admin_url + '/activities');
      const refresh = page.locator('#thursday .nb-panel__head button').first();
      const link = page.locator('#pools .nb-panel__head a').first();
      const pool = page.locator('#pools .nb-filter select');
      await expect(pool).toHaveCount(2);
      await withEnlargedView(page, 320, 'page', async () => {
        await expectWholeWords(refresh);
        await expectWholeWords(link);
        await refresh.click();
        await expect(refresh).toBeEnabled();
        await readChoice(pool.first(), '');
        await readChoice(pool.last(), '');
        await pool.first().selectOption('thursday');
        await pool.last().selectOption('closed');
        await readChoice(pool.first(), 'thursday');
        await readChoice(pool.last(), 'closed');
        const query = new URL(page.url()).searchParams;
        expect(query.get('pool_type')).toBe('thursday');
        expect(query.get('state')).toBe('closed');
        await pool.first().selectOption('');
        await readChoice(pool.last(), 'closed');
        await pool.last().selectOption('');
        await readChoice(pool.first(), '');
        expect(new URL(page.url()).searchParams.has('state')).toBe(false);
      });
    } finally {
      await ctx.close();
    }
  });

  test('reward picker and nested conditions keep their draft through undo', async ({ browser }) => {
    const ctx = await session(browser, 'admin');
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().admin_url + '/rewards');
      const picker = page.locator('.reward-item .reward-picker-trigger').first();
      await expect(picker).toBeVisible();
      await withEnlargedView(page, 320, 'both', async () => {
        await expectWholeWords(picker.locator('span:last-child'));
        const current = await picker.locator('span').allTextContents();
        await picker.click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toBeHidden();
        await expect(picker.locator('span')).toHaveText(current);
        await openFold(page, common.common.rewards.conditions);
        const group = page.locator('fieldset.reward-condition').first();
        await expectWholeWords(group.locator(':scope > legend'));
        const logic = group.getByRole('combobox').first();
        await readChoice(logic, 'all');
        await logic.selectOption('and');
        const row = group.locator('.reward-condition-child').first();
        const fields = row.locator('.reward-condition-fields select');
        await readChoice(fields.first(), 'level');
        await fields.first().selectOption('banned');
        await readChoice(fields.nth(1), 'eq');
        await readChoice(fields.nth(2), 'false');
        await fields.nth(2).selectOption('true');
        await logic.selectOption('all');
        await expect(row).toHaveCount(0);
        await group.getByRole('button', { name: 'Undo logic change' }).click();
        await readChoice(logic, 'and');
        await readChoice(fields.first(), 'banned');
        await readChoice(fields.nth(2), 'true');
      });
    } finally {
      await ctx.close();
    }
  });

  test('announcement status and severity change independently', async ({ browser }) => {
    const ctx = await session(browser, 'admin');
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().admin_url + '/announcements');
      const filters = page.locator('main .nb-filter select');
      await expect(filters).toHaveCount(2);
      await withEnlargedView(page, 320, 'both', async () => {
        const state = filters.first(),
          severity = filters.last();
        await readChoice(state, '');
        await readChoice(severity, '');
        await state.selectOption('withdrawn');
        await severity.selectOption('important');
        await readChoice(state, 'withdrawn');
        await readChoice(severity, 'important');
        await state.selectOption('');
        await readChoice(severity, 'important');
        await severity.selectOption('');
        await readChoice(state, '');
        await readChoice(severity, '');
      });
    } finally {
      await ctx.close();
    }
  });

  for (const [role, path, param, choice] of [
    ['admin', '/charity/channel-presets', 'state', 'retired'],
    [6, '/steward/endpoints', 'tag', 'untagged'],
  ] as const) {
    test(`invalid ${param} stays disabled until corrected on ${path}`, async ({ browser }) => {
      const ctx = await session(browser, role);
      try {
        const page = await ctx.newPage();
        const origin = role === 'admin' ? fixture().admin_url : fixture().user_url;
        await page.goto(origin + path + '?' + param + '=invalid');
        const filter = page
          .locator('main .nb-filter select')
          .filter({ has: page.locator('option[value="' + choice + '"]') });
        await withEnlargedView(page, 320, 'both', async () => {
          await readChoice(filter, 'invalid');
          await expect(filter.locator('option:checked')).toBeDisabled();
          await filter.selectOption(choice);
          await readChoice(filter, choice);
          expect(new URL(page.url()).searchParams.get(param)).toBe(choice);
          await expect(filter.locator('option[value=invalid]')).toHaveCount(0);
        });
      } finally {
        await ctx.close();
      }
    });
  }
  test('channel state persists when returning to the list', async ({ browser }) => {
    const ctx = await session(browser, 'admin');
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().admin_url + '/mainstream-channels');
      const state = page.locator('main .nb-filter select').first();
      await withEnlargedView(page, 320, 'both', async () => {
        await readChoice(state, 'active');
        await state.selectOption('retired');
        await readChoice(state, 'retired');
        await page.reload();
        await readChoice(state, 'retired');
        await state.selectOption('all');
        await readChoice(state, 'all');
      });
    } finally {
      await ctx.close();
    }
  });
});

async function visitNarrow(
  browser: Browser,
  role: 'admin' | 1 | 5 | 6,
  path: string,
  read: (page: Page) => Promise<void>,
  language = 'en',
) {
  const ctx = await session(browser, role, language);
  const origin = role === 'admin' ? fixture().admin_url : fixture().user_url;
  try {
    const page = await ctx.newPage();
    await page.setViewportSize({ width: 320, height: 840 });
    await page.goto(origin + path);
    await read(page);
  } finally {
    await ctx.close();
  }
}

test.describe('narrow navigation', () => {
  async function exerciseTabs(tabs: Locator, next: string, first: string) {
    await expectWholeWords(tabs);
    await expectControlsInFrame(tabs, '[role="tablist"]');
    for (const name of [next, first]) {
      const tab = tabs.filter({ hasText: name });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
    }
  }

  test('game titles and first-clear units stay together beside the settings button', async ({
    browser,
  }) => {
    await visitNarrow(
      browser,
      'admin',
      '/games',
      async (page) => {
        const rows = page.locator('.admin-game-row');
        const game = rows.filter({ hasText: '回合制' });
        await expect(game).toBeVisible();
        await expect(rows.locator('p').filter({ hasText: '游戏积分' }).first()).toBeVisible();
        await expectWholeWords(rows.locator('h2, p'), '测试|游戏积分');
        await expectControlsInFrame(rows.locator(':scope > .nb-btn'), '.admin-game-row');
        const button = game.locator(':scope > .nb-btn');
        await button.click();
        await expect(button).toHaveAttribute('aria-expanded', 'true');
      },
      'zh',
    );
  });

  test('activity links retain the schedule and pool destinations', async ({ browser }) => {
    await visitNarrow(browser, 'admin', '/activities', async (page) => {
      const links = page.locator('.activity-index a');
      await expect(links).toHaveCount(4);
      await withEnlargedView(page, 320, 'page', async () => {
        await expectWholeWords(links);
        await expectControlsInFrame(links, '.activity-index');
        for (const id of ['thursday', 'pools']) {
          await page.locator(`.activity-index a[href="#${id}"]`).click();
          await expect(page.locator(`#${id}`)).toBeInViewport();
        }
      });
    });
  });

  for (const role of [1, 'admin'] as const) {
    test(`announcement title and empty results for ${role}`, async ({ browser }) => {
      await visitNarrow(browser, role, '/announcements', async (page) => {
        const heading = page.locator('main .nb-page-header');
        if (role === 'admin') {
          // A previous task may have left an unpublished draft in this fixture.
          const title = randomUUID();
          const search = page.getByRole('searchbox', {
            name: common.common.announcementTitleSearch,
            exact: true,
          });
          await search.fill(title);
          const request = page.waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              url.pathname === '/admin/api/announcements' && url.searchParams.get('title') === title
            );
          });
          await search.press('Enter');
          const result = await request;
          expect(result.status()).toBe(200);
          expect((await result.json()).data).toEqual([]);
          await expect(search).toHaveValue(title);
        }
        const empty = page.locator('main .empty-state');
        await expect(empty).toBeVisible();
        for (const mode of ['page', 'both'] as const) {
          await withEnlargedView(page, 320, mode, async () => {
            await expectWholeWords(heading.locator('h1, .nb-page-header__description'));
            await expectWholeWords(empty.locator('h2, p'));
            await expectControlsInFrame(empty.locator('h2, p'), '.empty-state');
          });
        }
      });
    });
  }

  test('the steward can open and close wildcard rules with the keyboard', async ({ browser }) => {
    await visitNarrow(browser, 6, '/steward/endpoints', async (page) => {
      const summary = page
        .locator('main .nb-fold > summary')
        .filter({ hasText: 'Wildcard tag rules' });
      await withEnlargedView(page, 320, 'page', async () => {
        await expectWholeWords(summary);
        const details = summary.locator('..');
        await expect(details).toHaveJSProperty('open', false);
        await summary.press('Enter');
        await expect(details).toHaveJSProperty('open', true);
        await summary.press('Space');
        await expect(details).toHaveJSProperty('open', false);
        await expect(summary).toBeFocused();
      });
    });
  });

  test('a steward can expand a long donation note after it wraps', async ({ browser }) => {
    await visitNarrow(browser, 6, '/steward?tab=charity', async (page) => {
      const notes = page.locator('.charity-donation-summary .nb-text-summary-action summary');
      await withEnlargedView(page, 320, 'page', async () => {
        await expectWholeWords(notes);
        const note = notes.first();
        const details = note.locator('..');
        const body = details.locator(':scope > .nb-fold__body');
        await note.click();
        await expect(body).toBeVisible();
        await note.click();
        await expect(body).toBeHidden();
      });
    });
  });

  test('the records links keep their labels and current page', async ({ browser }) => {
    await visitNarrow(browser, 1, '/logs', async (page) => {
      const links = page.locator('main .records-tabs a');
      await expect(links).toHaveCount(4);
      await withEnlargedView(page, 320, 'both', async () => {
        await expectWholeWords(links);
        await expectControlsInFrame(links, '.records-tabs');
        for (const name of ['Issues', 'Calls']) {
          const link = links.filter({ hasText: name });
          await link.click();
          await expect(link).toHaveAttribute('aria-current', 'page');
        }
      });
    });
  });

  test('review labels and the current view survive changes of tab', async ({ browser }) => {
    await visitNarrow(browser, 6, '/steward?tab=risk&audit_tab=rules', async (page) => {
      await withEnlargedView(page, 320, 'both', async () => {
        await exerciseTabs(
          page.locator('main .review-tabs [role=tab]'),
          'Account review',
          'Thresholds',
        );
      });
    });
  });

  test('an illustrated background leaves room for donations and issue history', async ({
    browser,
  }) => {
    const context = await session(browser, 1);
    try {
      const page = await context.newPage();
      await page.route('**/api/appearance', (route) =>
        route.fulfill({
          json: {
            selected: 'heart-moment',
            visible: ['default', 'heart-moment'],
            unlocked: ['default', 'heart-moment'],
            updated_at: null,
            moment: 'cover:permanent',
            moments: ['cover:permanent'],
          },
        }),
      );
      const origin = fixture().user_url;
      await page.goto(origin + '/charity');
      await expect(page.locator('html')).toHaveAttribute('data-appearance', 'heart-moment');
      await withEnlargedView(page, 280, 'both', async () => {
        const tabs = page.getByRole('tablist', { name: userCopy.user.charity.sections });
        const labels = tabs.getByRole('tab');
        await expectWholeWords(labels);
        await expectControlsInFrame(labels, '[role=tablist]');
        await labels.first().press('ArrowRight');
        await expect(labels.nth(1)).toBeFocused();
        await expect(labels.nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(page).toHaveURL(/tab=donations/);
        await page.goBack();
        await expect(labels.first()).toHaveAttribute('aria-selected', 'true');
      });
      await page.goto(origin + '/issues');
      await expect(page.locator('html')).toHaveAttribute('data-appearance', 'heart-moment');
      await withEnlargedView(page, 280, 'both', async () => {
        const tabs = page.getByRole('tablist', { name: userCopy.user.issues.stateLabel });
        await exerciseTabs(tabs.getByRole('tab'), 'Closed history', 'Current');
        await page.goBack();
        await expect(page).toHaveURL(/state=closed/);
        await expect(tabs.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true');
      });
    } finally {
      await context.close();
    }
  });

  for (const role of [5, 6, 'admin'] as const) {
    test(`charity workspace tabs stay readable at high zoom for ${role}`, async ({ browser }) => {
      const path = role === 'admin' ? '/charity' : '/steward?tab=charity';
      await visitNarrow(browser, role, path, async (page) => {
        const tabs = page.locator('.charity-management > .nb-tabs-root > [role=tablist]');
        await withEnlargedView(page, 280, 'both', async () => {
          const labels = tabs.getByRole('tab');
          await expectWholeWords(labels);
          await expectControlsInFrame(labels, '[role=tablist]');
          await labels.first().press('ArrowRight');
          await expect(labels.nth(1)).toHaveAttribute('aria-selected', 'true');
          await expect(labels.nth(1)).toBeFocused();
          await labels.nth(1).press('Home');
          await expect(labels.first()).toHaveAttribute('aria-selected', 'true');
          await expect(labels.first()).toBeFocused();
        });
      });
    });
  }

  test('the charity explanations and donation tabs stay readable', async ({ browser }) => {
    await visitNarrow(browser, 1, '/charity', async (page) => {
      const summaries = page.locator('main .economy-charity-sidebar .nb-fold > summary');
      await withEnlargedView(page, 320, 'both', async () => {
        await expectWholeWords(summaries);
        const rules = summaries.filter({ hasText: 'How ranks work' });
        await rules.click();
        await expect(rules.locator('..')).toHaveJSProperty('open', true);
        await rules.click();
        await expect(rules.locator('..')).toHaveJSProperty('open', false);
        const tabs = page.getByRole('tablist', { name: userCopy.user.charity.sections });
        await exerciseTabs(tabs.getByRole('tab'), 'My donations', 'Shared models');
      });
    });
  });

  test('the charity ranking keeps its privacy note, empty message and refresh action readable', async ({
    browser,
  }) => {
    await visitNarrow(browser, 1, '/charity', async (page) => {
      const panel = page.locator('.economy-charity-sidebar .progression-ranking');
      const empty = panel.locator('.rank-empty');
      await expect(empty).toBeVisible();
      await withEnlargedView(page, 320, 'both', async () => {
        const refresh = panel.locator('.rank-heading__top button');
        await expectWholeWords(
          panel.locator('.rank-heading__top, .rank-privacy .nb-toggle__text, .rank-empty p'),
        );
        await expectControlsInFrame(empty.locator('p'), '.rank-empty');
        const result = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/charity/leaderboard' &&
            response.request().method() === 'GET',
        );
        await refresh.click();
        expect((await result).ok()).toBe(true);
        await expect(empty).toBeVisible();
      });
    });
  });

  test('idle cards and both game ranking messages stay inside the phone', async ({ browser }) => {
    await visitNarrow(browser, 1, '/games', async (page) => {
      await expect(page.locator('#game-rankings .rank-empty')).toHaveCount(2);
      await withEnlargedView(page, 320, 'both', async () => {
        await expectWholeWords(page.locator('#game-rankings .rank-empty p'));
      });
      await page.goto(fixture().user_url + '/games/blackjack');
      const card = page.locator('.bj-idle > span');
      await expect(card).toBeVisible();
      await withEnlargedView(page, 320, 'both', async () => {
        await expectControlsInFrame(card, '.bj-idle');
        await expectWholeWords(page.locator('.progression-ranking:visible .rank-empty p'));
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBeLessThanOrEqual(1);
      });
    });
  });

  test('the waiting table has room for its title on a short portrait phone', async ({
    browser,
  }) => {
    await visitNarrow(browser, 1, '/games/blackjack', async (page) => {
      const idle = page.locator('.bj-idle');
      await expect(idle).toBeVisible();
      for (const [width, height] of [
        [320, 568],
        [375, 667],
        [568, 320],
        [320, 568],
      ] as const) {
        await page.setViewportSize({ width, height });
        await expectWholeWords(idle.locator('h2'));
        await expectControlsInFrame(idle.locator(':scope > span, h2'), '.bj-idle');
        if (height > width) await expectWholeWords(idle.locator('p'));
      }
    });
  });

  for (const game of ['blackjack', 'bidding', 'likes']) {
    test(`the ${game} heading keeps its words together with enlarged type`, async ({ browser }) => {
      await visitNarrow(browser, 1, '/games/' + game, async (page) => {
        const heading = page.locator('main h1');
        await expect(heading).toBeVisible();
        await withEnlargedView(page, 320, 'both', async () => {
          await expectWholeWords(heading);
          await expectControlsInFrame(heading, 'header');
        });
      });
    });
  }

  test('all three gacha tabs are readable and can return to the pool', async ({ browser }) => {
    await visitNarrow(browser, 1, '/activities/gacha', async (page) => {
      const tabs = page.locator('main .gacha-topbar [role=tab]');
      await withEnlargedView(page, 320, 'both', async () => {
        await exerciseTabs(tabs, 'Collection', 'Summon');
        await exerciseTabs(tabs, 'Mystery shop', 'Summon');
      });
    });
  });
});

test.describe('secondary forms', () => {
  const agent = common.common.agent;
  const policy = common.common.endpointPolicies;

  async function chooseLongest(picker: Locator) {
    const items = picker.locator('option:not([value=""])');
    await items.first().waitFor({ state: 'attached' });
    const selected = await items.evaluateAll(
      (options) =>
        options
          .map((node) => {
            const option = node as HTMLOptionElement;
            return { label: option.label, value: option.value };
          })
          .sort((a, b) => b.label.length - a.label.length)[0]!,
    );
    await picker.selectOption(selected.value);
    return selected;
  }

  for (const steward of [true, false]) {
    test(`the selected ${steward ? 'steward' : 'interlocutor'} survives an empty search`, async ({
      browser,
    }) => {
      await visitNarrow(
        browser,
        'admin',
        '/ai?ai_tab=' + (steward ? 'settings' : 'memories'),
        async (page) => {
          if (steward) await openFold(page, agent.drivers.individual);
          const search = page.getByRole('searchbox', {
            name: steward ? agent.drivers.stewardSearch : agent.memoryOwnerSearch,
            exact: true,
          });
          const picker = page.getByRole('combobox', {
            name: steward ? agent.drivers.steward : agent.memoryOwner,
            exact: true,
          });
          const target = await chooseLongest(picker);
          await readChoice(picker, target.value);
          const help = steward ? agent.drivers.stewardHint : agent.memoryOwnerPlaceholder;
          await expect(search).toHaveAccessibleDescription(help);
          await search.fill('zero-results-for-this-name');
          await expect(page.getByText(agent.noOperatorMatches, { exact: true })).toBeVisible();
          await expect(search).toHaveAccessibleDescription(help);
          await expect(picker.locator('option:checked')).toContainText(target.label);
          await withEnlargedView(page, 320, 'page', () => readChoice(picker, target.value));
          await search.clear();
          await expect(picker.locator('option:checked')).toHaveText(target.label);
        },
      );
    });
  }

  for (const language of ['zh', 'en'] as const) {
    test(`copying both login commands preserves each line and keeps feedback legible in ${language}`, async ({
      browser,
    }) => {
      await visitNarrow(
        browser,
        'admin',
        '/ai?ai_tab=settings&ai_settings=accounts',
        async (page) => {
          const copy = language === 'zh' ? commonZh.common : common.common;
          const fold = await openFold(page, copy.agent.drivers.signIn);
          await page.evaluate(() => {
            Object.defineProperty(navigator, 'clipboard', {
              configurable: true,
              value: {
                writeText: async (text: string) => {
                  document.documentElement.dataset.copied = text;
                },
              },
            });
          });
          const examples = fold.locator('li > div').filter({ has: page.locator('pre') });
          await expect(examples).toHaveCount(2);
          for (const example of await examples.all()) {
            const action = example.getByRole('button');
            const command = await example.locator('pre').innerText();
            await expect(action).toHaveText(copy.copy);
            await expectSingleLineActions(action);
            await action.click();
            await expect(page.locator('html')).toHaveAttribute('data-copied', command);
            await expect(action).toHaveText(copy.copied);
            await expectSingleLineActions(action);
          }
        },
        language,
      );
    });
  }

  test('local connection setup retains its account choice and shows the full target filename', async ({
    browser,
  }) => {
    await visitNarrow(
      browser,
      'admin',
      '/ai?ai_tab=settings&ai_settings=accounts',
      async (page) => {
        const fold = await openFold(page, agent.drivers.signIn);
        const account = fold.getByRole('combobox', { name: agent.drivers.loginAccount });
        const steps = fold.locator('ol');
        const target = steps.getByRole('button', { name: agent.drivers.downloadTarget });
        const upload = steps.locator('input[type=file]');
        const apply = steps.getByRole('button', { name: agent.drivers.importConnection });
        await expectControlsInFrame(target, 'li');
        await readChoice(account, 'same');
        await account.selectOption('new');
        await readChoice(account, 'new');
        for (const mode of ['page', 'both'] as const) {
          await withEnlargedView(page, 320, mode, async () => {
            await readChoice(account, 'new');
            await expectControlsInFrame(
              steps.locator('button:visible, input[type=file]:visible'),
              'li',
            );
            await expectControlsInFrame(page.locator('main .agent-time:visible'), 'main');
          });
        }
        await expect(apply).toBeDisabled();
        const name = 'local-only-connection-example-with-a-long-name.json';
        await upload.setInputFiles({
          name,
          mimeType: 'application/json',
          buffer: Buffer.from('{}'),
        });
        await expect(steps.getByText(name, { exact: true })).toBeVisible();
        await upload.setInputFiles([]);
        await expect(apply).toBeDisabled();
        await account.selectOption('same');
        await readChoice(account, 'same');
      },
    );
  });

  for (const role of ['admin', 6] as const) {
    test(`the endpoint connector and backoff choices remain identifiable for ${role}`, async ({
      browser,
    }) => {
      await visitNarrow(browser, role, '/endpoint-policies', async (page) => {
        await page.getByRole('button', { name: policy.configureEndpoint, exact: true }).click();
        const connector = page.getByRole('combobox', { name: policy.connector });
        await readChoice(connector, '');
        const selected = await chooseLongest(connector);
        await withEnlargedView(page, 320, 'page', () => readChoice(connector, selected.value));
        await connector.selectOption('');
        await readChoice(connector, '');
        await page.goBack();
        await page.getByRole('button', { name: policy.edit, exact: true }).first().click();
        const add = page.getByRole('button', { name: policy.addRule, exact: true });
        await add.click();
        const rule = page.locator('.endpoint-policy-rule').last();
        const match = rule.locator('select:has(option[value=message])');
        const period = rule.locator('select:has(option[value=auto])');
        const value = rule.locator('input');
        await expect(match).toHaveValue('code');
        await value.fill('locally-typed');
        await withEnlargedView(page, 320, 'page', async () => {
          await match.selectOption('message');
          await readChoice(match, 'message');
          for (const option of ['five_hour', 'day', 'week', 'month', 'auto']) {
            await period.selectOption(option);
            await readChoice(period, option);
            await expect(value).toHaveValue('locally-typed');
          }
        });
      });
    });
  }

  test('a calculation change only clears the amount of the edited currency', async ({
    browser,
  }) => {
    await visitNarrow(browser, 'admin', '/inactivity-policy', async (page) => {
      await page.getByText('Enable credit decay', { exact: true }).click();
      const assets = page.locator('.inactivity-asset');
      await expect(assets).toHaveCount(2);
      const general = assets.first();
      const game = assets.last();
      for (const asset of [general, game]) {
        if (!(await asset.locator('select').count())) await asset.locator('.nb-toggle').click();
      }
      const mode = general.locator('select');
      const amount = general.getByLabel('Decay per period');
      const floor = general.getByLabel('Balance floor');
      const other = game.getByLabel('Decay per period');
      await amount.fill('11');
      await floor.fill('2');
      await other.fill('9');
      await withEnlargedView(page, 390, 'page', async () => {
        await readChoice(mode, 'percent');
        await mode.selectOption('fixed');
        await readChoice(mode, 'fixed');
        await expect(amount).toHaveValue('');
        await expect(floor).toHaveValue('2');
        await expect(game.locator('select')).toHaveValue('percent');
        await expect(other).toHaveValue('9');
      });
    });
  });
});

test.describe('nested management controls', () => {
  for (const role of ['admin', 6] as const) {
    test(`template reference filters preserve the new model draft for ${role}`, async ({
      browser,
    }) => {
      const ctx = await session(browser, role, 'zh');
      try {
        const page = await ctx.newPage();
        const base =
          role === 'admin'
            ? fixture().admin_url + '/charity?'
            : fixture().user_url + '/steward?tab=charity&';
        await page.goto(base + 'charity_section=models&model_workspace=new');
        const editor = page.locator('main .charity-model-editor');
        const copy = commonZh.common.workflow;
        const provider = editor.locator('.nb-fields input:not([type])').first();
        await provider.fill('local-draft');
        await editor.getByRole('button', { name: copy.openPriceReference, exact: true }).click();
        const templates = await openFold(editor, copy.templates);
        const status = templates.getByLabel(copy.templateState, { exact: true });
        await withEnlargedView(page, 320, 'both', async () => {
          await readChoice(status, 'enabled');
          for (const value of ['disabled', 'all', 'enabled']) {
            await status.selectOption(value);
            await readChoice(status, value);
            await expect(provider).toHaveValue('local-draft');
          }
        });
        const search = templates.getByRole('searchbox');
        await search.fill('no matching price');
        await search.press('Enter');
        await expect(status).toHaveValue('enabled');
        await expect(provider).toHaveValue('local-draft');
      } finally {
        await ctx.close();
      }
    });
  }

  for (const source of ['default', 'additional'] as const) {
    test(`shows the complete output parameter on the ${source} driver`, async ({ browser }) => {
      const ctx = await session(browser, 'admin');
      try {
        const page = await ctx.newPage();
        const copy = common.common.agent;
        await page.goto(fixture().admin_url + '/ai?ai_tab=settings');
        const main = page.locator('main');
        if (source === 'additional') {
          await main.getByRole('button', { name: copy.drivers.addSource, exact: true }).click();
          const type = main.getByLabel(copy.drivers.provider, { exact: true }).first();
          await type.selectOption('chat_completions');
          await withEnlargedView(page, 320, 'page', () => readChoice(type, 'chat_completions'));
        }
        const panel =
          source === 'default'
            ? await openFold(main, copy.drivers.defaultDriver)
            : main.locator('.agent-source-editor').first();
        const advanced = await openFold(panel, copy.advanced);
        const param = advanced.getByLabel(copy.tokenParameter, { exact: true });
        for (const width of [1280, 320]) {
          await page.setViewportSize({ width, height: 844 });
          for (const value of ['max_completion_tokens', 'max_tokens']) {
            await param.selectOption(value);
            await readChoice(param, value);
          }
        }
        await withEnlargedView(page, 320, 'both', async () => {
          await param.selectOption('max_completion_tokens');
          await readChoice(param, 'max_completion_tokens');
          await expectControlsInFrame(param, '.nb-field');
          await expectWholeWords(
            advanced
              .locator('.nb-wrapping-select__label')
              .filter({ hasText: 'max_completion_tokens' }),
          );
        });
        if (source === 'default') {
          const effort = panel.getByLabel(copy.reasoningEffort.label, { exact: true });
          await effort.selectOption('medium');
          await withEnlargedView(page, 320, 'both', () => readChoice(effort, 'medium'));
        }
      } finally {
        await ctx.close();
      }
    });
  }

  test('the model lookup still fits when its label includes saving', async ({ browser }) => {
    const ctx = await session(browser, 'admin');
    try {
      const page = await ctx.newPage();
      const copy = common.common.agent;
      await page.goto(fixture().admin_url + '/ai?ai_tab=settings');
      const driver = await openFold(page, copy.drivers.defaultDriver);
      const row = driver.locator('.agent-template-row');
      const model = row.locator('input:not([type=hidden])').first();
      const initial = await model.inputValue();
      for (const changed of [false, true]) {
        if (changed) await model.fill('local-model-123');
        const action = row.getByRole('button', {
          name: changed ? copy.saveAndDiscover : copy.discoverModels,
          exact: true,
        });
        await expect(action).toBeVisible();
        await withEnlargedView(page, 320, 'page', async () => {
          await expectControlsInFrame(action, '.agent-template-row');
          // A long value can scroll inside its own editable field.
          await expectControlsInFrame(row.locator('.nb-field'), '.agent-template-row');
          await expect(model).toHaveValue(changed ? 'local-model-123' : initial);
          await expectWholeWords(action);
          expect(
            await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth),
          ).toBeLessThanOrEqual(1);
        });
      }
    } finally {
      await ctx.close();
    }
  });

  test('message roles stay visible and follow their content when moved', async ({ browser }) => {
    const ctx = await session(browser, 'admin', 'zh');
    try {
      const page = await ctx.newPage();
      const copy = commonZh.common.agent;
      await page.goto(fixture().admin_url + '/ai?ai_tab=settings&ai_settings=conversation');
      const mode = page.getByLabel(copy.autoMode, { exact: true });
      await mode.selectOption('preview');
      await withEnlargedView(page, 320, 'both', () => readChoice(mode, 'preview'));
      await page.setViewportSize({ width: 390, height: 844 });
      const templates = await openFold(page, copy.templates);
      const rows = templates.locator('.agent-template-list').first().locator(':scope > li');
      const role = (n: number) => rows.nth(n).getByLabel(copy.messageRole, { exact: true });
      await role(0).selectOption('assistant');
      await readChoice(role(0), 'assistant');
      const content = await rows.nth(0).locator('textarea').inputValue();
      await rows
        .nth(0)
        .getByRole('button', { name: commonZh.common.connections.moveDown, exact: true })
        .click();
      await readChoice(role(1), 'assistant');
      await expect(rows.nth(1).locator('textarea')).toHaveValue(content);
      await rows
        .nth(1)
        .getByRole('button', { name: commonZh.common.connections.moveUp, exact: true })
        .click();
      await readChoice(role(0), 'assistant');
      await expect(mode).toHaveValue('preview');
    } finally {
      await ctx.close();
    }
  });

  test('request filters show their applied values alongside operator guidance', async ({
    browser,
  }) => {
    const ctx = await session(browser, 'admin');
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().admin_url + '/ai?ai_tab=requests');
      const bar = page.locator('main .nb-filter');
      const copy = common.common.agent;
      const actor = bar.getByLabel(copy.actor, { exact: true });
      const params = () => new URL(page.url()).searchParams;
      const filters = [
        [copy.source, 'steward_chat', 'ai_source'],
        [copy.status, 'interrupted', 'ai_state'],
        [copy.requestKind, 'compaction', 'ai_kind'],
      ] as const;
      const reveal = async () => {
        if (!(await bar.getByLabel(copy.source, { exact: true }).isVisible()))
          await bar.locator('summary').click();
      };
      await actor.fill('123');
      await actor.press('Enter');
      await expect.poll(() => params().get('ai_actor')).toBe('123');
      await withEnlargedView(page, 320, 'both', async () => {
        await expect(actor).toHaveAccessibleDescription(copy.actorHelp);
        await expect(bar.getByText(copy.actorHelp, { exact: true })).toBeVisible();
        await reveal();
        for (const [label, value, param] of filters) {
          const select = bar.getByLabel(label, { exact: true });
          await select.selectOption(value);
          await readChoice(select, value);
          expect(params().get(param)).toBe(value);
        }
        expect(params().get('ai_actor')).toBe('123');
      });
      await page.reload();
      await expect(actor).toHaveValue('123');
      await reveal();
      for (const [label, value] of filters)
        await expect(bar.getByLabel(label, { exact: true })).toHaveValue(value);
      await bar.getByRole('button', { name: common.common.resetFilter, exact: true }).click();
      await expect(actor).toHaveValue('');
      for (const [, , param] of filters) expect(params().has(param)).toBe(false);
      await page.goBack();
      await expect(actor).toHaveValue('123');
      for (const [, value, param] of filters) expect(params().get(param)).toBe(value);
      await actor.fill('456');
      await reveal();
      await bar.getByLabel(copy.source, { exact: true }).selectOption('admin_chat');
      await expect(actor).toHaveValue('456');
      await expect.poll(() => params().get('ai_source')).toBe('admin_chat');
      expect(params().get('ai_actor')).toBe('123');
      await page.reload();
      await expect(actor).toHaveValue('123');
    } finally {
      await ctx.close();
    }
  });
});

test.describe('narrow management filters', () => {
  test('report protocols stay readable when a longer name is selected', async ({ browser }) => {
    const ctx = await session(browser, 1);
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().user_url + '/report');
      const form = page.locator('main form:has(textarea[name=secret])');
      const protocol = form.locator('select');
      await expect(protocol).toHaveValue('openai-compatible');
      for (const mode of ['page', 'both'] as const) {
        await withEnlargedView(page, 320, mode, async () => {
          for (const value of ['openai-compatible', 'anthropic-compatible', 'google-gemini']) {
            await protocol.selectOption(value);
            await readChoice(protocol, value);
            await expectWholeWords(form.locator('.nb-wrapping-select__label'));
          }
          await expectWholeWords(form.locator('.nb-field--span .nb-field__label'));
          await expect(form.locator('textarea[name=secret]')).toHaveValue('');
          const note = form.locator('textarea[name=note]');
          await note.fill('local draft');
          await form.locator('button[type=button].nb-btn--secondary').click();
          await expect(note).toHaveValue('');
          await readChoice(protocol, 'google-gemini');
        });
      }
    } finally {
      await ctx.close();
    }
  });

  test('removing one availability chip preserves the other filters and back navigation', async ({
    browser,
  }) => {
    const ctx = await session(browser, 1);
    try {
      const page = await ctx.newPage();
      await page.goto(fixture().user_url + '/charity');
      const filter = page.locator('.economy-catalog-filters .nb-filter');
      const copy = userCopy.user.charity;
      const actual = filter.getByLabel(copy.catalog.availabilityFilter, { exact: true });
      const mine = filter.getByLabel(copy.catalog.mySupply, { exact: true });
      const byLevel = filter.getByLabel(copy.catalog.accessFilter, { exact: true });
      const remove = filter.getByRole('button', {
        name: copy.presentation.removeAvailability,
        exact: true,
      });
      const reveal = async () => {
        if (!(await actual.isVisible())) await filter.locator('.nb-filter__more > summary').click();
        await expect(actual).toBeVisible();
      };
      await expect(remove).toBeVisible();
      await withEnlargedView(page, 320, 'both', async () => {
        await reveal();
        await readChoice(actual, 'true');
        await readChoice(mine, 'all');
        await expectWholeWords(filter.locator('.nb-wrapping-select__label, .nb-chip'));
        await expectWholeWords(page.locator('.rank-privacy .nb-toggle__text strong'));
        await mine.selectOption('false');
        await readChoice(mine, 'false');
        await remove.click();
        await expect(remove).toHaveCount(0);
        await reveal();
        await readChoice(actual, 'all');
        await readChoice(mine, 'false');
        await readChoice(byLevel, 'true');
        await page.goBack();
        await expect(remove).toBeVisible();
        await reveal();
        await readChoice(actual, 'true');
        await readChoice(mine, 'false');
        await readChoice(byLevel, 'true');
      });
    } finally {
      await ctx.close();
    }
  });

  test('stewards can read endpoint tags and action labels in narrow panels', async ({
    browser,
  }) => {
    const ctx = await session(browser, 6);
    try {
      const page = await ctx.newPage();
      for (const [path, selector] of [
        ['?tab=charity', '.charity-donation-summary .nb-actions .nb-badge--warn'],
        ['/endpoints', '.endpoint-tag-badges .nb-badge--warn'],
        ['?tab=risk&audit_tab=rules', '.review-section-line .nb-btn'],
        ['?tab=maintenance', '.nb-form-actions__buttons .nb-btn--danger'],
        ['?tab=announcements', '.nb-filter__search .nb-field__label'],
      ] as const) {
        await page.goto(fixture().user_url + '/steward' + path);
        const item = page.locator('main ' + selector + ':visible').first();
        await expect(item).toBeVisible();
        for (const mode of ['page', 'both'] as const) {
          await withEnlargedView(page, 320, mode, async () => {
            await expectWholeWords(item);
            await expectControlsInFrame(item, 'main');
          });
        }
      }
    } finally {
      await ctx.close();
    }
  });

  for (const role of ['admin', 6] as const) {
    test(`enabled status stays legible with a model search for ${role}`, async ({ browser }) => {
      const ctx = await session(browser, role);
      try {
        const page = await ctx.newPage();
        const start =
          role === 'admin'
            ? fixture().admin_url + '/charity?charity_section=models'
            : fixture().user_url + '/steward?tab=charity&charity_section=models';
        await page.goto(start);
        const enabled = page.locator('main .nb-filter').getByRole('combobox', {
          name: common.common.status,
          exact: true,
        });
        const search = page.locator('main .nb-filter input[type=search]').first();
        const params = () => new URL(page.url()).searchParams;
        await withEnlargedView(page, 320, 'both', async () => {
          await readChoice(enabled, '');
          await enabled.selectOption('true');
          await readChoice(enabled, 'true');
          await search.fill('review');
          await search.press('Enter');
          await expect.poll(() => params().get('model_q')).toBe('review');
          expect(params().get('model_enabled')).toBe('true');
          await enabled.selectOption('false');
          await readChoice(enabled, 'false');
          expect(params().get('model_enabled')).toBe('false');
          expect(params().get('model_q')).toBe('review');
          expect(params().get('models_page')).toBe('1');
          await enabled.selectOption('');
          await readChoice(enabled, '');
          expect(params().has('model_enabled')).toBe(false);
          await expect(search).toHaveValue('review');
        });
      } finally {
        await ctx.close();
      }
    });

    test(`price template status displays all three choices for ${role}`, async ({ browser }) => {
      const ctx = await session(browser, role, 'zh');
      try {
        const page = await ctx.newPage();
        const url =
          role === 'admin'
            ? fixture().admin_url + '/charity?'
            : fixture().user_url + '/steward?tab=charity&';
        await page.goto(url + 'charity_section=templates');
        const status = page.getByLabel(commonZh.common.workflow.templateState, { exact: true });
        await withEnlargedView(page, 320, 'both', async () => {
          await readChoice(status, 'all');
          for (const key of ['disabled', 'enabled', 'all']) {
            await status.selectOption(key);
            await readChoice(status, key);
            expect(new URL(page.url()).searchParams.get('template_state')).toBe(key);
          }
        });
      } finally {
        await ctx.close();
      }
    });

    test(`source resets show the selection and the wider action separately for ${role}`, async ({
      browser,
    }) => {
      const ctx = await session(browser, role);
      try {
        const page = await ctx.newPage();
        await page.goto(
          role === 'admin'
            ? fixture().admin_url + '/charity?charity_section=sources'
            : fixture().user_url + '/steward?tab=charity&charity_section=sources',
        );
        const copy = common.common.failureReset;
        const fold = await openFold(page.locator('.charity-source-browser__sources'), copy.title);
        const selectPage = fold.getByRole('button', { name: copy.selectPage, exact: true });
        const clear = fold.getByRole('button', { name: copy.clear, exact: true });
        const all = fold.getByRole('button', { name: copy.all, exact: true });
        const available = fold.locator('input[type=checkbox]:enabled');
        const checked = fold.locator('input[type=checkbox]:checked');
        await expect(selectPage).toBeEnabled();
        const list = fold.locator('.failure-reset-choices');
        const checkRows = async () => {
          const rows = list.locator('label.nb-choice-row');
          const count = await available.count();
          expect(count).toBeGreaterThan(2);
          await expectControlsInFrame(rows, '.failure-reset-choices');
          // The list may scroll. Its individual labels must contain the full address.
          expect(
            await rows.evaluateAll((nodes) =>
              nodes
                .filter((row) => row.scrollHeight > row.clientHeight + 1)
                .map((row) => row.textContent),
            ),
          ).toEqual([]);
          for (const index of [0, Math.floor(count / 2), count - 1]) {
            const box = available.nth(index);
            await box.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
            await box.click();
            await expect(box).toBeChecked();
            await expect(checked).toHaveCount(1);
            await box.click();
            await expect(checked).toHaveCount(0);
          }
          await list.evaluate((el) => {
            el.scrollTop = 0;
          });
          await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
        };
        await page.setViewportSize({ width: 320, height: 844 });
        await checkRows();
        await withEnlargedView(page, 320, 'page', async () => {
          await checkRows();
          await expect(clear).toBeDisabled();
          await expectWholeWords(fold.locator('.form-actions button'));
          await expectControlsInFrame(all, '.form-actions');
          await selectPage.click();
          const count = await available.count();
          expect(count).toBeGreaterThan(0);
          await expect(checked).toHaveCount(count);
          await expect(clear).toBeEnabled();
          await clear.click();
          await expect(checked).toHaveCount(0);
          await expect(all).toBeEnabled();
          await expect(page.getByRole('alertdialog')).toHaveCount(0);
        });
      } finally {
        await ctx.close();
      }
    });

    test(`blacklist search keeps its scope visible in both languages for ${role}`, async ({
      browser,
    }) => {
      for (const language of ['en', 'zh'] as const) {
        const ctx = await session(browser, role, language);
        try {
          const page = await ctx.newPage();
          const title = (language === 'en' ? common : commonZh).common.blacklist.search;
          await page.goto(
            role === 'admin'
              ? fixture().admin_url + '/blacklist'
              : fixture().user_url + '/steward?tab=blacklist',
          );
          const bar = page.locator('.blacklist-management .nb-filter');
          const search = bar.getByLabel(title, { exact: true });
          const label = bar.getByText(title, { exact: true });
          await withEnlargedView(page, 320, 'both', async () => {
            await expectControlsInFrame(label, '.nb-field');
            await expectWholeWords(label);
            if (await search.getAttribute('placeholder')) await assertReadablePlaceholder(search);
            await search.fill('sample');
            await search.press('Enter');
            await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('sample');
            await expect(label).toBeVisible();
            await expect(search).toHaveValue('sample');
            await page.goBack();
            await expect(search).toHaveValue('');
          });
        } finally {
          await ctx.close();
        }
      }
    });
  }
});

test.describe('compact hints', () => {
  for (const role of ['admin', 6] as const) {
    test(`channel and endpoint search guidance survives typing for ${role}`, async ({
      browser,
    }) => {
      const ctx = await session(browser, role);
      try {
        const page = await ctx.newPage();
        const origin = role === 'admin' ? fixture().admin_url : fixture().user_url;
        for (const [path, example] of [
          ['/charity/channel-presets', 'example'],
          ['/endpoint-policies', '127.0.0'],
        ] as const) {
          await page.goto(origin + path);
          const input = page.locator('main .nb-filter input[type=search]').first();
          const help = page
            .locator('main .nb-filter .nb-field:has(input[type=search]) .nb-field__help')
            .first();
          const label =
            path === '/endpoint-policies'
              ? 'Part of the endpoint URL'
              : 'Part of a channel name or primary URL';
          await expect(input).toHaveAccessibleDescription(label);
          await withEnlargedView(page, 320, 'page', async () => {
            await expectControlsInFrame(help, '.nb-field');
            await expectWholeWords(help);
            await input.fill(example);
            await expect(help).toHaveText(label);
            await input.press('Enter');
            await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe(example);
            await expect(input).toHaveValue(example);
            await expect(input).toHaveAccessibleDescription(label);
          });
        }
      } finally {
        await ctx.close();
      }
    });

    test(`model and request examples fit the log filters for ${role}`, async ({ browser }) => {
      const ctx = await session(browser, role);
      try {
        const page = await ctx.newPage();
        await page.goto(
          role === 'admin'
            ? fixture().admin_url + '/logs'
            : fixture().user_url + '/steward?tab=logs',
        );
        const model = page.locator('input[name=charity_model]');
        const request = page.locator('.log-lookup input');
        await assertReadablePlaceholder(model);
        await withEnlargedView(page, 320, 'both', async () => {
          await assertReadablePlaceholder(model);
          await assertReadablePlaceholder(request);
          await model.fill('Sample');
          await model.press('Enter');
          await expect
            .poll(() => new URL(page.url()).searchParams.get('charity_model'))
            .toBe('Sample');
          await expect(model).toHaveValue('Sample');
        });
      } finally {
        await ctx.close();
      }
    });
  }
  for (const language of ['zh', 'en'] as const) {
    test(`model examples include a complete qualified name in ${language}`, async ({ browser }) => {
      const ctx = await session(browser, 1, language);
      try {
        const page = await ctx.newPage();
        await page.goto(fixture().user_url + '/logs');
        const model = page.locator('input[name=model]');
        for (const mode of ['text', 'page', 'both'] as const) {
          await withEnlargedView(page, 320, mode, async () => {
            await assertReadablePlaceholder(model);
            await expect(model).toHaveAttribute('placeholder', /\S+\/\S+$/);
          });
        }
        await page.goto(fixture().user_url + '/debug');
        const fold = await openFold(
          page,
          (language === 'zh' ? userZh : userCopy).user.debug.quickCurl.title,
        );
        const input = fold.locator('form input[type=text]');
        for (const mode of ['text', 'page'] as const) {
          await withEnlargedView(page, 320, mode, async () => {
            await assertReadablePlaceholder(input);
          });
        }
        await withEnlargedView(page, 320, 'both', async () => {
          await assertReadablePlaceholder(input);
          const sample = (await input.getAttribute('placeholder'))!.split(' ').at(-1)!;
          expect(sample).toMatch(/^\S+\/\S+$/);
          const check = fold.locator('form button[type=submit]');
          await input.fill(sample.split('/')[0]!);
          await expect(check).toBeDisabled();
          await input.fill(sample);
          await expect(check).toBeEnabled();
        });
      } finally {
        await ctx.close();
      }
    });
  }
});

for (const role of ['admin', 6] as const) {
  test(`user cards keep the balance and status with the selected account for ${role}`, async ({
    browser,
  }) => {
    const ctx = await session(browser, role, role === 'admin' ? 'en' : 'zh');
    try {
      const page = await ctx.newPage();
      await page.goto(
        role === 'admin'
          ? fixture().admin_url + '/users'
          : fixture().user_url + '/steward?tab=users',
      );
      const table = page.locator('.user-list-table');
      const amounts = table.locator('.user-list-balance .credit-number');
      await expect(amounts.first()).toBeVisible();
      const before = await amounts.allTextContents();
      expect(before[0]).toMatch(/\d/);
      const choices = table.locator('.user-list-selection').getByRole('checkbox');
      for (const mode of ['page', 'text', 'both'] as const) {
        await withEnlargedView(page, 320, mode, async () => {
          await expectControlsInFrame(
            table.locator('.user-list-level, .status-badge, .user-list-balance'),
            'tr',
          );
          await expectControlsInFrame(amounts, '.user-list-balance');
          await expectWholeWords(table.locator('.status-badge'), '[A-Za-z]{3,}|正常|封禁');
          expect(await amounts.allTextContents()).toEqual(before);
          if (mode === 'page' && role === 'admin') {
            for (const index of [0, 1]) await setControlChecked(choices.nth(index), true);
            for (const index of [1, 0]) await setControlChecked(choices.nth(index), false);
          }
        });
      }
      await withEnlargedView(page, 320, 'page', async () => {
        const name = table.locator('.user-list-name').first();
        const selected = await name.innerText();
        await name.click();
        const heading = page.locator('.user-authority__head');
        await expect(heading.getByRole('heading')).toHaveText(selected);
        await heading
          .getByRole('button', {
            name: (role === 'admin' ? common : commonZh).management.users.backToList,
            exact: true,
          })
          .click();
        await expect(name).toHaveText(selected);
        await expect(amounts.first()).toBeVisible();
        expect(await amounts.allTextContents()).toEqual(before);
      });
    } finally {
      await ctx.close();
    }
  });
}

for (const [role, path, scope] of [
  [1, '/account', '.account-activity__heading'],
  [6, '/steward?tab=maintenance', '.nb-panel__head'],
  ['admin', '/settings', '.nb-setting__metadata'],
] as const) {
  test(`enlarged account and configuration labels fit the panel for ${role}`, async ({
    browser,
  }) => {
    const ctx = await session(browser, role);
    try {
      const page = await ctx.newPage();
      await page.goto((role === 'admin' ? fixture().admin_url : fixture().user_url) + path);
      const label = page
        .locator(scope + ' .nb-badge')
        .filter({ visible: true })
        .first();
      await expect(label).toBeVisible();
      const initial = await label.textContent();
      for (const mode of ['page', 'both'] as const) {
        await withEnlargedView(page, 320, mode, async () => {
          await expectControlsInFrame(label, scope);
          await expectWholeWords(label);
          await expect(label).toHaveText(initial!);
          if (role === 'admin') {
            const toggle = page
              .locator('.nb-setting .nb-toggle__text')
              .filter({ visible: true })
              .first();
            await expectControlsInFrame(toggle, '.nb-toggle');
          }
        });
      }
    } finally {
      await ctx.close();
    }
  });
}

test('inactivity policy notes stay readable when opened at high zoom', async ({ browser }) => {
  const ctx = await session(browser, 'admin');
  try {
    const page = await ctx.newPage();
    await page.goto(fixture().admin_url + '/inactivity-policy');
    const summary = page.locator('.inactivity-sidebar details > summary').first();
    await expect(summary).toBeVisible();
    await withEnlargedView(page, 320, 'page', async () => {
      await expectControlsInFrame(summary, '.inactivity-sidebar');
      await summary.click();
      const text = page.locator('.inactivity-sidebar .nb-fold__body').first();
      await expect(text).toBeVisible();
      await expectControlsInFrame(text, '.inactivity-sidebar');
      await expectControlsInFrame(page.locator('.inactivity-sidebar'), '.inactivity-panel');
      await summary.click();
      await expect(text).toBeHidden();
    });
  } finally {
    await ctx.close();
  }
});

for (const language of ['zh', 'en'] as const) {
  test(`administrative records keep full timestamps on a small screen in ${language}`, async ({
    browser,
  }) => {
    const context = await session(browser, 'admin', language);
    try {
      const page = await context.newPage();
      await page.goto(fixture().admin_url + '/management-operations');
      for (const view of ['groups', 'operations']) {
        if (view === 'operations') {
          await page.locator('#management-history-tab-operations').click();
          await expect(page).toHaveURL(/mh_view=operations/);
        }
        // The URL changes before the requested rows replace the previous tab.
        const dates = page.locator(
          `#management-history-results[aria-labelledby="management-history-tab-${view}"] tbody td[data-column="time"] .agent-number`,
        );
        await expect(dates.first()).toBeVisible();
        const values = await dates.allTextContents();
        expect(values[0]).toMatch(/\d:\d\d/);
        for (const mode of ['page', 'text', 'both'] as const) {
          await withEnlargedView(page, 320, mode, async () => {
            await expectControlsInFrame(dates, 'td');
            const refresh = page.locator('.management-history__toolbar > button');
            await expectControlsInFrame(refresh, '.management-history__toolbar');
            await expectWholeWords(refresh, 'Refresh|刷新');
            await expectWholeWords(
              page.locator('#management-history-results tbody td[data-cell="status"] .nb-badge'),
              '成功|拒绝|失败|Succeeded|Rejected|Failed',
            );
            await expectWholeWords(dates, '\\d{1,4}/\\d{1,2}/\\d{1,4}|\\d{2}:\\d{2}');
            expect(await dates.allTextContents()).toEqual(values);
          });
        }
      }
    } finally {
      await context.close();
    }
  });

  test(`both game records keep download and filter hints visible in ${language}`, async ({
    browser,
  }) => {
    const context = await session(browser, 'admin', language);
    try {
      const page = await context.newPage();
      for (const path of ['/games/history', '/games/blackjack/history']) {
        await page.goto(fixture().admin_url + path);
        const download = page.locator('.admin-duel-export .nb-actions > a');
        await expect(download).toBeVisible();
        const address = await download.getAttribute('href');
        expect(address).toBeTruthy();
        for (const mode of ['page', 'both'] as const)
          await withEnlargedView(page, 320, mode, async () => {
            await expectControlsInFrame(download, '.nb-panel__body');
            await expectWholeWords(download, '[A-Za-z]{3,}|下载');
            await expect(download).toHaveAttribute('href', address!);
          });
      }
    } finally {
      await context.close();
    }
  });

  test(`activity amounts keep the full deduction and its unit in ${language}`, async ({
    browser,
  }) => {
    const context = await session(browser, 'admin', language);
    try {
      const page = await context.newPage();
      await page.goto(fixture().admin_url + '/activities');
      const help = page
        .locator('.nb-field__help')
        .filter({ has: page.locator('.nb-amount__unit') })
        .first();
      await help.waitFor({ state: 'attached' });
      const fold = page
        .locator('details:not([open])')
        .filter({ has: page.locator('.nb-field__help .nb-amount__unit') })
        .first();
      if (await fold.count()) await fold.locator(':scope > summary').click();
      await expect(help).toBeVisible();
      const initial = await help.textContent();
      for (const mode of ['page', 'text', 'both'] as const)
        await withEnlargedView(page, 320, mode, async () => {
          await expectControlsInFrame(help, '.nb-field');
          await expectControlsInFrame(help.locator('.credit-number,.nb-amount__unit'), '.nb-field');
          await expectWholeWords(
            help.locator('.nb-amount__unit'),
            '[A-Za-z]{3,}|通用积分|游戏积分',
          );
          expect(await help.textContent()).toBe(initial);
        });
    } finally {
      await context.close();
    }
  });
}

for (const language of ['zh', 'en'] as const) {
  test(`limited activity links fit the header and both lists in ${language}`, async ({
    browser,
  }) => {
    const admin = await session(browser, 'admin', language);
    try {
      const page = await admin.newPage();
      await page.goto(fixture().admin_url + '/limited-activities');
      const links = page.locator('.limited-overview .nb-actions > a');
      await expect(links).toHaveCount(7);
      const header = page.locator('.nb-page-header__actions a');
      await expect(header).toHaveCount(2);
      for (const mode of ['page', 'text', 'both'] as const) {
        await withEnlargedView(page, mode === 'page' ? 390 : 320, mode, async () => {
          await expectControlsInFrame(header, '.nb-page-header');
          await expectControlsInFrame(links, '.limited-overview');
          await expectWholeWords(links, '[A-Za-z]{3,}|服务|奖池|模型|兑换|关卡|期次|保护|恢复');
        });
      }
      await links.nth(3).click();
      await expect(page).toHaveURL(/section=recovery/);
      await page.goBack();
      await expect(links).toHaveCount(7);
      await links.last().click();
      await expect(page).toHaveURL(/\/limited-activities\/fat-fish$/);
    } finally {
      await admin.close();
    }
  });
}

test('gacha management groups prices and lays out one, two and five member rosters', async ({
  browser,
}) => {
  const state = fixture(),
    admin = await session(browser, 'admin');
  try {
    const page = await admin.newPage();
    await page.goto(state.admin_url + '/activities/gacha');
    await page.getByRole('tab', { name: 'Rules and shop', exact: true }).click();
    const costs = page.getByRole('group', { name: 'Chibi card costs', exact: true });
    await visuals(page, 'gacha-shop-groups', costs, async (width) => {
      const n = await costs.getByLabel('N shards per chibi card').boundingBox();
      const r = await costs.getByLabel('R shards per chibi card').boundingBox();
      expect(n && r).toBeTruthy();
      if (width === 1440) expect(Math.abs(n!.y - r!.y)).toBeLessThan(2);
      else expect(r!.y).toBeGreaterThan(n!.y);
    });
    await page.getByRole('tab', { name: 'Limited pools', exact: true }).click();
    await page.getByRole('button', { name: 'New pool', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Limited pool', exact: true });
    const search = dialog.getByRole('searchbox', { name: 'Search cards or themes' });
    for (const count of [1, 2, 5]) {
      await search.fill(count === 1 ? 'n-gemini' : '');
      const groups = await dialog.locator('.gacha-admin-roster').all();
      const match = (
        await Promise.all(
          groups.map(async (item) => ({
            item,
            count: await item.locator(':scope > div > label').count(),
          })),
        )
      ).find((item) => item.count === count);
      expect(match, `catalog includes a ${count}-member theme`).toBeTruthy();
      await visuals(page, `gacha-roster-${count}`, match!.item, async (width) => {
        const grid = match!.item.locator(':scope > div');
        expect(await grid.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        const cards = await grid.locator(':scope > label').evaluateAll((nodes) =>
          nodes.map((node) => {
            const bounds = node.getBoundingClientRect();
            return { y: Math.round(bounds.y), width: bounds.width };
          }),
        );
        if (count === 1) {
          await expect(
            match!.item.getByRole('heading', { name: 'Single-card SP themes' }),
          ).toBeVisible();
          await expect(grid.getByRole('checkbox', { name: /Across the Mirror Sea/ })).toBeVisible();
        } else {
          expect(cards.every((card) => card.width <= (width === 390 ? 160 : 192))).toBe(true);
        }
        if (width === 1440) expect(new Set(cards.map((card) => card.y)).size).toBe(1);
      });
    }
    await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
  } finally {
    await admin.close();
  }
});
