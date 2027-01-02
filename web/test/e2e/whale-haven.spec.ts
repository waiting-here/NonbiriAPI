import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { clickControlEdge, expectWholeWords } from '../controls';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from './test';
import { appearanceFixtures } from './appearance-fixtures';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import type {
  Action,
  Profile,
  Neighbor,
  NeighborHouse,
} from '../../src/user/games/whale-haven/api';

const neighbor: Neighbor = {
  id: 'bay-b',
  anonymousCode: 'bay-b',
  uid: 0,
  publicNickname: 'Hidden identity',
  gameProfilePublic: false,
  whaleName: '雨滴',
  whaleOutfit: 'winter_snow',
  oceanTitle: '蓝湾',
  troughGrams: 100,
  troughFeedType: 'silver_fish',
  whaleSatiety: 80,
  whaleAtHome: true,
  equippedDecor: [],
  pinned: false,
};
function initial(): Profile {
  return {
    settings_revision: '7',
    timezone_offset_minutes: 480,
    settings: {
      enabled: true,
      exchange_enabled: true,
      values: {
        affection_per_level: 100,
        bank_base_pearls: 25,
        trough_grams: 360,
        lot_pearls: 5,
        lot_gross_milli: 5000000,
        platform_cut_bp: 200,
        welfare_cut_bp: 400,
        thursday_cut_bp: 800,
        guest_wage_bp: 2000,
        guest_full_grams: 28,
        visit_grams_per_pearl: 28,
        visit_max_pearls: 2,
        daily_exchange_pearls: 75,
        wallet_cap_milli: 300000000,
        conch_cost_shards: 5,
        daily_social_pearls: 5,
        daily_conch_shards: 10,
        stove_window_seconds: 172800,
        stove_required_grams: 180,
        feed_silver_fish_price_milli: 19000,
        feed_silver_fish_grams: 200,
        feed_chazuke_price_milli: 20000000,
        feed_chazuke_grams: 180,
        coupon_discount_bp: 2000,
        decor_jelly_lamp_price_pearls: 85,
        decor_coral_tea_price_pearls: 115,
        decor_golden_clam_price_pearls: 168,
        decor_shell_cabinet_price_pearls: 68,
        decor_pearl_clock_price_pearls: 48,
        decor_sea_planter_price_pearls: 58,
        outfit_knit_beret_price_pearls: 150,
        outfit_winter_snow_price_pearls: 185,
        outfit_whale_hoodie_price_pearls: 220,
      },
    },
    social: { open: false, door: 'bay-a', accept_work: false, away: null, guests: [] },
    snapshot: {
      revision: 1,
      interactionAffectionRemaining: 3,
      lastTickAt: Date.now(),
      playerNickname: 'A',
      playerAnonymousCode: 'bay-a',
      gameProfilePublic: false,
      wallet: {
        generalMilli: 1000,
        gameMilli: 100000,
        pearls: 15,
        conchShards: 0,
        siteDayKey: '2026-11-19',
        dailyPearlExchanged: 0,
        dailySocialPearlsGained: 0,
        dailyConchShardsGained: 0,
      },
      whale: {
        name: '小鲸鱼',
        hasCompletedNaming: false,
        satiety: 80,
        mood: 70,
        affection: 1,
        outfit: 'maid_classic',
        location: { kind: 'home' },
        tempEmotion: null,
      },
      inventory: { silver_fish: 0, chazuke: 0, sweet_shrimp: 0, berry_teacake: 0 },
      home: {
        troughGrams: 0,
        troughFeedType: 'silver_fish',
        unclaimedPearls: 0,
        pearlProgress: 0,
        ownedDecor: [],
        equippedDecor: [],
        ownedOutfits: ['maid_classic'],
      },
      guestVisit: null,
      guestVisits: [],
      neighbors: [],
      footprints: {},
      logs: [],
    },
  };
}

function exchangeQuote(profile: Profile, quantity: string) {
  const lots = BigInt(quantity);
  return {
    quantity,
    max_lots: String(Math.floor(profile.snapshot.wallet.pearls / 5)),
    profile_revision: String(profile.snapshot.revision),
    settings_revision: profile.settings_revision,
    source_pearls: String(5n * lots),
    gross_general_milli: String(5000000n * lots),
    platform_milli: String(100000n * lots),
    welfare_milli: String(200000n * lots),
    thursday_milli: String(400000n * lots),
    net_general_milli: String(4300000n * lots),
    general_wallet_cap_milli: '300000000',
    daily_source_remaining: '75',
    wallet_cap_blocked: false,
  };
}

