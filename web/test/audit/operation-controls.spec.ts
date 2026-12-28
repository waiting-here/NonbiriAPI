import { clickDisclosure, setControlChecked, withEnlargedView } from '../controls';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext } from '@playwright/test';
import commonEn from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import commonZh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };
import adminZh from '../../src/admin/i18n/zh.json' with { type: 'json' };

interface Fixture {
  admin_url: string;
  admin_cookie: { Name: string; Value: string };
  user_url: string;
  users: { id: string; cookie: { Name: string; Value: string } }[];
}
function fixture(): Fixture {
  return JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
}
test.skip(process.env.NONBIRI_MANAGEMENT_BROWSER !== '1', 'Requires the management fixture.');
async function administrator(browser: Browser, narrow = false) {
  const state = fixture();
  const context = await browser.newContext({
    viewport: narrow ? { width: 390, height: 844 } : { width: 1280, height: 900 },
  });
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
  await context.addInitScript(
    (language) => {
      localStorage.setItem('nb.lang', language);
      localStorage.setItem('nb.theme', 'light');
    },
    narrow ? 'zh' : 'en',
  );
  return context;
}
async function read(context: BrowserContext, path: string) {
  const origin = fixture().admin_url;
  const response = await context.request.get(origin + path, { headers: { Origin: origin } });
  expect(response.ok(), path + ': ' + response.status()).toBe(true);
  return response.json();
}

