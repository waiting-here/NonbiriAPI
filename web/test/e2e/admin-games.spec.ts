import { expect, test } from './test';
import {
  assertNoSensitiveBrowserPersistence,
  collectConsoleViolations,
  installURLPersistenceObserver,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
  useNarrowReducedMotion as configureNarrowReducedMotion,
} from './support';
import { ADMIN_ORIGIN } from './ports';
import type { GamesConfig } from '../../src/admin/features/operations/economy';

type BrowserContext = Parameters<typeof installURLPersistenceObserver>[0];
type Page = Parameters<typeof collectConsoleViolations>[0];
type RouteHandler = NonNullable<Parameters<Page['route']>[1]>;
type Route = Parameters<RouteHandler>[0];

const EPHEMERAL_MARKER = 'admin-games-ephemeral-marker';

const INITIAL_CONFIG: GamesConfig = {
  blackjack: {
    enabled: false,
    min_stake: '1000',
    max_stake: '50000',
    stake_step: '1000',
    default_stake: '5000',
    rake_bp: { platform: 100, welfare: 100, thursday: 100 },
    quick_stakes: ['1000', '5000', '10000', '50000'],
  },
  bidding: duelConfigFixture('bidding'),
  likes: duelConfigFixture('likes'),
  gwent: duelConfigFixture('gwent'),
  lakenotes: {
    enabled: false,
    exchanges: {
      coins_to_general: {
        enabled: false,
        source_amount: '',
        target_amount: '',
        daily_source_limit: '',
      },
      general_to_coins: {
        enabled: false,
        source_amount: '',
        target_amount: '',
        daily_source_limit: '',
      },
      coins_to_game: {
        enabled: false,
        source_amount: '',
        target_amount: '',
        daily_source_limit: '',
      },
      game_to_coins: {
        enabled: false,
        source_amount: '',
        target_amount: '',
        daily_source_limit: '',
      },
    },
  },
  bluewhale: {
    enabled: false,
    price: '100',
    express_first_clear_reward: '1000',
    express_first_clear_reward_a1: '200',
    express_first_clear_reward_a4: '600',
    express_first_clear_reward_a8: '1000',
    express_first_clear_reward_a11: '1000',
    express_first_clear_reward_a14: '1000',
    express_first_clear_reward_a17: '1000',
    voyage_first_clear_reward: '5000',
    voyage_first_clear_reward_a1: '1000',
    voyage_first_clear_reward_a4: '3000',
    voyage_first_clear_reward_a8: '5000',
    voyage_first_clear_reward_a11: '5000',
    voyage_first_clear_reward_a14: '5000',
    voyage_first_clear_reward_a17: '5000',
    endless_first_clear_reward: '1000',
    endless_first_clear_reward_a1: '200',
    endless_first_clear_reward_a4: '600',
    endless_first_clear_reward_a8: '1000',
    endless_first_clear_reward_a11: '1000',
    endless_first_clear_reward_a14: '1000',
    endless_first_clear_reward_a17: '1000',
    bossrush_first_clear_reward: '500',
    escort_first_clear_reward: '1500',
  },
  steadycatch: { enabled: false, price: '0', first_clear_reward: '0' },
  revision: '7',
  master_enabled: true,
  fishing: {
    blue_fish_chance_bps: 1000,
    milk_crab_chance_bps: 1000,
    enabled: true,
    bait_prices: { worm: '2.5', lure: '5', premium: '7.5' },
    rtp_percent: { standard: 90, premium: 88 },
    rake_bp: { platform: 100, welfare: 100, thursday: 100 },
    treasure_multipliers: { bottle: 2, clover: 3, shell: 5 },
  },
  linklink: {
    enabled: true,
    specs: {
      '6x8': { enabled: true, price: '1' },
      '8x8': { enabled: true, price: '2' },
      '10x10': { enabled: false, price: '3.125' },
    },
  },
  rps: {
    enabled: true,
    modes: {
      quick: {
        enabled: true,
        base: '1',
        pumps_bp: { platform: 100, welfare: 200, thursday: 300 },
        queue_seconds: 60,
        gesture_seconds: 10,
        dealer_seconds: 10,
        follower_seconds: 10,
        queue_capacity: 1_024,
      },
      standard: {
        enabled: true,
        base: '2',
        pumps_bp: { platform: 200, welfare: 300, thursday: 400 },
        queue_seconds: 90,
        gesture_seconds: 15,
        dealer_seconds: 12,
        follower_seconds: 12,
        queue_capacity: 2_048,
      },
      deathmatch: {
        enabled: false,
        base: '3',
        pumps_bp: { platform: 300, welfare: 400, thursday: 500 },
        queue_seconds: 120,
        gesture_seconds: 20,
        dealer_seconds: 15,
        follower_seconds: 15,
        queue_capacity: 4_096,
      },
    },
  },
};