async function collectAtDoubleZoom(page: Page, source: 'bank' | 'shortcut' = 'bank') {
  const guard = collectConsoleViolations(page);
  await page.setViewportSize({ width: 320, height: 810 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.snapshot.home.unclaimedPearls = 22;
  profile.snapshot.inventory.silver_fish = 3;
  const commands: string[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) => {
    if (route.request().method() === 'POST') {
      const action = route.request().postDataJSON() as Action;
      commands.push(action.type);
      if (action.type === 'harvest_pearls') {
        profile.snapshot.wallet.pearls += profile.snapshot.home.unclaimedPearls;
        profile.snapshot.home.unclaimedPearls = 0;
      }
      if (action.type === 'use_feed') {
        profile.snapshot.inventory.silver_fish = 2;
        profile.snapshot.home.troughGrams = 200;
      }
      profile.snapshot.revision++;
    }
    return route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const bank = page.locator('button.diegetic-prop--left');
  const bowl = page.locator('button.diegetic-prop--right');
  await expect(bank).toBeVisible();
  await page.evaluate(async () => {
    document.documentElement.style.zoom = '2';
    await document.fonts.ready;
  });
  // Click the artwork itself. Locator actionability would move or reject
  // the click if a different, overlapping button would receive it.
  const shortcut = page.locator('.floating-action-pill--pearl');
  const target = source === 'bank' ? bank : shortcut;
  await target.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const center = async (item: typeof bank) => {
    const box = (await item.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const bowlSpot = await center(bowl.locator('.diegetic-prop__img'));
  const spot = await center(source === 'bank' ? bank.locator('.diegetic-prop__img') : shortcut);
  await page.mouse.click(spot.x, spot.y);
  await expect.poll(() => commands).toEqual(['harvest_pearls']);
  await expect(bank).toContainText('0/25');
  const notice = page.locator('.wh-feedback');
  await expect(notice).toContainText('Earnings collected.');
  return { commands, guard, bowl, bowlSpot, shortcut, spot, notice };
}

test('at double zoom the bank collects coins and the bowl uses food', async ({ page }) => {
  const { commands, guard, bowl, bowlSpot } = await collectAtDoubleZoom(page);
  // Tap where the food was before the first receipt arrived.
  await page.mouse.click(bowlSpot.x, bowlSpot.y);
  await expect.poll(() => commands).toEqual(['harvest_pearls', 'use_feed']);
  await expect(bowl).toContainText('200g');
  guard.assertNone();
});

test('a second tap on the collection shortcut cannot activate chat', async ({ page }) => {
  const { commands, guard, shortcut, spot } = await collectAtDoubleZoom(page, 'shortcut');
  await page.mouse.click(spot.x, spot.y);
  await expect(shortcut).toBeDisabled();
  await expect(shortcut).toContainText('Banked');
  expect(
    await shortcut.evaluate(
      (button, { x, y }) => button.contains(document.elementFromPoint(x, y)),
      spot,
    ),
  ).toBe(true);
  expect(commands).toEqual(['harvest_pearls']);
  guard.assertNone();
});

test('a haven receipt waits for a full view and keeps the focused close button', async ({
  page,
}) => {
  await page.clock.install();
  const { commands, guard, notice } = await collectAtDoubleZoom(page);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(notice).not.toBeInViewport();
  await page.clock.fastForward(5500);
  await expect(notice).toBeVisible();
  await notice.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(notice).toBeInViewport({ ratio: 1 });
  await notice.getByRole('button', { name: 'Dismiss message' }).focus();
  await page.clock.fastForward(5500);
  await expect(notice).toBeVisible();
  await page.keyboard.press('Tab');
  // The footer link may scroll the receipt behind the station header.
  await notice.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(notice.getByRole('button')).not.toBeFocused();
  await expect(notice).toBeInViewport({ ratio: 1 });
  await page.clock.runFor(100);
  await page.clock.fastForward(5500);
  await expect(notice).toHaveCount(0);
  expect(commands).toEqual(['harvest_pearls']);
  guard.assertNone();
});

test('the haven menu fits its labels and leaves room for the open panel at high zoom', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await page.setViewportSize({ width: 320, height: 810 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/profile', (route) =>
    route.fulfill({ json: profile }),
  );
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const menu = page.getByRole('navigation', { name: 'Haven navigation' });
  await expect(menu.getByRole('button')).toHaveCount(7);
  await menu.getByRole('button', { name: 'Bag' }).click();
  const panel = page.locator('.deck-panel.is-open');
  await expect(panel).toBeVisible();
  for (const fontSize of [16, 24, 16]) {
    await page.evaluate(async (size) => {
      document.documentElement.style.zoom = '2';
      document.documentElement.style.fontSize = size + 'px';
      await document.fonts.ready;
    }, fontSize);
    await expect
      .poll(() =>
        menu.evaluate((nav) => {
          const labels = nav.querySelectorAll('.dock-item__label');
          return Array.from(labels)
            .filter((label) => {
              const bounds = label.closest('button')!.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(label);
              const text = range.getBoundingClientRect();
              return text.left < bounds.left - 1 || text.right > bounds.right + 1;
            })
            .map((label) => label.textContent);
        }),
      )
      .toEqual([]);
    await expect
      .poll(async () => {
        const sheet = (await panel.boundingBox())!;
        return sheet.y + sheet.height <= (await menu.boundingBox())!.y + 1;
      })
      .toBe(true);
  }
  await menu.getByRole('button', { name: 'Home' }).click();
  await expect(panel).toBeHidden();
  errors.assertNone();
});

test('enlarged Haven balances and identity fit beside their own controls', async ({ page }) => {
  const guard = collectConsoleViolations(page);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  Object.assign(profile.snapshot.whale, {
    name: '蓝色小肥鱼',
    affection: 950,
    hasCompletedNaming: true,
  });
  Object.assign(profile.snapshot.wallet, {
    gameMilli: 77_123_345,
    generalMilli: 1_234_567_890_123,
  });
  profile.snapshot.home.unclaimedPearls = 22;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/profile', (route) =>
    route.fulfill({ json: profile }),
  );
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const stage = page.locator('.ocean-frame');
  const menu = stage.getByRole('group', { name: 'Wallet and supplies' });
  await expect(menu.locator('dd')).toHaveText(['77,123.345', '1,234,567,890.123']);
  await page.evaluate(async () => {
    document.documentElement.style.zoom = '2';
    document.documentElement.style.fontSize = '24px';
    await document.fonts.ready;
  });
  await expect
    .poll(() =>
      stage.evaluate((frame) => {
        const problems: string[] = [];
        for (const el of frame.querySelectorAll(
          '.hud-whale-name,.hud-lv-pill,.hud-credit-balances :is(dt,dd)',
        )) {
          const parent = el.closest('.hud-status-trigger,.hud-resource')!;
          const group = parent.getBoundingClientRect();
          const add = parent.querySelector('button')?.getBoundingClientRect();
          const range = new Range();
          range.selectNodeContents(el);
          for (const r of range.getClientRects()) {
            if (!r.width) continue;
            if (
              r.left < group.left - 1 ||
              r.right > group.right + 1 ||
              el.scrollWidth > el.clientWidth + 1 ||
              (add &&
                r.left < add.right &&
                r.right > add.left &&
                r.top < add.bottom &&
                r.bottom > add.top)
            ) {
              problems.push(el.textContent ?? '');
              break;
            }
          }
        }
        return problems;
      }),
    )
    .toEqual([]);
  const shortcuts = stage.locator('.stage-quick-pills');
  for (const word of ['Collect', 'Chat', 'Explore']) {
    const button = shortcuts.getByRole('button', { name: new RegExp(word) });
    await expect(button).toBeVisible();
    const parts = await button.evaluate((el, label) => {
      const it = document.createNodeIterator(el, NodeFilter.SHOW_TEXT);
      for (let node = it.nextNode(); node; node = it.nextNode()) {
        const start = node.textContent?.indexOf(label) ?? -1;
        if (start < 0) continue;
        const word = new Range();
        word.setStart(node, start);
        word.setEnd(node, start + label.length);
        return Array.from(word.getClientRects()).filter((box) => box.width > 0).length;
      }
      return 0;
    }, word);
    expect(parts, word).toBe(1);
  }
  const total = menu.locator('dd').last();
  await expect(total).toHaveText('1,234,567,890.123');
  const rows = await total.evaluate((el) => {
    const it = document.createNodeIterator(el, NodeFilter.SHOW_TEXT);
    const text = new Map<number, string>();
    for (let node = it.nextNode(); node; node = it.nextNode()) {
      for (let i = 0; i < (node.textContent?.length ?? 0); i++) {
        const r = new Range();
        r.setStart(node, i);
        r.setEnd(node, i + 1);
        const top = Math.round(r.getBoundingClientRect().top);
        text.set(top, (text.get(top) ?? '') + r.toString());
      }
    }
    return [...text.values()];
  });
  expect(rows.at(-1)).toMatch(/890\.123$/);
  for (const row of rows.slice(0, -1)) expect(row).toMatch(/,$/);
  await menu.getByRole('button', { name: 'Open inventory and buy feed' }).click();
  await expect(page.getByRole('spinbutton', { name: /How many to buy/ })).toBeVisible();
  guard.assertNone();
});

test('the haven keeps the name, level, balances, speech and settings reachable', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  Object.assign(profile.snapshot.whale, {
    name: '蓝色小肥鱼',
    affection: 950,
    hasCompletedNaming: true,
    tempEmotion: {
      expression: 'cheerful',
      line: '听我讲个海湾冷笑话！',
      expiresAt: Date.now() + 120_000,
    },
  });
  Object.assign(profile.snapshot.wallet, {
    gameMilli: 77_123_345,
    generalMilli: 1_234_567_890_123,
  });
  await page.route(USER_ORIGIN + '/api/games/whale-haven/profile', (route) =>
    route.fulfill({ json: profile }),
  );
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const stage = page.locator('.ocean-frame');
  const status = stage.locator('.hud-status-trigger');
  const settings = stage.getByRole('button', { name: 'Settings', exact: true });
  const tools = stage.getByRole('group', { name: 'Haven settings' });
  await expect(status.locator('.hud-whale-name')).toHaveText('蓝色小肥鱼');
  await expect(status.locator('.hud-lv-pill')).toHaveText('Lv.10');
  await expect(stage.locator('.hud-credit-balances dd')).toHaveText([
    '77,123.345',
    '1,234,567,890.123',
  ]);
  await expect(stage.locator('.whale-speech')).toContainText('听我讲个海湾冷笑话！');
  const shortcuts = stage.locator('.stage-quick-pills');
  await expect(shortcuts.getByRole('button', { name: /Chat/ })).toBeVisible();
  await expect(shortcuts.getByRole('button', { name: /Nap/ })).toBeVisible();
  await expect(shortcuts.getByRole('button', { name: /Explore|Find havens/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  for (const [width, height] of [
    [1440, 960],
    [861, 420],
    [860, 420],
    [560, 720],
    [390, 844],
    [320, 650],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(
        () =>
          stage.evaluate((frame) => {
            const room = frame.getBoundingClientRect();
            const errors: string[] = [];
            const cells = frame.querySelectorAll(
              '.hud-whale-name, .hud-lv-pill, .hud-credit-balances dd, .dock-item__label',
            );
            for (const cell of cells) {
              const range = document.createRange();
              range.selectNodeContents(cell);
              const rows = new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top)));
              const rect = range.getBoundingClientRect();
              const bounds = cell
                .closest('.hud-status-trigger, .hud-resource, button')!
                .getBoundingClientRect();
              if (
                rows.size !== 1 ||
                rect.left < bounds.left - 1 ||
                rect.right > bounds.right + 1 ||
                rect.left < room.left ||
                rect.right > room.right ||
                cell.scrollWidth > cell.clientWidth + 1
              )
                errors.push(cell.textContent ?? cell.tagName);
            }
            const speech = frame.querySelector('.whale-speech')!.getBoundingClientRect();
            if (speech.top < room.top || speech.left < room.left || speech.right > room.right)
              errors.push('speech outside the cabin');
            for (const item of frame.querySelectorAll(
              '.hud-resource,.hud-status-trigger,.floating-action-pill',
            )) {
              const box = item.getBoundingClientRect();
              if (
                box.left < speech.right &&
                box.right > speech.left &&
                box.top < speech.bottom &&
                box.bottom > speech.top
              )
                errors.push('speech covered by ' + item.className);
            }
            return errors;
          }),
        { message: 'Haven layout at ' + width },
      )
      .toEqual([]);
    await status.press('Enter');
    const card = stage.locator('.hud-popover--left');
    await expect(card).toContainText('蓝色小肥鱼');
    await expect(card).toContainText('Fullness');
    await expect(card).toContainText('Mood');
    const box = (await stage.boundingBox())!;
    const detail = (await card.boundingBox())!;
    expect(detail.x + detail.width).toBeLessThanOrEqual(box.x + box.width);
    await page.keyboard.press('Escape');
    await expect(card).toBeHidden();
    await expect(status).toBeFocused();
    await settings.scrollIntoViewIfNeeded();
    const before = (await settings.boundingBox())!;
    await settings.press('Enter');
    await expect(tools.getByRole('button').first()).toBeFocused();
    await expect(tools).toBeInViewport({ ratio: 0.95 });
    const after = (await settings.boundingBox())!;
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
    await tools.getByRole('button', { name: /Sound settings/ }).click();
    await expect(stage.getByRole('switch', { name: 'Ocean waves' })).toBeVisible();
    await expect(stage.getByRole('slider', { name: 'Volume' })).toBeVisible();
    await tools.getByRole('button', { name: 'Choose a background' }).click();
    await expect(stage.getByRole('button', { name: /Cabin/ })).toBeVisible();
    await tools.getByRole('button', { name: 'How to play' }).click();
    const guide = stage.locator('.hud-popover--right');
    await expect(guide).toBeInViewport({ ratio: 0.9 });
    await expect(guide).toContainText('Bond XP');
    await expect
      .poll(() =>
        guide.evaluate((el) => {
          const top = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
          return el.getBoundingClientRect().top >= top - 1;
        }),
      )
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect(tools).toBeHidden();
    await expect(settings).toBeFocused();
  }
  errors.assertNone();
});

test('large text keeps the shortcuts, name editor and sound controls usable below the site bar', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  Object.assign(profile.snapshot.whale, { name: '蓝色小肥鱼', hasCompletedNaming: true });
  await page.route(USER_ORIGIN + '/api/games/whale-haven/profile', (route) =>
    route.fulfill({ json: profile }),
  );
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  await page.addStyleTag({ content: 'html {font-size:32px !important}' });
  const stage = page.locator('.ocean-frame');
  const status = stage.locator('.hud-status-trigger');
  const panel = stage.locator('.hud-popover');
  const tools = stage.getByRole('group', { name: 'Haven settings' });
  const shortcuts = stage.locator('.stage-quick-pills');
  await expect(status).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const size of [
    { width: 320, height: 812 },
    { width: 667, height: 320 },
  ]) {
    await page.setViewportSize(size);
    const fits = (el: HTMLElement | SVGElement) => el.scrollWidth <= el.clientWidth + 1;
    const belowBar = (el: HTMLElement | SVGElement) =>
      el.getBoundingClientRect().top >=
      (document.querySelector('header')?.getBoundingClientRect().bottom ?? 0) - 1;
    await expect.poll(() => shortcuts.evaluate(fits)).toBe(true);
    await status.click();
    await expect.poll(() => panel.evaluate(fits)).toBe(true);
    await panel.getByRole('button', { name: 'Rename' }).click();
    const name = panel.getByRole('textbox', { name: 'Whale nickname' });
    await expect(name).toBeFocused();
    await expect.poll(() => name.evaluate(belowBar)).toBe(true);
    await expect.poll(() => panel.evaluate(fits)).toBe(true);
    await panel.getByRole('button', { name: 'Cancel' }).click();
    await expect(status).toBeFocused();
    await status.press('Escape');
    await stage.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect.poll(() => tools.evaluate(belowBar)).toBe(true);
    await tools.getByRole('button', { name: /Sound settings/ }).click();
    await expect.poll(() => panel.evaluate(belowBar)).toBe(true);
    await expect.poll(() => panel.evaluate(fits)).toBe(true);
    const sound = panel.getByRole('switch', { name: 'Sound effects' });
    const soundBox = (await sound.boundingBox())!;
    expect(soundBox.width).toBeGreaterThan(soundBox.height);
    expect((await panel.boundingBox())!.height).toBeGreaterThan(100);
    await sound.click();
    await expect(sound).not.toBeChecked();
    await sound.click();
    await expect(sound).toBeChecked();
    const volume = panel.getByRole('slider', { name: 'Volume' });
    await volume.scrollIntoViewIfNeeded();
    await expect(volume).toBeInViewport({ ratio: 0.95 });
    await volume.press('Escape');
    await expect(tools).toBeHidden();
  }
  errors.assertNone();
});

test('an unfinished adoption survives a profile refresh and leaves the saved door setting alone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1133, height: 650 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.clock.install();
  const profile = initial();
  const commands: Action[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
    if (route.request().method() === 'POST') commands.push(route.request().postDataJSON());
    if (route.request().url().includes('neighbors/search'))
      return route.fulfill({ json: { items: [] } });
    await route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const box = page.locator('.whale-adoption');
  const submit = box.getByRole('button', { name: /^Adopt / });
  await expect(submit).toBeInViewport({ ratio: 1 });
  await box.evaluate(() => {
    document.documentElement.style.fontSize = '20px';
  });
  await expect(submit).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 740 });
  await box.evaluate((el) => el.scrollIntoView());
  const wanted = '鲸🐬蓝莓🍓鲸🐬蓝莓🍓';
  const draft = box.getByRole('textbox');
  await draft.fill(wanted);
  await expect(box.getByRole('checkbox')).toBeChecked();
  const clipped = () =>
    box.evaluate(
      (el) =>
        document.documentElement.scrollWidth > innerWidth ||
        [...el.querySelectorAll('button, input, form')].some((item) => {
          const rect = item.getBoundingClientRect();
          return (
            item.scrollWidth > item.clientWidth + 1 || rect.left < 0 || rect.right > innerWidth
          );
        }),
    );
  expect(await clipped()).toBe(false);
  profile.snapshot.whale.name = 'Tea';
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.social.open = false;
  profile.snapshot.revision++;
  await page.clock.fastForward(15500);
  await expect(box.getByRole('status')).toContainText('Your haven is closed.');
  await expect(draft).toHaveValue(wanted);
  expect(await clipped()).toBe(false);
  await draft.press('Enter');
  await box.getByRole('button', { name: 'Keep current' }).click();
  await expect(page.locator('.hud-whale-name')).toHaveText('Tea');
  await expect(
    page.getByRole('checkbox', { name: 'Open my haven for mutual visits' }),
  ).not.toBeChecked();
  expect(commands).toEqual([]);
});