test('an administrator can check the entire credit amount while previewing a narrow policy form', async ({
  browser,
}) => {
  const context = await administrator(browser);
  try {
    const page = await context.newPage();
    await page.goto(fixture().admin_url + '/inactivity-policy');
    await setControlChecked(page.getByRole('switch', { name: 'Enable inactivity policy' }), true);
    await setControlChecked(page.getByRole('switch', { name: 'Enable credit decay' }), true);
    const form = page.locator('.inactivity-workspace form');
    const days = form.getByLabel('Inactive days', { exact: true });
    await days.fill('1');
    await form.getByLabel('Interval', { exact: true }).fill('1');
    const section = form.getByRole('region', { name: 'General credits' });
    await setControlChecked(section.getByRole('switch'), true);
    await section.getByLabel('Calculation').selectOption('fixed');
    const input = section.getByLabel('Decay per period', { exact: true });
    const exact = '170141183460469231731687303715884105.727';
    await input.fill(exact);
    await section.getByLabel('Balance floor').fill('0');
    await withEnlargedView(page, 320, 'text', async () => {
      const reading = section.locator('.nb-number-entry__reading').filter({ hasText: '105.727' });
      await expect(reading).toBeVisible();
      await expect(reading).toHaveText(
        'Entered 170,141,183,460,469,231,731,687,303,715,884,105.727',
      );
      await expect(reading).toHaveAttribute('aria-hidden', 'true');
      const valueInSummary = page
        .locator('.inactivity-summary .nb-number-groups')
        .filter({ hasText: '105.727' });
      await expect(valueInSummary).toHaveText(
        '170,141,183,460,469,231,731,687,303,715,884,105.727',
      );
      await expect(valueInSummary.locator('span').last()).toHaveText('105.727');
      await expect(input).toHaveValue(exact);
      await expect
        .poll(() =>
          page.locator('.inactivity-sidebar').evaluate((el) => el.scrollWidth - el.clientWidth),
        )
        .toBeLessThanOrEqual(1);
    });
    const [result] = await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/admin/api/inactivity-policy/preview' &&
          r.request().method() === 'POST',
      ),
      page.getByRole('button', { name: 'Preview accounts', exact: true }).click(),
    ]);
    expect(result.ok()).toBe(true);
    expect(result.request().postDataJSON().policy.decay.assets.general.value).toBe(
      exact.replace('.', ''),
    );
    await expect(input).toHaveValue(exact);
    await section.getByLabel('Calculation').selectOption('percent');
    await expect(input).toHaveValue('');
    await expect(
      section.locator('.nb-number-entry__reading').filter({ hasText: '105.727' }),
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('administrator loads inactivity execution records and opens the persisted configuration audit', async ({
  browser,
}, info) => {
  const context = await administrator(browser);
  try {
    const origin = fixture().admin_url;
    const policy = await read(context, '/admin/api/inactivity-policy');
    const preview = await context.request.post(origin + '/admin/api/inactivity-policy/preview', {
      headers: { Origin: origin },
      data: {
        expected_revision: policy.revision,
        policy: { enabled: policy.enabled, decay: policy.decay, protection: policy.protection },
        page_size: 100,
      },
    });
    expect(preview.ok()).toBe(true);
    const runs = await read(context, '/admin/api/inactivity-policy/runs?page=1');
    const page = await context.newPage();
    await page.goto(origin + '/inactivity-policy');
    await page.getByLabel('Execution time (optional)', { exact: true }).fill('12:00');
    const form = page.locator('.inactivity-workspace form');
    const summary = page.locator('.inactivity-sidebar');
    for (const [width, zoom] of [
      [1140, 'page'],
      [1440, 'text'],
      [320, 'text'],
    ] as const) {
      await withEnlargedView(page, width, zoom, async () => {
        const main = (await form.boundingBox())!;
        const aside = (await summary.boundingBox())!;
        expect(main.width).toBeGreaterThan(240);
        expect(aside.y).toBeGreaterThanOrEqual(main.y + main.height - 1);
        await expect(page.getByLabel('Execution time (optional)', { exact: true })).toHaveValue(
          '12:00',
        );
        expect(
          await form
            .locator('input[type="time"]')
            .evaluate(
              (e) => e.closest('.nb-field')!.scrollWidth - e.closest('.nb-field')!.clientWidth,
            ),
        ).toBeLessThanOrEqual(1);
      });
    }
    await form.scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'Preview accounts', exact: true }).click();
    await expect(
      page.getByRole('table', { name: 'Candidate policy preview', exact: true }),
    ).toBeVisible();
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === '/admin/api/inactivity-policy',
    );
    await page.getByRole('button', { name: 'Save policy', exact: true }).click();
    expect((await saved).ok()).toBe(true);
    const clock = await read(context, '/admin/api/inactivity-policy');
    expect(clock.execution_time).toBe('12:00');
    expect(clock.site_timezone_offset_minutes).toBe(0);
    await page.reload();
    await expect(page.getByLabel('Execution time (optional)', { exact: true })).toHaveValue(
      '12:00',
    );
    const loaded = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith('/inactivity-policy/runs'),
    );
    await page
      .locator('summary')
      .filter({ hasText: /^Execution records$/ })
      .click();
    expect((await loaded).ok()).toBe(true);
    const records = page.getByRole('table', { name: 'Execution records', exact: true });
    await expect(records.locator('tbody tr')).toHaveCount(runs.data.length);
    await page
      .locator('summary')
      .filter({ hasText: /^Configuration and preview audit$/ })
      .click();
    const audits = await read(context, '/admin/api/inactivity-policy/audits');
    const audit = audits.data.find((entry: { action: string }) => entry.action === 'preview');
    expect(audit).toBeDefined();
    const entry = page
      .locator('details')
      .filter({
        has: page.locator(':scope > summary', {
          hasText: 'Preview · Revision ' + audit.policy_revision,
        }),
      })
      .first();
    await entry.locator('summary').click();
    await expect(entry.locator('pre')).toHaveText(JSON.stringify(audit.details, null, 2));
    await page.screenshot({
      path: info.outputPath('inactivity-records-audit-en-desktop.png'),
      fullPage: true,
    });
  } finally {
    await context.close();
  }
});

