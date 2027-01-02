import { mkdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from './test';
import { mockJson, mockPublicConfig, mockRoleSession, userSession } from './support';
import { USER_ORIGIN } from './ports';
import {
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { writeHarborHint } from '../../src/user/games/bluewhale/harbor/statusText';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import type { HarborProgress, RuleClosure, Voyage } from '../../src/user/games/bluewhale/platform';
import type { ReplayBody } from '../../src/user/games/bluewhale/harbor/replay';

async function setup(
  page: Page,
  theme: 'light' | 'dark',
  failFirstStart = false,
  recovery?: {
    current: Voyage | null;
    sealed?: Voyage[];
    selectedID?: string;
    closures: (Voyage & RuleClosure)[];
  },
  progress: HarborProgress = { clears: {}, badges: [], claimed_badges: [] },
) {
  await page.addInitScript((theme) => {
    localStorage.setItem('nb.lang', 'zh');
    localStorage.setItem('nb.theme', theme);
  }, theme);
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  if (recovery) {
    await page.addInitScript((id) => {
      if (window === window.top && id)
        sessionStorage.setItem('nb.bluewhale.voyage', JSON.stringify({ id, segment: 2, body: {} }));
    }, recovery.selectedID);
    const user = userSession('user');
    user.user.lang = 'zh';
    for (const path of ['/api/session', '/api/me'])
      await mockJson(page, { origin: USER_ORIGIN, method: 'GET', path, body: user });
  }
  const snapshot = gamesSnapshotWire();
  snapshot.bluewhale.enabled = true;
  let voyage: Voyage | null = recovery?.current ?? null;
  let sealed = recovery?.sealed ?? [];
  const starts: (string | undefined)[] = [];
  const abandon: (string | undefined)[] = [];
  const ranks: string[] = [];
  await page.route('**/api/games**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/games') return route.fulfill({ json: snapshot });
    if (url.pathname.endsWith('/leaderboard')) {
      ranks.push(url.searchParams.get('mode') ?? '');
      return route.fulfill({ json: { rows: [], me: null } });
    }
    if (url.pathname === '/api/games/bluewhale/state') {
      return route.fulfill({
        json: {
          current: voyage,
          sealed,
          progress,
          pending_closure: recovery?.closures.find(
            (refund) => refund.id === url.searchParams.get('pending_id'),
          ),
        },
      });
    }
    if (url.pathname.endsWith('/rule-closures'))
      return route.fulfill({ json: { items: recovery?.closures ?? [], next_cursor: null } });
    if (url.pathname.endsWith('/sessions')) {
      expect(url.search).toBe('?rules=3');
      const body = route.request().postDataJSON();
      const { mode, challenge } = body;
      const previous = sealed.find(
        (v) => v.mode === mode || (mode === 'voyage' && v.mode === 'endless'),
      );
      expect(body).toEqual({
        mode,
        challenge,
        expected_price: snapshot.bluewhale.price,
        ...(previous ? { replace: { id: previous.id, segment: previous.segment ?? 0 } } : {}),
      });
      if (previous) sealed = sealed.filter((v) => v.id !== previous.id);
      starts.push(route.request().headers()['idempotency-key']);
      if (voyage?.status !== 'playing')
        voyage = {
          id: 'bw_' + 'a'.repeat(22),
          mode,
          challenge,
          seed: 123,
          status: 'playing',
          score: 0,
          first_clear: false,
          reward: '0',
          first_clear_reward: mode === 'express' ? '1000' : '5000',
          payment: { general: '100', game: '0' },
        };
      if (failFirstStart && starts.length === 1) return route.abort();
      return route.fulfill({ json: voyage });
    }
    if (url.pathname.includes('/sessions/'))
      expect(url.search).toBe('?segment=' + (voyage?.segment ?? 0) + '&rules=3');
    if (url.pathname.endsWith('/finish') && voyage) {
      abandon.push(route.request().headers()['idempotency-key']);
      if (failFirstStart && abandon.length === 1) return route.abort();
      expect(route.request().postDataJSON().retired).toBe(true);
      expect(route.request().postDataJSON().commands).toBeTruthy();
      voyage = { ...voyage, status: 'returned' };
      return route.fulfill({ json: voyage });
    }
    return route.fulfill({ json: { game_profile_public: false } });
  });
  await page.goto(USER_ORIGIN + '/games/bluewhale');
  const frame = page.frameLocator('iframe.harbor-frame');
  const start = frame.locator('#start');
  await expect(start).toBeEnabled();
  return { frame, start, starts, abandon, ranks, snapshot };
}
async function screenshot(page: Page, name: string) {
  const dir = process.env.NONBIRI_VISUAL_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: dir + '/bluewhale-' + name + '.png' });
}

test('harbor filters keep their full labels and challenge selection at large text sizes', async ({
  page,
}) => {
  const { ranks } = await setup(page, 'light');
  const panel = page.locator('#game-rankings');
  const level = panel.getByRole('combobox', { name: '进阶等级' });
  await expect(level).toHaveValue('');
  await withEnlargedView(page, 320, 'both', async () => {
    const choices = panel.locator('.harbor-board-controls label');
    await expectControlsInFrame(choices, '.nb-panel__body');
    await expectSingleLineActions(choices, 8);
    const visibleLevel = panel.locator('.nb-wrapping-select__label');
    await expect(visibleLevel).toHaveText('全部进阶');
    await expectControlsInFrame(visibleLevel, '.nb-panel__body');
    await level.focus();
    await level.press('End');
    await expect(level).toHaveValue('20');
    await expect(level).toBeFocused();
    await expect(visibleLevel).toHaveText('A20');
    await panel.getByText('无尽深潜', { exact: true }).click();
    await expect.poll(() => ranks.at(-1)).toBe('endless');
    await expect(level).toHaveValue('');
    await expect(visibleLevel).toHaveText('全部进阶');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
  });
});