test('a nickname stays editable through a refresh, a failed save and a dismissed popover', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.clock.install();
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  const posts: { name: string; expected_profile_revision: string }[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const api = USER_ORIGIN + '/api/games/whale-haven/';
  await page.route(api + '**', async (route) => {
    if (route.request().method() === 'POST') {
      const post = route.request().postDataJSON();
      posts.push(post);
      if (posts.length === 1) {
        await gate;
        return route.fulfill({
          status: 409,
          json: { error: { code: 'conflict', message: 'Try saving again.' } },
        });
      }
      profile.snapshot.whale.name = post.name;
      profile.snapshot.revision++;
    }
    await route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const status = page.locator('.hud-status-trigger');
  const panel = page.locator('.hud-popover--left');
  const field = panel.getByRole('textbox', { name: 'Whale nickname' });
  const edit = panel.getByRole('button', { name: 'Rename' });
  await status.click();
  await edit.click();
  await expect(field).toBeFocused();
  await field.fill('');
  await field.press('Enter');
  const wanted = '鲸🐬蓝莓🍓鲸🐬蓝莓🍓';
  await page.keyboard.insertText(wanted + '鲸');
  await expect(field).toHaveValue(wanted + '鲸');
  await expect(panel.getByRole('alert')).toContainText('10');
  await expect(panel.getByRole('button', { name: 'Save' })).toBeDisabled();
  await field.press('Enter');
  await field.press('Backspace');
  await expect(field).toHaveValue(wanted);
  await field.press('Escape');
  await expect(status).toBeFocused();
  await status.click();
  await expect(field).toHaveValue(wanted);
  profile.snapshot.whale.name = 'Moon';
  profile.snapshot.revision++;
  await page.clock.fastForward(15500);
  await expect(panel.getByRole('status')).toContainText('Moon');
  await field.press('Enter');
  expect(posts).toEqual([]);
  const useMine = panel.getByRole('button', { name: 'Use my draft' });
  const keep = panel.getByRole('button', { name: 'Keep current' });
  const sent = page.waitForRequest(api + 'actions');
  try {
    await useMine.click();
    await sent;
    await expect(useMine).toBeDisabled();
    await expect(keep).toBeDisabled();
    await expect(field).not.toBeEditable();
    await field.press('Enter');
    expect(posts).toHaveLength(1);
  } finally {
    release();
  }
  await expect(panel.getByRole('alert')).toHaveText('Try saving again.');
  await expect(field).toHaveValue(wanted);
  await keep.click();
  await expect(status).toBeFocused();
  await edit.click();
  await expect(field).toHaveValue('Moon');
  await field.fill(wanted);
  await field.press('Enter');
  await expect(status).toContainText(wanted);
  await expect(field).toBeHidden();
  await expect(status).toBeFocused();
  expect(posts).toHaveLength(2);
  for (const post of posts)
    expect(post).toMatchObject({ name: wanted, type: 'rename', expected_profile_revision: '2' });
});

test('an oversized serving needs confirmation even in an empty custom bowl', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.settings.values.trough_grams = 100;
  profile.snapshot.inventory.silver_fish = 1;
  const sent: Action[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
    if (route.request().method() === 'POST') sent.push(route.request().postDataJSON());
    await route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  await page.getByRole('button', { name: 'Bag', exact: true }).click();
  await expect(page.getByText(/Refill tickets only use servings that fit/)).toBeVisible();
  await page.getByRole('button', { name: 'Fill the bowl', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('100 g');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(sent).toEqual([]);
});

test('tailor coupon savings agree on the shelf, at confirmation and after purchase', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  const { home, wallet, whale } = profile.snapshot;
  whale.hasCompletedNaming = true;
  wallet.pearls = 100;
  const buffs = {
    autoRefillEnabled: false,
    autoRefillTickets: 0,
    aromaCharges: 0,
    aromaActiveGrams: 0,
    wardrobeDiscountCoupons: 1,
  };
  home.buffs = buffs;
  profile.settings.exchange_enabled = false;
  profile.settings.values.decor_shell_cabinet_price_pearls = 1;
  profile.settings.values.decor_pearl_clock_price_pearls = 0;
  const sent: Action[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
    if (route.request().method() === 'POST') {
      const action = route.request().postDataJSON();
      expect(action).toMatchObject({
        type: 'toggle_decor',
        decorId: 'jelly_lamp',
        expected_profile_revision: '1',
      });
      sent.push(action);
      home.ownedDecor.push('jelly_lamp');
      home.equippedDecor.push('jelly_lamp');
      buffs.wardrobeDiscountCoupons = 0;
      wallet.pearls = 32;
      profile.snapshot.revision++;
    }
    await route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  await page.getByRole('button', { name: '角色', exact: true }).click();
  const outfit = page.getByRole('article').filter({ hasText: '鲸鱼贝雷帽针织裙' });
  const outfitPrice = '原价 150 枚 · 1 张裁缝券抵 30 枚 · 实付 120 枚小鲸币';
  const dialog = page.getByRole('alertdialog');
  await expect(outfit).toContainText(outfitPrice);
  await outfit.getByRole('button', { name: '解锁衣装' }).click();
  await expect(dialog).toContainText(outfitPrice);
  await dialog.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '收起菜单面板' }).click();
  await page.getByRole('button', { name: '鲸币', exact: true }).click();
  for (const [name, total] of [
    ['珍珠舷窗挂钟', 0],
    ['贝壳橡木矮柜', 1],
  ] as const) {
    const item = page.getByRole('listitem').filter({ hasText: name });
    const kept = `实付 ${total} 枚小鲸币 · 裁缝券保留`;
    await expect(item).toContainText(kept);
    await item.getByRole('button', { name: '解锁家具' }).click();
    await expect(dialog).toContainText(kept);
    await dialog.getByRole('button', { name: '取消' }).click();
  }
  expect(sent).toHaveLength(0);
  const lamp = page.getByRole('listitem').filter({ hasText: '幽蓝数据水母夜灯' });
  const lampPrice = '原价 85 枚 · 1 张裁缝券抵 17 枚 · 实付 68 枚小鲸币';
  await expect(lamp).toContainText(lampPrice);
  await lamp.getByRole('button', { name: '解锁家具' }).click();
  await expect(dialog).toContainText(lampPrice);
  await dialog.getByRole('button', { name: '确认', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '已解锁并布置幽蓝数据水母夜灯' }),
  ).toContainText(lampPrice);
  await expect(lamp.getByRole('button', { name: '收起', exact: true })).toBeVisible();
  expect(sent).toHaveLength(1);
  await page.getByRole('button', { name: '收起菜单面板' }).click();
  await page.getByRole('button', { name: '角色', exact: true }).click();
  await expect(outfit).toContainText('实付 150 枚小鲸币');
  await expect(outfit).not.toContainText('裁缝券');
  await expect(page.getByText('32 小鲸币', { exact: true })).toBeVisible();
});

test('a visiting keeper sees hiring and meal state consistently in both havens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.social.open = true;
  profile.snapshot.neighbors = [neighbor];
  profile.snapshot.whale.location = {
    kind: 'visiting',
    neighborId: neighbor.id,
    startedAt: Date.now(),
  };
  profile.social.away = {
    target: neighbor.id,
    label: '门牌 bay-b',
    allow_hire: true,
    working: false,
    started_at_ms: Date.now(),
  };
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/neighbors/house'))
      return route.fulfill({
        json: {
          house: neighbor,
          guests: [
            {
              whaleName: '小鲸鱼',
              whaleOutfit: 'maid_classic',
              stage: profile.social.away?.working ? 'working' : 'eating',
              mine: true,
            },
            { whaleName: '小满', whaleOutfit: 'winter_snow', stage: 'working', mine: false },
          ],
        },
      });
    return route.fulfill({
      json: path.endsWith('/neighbors/search') ? { items: [neighbor] } : profile,
    });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  await expect(page.getByText(/已吃 0 \/ 28 克 · 每 28 克可获 1 枚小鲸币/)).toBeVisible();
  await page.getByRole('button', { name: '去邻居家看她' }).click();
  await expect(page.getByText('小鲸鱼 · 串门用餐')).toBeVisible();
  await expect(page.getByText('小满 · 正在帮工')).toBeVisible();
  profile.social.away.meal_paused = true;
  await page.getByRole('button', { name: '串门', exact: true }).click();
  await page.getByRole('button', { name: '刷新串门状态' }).click();
  await expect(page.locator('.voyage-card').getByText(/屋主的存钱罐满了/)).toBeVisible();
  await expect(page.getByRole('button', { name: '召回并结算' })).toBeEnabled();
  profile.social.away.working = true;
  delete profile.social.away.meal_paused;
  profile.social.away.work_ends_at_ms = Date.now() + 120000;
  await page.getByRole('button', { name: '刷新串门状态' }).click();
  await expect(page.getByRole('heading', { name: '在外帮工' })).toBeVisible();
  await expect(page.getByText(/预计收工/)).toBeVisible();
  await expect(page.getByText('小鲸鱼 · 正在帮工')).toBeAttached();
  await expect(page.getByText('小鲸鱼 · 串门用餐')).not.toBeAttached();
  await page.getByRole('button', { name: '首页', exact: true }).click();
  await expect(page.getByText('在外帮工', { exact: true })).toBeVisible();
  await expect(page.getByText('工资按帮工产出的 20% 结算')).toBeVisible();
});

for (const theme of ['light', 'dark']) {
  test(
    'a keeper can recall a foraging whale and select automatic visits in ' + theme,
    async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript((theme) => {
        localStorage.setItem('nb.theme', theme);
        localStorage.setItem('nb.lang', 'zh');
        if (theme === 'dark') localStorage.setItem('nb.appearance-intensity', 'focus');
      }, theme);
      await appearanceFixtures(page, 'celestial');
      const profile = initial();
      profile.snapshot.whale.hasCompletedNaming = true;
      profile.snapshot.whale.needsKeeperMeal = true;
      profile.snapshot.whale.location = { kind: 'foraging', startedAt: Date.now() };
      await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON();
          if (body.type === 'recall_home') profile.snapshot.whale.location = { kind: 'home' };
          if (body.type === 'set_preference' && body.key === 'autoVisitEnabled')
            profile.snapshot.whale.autoVisitEnabled = body.enabled;
        }
        return route.fulfill({ json: profile });
      });
      await page.goto(USER_ORIGIN + '/games/whale-haven');
      const bell = page.getByRole('button', { name: '摇铃喊她回家' });
      await expect(bell).toBeInViewport();
      await expect(page.locator('.cabin-bed-anchor')).toBeDisabled();
      await expect(page.locator('.cabin-bed__pill')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '去邻居家看她' })).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('data-appearance', 'celestial');
      await page
        .locator('.nb-appearance-still')
        .evaluate((image: HTMLImageElement) => image.decode());
      const wrapper = page.locator('.whale-haven');
      await expect(wrapper).toHaveCSS('background-image', 'none');
      await expect(wrapper).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      const frame = page.locator('.ocean-frame');
      expect(
        (await wrapper.boundingBox())!.width - (await frame.boundingBox())!.width,
      ).toBeGreaterThan(60);
      const evidence = process.env.NONBIRI_VISUAL_DIR;
      if (evidence) {
        await mkdir(evidence, { recursive: true });
        await page.screenshot({ path: join(evidence, 'whale-1440-' + theme + '-at-sea.png') });
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(bell).toBeInViewport();
      await expect(page.locator('.cabin-bed-anchor')).toBeDisabled();
      await expect(page.locator('.cabin-bed__pill')).toHaveCount(0);
      expect((await frame.boundingBox())!.width).toBeLessThanOrEqual(390);
      if (evidence)
        await page.screenshot({ path: join(evidence, 'whale-390-' + theme + '-at-sea.png') });
      await bell.click();
      await expect(bell).toHaveCount(0);
      await page
        .getByRole('navigation', { name: '海湾功能菜单栏' })
        .getByRole('button', { name: '串门' })
        .click();
      const toggle = page.getByRole('switch', { name: '允许小鲸自动出门蹭饭' });
      await expect(toggle).not.toBeChecked();
      await expect(page.getByText(/亲手喂她饭团/)).toBeVisible();
      await page.getByText('允许小鲸自动出门蹭饭', { exact: true }).click();
      await expect(toggle).toBeChecked();
      await expect(page.getByText(/亲手喂她饭团/)).toBeVisible();
    },
  );
}

test('a fast device clock cannot turn a short nap into a reward', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  const { whale, lastTickAt } = profile.snapshot;
  whale.hasCompletedNaming = true;
  whale.isSleeping = true;
  whale.sleepingSince = lastTickAt - 60_000;
  profile.settings.values.sleep_qualify_seconds = 89;
  await page.clock.setFixedTime(lastTickAt + 7_200_000);
  await page.route(USER_ORIGIN + '/api/games/whale-haven/profile', (route) =>
    route.fulfill({ json: profile }),
  );
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const status = page.locator('.hud-status-trigger');
  const card = page.locator('.hud-popover--left');
  await status.click();
  await expect(card).toContainText('趴窝呼呼大睡 (1 分钟)');
  await expect(card).not.toContainText('已睡饱');
  profile.snapshot.lastTickAt += 29_000;
  await page.clock.setFixedTime(lastTickAt - 300_000);
  await page.reload();
  await status.click();
  await expect(card).toContainText('已睡饱');
});

test('returning from game privacy restores Visits without sending an action', async ({ page }) => {
  const guard = collectConsoleViolations(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  const writes: string[] = [];
  await page.route('**/api/games**', (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (req.method() !== 'GET') writes.push(u.pathname);
    if (u.pathname === '/api/games') return route.fulfill({ json: gamesSnapshotWire() });
    if (u.pathname.endsWith('/availability')) return route.fulfill({ json: { enabled: true } });
    if (u.pathname.endsWith('/profile')) return route.fulfill({ json: profile });
    if (u.pathname.endsWith('/neighbors/search')) return route.fulfill({ json: { items: [] } });
    if (
      u.pathname.endsWith('/leaderboard') ||
      u.pathname.endsWith('/net-profit') ||
      u.pathname.endsWith('/charity')
    )
      return route.fulfill({
        json: {
          as_of: 1800000000,
          statistics_start: 1799000000,
          window: u.searchParams.get('window') ?? '7d',
          rows: [],
          me: null,
        },
      });
    return route.fallback();
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  await page.getByRole('button', { name: '串门', exact: true }).click();
  const link = page.getByRole('link', { name: '游戏隐私设置' });
  await link.click();
  await expect(page.locator('#game-privacy')).toBeFocused();
  await page.goBack();
  await expect(link).toBeFocused();
  await expect(link).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '串门', exact: true })).toBeFocused();
  expect(writes).toEqual([]);
  guard.assertNone();
});

test('a nap only acts on the bed at home and sends an explicit direction', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.social.open = true;
  const commands: Action[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/neighbors/search'))
      return route.fulfill({ json: { items: [neighbor] } });
    if (url.pathname.endsWith('/neighbors/house'))
      return route.fulfill({ json: { house: neighbor, guests: [] } });
    if (route.request().method() === 'POST') {
      const command = route.request().postDataJSON() as Action;
      commands.push(command);
      if (command.type === 'toggle_sleep') {
        profile.snapshot.whale.isSleeping =
          command.forceSleep ?? !profile.snapshot.whale.isSleeping;
        profile.snapshot.revision++;
      }
    }
    return route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const bed = page.locator('.cabin-bed-anchor');
  await button('串门').click();
  await button('看看小筑').click();
  await expect(bed).toHaveAttribute('title', /雨滴/);
  await expect(bed).toBeDisabled();
  await expect(bed.locator('.cabin-bed__pill')).toHaveCount(0);
  await button('回自家').click();
  await expect(bed).toBeEnabled();
  expect(commands).toHaveLength(0);
  await bed.press('Enter');
  await expect(bed).toHaveClass(/is-sleeping/);
  await bed.press('Space');
  await expect.poll(() => commands.length).toBe(2);
  expect(commands).toMatchObject([
    { type: 'toggle_sleep', forceSleep: true },
    { type: 'toggle_sleep', forceSleep: false },
  ]);
  await expect(bed).not.toHaveClass(/is-sleeping/);
});

test('one held key triggers one Haven action even when a review takes focus', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  const { snapshot } = profile;
  snapshot.whale.hasCompletedNaming = true;
  snapshot.whale.tempEmotion = {
    expression: 'cheerful',
    line: '试试小饭团',
    expiresAt: snapshot.lastTickAt + 60_000,
  };
  snapshot.inventory.berry_teacake = 4;
  const sent: string[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) => {
    if (route.request().method() === 'POST') {
      const action = route.request().postDataJSON() as Action;
      sent.push(action.type);
      snapshot.revision++;
      if (action.type === 'chat' && snapshot.whale.tempEmotion)
        snapshot.whale.tempEmotion = { ...snapshot.whale.tempEmotion, line: '一起吃饭团' };
      if (action.type === 'use_feed' && action.feedId === 'berry_teacake')
        snapshot.inventory.berry_teacake--;
    }
    return route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const repeatAndRelease = async (key: 'Enter' | 'Space') => {
    await page.keyboard.down(key);
    await page.keyboard.up(key);
  };
  const status = page.locator('#whale-status');
  await status.focus();
  await page.keyboard.down('Space');
  await expect(status).toHaveAttribute('aria-expanded', 'true');
  await repeatAndRelease('Space');
  await expect(status).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Space');
  await expect(status).toHaveAttribute('aria-expanded', 'false');
  const speech = page.locator('.whale-speech--interactive');
  await speech.focus();
  await page.keyboard.down('Enter');
  await expect(speech).toContainText('一起吃饭团');
  await repeatAndRelease('Enter');
  await page.getByRole('button', { name: '背包', exact: true }).click();
  await page.getByRole('button', { name: /小饭团/ }).click();
  const selected = page.getByRole('region', { name: '当前道具' });
  await selected.getByRole('button', { name: '亲手喂饭团' }).focus();
  await page.keyboard.down('Enter');
  await expect(selected).toContainText('库存 3 份');
  await repeatAndRelease('Enter');
  await page.keyboard.press('Enter');
  await expect(selected).toContainText('库存 2 份');
  const quantity = selected.getByRole('spinbutton');
  await quantity.fill('2');
  await page.keyboard.down('Enter');
  const cancel = page.getByRole('button', { name: '取消', exact: true });
  await expect(cancel).toBeFocused();
  await repeatAndRelease('Enter');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(quantity).toBeFocused();
  await expect(quantity).toHaveValue('2');
  await expect(selected).toContainText('库存 2 份');
  expect(sent).toEqual(['chat', 'use_feed', 'use_feed']);
});

