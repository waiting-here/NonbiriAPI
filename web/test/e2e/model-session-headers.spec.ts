import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import commonEn from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import commonZh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };
import userEn from '../../src/user/i18n/en.json' with { type: 'json' };
import userZh from '../../src/user/i18n/zh.json' with { type: 'json' };
import { clickDisclosure, expectControlsInFrame, withEnlargedView } from '../controls';
import { numberedPage } from './numbered-fixtures';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import { assertReadableSelection, mockPublicConfig, mockRoleSession } from './support';
import { expect, test, type Page } from './test';
type Kind = 'personal' | 'admin' | 'steward';
type Row = { name: string; idle_seconds: number; format: string };
const personalBase = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '..', 'internal/resources/testdata/manual_update.json'),
    'utf8',
  ),
).affected_models[0].model;
const charityBase = {
  recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
  effective_discount: { source: 'none', percent: 100, next_change_at: null },
  server_now: 1800000000,
  model_types: ['embeddings'],
  route_strategy: 'cache_balanced',
  id: '31',
  provider: 'Provider',
  model: 'model',
  full_name: '[公益]Provider/model',
  enabled: true,
  allowed_levels: [1, 2, 3, 4, 5],
  public_description: '',
  pricing: { mode: 'per_request', user_price: '1', donor_reward: '0' },
  discount: { enabled: false, percent: 0, start_at: null, end_at: null },
  transport_rule: 'passthrough',
  flatten_tool_calls: false,
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'legacy',
  revision: '1',
  binding_revision: '0',
  binding_count: '0',
  rolling_success: { sample_count: '0', success_count: '0', percent: null },
  created_at: 1,
  updated_at: 1,
};
const projection = () => ({
  revision: '1',
  forward_headers: { mode: 'replace', values: [] },
  fixed_headers: { mode: 'replace', values: {} },
  body_defaults: { mode: 'replace', values: {} },
  body_forced: { mode: 'replace', values: {} },
  native_extension_paths: { mode: 'replace', values: [] },
  excluded_request_fields: [],
});
async function fixture(
  page: Page,
  kind: Kind,
  configured = false,
  overrides: Record<string, unknown> = {},
) {
  const station = kind === 'admin' ? 'admin' : 'user';
  const origin = kind === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
  const root = kind === 'personal' ? '/api' : kind === 'admin' ? '/admin/api' : '/api/steward';
  const collection = root + (kind === 'personal' ? '/models' : '/charity-models');
  await mockPublicConfig(page, station);
  await mockRoleSession(
    page,
    station,
    kind === 'personal' ? 'user' : kind === 'admin' ? 'admin' : 'level6',
  );
  let current: Record<string, unknown> = {
    ...(kind === 'personal' ? personalBase : charityBase),
    binding_count: '0',
    binding_revision: '0',
    session_headers: configured
      ? [
          { name: 'x-session-0', idle_seconds: 0, format: 'opencode_part' },
          { name: 'x-session-1', idle_seconds: 300, format: 'opencode_session' },
        ]
      : [],
    ...overrides,
  };
  let created = configured;
  let adaptation: Record<string, unknown> = projection();
  const state = {
    failNext: false,
    writes: [] as Record<string, unknown>[],
    adaptationWrites: [] as Record<string, unknown>[],
  };
  await page.route(origin + root + '/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/request-adaptation')) {
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        state.adaptationWrites.push(body);
        adaptation = { ...projection(), ...body, revision: '2' };
        delete adaptation.expected_revision;
      }
      return route.fulfill({ json: adaptation });
    }
    if (url.pathname === collection || url.pathname === collection + '/' + current.id) {
      if (request.method() === 'POST' || request.method() === 'PATCH') {
        const body = request.postDataJSON();
        state.writes.push(body);
        if (state.failNext) {
          state.failNext = false;
          return route.fulfill({
            status: 400,
            json: { error: { code: 'invalid_request', message: 'Invalid header configuration.' } },
          });
        }
        current = {
          ...current,
          ...body,
          revision: String(BigInt(String(current.revision)) + 1n),
          full_name: `${kind === 'personal' ? '' : '[公益]'}${body.provider ?? current.provider}/${body.model ?? current.model}`,
          ...(body.session_headers
            ? {
                session_headers: (body.session_headers as Row[])
                  .map((row) => ({ ...row, name: row.name.trim().toLowerCase() }))
                  .sort((a, b) => a.name.localeCompare(b.name)),
              }
            : {}),
        };
        delete current.expected_revision;
        created = true;
        return route.fulfill({ status: request.method() === 'POST' ? 201 : 200, json: current });
      }
      return route.fulfill({
        json:
          url.pathname === collection
            ? numberedPage(created ? [current] : [], url.searchParams)
            : current,
      });
    }
    if (url.pathname.endsWith('/bindings'))
      return route.fulfill({ json: { bindings: [], binding_revision: '0' } });
    if (
      url.pathname.endsWith('/binding-candidates') ||
      ['/endpoints', '/donations', '/donation-sources', '/charity-price-templates'].some(
        (suffix) => url.pathname === root + suffix,
      )
    )
      return route.fulfill({ json: numberedPage([], url.searchParams) });
    return route.fallback();
  });
  return {
    origin,
    state,
    get current() {
      return current;
    },
  };
}