test('harbor notices use the lane and wrap between complete clauses when it narrows', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { frame } = await setup(page, 'dark');
  // Use a fixed set of server messages without relying on a random drop during a live round.
  await frame.locator('#hud').evaluate((hud) => {
    hud.removeAttribute('hidden');
    hud.ownerDocument.getElementById('home')!.hidden = true;
    hud.ownerDocument.getElementById('contract-status')!.hidden = false;
  });
  const notice = frame.locator('#cargo-notice');
  const contract = frame.locator('#contract-status');
  const bento = '船医便当 · 吃饱啦，便当挂闲鱼折现 +150 分';
  const mail = '飞鱼溜了 · 带走 18 枚晶片，共 130 经验';
  const long = '船壳抢修完毕！救援艇耐久 +20%，随船焊工顺手给你热了口汤！';
  const countdown = '神秘 648 货柜 · 剩 18 秒 · 还需 3.5 秒';
  const lines = (node: Element) => {
    const area = node.closest('.flight-status')!.getBoundingClientRect();
    const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const output: string[] = [];
    let y = -Infinity;
    for (let item = text.nextNode(); item; item = text.nextNode()) {
      const copy = item.textContent!;
      for (let i = 0; i < copy.length; i++) {
        range.setStart(item, i);
        range.setEnd(item, i + 1);
        const r = range.getBoundingClientRect();
        if (r.width < 0.1 && !copy[i].trim()) continue;
        if (r.left < area.left - 1 || r.right > area.right + 1 || r.bottom > innerHeight + 1)
          throw Error('Unreadable HUD text');
        if (Math.abs(r.top - y) > 4) {
          output.push('');
          y = r.top;
        }
        output[output.length - 1] += copy[i];
      }
    }
    return output;
  };
  await contract.evaluate(writeHarborHint, countdown);
  await notice.evaluate(writeHarborHint, bento);
  expect(await notice.evaluate(lines)).toEqual([bento]);
  await page.setViewportSize({ width: 480, height: 320 });
  await expect
    .poll(() => notice.evaluate(lines))
    .toEqual(['船医便当 · 吃饱啦，', '便当挂闲鱼折现 +150 分']);
  expect((await contract.evaluate(lines)).join('|')).toContain('3.5 秒');
  await notice.evaluate(writeHarborHint, mail);
  const shortLines = (await notice.evaluate(lines)).join('|');
  expect(shortLines).toContain('18 枚晶片');
  expect(shortLines).toContain('130 经验');
  await notice.evaluate(writeHarborHint, long);
  const longLines = await notice.evaluate(lines);
  expect(longLines.length).toBeGreaterThan(1);
  expect(longLines.join('')).toEqual(long);
  expect(longLines.join('|')).toContain('耐久 +20%');
  expect(await notice.textContent()).toBe(long);
  await notice.evaluate(writeHarborHint, '错峰谷电到账！<think> 深度思考直接拉满！');
  await expect(notice).toContainText('<think>');
  await expect(notice.locator('think')).toHaveCount(0);
  await notice.evaluate(writeHarborHint, '');
  await expect(notice).toBeHidden();
});

for (const [width, height] of [
  [1344, 900],
  [844, 390],
  [390, 844],
] as const) {
  test(
    'claims one harbor honor by hand and keeps the other reminder at ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height });
      const history = {
        clears: {},
        badges: ['express_a10', 'voyage_a20', 'escort_3'],
        claimed_badges: ['escort_3'],
      };
      const posts: string[] = [];
      let confirm!: () => void;
      const waiting = new Promise<void>((resolve) => {
        confirm = resolve;
      });
      page.on('request', (request) => {
        if (new URL(request.url()).pathname.endsWith('/badge-claims')) {
          expect(request.method()).toBe('POST');
          expect(request.postDataJSON()).toEqual({ badge: 'express_a10' });
          posts.push(request.headers()['idempotency-key']);
        }
      });
      const { frame, starts } = await setup(page, 'light', false, undefined, history);
      await page.route('**/api/games/bluewhale/badge-claims', async (route) => {
        if (posts.length === 1) return route.abort('failed');
        await waiting;
        history.claimed_badges.push('express_a10');
        return route.fulfill({ json: { badge: 'express_a10', donation_credit: '10' } });
      });
      const shelf = frame.locator('#honors');
      const due = shelf.locator('button.is-unclaimed');
      const medal = shelf.getByRole('button', { name: /破晓流星/ });
      const dialog = frame.getByRole('dialog');
      const back = dialog.getByRole('button', { name: '回到港口' });
      const claim = dialog.getByRole('button', { name: /领取/ });
      await expect(due).toHaveCount(2);
      await medal.scrollIntoViewIfNeeded();
      await expect(medal).toHaveAccessibleName(/回馈待领取/);
      await expect
        .poll(() =>
          medal
            .locator('.honor-art')
            .evaluate((el) => parseFloat(getComputedStyle(el, '::after').width)),
        )
        .toBeGreaterThan(4);
      await screenshot(page, 'honors-' + width);
      await shelf.getByRole('button', { name: /一矢穿潮/ }).click();
      await expect(dialog.getByRole('status')).toContainText('解锁后可领取 10 捐赠回馈');
      await expect(claim).toHaveCount(0);
      await back.click();
      await shelf.getByRole('button', { name: /万家归航/ }).click();
      await expect(dialog.getByRole('status')).toHaveText('已领取 10 捐赠回馈');
      await expect(claim).toHaveCount(0);
      await back.click();
      await medal.click();
      await expect(claim).toHaveText('领取 10 捐赠回馈');
      await expect(claim).toBeInViewport({ ratio: 0.99 });
      // The sticky outer header can hide the title even when the button
      // and dialog are fully inside the iframe.
      const headerBottom = await page
        .locator('.nb-user-header')
        .evaluate((el) => el.getBoundingClientRect().bottom);
      await expect
        .poll(async () => (await dialog.boundingBox())?.y ?? -1)
        .toBeGreaterThanOrEqual(headerBottom - 1);
      await expect(back).toBeInViewport({ ratio: 0.99 });
      await screenshot(page, 'honor-claim-' + width);
      expect(posts).toHaveLength(0);
      await claim.click();
      await expect(claim).toHaveText('重试领取');
      await expect(due).toHaveCount(2);
      await page.keyboard.press('Escape');
      await expect(medal).toBeFocused();
      await medal.click();
      await claim.click();
      await expect(claim).toBeDisabled();
      await expect.poll(() => posts.length).toBe(2);
      expect(posts[0]).toBeTruthy();
      expect(posts[1]).toBe(posts[0]);
      await expect(due).toHaveCount(2);
      if (width === 390) {
        await back.click();
        await medal.click();
        await expect(claim).toBeDisabled();
      }
      confirm();
      await expect(dialog.getByRole('status')).toHaveText(
        width === 390 ? '已领取 10 捐赠回馈' : '+10 捐赠回馈 · 已入账',
      );
      await expect(claim).toHaveCount(0);
      await expect(due).toHaveCount(1);
      await screenshot(page, 'honor-paid-' + width);
      await back.click();
      await expect(medal).toBeFocused();
      await page.reload();
      await expect(medal).toHaveAccessibleName(/回馈已领取/);
      await expect(due).toHaveCount(1);
      await expect(due).toHaveAccessibleName(/四海长明/);
      expect(posts).toHaveLength(2);
      expect(starts).toEqual([]);
      if (width === 844) {
        await frame.locator('#challenge').click();
        await expect(frame.locator('#sheet-title')).toBeVisible();
        await expect
          .poll(async () => (await frame.locator('#sheet').boundingBox())?.y ?? -1)
          .toBeGreaterThanOrEqual(headerBottom - 1);
        await screenshot(page, 'honor-challenge-landscape');
      }
    },
  );
}