test('two inactivity policy tabs resolve a clock conflict and check a lost reply without a duplicate save', async ({
  browser,
}) => {
  const context = await administrator(browser);
  try {
    const path = '/admin/api/inactivity-policy';
    const target = fixture().admin_url + '/inactivity-policy';
    const initial = await read(context, path);
    const times = ['11:35', '15:21', '09:40'].filter((time) => time !== initial.execution_time);
    const first = await context.newPage();
    const second = await context.newPage();
    await second.setViewportSize({ width: 390, height: 844 });
    const clock = (page: typeof first) =>
      page.getByLabel('Execution time (optional)', { exact: true });
    const save = (page: typeof first) =>
      page.getByRole('button', { name: 'Save policy', exact: true });
    await first.goto(target);
    await second.goto(target);
    for (const page of [first, second])
      await expect(clock(page)).toHaveValue(initial.execution_time ?? '');
    await clock(first).fill(times[0]);
    await clock(second).fill(times[1]);
    await save(first).click();
    await expect(first.getByText('Policy saved.', { exact: true })).toBeVisible();
    const start = await read(context, path);
    expect(start.execution_time).toBe(times[0]);

    let writes = 0;
    let hideReply = false;
    await second.route('**' + path, async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      writes++;
      if (!hideReply) return route.continue();
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.fulfill({
        status: 503,
        json: { error: { code: 'internal', message: 'Test reply unavailable' } },
      });
    });
    await save(second).click();
    const combine = second.getByRole('button', { name: 'Combine in draft' });
    await expect(combine).toBeDisabled();
    await expect(clock(second)).toHaveValue(times[1]);
    await expect(save(second)).toBeDisabled();
    await second.getByRole('radio', { name: 'Keep mine' }).check();
    await combine.click();
    await expect(clock(second)).toHaveValue(times[1]);
    expect(writes).toBe(1);
    expect((await read(context, path)).revision).toBe(start.revision);
    hideReply = true;
    await save(second).click();
    await second.getByRole('button', { name: 'Retry save' }).click();
    await expect(second.getByText(/saved settings already match/i)).toBeVisible();
    await expect(clock(second)).toHaveValue(times[1]);
    expect(writes).toBe(2);
    const final = await read(context, path);
    expect(final.execution_time).toBe(times[1]);
    expect(BigInt(final.revision)).toBe(BigInt(start.revision) + 1n);
    expect(final.enabled).toBe(initial.enabled);
    expect(final.decay).toEqual(initial.decay);
    expect(final.protection).toEqual(initial.protection);
  } finally {
    await context.close();
  }
});

