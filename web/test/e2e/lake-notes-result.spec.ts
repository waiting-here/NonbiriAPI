import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'vite';
import { expect, test } from './test';
import { expectWholeWords } from '../controls';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import type { CastResult, ProfileView, Quote } from '../../src/user/activities/lake-notes/api';

test.use({ locale: 'zh-CN' });

let rules: typeof import('../../src/user/activities/lake-notes/rules');
test.beforeAll(async () => {
  // Load the JSON catalog with the same transforms as the application.
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null },
  });
  try {
    rules = (await server.ssrLoadModule(
      '/src/user/activities/lake-notes/rules/index.ts',
    )) as typeof rules;
  } finally {
    await server.close();
  }
});

function lakeProfile(): ProfileView {
  return {
    readonly: false,
    revision: '1',
    rules_id: rules.RULES_ID,
    profile: rules.initialProfile(),
    cast: null,
    wallet: { general_milli: '0', game_milli: '0' },
    settings: {
      revision: '1',
      enabled: true,
      exchanges: {
        coins_to_general: { enabled: false, source_amount: '', target_amount: '' },
        general_to_coins: { enabled: false, source_amount: '', target_amount: '' },
        coins_to_game: { enabled: false, source_amount: '', target_amount: '' },
        game_to_coins: { enabled: false, source_amount: '', target_amount: '' },
      },
    },
  };
}