test('a failed sprite stays retryable across mode changes and a restored page can still sail', async ({
  page,
}) => {
  const loads = new Map<string, number>();
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/assets/bluewhale/')) loads.set(path, (loads.get(path) ?? 0) + 1);
  });
  await page.route('**/assets/bluewhale/diver.webp', (route) => route.abort(), { times: 1 });
  const { frame, start, starts } = await setup(page, 'dark');
  await expect(start).toHaveText('重新载入游戏资源');
  await frame.locator('[data-mode="voyage"]').click();
  await expect(start).toBeEnabled();
  await expect(start).toHaveText('重新载入游戏资源');
  await start.click();
  await expect(start).toHaveText('出航');
  await expect(start).toBeEnabled();
  await expect(frame.locator('[data-mode="voyage"]')).toHaveAttribute('aria-pressed', 'true');
  expect(starts).toHaveLength(0);
  expect(loads.get('/assets/bluewhale/diver.webp')).toBe(2);
  expect(loads.get('/assets/bluewhale/stride-a.webp')).toBe(1);
  expect(
    await frame.locator('.portrait img').evaluate((img: HTMLImageElement) => img.naturalWidth),
  ).toBeGreaterThan(0);
  const cycle = () =>
    start.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
  await cycle();
  await start.click();
  await expect(frame.locator('#hud')).toBeVisible();
  await cycle();
  await expect(frame.locator('#resume-view')).toBeVisible();
  await frame.locator('#resume-view').click();
  await expect(frame.locator('#timer')).not.toHaveText('00:00');
  expect(starts).toHaveLength(1);
  expect(await page.pageErrors()).toEqual([]);
});

test('replacement keeps the sealed ticket after a failed purchase and asks again at the new price', async ({
  page,
}) => {
  const saved: Voyage = {
    id: 'bw_' + 'B'.repeat(21) + 'A',
    mode: 'endless',
    challenge: 17,
    segment: 4,
    seed: 42,
    status: 'sealed',
    score: 392,
    reward: '0',
    first_clear: false,
    first_clear_reward: '5000',
    endless_first_clear_reward: '1000',
    payment: { game: '100', general: '0' },
  };
  const { frame, start, starts, snapshot } = await setup(page, 'light', false, {
    current: null,
    sealed: [saved],
    closures: [],
  });
  const orders: unknown[] = [];
  await page.route('**/api/games/bluewhale/sessions**', (route) => {
    expect(new URL(route.request().url()).search).toBe('?rules=3');
    const payload = route.request().postDataJSON();
    orders.push(payload);
    if (orders.length === 1)
      return route.fulfill({
        status: 402,
        json: { error: { code: 'insufficient_balance', message: '积分不足' } },
      });
    if (orders.length === 2) {
      snapshot.bluewhale.price = '102.125';
      return route.fulfill({
        status: 409,
        json: { error: { code: 'ticket_price_increased', message: 'ticket price increased' } },
      });
    }
    return route.fallback();
  });
  await frame.locator('[data-mode="voyage"]').click();
  await expect(frame.locator('#terms')).toContainText('无尽深潜 A17 可免费续玩');
  await start.click();
  const existing = frame.locator('.ticket-option').first();
  await expect(existing).toContainText('首次深潜达标 1000 通用积分');
  await expect(existing).not.toContainText('标准首通');
  const restart = frame.locator('[data-action="discard-save"]');
  await screenshot(page, 'sealed-endless');
  await restart.click();
  await expect(frame.locator('#checkpoint-status')).toContainText('积分不足');
  await expect(frame.locator('[data-action="continue-save"]')).toBeEnabled();
  await restart.click();
  await expect(frame.locator('#record')).toContainText('门票已涨价');
  await expect(frame.locator('#terms')).toContainText('重开 102.125 积分');
  expect(orders).toHaveLength(2);
  await start.click();
  await expect(frame.locator('.ticket-option').last()).toContainText(
    '新开标准航次 A0 · 门票 102.125 积分',
  );
  await restart.click();
  await expect(frame.locator('#hud')).toBeVisible();
  expect(orders).toEqual(
    ['100', '100', '102.125'].map((expected_price) => ({
      mode: 'voyage',
      challenge: 0,
      expected_price,
      replace: { id: saved.id, segment: 4 },
    })),
  );
  expect(starts).toHaveLength(1);
});