test('inactivity histories paginate independently with recovery in both languages and responsive themes', async ({
  browser,
}, info) => {
  for (const [language, width, theme] of [
    ['en', 1440, 'light'],
    ['zh', 1440, 'dark'],
    ['zh', 390, 'light'],
    ['en', 390, 'dark'],
  ] as const) {
    const context = await administrator(browser);
    try {
      await context.addInitScript(
        ({ language, theme }) => {
          localStorage.setItem('nb.lang', language);
          localStorage.setItem('nb.theme', theme);
        },
        { language, theme },
      );
      const page = await context.newPage();
      await page.setViewportSize({ width, height: 900 });
      const copy = (language === 'zh' ? commonZh : commonEn).common;
      const runTitle = language === 'zh' ? '执行记录' : 'Execution records';
      const auditTitle = language === 'zh' ? '配置与预览审计' : 'Configuration and preview audit';
      await page.goto(fixture().admin_url + '/inactivity-policy');
      const runs = page
        .locator('details.nb-fold')
        .filter({ has: page.locator(':scope > summary', { hasText: runTitle }) });
      const audits = page
        .locator('details.nb-fold')
        .filter({ has: page.locator(':scope > summary', { hasText: auditTitle }) });
      await runs.locator(':scope > summary').focus();
      await page.keyboard.press('Enter');
      await expect(runs.locator('tbody tr')).toHaveCount(20);
      await expect(runs.getByRole('button', { name: copy.previous, exact: true })).toBeDisabled();
      await runs.getByLabel(copy.pageControls.size, { exact: true }).selectOption('10');
      await expect(runs.locator('tbody tr')).toHaveCount(10);
      const jump = runs.getByLabel(copy.pageControls.jump, { exact: true });
      await jump.fill('8');
      await jump.press('Enter');
      await expect(runs.locator('[aria-current="page"]')).toHaveText('8');
      await runs.getByRole('button', { name: copy.previous, exact: true }).click();
      await expect(runs.locator('[aria-current="page"]')).toHaveText('7');
      await runs.getByRole('button', { name: copy.next, exact: true }).click();
      await expect(runs.locator('[aria-current="page"]')).toHaveText('8');
      for (const size of ['50', '100', '20']) {
        await runs.getByLabel(copy.pageControls.size, { exact: true }).selectOption(size);
        await expect(runs.locator('tbody tr')).toHaveCount(Number(size));
        await expect(runs.locator('[aria-current="page"]')).toHaveText('1');
      }
      await audits.locator(':scope > summary').click();
      await expect(audits.locator('ul > li')).toHaveCount(20);
      await audits.getByRole('button', { name: copy.next, exact: true }).click();
      await expect(audits.locator('[aria-current="page"]')).toHaveText('2');
      await expect(runs.locator('[aria-current="page"]')).toHaveText('1');
      if (language === 'en' && width === 1440) {
        let fail = true;
        await page.route('**/admin/api/inactivity-policy/runs?**', async (route) => {
          if (fail && new URL(route.request().url()).searchParams.get('page') === '2') {
            await route.fulfill({
              status: 503,
              contentType: 'application/json',
              body: '{"error":{"code":"unavailable"}}',
            });
          } else await route.continue();
        });
        await runs.getByRole('button', { name: copy.next, exact: true }).click();
        await expect(runs.getByRole('button', { name: copy.retry, exact: true })).toBeVisible();
        await expect(runs.getByRole('button', { name: copy.next, exact: true })).toBeEnabled();
        await expect(runs.locator('tbody tr')).toHaveCount(0);
        fail = false;
        await runs.getByRole('button', { name: copy.retry, exact: true }).click();
        await expect(runs.locator('[aria-current="page"]')).toHaveText('2');
      }
      await jump.fill('10');
      await runs.getByRole('button', { name: copy.pageControls.jumpAction, exact: true }).click();
      await expect(runs.locator('tbody tr')).toHaveCount(1);
      await expect(runs.getByRole('button', { name: copy.next, exact: true })).toBeDisabled();
      await expect(audits.locator('[aria-current="page"]')).toHaveText('2');
      await audits.getByLabel(copy.pageControls.size, { exact: true }).selectOption('100');
      await expect(audits.locator('ul > li')).toHaveCount(100);
      await audits.locator(':scope > summary').click();
      await runs.scrollIntoViewIfNeeded();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await runs.screenshot({
        path: info.outputPath(`inactivity-pager-${language}-${width}-${theme}.png`),
      });
    } finally {
      await context.close();
    }
  }
});

test('charity ranking stays visible beside desktop models and below mobile models', async ({
  browser,
}, info) => {
  const state = fixture();
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      await context.addCookies([
        {
          name: state.users[0].cookie.Name,
          value: state.users[0].cookie.Value,
          domain: new URL(state.user_url).hostname,
          path: '/api',
          httpOnly: true,
          sameSite: 'Lax',
        },
      ]);
      await context.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
      const page = await context.newPage();
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/api/charity/models?view=catalog&**', async (route) => {
        await held;
        await route.continue();
      });
      const ranking = page.getByRole('complementary');
      async function checkLayout() {
        await expect(
          ranking.getByRole('heading', { name: 'True Charity', exact: true }),
        ).toBeVisible();
        // A catalog response can move the board between two separate boundingBox calls.
        const { horizontalGap, verticalGap, overflow } = await ranking.evaluate((element) => {
          const board = element.getBoundingClientRect();
          const catalog = document.querySelector('.economy-catalog-card')!.getBoundingClientRect();
          return {
            horizontalGap: board.left - catalog.right,
            verticalGap: board.top - catalog.bottom,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        expect(width === 1440 ? horizontalGap : verticalGap).toBeGreaterThanOrEqual(0);
        expect(overflow).toBeLessThanOrEqual(0);
      }
      const results = page.locator('.economy-catalog-results');
      try {
        await page.goto(state.user_url + '/charity');
        await expect(results).toHaveAttribute('aria-busy', 'true');
        await checkLayout();
      } finally {
        release();
      }
      await expect(results.locator('.charity-model-name').first()).toBeVisible();
      await expect(results).toHaveAttribute('aria-busy', 'false');
      await checkLayout();
      await page.screenshot({
        path: info.outputPath(`charity-ranking-${width}.png`),
        fullPage: true,
      });
    } finally {
      await context.close();
    }
  }
});

