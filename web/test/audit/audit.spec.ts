import {
  clickDisclosure,
  expectControlsInFrame,
  expectStableDisclosure,
  expectWholeWords,
  setControlChecked,
  withEnlargedView,
} from '../controls';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import common from '../../src/shared/i18n/common/en.json' with { type: 'json' };

type Cookie = { Name: string; Value: string };
type Asset = 'general' | 'game' | 'sketch_paper' | 'sketch_brush';
interface Summary {
  metadata: { asset: Asset; ledger_seq: string; projected_seq: string };
  inventory: {
    user_available: string;
    negative_users: string;
    frozen: string;
    net: string;
  };
  reconciliation: { status: string; inventory_net: string; ledger_net: string };
}
interface Fixture {
  user_url: string;
  admin_url: string;
  users: { id: string; level: number; cookie: Cookie }[];
  admin_cookie: Cookie;
  request_ids: string[];
  discovery_id: string;
  diagnostic_id: string;
  image_task_id: string;
  projection_alert_id: string;
  issue_id: string;
  source_ip: string;
  source_client: string;
  json_body: string;
  text_body: string;
  private_markers: string[];
  summaries: Record<Asset, Summary>;
}
function fixture(): Fixture {
  return JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
}
async function session(browser: Browser, role: 'admin' | 1 | 5 | 6, mobile = false) {
  const f = fixture();
  const cookie = role === 'admin' ? f.admin_cookie : f.users.find((u) => u.level === role)!.cookie;
  const origin = role === 'admin' ? f.admin_url : f.user_url;
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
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
    if (!['http:', 'https:'].includes(location.protocol)) return;
    localStorage.setItem('nb.lang', 'en');
    localStorage.setItem('nb.theme', 'light');
  });
  return context;
}
async function api(
  context: BrowserContext,
  path: string,
  admin = false,
  method = 'GET',
  data?: unknown,
) {
  const origin = admin ? fixture().admin_url : fixture().user_url;
  return context.request.fetch(origin + path, {
    method,
    data,
    headers: { Origin: origin, 'Idempotency-Key': randomBytes(16).toString('base64url') },
  });
}
function safeResponses(page: Page, allowStewardLogs = false) {
  const bodies: string[] = [];
  const pending: Promise<void>[] = [];
  // Navigation can cancel a response after its headers arrive. Only collect
  // completed requests, so an abandoned response body cannot stall the audit.
  page.on('requestfinished', (request) => {
    const path = new URL(request.url()).pathname;
    if (
      allowStewardLogs &&
      (path.startsWith('/api/steward/logs') || path.startsWith('/api/steward/diagnostics'))
    )
      return;
    if (path.startsWith('/api/') || path.startsWith('/admin/api/')) {
      pending.push(
        request
          .response()
          .then((response) => response?.text())
          .then((body) => {
            if (body !== undefined) bodies.push(body);
          })
          .catch(() => {}),
      );
    }
  });
  return async () => {
    await Promise.all(pending);
    for (const body of bodies) {
      for (const marker of fixture().private_markers) expect(body).not.toContain(marker);
      for (const field of ['effective_ip', 'ip_quality', 'source_json', 'bytes_saved']) {
        expect(body).not.toContain('"' + field + '"');
      }
    }
  };
}
async function safeSink(page: Page) {
  expect(await page.locator('html').getAttribute('data-audit-executed')).toBeNull();
  await expect(page.locator('.request-diagnostics img, .request-diagnostics script')).toHaveCount(
    0,
  );
}

