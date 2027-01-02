import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
import type { ModelLimitView } from '../../src/shared/operations/modelLimits';
import {
  clickDisclosure,
  expectControlsInFrame,
  expectSingleLineActions,
  withEnlargedView,
} from '../controls';

interface Cookie {
  Name: string;
  Value: string;
}
interface Fixture {
  admin_url: string;
  user_url: string;
  admin_cookie: Cookie;
  users: { level: number; cookie: Cookie }[];
  management: {
    model_quotas: {
      donation_id: string;
      key_id: string;
      upstream_models: string[];
      model_ids: string[];
    };
  };
}
const copy = common.common.modelLimits;
const fixture = () =>
  JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
test.skip(
  process.env.NONBIRI_MANAGEMENT_BROWSER !== '1',
  'Requires the isolated management fixture.',
);

async function session(
  browser: Browser,
  role: 'admin' | 'owner' | 'caller' | 'steward',
  language: 'en' | 'zh' = 'en',
) {
  const state = fixture();
  const admin = role === 'admin';
  const origin = admin ? state.admin_url : state.user_url;
  const cookie = admin
    ? state.admin_cookie
    : role === 'steward'
      ? state.users.find((user) => user.level === 6)!.cookie
      : state.users.filter((user) => user.level === 1)[role === 'owner' ? 0 : 1]!.cookie;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const origins = new Set([state.admin_url, state.user_url]);
  await context.route('**/*', (route) =>
    origins.has(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort('blockedbyclient'),
  );
  await context.addCookies([
    {
      name: cookie.Name,
      value: cookie.Value,
      domain: new URL(origin).hostname,
      path: admin ? '/admin' : '/api',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await context.addInitScript((locale) => {
    localStorage.setItem('nb.lang', locale);
    localStorage.setItem('nb.theme', 'light');
  }, language);
  return context;
}
async function read<T>(context: BrowserContext, origin: string, path: string): Promise<T> {
  const response = await context.request.get(origin + path, { headers: { Origin: origin } });
  expect(response.status(), path).toBe(200);
  return response.json() as Promise<T>;
}
async function open(page: Page, role: 'admin' | 'owner' | 'steward', language: 'en' | 'zh' = 'en') {
  const { modelLimits: labels, donationDiscovery } = (language === 'zh' ? commonZh : common).common;
  const state = fixture(),
    data = state.management.model_quotas;
  await page.goto(
    role === 'admin'
      ? `${state.admin_url}/charity?charity_section=donations&donation_id=${data.donation_id}`
      : role === 'steward'
        ? state.user_url +
          '/steward?tab=charity&charity_section=donations&donation_id=' +
          data.donation_id
        : `${state.user_url}/charity/donations/${data.donation_id}`,
  );
  await clickDisclosure(page.getByText(labels.title, { exact: true }));
  const fold = page
    .locator('details')
    .filter({ has: page.locator('summary').filter({ hasText: labels.title }) })
    .last();
  const action = fold.getByRole('button', {
    name: role === 'owner' ? labels.view : labels.edit,
    exact: true,
  });
  await expect(action.first()).toBeVisible();
  // Playwright's text matchers normalize spaces, which can hide identical-looking IDs.
  const models = fold.locator('tbody .model-limits__model');
  await expect(models).toHaveCount(data.upstream_models.length);
  expect((await models.allInnerTexts()).sort()).toEqual([...data.upstream_models].sort());
  const size = page.viewportSize()!;
  try {
    for (const [width, scale] of [
      [1440, 1],
      [844, 2],
      [390, 1],
    ] as const) {
      await page.setViewportSize({ width, height: size.height });
      const style = await page.addStyleTag({
        content: `html { font-size: ${scale * 100}% !important }`,
      });
      try {
        await expectSingleLineActions(action, data.upstream_models.length);
        if (width === 390 && role !== 'owner') {
          const names =
            language === 'zh'
              ? [donationDiscovery.one, donationDiscovery.donation]
              : [donationDiscovery.one];
          for (const name of names)
            await expectSingleLineActions(page.getByRole('button', { name, exact: true }));
        }
      } finally {
        await style.evaluate((element) => element.parentNode?.removeChild(element));
      }
    }
  } finally {
    await page.setViewportSize(size);
  }
  return fold;
}
async function choose(fold: Locator, model: string, editable: boolean) {
  const table = fold.getByRole('table', { name: copy.title });
  const index = (await table.locator('tbody .model-limits__model').allInnerTexts()).indexOf(model);
  expect(index).toBeGreaterThanOrEqual(0);
  await table
    .locator('tbody tr')
    .nth(index)
    .getByRole('button', { name: editable ? copy.edit : copy.view, exact: true })
    .click();
  const editor = fold.getByRole('region', { name: model, exact: true });
  await expect(editor).toBeVisible();
  expect(await editor.locator('h3.model-limits__model').innerText()).toBe(model);
  return editor;
}
async function visuals(page: Page, focus: Locator, info: TestInfo, name: string) {
  if (process.env.NONBIRI_VISUAL_DIR)
    mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
  for (const theme of ['light', 'dark'])
    for (const width of [1440, 390]) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await focus.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      for (const input of await focus.locator('input').all()) {
        const box = await input.boundingBox();
        if (box) {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
        }
      }
      await page.screenshot({
        path: process.env.NONBIRI_VISUAL_DIR
          ? resolve(process.env.NONBIRI_VISUAL_DIR, `${name}-${theme}-${width}.png`)
          : info.outputPath(`${name}-${theme}-${width}.png`),
        animations: 'disabled',
      });
    }
}

test('zoomed model quotas keep the model name and return button clear of the station header', async ({
  browser,
}) => {
  for (const role of ['steward', 'owner'] as const) {
    const language = role === 'steward' ? 'zh' : 'en';
    const labels = language === 'zh' ? commonZh.common.modelLimits : copy;
    const context = await session(browser, role, language);
    try {
      const page = await context.newPage();
      const fold = await open(page, role, language);
      const table = fold.getByRole('table', { name: labels.title, exact: true });
      const spaces = table.locator('tbody .nb-upstream-model__spaces');
      await page.emulateMedia({ forcedColors: 'active' });
      await expect(spaces).toHaveJSProperty('textContent', '  ');
      await expect(spaces).not.toHaveCSS('background-image', 'none');
      await page.emulateMedia({ forcedColors: 'none' });
      const launch = table
        .getByRole('button', {
          name: role === 'owner' ? labels.view : labels.edit,
          exact: true,
        })
        .last();
      await page.evaluate(() => {
        document.documentElement.style.zoom = '2';
      });
      for (const size of [
        { width: 568, height: 320 },
        { width: 320, height: 820 },
      ]) {
        await page.setViewportSize(size);
        const header = page.locator('.site-header');
        await expect
          .poll(() => header.evaluate((el) => el.hasAttribute('data-inline')))
          .toBe(size.height === 320);
        await launch.press('Enter');
        const title = fold.getByRole('heading', { level: 3 });
        const back = fold.getByRole('button', { name: labels.back, exact: true });
        await expect(title).toBeFocused();
        await expect(title).toBeInViewport({ ratio: 0.95 });
        await expect(back).toBeInViewport({ ratio: 0.95 });
        if (language === 'zh') await expectSingleLineActions(back);
        await expect
          .poll(() =>
            back.evaluate((button) => {
              const box = button.getBoundingClientRect();
              return button.contains(
                document.elementFromPoint(box.left + box.width / 2, box.top + 3),
              );
            }),
          )
          .toBe(true);
        await back.press('Enter');
        await expect(launch).toBeFocused();
      }
    } finally {
      await context.close();
    }
  }
});

test('a steward cannot submit the open quota editor under a different steward login', async ({
  browser,
}) => {
  const state = fixture();
  const quota = state.management.model_quotas;
  const steward = await session(browser, 'steward');
  const admin = await session(browser, 'admin');
  try {
    const requestPath = `/donations/${quota.donation_id}/keys/${quota.key_id}/model-limits`;
    const snapshot = async () => {
      const limits = await read(
        admin,
        state.admin_url,
        '/admin/api' + requestPath + '?page=1&page_size=10',
      );
      const history = await read<{
        operations: {
          id: string;
          action: string;
          outcome: string;
          code: string;
          succeeded: string;
          actor: { id: string };
        }[];
      }>(admin, state.admin_url, '/admin/api/management-operations?view=operations');
      return {
        limits,
        updates: history.operations.filter((r) => r.action === 'keys.model-limits.update'),
      };
    };
    const page = await steward.newPage();
    const first = await read<{ user: { id: string } }>(steward, state.user_url, '/api/session');
    const fold = await open(page, 'steward');
    const editor = await choose(fold, quota.upstream_models[1]!, true);
    const input = editor.getByLabel(copy.tokens, { exact: true });
    await input.fill((await input.inputValue()) === '115' ? '116' : '115');
    const before = await snapshot();
    // Both reviewers can edit this key. Change the shared login while
    // keeping the first tab's edit and its otherwise valid revision.
    const other = await steward.newPage();
    const cookie = state.users.find((user) => user.level === 5)!.cookie;
    await steward.addCookies([
      {
        name: cookie.Name,
        value: cookie.Value,
        domain: new URL(state.user_url).hostname,
        path: '/api',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
    const second = await read<{ user: { id: string } }>(
      other.context(),
      state.user_url,
      '/api/session',
    );
    expect(second.user.id).not.toBe(first.user.id);
    const writes: string[] = [];
    const path = '/api/steward' + requestPath;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === path && request.method() === 'PUT')
        writes.push(request.headers()['x-expected-user-id'] ?? '');
    });
    const result = page.waitForResponse(
      (r) => new URL(r.url()).pathname === path && r.request().method() === 'PUT',
    );
    await editor.getByRole('button', { name: copy.save, exact: true }).click();
    expect((await result).status()).toBe(409);
    await expect(page.getByText('Your account changed', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Reload page' }).click();
    await expect(page.getByText(copy.title, { exact: true }).first()).toBeVisible();
    expect(writes).toEqual([first.user.id]);
    const after = await snapshot();
    expect(after.limits).toEqual(before.limits);
    const added = after.updates.filter(
      (r) => !before.updates.some((previous) => previous.id === r.id),
    );
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      actor: { id: second.user.id },
      outcome: 'rejected',
      code: 'account_changed',
      succeeded: '0',
    });
  } finally {
    await Promise.all([steward.close(), admin.close()]);
  }
});

test('model quotas preserve another upstream and show the owner read-only amounts', async ({
  browser,
}, info) => {
  const state = fixture(),
    data = state.management.model_quotas;
  const admin = await session(browser, 'admin'),
    owner = await session(browser, 'owner'),
    steward = await session(browser, 'steward'),
    caller = await session(browser, 'caller');
  try {
    const page = await admin.newPage(),
      errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const fold = await open(page, 'admin');
    const path = `/admin/api/donations/${data.donation_id}/keys/${data.key_id}/model-limits`;
    const recurringPath = path.replace('model-limits', 'recurring-limits');
    const recurring = async (model?: string) =>
      (
        await read<{ rules: { mode: string; metric: string; limit: string; interval: string }[] }>(
          admin,
          state.admin_url,
          recurringPath + (model ? '?upstream_model_id=' + encodeURIComponent(model) : ''),
        )
      ).rules;
    const keyRules = await recurring();
    const siblingRules = await recurring(data.upstream_models[1]!);
    const stewardPage = await steward.newPage();
    stewardPage.on('pageerror', (error) => errors.push(error.message));
    const stewardFold = await open(stewardPage, 'steward');
    for (const [index, model] of data.upstream_models.entries()) {
      const managerPage = index === 0 ? page : stewardPage;
      const editor = await choose(index === 0 ? fold : stewardFold, model, true);
      const total = editor.getByLabel(copy.tokens, { exact: true });
      await expect(total).toBeEnabled();
      await withEnlargedView(managerPage, 320, 'text', async () => {
        const credits = editor.getByLabel(copy.credits, { exact: true });
        const before = await credits.inputValue();
        await total.fill('340282366920938463463374607431768211455');
        await credits.fill('340282366920938463463374607431768211.455');
        const readings = editor.locator('.nb-number-entry__reading');
        await expect(readings).toHaveCount(2);
        await expectControlsInFrame(readings, '.model-limits__editor');
        await expect(total.locator('..')).toContainText(
          '340,282,366,920,938,463,463,374,607,431,768,211,455',
        );
        await expect(credits.locator('..')).toContainText(
          '340,282,366,920,938,463,463,374,607,431,768,211.455',
        );
        await credits.fill(before);
        await total.fill('0');
        await expect(readings).toHaveCount(0);
      });
      await total.fill(index === 0 ? '5' : '10');
      if (index === 1) {
        const cumulative = editor.getByRole('button', { name: copy.cumulative, exact: true });
        const recurring = editor.getByRole('button', { name: copy.recurring, exact: true });
        await expect(cumulative).toHaveCSS('text-decoration-line', 'underline');
        await expect(recurring).not.toHaveCSS('text-decoration-line', 'underline');
        await managerPage.emulateMedia({ forcedColors: 'active' });
        await recurring.press('Space');
        await cumulative.focus();
        await expect(total).toBeHidden();
        await expect(recurring).toHaveAttribute('aria-pressed', 'true');
        await expect(recurring).toHaveCSS('text-decoration-line', 'underline');
        await expect(cumulative).not.toHaveCSS('text-decoration-line', 'underline');
        await cumulative.press('Enter');
        await expect(total).toHaveValue('10');
        await managerPage.emulateMedia({ forcedColors: 'none' });
      }
      if (index === 0) {
        const credits = editor.getByLabel(copy.credits, { exact: true });
        await credits.fill('12.3456');
        await expect(editor.getByText(copy.invalidCredits, { exact: true })).toBeVisible();
        await credits.fill('12.345');
        await editor.getByLabel(copy.calls, { exact: true }).fill('20');
      }
      const savePath = index === 0 ? path : path.replace('/admin/api', '/api/steward');
      const saved = managerPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === savePath && response.request().method() === 'PUT',
      );
      await editor.getByRole('button', { name: copy.save, exact: true }).click();
      expect((await saved).status()).toBe(200);
      await expect(editor.getByText(copy.saved, { exact: true })).toBeVisible();
      if (index === 0) {
        await visuals(page, editor, info, 'model-quota-admin');
        const recurringMode = editor.getByRole('button', { name: copy.recurring, exact: true });
        await recurringMode.click();
        await expect(recurringMode).toHaveAttribute('aria-pressed', 'true');
        const rules = editor.getByRole('region', { name: copy.recurringTitle });
        for (const [metric, mode, interval, limit] of [
          ['credits', 'reset', 'day', '3.500'],
          ['calls', 'sliding', '1h', '4'],
        ] as const) {
          await rules.getByRole('button', { name: 'Add recurring rule', exact: true }).click();
          const card = rules.locator('.recurring-limits__rule').last();
          const measure = card.getByLabel('Measure', { exact: true });
          expect(
            await measure
              .locator('option')
              .evaluateAll((nodes) =>
                nodes.map((node) => (node as HTMLOptionElement).value).sort(),
              ),
          ).toEqual(['calls', 'credits', 'input_tokens', 'output_tokens', 'tokens']);
          await measure.selectOption(metric);
          await card.getByLabel('Mode', { exact: true }).selectOption(mode);
          await card.getByLabel('Period', { exact: true }).selectOption(interval);
          if (mode === 'reset')
            await card.getByLabel('Starts at', { exact: true }).selectOption('calendar');
          await card.getByLabel('Limit', { exact: true }).fill(limit);
        }
        const lastRule = rules.locator('.recurring-limits__rule').last();
        await visuals(page, lastRule, info, 'model-quota-recurring');
        const amount = await lastRule.getByLabel('Limit', { exact: true }).boundingBox();
        expect(amount?.width ?? 0).toBeGreaterThanOrEqual(248);
        const confirmed = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === recurringPath &&
            response.request().method() === 'PUT',
        );
        await rules.getByRole('button', { name: 'Save recurring limits', exact: true }).click();
        expect((await confirmed).status()).toBe(200);
        await expect(rules.getByText('Recurring limits saved.', { exact: true })).toBeVisible();
        expect(await recurring(model)).toMatchObject([
          { metric: 'credits', mode: 'reset', interval: 'day', limit: '3.5' },
          { metric: 'calls', mode: 'sliding', interval: '1h', limit: '4' },
        ]);
      }
      await editor.getByRole('button', { name: copy.back, exact: true }).click();
    }
    const saved = await read<{ data: ModelLimitView[] }>(
      admin,
      state.admin_url,
      path + '?page=1&page_size=10',
    );
    expect(
      saved.data.find((model) => model.upstream_model_id === data.upstream_models[0]),
    ).toMatchObject({
      limits: { tokens: '5', credits: '12.345', calls: '20' },
      used: { tokens: '5', credits: '1.125', calls: '2' },
      remaining: { tokens: '0', credits: '11.22', calls: '18' },
    });
    expect(
      saved.data.find((model) => model.upstream_model_id === data.upstream_models[1]),
    ).toMatchObject({
      limits: { tokens: '10' },
      used: { tokens: '0' },
      remaining: { tokens: '10' },
    });
    expect(await recurring()).toEqual(keyRules);
    expect(await recurring(data.upstream_models[1]!)).toEqual(siblingRules);
    const catalog = await read<{ models: { id: string }[] }>(
      caller,
      state.user_url,
      '/api/charity/models?view=catalog&page=1&page_size=20&q=quota-browser&allowed_for_me=true&currently_available=true',
    );
    expect(catalog.models.map((model) => model.id)).toEqual([data.model_ids[1]]);
    const ownerPage = await owner.newPage();
    ownerPage.on('pageerror', (error) => errors.push(error.message));
    const ownerFold = await open(ownerPage, 'owner');
    const details = await choose(ownerFold, data.upstream_models[0]!, false);
    const usage = details.getByRole('table', { name: copy.cumulative });
    for (const [metric, cap, used, left] of [
      [copy.credits, '12.345 credits', '1.125 credits', '11.22 credits'],
      [copy.calls, '20', '2', '18'],
      [copy.tokens, '5', '5', '0'],
    ] as const) {
      const row = usage
        .getByRole('row')
        .filter({ has: usage.page().getByRole('cell', { name: metric, exact: true }) });
      await expect(row.getByRole('cell')).toHaveText([
        metric,
        cap,
        used,
        metric === copy.credits ? '0 credits' : '0',
        left,
      ]);
    }
    await expect(details.getByRole('button', { name: copy.save, exact: true })).toHaveCount(0);
    await visuals(ownerPage, details, info, 'model-quota-owner');
    const cycleView = details.getByRole('button', { name: copy.recurring, exact: true });
    await cycleView.click();
    await expect(cycleView).toHaveAttribute('aria-pressed', 'true');
    const rules = details.getByRole('region', { name: copy.recurringTitle });
    await expect(rules.locator('.recurring-limits__rule')).toHaveCount(2);
    await expect(rules.getByRole('button', { name: 'Add recurring rule' })).toHaveCount(0);
    await visuals(
      ownerPage,
      rules.locator('.recurring-limits__rule').first(),
      info,
      'model-quota-cycle',
    );
    expect(errors).toEqual([]);
  } finally {
    await Promise.all([admin.close(), owner.close(), caller.close(), steward.close()]);
  }
});