for (const kind of ['personal', 'admin', 'steward'] as const) {
  for (const width of [1440, 390]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${kind} session headers create/reopen/cancel/clear at ${width}px ${theme}`, async ({
        page,
      }) => {
        const locale = width === 390 && theme === 'dark' ? 'zh' : 'en';
        const common = locale === 'zh' ? commonZh : commonEn;
        const user = locale === 'zh' ? userZh : userEn;
        const core = user.user.core;
        const copy = common.common.operations.charity;
        const headers = copy.sessionHeaders;
        const modelCopy = common.requestAdaptation.model;
        const personal = kind === 'personal';
        await page.setViewportSize({ width, height: 900 });
        await page.addInitScript(
          ({ theme, locale }) => {
            localStorage.setItem('nb.lang', locale);
            localStorage.setItem('nb.theme', theme);
          },
          { theme, locale },
        );
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.name));
        const timeRequests: Array<{ path: string; status: number }> = [];
        page.on('response', (response) => {
          if (response.url().includes('time-context'))
            timeRequests.push({
              path: new URL(response.url()).pathname,
              status: response.status(),
            });
        });
        const f = await fixture(page, kind);
        const destination = personal
          ? '/models'
          : (kind === 'admin' ? '/charity?' : '/steward?tab=charity&') +
            'charity_section=models&model_workspace=new';
        await page.goto(f.origin + destination);
        if (personal) {
          await page
            .locator('[data-component="page-header"]')
            .getByRole('button', { name: core['models.create'], exact: true })
            .click();
          await page
            .getByRole('radio', { name: core['modelsCreate.customTab'], exact: true })
            .locator('xpath=ancestor::label[1]')
            .click();
        }
        const nameEditor = personal ? page.locator('.model-editor') : page;
        await nameEditor
          .getByLabel(personal ? core['models.provider'] : user.user.steward.provider, {
            exact: true,
          })
          .fill('headers');
        await nameEditor
          .getByLabel(personal ? core['models.model'] : user.user.steward.model, { exact: true })
          .fill('example');
        await clickDisclosure(
          page.getByText(personal ? user.user.models.advanced : copy.advancedRequests, {
            exact: true,
          }),
        );
        const sessionFold = page.locator('summary').filter({ hasText: headers.title });
        await sessionFold.click();
        const formats = [
          'uuid_v4',
          'hex_32',
          'opencode_session',
          'opencode_message',
          'opencode_part',
        ];
        for (let i = 0; i < 2; i++) {
          await page.getByRole('button', { name: headers.add, exact: true }).click();
          await page
            .getByLabel(headers.name.replace('{{n}}', String(i + 1)), { exact: true })
            .fill(`X-Session-${i}`);
          await page
            .getByLabel(headers.idle, { exact: true })
            .nth(i)
            .fill(i === 0 ? '0' : '');
          const select = page.getByLabel(headers.format, { exact: true }).nth(i);
          expect(
            await select
              .locator('option')
              .evaluateAll((options) =>
                options.map((option) => (option as HTMLOptionElement).value),
              ),
          ).toEqual(formats);
          for (const format of formats) {
            await select.selectOption(format);
            if (format === 'opencode_message' && i === 0 && width === 390) {
              await page.setViewportSize({ width: 320, height: 900 });
              await assertReadableSelection(select);
              if (locale === 'zh') {
                await page.evaluate(() => {
                  document.documentElement.style.fontSize = '32px';
                });
                const add = page.getByRole('button', { name: headers.add, exact: true });
                await assertReadableSelection(select);
                for (const checkWidth of [320, 1280]) {
                  await page.setViewportSize({ width: checkWidth, height: 900 });
                  expect(
                    await add.evaluate((button) => {
                      const range = document.createRange();
                      range.selectNodeContents(button);
                      return range.getClientRects().length;
                    }),
                  ).toBe(1);
                }
                await page.evaluate(() => {
                  document.documentElement.style.removeProperty('font-size');
                });
              }
              await page.setViewportSize({ width, height: 900 });
            }
          }
          if (i === 1) await select.selectOption('opencode_session');
        }
        const saveModel = () =>
          page.getByRole('button', {
            name: personal
              ? core['common.save']
              : common.common.workflow.saveTarget.replace('{{id}}', String(f.current.id)),
            exact: true,
          });
        const createModel = page.getByRole('button', {
          name: personal ? core['common.save'] : user.user.steward.newModel,
          exact: true,
        });
        if (!personal && (await createModel.isDisabled())) {
          await test.info().attach('charity-model-validation', {
            contentType: 'application/json',
            body: JSON.stringify({
              errors: await page.locator('.field-error').allTextContents(),
              timeRequests,
              timeNotice: await page.locator('.time-context-notice').allTextContents(),
              dates: await page.locator('input[type="datetime-local"]').evaluateAll((inputs) =>
                inputs.map((element) => {
                  const input = element as HTMLInputElement;
                  return {
                    value: input.value,
                    disabled: input.disabled,
                    ariaInvalid: input.getAttribute('aria-invalid'),
                  };
                }),
              ),
              provider: await nameEditor
                .getByLabel(user.user.steward.provider, { exact: true })
                .inputValue(),
              model: await nameEditor
                .getByLabel(user.user.steward.model, { exact: true })
                .inputValue(),
              session_headers: await Promise.all(
                [0, 1].map(async (index) => ({
                  name: await page
                    .getByLabel(headers.name.replace('{{n}}', String(index + 1)), { exact: true })
                    .inputValue(),
                  idle_seconds: await page
                    .getByLabel(headers.idle, { exact: true })
                    .nth(index)
                    .inputValue(),
                  format: await page
                    .getByLabel(headers.format, { exact: true })
                    .nth(index)
                    .inputValue(),
                })),
              ),
            }),
          });
        }
        await createModel.click();
        await expect.poll(() => f.state.writes.length).toBe(1);
        expect(f.state.writes[0].session_headers).toEqual([
          { name: 'X-Session-0', idle_seconds: 0, format: 'opencode_part' },
          { name: 'X-Session-1', idle_seconds: 300, format: 'opencode_session' },
        ]);
        if (!personal)
          expect(f.state.writes[0].discount).toEqual({
            enabled: false,
            percent: 0,
            start_at: null,
            end_at: null,
          });
        if (personal)
          await expect(
            page.getByRole('button', { name: core['models.editModel'], exact: true }),
          ).toBeVisible();
        else {
          await page.getByRole('tab', { name: copy.modelSettings, exact: true }).click();
          await expect(saveModel()).toBeVisible();
        }
        await page.reload();
        if (personal)
          await page.getByRole('button', { name: core['models.editModel'], exact: true }).click();
        const headerInset = await sessionFold.evaluate((summary) => {
          const first = summary.parentElement!.querySelector('input')!;
          return (
            first.getBoundingClientRect().left - summary.parentElement!.getBoundingClientRect().left
          );
        });
        expect(headerInset).toBeGreaterThanOrEqual(12);
        const idle = () => page.getByLabel(headers.idle, { exact: true }).first();
        await expect(idle()).toHaveValue('0');
        await expect(page.getByLabel(headers.idle, { exact: true }).nth(1)).toHaveValue('300');
        await expect(page.getByLabel(headers.format, { exact: true }).first()).toHaveValue(
          'opencode_part',
        );

        const evidence = process.env.NONBIRI_VISUAL_DIR;
        const capture =
          evidence &&
          ((width === 1440 && theme === 'light') || (width === 390 && theme === 'dark'));
        if (capture) {
          await mkdir(evidence, { recursive: true });
          await sessionFold.evaluate((element) => element.scrollIntoView({ block: 'start' }));
          await page.evaluate(() => window.scrollBy(0, -100));
          await page.screenshot({
            animations: 'disabled',
            path: resolve(evidence, `${kind}-${width}-${theme}-session.png`),
          });
        }
        await idle().fill('24');
        if (personal) {
          await page.getByRole('button', { name: core['common.cancel'], exact: true }).click();
          await page.getByRole('button', { name: core['models.editModel'], exact: true }).click();
        } else await page.getByRole('button', { name: copy.reloadModel, exact: true }).click();
        await expect(idle()).toHaveValue('0');
        if (width === 390) {
          const firstName = page.getByLabel(headers.name.replace('{{n}}', '1'), { exact: true });
          const original = await firstName.inputValue();
          const overlong = 'X-' + 'a'.repeat(127);
          await firstName.fill(overlong);
          await expect(firstName).toHaveValue(overlong);
          await expect(saveModel()).toBeDisabled();
          await firstName.fill(original);
          await idle().selectText();
          await idle().pressSequentially('1e');
          await idle().blur();
          await expect(idle()).toHaveValue('1e');
          await expect(idle()).toHaveAttribute('aria-invalid', 'true');
          await expect(saveModel()).toBeDisabled();
          expect(f.state.writes).toHaveLength(1);
          await idle().fill('');
          await expect(saveModel()).toBeEnabled();
        }
        f.state.failNext = true;
        await idle().fill('600');
        await page
          .getByLabel(headers.format, { exact: true })
          .first()
          .selectOption('opencode_message');
        await saveModel().click();
        await expect.poll(() => f.state.writes.length).toBe(2);
        await expect(saveModel()).toBeEnabled();
        await expect(idle()).toHaveValue('600');
        await expect(page.getByLabel(headers.format, { exact: true }).first()).toHaveValue(
          'opencode_message',
        );
        const removeFirst = page.getByRole('button', {
          name: headers.remove.replace('{{n}}', '1'),
          exact: true,
        });
        if (personal && width === 390) {
          const bar = page.locator('form .nb-savebar');
          await withEnlargedView(page, 320, 'both', async () => {
            await expectControlsInFrame(bar, 'form');
            await expectControlsInFrame(bar.getByRole('button'), 'form');
            const sheet = page.locator('.nb-sheet').filter({ has: bar });
            await expect
              .poll(() => sheet.evaluate((el) => el.scrollWidth - el.clientWidth))
              .toBeLessThanOrEqual(1);
          });
          const normal = await page.evaluate(() => document.documentElement.style.fontSize);
          await page.setViewportSize({ width, height: 296 });
          await page.evaluate(() => {
            document.documentElement.style.fontSize = '22px';
          });
          await expect(bar).toHaveCSS('position', 'static');
          await removeFirst.evaluate((button) =>
            button.scrollIntoView({ block: 'center', behavior: 'instant' }),
          );
          await removeFirst.focus();
          await expect(removeFirst).toBeFocused();
          await removeFirst.click({ trial: true });
          await expect(idle()).toHaveValue('600');
          await page.evaluate((previous) => {
            document.documentElement.style.fontSize = previous;
          }, normal);
          await page.setViewportSize({ width, height: 900 });
          await expect(bar).toHaveCSS('position', 'sticky');
          await expect(removeFirst).toBeFocused();
          await expect
            .poll(() =>
              removeFirst.evaluate((button) => {
                const bounds = button.getBoundingClientRect();
                return button.contains(
                  document.elementFromPoint(
                    bounds.left + bounds.width / 2,
                    bounds.top + bounds.height / 2,
                  ),
                );
              }),
            )
            .toBe(true);
          await idle().focus();
          await expect(idle()).toBeFocused();

          // The last 5px sit behind the sticky actions. A pointer must still
          // click once, while keyboard focus should reveal the whole button.
          const overlap = await removeFirst.evaluate((button) => {
            const bar = button.closest('form')!.querySelector('.nb-savebar')!;
            let parent = button.parentElement;
            while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY))
              parent = parent.parentElement;
            const overlap = () =>
              button.getBoundingClientRect().bottom - bar.getBoundingClientRect().top;
            (parent ?? document.scrollingElement!).scrollTop += overlap() - 5;
            return overlap();
          });
          expect(overlap).toBeCloseTo(5, 0);
          if (theme === 'dark') {
            await removeFirst.focus();
            expect(
              await removeFirst.evaluate((button) => {
                const bar = button.closest('form')!.querySelector('.nb-savebar')!;
                return button.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top;
              }),
            ).toBe(true);
          }
        }
        for (let remaining = 1; remaining >= 0; remaining--) {
          await removeFirst.click();
          await expect(page.getByLabel(headers.idle, { exact: true })).toHaveCount(remaining);
        }
        await saveModel().click();
        await expect.poll(() => f.current.session_headers).toEqual([]);
        if (personal)
          await expect(
            page.getByRole('button', { name: core['models.editModel'], exact: true }),
          ).toBeVisible();
        await page.reload();
        if (personal)
          await page.getByRole('button', { name: core['models.editModel'], exact: true }).click();
        await expect(
          page.getByLabel(headers.name.replace('{{n}}', '1'), { exact: true }),
        ).toHaveCount(0);
        if (personal) {
          await page.getByRole('button', { name: core['common.cancel'], exact: true }).click();
          const policies = page.getByRole('tab', {
            name: user.user.modelDetail.tabAdaptation,
            exact: true,
          });
          await policies.focus();
          await expect(policies).toBeFocused();
          await page.keyboard.press('Enter');
          await expect(policies).toHaveAttribute('aria-selected', 'true');
        } else {
          await page.getByRole('tab', { name: copy.tabConnections, exact: true }).click();
          await page.locator('summary').filter({ hasText: modelCopy.title }).first().click();
        }
        await expect(
          page.getByRole('group', { name: modelCopy.headers, exact: true }),
        ).toBeVisible();
        await expect(page.getByRole('group', { name: modelCopy.body, exact: true })).toBeVisible();
        const forwarded = page.getByRole('group', { name: modelCopy.forwardHeaders, exact: true });
        const adaptationSave = page.getByRole('button', { name: modelCopy.save, exact: true });
        await forwarded.getByRole('textbox').fill('X-Trace-ID');
        await adaptationSave.click();
        await expect.poll(() => f.state.adaptationWrites.length).toBe(1);
        expect(f.state.writes).toHaveLength(3);
        await expect(forwarded.getByRole('textbox')).toHaveValue(/x-trace-id/i);
        if (capture) {
          await page
            .getByRole('group', { name: modelCopy.headers, exact: true })
            .evaluate((element) => element.scrollIntoView({ block: 'start' }));
          await page.evaluate(() => window.scrollBy(0, -100));
          await page.screenshot({
            animations: 'disabled',
            path: resolve(evidence, `${kind}-${width}-${theme}-adaptation.png`),
          });
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        expect(errors).toEqual([]);
      });
    }
  }
}

for (const kind of ['admin', 'steward'] as const) {
  test(`long model tab labels fit at large text sizes for ${kind}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    const f = await fixture(page, kind, true);
    await page.goto(
      f.origin +
        (kind === 'admin' ? '/charity?' : '/steward?tab=charity&') +
        'charity_section=models&charity_model=31',
    );
    const pool = page.getByRole('tab', { name: 'Connection pool & routing' });
    const settings = page.getByRole('tab', { name: 'Model settings & pricing' });
    await expect(pool).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '22px';
    });
    for (const tab of [settings, pool]) {
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      expect(
        await tab.evaluate((el) => {
          const box = el.getBoundingClientRect(),
            list = el.closest('[role=tablist]')!.getBoundingClientRect();
          return (
            box.left >= list.left - 1 &&
            box.right <= list.right + 1 &&
            el.scrollWidth <= el.clientWidth + 1
          );
        }),
      ).toBe(true);
    }
    expect(f.state.writes).toEqual([]);
  });
  for (const scenario of [
    { width: 1440, theme: 'light' },
    { width: 390, theme: 'dark' },
  ] as const) {
    test(`charity header layout ${kind} ${scenario.width}px ${scenario.theme}`, async ({
      page,
    }) => {
      const locale = scenario.width === 390 ? 'zh' : 'en';
      const common = locale === 'zh' ? commonZh : commonEn;
      const headers = common.common.operations.charity.sessionHeaders;
      const modelCopy = common.requestAdaptation.model;
      await page.setViewportSize({ width: scenario.width, height: 900 });
      await page.addInitScript(
        ({ theme, locale }) => {
          localStorage.setItem('nb.lang', locale);
          localStorage.setItem('nb.theme', theme);
        },
        { theme: scenario.theme, locale },
      );
      const f = await fixture(page, kind, true);
      await page.goto(
        f.origin +
          (kind === 'admin' ? '/charity?' : '/steward?tab=charity&') +
          'charity_section=models&charity_model=31',
      );
      await page.getByRole('tab', { name: /Model settings & pricing|模型设置与定价/ }).click();
      await expect(page.getByLabel(headers.idle, { exact: true }).first()).toHaveValue('0');
      const sessionFold = page.locator('summary').filter({ hasText: headers.title });
      const unframed = sessionFold.locator('..').locator('fieldset').first();
      expect(
        await unframed.evaluate((element) => {
          const style = getComputedStyle(element);
          return [style.borderTopWidth, style.paddingTop, style.marginTop];
        }),
      ).toEqual(['0px', '0px', '0px']);
      const evidence = process.env.NONBIRI_VISUAL_DIR;
      const capture = async (locator: ReturnType<Page['locator']>, suffix: string) => {
        if (!evidence) return;
        await mkdir(evidence, { recursive: true });
        await locator.evaluate((element) => element.scrollIntoView({ block: 'start' }));
        await page.evaluate(() => window.scrollBy(0, -100));
        await page.screenshot({
          animations: 'disabled',
          path: resolve(evidence, `${kind}-${scenario.width}-${scenario.theme}-${suffix}.png`),
        });
      };
      await capture(sessionFold, 'session');
      await page.getByRole('tab', { name: /Connection pool & routing|连接池与路由/ }).click();
      await page.locator('summary').filter({ hasText: modelCopy.title }).first().click();
      for (const name of [modelCopy.headers, modelCopy.body]) {
        expect(
          await page
            .getByRole('group', { name, exact: true })
            .evaluate((element) => getComputedStyle(element).borderTopWidth),
        ).toBe('0px');
      }
      const forwarded = page
        .getByRole('group', { name: modelCopy.forwardHeaders, exact: true })
        .getByRole('textbox');
      await expect(forwarded).toBeEnabled();
      await capture(
        page.getByRole('group', { name: modelCopy.headers, exact: true }),
        'adaptation',
      );
      expect(f.state.writes).toEqual([]);
      expect(f.state.adaptationWrites).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    });
  }
}