test('administrator saves selected image-model availability and reads the authoritative revision', async ({
  browser,
}, info) => {
  const context = await administrator(browser);
  try {
    const origin = fixture().admin_url;
    const prefix = '/admin/api/limited-activities/picture-book';
    const models = await read(context, prefix + '/models');
    const model = models.data.find(
      (entry: { configured: boolean; enabled: boolean }) => entry.configured && entry.enabled,
    );
    expect(model).toBeDefined();
    const original = await read(context, prefix + '/models/' + model.id);
    const page = await context.newPage();
    await page.goto(origin + '/limited-activities?activity=picture-book');
    await page.getByRole('tab', { name: 'Model catalog', exact: true }).click();
    await page
      .getByRole('combobox', { name: 'Choose a model to configure', exact: true })
      .selectOption(model.id);
    const availability = page.getByLabel('Make this model available', { exact: true });
    await expect(availability).toBeChecked();
    await setControlChecked(availability, false);
    await page.getByRole('checkbox', { name: model.upstream_model_id, exact: true }).check();
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith('/models/batch') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Save selected models', exact: true }).click();
    const response = await saved;
    expect(response.ok()).toBe(true);
    const result = await response.json();
    expect(result.applied).toBe(true);
    expect(result.receipts).toHaveLength(1);
    expect(result.receipts[0].id).toBe(model.id);
    const persisted = await read(context, prefix + '/models/' + model.id);
    expect(persisted.enabled).toBe(false);
    expect(persisted.revision).not.toBe(original.revision);
    expect(persisted.price).toEqual(original.price);
    await page.reload();
    await page.getByRole('tab', { name: 'Model catalog', exact: true }).click();
    await page
      .getByRole('combobox', { name: 'Choose a model to configure', exact: true })
      .selectOption(model.id);
    await expect(availability).not.toBeChecked();
    await page.screenshot({
      path: info.outputPath('selected-model-unavailable-en-desktop.png'),
      fullPage: true,
    });
  } finally {
    await context.close();
  }
});

test('administrator filters open welfare pools and opens the same pool for platform transfers', async ({
  browser,
}, info) => {
  const context = await administrator(browser, true);
  try {
    const origin = fixture().admin_url;
    const copy = adminZh.admin.activities;
    const pools = await read(
      context,
      '/admin/api/pools?pool_type=welfare&state=open&page=1&page_size=20',
    );
    expect(pools.data.length).toBeGreaterThan(0);
    const page = await context.newPage();
    await page.goto(origin + '/activities');
    await page
      .getByRole('combobox', { name: copy.pools.filterType, exact: true })
      .selectOption('welfare');
    const filtered = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === '/admin/api/pools' &&
        url.searchParams.get('pool_type') === 'welfare' &&
        url.searchParams.get('state') === 'open'
      );
    });
    await page
      .getByRole('combobox', { name: copy.pools.filterState, exact: true })
      .selectOption('open');
    const returned = await (await filtered).json();
    expect(returned.data.map((entry: { id: string }) => entry.id)).toEqual(
      pools.data.map((entry: { id: string }) => entry.id),
    );
    const row = page
      .getByRole('row')
      .filter({ hasText: copy.states.poolType.welfare })
      .filter({ hasText: copy.states.pool.open });
    await row.getByRole('link', { name: copy.pools.select, exact: true }).click();
    await expect(page).toHaveURL(/credit-fund#welfare/);
    await expect(page.locator('#welfare')).toBeInViewport();
    await page.getByRole('button', { name: '拨入低保池', exact: true }).click();
    await expect(page.getByRole('dialog').locator('input[inputmode=decimal]')).toHaveValue('');
    await page.screenshot({
      path: info.outputPath('pool-filter-selection-zh-narrow.png'),
      fullPage: true,
    });
  } finally {
    await context.close();
  }
});

