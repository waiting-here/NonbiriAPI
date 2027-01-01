import { readFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, test } from './test';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import type { Card, CardDefinition, View } from '../../src/user/games/gwent/types';

const cards = JSON.parse(
  readFileSync('../internal/game/gwent/engine/cards.json', 'utf8'),
) as CardDefinition[];
const card = (id: string, instance_id: number): Card => {
  const definition = cards.find((item) => item.id === id)!;
  return { ...definition, instance_id, base_power: definition.power };
};
const contentHash = createHash('sha256')
  .update(JSON.stringify({ rules_version: 1, cards }))
  .digest('hex');
function home() {
  const player = {
    faction: 'openai' as const,
    lives: 2,
    passed: false,
    hand_count: 10,
    deck_count: 20,
    grave: [],
    leader: card('openai_leader', 1),
    leader_available: true,
    boost: 0,
    shield: false,
  };
  const view: View = {
    version: 1,
    round: 1,
    phase: 'turn',
    turn: 0,
    self: player,
    enemy: { ...player, faction: 'claude', leader: card('claude_leader', 2) },
    hand: Array.from({ length: 10 }, (_, i) =>
      card(i % 2 ? 'openai_reasoner' : 'openai_agent', 10 + i),
    ),
    board: (['enemy', 'self'] as const).flatMap((side, i) =>
      ['siege', 'ranged', 'close'].map((row, j) => ({
        side,
        row,
        total: 18,
        weather: false,
        cards: Array.from({ length: 6 }, (_, k) =>
          card('openai_agent', 100 + i * 100 + j * 10 + k),
        ),
      })),
    ),
    weather: [],
    rounds: [],
    legal_actions: [{ kind: 'play', card: 10, row: 'close' }, { kind: 'pass' }],
  };
  return {
    server_now: 1800000000,
    queue: null,
    latest_result: null,
    current: {
      id: `gwt_${'A'.repeat(22)}`,
      game: 'gwent',
      mode: 'standard',
      rules_version: 1,
      content_hash: contentHash,
      revision: '3',
      phase_seq: '2',
      decision_id: '2',
      phase: 'turn',
      round: 1,
      deadline: 1800000030,
      server_now: 1800000000,
      you: 0,
      locked: [false, true],
      ticket: '1',
      rake_bp: { platform: 0, welfare: 0, thursday: 0 },
      own_payment: { general: '1', game: '0' },
      profiles: [
        { kind: 'anonymous' },
        { kind: 'public', display_name: 'Card player', avatar_url: null },
      ],
      resolution: null,
      round_start: null,
      view,
    },
  };
}