test('custom presets persist across reloads without matchmaking, payment or cross-owner disclosure', async ({
  browser,
}) => {
  const owner = await session(browser, 1);
  const other = await session(browser, 5);
  try {
    const page = await owner.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(error.message));
    const beforeResponse = await api(owner, '/api/games');
    expect(beforeResponse.status()).toBe(200);
    const before = (await beforeResponse.json()) as {
      balance: string;
      game_balance: string;
      likes: { plan_seconds: number };
    };
    expect(before.likes.plan_seconds).toBe(30);
    await page.goto(fixture().user_url + '/games/likes');
    const presets = page.getByRole('region', { name: 'Custom presets', exact: true });
    await expect(presets.getByRole('button', { name: /^Save to Preset\d+$/ })).toHaveCount(10);
    await page.locator('.likes-role-option').nth(1).click();
    await page.locator('.likes-harness-option [data-guide^="harness:"]').first().click();
    await presets.getByRole('button', { name: 'Save to Preset1', exact: true }).click();
    await expect(presets.getByRole('status')).toHaveText('Preset saved.');
    const savedResponse = await api(owner, '/api/games/likes/loadouts');
    expect(savedResponse.status()).toBe(200);
    const saved = (await savedResponse.json()) as {
      capacity: number;
      slots: {
        slot: number;
        revision: string;
        loadout: { role: string; harness: string; skills: string[] };
      }[];
    };
    expect(saved.capacity).toBe(10);
    expect(saved.slots).toHaveLength(1);
    expect(saved.slots[0].revision).toBe('1');
    expect(saved.slots[0].loadout.harness).not.toBeNull();
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.likes-loadout-step > summary').filter({ hasText: '4 · Skills' }).click();
    await presets.getByRole('button', { name: 'Load Preset1', exact: true }).click();
    await expect(presets.getByRole('status')).toContainText(
      'loaded. You have not joined matchmaking.',
    );
    const selected = page.locator('.likes-role-option[aria-pressed="true"]');
    expect(await selected.getAttribute('data-guide')).toBe('role:' + saved.slots[0].loadout.role);
    expect(
      await page.locator('.likes-harness-option [aria-pressed="true"]').getAttribute('data-guide'),
    ).toBe('harness:' + saved.slots[0].loadout.harness);
    const selectedSkills = await page
      .locator('.likes-skill-grid input:checked')
      .evaluateAll((items) =>
        items.map((item) => item.getAttribute('data-guide')!.slice('equip:'.length)),
      );
    expect(selectedSkills.sort()).toEqual([...saved.slots[0].loadout.skills].sort());
    await presets.getByRole('button', { name: 'Save to Preset10', exact: true }).click();
    await expect(presets.getByRole('status')).toHaveText('Preset saved.');
    await presets.getByRole('button', { name: 'Overwrite Preset1', exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Overwrite custom presets', exact: true });
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect((await (await api(owner, '/api/games/likes/loadouts')).json()).slots[0].revision).toBe(
      '1',
    );
    await presets.getByRole('button', { name: 'Overwrite Preset1', exact: true }).click();
    await dialog.getByRole('button', { name: 'Confirm overwrite', exact: true }).click();
    await expect(presets.getByRole('status')).toHaveText('Preset saved.');
    expect((await (await api(owner, '/api/games/likes/loadouts')).json()).slots[0].revision).toBe(
      '2',
    );
    const privateResponse = await api(other, '/api/games/likes/loadouts');
    expect(privateResponse.status()).toBe(200);
    expect(await privateResponse.json()).toEqual({ capacity: 10, slots: [] });
    const state = await (await api(owner, '/api/games/likes/state')).json();
    expect(state.current).toBeFalsy();
    expect(state.queue).toBeFalsy();
    const after = await (await api(owner, '/api/games')).json();
    expect([after.balance, after.game_balance]).toEqual([before.balance, before.game_balance]);
    expect(failures).toEqual([]);
  } finally {
    await owner.close();
    await other.close();
  }
});
async function requestDiagnostics(page: Page, admin: boolean, keyboard = false, redacted = false) {
  const f = fixture();
  const expectedBody = redacted
    ? f.json_body
        .replaceAll('203.0.113.19', '[redacted]')
        .replaceAll('synthetic_busy', '[redacted]_busy')
    : f.json_body;
  const path = admin ? '/logs?' : '/steward?tab=logs&';
  await page.goto((admin ? f.admin_url : f.user_url) + path + 'request_id=' + f.request_ids[0]);
  const dialog = page.locator('.nb-sheet:has(.log-detail-content)');
  await expect(dialog).toBeVisible();
  const source = dialog.getByRole('region', { name: 'Request source' });
  await expect(source).toContainText(f.source_ip);
  await expect(dialog.getByRole('region', { name: 'Request source' })).toContainText(
    f.source_client,
  );
  await expect(dialog.getByRole('region', { name: 'Request source' })).toContainText(
    'https://audit-source.invalid',
  );
  await expect(dialog.getByRole('region', { name: 'Request source' })).not.toContainText(
    'discard=this',
  );
  const failure = dialog
    .getByRole('list', { name: common.logs.attemptSummary })
    .getByRole('button')
    .first();
  await failure.click();
  const event = dialog
    .locator('details')
    .filter({ has: page.locator(':scope > summary', { hasText: 'Error event 1' }) })
    .first();
  await expect(event).toHaveAttribute('open', '');
  await expect(event.locator('pre')).toHaveCount(0);
  const load = event.getByRole('button', { name: 'Load error body' });
  if (keyboard) {
    await load.focus();
    await page.keyboard.press('Enter');
  } else await load.click();
  await expect(event.locator('pre')).toHaveText(expectedBody);
  if (redacted) {
    await expect(event.getByRole('status')).toContainText(
      common.common.diagnostics.logPrivacyRedacted,
    );
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await event.getByRole('button', { name: 'Copy text', exact: true }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expectedBody);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      event.getByRole('button', { name: 'Download error body', exact: true }).click(),
    ]);
    expect(readFileSync((await download.path())!, 'utf8')).toBe(expectedBody);
    await download.delete();
  }
  if (process.env.NONBIRI_VISUAL_DIR) {
    const viewport = page.viewportSize();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        localStorage.setItem('nb.theme', value);
        document.documentElement.dataset.theme = value;
      }, theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await event.locator('pre').scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            `logs-${admin ? 'admin' : redacted ? 'level5' : 'steward'}-${theme}-${width}.png`,
          ),
          animations: 'disabled',
        });
      }
    }
    if (viewport) await page.setViewportSize(viewport);
    await page.evaluate(() => {
      localStorage.setItem('nb.theme', 'light');
      document.documentElement.dataset.theme = 'light';
    });
  }
  await event.getByRole('button', { name: 'Format JSON', exact: true }).click();
  await expect(event.locator('pre')).toHaveText(JSON.stringify(JSON.parse(expectedBody), null, 2));
  await event.getByRole('button', { name: 'Plain text', exact: true }).click();
  await expect(event.locator('pre')).toHaveText(expectedBody);
  await safeSink(page);
}
async function discoveryDiagnostics(page: Page, admin: boolean, redacted = false) {
  const f = fixture();
  await page.goto(admin ? f.admin_url + '/logs' : f.user_url + '/steward?tab=logs');
  await page.getByRole('tab', { name: 'Discovery and activity', exact: true }).click();
  const region = page.getByRole('region', { name: 'Discovery and activity diagnostics' });
  await region.getByLabel('Category').selectOption('model_discovery');
  await region.getByLabel('Request, task or operation ID').fill(f.discovery_id);
  await region.getByRole('button', { name: 'Search', exact: true }).click();
  const entry = region
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: f.discovery_id }) })
    .first();
  await entry.locator('summary').first().click();
  await entry.getByRole('button', { name: 'Load error details and source' }).click();
  await expect(entry.locator('pre')).toHaveText(
    redacted ? f.text_body.replaceAll('203.0.113.19', '[redacted]') : f.text_body,
  );
  const failure = entry.getByRole('region', { name: common.common.failure.title, exact: true });
  await expect(failure).toBeVisible();
  await failure.locator('summary').filter({ hasText: common.common.failure.technical }).click();
  await expect(
    failure.getByRole('heading', { name: common.common.failure.causes, exact: true }),
  ).toBeVisible();
  if (process.env.NONBIRI_VISUAL_DIR) {
    const viewport = page.viewportSize();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
        await failure.scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            `independent-diagnostics-${admin ? 'admin' : redacted ? 'level5' : 'level6'}-${theme}-${width}.png`,
          ),
          animations: 'disabled',
        });
      }
    }
    if (viewport) await page.setViewportSize(viewport);
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });
  }
  const source = entry.getByRole('region', { name: 'Request source' });
  await expect(source).toContainText(f.source_ip);
  await safeSink(page);
  await region.getByLabel('Category').selectOption('image_task');
  await region.getByLabel('Request, task or operation ID').fill(f.image_task_id);
  await region.getByRole('button', { name: 'Search', exact: true }).click();
  const task = region
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: f.image_task_id }) })
    .first();
  await task.locator('summary').first().click();
  await task.getByRole('button', { name: 'Load error details and source' }).click();
  await expect(task.locator('pre')).toHaveText('{"data":[],"status":"error"}');
}
async function clientRule(page: Page, name: string, editing = false) {
  await page
    .getByRole('tablist', { name: 'Abuse audit', exact: true })
    .getByRole('tab', { name: 'Client rules', exact: true })
    .click();
  if (editing) {
    const card = page
      .getByRole('heading', { name: 'Synthetic client signal', exact: true })
      .locator('xpath=ancestor::*[contains(@class,"review-rule")][1]');
    await card.getByRole('button', { name: 'Edit', exact: true }).click();
  } else await page.getByRole('button', { name: 'New rule', exact: true }).click();
  await page.getByLabel('Rule name', { exact: true }).fill(name);
  await page.getByLabel('Match value', { exact: true }).fill(fixture().source_client);
  await clickDisclosure(
    page.getByText('Risk classification and supporting evidence', { exact: true }),
  );
  await page
    .getByLabel('Evidence note')
    .fill('Synthetic review evidence; a self-reported clue only.');
  await page.getByLabel('Evidence URL', { exact: true }).fill('https://evidence.invalid/review');
  if (editing) await page.getByLabel('Status').selectOption('confirmed');
  const saved = page.waitForResponse(
    (r) =>
      r.url().includes('/abuse-audit/client-rules') &&
      ['POST', 'PATCH'].includes(r.request().method()),
  );
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}
async function riskEvidence(page: Page, sustained = true) {
  const f = fixture();
  const group = page.getByRole('tablist', { name: 'Abuse audit', exact: true });
  await group.getByRole('tab', { name: 'Account review', exact: true }).click();
  const options = page.getByRole('button', { name: 'Filters, history and site-wide scan' });
  const filter = page.getByLabel('Risk filter');
  if (page.viewportSize()?.width === 390) {
    await expect(options).toBeVisible();
    await expect(options).toHaveAttribute('aria-expanded', 'false');
    await expect(filter).toBeHidden();
    await options.click();
    await expect(options).toHaveAttribute('aria-expanded', 'true');
  }
  await expect(filter).toBeVisible();
  await filter.selectOption('rpm');
  await page.getByRole('button', { name: 'Start new scan', exact: true }).click();
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
  if (!sustained) {
    await expect(page.getByRole('navigation', { name: 'Pagination' })).toHaveCount(0);
    await expect(page.locator('.review-no-results')).toBeVisible();
    await filter.selectOption('');
    await page.getByRole('button', { name: 'Start new scan', exact: true }).click();
    await expect(page.getByText('Completed', { exact: true })).toBeVisible();
  }
  const card = page.getByRole('row').filter({
    has: page.getByText('User ID: ' + f.users[0].id, { exact: true }),
  });
  await expect(card.locator('.review-mark').first()).toHaveAttribute(
    'data-active',
    String(sustained),
  );
  await expect(card.locator('.review-mark').first()).toContainText(sustained ? '5 min' : '0 min');
  await expect(card.getByText(sustained ? 'Used 5' : 'Used 0', { exact: true })).toBeVisible();
  await expect(
    card.getByText(sustained ? 'Excluded 0' : 'Excluded 5', { exact: true }),
  ).toBeVisible();
  const reviewTable = page.locator('.review-accounts');
  await expect
    .poll(() => reviewTable.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await withEnlargedView(page, 320, 'both', async () => {
    await expectWholeWords(card.locator('.review-account-usage'));
    await expectWholeWords(card.locator('td[data-column="coverage"] .review-account-value'));
  });
  const listURL = page.url();
  await card.getByRole('button', { name: 'Inspect', exact: true }).click();
  const observations = page.locator('summary').filter({ hasText: 'Minute observations' });
  await expect(observations).toBeVisible();
  await observations.click();
  const minutes = page.getByRole('table', { name: 'Minute observations', exact: true });
  await expect(minutes).toBeVisible();
  await expect
    .poll(() =>
      minutes.evaluate((table) => {
        const wrap = table.parentElement!;
        return wrap.scrollWidth - wrap.clientWidth;
      }),
    )
    .toBeLessThanOrEqual(1);
  await expect(minutes.getByText('Limit 10', { exact: true })).toHaveCount(5);
  await expect(minutes.getByText('Limit 2', { exact: true })).toHaveCount(5);
  await withEnlargedView(page, 320, 'both', async () => {
    const dates = minutes.locator('td[data-column="minute"]');
    await expectWholeWords(dates, '\\d+/\\d+/\\d+|\\d+:\\d+\\s+[AP]M');
    await expectWholeWords(minutes.locator('.review-minute-reading'), '[A-Za-z]{3,}|\\d+\\.\\d+');
    expect(
      await dates.evaluateAll((cells) => cells.every((td) => td.scrollWidth <= td.clientWidth + 1)),
    ).toBe(true);
  });
  await expect(minutes.getByText('Used', { exact: true })).toHaveCount(sustained ? 5 : 0);
  await expect(minutes.getByText('Both high', { exact: true })).toHaveCount(sustained ? 5 : 0);
  await expect(
    page.getByText(
      sustained
        ? /reach 80% of the account limit for 5 min/
        : /reach 75% of the account limit for 5 min/,
    ),
  ).toBeVisible();
  await expect(minutes.getByText('Earlier settings', { exact: true })).toHaveCount(
    sustained ? 0 : 5,
  );
  await observations.click();
  const model = page.getByLabel('Model', { exact: true });
  if (page.viewportSize()?.width === 390) {
    const refine = page.getByRole('button', { name: 'Filter time, call type and model' });
    await expect(refine).toHaveAttribute('aria-expanded', 'false');
    await expect(model).toBeHidden();
    await refine.click();
    await model.fill('draft/model');
    await refine.click();
    await expect(model).toBeHidden();
    await refine.click();
    await expect(model).toHaveValue('draft/model');
    await refine.click();
  } else {
    await expect(model).toBeVisible();
  }
  const accountURL = page.url();
  await page.getByRole('link', { name: 'Profile and actions' }).click();
  await expect(page.getByRole('link', { name: 'Back to audit results' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to audit results' }).click();
  await expect(page).toHaveURL(accountURL);
  await page.getByRole('button', { name: 'Back to results' }).click();
  await expect(page).toHaveURL(listURL);
  const trigger = card.getByRole('button', { name: 'Inspect', exact: true });
  await expect(trigger).toBeFocused();
  await expect(trigger).toBeInViewport();
  await trigger.press('Enter');
  await page.getByRole('link', { name: 'Shared browsers', exact: true }).click();
  await page.getByRole('link', { name: 'Back to audit results', exact: true }).click();
  await page.getByRole('button', { name: 'Back to results' }).click();
  await expect(page).toHaveURL(listURL);
  await expect(trigger).toBeFocused();
  await group.getByRole('tab', { name: 'Account links', exact: true }).click();
  await page
    .getByRole('tablist', { name: 'Account links', exact: true })
    .getByRole('tab', { name: 'Shared IPs', exact: true })
    .click();
  await page.getByRole('button', { name: 'Start new scan', exact: true }).click();
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: f.source_ip, exact: true })).toBeVisible();
  await expect(page.getByText('Distinct Discord identities: 4', { exact: false })).toBeVisible();
  await withEnlargedView(page, 320, 'both', async () => {
    const evidence = page.locator('.review-ip');
    await expectControlsInFrame(evidence.locator('td, [data-review-id]'), '.nb-table-wrap');
    await expectWholeWords(
      evidence.locator('td[data-column="window"]'),
      '\\d+/\\d+/\\d+|\\d+:\\d+\\s+[AP]M',
    );
  });
  await group.getByRole('tab', { name: 'Client matches', exact: true }).click();
  await page.getByRole('button', { name: 'Start new scan', exact: true }).click();
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
  const pagination = page.getByRole('navigation', { name: 'Pagination', exact: true });
  await expect(pagination).toHaveText(/^\d+ items$/);
  const resultCount = await pagination.innerText();
  expect(Number.parseInt(resultCount, 10)).toBeGreaterThanOrEqual(f.request_ids.length);
  for (const id of f.request_ids) await expect(page.getByText(id, { exact: true })).toBeVisible();
  const savedURL = page.url();
  expect(new URL(savedURL).searchParams.get('audit_scan')).toMatch(/^scn_/);
  await page.reload();
  await expect(pagination).toHaveText(resultCount);
  for (const id of f.request_ids) await expect(page.getByText(id, { exact: true })).toBeVisible();
  expect(page.url()).toBe(savedURL);
  await expect(page.getByLabel('Recent scans').locator('option')).toHaveCount(2);
  const currentRule = page.locator('.review-rule-match a').first();
  await currentRule.click();
  await expect(page.getByLabel('Rule name or ID')).toHaveValue(/^rsk_/);
  await expect(page.locator('.review-rule')).toHaveCount(1);
  await page.getByRole('link', { name: 'Back to audit results' }).click();
  await expect(page).toHaveURL(savedURL);
  const sources = page.locator('summary').filter({ hasText: 'Source information' });
  await sources.first().click();
  await expect(page.getByText(f.source_client, { exact: true }).first()).toBeVisible();
}
function amount(value: string) {
  const magnitude = BigInt(value),
    whole = magnitude / 1000n;
  expect(magnitude % 1000n).toBe(0n);
  return whole.toLocaleString('en-US');
}
test.describe.configure({ mode: 'default' });

test('an alert opens the exact retained issue context across refresh and mobile layout', async ({
  browser,
}) => {
  const f = fixture();
  const context = await session(browser, 'admin');
  try {
    const page = await context.newPage();
    await page.goto(f.admin_url + '/alerts?alert_id=' + f.projection_alert_id);
    await page.getByRole('button', { name: 'Check issue records', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Retained related issue IDs', exact: true }),
    ).toBeVisible();
    await expect(page.getByText(f.issue_id, { exact: true })).toBeVisible();
    const saved = page.url();
    expect(new URL(saved).searchParams.get('target_kind')).toBe('issue_user');
    expect(new URL(saved).searchParams.get('target_id')).toBe(f.users[0].id);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByText(f.issue_id, { exact: true })).toBeVisible();
    expect(page.url()).toBe(saved);
    const relatedUser = page.getByRole('link', { name: 'Open related page', exact: true });
    await expect(relatedUser).toBeVisible();
    await expect(relatedUser).toHaveAttribute('href', '/users?user=' + f.users[0].id);
    const response = await api(
      context,
      '/admin/api/alerts/targets/issue_user/' + f.users[0].id,
      true,
    );
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.related_issue_ids).toContain(f.issue_id);
    expect(JSON.stringify(body)).not.toContain('synthetic retained issue');
  } finally {
    await context.close();
  }
});

