import { expect, test } from './test';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import wire from '../../src/user/games/likes/testdata/authority.json' with { type: 'json' };
import { catalogWire } from '../../src/user/games/likes/testCatalog';
import timings from '../../src/user/games/likes/testdata/timelines.json' with { type: 'json' };
import { biddingHomeWire } from '../../src/user/games/bidding/testFixtures';
import { blackjackWire } from '../../src/user/games/blackjack/testFixtures';

test('nine-seat blackjack presents the other eight players as two complete desktop rows', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.route('**/api/games**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/games') return route.fulfill({ json: gamesSnapshotWire() });
    if (path === '/api/games/blackjack/state')
      return route.fulfill({ json: blackjackWire('decision', 8) });
    return route.fallback();
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`${USER_ORIGIN}/games/blackjack`);
  await expect(page.getByRole('region', { name: 'Your hands' })).toBeVisible();
  await expect(page.locator('.bj-seats > .bj-seat')).toHaveCount(8);
  expect((await page.locator('.bj-dealer').boundingBox())!.y).toBeCloseTo(
    (await page.locator('.bj-mine').boundingBox())!.y,
    0,
  );
  const boxes = await page.locator('.bj-seats > .bj-seat').evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y };
    }),
  );
  expect(new Set(boxes.map((box) => Math.round(box.y))).size).toBe(2);
  for (let i = 0; i < 4; i++) {
    expect(boxes[i].y).toBeCloseTo(boxes[0].y, 0);
    expect(boxes[i + 4].y).toBeCloseTo(boxes[4].y, 0);
    expect(boxes[i].x).toBeCloseTo(boxes[i + 4].x, 0);
  }
  await page.locator('.bj-seats').scrollIntoViewIfNeeded();
  await page.screenshot({ path: '../tmp/blackjack-nine-desktop.png', fullPage: true });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.bj-seats > .bj-seat')).toHaveCount(8);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  errors.assertNone();
});