test('administrator confirms one automatic client-rule consequence and removes the saved rule', async ({
  browser,
}, info) => {
  const context = await administrator(browser);
  try {
    const origin = fixture().admin_url;
    const page = await context.newPage();
    const name = 'Synthetic bounded client rule ' + randomUUID().slice(0, 8);
    await page.goto(origin + '/abuse-audit');
    await page
      .getByRole('tablist', { name: 'Abuse audit', exact: true })
      .getByRole('tab', { name: 'Client rules', exact: true })
      .click();
    await page.getByRole('button', { name: 'New rule', exact: true }).click();
    await page.getByLabel('Rule name', { exact: true }).fill(name);
    await page
      .getByLabel('Match value', { exact: true })
      .fill('synthetic-no-dispatch-' + randomUUID());
    await page.getByRole('combobox', { name: 'Ban duration', exact: true }).selectOption('hours');
    await page.getByLabel('Automatic ban enabled', { exact: true }).check();
    await page.getByLabel('Ban duration (Hours)', { exact: true }).fill('2');
    await clickDisclosure(
      page.getByText('Risk classification and supporting evidence', { exact: true }),
    );
    await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption('confirmed');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = page.getByRole('alertdialog', {
      name: commonEn.common.riskAudit.confirmAutoBan,
      exact: true,
    });
    await expect(page.getByRole('alertdialog')).toHaveCount(1);
    await expect(dialog).toContainText(name);
    await expect(dialog).toContainText(commonEn.common.riskAudit.autoBanHelp);
    await expect(dialog).toContainText('2 Hours');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByLabel('Rule name', { exact: true })).toHaveValue(name);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/admin/api/abuse-audit/client-rules' &&
        response.request().method() === 'POST',
    );
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    const response = await saved;
    expect(response.status()).toBe(201);
    const rule = await response.json();
    expect(rule.auto_ban).toEqual({ enabled: true, duration_seconds: 7200 });
    const rules = await read(context, '/admin/api/abuse-audit/client-rules?page=1&page_size=20');
    expect(rules.items.find((entry: { id: string }) => entry.id === rule.id)).toMatchObject({
      name,
      auto_ban: rule.auto_ban,
    });
    const card = page
      .locator('.review-rule')
      .filter({ has: page.getByRole('heading', { name, exact: true }) });
    const deleted = page.waitForResponse(
      (value) =>
        new URL(value.url()).pathname.endsWith('/client-rules/' + rule.id) &&
        value.request().method() === 'DELETE',
    );
    await card.getByRole('button', { name: 'Delete', exact: true }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
    expect((await deleted).ok()).toBe(true);
    await expect(page.getByRole('heading', { name, exact: true })).toHaveCount(0);
    const remaining = await read(
      context,
      '/admin/api/abuse-audit/client-rules?page=1&page_size=20',
    );
    expect(remaining.items.some((entry: { id: string }) => entry.id === rule.id)).toBe(false);
    await page.screenshot({
      path: info.outputPath('automatic-rule-deleted-en-desktop.png'),
      fullPage: true,
    });
  } finally {
    await context.close();
  }
});
