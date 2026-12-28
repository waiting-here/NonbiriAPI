import { expect, test } from './test';
import {
  clickDisclosure,
  expectControlsInFrame,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { biddingViewWire } from '../../src/user/games/bidding/testFixtures';
import type { Match, Preferences } from '../../src/user/games/companion/api';

for (const width of [390, 1440])
  for (const theme of ['light', 'dark']) {
    test(
      'free companion restores a locked bid and keeps consent independent at ' +
        width +
        ' ' +
        theme,
      async ({ page }) => {
        const errors = collectConsoleViolations(page);
        await page.addInitScript((theme) => {
          localStorage.setItem('nb.theme', theme);
          localStorage.setItem('nb.lang', 'en');
        }, theme);
        await mockRoleSession(page, 'user', 'user');
        await mockPublicConfig(page, 'user');
        await page.setViewportSize({ width, height: 900 });
        const snapshot = gamesSnapshotWire();
        snapshot.games_enabled = true;
        snapshot.bidding.enabled = true;
        const prefs: Preferences = { memory: 'none', contribute: false };
        let active: Match | null = null,
          latest: Match | null = null;
        const path = '/api/games/bidding/companion';
        await page.route('**/api/games**', async (route) => {
          const req = route.request(),
            p = new URL(req.url()).pathname;
          if (p === '/api/games') return route.fulfill({ json: snapshot });
          if (p === '/api/games/bidding/state')
            return route.fulfill({
              json: { server_now: 11, queue: null, current: null, latest_result: null },
            });
          if (p === path) return route.fulfill({ json: { preferences: prefs, active, latest } });
          if (p === path + '/programs')
            return route.fulfill({
              json: {
                enabled: true,
                upload_available: true,
                official: { name: 'official', version: 0, difficulties: [1] },
                programs: [
                  {
                    name: 'Old private opponent',
                    version: 1,
                    versions: [{ version: 1, status: 'ready', created_at: 10 }],
                  },
                ],
              },
            });
          if (p === path + '/preferences') {
            expect(req.method()).toBe('PATCH');
            expect(req.postDataJSON()).toEqual({ expected_memory: 'none', memory: 'opponent' });
            prefs.memory = req.postDataJSON().memory;
            return route.fulfill({ json: prefs });
          }
          if (p === path + '/matches') {
            expect(req.headers()['idempotency-key']).toBeTruthy();
            expect(req.postDataJSON()).toEqual({
              mode: 'standard',
              program: 'official',
              difficulty: 1,
              constraints: {},
              expected_preferences: { memory: 'opponent', contribute: false },
            });
            active = {
              id: 'match-1',
              game: 'bidding',
              mode: 'standard',
              status: 'active',
              program: 'official',
              version: 0,
              difficulty: 1,
              seat: 0,
              created_at: 11,
              ended_at: 0,
              winner: null,
              scores: [0, 0],
              reason: '',
              phase: 'bid',
              round: 1,
              ai_state: 'thinking',
              decision_id: 'move-1',
              space: { kind: 'enumerated', examples: [] },
              view: biddingViewWire(),
            };
            return route.fulfill({ json: active });
          }
          if (p.endsWith('/actions') && active) {
            expect(req.postDataJSON()).toEqual({
              decision_id: 'move-1',
              action: { kind: 'bid', card: 3 },
            });
            active.decision_id = '';
            active.view.own_selected_card = 3;
            return route.fulfill({ json: active });
          }
          if (p.endsWith('/abandon') && active) {
            latest = { ...active, status: 'abandoned', reason: 'abandoned' };
            active = null;
            return route.fulfill({ json: latest });
          }
          return route.fallback();
        });
        await page.goto(USER_ORIGIN + '/games/bidding');
        await page.getByRole('link', { name: 'Free AI companion' }).click();
        await expect(page.getByRole('heading', { name: 'Official companion' })).toBeVisible();
        await expect(page.getByRole('combobox', { name: 'Opponent', exact: true })).toHaveCount(0);
        await expect(
          page.getByText(/private programs|old private opponent|upload|compiler diagnostics/i),
        ).toHaveCount(0);
        await clickDisclosure(page.getByText('Memory and sharing', { exact: true }));
        if (width === 390) {
          await withEnlargedView(page, 320, 'page', async () => {
            const memory = page.getByLabel('Personal match memory', { exact: true });
            const label = page.locator('.companion-page > details .nb-wrapping-select__label');
            await expect(label).toHaveText(
              await memory.evaluate((el: HTMLSelectElement) => el.selectedOptions[0].textContent!),
            );
            await expectControlsInFrame(label, '.nb-field');
            await expectControlsInFrame(
              page.locator('.companion-heading .nb-btn'),
              '.companion-heading',
            );
            await expectControlsInFrame(
              page.getByRole('button', { name: 'Start free match' }),
              '.companion-panel',
            );
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
          });
          expect(prefs).toEqual({ memory: 'none', contribute: false });
        }
        await page.getByLabel('Personal match memory', { exact: true }).selectOption('opponent');
        await expect.poll(() => prefs.memory).toBe('opponent');
        expect(prefs.contribute).toBe(false);
        await page.getByRole('button', { name: 'Start free match' }).click();
        await expect(page.getByRole('status').filter({ hasText: 'AI is thinking' })).toBeVisible();
        const bidCard = page.getByRole('button', { name: /bid.*\(3\)/i });
        await expect(bidCard).toBeVisible();
        expect(
          await bidCard.evaluate((card) =>
            getComputedStyle(card).getPropertyValue('--bid-red').trim(),
          ),
        ).not.toBe('');
        await expect(page.getByText(/if time expires before you lock/i)).toHaveCount(0);
        await page.getByRole('button', { name: /bid.*\(3\)/i }).click();
        await page.getByRole('button', { name: /lock in bid/i }).click();
        await page.reload();
        await expect(page.getByRole('button', { name: /bid.*\(3\)/i })).toBeDisabled();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        if (width === 390) {
          await expect(page.getByRole('button', { name: 'Abandon match' })).toBeInViewport({
            ratio: 1,
          });
          const hand = page.locator('.bid-decision .bid-hand-scroll');
          await hand.scrollIntoViewIfNeeded();
          expect(
            await hand.evaluate((strip) => {
              strip.scrollLeft = strip.scrollWidth;
              return strip.scrollLeft;
            }),
          ).toBeGreaterThan(0);
          await expect(hand.getByRole('button').last()).toBeInViewport({ ratio: 0.99 });
          const decks = page.locator('.bid-reward-deck > summary');
          await expect(decks).toHaveCount(2);
          expect(
            await decks.evaluateAll((items) =>
              items.every((item) => item.scrollHeight <= item.clientHeight + 1),
            ),
          ).toBe(true);
        }
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({
            path: process.env.NONBIRI_VISUAL_DIR + '/companion-' + theme + '-' + width + '.png',
          });
        await page.getByRole('button', { name: 'Abandon match', exact: true }).click();
        await page
          .getByRole('alertdialog')
          .getByRole('button', { name: 'Abandon match', exact: true })
          .click();
        await expect(page.getByText('Match abandoned', { exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        errors.assertNone();
      },
    );
  }

test('stays on the same history row after seeking across a slow replay and handles an expired page', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.setViewportSize({ width: 390, height: 780 });
  const snapshot = gamesSnapshotWire();
  snapshot.games_enabled = true;
  snapshot.bidding.enabled = true;
  const base = '/api/games/bidding/companion';
  const item = (index: number): Match => ({
    id: 'match-' + index,
    game: 'bidding',
    mode: 'standard',
    program: 'official',
    version: 0,
    difficulty: 1,
    status: 'completed',
    reason: '',
    seat: 0,
    winner: 0,
    scores: [51, 40],
    created_at: 1784681021 - index * 3600,
    ended_at: 1784681056 - index * 3600,
    phase: 'bid',
    round: 1,
    ai_state: 'idle',
    decision_id: '',
    space: { kind: 'enumerated', examples: [] },
    view: biddingViewWire(),
  });
  let release!: () => void;
  const waitForStep = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: number[] = [];
  let expired = false,
    remaining = 6;
  await page.route('**/api/games**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/games') return route.fulfill({ json: snapshot });
    if (url.pathname === '/api/games/bidding/state')
      return route.fulfill({
        json: { server_now: 11, queue: null, current: null, latest_result: null },
      });
    if (url.pathname === base)
      return route.fulfill({
        json: { active: null, latest: null, preferences: { memory: 'none', contribute: false } },
      });
    if (url.pathname === base + '/programs')
      return route.fulfill({
        json: {
          enabled: true,
          upload_available: false,
          programs: [],
          official: { name: 'official', version: 0, difficulties: [1] },
        },
      });
    if (url.pathname === base + '/history') {
      const requested = Number(url.searchParams.get('page'));
      const actual = expired ? 1 : requested;
      const total = expired ? remaining : 27;
      const items = Array.from({ length: Math.min(10, total - (actual - 1) * 10) }, (_, i) =>
        item((actual - 1) * 10 + i + 1),
      );
      return route.fulfill({ json: { page: actual, total, items } });
    }
    if (url.pathname === base + '/matches/match-6/replay') {
      remaining = 5;
      return route.fulfill({ status: 404, json: { error: { code: 'not_found' } } });
    }
    if (url.pathname === base + '/matches/match-18/replay') {
      const step = Number(url.searchParams.get('step'));
      seen.push(step);
      if (step === 1) await waitForStep;
      return route.fulfill({ json: { step, steps: 7, match: item(18) } });
    }
    return route.fallback();
  });
  await page.goto(USER_ORIGIN + '/games/bidding?opponent=companion');
  const history = 'Companion history';
  await page.getByRole('button', { name: history }).click();
  const dialog = page.getByRole('dialog', { name: history });
  const list = dialog.getByRole('group', { name: history });
  const next = list.getByRole('button', { name: 'Next', exact: true });
  await next.click();
  await expect(list).toBeFocused();
  const buttons = list.getByRole('button', { name: 'Replay', exact: true });
  const opened = buttons.nth(7);
  await opened.click();
  const back = dialog.getByRole('button', { name: 'Back to history' });
  await expect(back).toBeFocused();
  const slider = dialog.getByRole('slider');
  await withEnlargedView(page, 320, 'page', async () => {
    await expectControlsInFrame(back, '.duel-dialog__body');
    await expectControlsInFrame(slider, '.nb-field');
    await expectControlsInFrame(dialog.locator('.duel-actions button:visible'), '.duel-actions');
    await expectWholeWords(dialog.getByRole('heading', { name: history }));
  });
  await slider.focus();
  try {
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => seen).toEqual([0, 1]);
    await expect(slider).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => seen).toEqual([0, 1, 2]);
  } finally {
    release();
  }
  await expect(slider).toHaveValue('2');
  await expect(slider).toBeFocused();
  await back.click();
  await expect(opened).toBeFocused();
  await expect(opened).toBeInViewport({ ratio: 0.9 });
  expired = true;
  await next.click();
  await expect(buttons).toHaveCount(6);
  await expect(buttons.first()).toBeInViewport({ ratio: 0.9 });
  await expect(list).toBeFocused();
  await expect(dialog.getByText(/no finished matches/i)).toHaveCount(0);
  await buttons.last().click();
  await expect(dialog.getByText(/replay is no longer available/)).toBeVisible();
  await back.click();
  await expect(buttons).toHaveCount(5);
  await expect(list).toBeFocused();
  errors.assertSingleResourceError(404);
});
