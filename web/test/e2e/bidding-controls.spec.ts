import { expect, test, type Page } from './test';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import {
  clickControlEdge,
  expectControlsInFrame,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { biddingHomeWire } from '../../src/user/games/bidding/testFixtures';

async function openTable(page: Page, phase: 'bid' | 'joker' | 'lobby' | 'doubled') {
  const guard = collectConsoleViolations(page);
  const writes: string[] = [];
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.route('**/api/games**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') {
      writes.push(path);
      return route.fulfill({ status: 405, json: {} });
    }
    if (path === '/api/games') {
      const snapshot = gamesSnapshotWire();
      snapshot.bidding.enabled = true;
      Object.values(snapshot.bidding.modes).forEach((mode, index) => {
        mode.enabled = true;
        mode.ticket = ['5', '10', '50'][index];
      });
      return route.fulfill({ json: snapshot });
    }
    if (path === '/api/games/bidding/state') {
      const state = biddingHomeWire(phase === 'doubled' ? 'bid' : phase);
      if (phase === 'doubled') {
        // Four ties carry both sides’ rewards into a fifth round with a doubled King.
        const { view } = state.current;
        state.current.you = 1;
        state.current.round = 5;
        state.current.phase_seq = '10';
        state.current.revision = '10';
        view.played = [
          [1, 2, 3, 4],
          [1, 2, 3, 4],
        ];
        view.hand_remaining = view.hand_remaining.map((cards) => cards.slice(4));
        const decks = [
          [9, 12, 11, 10, 13],
          [9, 13, 12, 11, 10],
        ];
        view.rewards = decks[0].flatMap((_, i) =>
          decks.map((deck, side) => ({
            ...view.rewards[side],
            round: i + 1,
            rank: deck[i],
            multiplier: deck[i] === 13 ? 2 : 1,
          })),
        );
        view.joker_available = [false, false];
        view.pool_points = 136;
      }
      return route.fulfill({ json: phase === 'lobby' ? { ...state, current: null } : state });
    }
    return route.fallback();
  });
  await page.goto(USER_ORIGIN + '/games/bidding');
  await expect(page.locator(phase === 'lobby' ? '.bid-lobby' : '.bid-decision')).toBeVisible();
  return () => {
    expect(writes).toEqual([]);
    guard.assertNone();
  };
}

test('tier prices stay together while switching tables before payment', async ({ page }) => {
  const check = await openTable(page, 'lobby');
  const tiers = page.locator('.bid-modes button');
  await expect(tiers).toHaveCount(3);
  await withEnlargedView(page, 320, 'page', async () => {
    for (const index of [2, 0, 1]) {
      await tiers.nth(index).click();
      await expect(tiers.nth(index)).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.game-actionbar__cost .game-money')).toContainText(
        ['5', '10', '50'][index],
      );
      await expectWholeWords(tiers.locator('.game-money'), '[0-9]{2,}');
      await expectControlsInFrame(tiers, '.bid-lobby');
    }
  });
  check();
});

test('both remaining decks fit alongside the Joker choices at high zoom', async ({ page }) => {
  const check = await openTable(page, 'joker');
  const decks = page.locator('.bid-reward-deck > summary');
  const panels = page.locator('.bid-reward-deck__dialog');
  await withEnlargedView(page, 320, 'page', async () => {
    await expectControlsInFrame(
      page.locator('.bid-decision .duel-actions button'),
      '.bid-decision',
    );
    await decks.first().press('Enter');
    await decks.last().press('Space');
    await expect(panels.last()).toBeVisible();
    await expectControlsInFrame(panels, '.bid-table');
    const overlap = await panels.evaluateAll((nodes) => {
      const [a, b] = nodes.map((node) => node.getBoundingClientRect());
      return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    });
    expect(overlap).toBe(false);
    await decks.first().press('Space');
    await decks.last().press('Enter');
    await expect(panels.filter({ visible: true })).toHaveCount(0);
    await expectControlsInFrame(
      page.locator('.bid-reward-deck > summary, .bid-table .bid-reward'),
      '.bid-table',
    );
  });
  check();
});