async function fulfillJSON(route: Route, value: unknown) {
  await route.fulfill({
    status: 200,
    headers: { 'cache-control': 'no-store', 'content-type': 'application/json' },
    body: JSON.stringify(value),
  });
}

type MutableRPSMode = Omit<GamesConfig['rps']['modes']['quick'], 'queue_capacity'>;
type GamesPatch = {
  bluewhale: GamesConfig['bluewhale'];
  blackjack: GamesConfig['blackjack'];
  expected_revision: string;
  master_enabled: boolean;
  fishing: GamesConfig['fishing'];
  linklink: GamesConfig['linklink'];
  rps: {
    enabled: boolean;
    modes: Record<'quick' | 'standard' | 'deathmatch', MutableRPSMode>;
  };
};

function applyPatch(config: GamesConfig, rawPatch: Record<string, unknown>): GamesConfig {
  const patch = rawPatch as GamesPatch;
  return {
    blackjack: structuredClone(patch.blackjack),
    bidding: structuredClone(config.bidding),
    likes: structuredClone(config.likes),
    gwent: structuredClone(config.gwent),
    lakenotes: structuredClone(config.lakenotes),
    steadycatch: structuredClone(config.steadycatch),
    bluewhale: structuredClone(patch.bluewhale),
    revision: String(BigInt(config.revision) + 1n),
    master_enabled: patch.master_enabled,
    fishing: structuredClone(patch.fishing),
    linklink: structuredClone(patch.linklink),
    rps: {
      enabled: patch.rps.enabled,
      modes: {
        quick: {
          ...structuredClone(patch.rps.modes.quick),
          queue_capacity: config.rps.modes.quick.queue_capacity,
        },
        standard: {
          ...structuredClone(patch.rps.modes.standard),
          queue_capacity: config.rps.modes.standard.queue_capacity,
        },
        deathmatch: {
          ...structuredClone(patch.rps.modes.deathmatch),
          queue_capacity: config.rps.modes.deathmatch.queue_capacity,
        },
      },
    },
  };
}

async function prepare(
  context: BrowserContext,
  page: Page,
  config: { current: GamesConfig; patches: Record<string, unknown>[] },
  preferences = { locale: 'en', theme: 'dark' },
) {
  const consoleGuard = collectConsoleViolations(page);
  await installURLPersistenceObserver(context, [EPHEMERAL_MARKER]);
  await configureNarrowReducedMotion(page);
  await page.addInitScript(({ locale, theme }) => {
    localStorage.setItem('nb.lang', locale);
    localStorage.setItem('nb.theme', theme);
  }, preferences);
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/games/config',
    body: INITIAL_CONFIG,
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/games/active-counts',
    body: { games: [], queues: [] },
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      url.origin === ADMIN_ORIGIN &&
      request.method() === 'GET' &&
      url.pathname === '/admin/api/games/config'
    ) {
      await fulfillJSON(route, config.current);
      return;
    }
    if (
      url.origin !== ADMIN_ORIGIN ||
      request.method() !== 'PATCH' ||
      url.pathname !== '/admin/api/games/config'
    ) {
      await route.fallback();
      return;
    }
    const patch = request.postDataJSON() as Record<string, unknown>;
    config.patches.push(patch);
    config.current = applyPatch(config.current, patch);
    await fulfillJSON(route, config.current);
  });
  return consoleGuard;
}