test('the wallpaper view returns to the open bag and reveals an empty bowl refill', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  const sent: string[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) => {
    if (route.request().method() === 'POST') sent.push(route.request().postDataJSON().type);
    return route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const stage = page.locator('.ocean-frame');
  const button = (name: string) => stage.getByRole('button', { name, exact: true });
  const picture = stage.getByRole('button', { name: /隐藏所有菜单/ });
  const exit = button('退出纯享画面');
  const quantity = stage.getByRole('spinbutton', { name: /购买份数/ });
  await button('背包').click();
  await quantity.fill('7');
  for (const size of [
    { width: 390, height: 844 },
    { width: 667, height: 320 },
  ]) {
    await page.setViewportSize(size);
    await expect(quantity).toBeInViewport({ ratio: 0.95 });
    await expect(quantity).toBeFocused();
    await expect(quantity).toHaveValue('7');
  }
  await button('设置').click();
  await picture.click();
  await expect(exit).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(exit).toBeHidden();
  await expect(picture).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(quantity).toHaveValue('7');
  await button('收起菜单面板').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('设置').click();
  await picture.click();
  await stage.locator('button.diegetic-prop--right').click();
  await expect(exit).toBeHidden();
  await expect(stage.getByRole('heading', { name: '背包与投喂' })).toBeFocused();
  await expect(quantity).toBeVisible();
  expect(sent).toHaveLength(0);
});

test('an observer sees guests, an empty room and a closed door on the same visit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.social.open = true;
  Object.assign(profile.snapshot.wallet, {
    gameMilli: '-1',
    generalMilli: '340282366920938463463374607431768211455',
  });
  const house: NeighborHouse = {
    house: { ...neighbor, whaleAtHome: false },
    guests: [
      { whaleName: '海星', whaleOutfit: 'maid_classic', stage: 'eating', mine: false },
      { whaleName: '月牙', whaleOutfit: 'winter_snow', stage: 'working', mine: false },
    ],
  };
  let closed = false;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/neighbors/search'))
      return route.fulfill({ json: { items: [neighbor] } });
    if (url.pathname.endsWith('/neighbors/house')) {
      expect(url.searchParams.get('door')).toBe(neighbor.id);
      return closed
        ? route.fulfill({
            status: 404,
            json: { error: { code: 'not_found', message: '小屋未开放或已无法访问。' } },
          })
        : route.fulfill({ json: house });
    }
    return route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('串门').click();
  await button('看看小筑').click();
  const sceneWallet = page.getByRole('group', { name: '资源栏' });
  await expect(sceneWallet).toContainText('游戏积分-0.001');
  await expect(sceneWallet).toContainText(
    '通用积分340,282,366,920,938,463,463,374,607,431,768,211.455',
  );
  expect(
    await sceneWallet.evaluate((bar) =>
      [...bar.querySelectorAll('dd')].every(
        (balance) => balance.scrollWidth <= balance.clientWidth + 1,
      ),
    ),
  ).toBe(true);
  expect(
    await page
      .locator('.game-wallets dd')
      .last()
      .evaluate((balance) => balance.scrollWidth <= balance.clientWidth + 1),
  ).toBe(true);
  const bounds = await sceneWallet.boundingBox();
  const banner = await page.locator('.ocean-visit-banner').boundingBox();
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(banner!.y);
  if (process.env.NONBIRI_VISUAL_DIR) {
    await page.screenshot({
      path: join(process.env.NONBIRI_VISUAL_DIR, 'neighbor-390-wallets.png'),
    });
  }
  await expect(sceneWallet.getByRole('button', { name: '从存钱罐收取小鲸币' })).toBeInViewport();
  const guests = page.getByRole('group', { name: '来访客鲸' });
  await expect(guests.getByText('海星 · 串门用餐')).toBeInViewport();
  await expect(guests.getByText('月牙 · 正在帮工')).toBeInViewport();
  await expect(guests.getByRole('button')).toHaveCount(0);
  await expect(page.getByText('客位已满')).toBeVisible();
  const frontTag = await guests.getByText('海星 · 串门用餐').boundingBox();
  const bowlBadge = await page.locator('.diegetic-prop--right .diegetic-prop__badge').boundingBox();
  expect(frontTag!.y + frontTag!.height).toBeLessThanOrEqual(bowlBadge!.y);
  await expect(page.getByText('屋主鲸暂时不在家。')).toBeVisible();
  house.guests = [];
  await button('串门').click();
  await button('刷新串门状态').click();
  await expect(page.getByText('暂无客鲸来访')).toBeAttached();
  await expect(guests.locator('figure')).toHaveCount(0);
  closed = true;
  await button('刷新串门状态').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(guests).toHaveCount(0);
  await button('回到我的小筑').click();
  await expect(page.locator('.hud-status-trigger')).toBeFocused();
  await expect(button('唠嗑')).toBeVisible();
});

test('neighbors, visitors and the bowl stay readable with large text and an optional message', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await page.setViewportSize({ width: 320, height: 812 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.social.open = true;
  const house: NeighborHouse = {
    house: { ...neighbor, whaleName: '蓝色小肥鱼蓝色小肥鱼' },
    guests: [],
  };
  const writes: Action[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/neighbors/search')) return route.fulfill({ json: { items: [neighbor] } });
    if (path.endsWith('/neighbors/house')) return route.fulfill({ json: house });
    if (route.request().method() === 'POST') writes.push(route.request().postDataJSON());
    return route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  await page.addStyleTag({ content: 'html {font-size:32px!important}' });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const title = page.getByRole('heading', { name: /Neighbor view/ });
  const find = button('Find neighbors');
  const field = page.getByRole('searchbox', { name: 'Find neighbors' });
  const message = page.getByRole('combobox', { name: 'Message for the host' });
  const room = page.locator('.ocean-frame');
  const collisions = () =>
    room.evaluate((frame) => {
      const bounds = frame.getBoundingClientRect();
      const elements = Array.from(
        frame.querySelectorAll(
          '.ocean-visit-banner,.whale-speech,.guest-tag,.diegetic-prop__badge,.floating-dock',
        ),
      );
      const issues: string[] = [];
      elements.forEach((el, i) => {
        const a = el.getBoundingClientRect();
        if (
          a.left < bounds.left - 1 ||
          a.right > bounds.right + 1 ||
          el.scrollWidth > el.clientWidth + 1
        )
          issues.push(el.className);
        for (const peer of elements.slice(i + 1)) {
          const b = peer.getBoundingClientRect();
          if (
            Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1 &&
            Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1
          )
            issues.push(el.className + ' overlaps ' + peer.className);
        }
      });
      return issues;
    });
  await button('Visits').click();
  await button('View haven').click();
  await expect(title).toBeFocused();
  await expect.poll(collisions).toEqual([]);
  await button('Send my whale here').click();
  await expect(message).toHaveValue('');
  await message.selectOption('visit_1');
  await expect(message).toHaveAccessibleDescription(/顺着网线来借碗白米饭，多谢款待！$/);
  await message.press('Escape');
  await expect(button('Send my whale here')).toBeFocused();
  await find.click();
  await expect(field).toBeFocused();
  await expect(field).toHaveAccessibleDescription(/whale name/);
  await expect(page.locator('label[for="whale-neighbors"]')).toBeInViewport({ ratio: 0.95 });
  await expect(field).toBeInViewport({ ratio: 0.95 });
  await field.fill('bay');
  for (const size of [
    { width: 1133, height: 744 },
    { width: 667, height: 320 },
    { width: 320, height: 812 },
  ]) {
    await page.setViewportSize(size);
    await expect(field).toBeInViewport({ ratio: 0.95 });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('bay');
  }
  await expect(page.locator('label[for="whale-neighbors"]')).toBeInViewport({ ratio: 0.95 });
  await expect(page.locator('#whale-neighbor-hint')).toBeInViewport({ ratio: 0.95 });
  await field.fill('');
  await field.press('Escape');
  await expect(find).toBeFocused();
  await button('Return home').click();
  await expect(room.locator('.hud-status-trigger')).toBeFocused();
  expect(writes).toEqual([]);
  house.guests = [
    { whaleName: '月牙', whaleOutfit: 'winter_snow', stage: 'working', mine: false },
    { whaleName: '海星', whaleOutfit: 'maid_classic', stage: 'eating', mine: false },
  ];
  await button('Explore').click();
  await expect(field).toBeInViewport({ ratio: 0.95 });
  await button('View haven').click();
  await expect(title).toBeFocused();
  await expect(room.locator('.guest-tag')).toHaveCount(3);
  await expect(button('Send my whale here')).toHaveCount(0);
  for (const size of [
    { width: 320, height: 812 },
    { width: 667, height: 320 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(size);
    await expect.poll(collisions).toEqual([]);
  }
  expect(writes).toEqual([]);
  errors.assertNone();
});

async function welcomeTwoGuests(page: Page, at?: number, hostSpeaking = !at) {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  if (at) profile.snapshot.lastTickAt = at;
  const now = profile.snapshot.lastTickAt;
  Object.assign(profile.snapshot.whale, {
    hasCompletedNaming: true,
    name: '蓝色小肥鱼',
    tempEmotion: !hostSpeaking
      ? undefined
      : {
          expression: 'cheerful',
          line: '欢迎来我家做客，刚煮好了一锅好吃的米饭！',
          expiresAt: now + 60_000,
        },
  });
  profile.snapshot.home.unclaimedPearls = 3;
  profile.social.open = true;
  const second = { ...neighbor, id: 'bay-c', whaleName: '青空' };
  profile.snapshot.neighbors = [neighbor, second];
  profile.snapshot.guestVisits = [neighbor, second].map((n, i) => ({
    neighborId: n.id,
    slotIndex: i as 0 | 1,
    arrivedAt: at ? now - 13_000 : now,
    eatenGrams: 0,
    stage: 'eating',
  }));
  profile.social.guests = [neighbor, second].map((n, i) => ({
    neighbor_id: n.id,
    label: n.id,
    whale_name: n.whaleName,
    whale_outfit: 'maid_classic',
    allow_hire: i === 0,
    working: false,
    started_at_ms: now,
  }));
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) =>
    route.fulfill({
      json: route.request().url().includes('neighbors/search') ? { items: [] } : profile,
    }),
  );
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  return profile;
}

for (const refresh of [false, true]) {
  test(`a timed conversation cannot move the bubble out from under a press${refresh ? ' during a profile refresh' : ''}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.clock.install();
    // Start the press four seconds before both guests join in.
    const profile = await welcomeTwoGuests(
      page,
      refresh ? 1_800_001_125_000 : 1_800_001_136_000,
      true,
    );
    const bubble = page.locator('.whale-speech--interactive');
    const lines = page.locator('.home-lines .whale-speech');
    await expect(bubble).toBeVisible();
    if (refresh) await page.clock.fastForward(11_000);
    await expect(lines).toHaveCount(1);
    await bubble.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const box = (await bubble.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      if (refresh) {
        profile.snapshot.lastTickAt += 15_000;
        profile.snapshot.home.unclaimedPearls = 4;
      }
      await page.clock.fastForward(9000);
      if (refresh) await expect(page.getByTitle('从存钱罐收取 4 枚小鲸币')).toBeVisible();
      await expect(lines).toHaveCount(1);
      expect(await bubble.boundingBox()).toEqual(box);
    } finally {
      await page.mouse.up();
    }
    await expect(lines).toHaveCount(3);
    // The automatic exchange has ended, but a click started a new twelve-second one.
    await page.clock.fastForward(9000);
    await expect(lines).toHaveCount(3);
    await page.clock.fastForward(5000);
    await expect(lines).toHaveCount(1);
  });
}

test('Haven room controls stay under the pointer at their lower edge', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 940 });
  await welcomeTwoGuests(page);
  await expect(page.locator('.guest-actor--slot-1')).toBeVisible();
  for (const selector of [
    '.diegetic-prop--left',
    '.diegetic-prop--right',
    '.floating-action-pill--pearl',
    '.cabin-bed-anchor',
  ]) {
    const control = page.locator(selector);
    // Exercise the hit area without consuming anything or putting the host to bed.
    await control.evaluate((el) => {
      el.addEventListener(
        'click',
        (event) => {
          event.stopPropagation();
          el.setAttribute('data-edge-clicked', 'true');
        },
        { once: true },
      );
    });
    await clickControlEdge(control, 'bottom');
    await expect(control).toHaveAttribute('data-edge-clicked', 'true');
  }
  await clickControlEdge(page.locator('.guest-actor--slot-1'), 'bottom');
  await expect(page.getByRole('heading', { name: '青空 · bay-c' })).toBeFocused();
});

test('selecting the second guest opens its own controls and respects consent', async ({ page }) => {
  await welcomeTwoGuests(page);
  await page.getByRole('button', { name: '查看客鲸青空，只来串门' }).press('Enter');
  await expect(page.getByRole('heading', { name: '青空 · bay-c' })).toBeFocused();
  const card = page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name: '青空 · bay-c' }) });
  await expect(card.getByRole('button', { name: '温和送回' })).toBeVisible();
  await expect(card.getByRole('button', { name: '雇佣帮工' })).toHaveCount(0);
});

test('Haven settings work from icon edge to panel edge at large zoom', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await welcomeTwoGuests(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '24px';
    document.documentElement.style.zoom = '2';
  });
  const stage = page.locator('.ocean-frame');
  const bar = stage.getByRole('group', { name: '小屋设置' });
  await stage.getByRole('button', { name: '设置', exact: true }).press('Enter');
  await expect(bar).toBeVisible();
  await expect
    .poll(() =>
      bar.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const items = Array.from(el.querySelectorAll('button')).filter(
          (button) => button.offsetHeight,
        );
        return (
          items.length === 5 &&
          items.every((button) => {
            const icon = button.querySelector('svg')!.getBoundingClientRect();
            const box = button.getBoundingClientRect();
            return (
              box.left >= b.left - 1 &&
              box.right <= b.right + 1 &&
              icon.left >= box.left - 1 &&
              icon.right <= box.right + 1 &&
              [icon.left + 2, icon.right - 2].every((x) =>
                button.contains(document.elementFromPoint(x, icon.y + icon.height / 2)),
              )
            );
          })
        );
      }),
    )
    .toBe(true);
  const buttons = bar.locator('.hud-icon-btn');
  const panel = stage.locator('.hud-popover--right');
  for (const index of [0, 1, 4]) {
    await buttons.nth(index).press('Enter');
    await expect(panel).toBeVisible();
    await expect
      .poll(() =>
        panel.evaluate((el) =>
          Math.max(
            el.scrollWidth - el.clientWidth,
            ...Array.from(
              el.querySelectorAll('button, input'),
              (button) => button.scrollWidth - button.clientWidth,
            ),
          ),
        ),
      )
      .toBeLessThanOrEqual(1);
    if (index === 0) {
      const previews = panel.getByRole('button', { name: /试听/ });
      await expect(previews).toHaveCount(3);
      for (const preview of await previews.all()) {
        expect(
          await preview.evaluate((button) => {
            const nodes = document.createNodeIterator(button, NodeFilter.SHOW_TEXT);
            let words = 0;
            for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
              for (const word of (node.textContent ?? '').matchAll(/试听|摸头|戳肚|收币/g)) {
                const range = document.createRange();
                range.setStart(node, word.index);
                range.setEnd(node, word.index + 2);
                if (range.getClientRects().length !== 1) return false;
                words++;
              }
            }
            return words === 2;
          }),
        ).toBe(true);
      }
    }
    await buttons.nth(index).press('Enter');
    await expect(panel).toBeHidden();
  }
  const camera = stage.getByRole('button', { name: /隐藏所有菜单/ });
  await camera.press('Enter');
  const exit = stage.getByRole('button', { name: '退出纯享画面', exact: true });
  await expect(exit).toBeFocused();
  expect(
    await exit.evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(el).fontSize)),
  ).toBeLessThan(4.5);
  await exit.press('Enter');
  await expect(camera).toBeFocused();
  await expect
    .poll(() =>
      bar.evaluate((el) => {
        const area = el.getBoundingClientRect();
        return Array.from(
          el
            .closest('.ocean-frame')!
            .querySelectorAll('.cabin-bed-anchor,.diegetic-prop,.guest-actor,.whale-actor'),
        ).every((item) => item.getBoundingClientRect().bottom <= area.top + 1);
      }),
    )
    .toBe(true);
});

test('the Haven background keeps the latest choice when a local picture is late or unreadable', async ({
  page,
}) => {
  await welcomeTwoGuests(page);
  const stage = page.locator('.ocean-frame');
  const settings = stage.getByRole('button', { name: '设置', exact: true });
  const picker = stage.getByRole('button', { name: /切换深海小筑背景/ });
  const sheet = stage.locator('.hud-popover--right');
  const upload = sheet.getByRole('button', { name: '选择图片' });
  const image = () =>
    stage.locator('.stage-bg-layer').evaluate((el: HTMLElement) => el.style.backgroundImage);
  const file = (name: string, color: string) => ({
    name,
    mimeType: 'image/svg+xml',
    buffer: Buffer.from(
      `<svg width="4" height="4" xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4" fill="${color}"/></svg>`,
    ),
  });
  const pick = async (item: ReturnType<typeof file>) => {
    const chooser = page.waitForEvent('filechooser');
    await upload.press('Enter');
    await (await chooser).setFiles(item);
  };
  await page.evaluate(() => {
    const original = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function (blob: Blob) {
      if (!(blob instanceof File) || blob.name !== 'slow.svg') return original.call(this, blob);
      window.addEventListener(
        'release-picture',
        () => {
          this.addEventListener(
            'loadend',
            () => window.dispatchEvent(new Event('picture-finished')),
            { once: true },
          );
          original.call(this, blob);
        },
        { once: true },
      );
    };
  });
  const resolveLate = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          window.addEventListener(
            'picture-finished',
            () => requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            { once: true },
          );
          window.dispatchEvent(new Event('release-picture'));
        }),
    );
  const slow = file('slow.svg', 'green');
  const chosen = file('chosen.svg', 'blue');
  const expected = 'data:image/svg+xml;base64,' + chosen.buffer.toString('base64');
  await settings.press('Enter');
  await picker.press('Enter');
  await pick(slow);
  await expect(sheet.getByRole('status')).toBeVisible();
  await sheet.getByRole('button', { name: /浅湾/ }).press('Enter');
  await expect(picker).toBeFocused();
  await resolveLate();
  await expect.poll(image).toBe('');

  await picker.press('Enter');
  await pick({ ...chosen, buffer: Buffer.from('unreadable') });
  await expect(sheet.getByRole('alert')).toBeVisible();
  expect(await image()).toBe('');
  await pick(chosen);
  await expect.poll(image).toContain(expected);
  await expect(picker).toBeFocused();
  await picker.press('Enter');
  await pick(slow);
  await page.keyboard.press('Escape');
  await expect(settings).toBeFocused();
  await resolveLate();
  await expect(settings).toBeFocused();
  expect(await image()).toContain(expected);
  await settings.press('Enter');
  await picker.press('Enter');
  await sheet.getByRole('button', { name: '移除图片' }).press('Enter');
  await expect(picker).toBeFocused();
  expect(await image()).not.toContain('data:');
  expect(await image()).not.toBe('');
});

