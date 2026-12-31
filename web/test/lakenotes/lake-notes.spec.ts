import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { expectWholeWords, withEnlargedView } from '../controls';
import { directions } from '../../src/shared/lakenotes/api';
import type { ProfileView } from '../../src/user/activities/lake-notes/api';
import en from '../../src/user/i18n/en.json' with { type: 'json' };
import common from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import commonZh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };
import { api, context, control, fixture, statePath } from './real-fixture';

const base = '/api/games/lake-notes',
  adminBase = '/admin/api/games/config';
const u = en.user.lakeNotes,
  c = common.common.lakeNotes;
async function profile(ctx: BrowserContext): Promise<ProfileView> {
  const response = await api(ctx, base + '/profile');
  expect(response.status()).toBe(200);
  return response.json();
}
async function configure(ctx: BrowserContext, enabled = true, coins = '3') {
  const config = await (await api(ctx, adminBase, 'GET', undefined, true)).json();
  const result = await api(
    ctx,
    adminBase,
    'PATCH',
    {
      expected_revision: config.revision,
      master_enabled: true,
      lakenotes: {
        enabled,
        exchanges: Object.fromEntries(
          directions.map((d) => [
            d,
            {
              enabled: true,
              source_amount: d.startsWith('coins') ? coins : '125',
              target_amount: d.startsWith('coins') ? '125' : coins,
            },
          ]),
        ),
      },
    },
    true,
  );
  expect(result.status(), await result.text()).toBe(200);
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
}
async function screenshot(page: Page, name: string) {
  const folder = join(dirname(statePath), 'preview');
  mkdirSync(folder, { recursive: true });
  await page.screenshot({ path: join(folder, name), fullPage: true });
}
test('free permanent play, menus, four exchanges and restart recovery', async ({ browser }) => {
  const admin = await context(browser, true),
    ctx = await context(browser);
  let page = await ctx.newPage();
  const gameURL = fixture().user_url + '/games/lake-notes';
  const mainFrame = page.mainFrame();
  const profileURL = '**/api/games/lake-notes/profile';
  let documents = 0;
  let outdatedReads = 0;
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.url() === gameURL && request.frame() === mainFrame)
      documents++;
    if (new URL(request.url()).pathname.startsWith(base) && request.method() !== 'GET')
      writes.push(request.method());
  });
  // The same loaded client sees the same incompatible ID until it reloads.
  await page.route(profileURL, async (route) => {
    if (documents > 1) return route.continue();
    outdatedReads++;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    const current: ProfileView = await response.json();
    await route.fulfill({
      response,
      json: {
        ...current,
        rules_id: 'lake-notes-b01b7204c3eec33dfe679523a2855ede5f782cc7ab967c3809fd06319bfe7601',
      },
    });
  });
  await page.goto(gameURL);
  await expect(page.getByText(u.rulesChanged)).toBeVisible();
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page.getByRole('button', { name: u.reloadPage }).click(),
  ]);
  await expect(page.locator('.lake-original #startButton')).toBeDisabled();
  expect(documents).toBe(2);
  expect(outdatedReads).toBe(1);
  expect(writes).toEqual([]);
  await page.unroute(profileURL);
  const before = await profile(ctx);
  await configure(admin);
  await page.reload();
  expect((await profile(ctx)).wallet).toEqual(before.wallet);
  await expect(page.locator('.lake-original #scenery')).toHaveCSS(
    'background-image',
    /url\(.*assets\/lake-notes\/scene-lake/,
  );
  for (const menu of ['location', 'skill', 'shop', 'basket', 'catalog', 'contracts']) {
    await page.locator('.lake-original #' + menu + 'Button').click();
    const dialog = page.locator('.lake-original #' + menu + 'Modal');
    await expect(dialog).toBeVisible();
    if (menu === 'shop') expect(await dialog.locator('.rod-shop-art').count()).toBe(6);
    if (menu === 'catalog')
      expect(await dialog.locator('.catalog-entry').count()).toBeGreaterThanOrEqual(18);
    await noOverflow(page);
    await dialog.locator('#' + menu + 'Close').click();
    await expect(dialog).toBeHidden();
  }
  for (const d of ['general_to_coins', 'coins_to_game', 'game_to_coins', 'coins_to_general']) {
    await page.getByLabel(u.direction, { exact: true }).selectOption(d);
    await page.getByRole('button', { name: u.quote, exact: true }).click();
    await expect(page.locator('.lake-quote')).toContainText('0.125');
    await page.getByRole('button', { name: u.exchangeConfirm, exact: true }).click();
    await expect(page.getByText(u.exchangeSaved, { exact: true })).toBeVisible();
  }
  expect((await profile(ctx)).wallet).toEqual(before.wallet);
  const finances = await profile(ctx);
  const funding = await api(ctx, base + '/exchange', 'POST', {
    direction: 'general_to_coins',
    quantity: '605',
    expected_settings_revision: finances.settings.revision,
    expected_profile_revision: finances.revision,
  });
  expect(funding.status(), await funding.text()).toBe(200);
  for (const action of [
    { action: 'buy_gear', id: 'fiberglassRod' },
    { action: 'buy_bait', id: 'basic', quantity: 2 },
    { action: 'select_bait', id: 'basic' },
  ]) {
    const result = await api(ctx, base + '/actions', 'POST', {
      ...action,
      expected_profile_revision: (await profile(ctx)).revision,
    });
    expect(result.status(), await result.text()).toBe(200);
  }
  await page.reload();
  const firstSave = page.waitForResponse('**/casts/*/checkpoint');
  await page.locator('.lake-original #startButton').click();
  const reply = await firstSave;
  expect(reply.status()).toBe(200);
  expect(await reply.headerValue('content-encoding')).toBe('deflate');
  const confirmed = await reply.json();
  expect(confirmed.cast.ack_tick).toBe(120);
  expect(confirmed.profile.cast).toEqual(confirmed.cast);
  await expect
    .poll(async () => (await profile(ctx)).cast?.ack_tick ?? 0, { timeout: 8000 })
    .toBeGreaterThanOrEqual(120);
  const paused = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/pause') && response.request().method() === 'POST',
  );
  await page.locator('.lake-back').click();
  expect((await paused).status()).toBe(200);
  const saved = (await profile(ctx)).cast!;
  // Keep the shell mounted beyond its session freshness window. Returning by
  // in-app navigation must survive the resulting same-account session refresh.
  await page.waitForTimeout(15_100);
  const sessionRefresh = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/session' && response.status() === 200,
  );
  await page.locator('a[href="/games/lake-notes"]').click();
  await sessionRefresh;
  await expect(page.locator('.lake-original #overlayButton')).toBeVisible();
  await page.close();
  page = await ctx.newPage();
  await page.goto(fixture().user_url + '/games/lake-notes');
  await expect(page.locator('.lake-original #overlayButton')).toBeVisible();
  const reconnected = (await profile(ctx)).cast;
  expect(reconnected).toMatchObject({ id: saved.id, ack_tick: saved.ack_tick, paused: true });
  expect(reconnected?.state.plan).toEqual(saved.state.plan);
  const resumed = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/resume'),
  );
  await page.locator('.lake-original #overlayButton').click();
  const resumedResponse = await resumed;
  expect(resumedResponse.status(), await resumedResponse.text()).toBe(200);
  await expect
    .poll(async () => BigInt((await profile(ctx)).cast?.generation ?? '0'))
    .toBeGreaterThan(BigInt(saved.generation));
  await expect
    .poll(async () => (await profile(ctx)).cast?.ack_tick ?? 0, { timeout: 8000 })
    .toBeGreaterThan(saved.ack_tick);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const leaving = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/pause'),
  );
  await page.locator('.lake-back').click();
  expect((await leaving).status()).toBe(200);
  const stopped = await profile(ctx);
  expect(stopped.cast?.state.snapshot.bait).toBe('basic');
  await control(ctx, 'restart');
  const recovered = await profile(ctx);
  expect(recovered.cast).toBeNull();
  expect(recovered.profile.baitStock.basic).toBe(stopped.profile.baitStock.basic + 1);
  expect(recovered.wallet).toEqual(stopped.wallet);
  const archived = await api(ctx, base + '/casts/' + saved.id);
  expect(archived.status()).toBe(200);
  expect((await archived.json()).cast).toMatchObject({
    id: saved.id,
    phase: 'cancelled',
    paused: true,
    readonly: true,
    ack_tick: stopped.cast?.ack_tick,
  });
  await page.locator('a[href="/games/lake-notes"]').click();
  await page.locator('.lake-original #startButton').click();
  await expect.poll(async () => (await profile(ctx)).cast?.id).toMatch(/^lnc_/);
  expect((await profile(ctx)).cast?.id).not.toBe(saved.id);
  await configure(admin, false);
  await page.reload();
  await expect(page.getByText(u.closed, { exact: true })).toBeVisible();
  expect((await profile(ctx)).cast?.paused).toBe(true);
  await ctx.close();
  await admin.close();
});
test('two tabs see a revised exchange rate and recover from a stale preview', async ({
  browser,
}) => {
  const admin = await context(browser, true),
    ctx = await context(browser, false, 2, 'en', 390);
  const first = await ctx.newPage(),
    second = await ctx.newPage();
  try {
    await configure(admin);
    const game = fixture().user_url + '/games/lake-notes';
    await first.goto(game);
    const batches = first.getByLabel(u.batches, { exact: true });
    const preview = first.getByRole('button', { name: u.quote, exact: true });
    const confirm = first.getByRole('button', { name: u.exchangeConfirm, exact: true });
    await first.getByLabel(u.direction, { exact: true }).selectOption('general_to_coins');
    await batches.fill('2');
    await configure(admin, true, '7');
    await preview.click();
    await expect(first.locator('.lake-exchange')).toContainText(/Exchange rate:.*7 coins/i);
    await expect(first.locator('.lake-quote')).toContainText(/14 coins/i);
    await noOverflow(first);

    await second.goto(game);
    await second.getByLabel(u.direction, { exact: true }).selectOption('general_to_coins');
    await second.getByRole('button', { name: u.quote, exact: true }).click();
    await second.getByRole('button', { name: u.exchangeConfirm, exact: true }).click();
    await expect(second.getByText(u.exchangeSaved, { exact: true })).toBeVisible();
    const latest = await profile(ctx);
    await confirm.click();
    await expect(first.getByText(u.exchangeConflict, { exact: true })).toBeVisible();
    await expect(confirm).toBeDisabled();
    await expect(batches).toHaveValue('2');
    await preview.click();
    await expect(confirm).toBeEnabled();
    await expect(first.getByText(u.exchangeConflict, { exact: true })).toHaveCount(0);
    await expect(first.getByRole('alert')).toHaveCount(0);
    expect((await profile(ctx)).wallet).toEqual(latest.wallet);
  } finally {
    await ctx.close();
    await admin.close();
  }
});