for (const theme of ['light', 'dark']) {
  test(`card battle and choices remain usable across viewports in ${theme}`, async ({ page }) => {
    const errors = collectConsoleViolations(
      page,
      'An iframe which has both allow-scripts and allow-same-origin for its sandbox attribute can escape its sandboxing.',
    );
    await page.addInitScript((theme) => {
      localStorage.setItem('nb.lang', 'en');
      localStorage.setItem('nb.theme', theme);
    }, theme);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const snapshot = gamesSnapshotWire(),
      state = home(),
      writes: unknown[] = [];
    snapshot.gwent.enabled = true;
    snapshot.gwent.modes.standard.enabled = true;
    await page.route('**/api/games**', async (route) => {
      const request = route.request(),
        url = new URL(request.url()),
        path = url.pathname;
      if (path === '/api/games') return route.fulfill({ json: snapshot });
      if (path === '/api/games/gwent/state') return route.fulfill({ json: state });
      if (path.includes('/randomness/')) return route.fulfill({ json: { proof: null } });
      if (path.endsWith('/catalog'))
        return route.fulfill({
          json: {
            content_hash: contentHash,
            modes: { standard: { rules_version: 1, cards } },
          },
        });
      if (path.endsWith('/actions')) {
        writes.push(request.postDataJSON());
        state.current.locked = [writes.length > 1, false];
        state.current.phase_seq = String(writes.length + 2);
        state.current.decision_id = state.current.phase_seq;
        state.current.view.legal_actions =
          writes.length === 1 ? [{ kind: 'play', card: 10, row: 'close' }, { kind: 'pass' }] : [];
        if (writes.length === 1) {
          state.current.view.round = 2;
          state.current.view.rounds = [
            {
              round: 1,
              scores: [57, 30],
              winner: 0,
              rows: ['close', 'ranged', 'siege'].map((row) => ({ row, scores: [19, 10] })),
              lives_before: [2, 2],
              lives_after: [2, 1],
            },
          ];
          state.current.view.board
            .find((row) => row.side === 'self' && row.row === 'ranged')!
            .cards.push(card('gemini_flash37_hero', 999));
        }
        return route.fulfill({
          json: {
            session_id: state.current.id,
            revision: String(writes.length + 3),
            phase_seq: state.current.phase_seq,
            locked: state.current.locked[0],
          },
        });
      }
      if (path.endsWith('/leaderboard'))
        return route.fulfill({
          json: { window: url.searchParams.get('window'), rows: [], me: null },
        });
      return route.fallback();
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${USER_ORIGIN}/games/gwent`);
    const arena = page.frameLocator('iframe.gwent-original-frame');
    await expect(arena.locator('#arena-stats-op')).toContainText('Card player');
    await expect(arena.locator('.arena-row')).toHaveCount(6);
    const handCard = arena.locator('#arena-hand button').first();
    await handCard.focus();
    state.current.profiles[1]!.display_name = 'Updated player';
    await expect(arena.locator('#arena-stats-op')).toContainText('Updated player');
    await expect(handCard).toBeFocused();
    await handCard.hover();
    await page.mouse.down();
    try {
      state.current.profiles[1]!.display_name = 'Card player';
      await expect(arena.locator('#arena-stats-op')).toContainText('Card player');
    } finally {
      await page.mouse.up();
    }
    await expect(arena.locator('#arena-me-close')).toHaveClass(/target-row/);
    await handCard.click();
    await expect(arena.locator('#arena-me-close')).not.toHaveClass(/target-row/);
    // At high zoom a 280px page can leave only 112 CSS pixels for the arena.
    // The help icon used to land underneath the surrender button there.
    const table = page.locator('iframe.gwent-original-frame');
    await table.evaluate((frame: HTMLIFrameElement) => {
      frame.style.width = '112px';
    });
    await page.setViewportSize({ width: 280, height: 610 });
    const help = arena.getByRole('button', { name: '查看领袖技能说明' });
    await expect(arena.locator('#arena-leader')).toBeDisabled();
    await expect
      .poll(() =>
        help.evaluate((button) => {
          const rect = button.getBoundingClientRect();
          return (
            innerWidth <= 112 &&
            button.contains(
              document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
            )
          );
        }),
      )
      .toBe(true);
    await help.click({ timeout: 4000 });
    await expect(arena.getByRole('dialog', { name: '领袖技能' })).toContainText('领袖尚未使用');
    await expect(arena.locator('#arena-dialog')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(help).toBeFocused();
    expect(writes).toEqual([]);
    await table.evaluate((frame: HTMLIFrameElement) => {
      frame.style.removeProperty('width');
    });
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1280, height: 720 },
      { width: 390, height: 844 },
      { width: 320, height: 740 },
      { width: 720, height: 420 },
    ]) {
      await page.setViewportSize(size);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        JSON.stringify(size),
      ).toBe(true);
      await expect
        .poll(
          () =>
            arena
              .locator('body')
              .evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          { message: JSON.stringify(size) },
        )
        .toBe(true);
      const hand = await arena.locator('#arena-hand').boundingBox();
      expect(hand!.height).toBeGreaterThan(0);
      const rows = await arena.locator('.arena-row').all();
      for (const row of rows) {
        const bounds = await row.boundingBox();
        expect(bounds!.width).toBeGreaterThan(0);
        expect(bounds!.height).toBeGreaterThan(0);
      }
      await arena.locator('#arena-hand button').first().click();
      await expect(arena.locator('#selection-name')).toContainText(
        cards.find((c) => c.id === 'openai_agent')!.name,
      );
      await expect(arena.locator('#arena-me-close')).toHaveClass(/target-row/);
      if (process.env.NONBIRI_GAME_PRESENTATION_EVIDENCE && [1280, 390].includes(size.width)) {
        mkdirSync(process.env.NONBIRI_GAME_PRESENTATION_EVIDENCE, { recursive: true });
        await page.screenshot({
          path: `${process.env.NONBIRI_GAME_PRESENTATION_EVIDENCE}/gwent-${theme}-${size.width}.png`,
          fullPage: true,
        });
      }
      // Toggle the same selection off so the next viewport begins in the same state.
      await arena.locator('#arena-hand button').first().click();
    }
    expect(writes).toEqual([]);
    await arena.locator('#arena-hand button').first().click();
    const submitted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/actions') &&
        response.request().method() === 'POST',
    );
    await arena.locator('#arena-me-close .row-info').click();
    expect((await submitted).status()).toBe(200);
    expect(writes).toEqual([
      { phase_seq: '2', decision_id: '2', action: { kind: 'play', card: 10, row: 'close' } },
    ]);
    await expect(arena.locator('#round-summary')).toBeVisible();
    await expect(arena.locator('#action-title')).toContainText('Gemini 3.7 Flash');
    const pass = arena.locator('#arena-pass');
    await expect(pass).toBeEnabled();
    // This decision has a hand card with the same instance number. It still
    // needs a new selection before the next row click can submit a play.
    await expect(arena.locator('#selection-info')).toBeHidden();
    await expect(arena.locator('#arena-me-close')).not.toHaveClass(/target-row/);
    await arena.locator('#arena-me-close .row-info').click();
    expect(writes).toHaveLength(1);
    await handCard.click();
    await expect(arena.locator('#selection-info')).toBeVisible();
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1280, height: 720 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      await pass.scrollIntoViewIfNeeded();
      if (size.width >= 1081) {
        const sidebar = arena.locator('.side-column');
        const height = await sidebar.evaluate((element) => ({
          content: element.scrollHeight,
          visible: element.clientHeight,
        }));
        expect(height.content).toBeGreaterThan(height.visible);
        await sidebar.hover();
        await page.mouse.wheel(0, 1000);
        await expect
          .poll(() => sidebar.evaluate((element) => element.scrollTop))
          .toBeGreaterThan(0);
        await expect(arena.locator('#battle-log li').last()).toBeInViewport();
      }
      if (process.env.NONBIRI_GAME_PRESENTATION_EVIDENCE) {
        mkdirSync(process.env.NONBIRI_GAME_PRESENTATION_EVIDENCE, { recursive: true });
        await page.screenshot({
          path: `${process.env.NONBIRI_GAME_PRESENTATION_EVIDENCE}/gwent-side-${theme}-${size.width}.png`,
        });
      }
      // Round details and the latest card must not paint over the hand controls.
      await pass.click({ trial: true });
    }
    await Promise.all([
      page.waitForResponse(
        (response) => response.url().endsWith('/actions') && response.request().method() === 'POST',
      ),
      pass.click(),
    ]);
    expect(writes[1]).toEqual({ phase_seq: '3', decision_id: '3', action: { kind: 'pass' } });
    await expect(arena.locator('#battle')).not.toHaveClass(/my-turn/);
    errors.assertNone();
  });
}

test('a card table retry does not repeat the state and wallet reads', async ({ page }) => {
  const errors = collectConsoleViolations(
    page,
    'An iframe which has both allow-scripts and allow-same-origin for its sandbox attribute can escape its sandboxing.',
  );
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const snapshot = gamesSnapshotWire();
  snapshot.gwent.enabled = true;
  snapshot.gwent.modes.standard.enabled = true;
  let reads = 0,
    wallets = 0,
    historyReads = 0;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/games**', async (route) => {
    expect(route.request().method()).toBe('GET');
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/games') {
      wallets++;
      return route.fulfill({ json: snapshot });
    }
    if (path.endsWith('/catalog'))
      return route.fulfill({
        json: { content_hash: contentHash, modes: { standard: { rules_version: 1, cards } } },
      });
    if (path.endsWith('/history')) {
      if (++historyReads === 1)
        return route.fulfill({
          status: 503,
          json: { error: { code: 'service_unavailable', message: 'Try again' } },
        });
      return route.fulfill({ json: { items: [], next_cursor: null } });
    }
    if (path.endsWith('/leaderboard'))
      return route.fulfill({ json: { window: '7d', rows: [], me: null } });
    if (path !== '/api/games/gwent/state') return route.fallback();
    const n = ++reads;
    if (n === 3) await hold;
    if (n === 2 || n === 3)
      return route.fulfill({
        status: 503,
        json: { error: { code: 'service_unavailable', message: 'Try again' } },
      });
    return route.fulfill({
      json: { server_now: 1800000000, queue: null, current: null, latest_result: null },
    });
  });
  await page.goto(USER_ORIGIN + '/games/gwent');
  const arena = page.frameLocator('iframe.gwent-original-frame');
  const retry = arena.getByRole('button', { name: '刷新／重试', exact: true });
  await expect(retry).toBeVisible({ timeout: 10000 });
  await arena.locator('.match-panel [role=status]').click();
  await retry.focus();
  try {
    await page.keyboard.down('Enter');
    await expect(retry).toHaveAttribute('aria-busy', 'true');
    await expect(retry).toBeDisabled();
    await expect(retry).toBeFocused();
    await page.keyboard.down('Enter');
    release();
    await expect(retry).toBeEnabled();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(retry).toBeFocused();
    await retry.click();
    await expect(retry).toBeHidden();
    expect(reads).toBe(4);
    expect(wallets).toBe(3);
    // This player has no current match or previous result to initialize a battle.
    const history = arena.locator('#platform-history');
    await history.click();
    const dialog = arena.locator('#arena-dialog');
    await expect(dialog.getByRole('status')).toContainText(
      /对局记录未能加载|Could not load match history/,
    );
    await dialog.getByRole('button', { name: '重试', exact: true }).press('Enter');
    await expect(arena.locator('.platform-ledger')).toHaveText('暂无对局记录。');
    expect(historyReads).toBe(2);
    const actions = arena.locator('#dialog-actions');
    await expect(actions.getByRole('button')).toHaveCount(1);
    await expect(actions.getByRole('button', { name: '关闭' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(arena.locator('#arena-dialog')).toBeHidden();
    await expect(history).toBeFocused();
    const rankings = arena.locator('#platform-rankings');
    await rankings.press('Enter');
    await expect(page.locator('.gwent-host-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.gwent-host-dialog')).toBeHidden();
    await expect(rankings).toBeFocused();
    errors.assertResourceErrors([503, 503, 503]);
  } finally {
    release();
    await page.keyboard.up('Enter');
  }
});

test('a failed card download waits for an explicit reload', async ({ page }) => {
  const errors = collectConsoleViolations(
    page,
    'An iframe which has both allow-scripts and allow-same-origin for its sandbox attribute can escape its sandboxing.',
  );
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const snapshot = gamesSnapshotWire();
  snapshot.gwent.enabled = true;
  snapshot.gwent.modes.standard.enabled = true;
  await page.route('**/api/games**', async (route) => {
    expect(route.request().method()).toBe('GET');
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/games') return route.fulfill({ json: snapshot });
    if (path.endsWith('/catalog'))
      return route.fulfill({
        json: { content_hash: contentHash, modes: { standard: { rules_version: 1, cards } } },
      });
    if (path.endsWith('/state'))
      return route.fulfill({
        json: { server_now: 1800000000, queue: null, current: null, latest_result: null },
      });
    return route.fallback();
  });
  let attempts = 0;
  await page.route('**/interface/src/cards/cards.json', (route) => {
    if (++attempts === 1) return route.fulfill({ status: 503, body: 'Unavailable' });
    return route.continue();
  });
  await page.goto(USER_ORIGIN + '/games/gwent');
  const fallback = page.locator('.gwent-frame-fallback');
  const frame = page.locator('iframe.gwent-original-frame');
  const arena = frame.contentFrame();
  await expect(fallback.getByRole('status')).toContainText(/Could not load|未能加载/);
  await withEnlargedView(page, 280, 'both', async () => {
    const controls = fallback.locator('a,button');
    await expectControlsInFrame(controls, '.gwent-frame-fallback');
    await expectWholeWords(controls, '返回|游戏|中心|重新|加载|[A-Za-z]{3,}');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
  });
  await expect(arena.locator('#platform-history')).toBeDisabled();
  await expect(arena.locator('#platform-back')).toHaveAttribute('href', '/games');
  await expect(frame).toBeHidden();
  await expect(frame).toHaveAttribute('inert', '');
  await fallback.getByRole('button').press('Tab');
  await expect(frame).not.toBeFocused();
  await fallback.getByRole('button').press('Shift+Tab');
  await expect(fallback.getByRole('link')).toBeFocused();
  expect(attempts).toBe(1);
  await fallback.getByRole('button').press('Enter');
  await expect(fallback).toHaveCount(0);
  await expect(frame).toBeVisible();
  await expect(frame).toBeFocused();
  await expect(arena.locator('#platform-history')).toBeEnabled();
  await page.keyboard.press('Tab');
  await expect(arena.locator('#platform-back')).toBeFocused();
  expect(attempts).toBe(2);
  errors.assertResourceErrors([503]);
});

test('dismissing a leader preview preserves the unsaved deck', async ({ page }) => {
  const errors = collectConsoleViolations(
    page,
    'An iframe which has both allow-scripts and allow-same-origin for its sandbox attribute can escape its sandboxing.',
  );
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const snapshot = gamesSnapshotWire();
  snapshot.gwent.enabled = true;
  snapshot.gwent.modes.standard.enabled = true;
  await page.route('**/api/games**', async (route) => {
    expect(route.request().method()).toBe('GET');
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/games') return route.fulfill({ json: snapshot });
    if (path.endsWith('/catalog'))
      return route.fulfill({
        json: { content_hash: contentHash, modes: { standard: { rules_version: 1, cards } } },
      });
    if (path.endsWith('/state'))
      return route.fulfill({
        json: { server_now: 1800000000, queue: null, current: null, latest_result: null },
      });
    return route.fallback();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(USER_ORIGIN + '/games/gwent');
  const arena = page.frameLocator('iframe.gwent-original-frame');
  const edit = arena.locator('#edit-deck');
  await arena.locator('#player-faction').selectOption('deepseek');
  await edit.click();
  const picker = arena.locator('#deck-leader-select');
  const field = arena.locator('#deck-name');
  const editor = arena.locator('#deck-editor');
  const tip = arena.locator('#arena-tooltip');
  await field.fill('draft');
  const [choice] = await picker.selectOption({ index: 1 });
  await picker.hover();
  await expect(tip).toContainText('检查点调度');
  await expect(tip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  await expect(editor).toBeVisible();
  await expect(field).toHaveValue('draft');
  await expect(picker).toHaveValue(choice);
  await page.setViewportSize({ width: 280, height: 610 });
  await page.mouse.move(4, 4);
  const help = arena.locator('#deck-leader .deck-help');
  await help.press('Shift+Tab');
  await expect(picker).toBeFocused();
  await expect(tip).toBeHidden();
  await help.press('Enter');
  await expect(arena.locator('#arena-help')).toContainText('检查点调度');
  await page.keyboard.press('Escape');
  await expect(help).toBeFocused();
  await expect(field).toHaveValue('draft');
  await expect(picker).toHaveValue(choice);
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await expect(edit).toBeFocused();
  errors.assertNone();
});