test('a stroll stays inside the room when the screen shrinks mid-walk', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install();
  await welcomeTwoGuests(page);
  const body = page.locator('.home-party .whale-zone-body');
  await expect(page.locator('.home-party .whale-actor canvas')).toBeVisible();

  // Pick a leftward walk, then narrow the room before the next decision.
  await page.evaluate(() => {
    Math.random = () => 0.02;
  });
  await page.clock.fastForward(6000);
  await page.clock.runFor(900);
  const offset = () =>
    body.evaluate((el) => {
      const pet = el.getBoundingClientRect();
      const lane = el.closest('.whale-actor')!.getBoundingClientRect();
      return (pet.left + pet.right - lane.left - lane.right) / 2;
    });
  expect(await offset()).toBeLessThan(-12);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  await page.clock.runFor(120);
  await body.scrollIntoViewIfNeeded();
  for (const wait of [0, 700]) {
    if (wait) await page.clock.runFor(wait);
    expect(Math.abs(await offset())).toBeLessThan(1);
    expect(
      await body.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
      }),
    ).toBe(true);
  }
});

test.describe('touch targets in the haven', () => {
  test.use({ hasTouch: true, reducedMotion: 'reduce' });
  async function centerOf(page: Page, selector: string) {
    const spot = page.locator(selector);
    await expect(spot).toBeVisible();
    return spot.evaluate(async (el) => {
      await document.fonts.ready;
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
  }

  async function tapCenter(page: Page, selector: string) {
    const center = await centerOf(page, selector);
    await page.touchscreen.tap(center.x, center.y);
  }

  test('a conversation starting and ending never swaps the guest under a finger', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.install();
    // Four seconds before the shared conversation starts. Neither guest has
    // an arrival line and the host is quiet.
    await welcomeTwoGuests(page, 1_800_001_136_000);
    const speech = page.locator('.home-lines .whale-speech');
    const tag = page.locator('.guest-actor--slot-0 .guest-tag');
    await expect(tag).toBeVisible();
    await expect(speech).toHaveCount(0);
    const point = await centerOf(page, '.guest-actor--slot-0 .guest-tag');
    const stillThere = () =>
      tag.evaluate(
        (el, p) => el.closest('button') === document.elementFromPoint(p.x, p.y)?.closest('button'),
        point,
      );
    expect(await stillThere()).toBe(true);
    await page.clock.fastForward(5200);
    await expect(speech).toHaveCount(3);
    expect(await stillThere()).toBe(true);
    await page.clock.fastForward(12100);
    await expect(speech).toHaveCount(0);
    await page.touchscreen.tap(point.x, point.y);
    await expect(page.getByRole('heading', { name: '雨滴 · bay-b' })).toBeFocused();
  });

  test('a guest name never sends a tap to the bowl below', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await welcomeTwoGuests(page);
    await tapCenter(page, '.guest-actor--slot-0 .guest-tag');
    await expect(page.getByRole('heading', { name: '雨滴 · bay-b' })).toBeFocused();
    await expect(
      page
        .getByRole('article')
        .filter({ has: page.getByRole('heading', { name: '雨滴 · bay-b' }) })
        .getByRole('button', { name: '雇佣帮工' }),
    ).toBeVisible();
  });

  test('the back guest and both speakers have room at double zoom', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 810 });
    await welcomeTwoGuests(page);
    await page.evaluate(() => {
      document.documentElement.style.zoom = '2';
    });
    const stage = page.locator('.ocean-frame');
    await expect(stage.locator('.whale-speech').first()).toBeVisible();
    await expect
      .poll(() =>
        stage.evaluate((frame) => {
          const room = frame.getBoundingClientRect();
          const labels = Array.from(
            frame.querySelectorAll(
              '.home-conversation,.guest-tag,.whale-actor,.guest-actor,.diegetic-prop,.floating-action-pill,.cabin-bed-anchor,.floating-dock',
            ),
          );
          return labels
            .filter((el, i) => {
              const b = el.getBoundingClientRect();
              if (
                b.width < 1 ||
                b.left < room.left - 1 ||
                b.right > room.right + 1 ||
                b.top < room.top - 1 ||
                b.bottom > room.bottom + 1
              )
                return true;
              return labels.slice(i + 1).some((other) => {
                if (el.contains(other) || other.contains(el)) return false;
                const o = other.getBoundingClientRect();
                return (
                  Math.min(b.right - o.left, o.right - b.left, b.bottom - o.top, o.bottom - b.top) >
                  1
                );
              });
            })
            .map((el) => el.className);
        }),
      )
      .toEqual([]);
    // The conversation can be taller than its own viewport. Check the
    // actual first/last words, as well as the frame shared with the actors.
    const conversation = stage.getByRole('region', { name: '小鲸对话' });
    await expect(conversation).toBeVisible();
    const edge = (first: boolean) =>
      conversation.evaluate((panel, start) => {
        const lines = panel.querySelectorAll('.whale-speech');
        const bubble = start ? lines[0] : lines[lines.length - 1];
        const bounds = panel.getBoundingClientRect();
        const b = bubble.getBoundingClientRect();
        return start
          ? b.top >= bounds.top - 1 && b.top < bounds.bottom
          : b.bottom <= bounds.bottom + 1 && b.bottom > bounds.top;
      }, first);
    await conversation.press('End');
    await expect.poll(() => edge(false)).toBe(true);
    await conversation.press('Home');
    await expect.poll(() => edge(true)).toBe(true);
    await tapCenter(page, '.guest-actor--slot-1');
    await expect(page.getByRole('heading', { name: '青空 · bay-c' })).toBeFocused();
  });

  test('the recall action never touches the bank at double zoom', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 810 });
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const profile = initial();
    profile.snapshot.whale.hasCompletedNaming = true;
    profile.snapshot.whale.location = { kind: 'foraging', startedAt: Date.now() };
    profile.snapshot.home.unclaimedPearls = 3;
    const commands: string[] = [];
    await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) => {
      if (route.request().url().endsWith('/actions')) {
        const action = route.request().postDataJSON() as Action;
        commands.push(action.type);
        if (action.type === 'recall_home') profile.snapshot.whale.location = { kind: 'home' };
        profile.snapshot.revision++;
      }
      return route.fulfill({ json: profile });
    });
    await page.goto(USER_ORIGIN + '/games/whale-haven');
    await expect(page.getByRole('button', { name: '摇铃喊她回家' })).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.style.zoom = '2';
    });
    await tapCenter(page, '.away-sign button');
    await expect.poll(() => commands).toEqual(['recall_home']);
    await expect(page.locator('.whale-actor')).toBeVisible();
  });
});

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(
      'Whale Haven adoption, privacy, visits and exchange ' + width + ' ' + theme,
      async ({ page }, info) => {
        const evidence = process.env.NONBIRI_VISUAL_DIR;
        if (evidence) await mkdir(evidence, { recursive: true });
        const capture = (name: string) =>
          page.screenshot({
            path: evidence
              ? join(evidence, 'whale-' + width + '-' + theme + '-' + name + '.png')
              : info.outputPath(name + '.png'),
          });
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.addInitScript((value) => {
          localStorage.setItem('nb.theme', value);
          localStorage.setItem('nb.lang', 'zh');
        }, theme);
        await mockRoleSession(page, 'user', 'user');
        await mockPublicConfig(page, 'user');
        const errors = collectConsoleViolations(page);
        const profile = initial(),
          commands: Action[] = [],
          sheets: string[] = [];
        page.on('request', (r) => {
          if (r.url().includes('/i2v/')) sheets.push(r.url());
        });
        let exchanged = 0;
        const quoted: string[] = [];
        await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
          const req = route.request();
          const path = new URL(req.url()).pathname;
          if (req.method() === 'POST' && !path.endsWith('/exchange/quote'))
            expect(req.headers()['idempotency-key']).toBeTruthy();
          if (path.endsWith('/profile')) return route.fulfill({ json: profile });
          if (path.endsWith('/neighbors/search'))
            return route.fulfill({ json: { items: [neighbor] } });
          const body = req.postDataJSON();
          if (path.endsWith('/exchange/quote')) {
            quoted.push(body.quantity);
            return route.fulfill({ json: exchangeQuote(profile, body.quantity) });
          }
          expect(body.expected_profile_revision).toBe(String(profile.snapshot.revision));
          expect(body.expected_settings_revision).toBe('7');
          profile.snapshot.revision++;
          if (path.endsWith('/exchange')) {
            exchanged++;
            profile.snapshot.wallet.pearls -= 5;
            profile.snapshot.wallet.dailyPearlExchanged += 5;
            profile.snapshot.wallet.generalMilli =
              Number(profile.snapshot.wallet.generalMilli) + 4300000;
            return route.fulfill({ json: profile });
          }
          commands.push(body);
          if (body.type === 'adopt') {
            profile.snapshot.whale.hasCompletedNaming = true;
            profile.snapshot.whale.name = body.name;
            profile.social.open = body.open;
          }
          if (body.type === 'buy_feed') {
            profile.snapshot.wallet.gameMilli =
              Number(profile.snapshot.wallet.gameMilli) - 19000 * body.quantity;
            profile.snapshot.inventory.silver_fish += body.quantity;
          }
          if (body.type === 'use_feed') {
            profile.snapshot.inventory.silver_fish--;
            profile.snapshot.home.troughGrams = Math.min(
              profile.settings.values.trough_grams,
              profile.snapshot.home.troughGrams + profile.settings.values.feed_silver_fish_grams,
            );
          }
          if (body.type === 'send_visit')
            profile.social.away = {
              target: neighbor.id,
              label: '匿名饲养员 #bay-b',
              working: false,
              allow_hire: body.allowHire,
              started_at_ms: Date.now(),
            };
          if (body.type === 'recall_home') profile.social.away = null;
          if (body.type === 'set_open') profile.social.open = body.open;
          return route.fulfill({ json: profile });
        });
        await page.goto(USER_ORIGIN + (width === 390 ? '/whale-haven' : '/games/whale-haven'));
        await expect(page.getByLabel('开放小筑，允许互相串门')).toBeChecked();
        await expect(page.getByRole('button', { name: /确认叫/ })).toBeInViewport();
        expect(sheets).toEqual([]);
        await capture('adopt');
        await page.getByRole('button', { name: /确认叫/ }).click();
        await expect(page.getByRole('navigation', { name: '海湾功能菜单栏' })).toBeVisible();
        await expect(page.locator('.whale-rig-canvas').first()).toBeVisible();
        expect(
          sheets.every(
            (url) => url.includes('/whale-maid/') && !/sleeping|worker|waving|jumping/.test(url),
          ),
        ).toBe(true);
        const dock = page.getByRole('navigation', { name: '海湾功能菜单栏' });
        await expect(page.getByRole('button', { name: '设置', exact: true })).toBeInViewport({
          ratio: 1,
        });
        if (width === 390) {
          await page.setViewportSize({ width: 375, height: 812 });
          const actions = dock.getByRole('button');
          await expect(actions).toHaveCount(7);
          await expect(dock).toBeInViewport({ ratio: 1 });
          for (const button of await actions.all()) {
            expect(
              await button.evaluate((el) => {
                const r = el.getBoundingClientRect();
                return el.contains(
                  document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
                );
              }),
            ).toBe(true);
          }
          await page.setViewportSize({ width, height: 844 });
        }
        const sceneWallet = page.getByRole('group', { name: '资源栏' });
        await expect(sceneWallet).toContainText('游戏积分100');
        await expect(sceneWallet).toContainText('通用积分1');
        await capture('cabin');
        await dock.getByRole('button', { name: '背包' }).click();
        const servings = page.getByRole('spinbutton', { name: /购买份数/ });
        const buyFeed = page.getByRole('button', { name: '购买口粮' });
        const inventory = page.getByRole('region', { name: '物品栏' });
        const general = inventory.getByRole('button', { name: /茶泡饭/ });
        const rice = inventory.getByRole('button', { name: /白米饭/ });
        await expect(general).toContainText('20,000 积分');
        await expect(rice).toContainText('19 积分');
        await general.click();
        await servings.fill('2');
        const item = page.getByRole('region', { name: '当前道具' });
        await expect(item).toContainText('合计 40,000 积分');
        await expect(general.locator('img')).toHaveJSProperty('complete', true);
        expect(
          await general.locator('img').evaluate((icon: HTMLImageElement) => icon.naturalWidth),
        ).toBeGreaterThan(0);
        await capture('chazuke');
        await rice.click();
        await servings.fill('100');
        await expect(buyFeed).toBeDisabled();
        await expect(page.getByText('请输入 1–99 的整数。')).toBeVisible();
        await servings.fill('3');
        await expect(item).toContainText('合计 57 积分');
        await item.scrollIntoViewIfNeeded();
        const field = (await servings.boundingBox())!;
        const button = (await buyFeed.boundingBox())!;
        expect(button.height).toBeGreaterThanOrEqual(40);
        expect(button.height).toBeLessThanOrEqual(field.height + 8);
        expect(await item.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        await capture('backpack');
        await buyFeed.click();
        const buy = page.getByRole('alertdialog');
        await expect(buy).toContainText('×3');
        await expect(buy).toContainText('57');
        await buy.getByRole('button', { name: '确认', exact: true }).click();
        await expect
          .poll(() => commands.filter((c) => c.type === 'buy_feed'))
          .toMatchObject([{ quantity: 3, feedId: 'silver_fish' }]);
        await expect(page.getByRole('status')).toContainText('已购入 热腾腾大碗白米饭 ×3');
        await expect(sceneWallet).toContainText('游戏积分43');
        await expect(sceneWallet).toContainText('通用积分1');
        const fills = () => commands.filter((command) => command.type === 'use_feed');
        const fill = item.getByRole('button', { name: '盛入饭盆' });
        await fill.click();
        await expect(item).toContainText('库存 2 份');
        expect(fills()).toMatchObject([{ maxSpillGrams: 0 }]);
        await fill.click();
        const spill = page.getByRole('alertdialog', { name: '饭碗装不下整份口粮' });
        await expect(spill).toContainText('预计最多会浪费 40 克');
        await expect(spill.getByRole('button', { name: '取消' })).toBeFocused();
        await capture('refill');
        await spill.getByRole('button', { name: '取消' }).click();
        await expect(fill).toBeFocused();
        await expect(item).toContainText('库存 2 份');
        expect(fills()).toHaveLength(1);
        await page.getByRole('button', { name: '收起菜单面板' }).click();
        const bowl = page.getByRole('button', { name: /200g.*添饭/ });
        await expect(bowl).toHaveAccessibleDescription(/一键添饭/);
        await bowl.click();
        await expect(spill).toContainText('这份口粮有 200 克');
        await spill.getByRole('button', { name: '仍然添饭' }).click();
        await expect(page.getByLabel('余粮', { exact: true })).toHaveText('360g');
        expect(fills()).toMatchObject([{ maxSpillGrams: 0 }, { maxSpillGrams: 40 }]);
        await dock.getByRole('button', { name: '串门' }).click();
        await expect(page.getByText('Hidden identity')).toHaveCount(0);
        await page.getByRole('button', { name: '去串门', exact: true }).click();
        await page.getByLabel('本次允许主人雇佣帮工').check();
        await page.getByRole('button', { name: '出发', exact: true }).click();
        await expect(page.getByRole('button', { name: '召回并结算' })).toBeVisible();
        expect(commands.find((a) => a.type === 'send_visit')).toMatchObject({
          allowHire: true,
          target: 'bay-b',
        });
        await page.getByRole('button', { name: '召回并结算' }).click();
        await page.getByLabel('开放小筑，允许互相串门').click();
        await page.getByRole('button', { name: '关闭并结算' }).click();
        await expect(page.getByText('开放自己的小筑后，就能查找同样开放的邻居。')).toBeVisible();
        await page.getByRole('button', { name: '收起菜单面板' }).click();
        await dock.getByRole('button', { name: '鲸币' }).click();
        await expect(page.getByText(/最多可兑/)).toContainText('3 手');
        expect(quoted).toEqual(['0']);
        await page.getByRole('button', { name: '查看报价' }).click();
        await expect(page.getByRole('alertdialog')).toContainText('4,300');
        expect(exchanged).toBe(0);
        await capture('quote');
        await page.getByRole('button', { name: '确认兑换' }).click();
        await expect.poll(() => exchanged).toBe(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        errors.assertNone();
      },
    );
  }
}