test('admin games route performs authoritative PATCH with keyboard input at 390px and 200% zoom', async ({
  context,
  page,
}) => {
  const config = {
    current: structuredClone(INITIAL_CONFIG),
    patches: [] as Record<string, unknown>[],
  };
  const consoleGuard = await prepare(context, page, config);

  await page.goto(`${ADMIN_ORIGIN}/games`);
  await expect(page.getByRole('heading', { name: 'Game configuration' })).toBeVisible();
  expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');
  await expect(page.getByLabel('Games master switch')).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Enable Fishing', exact: true })).toBeChecked();

  const master = page.getByLabel('Games master switch');
  await master.focus();
  await page.keyboard.press('Space');
  const pause = page.getByRole('alertdialog');
  await expect(pause).toContainText('Fishing');
  await expect(pause).toContainText('Link');
  await pause.getByRole('button', { name: 'Cancel' }).click();
  await expect(master).toBeChecked();
  expect(config.patches).toHaveLength(0);

  await page.getByRole('button', { name: 'Fishing Game settings', exact: true }).click();
  const worm = page.getByLabel('Worm bait', { exact: true });
  await worm.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('3');
  const chance = page.getByLabel('Blue-fish probability', { exact: true });
  await expect(chance).toHaveValue('10');
  await chance.fill('37.5');
  const save = page.getByRole('button', { name: 'Save all changes', exact: true });
  const milkChance = page.getByLabel('Milk-crab probability', { exact: true });
  await expect(milkChance).toHaveValue('10');
  await milkChance.fill('70');
  await expect(save).toBeDisabled();
  await milkChance.fill('20.25');
  await save.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => config.patches.length).toBe(1);
  expect(config.patches[0]).toEqual({
    expected_revision: '7',
    master_enabled: true,
    blackjack: INITIAL_CONFIG.blackjack,
    bidding: INITIAL_CONFIG.bidding,
    likes: INITIAL_CONFIG.likes,
    gwent: INITIAL_CONFIG.gwent,
    steadycatch: INITIAL_CONFIG.steadycatch,
    bluewhale: INITIAL_CONFIG.bluewhale,
    lakenotes: INITIAL_CONFIG.lakenotes,
    fishing: {
      ...INITIAL_CONFIG.fishing,
      blue_fish_chance_bps: 3750,
      milk_crab_chance_bps: 2025,
      bait_prices: { ...INITIAL_CONFIG.fishing.bait_prices, worm: '3' },
    },
    linklink: INITIAL_CONFIG.linklink,
    rps: {
      enabled: INITIAL_CONFIG.rps.enabled,
      modes: {
        quick: {
          enabled: true,
          base: '1',
          pumps_bp: { platform: 100, welfare: 200, thursday: 300 },
          queue_seconds: 60,
          gesture_seconds: 10,
          dealer_seconds: 10,
          follower_seconds: 10,
        },
        standard: {
          enabled: true,
          base: '2',
          pumps_bp: { platform: 200, welfare: 300, thursday: 400 },
          queue_seconds: 90,
          gesture_seconds: 15,
          dealer_seconds: 12,
          follower_seconds: 12,
        },
        deathmatch: {
          enabled: false,
          base: '3',
          pumps_bp: { platform: 300, welfare: 400, thursday: 500 },
          queue_seconds: 120,
          gesture_seconds: 20,
          dealer_seconds: 15,
          follower_seconds: 15,
        },
      },
    },
  });
  expect(JSON.stringify(config.patches[0])).not.toContain('queue_capacity');
  await expect(page.getByRole('status').filter({ hasText: 'Game settings saved' })).toBeVisible();

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole('button', { name: 'Fishing Game settings', exact: true }).click();
  await expect(save).toBeVisible();
  await page.setViewportSize({ width: 780, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '200%';
  });
  await expect(save).toBeVisible();
  await expect(page.getByLabel('Worm bait', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(
    true,
  );
  await assertNoSensitiveBrowserPersistence(page, [EPHEMERAL_MARKER]);
  consoleGuard.assertNone();
});
import { duelConfigFixture } from '../duelConfigFixture';

test('pausing games preserves unrelated edits and remembers the previous modules after reload', async ({
  context,
  page,
}) => {
  const config = {
    current: structuredClone(INITIAL_CONFIG),
    patches: [] as Record<string, unknown>[],
  };
  await prepare(context, page, config);
  await page.goto(`${ADMIN_ORIGIN}/games`);
  const fishing = page.getByRole('button', { name: 'Fishing Game settings', exact: true });
  await fishing.click();
  await page.getByLabel('Worm bait', { exact: true }).fill('4.25');
  await page.getByRole('button', { name: 'Done, keep draft', exact: true }).click();
  await page.getByLabel('Games master switch').press('Space');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disable and save' }).click();
  await expect.poll(() => config.patches.length).toBe(1);
  expect(config.patches[0]).toMatchObject({
    expected_revision: '7',
    master_enabled: false,
    fishing: { enabled: false, bait_prices: { worm: '2.5' } },
    linklink: { enabled: false },
    rps: { enabled: false },
  });
  await expect(page.getByText(/Enabled before the last pause/)).toContainText('Fishing');
  await fishing.click();
  await expect(page.getByLabel('Worm bait', { exact: true })).toHaveValue('4.25');
  await page.getByRole('button', { name: 'Done, keep draft', exact: true }).click();
  await page.reload();
  await expect(page.getByText(/Enabled before the last pause/)).toContainText('Fishing');
});

test('admin validates quick amount count, duplicates and limits before saving the complete list', async ({
  context,
  page,
}) => {
  const config = {
    current: structuredClone(INITIAL_CONFIG),
    patches: [] as Record<string, unknown>[],
  };
  const errors = await prepare(context, page, config);
  await page.goto(`${ADMIN_ORIGIN}/games`);
  await page.getByRole('button', { name: 'Blackjack Game settings', exact: true }).click();
  const group = page.getByRole('group', { name: 'Quick stake amounts (0–8)' });
  const save = page.getByRole('button', { name: 'Save all changes', exact: true });
  await expect(group.getByRole('textbox')).toHaveCount(4);
  for (let i = 0; i < 4; i++)
    await group
      .getByRole('button', { name: /^Remove quick amount/ })
      .first()
      .click();
  for (let i = 0; i < 8; i++) {
    await group.getByRole('button', { name: 'Add quick amount' }).click();
    await group
      .getByRole('textbox')
      .nth(i)
      .fill(String((i + 1) * 1000));
  }
  await expect(group.getByRole('button', { name: 'Add quick amount' })).toBeDisabled();
  await group.getByRole('textbox').nth(1).fill('1000');
  await expect(save).toBeDisabled();
  expect(config.patches).toHaveLength(0);
  await group.getByRole('textbox').nth(1).fill('2000');
  await page.getByLabel('Minimum base stake', { exact: true }).fill('2000');
  await expect(save).toBeDisabled();
  await group.getByRole('button', { name: 'Remove quick amount 1', exact: true }).click();
  await save.click();
  await expect.poll(() => config.patches.length).toBe(1);
  expect(config.current.blackjack.min_stake).toBe('2000');
  expect(config.current.blackjack.quick_stakes).toEqual([
    '2000',
    '3000',
    '4000',
    '5000',
    '6000',
    '7000',
    '8000',
  ]);
  await page.getByRole('button', { name: 'Blackjack Game settings', exact: true }).click();
  for (let i = 0; i < 7; i++)
    await group
      .getByRole('button', { name: /^Remove quick amount/ })
      .first()
      .click();
  await save.click();
  await expect.poll(() => config.patches.length).toBe(2);
  expect(config.current.blackjack.quick_stakes).toEqual([]);
  errors.assertNone();
});

for (const scenario of [
  { width: 1440, height: 900, locale: 'en', theme: 'light' },
  { width: 768, height: 1024, locale: 'en', theme: 'dark' },
  { width: 390, height: 844, locale: 'en', theme: 'light' },
  { width: 390, height: 844, locale: 'zh', theme: 'dark' },
]) {
  test(`game panels retain labels, focus and drafts until explicitly closed at ${scenario.width} ${scenario.locale}`, async ({
    context,
    page,
  }) => {
    const config = {
      current: structuredClone(INITIAL_CONFIG),
      patches: [] as Record<string, unknown>[],
    };
    const guard = await prepare(context, page, config, scenario);
    await page.setViewportSize(scenario);
    await page.goto(`${ADMIN_ORIGIN}/games`);
    const rows = page.locator('.admin-game-row');
    await expect(rows).toHaveCount(10);
    const capture = async (name: string) => {
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: `${process.env.NONBIRI_VISUAL_DIR}/games-${scenario.locale}-${scenario.width}-${name}.png`,
          fullPage: true,
        });
    };
    await capture('overview');
    const count = await rows.count();
    for (let index = 0; index < count; index++) {
      const trigger = rows.nth(index).getByRole('button');
      await trigger.click();
      const dialog = page.locator('.nb-expandable-panel:not([hidden])');
      await expect(dialog).toBeVisible();
      for (const disclosure of await dialog.locator('details:not([open]) > summary').all())
        await disclosure.click();
      const unnamed = await dialog
        .locator('input:not([type="checkbox"])')
        .evaluateAll(
          (inputs) =>
            inputs.filter(
              (node) =>
                !(node as HTMLInputElement).labels?.length ||
                !Array.from((node as HTMLInputElement).labels!).some(
                  (label) => label.textContent?.trim() && label.getBoundingClientRect().width > 0,
                ),
            ).length,
        );
      expect(unnamed).toBe(0);
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await capture(`panel-${index}`);
      if (index === 0) {
        const amount = dialog.locator('input[name="fishing.bait_prices.worm"]');
        await amount.fill('3.25');
        const saveBar = page.locator('.nb-savebar');
        await expect(saveBar).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        for (const button of await saveBar.getByRole('button').all()) {
          const bounds = await button.boundingBox();
          expect(bounds).not.toBeNull();
          expect(bounds!.x).toBeGreaterThanOrEqual(0);
          expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(scenario.width);
        }
        await capture('unsaved');
        await page.keyboard.press('Escape');
        await expect(amount).toHaveValue('3.25');
        await expect(dialog).toBeVisible();
        await dialog
          .getByRole('button', { name: scenario.locale === 'zh' ? '关闭' : 'Close', exact: true })
          .click();
        await expect(trigger).toBeFocused();
        await trigger.click();
        await expect(amount).toHaveValue('3.25');
        await amount.fill('4');
        await dialog.getByRole('button', { name: /撤销本次|Discard edits made to/ }).click();
        await trigger.click();
        await expect(amount).toHaveValue('3.25');
      }
      await dialog
        .getByRole('button', { name: scenario.locale === 'zh' ? '关闭' : 'Close', exact: true })
        .click();
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    expect(config.patches).toEqual([]);
    guard.assertNone();
  });
}