test('unknown exchange reuses its receipt after a failed refresh and game closure', async ({
  browser,
}) => {
  const admin = await context(browser, true),
    ctx = await context(browser, false, 2),
    page = await ctx.newPage();
  await configure(admin);
  await page.goto(fixture().user_url + '/games/lake-notes');
  const before = await profile(ctx);
  const keys: string[] = [];
  await page.route('**' + base + '/exchange', async (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    const response = await route.fetch();
    if (keys.length === 1) await route.abort('connectionreset');
    else await route.fulfill({ response });
  });
  await page.getByLabel(u.direction, { exact: true }).selectOption('general_to_coins');
  const batches = page.getByLabel(u.batches, { exact: true });
  await batches.fill('2');
  await page.getByRole('button', { name: u.quote, exact: true }).click();
  await expect(page.locator('.lake-quote')).toBeVisible();
  await page.getByRole('button', { name: u.exchangeConfirm, exact: true }).click();
  await expect(page.getByText(u.exchangeUnknown, { exact: true })).toBeVisible();
  // The exchange advanced the profile but its reply was lost. Starting from
  // the stale page triggers a refresh. Losing that read must not lose the key.
  await page.route('**' + base + '/profile', (route) => route.abort('failed'), { times: 2 });
  const start = page.waitForResponse('**' + base + '/casts');
  await page.locator('.lake-original #startButton').click();
  expect((await start).status()).toBe(409);
  const read = page.getByRole('button', { name: u.refreshProgress, exact: true });
  await expect(read).toBeVisible();
  await expect(page.getByText(u.exchangeUnknown, { exact: true })).toBeVisible();
  await expect(batches).toHaveValue('2');
  await configure(admin, false);
  await read.click();
  await expect(page.getByText(u.closed, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: u.retry, exact: true }).click();
  await expect(page.getByText(u.exchangeSaved, { exact: true })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  const after = await profile(ctx);
  expect(BigInt(after.profile.coins) - BigInt(before.profile.coins)).toBe(6n);
  expect(BigInt(before.wallet.general_milli) - BigInt(after.wallet.general_milli)).toBe(250n);
  await ctx.close();
  await admin.close();
});
test('two tabs check a changed cast before resuming and preserve moves on pause', async ({
  browser,
}) => {
  const admin = await context(browser, true),
    ctx = await context(browser, false, 2);
  const first = await ctx.newPage(),
    second = await ctx.newPage();
  const game = fixture().user_url + '/games/lake-notes';
  const overlay = first.locator('.lake-original #overlayButton');
  const other = second.locator('.lake-original #overlayButton');
  const note = first.locator('.lake-save-note');
  const writes: string[] = [];
  const otherWrites: string[] = [];
  second.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.startsWith(base + '/casts'))
      otherWrites.push(path.split('/').at(-1)!);
  });
  first.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.startsWith(base + '/casts/'))
      writes.push(path.split('/').at(-1)!);
  });
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await configure(admin);
    await first.goto(game);
    await second.goto(game);
    const secondStart = second.locator('.lake-original #startButton');
    await expect(secondStart).toBeEnabled();
    await first.route(
      '**/casts/*/checkpoint',
      async (route) => {
        await delayed;
        await route.continue();
      },
      { times: 1 },
    );
    await first.locator('.lake-original #startButton').click();
    await expect.poll(() => writes).toEqual(['checkpoint']);
    // Both tabs saw an empty lake. The second start returns the existing cast,
    // without advancing it, spending more bait or granting control.
    const before = await profile(ctx);
    const existing = second.waitForResponse('**/games/lake-notes/casts');
    await secondStart.click();
    expect((await existing).status()).toBe(200);
    const otherNote = second.locator('.lake-save-note');
    await expect(otherNote).toContainText(u.takeOverHint);
    await expect(other).toHaveText(u.takeOver);
    expect(otherWrites).toEqual(['casts']);
    const seen = await profile(ctx);
    expect(seen.cast).toEqual(before.cast);
    expect(seen.profile.baitStock).toEqual(before.profile.baitStock);
    const takeover = second.waitForResponse('**/casts/*/resume');
    await other.click();
    expect((await takeover).status()).toBe(200);
    await expect(other).toBeHidden();
    const pause = second.waitForResponse('**/casts/*/pause');
    await second.locator('.lake-platform-controls').getByRole('button', { name: u.pause }).click();
    expect((await pause).status()).toBe(200);
    const saved = (await profile(ctx)).cast!;
    expect(saved.ack_tick).toBeGreaterThan(0);
    expect(saved.paused).toBe(true);

    release();
    await expect(overlay).toHaveText(u.checkSaved);
    await expect(note).toContainText(u.controllerLost);
    await first.route('**/casts/' + saved.id, (route) => route.abort('failed'), { times: 1 });
    await overlay.click();
    await expect(note).toContainText(u.readFailed);
    await expect(note).not.toContainText(u.saved);
    await first.bringToFront();
    const actions = first.locator('.lake-original .overlay-actions button:visible');
    await withEnlargedView(first, 280, 'both', async () => {
      await expect(actions).toHaveCount(2);
      await expectWholeWords(actions);
    });
    await overlay.focus();
    await first.keyboard.down('Enter');
    await expect(overlay).toHaveText(u.resume);
    await expect(note).toContainText(u.saved);
    // WebKit can keep focus across a quick response. Repeated keydowns
    // are part of the read, even if they reach the newly enabled button.
    await overlay.focus();
    await first.keyboard.down('Enter');
    await first.keyboard.up('Enter');
    expect((await profile(ctx)).cast).toEqual(saved);
    await withEnlargedView(first, 280, 'both', async () => {
      await expect(actions).toHaveCount(3);
      await expectWholeWords(actions);
      for (const button of await actions.all()) {
        await button.focus();
        await expect(button).toBeInViewport({ ratio: 1 });
        const fullyVisible = await button.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const card = node.closest('.overlay-card')!.getBoundingClientRect();
          return rect.top >= card.top && rect.bottom <= card.bottom;
        });
        expect(fullyVisible).toBe(true);
      }
    });
    await expect(overlay).toBeEnabled();
    expect(writes).toEqual(['checkpoint']);
    const resume = first.waitForResponse('**/casts/*/resume');
    await overlay.press('Enter');
    const response = await resume;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({
      generation: saved.generation,
      expected_revision: saved.revision,
    });
    await expect(overlay).toBeHidden();
  } finally {
    release();
    await ctx.close();
    await admin.close();
  }
});