test('a doubled King, a ten and both decks stay inside a narrow table', async ({ page }) => {
  const check = await openTable(page, 'doubled');
  const table = page.locator('.bid-table');
  const decks = table.locator('summary');
  const rewards = table.locator('.bid-reward');
  await expect(rewards).toHaveCount(2);
  await expect(rewards.first()).toContainText('10');
  await expect(rewards.last().locator('.bid-double')).toHaveText('×2 Joker');
  await withEnlargedView(page, 280, 'both', async () => {
    await expectControlsInFrame(decks, '.bid-table');
    const [left, right] = await decks.evaluateAll((nodes) =>
      nodes.map((el) => el.getBoundingClientRect()),
    );
    expect(left.right).toBeLessThanOrEqual(right.left);
    await expectControlsInFrame(rewards, '.bid-table');
    await expectControlsInFrame(rewards.locator('strong, .bid-double'), '.bid-reward');
    await expectWholeWords(rewards, '10|26|[A-Za-z]{3,}');
    await expect(table.locator('.bid-pool > strong')).toHaveText('136');
    await expectWholeWords(table.locator('.bid-pool'), '136|CURRENT|POOL|Includes|rewards|carried');
    await expect(table.locator('.bid-double')).toBeVisible();
    await table
      .locator('.bid-rewards')
      .evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(rewards.first()).toBeInViewport({ ratio: 1 });
    await expect(table.locator('.bid-double')).toBeInViewport({ ratio: 1 });
    const input = page.locator('.bid-range');
    for (const [key, index] of [
      ['End', 12],
      ['Home', 4],
    ] as const) {
      await input.press(key);
      await expect(page.locator('.bid-decision button.bid-card').nth(index)).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(input).toBeFocused();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);
    }
  });
  check();
});

test('both hands keep a full 10 at the old desktop breakpoint', async ({ page }) => {
  const check = await openTable(page, 'bid');
  await withEnlargedView(page, 1024, 'text', async () => {
    const ten = page.locator('.bid-decision button.bid-card').nth(9);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await clickControlEdge(ten, 'bottom');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(ten).toHaveAttribute('aria-pressed', 'true');
    const tens = page.locator('.bid-card__corner').filter({ hasText: /^10$/ });
    await expect(tens).toHaveCount(4);
    await expectWholeWords(tens, '10');
    expect(
      await tens.evaluateAll((labels) =>
        labels.every((label) => {
          const card = label.closest('.bid-card')!.getBoundingClientRect();
          const box = label.getBoundingClientRect();
          return box.top >= card.top && box.bottom <= card.bottom;
        }),
      ),
    ).toBe(true);
  });
  await withEnlargedView(page, 320, 'page', async () => {
    await expectControlsInFrame(page.locator('.bid-scrubber'), '.bid-confirm');
  });
  check();
});

test('changing the bid reveals just that card without moving the page or the opponent', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const check = await openTable(page, 'bid');
  const range = page.locator('.bid-range');
  const cards = page.locator('.bid-decision button.bid-card');
  const positions = () =>
    page.evaluate(() => [
      window.scrollY,
      document.querySelector('.bid-public .bid-hand-scroll')!.scrollLeft,
    ]);
  await range.scrollIntoViewIfNeeded();
  await range.focus();
  const before = await positions();
  for (const [key, index] of [
    ['End', 12],
    ['ArrowLeft', 11],
    ['Home', 0],
    ['ArrowRight', 1],
  ] as const) {
    await range.press(key);
    await expect(cards.nth(index)).toHaveAttribute('aria-pressed', 'true');
    await expectControlsInFrame(cards.nth(index), '.bid-hand-scroll');
    await expect(range).toBeFocused();
    expect(await positions()).toEqual(before);
  }
  await expect(page.locator('.bid-confirm button')).toBeEnabled();
  check();
});