for (const width of [390, 1440]) {
  test('admin can toggle each built-in companion at ' + width, async ({ context, page }) => {
    const zh = width === 390;
    const errors = await prepare(
      context,
      page,
      {
        current: structuredClone(INITIAL_CONFIG),
        patches: [],
      },
      { locale: zh ? 'zh' : 'en', theme: zh ? 'dark' : 'light' },
    );
    await page.setViewportSize({ width, height: 900 });
    const games = zh
      ? { bidding: '竞标对决', likes: '回合制对战', gwent: 'AI 昆特牌' }
      : { bidding: 'Bidding Duel', likes: 'Turn-based battle', gwent: 'AI Gwent' };
    const enabled = new Map(Object.keys(games).map((game) => [game, true]));
    await page.route('**/admin/api/games/*/companion**', async (route) => {
      const req = route.request(),
        parts = new URL(req.url()).pathname.split('/'),
        game = parts[4];
      if (req.method() === 'POST') {
        expect(parts.slice(5).join('/')).toBe('companion/settings');
        expect(req.headers()['idempotency-key']).toBeTruthy();
        enabled.set(game, req.postDataJSON().enabled);
      }
      return route.fulfill({
        json: {
          enabled: enabled.get(game),
          upload_available: true,
          upload_game_enabled: true,
          upload_global_enabled: true,
          official: {
            name: 'official',
            version: 0,
            difficulties: [1],
            versions: [
              { version: 0, status: 'ready', created_at: 0 },
              { version: 1, status: 'ready', created_at: 100 },
            ],
          },
          programs: [],
        },
      });
    });
    await page.goto(ADMIN_ORIGIN + '/games/companions');
    for (const [game, label] of Object.entries(games)) {
      await page.getByRole('tab', { name: label, exact: true }).click();
      const toggle = page.getByRole('switch', {
        name: zh ? '开放新的陪玩对局' : 'Allow new companion matches',
      });
      await expect(toggle).toBeChecked();
      const programs = page.locator('details').filter({
        has: page.getByText(zh ? '官方陪玩程序' : 'Official companion program', { exact: true }),
      });
      if (!(await programs.evaluate((el) => (el as HTMLDetailsElement).open))) {
        await programs.locator('summary').click();
      }
      for (const name of zh
        ? ['全站程序上传', '本游戏程序上传']
        : ['Site-wide program uploads', 'Program uploads for this game']) {
        const uploadGate = page.getByRole('switch', { name });
        await expect(uploadGate).toBeDisabled();
        await expect(uploadGate).not.toBeChecked();
      }
      await expect(
        page.getByText(
          zh ? 'v1.4.3 暂不支持程序上传。' : 'Program uploads are unavailable in v1.4.3.',
        ),
      ).toBeVisible();
      await expect(page.locator('input[type=file]')).toBeDisabled();
      await expect(
        page.getByRole('textbox', { name: zh ? '源代码' : 'Source code' }),
      ).toBeDisabled();
      await expect(
        page.getByRole('combobox', { name: zh ? '官方程序版本' : 'Official program version' }),
      ).toBeDisabled();
      for (const name of zh
        ? ['上传并编译', '启用此版本']
        : ['Upload and compile', 'Activate version'])
        await expect(page.getByRole('button', { name })).toBeDisabled();
      await page
        .getByText(zh ? '开放新的陪玩对局' : 'Allow new companion matches', { exact: true })
        .click();
      await expect.poll(() => enabled.get(game)).toBe(false);
      await expect(toggle).not.toBeChecked();
    }
    if (process.env.NONBIRI_VISUAL_DIR)
      await page.screenshot({
        path: process.env.NONBIRI_VISUAL_DIR + '/companion-admin-' + width + '.png',
      });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    errors.assertNone();
  });
}