test('game layout, menus and cover fit both themes and small screens', async ({ browser }) => {
  const admin = await context(browser, true);
  await configure(admin);
  for (const [language, theme, width, height] of [
    ['en', 'light', 1440, 900],
    ['zh', 'dark', 1280, 720],
    ['en', 'dark', 390, 844],
    ['zh', 'light', 720, 420],
  ] as const) {
    const ctx = await context(browser, false, 1, language, width),
      page = await ctx.newPage();
    await page.setViewportSize({ width, height });
    await page.addInitScript((theme) => localStorage.setItem('nb.theme', theme), theme);
    await page.goto(fixture().user_url + '/games/lake-notes');
    await expect(page.locator('.lake-original #scenery')).toBeVisible();
    await noOverflow(page);
    const menus = page.locator('.lake-original .dock');
    const clipped = await menus.evaluate((el) => {
      const bounds = el.getBoundingClientRect();
      return Array.from(el.querySelectorAll('button'))
        .filter((button) => {
          const b = button.getBoundingClientRect();
          return (
            b.left < bounds.left - 1 ||
            b.right > bounds.right + 1 ||
            button.scrollWidth > button.clientWidth + 1
          );
        })
        .map((button) => ({
          text: button.textContent,
          width: button.clientWidth,
          contentWidth: button.scrollWidth,
        }));
    });
    expect(clipped).toEqual([]);
    await page.locator('.lake-original #catalogButton').click();
    const dialog = page.locator('.lake-original #catalogModal');
    await expect(dialog).toBeVisible();
    await noOverflow(page);
    await dialog.locator('#catalogClose').click();
    await expect(dialog).toBeHidden();
    if ([1440, 390].includes(width)) await screenshot(page, 'lake-' + theme + '-' + width + '.png');
    await page.goto(fixture().user_url + '/games');
    const card = page.locator('a[href="/games/lake-notes"]');
    await expect(card).toBeVisible();
    await noOverflow(page);
    const shared = language === 'zh' ? commonZh.common.lakeNotes : c;
    await page.route(
      (url) => url.pathname === '/assets/lake-notes/cover.png',
      (route) => route.abort('failed'),
    );
    await page.reload();
    await card.scrollIntoViewIfNeeded();
    await expect(page.getByRole('img', { name: shared.coverAlt, exact: true })).toBeVisible();
    await expect(page.locator('.lake-cover-fallback')).toHaveText(shared.title);
    await ctx.close();
  }
  await admin.close();
});