test('a cold headpat keeps idle frames moving and plays the decoded action from frame zero', async ({
  page,
}, info) => {
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'zh');
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (
      image: CanvasImageSource,
      ...coords: number[]
    ) {
      const [x, y] = coords;
      if (
        image instanceof HTMLImageElement &&
        this.canvas.classList.contains('whale-rig-canvas') &&
        /\/(idle|waving)\.webp/.test(image.src)
      ) {
        const name = image.src.includes('/waving.') ? 'wave' : 'idle';
        const trace = this.canvas.dataset;
        const cell = String(x) + ',' + String(y);
        if (trace[name] !== cell) {
          trace[name] = cell;
          trace[name + 'Count'] = String(Number(trace[name + 'Count'] ?? '0') + 1);
          trace[name + 'First'] ??= cell;
        }
      }
      return Reflect.apply(draw, this, [image, ...coords]);
    };
  });
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.snapshot.whale.petLookEnabled = false;
  profile.snapshot.whale.petRoamEnabled = false;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) =>
    route.fulfill({ json: profile }),
  );
  let release!: () => void;
  const decoded = new Promise<void>((resolve) => {
    release = resolve;
  });
  const isWave = (url: URL) => url.pathname.endsWith('/i2v/waving.webp');
  await page.route(isWave, async (route) => {
    await decoded;
    await route.continue();
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const canvas = page.locator('canvas.whale-rig-canvas').first();
  await expect(canvas).toBeVisible();
  const requested = page.waitForRequest((request) => isWave(new URL(request.url())));
  await page.getByRole('button', { name: /摸摸头（/ }).click();
  await requested;
  const before = Number(await canvas.getAttribute('data-idle-count'));
  // A single loop is 4.45 s. A delayed decode must not consume its lifetime.
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-idle-count')), { timeout: 8000 })
    .toBeGreaterThan(before + 106);
  release();
  await expect(canvas).toHaveAttribute('data-wave-first', '0,0');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-wave-count')))
    .toBeGreaterThan(4);
  const evidence = process.env.NONBIRI_VISUAL_DIR;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await canvas.screenshot({ path: join(evidence, 'headpat-cold-decoded.png') });
  }
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-wave-count')), { timeout: 8000 })
    .toBeGreaterThan(85);
  await info.attach('decoded-visual-frames', {
    body: String(await canvas.getAttribute('data-wave-count')),
    contentType: 'text/plain',
  });
});

test('menu position takes effect in place and routine interactions reply in the cabin', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  let failChat = false;
  let releaseHead: (() => void) | undefined;
  const heldHead = new Promise<void>((resolve) => {
    releaseHead = resolve;
  });
  profile.settings.values.affection_per_level = 250;
  profile.snapshot.whale.affection = 120;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: profile });
    const { type } = route.request().postDataJSON();
    if (type === 'interact') await heldHead;
    if (type === 'buy_feed')
      return route.fulfill({
        status: 409,
        json: { error: { code: 'insufficient_balance', message: '游戏积分和通用积分合计不足。' } },
      });
    if (type === 'chat' && failChat)
      return route.fulfill({
        status: 409,
        json: { error: { code: 'conflict', message: '小鲸正在串门，先召回她吧。' } },
      });
    profile.snapshot.revision++;
    if (
      (type === 'chat' || type === 'interact') &&
      profile.snapshot.interactionAffectionRemaining > 0
    ) {
      profile.snapshot.interactionAffectionRemaining--;
      profile.snapshot.whale.affection += type === 'chat' ? 2 : 3;
    }
    profile.snapshot.whale.tempEmotion = {
      expression: 'cheerful',
      line: type === 'chat' ? '听我讲个海湾冷笑话！' : '摸摸头，好开心！',
      expiresAt: Date.now() + 30000,
    };
    return route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const panel = page.getByRole('complementary', { name: '背包与投喂' });
  const servings = panel.getByRole('spinbutton', { name: /购买份数/ });
  await button('设置').click();
  await button('将菜单移到底部').click();
  await expect(panel.getByRole('heading', { name: '背包与投喂' })).toBeFocused();
  const bottom = (await panel.boundingBox())!;
  await servings.fill('7');
  await button('将菜单移到右侧').click();
  await expect.poll(async () => (await panel.boundingBox())!.x).toBeGreaterThan(bottom.x + 80);
  await expect(servings).toHaveValue('7');
  await button('设置').click();
  await button('将菜单移到底部').click();
  await expect(servings).toHaveValue('7');
  await button('购买口粮').click();
  const order = page.getByRole('alertdialog');
  await order.getByRole('button', { name: '确认', exact: true }).click();
  await expect(order.getByRole('alert')).toHaveText(
    '可用的游戏积分和通用积分合计不足，请减少购买份数或补充积分。',
  );
  await order.getByRole('button', { name: '取消', exact: true }).click();
  await expect(servings).toHaveValue('7');
  await page.keyboard.press('Escape');
  await expect(button('背包')).toBeFocused();
  await page.reload();
  await button('背包').click();
  await expect(button('将菜单移到右侧')).toBeVisible();
  await button('收起菜单面板').click();
  const chat = button('唠嗑/冷笑话');
  await chat.click();
  await expect(page.getByRole('button', { name: /听我讲个海湾冷笑话/ })).toBeVisible();
  await expect(button('关闭提示')).toHaveCount(0);
  const waving = page.waitForRequest((request) => /waving.*\.webp/.test(request.url()));
  await page.getByRole('button', { name: /摸摸头（/ }).click();
  await waving;
  await expect(page.getByRole('button', { name: /摸摸头，好开心/ })).toHaveCount(0);
  releaseHead?.();
  await expect(page.getByRole('button', { name: /摸摸头，好开心/ })).toBeVisible();
  await expect(button('关闭提示')).toHaveCount(0);
  failChat = true;
  await chat.click();
  await expect(page.getByRole('alert')).toHaveText(/先召回/);
  failChat = false;
  await chat.click();
  await expect(page.getByRole('button', { name: /听我讲个海湾冷笑话/ })).toBeVisible();
  await expect(page.getByText('今天的 3 次羁绊奖励都领啦。想再摸摸头？当然可以。')).toBeVisible();
  await button('关闭提示').click();
  await page.getByRole('button', { name: /摸摸头（/ }).click();
  await expect(page.getByRole('button', { name: /摸摸头，好开心/ })).toBeVisible();
  await expect(button('关闭提示')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const status = page.getByTitle('点击展开鲸鱼娘详细状态、改名与试衣间快捷入口');
  await status.click();
  await expect(
    page.getByText('今日免费互动的羁绊经验已领完，明天恢复。仍可继续互动。'),
  ).toBeVisible();
  await expect(page.getByText('127 / 250')).toBeVisible();
  const meter = page.locator('.stat-meter__bar').filter({ has: page.locator('[style*="50.8%"]') });
  await expect(meter).toBeVisible();
  await status.click();
  await button('设置').click();
  await expect(page.getByRole('group', { name: '小屋设置' })).toBeVisible();
  await expect(page.getByRole('button', { name: /将菜单移/ })).toHaveCount(0);
});