test('voyage controls, refresh recovery, and purchase and settlement retries', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // A laptop may have a touchscreen as well as a mouse.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 10 });
  });
  const { frame, start, starts, abandon, ranks } = await setup(page, 'light', true);
  await expect(frame.locator('[data-mode]').first()).toHaveAttribute('data-mode', 'express');
  await expect(frame.locator('[data-mode="express"]')).toHaveAttribute('aria-pressed', 'true');
  // The harbor has no React root. Shared utilities must not run station startup here.
  expect(await page.pageErrors()).toEqual([]);
  await expect(frame.locator('#fullscreen')).toBeVisible();
  await screenshot(page, 'desktop-lobby');
  const manual = page.getByRole('button', { name: '航行手册', exact: true });
  await manual.click();
  await expect(frame.locator('#sheet-title')).toHaveText('航行手册');
  await frame.locator('[data-action="close"]').click();
  await expect(manual).toBeFocused();
  const atlas = frame.getByRole('button', { name: '敌情图鉴' });
  await atlas.click();
  await expect(frame.locator('#foe-select option')).toHaveCount(30);
  await frame.getByRole('button', { name: '返回港口' }).click();
  await expect(atlas).toBeFocused();
  await frame.locator('#fullscreen').click();
  await expect(frame.locator('#fullscreen')).toHaveText('退出全屏');
  await frame.locator('#help').click();
  await expect(frame.locator('#sheet-title')).toHaveText('航行手册');
  await page.keyboard.press('Escape');
  await expect(frame.locator('#help')).toBeFocused();
  await frame.locator('#fullscreen').click();
  await expect(frame.locator('#fullscreen')).toHaveText('全屏');
  await expect(frame.locator('#help')).toBeHidden();
  await frame.locator('[data-mode="voyage"]').click();
  await expect(frame.locator('#terms')).toContainText('5000');
  await start.click();
  await expect(start).toContainText('重试');
  await start.click();
  await expect(frame.locator('#hud')).toBeVisible();
  expect(starts).toHaveLength(2);
  expect(starts[0]).toBeTruthy();
  expect(starts[1]).toBe(starts[0]);
  await page.keyboard.down('ArrowRight');
  await page.keyboard.press('Space');
  await expect(frame.locator('#timer')).not.toHaveText('00:00');
  await page.keyboard.up('ArrowRight');
  await page.keyboard.press('KeyP');
  await expect(frame.locator('#sheet-title')).toHaveText('航行暂停');
  await expect(manual).toHaveCount(0);
  const time = await frame.locator('#timer').textContent();
  await page.reload();
  await expect(start).toHaveText('返回本航次');
  await start.click();
  await expect(frame.locator('#hud')).toBeVisible();
  await expect(frame.locator('#timer')).not.toHaveText('00:00');
  expect(time).not.toBe('00:00');
  expect(starts).toHaveLength(2);
  await screenshot(page, 'desktop-battle');
  await frame.locator('#pause').click();
  await frame.locator('[data-action="leave"]').click();
  await frame.locator('[data-action="retire"]').click();
  await expect(frame.locator('#retry')).toBeVisible();
  await frame.locator('#retry').click();
  await expect(frame.locator('#receipt')).toContainText('本局无积分奖励');
  await expect(manual).toHaveCount(0);
  expect(abandon).toHaveLength(2);
  expect(abandon[0]).toBeTruthy();
  expect(abandon[1]).toBe(abandon[0]);
  // Tab from the adjacent replay action onto return. Space may still be held from a dash.
  await frame.locator('#again').press('Tab');
  const homeward = frame.locator('#homeward');
  await expect(homeward).toBeFocused();
  await page.keyboard.press('Space');
  await expect(frame.locator('#finish')).toBeVisible();
  await expect(frame.locator('#receipt')).toContainText('本局无积分奖励');
  await expect(homeward).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(start).toBeVisible();
  await expect(manual).toBeVisible();
  await page.locator('#game-rankings').getByText('标准航次', { exact: true }).click();
  await expect.poll(() => ranks).toContain('voyage');
});

for (const [recording, track] of [
  ['voyage-42', 'win'],
  ['express-idle-42', 'draw'],
] as const) {
  test(
    'plays the ' + track + ' arrangement on the ' + recording + ' result screen',
    async ({ page }) => {
      const game: Pick<Voyage, 'mode' | 'seed' | 'score'> & { body: ReplayBody } = JSON.parse(
        readFileSync('../internal/game/bluewhale/replay/testdata/' + recording + '.json', 'utf8'),
      );
      const current: Voyage = {
        id: 'bw_' + 'a'.repeat(22),
        mode: game.mode,
        seed: game.seed,
        status: 'playing',
        score: 0,
        first_clear: false,
        reward: '0',
        first_clear_reward: '1000',
        payment: { general: '100', game: '0' },
      };
      await page.addInitScript(
        (saved) => sessionStorage.setItem('nb.bluewhale.voyage', JSON.stringify(saved)),
        { id: current.id, body: game.body },
      );
      const music: string[] = [];
      page.on('response', (response) => {
        const name = /\/harbor-([a-z]+)-[^/]+\.mp3$/.exec(response.url())?.[1];
        if (name && response.ok()) music.push(name);
      });
      const { frame, start } = await setup(page, 'light', false, { current, closures: [] });
      const standard = { first_clear: false, reward: '0', score: game.score };
      await page.route(/\/sessions\/[^/]+\/(checkpoint|finish)\?/, (route) => {
        expect(new URL(route.request().url()).search).toBe('?segment=0&rules=3');
        return route.fulfill({
          json:
            track === 'win'
              ? { ...current, standard, segment: 1 }
              : { ...current, status: 'failed', score: game.score },
        });
      });
      await start.click();
      await expect(frame.locator('#finish')).toBeVisible({ timeout: 15_000 });
      await expect.poll(() => music).toContain(track);
      expect(music).not.toContain(track === 'win' ? 'draw' : 'win');
      if (track === 'win') {
        await frame.locator('#dive').click();
        await expect(frame.locator('#hud')).toBeVisible();
        await expect.poll(() => music).toContain('battle');
      } else {
        await frame.locator('#homeward').click();
        await expect(start).toBeVisible();
        await expect.poll(() => music).toContain('lobby');
      }
      expect(await page.pageErrors()).toEqual([]);
    },
  );
}

test('keeps A20 and the rule preference from the harbor through pause, guide and leaderboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { frame, start, starts } = await setup(page, 'dark', false, undefined, {
    clears: { express: Array.from({ length: 20 }, (_, i) => i) },
    badges: ['express_a10'],
    claimed_badges: [],
  });
  await expect(frame.locator('#honors .is-earned')).toHaveCount(1);
  await frame.locator('#challenge').click();
  await frame.locator('[data-challenge-page="3"]').click();
  await frame.getByLabel('详版词条').check();
  await frame.locator('[data-level="20"]').click();
  await page.reload();
  await expect(frame.locator('#challenge-value')).toHaveText('A20');
  await page.getByRole('button', { name: '航行手册', exact: true }).click();
  await expect(frame.locator('.chip-guide li')).toHaveCount(6);
  await frame.locator('[data-action="modifiers"]').click();
  await expect(frame.getByLabel('详版词条')).toBeChecked();
  await page.keyboard.press('Escape');
  const reference = frame.locator('#sheet').getByRole('button', { name: '敌情图鉴' });
  await expect(frame.locator('#home')).toHaveJSProperty('inert', true);
  await reference.click();
  await frame.locator('#foe-select').selectOption('packet');
  await expect(frame.locator('#foe-guide')).toContainText('35 枚晶片');
  await expect(frame.locator('#foe-guide')).toContainText('唯一的解决办法是扌');
  await page.keyboard.press('Escape');
  await expect(reference).toBeFocused();
  await page.keyboard.press('Escape');
  await start.click();
  await expect(frame.locator('#sector')).toContainText('A20');
  await frame.locator('#pause').click();
  const timer = await frame.locator('#timer').innerText();
  await frame.locator('[data-action="modifiers"]').click();
  await expect(frame.locator('.voyage-rules [aria-current] b')).toHaveText('A20');
  await frame.locator('[data-challenge-page="2"]').click();
  await expect(frame.locator('.voyage-rules')).toContainText('本局按 A19 全员老手');
  await frame.locator('[data-challenge-page="1"]').click();
  await expect(frame.locator('.voyage-rules')).toContainText('本局按 A20 磨损加剧');
  await page.keyboard.press('Escape');
  await reference.click();
  await frame.locator('#foe-select').selectOption('boss');
  await expect(frame.locator('#foe-guide')).toContainText('整页退稿');
  await expect(frame.locator('#timer')).toHaveText(timer);
  await screenshot(page, 'a20-foe-guide');
  await frame.getByRole('button', { name: '回到暂停菜单' }).click();
  await frame.locator('[data-action="leave"]').click();
  await frame.locator('[data-action="retire"]').click();
  await frame.locator('#finish-rank').click();
  await expect(page.getByRole('button', { name: '航行手册', exact: true })).toHaveCount(0);
  await expect(page.locator('#game-rankings').getByLabel('进阶等级')).toHaveValue('20');
  await expect(page.locator('#game-rankings').getByLabel('总榜', { exact: true })).toBeChecked();
  expect(starts).toHaveLength(1);
  expect(await page.pageErrors()).toEqual([]);
});