test.describe('administrator policy changes and subsequent steward review', () => {
  test.describe.configure({ mode: 'serial' });

  test('administrator reviews raw diagnostics, human audit evidence and all four asset ledgers', async ({
    browser,
  }) => {
    const f = fixture();
    const context = await session(browser, 'admin');
    try {
      const page = await context.newPage();
      const timeContext = await api(context, '/admin/api/time-context', true);
      expect(timeContext.status()).toBe(200);
      expect(await timeContext.json()).toEqual({ mode: 'site', offset_minutes: 0 });
      await requestDiagnostics(page, true);
      await discoveryDiagnostics(page, true);
      await page.goto(f.admin_url + '/abuse-audit');
      await clientRule(page, 'Synthetic client signal');
      await riskEvidence(page);
      await page
        .getByRole('tablist', { name: 'Abuse audit', exact: true })
        .getByRole('tab', { name: 'Thresholds', exact: true })
        .click();
      await expect(page.getByLabel('Threshold (%)', { exact: true })).toHaveValue('80');
      await page.getByLabel('Threshold (%)', { exact: true }).fill('75');
      const updated = page.waitForResponse(
        (r) => r.url().endsWith('/abuse-audit/config') && r.request().method() === 'PUT',
      );
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      expect((await updated).status()).toBe(200);
      await page
        .locator('details')
        .filter({ has: page.getByText('Policy revision: 2', { exact: true }) })
        .locator('summary')
        .click();
      await expect(page.getByText('Policy revision: 2', { exact: true })).toBeVisible();

      await page.goto(f.admin_url + '/economy-audit');
      await expect(
        page.getByRole('heading', { name: 'Credit economy audit', exact: true }),
      ).toBeVisible();
      const names: Record<Asset, string> = {
        general: 'General credits',
        game: 'Game credits',
        sketch_paper: 'Sketch paper',
        sketch_brush: 'Paint brushes',
      };
      for (const asset of Object.keys(names) as Asset[]) {
        const net = f.summaries[asset].inventory.net;
        await page.getByLabel('Asset').selectOption(asset);
        await expect(page.getByRole('heading', { name: names[asset], exact: true })).toBeVisible();
        const response = await api(
          context,
          '/admin/api/economy-audit/summary?asset=' + asset,
          true,
        );
        expect(response.status()).toBe(200);
        const summary = (await response.json()) as Summary;
        expect(summary.metadata.projected_seq).toBe(summary.metadata.ledger_seq);
        expect(summary.reconciliation.status).toBe('matched');
        expect(summary.reconciliation.inventory_net).toBe(net);
        expect(summary.reconciliation.ledger_net).toBe(net);
        expect(summary.inventory).toEqual(f.summaries[asset].inventory);
        const stock = page
          .getByRole('heading', { name: 'Current stock', exact: true })
          .locator('..');
        await expect(
          stock
            .locator('dt')
            .filter({ hasText: /^Net stock$/ })
            .locator('..'),
        ).toContainText(amount(net));
        await page.locator('summary').filter({ hasText: 'Reconciliation details' }).click();
        await expect(
          page.getByText(
            'Balances match the ledger. Net stock equals cumulative issues minus retirements.',
            { exact: true },
          ),
        ).toBeVisible();
        await page.locator('summary').filter({ hasText: 'Time details' }).click();
        await expect(
          page.getByRole('table', { name: 'Flows by time bucket', exact: true }),
        ).toBeVisible();
        const compare = page.getByRole('slider', {
          name:
            asset === 'general' || asset === 'game'
              ? 'Wallet change and change in circulation'
              : 'Wallet change and net issuance',
        });
        await expect(compare).toBeVisible();
        await page
          .getByRole('radiogroup', { name: 'Chart measure' })
          .getByText('Issuance', { exact: true })
          .click();
        const chart = page.getByRole('slider', { name: 'Issuance and retirement time bucket' });
        await chart.focus();
        await page.keyboard.press('Home');
        await expect(chart).toHaveAttribute('aria-valuenow', '1');
        await page.keyboard.press('End');
        await expect(chart).not.toHaveAttribute('aria-valuenow', '1');
        await expect(page.locator('.audit-chart-selection')).toContainText('New issuance');
        if (asset === 'general') {
          for (const width of [1440, 1920, 2560, 3440, 390]) {
            await page.setViewportSize({ width, height: 1000 });
            await expect
              .poll(() =>
                chart.evaluate((element) => {
                  const canvas = element as HTMLCanvasElement;
                  const box = canvas.getBoundingClientRect();
                  const parent = canvas.parentElement!.getBoundingClientRect();
                  return (
                    box.left >= 0 &&
                    box.right <= innerWidth + 1 &&
                    Math.abs(box.width - parent.width) <= 1 &&
                    Math.abs(canvas.width - box.width * devicePixelRatio) <= 1 &&
                    Math.abs(canvas.height - box.height * devicePixelRatio) <= 1
                  );
                }),
              )
              .toBe(true);
            await page
              .locator('.audit-chart')
              .screenshot({ path: `test-results/audit/chart-${width}.png` });
          }
          await page.locator('.theme-select').selectOption('dark');
          await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
              ),
          );
          await page
            .locator('.audit-chart')
            .screenshot({ path: 'test-results/audit/chart-dark.png' });
        }
        if (asset === 'game')
          await expect(
            stock
              .locator('dt')
              .filter({ hasText: /^Negative user balances$/ })
              .locator('..'),
          ).toContainText('1');
      }
      await page
        .getByRole('tablist', { name: 'Audit view' })
        .getByRole('tab', { name: 'Channels', exact: true })
        .click();
      const channels = page.getByRole('table', {
        name: 'Open a channel to inspect its ledger entries',
      });
      await channels
        .getByRole('row')
        .filter({ hasText: 'Currency exchange' })
        .getByRole('button', { name: 'Picture book · Currency exchange', exact: true })
        .click();
      const operation = page.locator('details.audit-operation').first();
      await operation.locator('summary').click();
      await expect(operation).toContainText('activity_exchange');
      await expect(operation.getByRole('table')).toContainText('Paint brushes');
      await expect(operation.getByRole('table')).toContainText('General credits');
      await expect(page.getByRole('button', { name: 'All entries for this period' })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('full steward reads sources and activity diagnostics and edits rules and thresholds without economy access', async ({
    browser,
  }) => {
    const f = fixture();
    const context = await session(browser, 6, true);
    try {
      const timeContext = await api(context, '/api/steward/time-context');
      expect(timeContext.status()).toBe(200);
      expect(await timeContext.json()).toEqual({ mode: 'site', offset_minutes: 0 });
      const page = await context.newPage();
      await requestDiagnostics(page, false, true);
      await discoveryDiagnostics(page, false);
      await page.goto(f.user_url + '/steward?tab=risk');
      await clientRule(page, 'Synthetic client reviewed', true);
      // A policy revision must not reinterpret older complete minutes as current evidence.
      await riskEvidence(page, false);
      await page
        .getByRole('tablist', { name: 'Abuse audit', exact: true })
        .getByRole('tab', { name: 'Thresholds', exact: true })
        .click();
      await expect(page.getByLabel('Threshold (%)', { exact: true })).toBeEnabled();
      await expect(page.getByLabel('Threshold (%)', { exact: true })).toHaveValue('75');
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
      const configResponse = await api(context, '/api/steward/abuse-audit/config');
      expect(configResponse.status()).toBe(200);
      const config = (await configResponse.json()) as Record<string, unknown>;
      const updated = await api(context, '/api/steward/abuse-audit/config', false, 'PUT', config);
      expect(updated.status()).toBe(200);
      expect((await updated.json()).threshold_percent).toBe(75);
      const economy = await api(context, '/admin/api/economy-audit/summary', true);
      expect(economy.status()).toBe(401);
      expect(await economy.text()).not.toContain('"inventory"');
      await page.goto(f.admin_url + '/economy-audit');
      await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Credit economy audit', exact: true }),
      ).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

for (const level of [5, 1] as const) {
  test(
    level === 5
      ? 'trainee reads projected site logs while full-steward audit access remains denied'
      : 'ordinary account sees safe own logs without private source or raw error responses',
    async ({ browser }) => {
      const f = fixture();
      const context = await session(browser, level);
      try {
        const timeContext = await api(context, '/api/steward/time-context');
        expect(timeContext.status()).toBe(level === 5 ? 200 : 403);
        if (level === 5)
          expect(await timeContext.json()).toEqual({ mode: 'site', offset_minutes: 0 });
        const page = await context.newPage();
        const noLeaks = safeResponses(page, level === 5);
        await page.goto(f.user_url + '/steward?tab=risk');
        await expect(page.getByRole('heading', { name: 'Abuse audit', exact: true })).toHaveCount(
          0,
        );
        await expect(page.getByRole('button', { name: 'New rule', exact: true })).toHaveCount(0);
        if (level === 5) {
          const notice = page.getByText(common.management.permissions.denied, { exact: true });
          const back = page.getByRole('button', { name: 'Return to list', exact: true });
          await withEnlargedView(page, 280, 'both', async () => {
            await expectControlsInFrame(back, '.nb-tab-content');
            await expectWholeWords(notice);
            await expectWholeWords(page.locator('.steward-permission-required'));
            await back.click();
            await expect(page).toHaveURL(/tab=logs/);
            await expect(notice).toHaveCount(0);
            await page.goBack();
            await expect(page).toHaveURL(/tab=risk/);
            await expect(notice).toBeVisible();
            await page.goForward();
            await expect(page).toHaveURL(/tab=logs/);
            await expect(notice).toHaveCount(0);
          });
        }
        for (const path of [
          '/api/steward/abuse-audit/users',
          '/api/steward/abuse-audit/client-rules',
          '/api/steward/abuse-audit/client-scans',
          '/api/steward/abuse-audit/access-events',
          '/api/steward/abuse-audit/access-summary',
          '/api/steward/logs',
          '/api/steward/logs/export.json',
          '/api/steward/logs/export.csv',
          '/api/steward/diagnostics',
          '/api/steward/diagnostics/' + f.diagnostic_id,
          '/api/steward/logs/' + f.request_ids[0] + '/source',
          '/api/steward/logs/' + f.request_ids[0] + '/attempts/1/errors/1',
        ]) {
          const response = await api(context, path);
          const allowed = level === 5 && !path.includes('/abuse-audit/');
          expect(response.status()).toBe(allowed ? 200 : 403);
          const body = await response.text();
          if (!allowed) for (const marker of f.private_markers) expect(body).not.toContain(marker);
          if (allowed && path.endsWith('/errors/1')) {
            expect(JSON.parse(body).ipv4_redacted).toBe(true);
            expect(body).not.toContain('203.0.113.19');
            expect(body).not.toContain('synthetic_busy');
            const detail = await api(context, '/api/steward/logs/' + f.request_ids[0]);
            expect(detail.status()).toBe(200);
            const projected = await detail.json();
            expect(projected.attempts.data[0]).toMatchObject({
              endpoint_base_url: 'https://synthetic.invalid/v1',
              upstream_model_id: 'synthetic/audit-model',
              diag: '[redacted] safe failure summary',
            });
            expect(body).toContain('[redacted]');
          }
        }
        const index = f.users.findIndex((u) => u.level === level);
        const own = await api(context, '/api/logs/' + f.request_ids[index]);
        expect(own.status()).toBe(200);
        const wire = await own.text();
        expect(JSON.parse(wire).request.model).toBe('[redacted]/audit-model');
        expect(wire).not.toContain('synthetic.invalid');
        for (const marker of f.private_markers) expect(wire).not.toContain(marker);
        for (const key of ['effective_ip', 'user_agent', 'bytes_saved', 'source_json'])
          expect(wire).not.toContain('"' + key + '"');
        await page.goto(f.user_url + '/logs?request_id=' + f.request_ids[index]);
        await expect(page.locator('.nb-sheet:has(.log-detail-content)')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Upstream error details' })).toHaveCount(0);
        await expect(page.getByRole('region', { name: 'Request source' })).toHaveCount(0);
        await page.goto(f.user_url + '/steward?tab=logs');
        if (level === 5)
          await page.getByRole('tab', { name: 'Discovery and activity', exact: true }).click();
        await expect(
          page.getByRole('region', { name: 'Discovery and activity diagnostics' }),
        ).toHaveCount(level === 5 ? 1 : 0);
        if (level === 5) {
          await requestDiagnostics(page, false, true, true);
          await discoveryDiagnostics(page, false, true);
        }
        const economy = await api(context, '/admin/api/economy-audit/summary', true);
        expect(economy.status()).toBe(401);
        await page.goto(f.admin_url + '/economy-audit');
        await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
        await expect(
          page.getByRole('heading', { name: 'Credit economy audit', exact: true }),
        ).toHaveCount(0);
        await noLeaks();
      } finally {
        await context.close();
      }
    },
  );
}

test('administrator check-in choice persists and both cards follow real daily eligibility', async ({
  browser,
}) => {
  const admin = await session(browser, 'admin');
  const user = await session(browser, 1, true);
  try {
    const settings = await (await api(admin, '/admin/api/site-config', true)).json();
    expect(settings.values.checkin_mutually_exclusive).toBe(false);
    const enabled = await api(admin, '/admin/api/site-config', true, 'PATCH', {
      expected_revision: settings.revision,
      values: {
        checkin_mode: 'enabled',
        game_checkin_mode: 'enabled',
        checkin_award_min_milli: '1',
        checkin_award_max_milli: '1',
        game_checkin_award_min_milli: '2',
        game_checkin_award_max_milli: '2',
        credits_cap_milli: '0',
        game_credits_cap_milli: '0',
      },
    });
    expect(enabled.status()).toBe(200);
    const settingsPage = await admin.newPage();
    await settingsPage.goto(fixture().admin_url + '/settings');
    await settingsPage.getByRole('button', { name: /^Economy/ }).click();
    const choice = settingsPage.getByRole('switch', {
      name: 'Choose one daily check-in',
      exact: true,
    });
    await expect(choice).not.toBeChecked();
    await setControlChecked(choice, true);
    await settingsPage.getByRole('button', { name: 'Save all changes', exact: true }).click();
    await expect(settingsPage.getByText('Settings saved.', { exact: true })).toBeVisible();
    await settingsPage.reload();
    await settingsPage.getByRole('button', { name: /^Economy/ }).click();
    await expect(choice).toBeChecked();
    const forbidden = await api(
      user,
      '/admin/api/site-config/checkin_mutually_exclusive',
      true,
      'PATCH',
      { value: false },
    );
    expect(forbidden.status()).toBe(401);

    const participation = async () => {
      const response = await api(admin, '/admin/api/activity-stats?any=checkin,game_checkin', true);
      expect(response.status()).toBe(200);
      const report = await response.json();
      const days = (key: string) =>
        report.categories.find((c: { key: string }) => c.key === key).day;
      return { people: report.day.active, general: days('checkin'), game: days('game_checkin') };
    };
    const initial = await participation();
    const beforeGeneral = await (await api(user, '/api/checkin')).json();
    const beforeGame = await (await api(user, '/api/checkin/game')).json();
    expect(beforeGeneral.mutually_exclusive).toBe(true);
    expect(beforeGame.mutually_exclusive).toBe(true);
    const page = await user.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(error.message));
    await page.goto(fixture().user_url + '/');
    await expect(page.locator('.core-checkin-choice-note')).toContainText(
      'Choose general or game credits each day',
    );
    const general = page.locator('.core-checkin-card').filter({
      has: page.getByRole('heading', { name: 'General-credit check-in', exact: true }),
    });
    const game = page.locator('.core-checkin-card').filter({
      has: page.getByRole('heading', { name: 'Game-credit check-in', exact: true }),
    });
    const generalButton = general.getByRole('button', { name: 'Check in', exact: true });
    const gameButton = game.getByRole('button', { name: 'Check in', exact: true });
    await expect(generalButton).toBeEnabled();
    await expect(gameButton).toBeEnabled();
    const generalBox = await general.boundingBox();
    const gameBox = await game.boundingBox();
    expect(generalBox).not.toBeNull();
    expect(gameBox).not.toBeNull();
    expect(Math.abs(generalBox!.x - gameBox!.x)).toBeLessThan(1);
    expect(generalBox!.y + generalBox!.height).toBeLessThan(gameBox!.y);
    await generalButton.click();
    await expect(general).toContainText('Checked in');
    await expect(game).toContainText('Other check-in claimed');
    await expect(generalButton).toHaveCount(0);
    await expect(general.getByText('Claimed today', { exact: true })).toBeVisible();
    await expect(gameButton).toHaveCount(0);
    await expect(game.getByText('Available tomorrow', { exact: true })).toBeVisible();
    const claimedGeneral = await (await api(user, '/api/checkin')).json();
    const blockedGame = await (await api(user, '/api/checkin/game')).json();
    expect(claimedGeneral.checked_in_today).toBe(true);
    expect(Number(claimedGeneral.balance) - Number(beforeGeneral.balance)).toBe(1);
    expect(blockedGame).toMatchObject({ checked_in_today: false, blocked_by_other_checkin: true });
    expect(blockedGame.balance).toBe(beforeGame.balance);
    const blocked = await api(user, '/api/checkin/game', false, 'POST');
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).error.code).toBe('already_checked_in');
    expect(await participation()).toEqual({
      people: initial.people + 1,
      general: initial.general + 1,
      game: initial.game,
    });
    await page.reload();
    await expect(gameButton).toHaveCount(0);
    await expect(game.getByText('Available tomorrow', { exact: true })).toBeVisible();

    await setControlChecked(choice, false);
    await settingsPage.getByRole('button', { name: 'Save all changes', exact: true }).click();
    await expect(settingsPage.getByText('Settings saved.', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.locator('.core-checkin-choice-note')).toHaveCount(0);
    await expect(generalButton).toHaveCount(0);
    await expect(general.getByText('Claimed today', { exact: true })).toBeVisible();
    await expect(gameButton).toBeEnabled();
    await gameButton.click();
    await expect(game).toContainText('Checked in');
    await expect(gameButton).toHaveCount(0);
    await expect(game.getByText('Claimed today', { exact: true })).toBeVisible();
    const claimedGame = await (await api(user, '/api/checkin/game')).json();
    expect(claimedGame.checked_in_today).toBe(true);
    expect(Number(claimedGame.balance) - Number(beforeGame.balance)).toBe(2);
    // Both check-ins now count, but they belong to just one participant.
    expect(await participation()).toEqual({
      people: initial.people + 1,
      general: initial.general + 1,
      game: initial.game + 1,
    });
    expect(failures).toEqual([]);
  } finally {
    await admin.close();
    await user.close();
  }
});

test('audit presentation keeps folds, role tabs and mobile content within the viewport', async ({
  browser,
}) => {
  const f = fixture();
  const admin = await session(browser, 'admin');
  const snap = async (page: Page, name: string) => {
    if (process.env.NONBIRI_VISUAL_DIR)
      await page.screenshot({
        path: resolve(process.env.NONBIRI_VISUAL_DIR, name + '.png'),
        fullPage: true,
        animations: 'disabled',
      });
  };
  const noOverflow = async (page: Page) => {
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
  };
  try {
    const page = await admin.newPage();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const theme of ['light', 'dark']) {
      for (const path of ['/abuse-audit', '/economy-audit', '/alerts']) {
        await page.goto(f.admin_url + path);
        await expect(page.locator('main h1')).toBeVisible();
        await page.locator('.theme-select').selectOption(theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        if (path === '/abuse-audit') {
          const tabs = page.getByRole('tablist', { name: 'Abuse audit', exact: true });
          await expect(tabs.getByRole('tab')).toHaveCount(6);
          for (let index = 0; index < 6; index++) {
            await tabs.getByRole('tab').nth(index).click();
            await expect(tabs.getByRole('tab').nth(index)).toHaveAttribute('aria-selected', 'true');
          }
          await tabs.getByRole('tab', { name: 'Account links', exact: true }).click();
          const accountTabs = page.getByRole('tablist', { name: 'Account links', exact: true });
          await expect(accountTabs.getByRole('tab')).toHaveCount(3);
          for (const tab of await accountTabs.getByRole('tab').all()) {
            await tab.click();
            await expect(tab).toHaveAttribute('aria-selected', 'true');
          }
          await tabs.getByRole('tab').first().click();
          await expect(
            page
              .locator('details')
              .filter({ has: page.locator(':scope > summary', { hasText: 'Audit basis' }) }),
          ).not.toHaveAttribute('open');
        }
        if (path === '/economy-audit') {
          await expect(page.locator('.nb-stats').first()).toBeVisible();
          const periods = page
            .locator('details')
            .filter({ has: page.locator(':scope > summary', { hasText: 'Time details' }) });
          await expect(periods).not.toHaveAttribute('open');
          await periods.locator('summary').click();
          await expect(
            page.getByRole('table', { name: 'Flows by time bucket', exact: true }),
          ).toBeVisible();
          await page.locator('summary').filter({ hasText: 'Reconciliation details' }).click();
        }
        if (path === '/alerts') {
          await expect(page.locator('.alerts-page tbody tr').first()).toBeVisible();
          await page.locator('.alerts-page tbody input[type="checkbox"]').first().check();
          await expect(
            page.getByRole('button', { name: /selected.*resolved|Resolve.*selected/i }),
          ).toBeVisible();
        }
        for (const width of [1440, 768, 390]) {
          await page.setViewportSize({ width, height: 900 });
          await noOverflow(page);
          if (path === '/abuse-audit') {
            const tabs = page.getByRole('tablist', { name: 'Abuse audit', exact: true });
            await expect
              .poll(() => tabs.evaluate((el) => el.scrollWidth - el.clientWidth))
              .toBeLessThanOrEqual(1);
            await expectStableDisclosure(page.locator('.review-entry > details > summary'));
            if (width === 390) {
              const button = page.getByRole('button', {
                name: 'Filters, history and site-wide scan',
              });
              await expect(button).toBeVisible();
              await expect(page.getByLabel('Risk filter')).toBeHidden();
              await button.click();
              await expect(page.getByLabel('Risk filter')).toBeVisible();
              await button.click();
            }
          }
          if (width < 1024)
            await expect
              .poll(() =>
                page
                  .locator('.nb-admin-sidebar')
                  .evaluate((node) => node.getBoundingClientRect().right),
              )
              .toBeLessThanOrEqual(0);
          await snap(page, `admin${path.replaceAll('/', '-')}-${theme}-${width}`);
        }
      }
    }
  } finally {
    await admin.close();
  }
  for (const level of [5, 6] as const) {
    const context = await session(browser, level);
    try {
      const page = await context.newPage();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(f.user_url + '/steward?tab=charity');
      const tabs = page.getByRole('tablist', { name: 'Steward sections', exact: true });
      await expect(tabs.getByRole('tab')).toHaveCount(level === 5 ? 3 : 7);
      await expect(tabs.getByRole('tab', { name: 'Abuse audit', exact: true })).toHaveCount(
        level === 5 ? 0 : 1,
      );
      for (const width of [1440, 768, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await noOverflow(page);
        await snap(page, `steward-level${level}-${width}`);
      }
    } finally {
      await context.close();
    }
  }
});