test('hall only advertises an open Whale Haven and loads motion after arrival', async ({
  page,
}) => {
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.route(USER_ORIGIN + '/api/games', (route) =>
    route.fulfill({ json: gamesSnapshotWire() }),
  );
  let enabled = false;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/availability', (route) =>
    route.fulfill({ json: { enabled, exchange_enabled: enabled } }),
  );
  const art: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/assets/whale-haven')) art.push(req.url());
  });
  await page.goto(USER_ORIGIN + '/games');
  await expect(page.locator('.game-center-card').first()).toBeVisible();
  await expect(page.locator('a[href="/games/whale-haven"]')).toHaveCount(0);
  expect(art).toEqual([]);
  enabled = true;
  await page.reload();
  await expect(page.locator('a[href="/games/whale-haven"]')).toBeVisible();
  expect(art.some((url) => url.includes('/pet/') || url.includes('/rig/'))).toBe(false);
});

test('entering Haven starts at the top and Back follows the available game without taking focus away', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 741 });
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.route(USER_ORIGIN + '/api/games', (route) =>
    route.fulfill({ json: gamesSnapshotWire() }),
  );
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/profile', (route) =>
    route.fulfill({ json: profile }),
  );
  let blocked: Promise<void> | undefined;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/availability', async (route) => {
    await blocked;
    await route.fulfill({ json: { enabled: true, exchange_enabled: true } });
  });
  await page.goto(USER_ORIGIN + '/games');
  const haven = page.locator('a.game-center-card[href="/games/whale-haven"]');
  const next = page.locator('#game-privacy').getByRole('switch');
  const indicator = page.locator('#game-privacy .nb-toggle__indicator');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
    document.documentElement.style.zoom = '2';
  });
  await haven.focus();
  await haven.evaluate((card) => card.scrollIntoView({ block: 'center' }));
  await expect(haven).toBeInViewport();
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await page.keyboard.press('Enter');
  await expect(page.locator('#whale-status')).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  const previous = page.locator('a.game-center-card[href="/games/lake-notes"]');
  for (const target of ['haven', 'previous', 'switch']) {
    let release!: () => void;
    blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let top = 0;
    try {
      await page.goBack();
      await expect(next).toBeVisible();
      await expect(haven).toHaveCount(0);
      if (target === 'previous') {
        await next.focus();
        await page.keyboard.press('Shift+Tab');
        await expect(previous).toBeFocused();
        // Keep both the bottom of the previous card and the rankings in view.
        await previous.evaluate((el) => {
          window.scrollBy({ top: el.getBoundingClientRect().bottom - 205, behavior: 'instant' });
        });
        await expect(previous).toBeInViewport();
        top = await previous.evaluate((el) => el.getBoundingClientRect().top);
      } else if (target === 'switch') {
        await next.focus();
        await indicator.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await expect(indicator).toBeInViewport({ ratio: 1 });
        top = await indicator.evaluate((el) => el.getBoundingClientRect().top);
      }
    } finally {
      release();
    }
    await expect(haven).toBeVisible();
    await expect(page.locator('.game-center[data-restoring]')).toHaveCount(0);
    if (target === 'haven') {
      await expect(haven).toBeFocused();
      await expect(haven).toBeInViewport();
      await page.keyboard.press('Tab');
      await expect(next).toBeFocused();
    } else {
      const mark = target === 'switch' ? indicator : previous;
      await expect(target === 'switch' ? next : previous).toBeFocused();
      await expect(mark).toBeInViewport();
      const after = await mark.evaluate((el) => el.getBoundingClientRect().top);
      expect(Math.abs(after - top)).toBeLessThanOrEqual(2);
    }
    if (target !== 'switch') {
      await page.goForward();
      await expect(page.locator('#whale-status')).toBeVisible();
    }
  }
});

test('user station serves decodable whale artwork and admin build omits the pack', async ({
  page,
  request,
}) => {
  const art = USER_ORIGIN + '/assets/whale-haven/';
  const portrait = await page.goto(art + 'sprites/whale-calm.webp');
  expect(portrait?.status()).toBe(200);
  expect(portrait?.headers()['content-type']).toBe('image/webp');
  await expect
    .poll(() => page.evaluate(() => document.images[0]?.naturalWidth ?? 0))
    .toBeGreaterThan(0);

  for (const path of ['backgrounds/cabin-mobile.webp', 'pet/whale-maid/i2v/idle.webp']) {
    const response = await request.head(art + path);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toBe('image/webp');
  }
  const adminAssets = await readdir(new URL('../../dist/admin/assets/', import.meta.url));
  expect(adminAssets).not.toContain('whale-haven');
});