for (const kind of ['personal', 'admin'] as const) {
  test(
    kind + ' keeps stored header extensions while saving another model field',
    async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
      const stored = [
        { name: 'x-supported', idle_seconds: 0, format: 'hex_32' },
        { name: 'x-generation', idle_seconds: 34, format: 'future_id' },
        null,
      ];
      const recurring = { ...charityBase.recurring_discount, default_percent: 12.345 };
      const f = await fixture(page, kind, true, {
        route_strategy: 'future_balanced',
        transport_rule: 'future_transport',
        session_headers: stored,
        ...(kind === 'admin' ? { recurring_discount: recurring } : {}),
      });
      const path =
        kind === 'personal'
          ? '/models?model_id=' + f.current.id
          : '/charity?charity_section=models&charity_model=31';
      const open = async () => {
        await page.goto(f.origin + path);
        if (kind === 'personal')
          await page.getByRole('button', { name: 'Edit model', exact: true }).click();
        else await page.getByRole('tab', { name: 'Model settings & pricing' }).click();
        await expect(
          page.getByText(commonEn.common.operations.charity.sessionHeaders.readOnly),
        ).toBeVisible();
        await expect(page.getByText('future_id', { exact: true })).toBeVisible();
        await expect(page.getByText('hex_32', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Add managed header' })).toHaveCount(0);
      };
      await open();
      const label =
        kind === 'personal' ? userEn.user.core['models.model'] : userEn.user.steward.model;
      const field = () =>
        (kind === 'personal' ? page.locator('.model-editor') : page).getByLabel(label, {
          exact: true,
        });
      await field().fill('renamed-example');
      await page
        .getByRole('button', {
          name:
            kind === 'personal'
              ? 'Save'
              : commonEn.common.workflow.saveTarget.replace('{{id}}', String(f.current.id)),
          exact: true,
        })
        .click();
      await expect.poll(() => f.state.writes.length).toBe(1);
      expect(f.state.writes[0]).toMatchObject({ model: 'renamed-example' });
      expect(f.state.writes[0]).not.toHaveProperty('route_strategy');
      expect(f.current.route_strategy).toBe('future_balanced');
      expect(f.state.writes[0]).not.toHaveProperty('transport_rule');
      expect(f.current.transport_rule).toBe('future_transport');
      expect(f.state.writes[0]).not.toHaveProperty('session_headers');
      expect(f.state.writes[0]).not.toHaveProperty('recurring_discount');
      expect(f.current.session_headers).toEqual(stored);
      if (kind === 'admin') expect(f.current.recurring_discount).toEqual(recurring);
      await open();
      await expect(field()).toHaveValue('renamed-example');
    },
  );
}