test('save all Blue Whale reward bands independently with the shared entry price', async ({
  context,
  page,
}) => {
  const config = {
    current: structuredClone(INITIAL_CONFIG),
    patches: [] as Record<string, unknown>[],
  };
  await prepare(context, page, config);
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto(ADMIN_ORIGIN + '/games');
  const row = page.locator('.admin-game-row').filter({ hasText: 'Blue Whale (Test)' });
  await row.getByRole('switch').press('Space');
  await row.getByRole('button').click();
  const dialog = page.locator('.nb-expandable-panel:not([hidden])');
  const expected: GamesConfig['bluewhale'] = {
    enabled: true,
    price: '9.125',
    express_first_clear_reward: '0',
    express_first_clear_reward_a1: '0.001',
    express_first_clear_reward_a4: '33',
    express_first_clear_reward_a8: '34',
    express_first_clear_reward_a11: '45',
    express_first_clear_reward_a14: '46',
    express_first_clear_reward_a17: '47',
    voyage_first_clear_reward: '35',
    voyage_first_clear_reward_a1: '36',
    voyage_first_clear_reward_a4: '37',
    voyage_first_clear_reward_a8: '38',
    voyage_first_clear_reward_a11: '48',
    voyage_first_clear_reward_a14: '49',
    voyage_first_clear_reward_a17: '50',
    endless_first_clear_reward: '39',
    endless_first_clear_reward_a1: '40',
    endless_first_clear_reward_a4: '41',
    endless_first_clear_reward_a8: '42',
    endless_first_clear_reward_a11: '51',
    endless_first_clear_reward_a14: '52',
    endless_first_clear_reward_a17: '53',
    bossrush_first_clear_reward: '43',
    escort_first_clear_reward: '44',
  };
  const entry = (key: string) => dialog.locator('input[name="bluewhale.' + key + '"]');
  await expect(dialog.getByRole('spinbutton')).toHaveCount(24);
  await expect(entry('endless_first_clear_reward_a17')).toHaveAccessibleName(
    'Endless A17–A20 per level',
  );
  await expect(entry('voyage_first_clear_reward_a4')).toHaveAccessibleName(
    'Standard A4–A7 per level',
  );
  for (const [key, value] of Object.entries(expected))
    if (typeof value === 'string') await entry(key).fill(value);
  const visual = process.env.NONBIRI_VISUAL_DIR;
  if (visual) await dialog.screenshot({ path: `${visual}/whale-settings.png` });
  await dialog.getByRole('button', { name: 'Save all changes' }).click();
  await expect.poll(() => config.current.bluewhale).toEqual(expected);
  expect(config.patches).toHaveLength(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await row.getByRole('button').click();
  for (const [key, value] of Object.entries(expected))
    if (typeof value === 'string') await expect(entry(key)).toHaveValue(value);
  await expect(entry('endless_first_clear_reward_a17')).toBeVisible();
  if (visual) await dialog.screenshot({ path: `${visual}/whale-settings-mobile.png` });
  await entry('endless_first_clear_reward_a17').click();
  await expect(entry('endless_first_clear_reward_a17')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