test('Haven panels keep the active food, price and amount in view at double zoom', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  const writes: string[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) => {
    if (route.request().method() !== 'GET') writes.push(route.request().method());
    return route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const dock = page.getByRole('navigation', { name: 'Haven navigation' });
  const panel = page.locator('#game-control-deck');
  const body = panel.locator('.deck-body');
  for (const [width, height, font] of [
    [568, 320, 16],
    [320, 844, 24],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(async (size) => {
      document.documentElement.style.fontSize = size + 'px';
      document.documentElement.style.zoom = '2';
      await document.fonts.ready;
    }, font);
    await dock.getByRole('button', { name: 'Whale', exact: true }).click();
    await expect
      .poll(() => body.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    const bag = dock.getByRole('button', { name: 'Bag', exact: true });
    await bag.click();
    await expect(panel.getByRole('heading', { name: 'Inventory and feeding' })).toBeFocused();
    await expect
      .poll(() => body.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await panel.getByRole('button', { name: 'Close panel' }).focus();
    const rice = body.getByRole('button', { name: /^Rice\b/ }).first();
    const tea = body.getByRole('button', { name: /Ochazuke/ }).first();
    for (const [key, target] of [
      ['Tab', rice],
      ['Tab', tea],
      ['Shift+Tab', rice],
    ] as const) {
      await page.keyboard.press(key);
      await expect(target).toBeFocused();
      await expect
        .poll(() =>
          target.evaluate((el) => {
            const bounds = el.getBoundingClientRect();
            const x = bounds.left + bounds.width / 2;
            return [bounds.top + 6, bounds.bottom - 6].every((y) =>
              el.contains(document.elementFromPoint(x, y)),
            );
          }),
        )
        .toBe(true);
    }
    await page.keyboard.press('Enter');
    const quantity = body.getByRole('spinbutton');
    await quantity.fill('12');
    await expect(quantity).toHaveValue('12');
    await expect
      .poll(() =>
        quantity.evaluate((el) => {
          const input = el.getBoundingClientRect();
          const clip = el.closest('.deck-body')!.getBoundingClientRect();
          return (
            input.left >= clip.left &&
            input.right <= clip.right &&
            input.top >= clip.top &&
            input.bottom <= clip.bottom
          );
        }),
      )
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect(bag).toBeFocused();
  }
  expect(writes).toEqual([]);
});

test('all Haven actions and full lot amounts fit the panel with enlarged text', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.snapshot.wallet.pearls = 15;
  const quantities: string[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/profile')) return route.fulfill({ json: profile });
    expect(path).toMatch(/\/exchange\/quote$/);
    const n = route.request().postDataJSON().quantity;
    quantities.push(n);
    return route.fulfill({ json: exchangeQuote(profile, n) });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const dock = page.getByRole('navigation', { name: 'Haven navigation' });
  await expect(dock.getByRole('button')).toHaveCount(7);
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = '32px';
    await document.fonts.ready;
  });
  const panel = page.locator('#game-control-deck');
  for (const [width, height] of [
    [320, 812],
    [1133, 650],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() =>
        dock.evaluate((node) => {
          const bounds = node.getBoundingClientRect();
          const stage = node.closest('.ocean-frame')!.getBoundingClientRect();
          return (
            bounds.left >= stage.left &&
            bounds.right <= stage.right &&
            node.scrollWidth <= node.clientWidth + 1 &&
            [...node.querySelectorAll('button')].every((button) => {
              const rect = button.getBoundingClientRect();
              const label = button.querySelector('.dock-item__label')!.getBoundingClientRect();
              return (
                rect.width >= 36 &&
                rect.height >= 40 &&
                label.left >= rect.left - 1 &&
                label.right <= rect.right + 1 &&
                rect.left >= bounds.left - 1 &&
                rect.right <= bounds.right + 1
              );
            })
          );
        }),
      )
      .toBe(true);
    for (const name of ['Whale', 'Visits', 'Bag', 'Activity', 'Coins']) {
      await dock.getByRole('button', { name, exact: true }).click();
      await expect(panel.getByRole('button', { name: 'Close panel' })).toBeInViewport();
      await expect
        .poll(() =>
          panel.evaluate((node) => {
            const deck = node.querySelector('.deck-body')!;
            const menu = document.querySelector('.floating-dock')!;
            return (
              deck.clientHeight > 120 &&
              deck.scrollWidth <= deck.clientWidth + 1 &&
              node.getBoundingClientRect().bottom <= menu.getBoundingClientRect().top
            );
          }),
        )
        .toBe(true);
    }
    await panel.getByRole('button', { name: 'Review quote' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('4,300 general credits');
    expect(
      await dialog
        .locator('.nb-dialog__scroll')
        .evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'Close panel' }).click();
    await expect(panel).toHaveCount(0);
  }
  expect(quantities.filter((n) => n !== '0')).toEqual(['1', '1']);
});

test('changing lots cancels an earlier Whale Haven quote without exchanging', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.snapshot.wallet.pearls = 15;
  const quoted: string[] = [];
  const writes: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/profile')) return route.fulfill({ json: profile });
    if (!path.endsWith('/exchange/quote')) {
      writes.push(path);
      return route.fulfill({ status: 405 });
    }
    const n = route.request().postDataJSON().quantity;
    quoted.push(n);
    if (n === '2') await gate;
    return route.fulfill({ json: exchangeQuote(profile, n) });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  await page
    .getByRole('navigation', { name: 'Haven navigation' })
    .getByRole('button', { name: 'Coins' })
    .click();
  const lots = page.getByRole('textbox', { name: 'Lots to exchange' });
  const preview = page.getByRole('button', { name: 'Review quote' });
  const dialog = page.getByRole('alertdialog');
  await expect(preview).toBeEnabled();
  try {
    await lots.fill('2');
    await preview.click();
    await expect.poll(() => quoted).toEqual(['0', '2']);
    const reading = page.getByRole('button', { name: 'Getting quote…' });
    await expect(reading).toBeFocused();
    await expect(reading).toBeDisabled();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    expect(quoted).toEqual(['0', '2']);
    await lots.fill('3');
    await expect(preview).toBeEnabled();
    await preview.click();
    await expect(dialog).toContainText('Spend 15 whale coins to exchange 3 lots.');
  } finally {
    release();
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(lots).toHaveValue('3');
  await expect(preview).toBeFocused();
  await lots.fill('1');
  await lots.press('Enter');
  await expect(dialog).toContainText('Spend 5 whale coins to exchange 1 lot.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(lots).toBeFocused();
  expect(quoted).toEqual(['0', '2', '3', '1']);
  expect(writes).toEqual([]);
});

test('an English keeper can see the blocked exchange and keep the pending wage separate', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  Object.assign(profile.snapshot.wallet, {
    generalMilli: '299999999',
    pendingSocialPearls: 2,
    pendingConchShards: 3,
    wageProgress: 0.4,
  });
  const requests: string[] = [];
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/profile')) return route.fulfill({ json: profile });
    expect(path).toMatch(/\/exchange\/quote$/);
    requests.push(route.request().postDataJSON().quantity);
    return route.fulfill({
      json: {
        quantity: '0',
        max_lots: '0',
        settings_revision: '7',
        profile_revision: '1',
        source_pearls: '0',
        gross_general_milli: '0',
        platform_milli: '0',
        welfare_milli: '0',
        thursday_milli: '0',
        net_general_milli: '0',
        general_wallet_cap_milli: '300000000',
        daily_source_remaining: '75',
        wallet_cap_blocked: true,
      },
    });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const coins = page
    .getByRole('navigation', { name: 'Haven navigation' })
    .getByRole('button', { name: 'Coins' });
  await expect(coins).toBeVisible();
  await expect(coins.locator('.dock-item__dot')).toHaveCount(0);
  await coins.click();
  await expect(page.getByText('Available now', { exact: false })).toContainText('0 lots');
  await expect(page.getByText('Remaining today', { exact: false })).toContainText('75 whale coins');
  await expect(page.getByText('One lot would take', { exact: false })).toBeVisible();
  await expect(page.getByText('Progress toward next wage coin', { exact: false })).toContainText(
    '40%',
  );
  await expect(page.getByRole('button', { name: 'Review quote' })).toBeDisabled();
  expect(requests).toEqual(['0']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the bag fits the full price and breaks large serving counts at thousands', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.snapshot.inventory.chazuke = 1_234_567;
  profile.settings.values.feed_chazuke_price_milli = 999_999_999;
  profile.snapshot.home.ownedDecor = ['jelly_lamp', 'shell_cabinet'];
  await page.addInitScript(() => {
    Reflect.deleteProperty(Intl, 'Segmenter');
  });
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) =>
    route.fulfill({ json: profile }),
  );
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  await page.getByRole('button', { name: 'Bag', exact: true }).click();
  const slot = page.getByRole('button', {
    name: 'Ochazuke 999,999.999 credits ×1,234,567',
    exact: true,
  });
  await slot.click();
  await expect(slot).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  for (const width of [393, 280]) {
    if (width === 280) {
      await page.setViewportSize({ width, height: 744 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
        document.documentElement.style.zoom = '2';
      });
    }
    const overflow = await slot.evaluate((el) =>
      [el, ...el.children].map((child) => child.scrollWidth - child.clientWidth),
    );
    expect(Math.max(...overflow)).toBeLessThanOrEqual(1);
    await expectWholeWords(
      page.locator('.backpack-slot__label'),
      '水母|夜灯|橡木|矮柜|Ocha|zuke|盖饭',
    );
    await expect(slot).toContainText('999,999.999 credits');
    await expect(slot).toContainText('×1,234,567');
    await expect(page.locator('.backpack-head')).toContainText('1,234,567 feed servings');
    for (const [selector, parts] of [
      ['.backpack-slot__price', ['999,', '999.999', 'credits']],
      ['.backpack-slot__count', ['×1,', '234,', '567']],
    ] as const) {
      const rows = await slot.locator(selector).evaluate((el) => {
        const it = document.createNodeIterator(el, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const lines = new Map<number, string>();
        for (let n = it.nextNode(); n; n = it.nextNode()) {
          const content = n.textContent ?? '';
          for (let offset = 0; offset < content.length; offset++) {
            if (!content[offset].trim()) continue;
            range.setStart(n, offset);
            range.setEnd(n, offset + 1);
            const y = Math.round(range.getBoundingClientRect().top);
            lines.set(y, (lines.get(y) ?? '') + content[offset]);
          }
        }
        return [...lines.values()];
      });
      for (const part of parts)
        expect(
          rows.some((row) => row.includes(part)),
          JSON.stringify(rows),
        ).toBe(true);
    }
  }
  await expect(page.getByRole('region', { name: 'Selected item' })).toContainText(
    'In stock: 1,234,567',
  );
});

test('phone checkout keeps each price and its unit together in the bag and review', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  profile.snapshot.inventory.chazuke = 1_234_567;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) =>
    route.fulfill({ json: profile }),
  );
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  await page.getByRole('button', { name: '背包', exact: true }).click();
  await page.getByRole('button', { name: /茶泡饭/ }).click();
  const item = page.getByRole('region', { name: '当前道具' });
  await item.getByRole('spinbutton').fill('6');
  await expect(item).toContainText('还差 119,899 积分');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const checkPrices = async (area: Locator, count: number) => {
    const prices = area.locator('.nb-amount');
    await expect(prices).toHaveCount(count);
    expect(
      await prices.evaluateAll((elements) =>
        elements
          .filter((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const lines = [...range.getClientRects()].filter((r) => r.width > 0);
            return lines.some((r) => Math.abs(r.top - lines[0].top) > r.height / 2);
          })
          .map((el) => el.textContent),
      ),
    ).toEqual([]);
  };
  for (const width of [393, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await checkPrices(item, 6);
    await item.getByRole('button', { name: '购买口粮' }).click();
    const review = page.getByRole('alertdialog');
    await expect(review).toContainText('100 游戏积分 + 1 通用积分');
    await checkPrices(review, 4);
    await review.getByRole('button', { name: '取消', exact: true }).click();
    await expect(item.getByRole('spinbutton')).toHaveValue('6');
  }
  const wallet = item.locator('.backpack-wallets');
  await expect(wallet).toContainText('·', { useInnerText: true });
  await page.setViewportSize({ width: 280, height: 744 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
    document.documentElement.style.zoom = '2';
  });
  await expect(wallet).not.toContainText('·', { useInnerText: true });
  await expect(wallet.locator('.nb-amount')).toHaveText(['100 游戏积分', '1 通用积分']);
  await expect(item).toContainText('库存 1,234,567 份');
  const servings = item.getByRole('spinbutton', { name: /购买份数/ });
  await servings.fill('0');
  await expect(servings).toHaveAccessibleDescription('请输入 1–99 的整数。');
  await expect(item.getByRole('button', { name: '购买口粮' })).toBeDisabled();
  expect(await item.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('English mobile checkout keeps the split, quantity and localized shortage after a lost response', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  Object.assign(profile.snapshot.wallet, { gameMilli: '625000', generalMilli: '19375000' });
  profile.settings.values.feed_chazuke_grams = 240;
  let purchaseKey: string | undefined;
  let requests = 0;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: profile });
    const command = req.postDataJSON();
    expect(command.feedId).toBe('chazuke');
    if (command.quantity === 2)
      return route.fulfill({
        status: 409,
        json: { error: { code: 'insufficient_balance', message: '积分不足。' } },
      });
    expect(command.quantity).toBe(1);
    requests++;
    if (purchaseKey) {
      expect(req.headers()['idempotency-key']).toBe(purchaseKey);
      return route.fulfill({ json: profile });
    }
    purchaseKey = req.headers()['idempotency-key'];
    expect(purchaseKey).toBeTruthy();
    profile.snapshot.revision++;
    Object.assign(profile.snapshot.wallet, { gameMilli: '0', generalMilli: '0' });
    profile.snapshot.inventory.chazuke = 1;
    return route.abort('connectionreset');
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const hud = page.getByRole('group', { name: 'Wallet and supplies' });
  await expect(hud).toContainText('Game credits625');
  await expect(hud).toContainText('General credits19,375');
  const evidence = process.env.NONBIRI_VISUAL_DIR;
  if (evidence) await page.screenshot({ path: join(evidence, 'english-390-wallets.png') });
  await hud.getByRole('button', { name: 'Open inventory and buy feed' }).click();
  await page.getByRole('button', { name: /Ochazuke/ }).click();
  const item = page.getByRole('region', { name: 'Selected item' });
  await expect(item).toContainText('Savory dashi tea over hot rice.');
  await expect(item).not.toContainText('180g');
  const servings = item.getByRole('spinbutton');
  await servings.fill('2');
  await expect(item).toContainText('Short by 20,000 credits');
  await item.getByRole('button', { name: 'Buy feed' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog.getByRole('alert')).toContainText(
    'Your available game and general credits do not cover this purchase.',
  );
  if (evidence) await page.screenshot({ path: join(evidence, 'english-390-shortfall.png') });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(servings).toHaveValue('2');
  await servings.fill('1');
  await item.getByRole('button', { name: 'Buy feed' }).click();
  await expect(dialog).toContainText('Total 20,000 credits');
  await expect(dialog).toContainText('625 game credits + 19,375 general credits');
  if (evidence) await page.screenshot({ path: join(evidence, 'english-390-confirm.png') });
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toHaveCount(0);
  expect(requests).toBe(2);
  await expect(item).toContainText('In stock: 1');
  await expect(item.locator('.backpack-wallets')).toContainText(
    '0 game credits · 0 general credits',
  );
  await expect(hud).toContainText('Game credits0');
  await expect(hud).toContainText('General credits0');
  await expect(page.locator('.game-wallets dd')).toHaveText(['0', '0']);
});

test('check an interrupted exchange without submitting it again or stacking dialogs', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  let writes = 0;
  let checks = 0;
  let key: string | undefined;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/profile')) return route.fulfill({ json: profile });
    const body = req.postDataJSON();
    if (path.endsWith('/exchange/quote'))
      return route.fulfill({ json: exchangeQuote(profile, body.quantity) });
    expect(body).toEqual({
      quantity: '1',
      expected_profile_revision: '1',
      expected_settings_revision: '7',
    });
    key ??= req.headers()['idempotency-key'];
    expect(key).toBeTruthy();
    expect(req.headers()['idempotency-key']).toBe(key);
    if (path.endsWith('/exchange/receipt')) {
      checks++;
      if (checks < 3) return route.abort('failed');
      return route.fulfill({ json: { receipt: profile } });
    }
    expect(path).toMatch(/\/exchange$/);
    if (++writes === 1) {
      profile.snapshot.revision++;
      Object.assign(profile.snapshot.wallet, {
        pearls: 10,
        generalMilli: '4301000',
        dailyPearlExchanged: 5,
      });
    }
    return route.abort('failed');
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('鲸币');
  await click('查看报价');
  await click('确认兑换');
  const order = page.getByRole('alertdialog');
  await expect(order).toHaveAccessibleName('还没收到操作结果');
  await expect(page.locator('[role=alertdialog]:visible')).toHaveCount(1);
  await expect(order).toContainText('预计到账 4,300 通用积分');
  await click('只查结果');
  await expect(order).toContainText('已查 2 次');
  await click('只查结果');
  await expect(order).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('兑换成功');
  await expect(page.locator('.game-wallets dd')).toHaveText(['100', '4,301']);
  expect(writes).toBe(2);
  expect(checks).toBe(3);
});

test('retry an undelivered purchase under the original key and review without a new order', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1133, height: 650 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  let writes = 0;
  let key: string | undefined;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/profile')) return route.fulfill({ json: profile });
    expect(req.postDataJSON()).toMatchObject({
      type: 'buy_feed',
      quantity: 1,
      feedId: 'silver_fish',
      expected_profile_revision: writes < 3 ? '1' : '2',
    });
    if (writes === 0) key = req.headers()['idempotency-key'];
    if (writes < 3) expect(req.headers()['idempotency-key']).toBe(key);
    else expect(req.headers()['idempotency-key']).not.toBe(key);
    if (path.endsWith('/actions/receipt')) return route.fulfill({ json: { receipt: null } });
    expect(path).toMatch(/\/actions$/);
    if (++writes !== 3) return route.abort('failed');
    profile.snapshot.revision++;
    profile.snapshot.wallet.gameMilli = 81000;
    profile.snapshot.inventory.silver_fish = 1;
    return route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Bag');
  const order = page.getByRole('alertdialog');
  const submit = async () => {
    await click('Buy feed');
    await click('Confirm');
    await expect(order).toHaveAccessibleName('No confirmation yet');
    await expect(order).toContainText('19 game credits');
    await expect(order).toContainText('No receipt yet');
  };
  await submit();
  await click('Retry original action');
  await expect(order).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Selected item' })).toContainText('In stock: 1');
  await submit();
  await click('View progress');
  await expect(order).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('may have gone through');
  expect(writes).toBe(5);
});

test('a refused order can refresh and reprice the same quantity without submitting it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const profile = initial();
  profile.snapshot.whale.hasCompletedNaming = true;
  let offline = false;
  let purchases = 0;
  await page.route(USER_ORIGIN + '/api/games/whale-haven/**', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      if (offline) return route.abort('failed');
      return route.fulfill({ json: profile });
    }
    const input = req.postDataJSON();
    expect(input).toMatchObject({ type: 'buy_feed', feedId: 'silver_fish', quantity: 2 });
    expect(input.expected_settings_revision).toBe(profile.settings_revision);
    if (++purchases === 1) {
      offline = true;
      profile.settings_revision = '8';
      profile.settings.values.feed_silver_fish_price_milli = 21000;
      return route.fulfill({
        status: 409,
        json: { error: { code: 'conflict', message: '小筑价格已有调整。' } },
      });
    }
    profile.snapshot.revision++;
    profile.snapshot.inventory.silver_fish = 2;
    profile.snapshot.wallet.gameMilli = 58000;
    return route.fulfill({ json: profile });
  });
  await page.goto(USER_ORIGIN + '/games/whale-haven');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('背包').click();
  const qty = page.getByRole('spinbutton', { name: /购买份数/ });
  await qty.fill('2');
  await button('购买口粮').click();
  const order = page.getByRole('alertdialog');
  await expect(order).toContainText('合计 38 积分');
  await button('确认').click();
  await expect(order).toContainText('旧进度');
  offline = false;
  await button('刷新进度').click();
  await expect(order).toContainText('小筑规则已更新');
  await expect(order).toContainText('原合计 38 积分');
  await expect(order).toContainText('合计 42 积分');
  await button('重新核对').click();
  await expect(order).not.toContainText('原合计');
  await expect(order).toContainText('合计 42 积分');
  expect(purchases).toBe(1);
  await button('确认').click();
  await expect(order).toHaveCount(0);
  await expect(qty).toHaveValue('2');
  await expect(page.getByRole('status')).toContainText('已购入 热腾腾大碗白米饭 ×2');
  expect(purchases).toBe(2);
});