test('replaying a recovered voyage uses its level and the price shown on the result screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const current: Voyage = {
    id: 'bw_' + 'D'.repeat(21) + 'A',
    mode: 'express',
    challenge: 17,
    seed: 42,
    status: 'playing',
    score: 0,
    reward: '0',
    first_clear: false,
    first_clear_reward: '1000',
    payment: { game: '100', general: '0' },
  };
  const { frame, start, starts, snapshot } = await setup(
    page,
    'light',
    false,
    { current, closures: [] },
    {
      clears: { express: Array.from({ length: 17 }, (_, i) => i) },
      badges: [],
      claimed_badges: [],
    },
  );
  await start.click();
  await expect(frame.locator('#timer')).not.toHaveText('00:00');
  await frame.locator('#pause').click();
  await frame.locator('[data-action="leave"]').click();
  await frame.locator('[data-action="retire"]').click();
  const again = frame.locator('#again');
  await expect(again).toHaveText('再开 A17 · 100 积分');
  snapshot.bluewhale.price = '12.125';
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(again).toHaveText('再开 A17 · 12.125 积分', { timeout: 15000 });
  const request = page.waitForRequest('**/api/games/bluewhale/sessions?rules=3');
  await again.click();
  expect((await request).postDataJSON()).toEqual({
    mode: 'express',
    challenge: 17,
    expected_price: '12.125',
  });
  await expect(frame.locator('#hud')).toBeVisible();
  expect(starts).toHaveLength(1);
});

test('reads challenge levels from the same upgrade hand and pause menu', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const current: Voyage = {
    id: 'bw_' + 'B'.repeat(21) + 'A',
    mode: 'express',
    challenge: 9,
    seed: 42,
    status: 'playing',
    score: 0,
    reward: '0',
    first_clear: false,
    first_clear_reward: '1250',
    payment: { game: '100', general: '0' },
  };
  const { frame, start, starts, abandon } = await setup(page, 'dark', false, {
    current,
    selectedID: current.id,
    closures: [],
  });
  // This seed reaches its first upgrade after 679 stationary ticks at this viewport.
  await page.evaluate((id) => {
    const ticks = 679;
    const body = {
      width: 1280,
      height: 720,
      retired: false,
      commands: btoa(String.fromCharCode(0, ticks & 255, ticks >> 8, 0, 0)),
    };
    sessionStorage.setItem('nb.bluewhale.voyage', JSON.stringify({ id, segment: 0, body }));
  }, current.id);
  await start.click();
  const cards = frame.locator('[data-pick]');
  await expect(cards).toHaveCount(3);
  const choices = await cards.allTextContents();
  const clock = frame.locator('#timer');
  const before = await clock.innerText();
  const openRules = frame.getByRole('button', { name: '进阶词条', exact: true });
  await openRules.press('Enter');
  await expect(frame.getByRole('heading', { name: '进阶词条' })).toBeFocused();
  await expect(frame.locator('.voyage-rules li')).toHaveCount(5);
  await expect(frame.locator('.voyage-rules [aria-current] b')).toHaveText('A9');
  await expect(frame.locator('.voyage-rules li').last()).toContainText('生命上限');
  await frame.locator('[data-challenge-page="0"]').press('Enter');
  await expect(frame.locator('.voyage-rules li').nth(4)).toContainText('本局由 A9 三人值班取代');
  await frame.locator('[data-challenge-page="3"]').click();
  await expect(frame.locator('[data-rule-level="17"]')).not.toContainText('35 枚');
  await frame.getByLabel('详版词条').check();
  await expect(frame.locator('[data-rule-level="17"]')).toContainText('35 枚');
  await expect(frame.locator('[data-rule-level="20"]')).toContainText('0.2 点');
  await page.keyboard.press('Digit2');
  await expect(frame.getByRole('heading', { name: '进阶词条' })).toBeVisible();
  await expect(clock).toHaveText(before);
  await screenshot(page, 'pick-challenge-rules');
  await frame.getByRole('button', { name: '回到选卡' }).click();
  await expect(openRules).toBeFocused();
  await expect(cards).toHaveText(choices);
  await page.keyboard.press('Digit2');
  // Orbit picks up the next chip eleven ticks later. Finish that hand before pausing.
  await expect(frame.locator('#sheet .explain')).toContainText('Lv.3');
  await expect(cards).not.toHaveText(choices);
  await page.keyboard.press('Digit1');
  await expect(frame.getByRole('heading', { name: '选择一项神装增幅' })).toBeHidden();
  await frame.locator('#pause').click();
  await openRules.click();
  await expect(frame.locator('.rules-heading')).toContainText('本局 A9');
  await expect(frame.getByLabel('详版词条')).toBeChecked();
  await expect(frame.locator('[data-rule-level="10"]')).toContainText('0.1 点');
  await page.keyboard.press('Escape');
  await expect(frame.getByRole('heading', { name: '航行暂停' })).toBeVisible();
  await expect(openRules).toBeFocused();
  await frame.getByRole('button', { name: '继续航行' }).click();
  await expect(clock).not.toHaveText(before);
  expect(starts).toHaveLength(0);
  expect(abandon).toHaveLength(0);
});

