import { expect, test } from './test';
import {
  expectControlsInFrame,
  expectReadableNumbers,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import {
  assertNoSensitiveBrowserPersistence,
  assertReadableSelection,
  assertVisibleTabRoundTrip,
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
type GamesPatch = Omit<GamesConfig, 'revision' | 'rps'> & {
  expected_revision: string;
  rps: {
    enabled: boolean;
    modes: Record<'quick' | 'standard' | 'deathmatch', MutableRPSMode>;
  };
};

function applyPatch(config: GamesConfig, rawPatch: Record<string, unknown>): GamesConfig {
  const patch = rawPatch as GamesPatch;
  return {
    blackjack: structuredClone(patch.blackjack),
    bidding: structuredClone(patch.bidding),
    likes: structuredClone(patch.likes),
    gwent: structuredClone(patch.gwent),
    lakenotes: structuredClone(patch.lakenotes),
    steadycatch: structuredClone(patch.steadycatch),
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
  await expect(page.getByRole('status').filter({ hasText: 'Game settings saved' })).toHaveCount(0);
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
  await page.setViewportSize({ width: 375, height: 667 });
  await expect(page.locator('.nb-savebar')).toHaveCSS('position', 'sticky');
  await assertVisibleTabRoundTrip(page.getByLabel('Games master switch'), 8);
  await page.setViewportSize({ width: 320, height: 730 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '32px'));
  await assertVisibleTabRoundTrip(fishing, 8);
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await configureNarrowReducedMotion(page);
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
  for (const mode of Object.values(config.current.rps.modes)) expect(mode.enabled).toBe(false);
  for (const spec of Object.values(config.current.linklink.specs)) expect(spec.enabled).toBe(false);
  for (const game of [config.current.bidding, config.current.likes, config.current.gwent])
    for (const mode of Object.values(game.modes)) expect(mode.enabled).toBe(false);
  await expect(page.getByText(/Enabled before the last pause/)).toContainText('Fishing');
  await fishing.click();
  await expect(page.getByLabel('Worm bait', { exact: true })).toHaveValue('4.25');
  await withEnlargedView(page, 320, 'text', async () => {
    const enable = page.getByRole('button', { name: 'Enable master switch' });
    await expectWholeWords(enable);
    await expectControlsInFrame(enable, '.admin-game-panel-switch');
  });
  await page.getByRole('button', { name: 'Done, keep draft', exact: true }).click();
  await page.reload();
  await expect(page.getByText(/Enabled before the last pause/)).toContainText('Fishing');
  await page.getByRole('button', { name: 'Restore switches to draft' }).click();
  await expect(page.getByLabel('Games master switch')).toBeChecked();
  expect(config.patches).toHaveLength(1);
  await page.getByRole('button', { name: 'Save game configuration' }).click();
  await expect.poll(() => config.patches.length).toBe(2);
  expect(config.current.rps).toEqual(INITIAL_CONFIG.rps);
  expect(config.current.linklink).toEqual(INITIAL_CONFIG.linklink);
  expect(config.current.fishing.bait_prices.worm).toEqual(INITIAL_CONFIG.fishing.bait_prices.worm);
});

test('reads the entire pasted stake, quick amount and ticket before saving', async ({
  context,
  page,
}) => {
  const config = {
    current: structuredClone(INITIAL_CONFIG),
    patches: [] as Record<string, unknown>[],
  };
  const guard = await prepare(context, page, config);
  await page.goto(ADMIN_ORIGIN + '/games');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const save = button('Save all changes');
  const input = (name: string) => page.locator('input[name="' + name + '"]');
  await button('Blackjack Game settings').click();
  const stake = input('blackjack.default_stake');
  await stake.selectText();
  await page.keyboard.insertText(' '.repeat(16) + '20000');
  expect(await stake.inputValue()).toBe(' '.repeat(16) + '20000');
  const quick = input('blackjack.quick_stakes.1');
  await quick.selectText();
  await page.keyboard.insertText(' '.repeat(16) + '3000x');
  await expect(save).toBeDisabled();
  await button('Find setting').click();
  await expect(quick).toBeFocused();
  await expect(quick).toHaveValue(' '.repeat(16) + '3000x');
  await quick.fill(' '.repeat(16) + '3000.000');
  await button('Done, keep draft').click();
  await button('Bidding Duel Game settings').click();
  const ticket = input('bidding.tier2.ticket');
  await ticket.fill(' '.repeat(15) + '18.125');
  await expect(ticket).toHaveValue(' '.repeat(15) + '18.125');
  await button('View changes').click();
  await expect(page.locator('#game-review')).toContainText('20,000');
  await expect(page.locator('#game-review')).toContainText('18.125');
  expect(config.patches).toHaveLength(0);
  await save.click();
  await expect.poll(() => config.patches.length).toBe(1);
  expect(config.patches[0]).toMatchObject({
    blackjack: { default_stake: '20000', quick_stakes: ['1000', '3000', '10000', '50000'] },
    bidding: { modes: { tier2: { ticket: '18.125' } } },
  });
  await page.reload();
  await button('Bidding Duel Game settings').click();
  await expect(ticket).toHaveValue('18.125');
  guard.assertNone();
});

test('keeps incomplete game numbers across panels and rejects a filtered price', async ({
  context,
  page,
}) => {
  const config = {
    current: structuredClone(INITIAL_CONFIG),
    patches: [] as Record<string, unknown>[],
  };
  const guard = await prepare(context, page, config);
  await page.goto(ADMIN_ORIGIN + '/games');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const open = button('Fishing Game settings');
  const save = button('Save all changes');
  await open.click();
  const worm = page.getByLabel('Worm bait', { exact: true });
  await withEnlargedView(page, 320, 'text', async () => {
    await worm.fill('1234.567');
    await expectReadableNumbers(worm, '.nb-expandable-panel');
    await expect(worm).toHaveValue('1234.567');
  });
  await worm.selectText();
  await worm.pressSequentially('8g00');
  expect(await worm.inputValue()).toBe('8g00');
  await expect(save).toBeDisabled();
  await worm.fill(' 8.010 ');
  await expect(save).toBeEnabled();
  const ratio = page.getByLabel('Standard bait RTP', { exact: true });
  for (const invalid of ['1e2', '1.0000000000000001', '8a7']) {
    await ratio.fill(invalid);
    await expect(ratio).toHaveValue(invalid);
    await expect(save).toBeDisabled();
  }
  const chance = page.getByLabel('Blue-fish probability', { exact: true });
  await chance.fill('9.999');
  await button('Done, keep draft').click();
  await button('Blackjack Game settings').click();
  await button('Done, keep draft').click();
  await button('Find setting').click();
  await expect(ratio).toBeFocused();
  await expect(ratio).toHaveValue('8a7');
  await expect(chance).toHaveValue('9.999');
  await ratio.fill('87');
  await chance.fill('9.99');
  await expect(save).toBeEnabled();
  await page.getByRole('button', { name: /Discard edits made to/ }).click();
  await open.click();
  await expect(ratio).toHaveValue('8a7');
  await expect(chance).toHaveValue('9.999');
  await ratio.fill('0');
  await chance.fill('9.99');
  expect(config.patches).toHaveLength(0);
  await save.click();
  await expect.poll(() => config.patches.length).toBe(1);
  expect(config.current.fishing).toMatchObject({
    bait_prices: { worm: '8.01' },
    rtp_percent: { standard: 0 },
    blue_fish_chance_bps: 999,
  });
  guard.assertNone();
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
  const remove = group.getByRole('button', { name: /^Remove quick amount/ });
  await expect(group.getByRole('textbox')).toHaveCount(4);
  await withEnlargedView(page, 320, 'text', async () => {
    const history = page.getByRole('link', { name: 'Blackjack history' });
    await expect(history).toHaveCount(2);
    await expectControlsInFrame(history, '.admin-game-links, .admin-game-panel-switch');
    await expectWholeWords(history);
    await expectReadableNumbers(group.getByRole('textbox'), '.nb-expandable-panel');
    await expectControlsInFrame(remove, '.blackjack-quick-stake');
    await expectWholeWords(remove);
    await remove.first().click();
    await expect(group.getByRole('textbox')).toHaveCount(3);
  });
  for (let i = 0; i < 3; i++) await remove.first().click();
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
      // The set of closed details shrinks on every click. Index the stable list instead.
      for (const disclosure of await dialog.locator('details').all()) {
        if (!(await disclosure.evaluate((node) => (node as HTMLDetailsElement).open)))
          await disclosure.locator(':scope > summary').click();
      }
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
    const afterSave: string[] = [];
    await page.route('**/admin/api/games/*/companion**', async (route) => {
      const req = route.request(),
        parts = new URL(req.url()).pathname.split('/'),
        game = parts[4];
      if (req.method() === 'POST') {
        expect(parts.slice(5).join('/')).toBe('companion/settings');
        expect(req.headers()['idempotency-key']).toBeTruthy();
        enabled.set(game, req.postDataJSON().enabled);
      } else if (enabled.get(game) === false) afterSave.push(game);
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
          zh
            ? '目前只提供内置 AI 陪玩，不能上传或切换程序。'
            : 'Only built-in AI companions are available. Uploading and switching programs is disabled.',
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
      await expect(page.getByText(zh ? '已保存。' : 'Saved.', { exact: true })).toBeVisible();
    }
    expect(afterSave).toEqual([]);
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

test('station search opens the right game and Back restores its draft without saving', async ({
  context,
  page,
}) => {
  const config = {
    current: structuredClone(INITIAL_CONFIG),
    patches: [] as Record<string, unknown>[],
  };
  const guard = await prepare(context, page, config);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(ADMIN_ORIGIN + '/games');
  const search = page.getByRole('textbox', { name: 'Find a page' });
  const open = async (term: string, result: string) => {
    await search.fill(term);
    await expect(page.getByRole('link', { name: result, exact: true })).toBeVisible();
    await search.press('Enter');
  };
  await open('A20', 'Blue Whale settings');
  const panel = page.locator('.nb-expandable-panel:not([hidden])');
  await expect(page).toHaveURL(ADMIN_ORIGIN + '/games?game=bluewhale');
  const fee = panel.locator('input[name="bluewhale.price"]');
  await expect(fee).toHaveValue(config.current.bluewhale.price);
  await fee.fill('17');
  await open('pond fishing', 'Pond fishing settings');
  await expect(page).toHaveURL(ADMIN_ORIGIN + '/games?game=fishing');
  await expect(panel.getByRole('heading', { name: 'Fishing', exact: true })).toBeVisible();
  await page.goBack();
  await expect(fee).toHaveValue('17');
  await fee.fill('18');
  await panel.getByRole('button', { name: /Discard edits made/ }).click();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(ADMIN_ORIGIN + '/games');
  await open('blue whale', 'Blue Whale settings');
  await expect(fee).toHaveValue('17');
  expect(config.patches).toEqual([]);
  guard.assertNone();
});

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
  await expect(dialog.getByRole('textbox')).toHaveCount(24);
  await expect(dialog.getByText(/six badges.*10 donation credit.*total of 60/)).toBeVisible();
  await expect(entry('endless_first_clear_reward_a17')).toHaveAccessibleName(
    'Endless A17–A20 per level',
  );
  await expect(entry('voyage_first_clear_reward_a4')).toHaveAccessibleName(
    'Standard A4–A7 per level',
  );
  for (const [key, value] of Object.entries(expected))
    if (typeof value === 'string') await entry(key).fill(value);
  await withEnlargedView(page, 320, 'text', async () => {
    const rewards = dialog.locator('.whale-rewards__mode input');
    await expect(rewards).toHaveCount(21);
    await expectReadableNumbers(rewards, '.whale-rewards');
    await expectControlsInFrame(dialog.locator('.admin-game-recap'), '.nb-expandable-panel');
  });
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

test('an unreadable save receipt retries the original operation and respects a newer revision', async ({
  page,
  context,
}) => {
  const config = {
    current: structuredClone(INITIAL_CONFIG),
    patches: [] as Record<string, unknown>[],
  };
  const guard = await prepare(context, page, config);
  const attempts: { key: string; body: unknown }[] = [];
  let receipt: GamesConfig;
  await page.route('**/admin/api/games/config', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const req = route.request();
    attempts.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() });
    if (attempts.length === 1) {
      receipt = applyPatch(config.current, req.postDataJSON());
      config.current = structuredClone(receipt);
      config.current.revision = '9';
      config.current.fishing.bait_prices.worm = '8.125';
      return fulfillJSON(route, { revision: receipt.revision });
    }
    return fulfillJSON(route, receipt);
  });
  await page.goto(ADMIN_ORIGIN + '/games');
  const open = page.getByRole('button', { name: 'Fishing Game settings', exact: true });
  await open.click();
  const worm = page.getByLabel('Worm bait', { exact: true });
  await worm.fill('4.75');
  await page.getByRole('button', { name: 'Save all changes' }).click();
  const retry = page.getByRole('button', { name: 'Retry original request' });
  await expect(retry).toBeEnabled();
  await expect(worm).toBeDisabled();
  await expect(worm).toHaveValue('4.75');
  await retry.click();
  await expect(page.locator('.nb-expandable-panel:not([hidden])')).toHaveCount(0);
  expect(attempts).toHaveLength(2);
  expect(attempts[0].key).toBeTruthy();
  expect(attempts[1]).toEqual(attempts[0]);
  await open.click();
  await expect(worm).toHaveValue('8.125');
  guard.assertNone();
});

for (const width of [344, 1440]) {
  test(
    'finds a Whale Haven setting, validates whole values and saves two groups at ' + width,
    async ({ context, page }) => {
      const zh = width === 344;
      const game = {
        current: structuredClone(INITIAL_CONFIG),
        patches: [] as Record<string, unknown>[],
      };
      const guard = await prepare(context, page, game, {
        locale: zh ? 'zh' : 'en',
        theme: zh ? 'dark' : 'light',
      });
      await page.setViewportSize({ width, height: 900 });
      const values = {
        lot_pearls: 5,
        lot_gross_milli: 5000000,
        platform_cut_bp: 300,
        welfare_cut_bp: 300,
        thursday_cut_bp: 300,
        daily_exchange_pearls: 75,
        conversion_min_bp: 8000,
        conversion_base_bp: 9200,
        conversion_max_bp: 12000,
        mood_high_bonus_bp: 400,
        sleep_bonus_bp: 500,
        feed_silver_fish_base_pearls: 10,
        feed_silver_fish_price_milli: 10000000,
        feed_sweet_shrimp_base_pearls: 25,
        feed_sweet_shrimp_price_milli: 25000000,
        forage_visit_percent: 75,
        forage_host_limit: 16,
        guest_wage_bp: 2000,
      };
      const settings = {
        revision: '17',
        enabled: true,
        exchange_enabled: true,
        values,
        fields: Object.keys(values).map((key) => {
          const host = key === 'forage_host_limit',
            visit = key === 'forage_visit_percent';
          const wages = key === 'guest_wage_bp';
          const cuts: Record<string, [string, string]> = {
            platform_cut_bp: ['平台抽成', 'Platform cut'],
            welfare_cut_bp: ['低保池抽成', 'Welfare pool cut'],
            thursday_cut_bp: ['星期四池抽成', 'Thursday pool cut'],
          };
          return {
            key,
            unit: host
              ? 'households'
              : visit
                ? 'whole_percent'
                : key.endsWith('_bp')
                  ? 'percent'
                  : key.endsWith('_milli')
                    ? 'credits'
                    : 'pearls',
            group:
              host || visit || wages
                ? 'social'
                : key.startsWith('feed_')
                  ? 'feeding'
                  : key.startsWith('conversion_')
                    ? 'conversion'
                    : 'exchange',
            min: host ? 1 : 0,
            max: host ? 128 : visit ? 100 : 1_000_000_000,
            zh: host
              ? '邻居查找上限'
              : visit
                ? '自动觅食时先找邻居的概率'
                : wages
                  ? '客鲸工资分成'
                  : (cuts[key]?.[0] ?? key),
            en: host
              ? 'Open homes to check per search'
              : visit
                ? 'Chance to try a neighbor first'
                : wages
                  ? 'Guest share of production'
                  : (cuts[key]?.[1] ?? key.replaceAll('_', ' ')),
          };
        }),
      };
      const patches: unknown[] = [];
      await page.route('**/admin/api/games/whale-haven/config', async (route) => {
        if (route.request().method() === 'PATCH') {
          const patch = route.request().postDataJSON();
          patches.push(patch);
          settings.revision = '18';
          Object.assign(values, patch.values);
        }
        await fulfillJSON(route, settings);
      });
      await page.goto(ADMIN_ORIGIN + '/games');
      const directory = page.getByRole('searchbox');
      await expect(page.locator('.game-search label')).toBeVisible();
      const checkFilters = async (frame: string) => {
        const filters = page.locator('.game-filters, .whale-field-filters');
        await expectControlsInFrame(
          filters.locator('input, select, button, label, .nb-field__help'),
          frame,
        );
        await expectWholeWords(
          filters.locator('label, .nb-field__help, button'),
          '[A-Za-z]{3,}|游戏|小筑|设置|查找|首通|抽成|串门|蹭饭|工资|茶泡饭|清除|筛选',
        );
        await assertReadableSelection(filters.locator('select'));
      };
      await withEnlargedView(page, 320, 'both', async () => {
        await expectControlsInFrame(
          page.locator(
            '.admin-game-row,.admin-game-row .nb-toggle__indicator,.admin-game-row .nb-btn,.admin-game-main .nb-toggle',
          ),
          '.nb-panel',
        );
        await directory.fill('zzzz');
        await checkFilters('.nb-panel');
        await expectWholeWords(
          page.locator('.admin-game-main .nb-toggle strong, .admin-game-list > [role="status"]'),
          '[A-Za-z]{3,}|游戏|总开关|清除|筛选',
        );
        const clear = page.locator('.game-filters button');
        await clear.click();
        await expect(directory).not.toBeFocused();
        await directory.fill('zzzz');
        await clear.press('Enter');
        await expect(directory).toBeFocused();
        await expect(directory).toBeInViewport({ ratio: 1 });
        await expect(directory).toHaveValue('');
        await page.keyboard.type('zzzz');
        await expect(directory).toHaveValue('zzzz');
        await directory.clear();
        await expect(page.locator('.admin-game-row')).toHaveCount(10);
      });
      await directory.fill(zh ? '小筑 蹭饭' : 'forage');
      await expect(directory).toHaveAccessibleDescription(
        zh ? /首通.*抽成.*串门/ : /rewards.*fees.*visits/i,
      );
      await expect(page.locator('.admin-game-row')).toHaveCount(0);
      await page.getByRole('link', { name: zh ? '鲸鱼湾小筑' : 'Whale Haven' }).click();
      const search = page.getByRole('searchbox', {
        name: zh ? '查找小筑设置' : 'Find a Whale Haven setting',
      });
      await expect(search).toHaveValue(zh ? '蹭饭' : 'forage');
      await expect(search).toHaveAccessibleDescription(
        zh ? /蹭饭.*工资.*茶泡饭/ : /visits.*wages.*rice bowl/i,
      );
      await withEnlargedView(page, 320, 'both', async () => {
        await checkFilters('.whale-field-tools');
        await expectControlsInFrame(
          page.locator(
            '.whale-switches .nb-toggle, .whale-admin-page .nb-fold--plain .nb-fold__title',
          ),
          '.whale-admin-page',
        );
      });
      const visit = page.locator('[name="forage_visit_percent"]');
      const homes = page.locator('[name="forage_host_limit"]');
      await expect(visit).toHaveValue('75');
      await expect(homes).toHaveValue('16');
      await expect(homes).toHaveAccessibleName(/1–128/);
      await expect(visit).toBeInViewport();
      await withEnlargedView(page, 320, 'text', async () => {
        const group = page.locator('.whale-admin-group').filter({ has: homes });
        await expectReadableNumbers(group.locator('input:visible'), '.whale-admin-group');
        await expectControlsInFrame(
          group.locator('.nb-fold__body > .nb-btn--link'),
          '.whale-admin-group',
        );
      });
      await search.clear();
      await withEnlargedView(page, 320, 'both', async () => {
        await expectWholeWords(
          page.locator('.whale-shortcuts .nb-btn'),
          '[A-Za-z]{3,}|串门|招待|工资',
        );
      });
      await search.fill(zh ? '工资' : 'rice bowl');
      await expect(
        page.locator(zh ? '[name="guest_wage_bp"]' : '[name="feed_silver_fish_base_pearls"]'),
      ).toBeVisible();
      await search.fill(zh ? '串门' : 'automatic visits');
      await expect(visit).toBeVisible();
      await expect(homes).toBeVisible();
      await search.fill(zh ? '邻居' : 'forage');
      const save = page.getByRole('button', {
        name: zh ? '保存设置' : 'Save settings',
        exact: true,
      });
      if (zh) {
        // A newly sticky bar must leave the field visible, even if the
        // operator scrolled just far enough to bring it above the fold.
        await page.setViewportSize({ width, height: 610 });
        await visit.focus();
        await visit.selectText();
        await visit.evaluate((el) =>
          window.scrollBy(0, el.getBoundingClientRect().bottom - innerHeight + 10),
        );
        await page.keyboard.type('9');
        await expect(visit).toHaveValue('9');
        await expect
          .poll(
            () =>
              visit.evaluate((input) => {
                const box = input.getBoundingClientRect();
                return (
                  document.elementFromPoint(box.left + box.width / 2, box.bottom - 2) === input
                );
              }),
            { timeout: 2000 },
          )
          .toBe(true);
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({ path: process.env.NONBIRI_VISUAL_DIR + '/haven-first-edit.png' });
        await page.setViewportSize({ width, height: 900 });
      }
      await homes.selectText();
      await page.keyboard.insertText(' '.repeat(22) + '128');
      expect(await homes.inputValue()).toBe(' '.repeat(22) + '128');
      await homes.fill(' '.repeat(22) + '12a');
      await expect(save).toBeDisabled();
      await homes.fill('16');
      await visit.fill('100.5');
      await expect(save).toBeDisabled();
      await visit.fill('100');
      await homes.fill('0');
      await expect(save).toBeDisabled();
      const filter = page.getByRole('combobox', { name: zh ? '筛选参数' : 'Filter settings' });
      await filter.selectOption('invalid');
      await homes.focus();
      await homes.selectText();
      await homes.pressSequentially('128');
      await expect(homes).toHaveValue('128');
      await page.locator('.whale-field-filters button').press('Space');
      await expect(filter).toHaveValue('all');
      await expect(search).toHaveValue('');
      await expect(search).toBeFocused();
      await expect(search).toBeInViewport({ ratio: 1 });
      await search.fill(zh ? '邻居' : 'forage');
      await expect(homes).toHaveValue('128');
      await expect(visit).toHaveValue('100');
      expect(patches).toEqual([]);
      await expect(save).toBeEnabled();
      const visual = process.env.NONBIRI_VISUAL_DIR;
      if (visual) {
        await homes.evaluate((field) => field.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: visual + '/haven-' + width + '.png' });
      }
      await search.fill('platform_cut_bp');
      const cut = page.locator('[name="platform_cut_bp"]');
      await expect(cut).toHaveValue('3');
      await cut.fill('0.01');
      await search.fill(zh ? '邻居' : 'forage');
      await visit.fill('0');
      await page.getByRole('button', { name: zh ? '查看改动' : 'View changes' }).click();
      const review = page.locator('#whale-review details[open]');
      await expect(review.locator('li')).toHaveCount(3);
      await expect(review).toContainText('0.01%');
      await expect(review).toContainText('75%');
      if (visual) {
        await review.evaluate((field) => field.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: visual + '/haven-review-' + width + '.png' });
      }
      await save.click();
      await expect.poll(() => patches.length).toBe(1);
      expect(patches[0]).toEqual({
        expected_revision: '17',
        values: { platform_cut_bp: 1, forage_host_limit: 128, forage_visit_percent: 0 },
      });
      await expect(visit).toHaveValue('0');
      await expect(save).toHaveCount(0);
      const notice = page.getByRole('status').filter({
        hasText: zh ? '已保存鲸鱼湾小筑设置' : 'Whale Haven settings saved',
      });
      await expect(notice).toBeVisible();
      await homes.fill('129');
      await expect(save).toBeDisabled();
      await expect(notice).toHaveCount(0);
      await homes.fill('128');
      await expect(save).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      guard.assertNone();
    },
  );
}