test('desktop battle uses both screen halves while narrow screens retain compact art', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const catalog = catalogWire();
  const start = 1_800_000_000;
  const summary = {
    ...wire.rounds[0].summary,
    timeline: timings.rounds[0].timeline.map((step) => ({
      ...step,
      duration_ms: step.duration_ms * 4,
    })),
  };
  const state = {
    server_now: start + 15,
    queue: null,
    latest_result: null,
    current: {
      id: 'lik_AAAAAAAAAAAAAAAAAAAAAA',
      game: 'likes',
      mode: 'quick',
      rules_version: 1,
      content_hash: catalog.modes.quick.content_hash,
      revision: '2',
      phase_seq: '2',
      phase: 'settlement',
      round: 1,
      deadline: start + 36,
      server_now: start + 15,
      you: 0,
      locked: [true, true],
      ticket: '1',
      rake_bp: { platform: 0, welfare: 0, thursday: 0 },
      own_payment: { general: '1', game: '0' },
      profiles: [{ kind: 'anonymous' }, { kind: 'anonymous' }],
      view: wire.rounds[0].after,
      resolution: { round: 1, started_at: start, ends_at: start + 36, summary },
      round_start: null,
    },
  };
  await page.route('**/api/games**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/games') return route.fulfill({ json: gamesSnapshotWire() });
    if (path === '/api/games/likes/catalog') return route.fulfill({ json: catalog });
    if (path === '/api/games/likes/state') return route.fulfill({ json: state });
    return route.fallback();
  });
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto(`${USER_ORIGIN}/games/likes`);
  await expect(page.locator('.likes-cast')).toHaveCount(2);
  await expect(page.locator('.likes-cast img').first()).toBeVisible();
  for (const width of [2560, 1440, 1024]) {
    await page.setViewportSize({ width, height: 1000 });
    const game = await page.locator('.likes-game').boundingBox();
    const cast = await page.locator('.likes-cast').first().boundingBox();
    expect(game!.width).toBeGreaterThan(width - 100);
    expect(cast!.width).toBeGreaterThan(width * 0.35);
    expect(cast!.height).toBeGreaterThan(120);
    expect(cast!.height).toBeLessThan(300);
    await expect(page.locator('.likes-compact-scores')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.locator('.likes-arena').scrollIntoViewIfNeeded();
  await page.screenshot({ path: '../tmp/battle-desktop.png' });
  for (const height of [768, 900]) {
    await page.setViewportSize({ width: 1366, height });
    const character = page.locator('.likes-character').first();
    const before = (await character.boundingBox())!.height;
    await page
      .locator('.likes-arena')
      .evaluate((node) => node.setAttribute('data-presenting', 'false'));
    expect((await character.boundingBox())!.height).toBeCloseTo(before, 0);
    await page
      .locator('.likes-arena')
      .evaluate((node) => node.setAttribute('data-presenting', 'true'));
    await page.locator('.likes-arena').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `../tmp/battle-${height}.png` });
  }
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect((await page.locator('.likes-cast').first().boundingBox())!.height).toBeLessThan(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await page.setViewportSize({ width: 768, height: 970 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  const cards = page.locator('.likes-player--casting');
  await expect(cards).toHaveCount(2);
  for (const card of await cards.all()) {
    const [art, label, title, passive] = await Promise.all([
      card.locator('.likes-cast').boundingBox(),
      card.locator('.likes-character-label').boundingBox(),
      card.locator('.likes-cast > strong').boundingBox(),
      card.locator('.likes-passives > summary').boundingBox(),
    ]);
    expect(art!.y + art!.height).toBeLessThanOrEqual(label!.y + 1);
    expect(title!.y + title!.height).toBeLessThanOrEqual(label!.y + 1);
    expect(label!.y + label!.height).toBeLessThanOrEqual(passive!.y + 1);
  }
  await page.evaluate(() => {
    document.documentElement.style.removeProperty('zoom');
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(
    await page
      .locator('.likes-cast')
      .first()
      .evaluate((node) => getComputedStyle(node).animationName),
  ).toBe('none');
  errors.assertNone();
});

test('bidding keeps thirteen hand positions and reward decks usable at every width', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const home = biddingHomeWire();
  home.current.you = 1;
  home.current.round = 2;
  home.current.view.played = [[1], [2]];
  home.current.view.hand_remaining = [
    home.current.view.hand_remaining[0].filter((rank) => rank !== 1),
    home.current.view.hand_remaining[1].filter((rank) => rank !== 2),
  ];
  home.current.view.rewards.push(
    { round: 2, side: 0, rank: 4, multiplier: 1, status: 'pool', owner: null },
    { round: 2, side: 1, rank: 9, multiplier: 1, status: 'pool', owner: null },
  );
  await page.route('**/api/games**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/games') return route.fulfill({ json: gamesSnapshotWire() });
    if (path === '/api/games/bidding/state') return route.fulfill({ json: home });
    return route.fallback();
  });
  await page.goto(`${USER_ORIGIN}/games/bidding`);
  await expect(page.locator('.bid-hand')).toHaveCount(2);
  await expect(page.locator('.bid-decision .bid-card')).toHaveCount(13);
  await expect(page.locator('.bid-public .bid-card')).toHaveCount(13);
  await expect(page.getByRole('button', { name: 'Bid Spades 2 (2)', exact: true })).toBeDisabled();
  await expect(page.locator('.bid-public .is-played')).toHaveCount(1);
  for (const width of [1920, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const side of ['is-you', 'is-opponent']) {
      const deck = page.locator(`.bid-reward-deck.${side}`);
      await deck.locator('summary').click();
      const popup = await deck.locator('[role=dialog]').boundingBox();
      expect(popup!.x).toBeGreaterThanOrEqual(0);
      expect(popup!.x + popup!.width).toBeLessThanOrEqual(width);
      await deck.locator('summary').click();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('.bid-table').scrollIntoViewIfNeeded();
  await page.screenshot({ path: '../tmp/bidding-desktop.png', fullPage: true });
  for (const height of [768, 900]) {
    await page.setViewportSize({ width: 1366, height });
    const table = (await page.locator('.bid-table').boundingBox())!;
    const hand = (await page.locator('.bid-decision').boundingBox())!;
    expect(table.y).toBeCloseTo(hand.y, 0);
    expect(Math.max(table.height, hand.height)).toBeLessThan(height - 200);
    await page.locator('.bid-play').evaluate((node) => node.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `../tmp/bidding-${height}.png` });
  }
  errors.assertNone();
});