test('recovers the saved ticket refund in the harbor while a different A4 voyage remains playable', async ({
  page,
}) => {
  const active: Voyage = {
    id: 'bw_' + 'A'.repeat(22),
    mode: 'voyage',
    challenge: 4,
    seed: 123,
    status: 'playing',
    score: 0,
    reward: '0',
    first_clear: false,
    first_clear_reward: '6000',
    endless_first_clear_reward: '7000',
    payment: { game: '100', general: '0' },
  };
  const paid: Voyage & RuleClosure = {
    ...active,
    id: 'bw_' + 'C'.repeat(21) + 'Q',
    mode: 'express',
    challenge: 6,
    status: 'cancelled',
    created_at: 1799999000,
    terminal_at: 1800000000,
    closure_reason: 'rules_changed',
    payment: { game: '76.125', general: '23.875' },
  };
  const free: Voyage & RuleClosure = {
    ...paid,
    id: 'bw_' + 'D'.repeat(21) + 'g',
    mode: 'voyage',
    challenge: 9,
    payment: { game: '0', general: '0' },
  };
  const { frame, start, starts, abandon } = await setup(page, 'light', false, {
    selectedID: paid.id,
    current: active,
    closures: [free, paid],
  });
  const refundPanel = page.getByRole('region', { name: '航次结案', exact: true });
  const recovered = refundPanel.getByRole('status');
  await expect(recovered).toContainText('急速 A6');
  await expect(recovered).toContainText('航行规则已更新');
  await expect(recovered).toContainText('游戏积分 76.125 积分 · 通用积分 23.875 积分');
  const inside = frame.locator('#record');
  await expect(inside).toBeVisible();
  await expect(inside).toContainText('急速航次 A6 · 航次已取消');
  await expect(inside).toContainText('航行规则已更新');
  await expect(inside).toContainText('23.875 通用积分、76.125 游戏积分');

  await refundPanel.locator('summary').click();
  const tickets = refundPanel.getByRole('listitem');
  await expect(tickets).toHaveCount(2);
  await expect(tickets.filter({ hasText: '标准 A9' })).toContainText(
    '航行规则已更新。免费门票，无需退款。',
  );
  await expect(tickets.filter({ hasText: '急速 A6' })).toContainText(
    '游戏积分 76.125 积分 · 通用积分 23.875 积分',
  );
  await expect(page.locator('#harbor-last')).toContainText('标准 A4 · 航行中');
  await withEnlargedView(page, 320, 'both', async () => {
    await expectControlsInFrame(tickets, '.nb-fold');
    await expectControlsInFrame(refundPanel.locator('.game-money'), 'section');
    await expectWholeWords(tickets, '[0-9]+:[0-9]+|[0-9]+|积分');
    await expect(page.locator('#harbor-last')).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
    await refundPanel.locator('summary').press('Enter');
    await expect(tickets).toHaveCount(0);
    await refundPanel.locator('summary').press('Enter');
    await expect(tickets).toHaveCount(2);
    await expect(tickets.filter({ hasText: '急速 A6' })).toContainText(
      '游戏积分 76.125 积分 · 通用积分 23.875 积分',
    );
  });
  await expect(frame.locator('#challenge-value')).toHaveText('A4');
  await expect(start).toHaveText('返回本航次');
  await start.click();
  await expect(frame.locator('#hud')).toBeVisible();
  await expect(frame.locator('#timer')).not.toHaveText('00:00');
  expect(starts).toHaveLength(0);
  await frame.locator('#pause').click();
  await frame.locator('[data-action="leave"]').click();
  await frame.locator('[data-action="retire"]').click();
  await expect(frame.locator('#receipt')).toContainText('已返航');
  await frame.locator('#homeward').click();
  await expect(start).toHaveText('出航');
  await expect(inside).toBeEmpty();
  expect(abandon).toHaveLength(1);
  await expect(tickets.filter({ hasText: '急速 A6' })).toBeVisible();
});

test('a fresh browser finds a returned dive with its confirmed result and no ticket refund', async ({
  page,
}) => {
  const active: Voyage = {
    id: 'bw_' + 'A'.repeat(22),
    mode: 'escort',
    challenge: 0,
    seed: 8,
    status: 'playing',
    score: 0,
    reward: '0',
    first_clear: false,
    first_clear_reward: '500',
    payment: { game: '30', general: '0' },
  };
  const returned: Voyage & RuleClosure = {
    ...active,
    id: 'bw_' + 'B'.repeat(21) + 'Q',
    mode: 'endless',
    status: 'returned',
    challenge: 2,
    created_at: 1799999000,
    terminal_at: 1800000000,
    closure_reason: 'rules_changed',
    score: 3192,
    elapsed_centis: 64251,
    standard: { first_clear: true, score: 2312, reward: '100' },
  };
  await setup(page, 'dark', false, { current: active, closures: [returned] });
  const history = page.getByRole('region', { name: '航次结案' });
  await history.locator('summary').click();
  const row = history.getByRole('listitem');
  await expect(row).toContainText('无尽深潜 A2');
  await expect(row).toContainText('10:42.51 · 3192 分');
  await expect(row).toContainText('标准四班通关成绩保留');
  await expect(row).not.toContainText('退款');
  await expect(row).not.toContainText('已退还');
  await expect(page.locator('#harbor-last')).toContainText('护航救援 · 航行中');
  await screenshot(page, 'rule-closures-returned');
});

for (const when of ['loading', 'purchased'] as const) {
  test('keeps focus outside the harbor after leaving while ' + when, async ({ page }) => {
    const { frame, start, starts, abandon } = await setup(page, 'light');
    const path =
      when === 'loading'
        ? '**/assets/bluewhale/rules.wasm?rules=3'
        : '**/api/games/bluewhale/sessions?rules=3';
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      path,
      async (route) => {
        await pending;
        await route.fallback();
      },
      { times: 1 },
    );
    const sent = page.waitForRequest(path);
    try {
      await start.click();
      await sent;
      // Change focus through the actual browsing context, not a fabricated blur.
      await page.evaluate(() => {
        const input = document.createElement('input');
        input.id = 'outside-harbor';
        document.body.append(input);
        input.focus({ preventScroll: true });
      });
      await expect(page.locator('iframe.harbor-frame')).not.toHaveAttribute(
        'data-harbor-immersive',
        '',
      );
    } finally {
      release();
    }
    const outside = page.locator('#outside-harbor');
    if (when === 'loading') {
      await expect(start).toBeEnabled();
      await expect(outside).toBeFocused();
      expect(starts).toHaveLength(0);
      return;
    }
    const timer = frame.locator('#timer');
    const resume = frame.locator('#resume-view');
    await expect(resume).toBeVisible();
    await outside.press('Space');
    await expect(outside).toBeFocused();
    await expect(timer).toHaveText('00:00');
    await resume.click();
    await expect(timer).not.toHaveText('00:00');
    expect(starts).toHaveLength(1);
    expect(abandon).toHaveLength(0);
  });
}