test('exchange preview keeps its position at the bottom and fits when zoomed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const view = lakeProfile();
  view.wallet.general_milli = '9007199254740993125';
  view.profile.coins = '50';
  view.settings.exchanges.coins_to_general = {
    enabled: true,
    source_amount: '10',
    target_amount: '1000',
    daily_source_limit: '100',
  };
  const reply: Quote = {
    direction: 'coins_to_general',
    quantity: '1',
    source_amount: '10',
    target_amount: '1000',
    source_lot: '10',
    target_lot: '1000',
    settings_revision: view.settings.revision,
    profile_revision: view.revision,
    coins: '50',
    wallet: view.wallet,
    daily_source_remaining: '100',
    daily_reset_at: 1800000000,
  };
  const calls: string[] = [];
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(USER_ORIGIN + '/api/games/lake-notes/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'GET' && path.endsWith('/profile'))
      return route.fulfill({ json: view });
    calls.push(path);
    if (!path.endsWith('/exchange/quote')) return route.fulfill({ status: 403, json: {} });
    await waiting;
    return route.fulfill({ json: reply });
  });
  await page.goto(USER_ORIGIN + '/games/lake-notes');
  const preview = page.getByRole('button', { name: 'Preview exchange' });
  const confirm = page.getByRole('button', { name: 'Confirm exchange' });
  await expect(preview).toBeEnabled();
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
  });
  const y = () => preview.evaluate((el) => el.getBoundingClientRect().top);
  const before = await y();
  try {
    await preview.dblclick();
    await expect(preview).toHaveAttribute('aria-busy', 'true');
    await expect(preview).toBeFocused();
    expect(Math.abs((await y()) - before)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Enter');
    await expect(confirm).toBeDisabled();
  } finally {
    release();
  }
  await expect(confirm).toBeEnabled();
  await expect(preview).toBeFocused();
  expect(calls).toEqual(['/api/games/lake-notes/exchange/quote']);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
    document.documentElement.style.zoom = '2';
  });
  const reset = page.locator('.lake-daily-allowance p').nth(1);
  await expect(reset).toContainText('2027');
  await expectWholeWords(reset, '[0-9]+:[0-9]+|[0-9]+|[AP]M|[A-Za-z]{3,}');
  const wallet = page.locator('.game-wallets');
  await expect(wallet).toContainText('9,007,199,254,740,993.125');
  for (const item of [wallet, preview, confirm]) {
    await expect(item).toBeVisible();
    await expect
      .poll(() =>
        item.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.left >= -1 && r.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
        }),
      )
      .toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
});

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test('debris confirmation stays live at ' + width + 'px in ' + theme, async ({ page }) => {
      const { RULES_ID, start, step } = rules;
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.addInitScript((value) => localStorage.setItem('nb.theme', value), theme);
      const consoleErrors = collectConsoleViolations(page);
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      let view = lakeProfile();
      view.profile.records.lake_carp = {
        caught: '1',
        maxLength: 30,
        bestQuality: 0,
        perfectCount: '0',
      };
      let starts = 0;
      let checkpoints = 0;
      let confirm!: () => void;
      const confirmation = new Promise<void>((resolve) => {
        confirm = resolve;
      });
      await page.route(USER_ORIGIN + '/api/games/lake-notes/**', async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === 'GET' && path.endsWith('/profile')) {
          await route.fulfill({ json: view });
        } else if (request.method() === 'POST' && path.endsWith('/casts')) {
          starts++;
          const prediction = start(view.profile, () => 0, 1);
          expect(prediction.cast.plan.debris).toBeTruthy();
          const cast: CastResult['cast'] = {
            id: 'lnc_' + (starts === 1 ? 'A' : 'B').repeat(22),
            rules_id: RULES_ID,
            generation: '1',
            revision: '1',
            ack_tick: 0,
            phase: 'waiting',
            paused: false,
            readonly: false,
            state: prediction.cast,
            profile_revision: view.revision,
          };
          view = { ...view, profile: prediction.profile, cast };
          await route.fulfill({ json: { cast, profile: view } });
        } else if (request.method() === 'POST' && path.endsWith('/checkpoint')) {
          checkpoints++;
          const cast = structuredClone(view.cast!);
          const savedProfile = structuredClone(view.profile);
          const input = request.postDataJSON();
          for (let tick = cast.state.tick; tick < input.to_tick; tick++)
            step(savedProfile, cast.state, false);
          expect(cast.state.result?.debris).toBeTruthy();
          expect(cast.state.fish).toBeUndefined();
          cast.phase = 'success';
          cast.ack_tick = cast.state.tick;
          cast.revision = '2';
          cast.profile_revision = String(BigInt(view.revision) + 1n);
          await confirmation;
          view = { ...view, revision: cast.profile_revision, profile: savedProfile, cast };
          await route.fulfill({ json: { cast, profile: view } });
        } else await route.fallback();
      });
      await page.goto(USER_ORIGIN + '/games/lake-notes');
      await page.locator('.lake-original #startButton').click();
      const title = page.locator('.lake-original #overlayTitle');
      const button = page.locator('.lake-original #overlayButton');
      await expect(title).toHaveText('正在确认结果');
      await expect(title).toBeVisible();
      await expect(button).toBeDisabled();
      await expect(page.locator('.lake-original #fish')).toHaveCSS('opacity', '0');
      await expect(page.locator('.lake-original #catchBar')).not.toHaveClass(/\bhit\b/);
      consoleErrors.assertNone();
      const folder = 'test-results/lake-trash-result';
      await mkdir(folder, { recursive: true });
      await page.screenshot({
        path: join(folder, 'confirming-' + theme + '-' + width + '.png'),
        animations: 'disabled',
      });
      confirm();
      await expect(title).toHaveText('捞起一份杂物');
      await expect(title).toBeVisible();
      await expect(button).toBeEnabled();
      await expect
        .poll(() =>
          page
            .locator('.lake-original #catchArt')
            .evaluate((image) => (image as HTMLImageElement).naturalWidth),
        )
        .toBeGreaterThan(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: join(folder, 'confirmed-' + theme + '-' + width + '.png'),
        animations: 'disabled',
      });
      await button.click();
      await expect.poll(() => starts).toBe(2);
      await expect.poll(() => checkpoints).toBe(2);
      await expect(title).toHaveText('捞起一份杂物');
      consoleErrors.assertNone();
    });
  }
}
