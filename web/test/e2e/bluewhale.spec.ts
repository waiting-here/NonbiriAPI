import { mkdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from './test';
import { mockJson, mockPublicConfig, mockRoleSession, userSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import type { RuleClosure, Voyage } from '../../src/user/games/bluewhale/platform';
import type { ReplayBody } from '../../src/user/games/bluewhale/harbor/replay';

async function setup(
  page: Page,
  theme: 'light' | 'dark',
  failFirstStart = false,
  recovery?: { current: Voyage; selectedID?: string; closures: (Voyage & RuleClosure)[] },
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
          sealed: [],
          progress: { clears: {}, badges: [] },
          pending_closure: recovery?.closures.find(
            (refund) => refund.id === url.searchParams.get('pending_id'),
          ),
        },
      });
    }
    if (url.pathname.endsWith('/rule-closures'))
      return route.fulfill({ json: { items: recovery?.closures ?? [], next_cursor: null } });
    if (url.pathname.endsWith('/sessions')) {
      const mode = route.request().postDataJSON().mode;
      starts.push(route.request().headers()['idempotency-key']);
      voyage ??= {
        id: 'bw_' + 'a'.repeat(22),
        mode,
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
  return { frame, start, starts, abandon, ranks };
}
async function screenshot(page: Page, name: string) {
  const dir = process.env.NONBIRI_VISUAL_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: dir + '/bluewhale-' + name + '.png' });
}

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
  await frame.locator('#fullscreen').click();
  await expect(frame.locator('#fullscreen')).toHaveText('退出全屏');
  await frame.locator('#fullscreen').click();
  await expect(frame.locator('#fullscreen')).toHaveText('全屏');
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
      await page.route(/\/sessions\/[^/]+\/(checkpoint|finish)\?/, (route) =>
        route.fulfill({
          json:
            track === 'win'
              ? { ...current, standard, segment: 1 }
              : { ...current, status: 'failed', score: game.score },
        }),
      );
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
  await expect(frame.locator('.voyage-rules li')).toHaveCount(11);
  await expect(frame.locator('.voyage-rules [aria-current] b')).toHaveText('A9');
  await expect(frame.locator('.voyage-rules li').nth(4)).toContainText('本局由 A9 三人值班取代');
  await expect(frame.locator('.voyage-rules li').last()).toContainText('生命上限');
  await page.keyboard.press('Digit2');
  await expect(frame.getByRole('heading', { name: '进阶词条' })).toBeVisible();
  await expect(clock).toHaveText(before);
  await screenshot(page, 'pick-challenge-rules');
  await frame.getByRole('button', { name: '回到选卡' }).click();
  await expect(openRules).toBeFocused();
  await expect(cards).toHaveText(choices);
  await page.keyboard.press('Digit2');
  // The same pickup grants a second upgrade. Finish the new hand before pausing.
  await expect(frame.locator('#sheet .explain')).toContainText('Lv.3');
  await expect(cards).not.toHaveText(choices);
  await page.keyboard.press('Digit1');
  await expect(frame.getByRole('heading', { name: '选择一项神装增幅' })).toBeHidden();
  await frame.locator('#pause').click();
  await openRules.click();
  await expect(frame.locator('.rules-heading')).toContainText('本局 A9');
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

test.describe('touch controls', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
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
        await frame.locator('.voyage-rules li').last().scrollIntoViewIfNeeded();
        await expect(frame.locator('.voyage-rules li').last()).toBeInViewport();
        const back = frame.getByRole('button', { name: '回到暂停菜单' });
        await expect(back).toBeInViewport();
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
        await frame.locator('#resume-view').tap();
        await expect(timer).not.toHaveText(frozen!);
        if (native) {
          await page.evaluate(() => document.exitFullscreen());
          await expect(frame.locator('#resume-view')).toBeVisible();
          await frame.locator('#resume-view').tap();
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