test.describe('touch controls', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('resumes a tablet voyage in the page if fullscreen repeatedly takes focus', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1133, height: 650 });
    const { frame, start, starts, abandon } = await setup(page, 'dark');
    const box = page.locator('iframe.harbor-frame');
    const resume = frame.locator('#resume-view');
    const timer = frame.locator('#timer');
    await start.tap();
    await expect(frame.locator('#touchpad')).toBeVisible();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
    await box.evaluate((element: HTMLIFrameElement) => {
      const loseFocus = () => element.contentWindow!.dispatchEvent(new Event('blur'));
      const enter = element.requestFullscreen.bind(element);
      element.requestFullscreen = async () => {
        element.dataset.requests = String(Number(element.dataset.requests ?? 0) + 1);
        await enter();
        loseFocus();
      };
      loseFocus();
    });
    await expect(resume).toHaveText('在网页内继续');
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    await frame.locator('#resume-fullscreen').tap();
    await expect(box).toHaveAttribute('data-requests', '1');
    await expect(resume).toBeVisible();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    const paused = await timer.textContent();
    await resume.tap();
    await expect(timer).not.toHaveText(paused!);
    await expect(frame.locator('#touchpad')).toBeVisible();
    await expect(box).toHaveAttribute('data-harbor-immersive', '');
    await expect(box).toHaveAttribute('data-requests', '1');
    expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    expect(starts).toHaveLength(1);
    expect(abandon).toHaveLength(0);
  });

  test('ignores a late fullscreen grant after resuming on a shorter page', async ({ page }) => {
    await page.setViewportSize({ width: 1133, height: 650 });
    const { frame, start, starts } = await setup(page, 'dark');
    const box = page.locator('iframe.harbor-frame');
    const resume = frame.locator('#resume-view');
    const fullscreen = frame.locator('#resume-fullscreen');
    const timer = frame.locator('#timer');
    await start.tap();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
    await page.evaluate(() => document.exitFullscreen());
    await expect(resume).toBeVisible();
    await box.evaluate((element: HTMLIFrameElement) => {
      const enter = element.requestFullscreen.bind(element);
      element.requestFullscreen = () =>
        new Promise<void>((resolve, reject) => {
          element.addEventListener(
            'grant',
            () => {
              enter().then(() => {
                element.dataset.late = 'granted';
                resolve();
              }, reject);
            },
            { once: true },
          );
        });
    });
    await fullscreen.tap();
    await expect(frame.locator('#touchpad')).toBeVisible();
    await box.evaluate((element: HTMLIFrameElement) =>
      element.contentWindow!.dispatchEvent(new Event('blur')),
    );
    await expect(resume).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    for (const button of [resume, fullscreen]) {
      await expect
        .poll(async () => {
          const rect = await button.boundingBox();
          return rect && rect.y >= 0 && rect.y + rect.height <= 390;
        })
        .toBe(true);
    }
    await resume.tap();
    await expect(frame.locator('#touchpad')).toBeVisible();
    const paused = await timer.textContent();
    await box.evaluate((element) => element.dispatchEvent(new Event('grant')));
    await expect(box).toHaveAttribute('data-late', 'granted');
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    await expect(timer).not.toHaveText(paused!);
    await expect(frame.locator('#touchpad')).toBeVisible();
    expect(starts).toHaveLength(1);
  });

  test('uses the enlarged dash target while steering and releases a cancelled gesture', async ({
    page,
  }) => {
    const width = 1133,
      height = 650;
    await page.setViewportSize({ width, height });
    const { frame, start, starts } = await setup(page, 'dark');
    const gestureAllowed = () =>
      frame
        .locator('#touchpad')
        .evaluate((pad) =>
          pad.dispatchEvent(new Event('gesturestart', { bubbles: true, cancelable: true })),
        );
    expect(await gestureAllowed()).toBe(true);
    await start.tap();
    await expect(frame.locator('#touchpad')).toBeVisible();
    expect(await gestureAllowed()).toBe(false);
    const dash = frame.locator('#dash');
    const bounds = await dash.boundingBox();
    if (!bounds) throw new Error('Dash must be visible');
    expect(bounds.width).toBeGreaterThanOrEqual(128);
    expect(bounds.height).toBeGreaterThanOrEqual(76);
    expect(width - bounds.x - bounds.width).toBeGreaterThanOrEqual(24);
    expect(height - bounds.y - bounds.height).toBeGreaterThanOrEqual(24);
    const cdp = await page.context().newCDPSession(page);
    const left = { id: 1, x: 90, y: height - 100 };
    const moved = { ...left, x: 180, y: left.y - 40 };
    const right = { id: 2, x: bounds.x + 12, y: bounds.y + 12 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [left] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [moved] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [moved, right] });
    await expect(dash).toHaveAttribute('aria-disabled', 'true');
    await expect(frame.locator('#stick')).toBeVisible();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(frame.locator('#stick')).toBeHidden();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [left] });
    await expect(frame.locator('#stick')).toBeVisible();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await frame.locator('#pause').tap();
    await expect(frame.locator('#sheet-title')).toHaveText('航行暂停');
    expect(await gestureAllowed()).toBe(true);
    expect(starts).toHaveLength(1);
  });

  test('leaving fullscreen cancels an unbilled launch and suspends a ticket already in flight', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    const { start, frame, starts } = await setup(page, 'dark');
    const iframe = page.locator('iframe.harbor-frame');
    const exitWhilePending = async (path: string) => {
      let continueRequest!: () => void;
      const gate = new Promise<void>((resolve) => {
        continueRequest = resolve;
      });
      await page.route(
        path,
        async (route) => {
          await gate;
          await route.fallback();
        },
        { times: 1 },
      );
      const sent = page.waitForRequest(path);
      try {
        await start.tap();
        await sent;
        await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
        await page.evaluate(() => document.exitFullscreen());
        await expect(iframe).not.toHaveAttribute('data-harbor-immersive', '');
      } finally {
        continueRequest();
      }
    };
    await exitWhilePending('**/assets/bluewhale/rules.wasm?rules=3');
    await expect(start).toBeEnabled();
    expect(starts).toHaveLength(0);
    await exitWhilePending('**/api/games/bluewhale/sessions?rules=3');
    await expect(frame.locator('#resume-view')).toBeVisible();
    await expect(frame.locator('#timer')).toHaveText('00:00');
    await frame.locator('#resume-view').tap();
    await expect(iframe).toHaveAttribute('data-harbor-immersive', '');
    await expect(frame.locator('#timer')).not.toHaveText('00:00');
    expect(starts).toHaveLength(1);
  });
  for (const native of [true, false]) {
    test(
      'requires landscape and explicit resume with ' +
        (native ? 'native fullscreen' : 'viewport fallback'),
      async ({ page }) => {
        if (!native) {
          await page.addInitScript(() => {
            HTMLElement.prototype.requestFullscreen = () =>
              Promise.reject(new Error('Fullscreen unavailable'));
          });
        }
        const { frame, start, starts } = await setup(page, 'dark');
        const mode = native ? 'native' : 'fallback';
        const iframe = page.locator('iframe.harbor-frame');
        await expect(frame.locator('#landscape-hint')).toBeVisible();
        // The page may scroll, but the badge shelf should fit inside the initial lobby.
        await expect(
          frame
            .locator('#honors')
            .evaluate(
              (shelf) =>
                shelf.getBoundingClientRect().bottom <=
                shelf.ownerDocument.documentElement.clientHeight,
            ),
        ).resolves.toBe(true);
        await screenshot(page, 'mobile-' + mode + '-portrait-lobby');
        // A landscape-shaped embed on a portrait phone must still guard ticket purchases.
        const landscapeEmbed = await page.addStyleTag({
          content: '.harbor-frame { height: 270px }',
        });
        await start.tap();
        await expect(frame.locator('#view-title')).toHaveText('请横屏出航');
        expect(starts).toHaveLength(0);
        await landscapeEmbed.evaluate((el) => {
          el.parentNode?.removeChild(el);
        });
        await screenshot(page, 'mobile-' + mode + '-portrait-block');
        await page.setViewportSize({ width: 844, height: 390 });
        await expect(frame.locator('#rotate')).toBeHidden();
        await start.tap();
        await expect(frame.locator('#touchpad')).toBeVisible();
        await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(native);
        await expect(iframe).toHaveAttribute('data-harbor-immersive', '');
        const surface = await iframe.boundingBox();
        expect(surface?.x).toBe(0);
        expect(surface?.y).toBe(0);
        expect(surface?.width).toBe(844);
        expect(surface?.height).toBe(390);
        const scroll = () => page.evaluate(() => window.scrollY);
        const before = await scroll();
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: 16, y: 285 }],
        });
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: 58, y: 193 }],
        });
        await expect(frame.locator('#stick')).toBeVisible();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        expect(await scroll()).toBe(before);
        await frame.locator('#dash').tap();
        await expect(frame.locator('#dash')).toHaveAttribute('aria-disabled', 'true');
        const timer = frame.locator('#timer');
        await expect(timer).not.toHaveText('00:00');
        const exitLabel = native ? '退出全屏' : '退出战场视图';
        await expect(frame.locator('#exit-view')).toHaveText(exitLabel);
        await screenshot(page, 'mobile-' + mode + '-landscape-battle');
        const tapWhileSteering = async (selector: string) => {
          const rect = await frame.locator(selector).boundingBox();
          if (!rect) throw new Error('HUD button is outside the viewport');
          // The lower contact ID releases the right thumb while the stick is still held.
          const stick = { id: 7, x: 92, y: 251 };
          const thumb = { id: 1, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [stick] });
          await expect(frame.locator('#stick')).toBeVisible();
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [stick, thumb],
          });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        await tapWhileSteering('#pause');
        await expect(frame.locator('#sheet-title')).toHaveText('航行暂停');
        await frame.getByRole('button', { name: '进阶词条', exact: true }).tap();
        await expect(frame.locator('.rules-heading')).toContainText('本局 A0');
        const rows = frame.locator('.voyage-rules li');
        await expect(rows.first()).toBeInViewport({ ratio: 0.99 });
        await expect(rows.last()).toBeInViewport({ ratio: 0.99 });
        const back = frame.getByRole('button', { name: '回到暂停菜单' });
        await expect(back).toBeInViewport({ ratio: 0.99 });
        await expect(
          frame.locator('.rules-heading').getByRole('button', { name: exitLabel, exact: true }),
        ).toBeInViewport({ ratio: 0.99 });
        await screenshot(page, 'mobile-' + mode + '-challenge-rules');
        await back.tap();
        await expect(frame.locator('#sheet-title')).toHaveText('航行暂停');
        await expect(frame.locator('[data-action="exit-view"]')).toHaveText(exitLabel);
        await frame.locator('[data-action="close"]').tap();
        // Leaving the fixed frame must not activate the station toolbar underneath the button.
        await frame.locator('#exit-view').tap();
        await expect(frame.locator('#resume-view')).toBeVisible();
        await expect(page.getByRole('dialog', { name: '装扮' })).toBeHidden();
        await frame.locator('#resume-view').tap();
        await expect(frame.locator('#touchpad')).toBeVisible();
        await tapWhileSteering('#exit-view');
        await expect(frame.locator('#resume-view')).toBeVisible();
        await expect(iframe).not.toHaveAttribute('data-harbor-immersive', '');
        await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
        await screenshot(page, 'mobile-' + mode + '-exit-paused');
        const frozen = await timer.textContent();
        await page.waitForTimeout(1150);
        await expect(timer).toHaveText(frozen!);
        await frame.locator(native ? '#resume-fullscreen' : '#resume-view').tap();
        await expect(timer).not.toHaveText(frozen!);
        if (native) {
          await page.evaluate(() => document.exitFullscreen());
          await expect(frame.locator('#resume-view')).toBeVisible();
          await frame.locator('#resume-view').tap();
          await expect(frame.locator('#touchpad')).toBeVisible();
          expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(false);
        }
        const rotate = (width: number, height: number) =>
          cdp.send('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: true,
            screenWidth: width,
            screenHeight: height,
            screenOrientation: {
              type: width > height ? 'landscapePrimary' : 'portraitPrimary',
              angle: width > height ? 90 : 0,
            },
          });
        await rotate(390, 844);
        await expect(frame.locator('#rotate')).toBeVisible();
        await expect(frame.locator('#resume-view')).toBeHidden();
        await expect(iframe).not.toHaveAttribute('data-harbor-immersive', '');
        await rotate(844, 390);
        await expect(frame.locator('#resume-view')).toBeVisible();
        await expect(frame.locator('#touchpad')).toBeHidden();
        await frame.locator('#resume-view').tap();
        await expect(frame.locator('#touchpad')).toBeVisible();
        expect(starts).toHaveLength(1);
        await cdp.detach();
      },
    );
  }
});

for (const [width, height, theme] of [
  [1440, 900, 'dark'],
  [390, 844, 'light'],
] as const) {
  test('lobby and entry terms at ' + width + ' in ' + theme, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { frame } = await setup(page, theme);
    await expect(frame.locator('#terms')).toContainText('1000 通用积分');
    expect(
      await frame.locator('#start').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      }),
    ).toBe(true);
    await screenshot(page, width + '-' + theme + '-lobby');
  });
}
