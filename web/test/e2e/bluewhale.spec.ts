import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from './test';
import { mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import type { Voyage } from '../../src/user/games/bluewhale/platform';

async function setup(page: Page, theme: 'light' | 'dark', failFirstStart = false) {
  await page.addInitScript((theme) => {
    localStorage.setItem('nb.lang', 'zh');
    localStorage.setItem('nb.theme', theme);
  }, theme);
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const snapshot = gamesSnapshotWire();
  snapshot.bluewhale.enabled = true;
  let voyage: Voyage | null = null;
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
    if (url.pathname.endsWith('/session')) return route.fulfill({ json: voyage });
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
  const { frame, start, starts, abandon, ranks } = await setup(page, 'light', true);
  await expect(frame.locator('[data-mode]').first()).toHaveAttribute('data-mode', 'express');
  await expect(frame.locator('[data-mode="express"]')).toHaveAttribute('aria-pressed', 'true');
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
  await frame.locator('#homeward').click();
  await page.locator('#game-rankings').getByText('标准', { exact: true }).click();
  await expect.poll(() => ranks).toContain('voyage');
});

test.describe('touch controls', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('rotate before entry and pause the clock on returning to portrait', async ({ page }) => {
    const { frame, start, starts } = await setup(page, 'dark');
    await screenshot(page, 'phone-lobby');
    await start.tap();
    await expect(frame.locator('#record')).toContainText('横屏');
    expect(starts).toHaveLength(0);
    await page.setViewportSize({ width: 844, height: 390 });
    await start.tap();
    await expect(frame.locator('#touchpad')).toBeVisible();
    const pad = await frame.locator('#touchpad').boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const x = pad!.x + pad!.width * 0.3,
      y = pad!.y + pad!.height * 0.65;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + 48, y: y - 6 }],
    });
    await expect(frame.locator('#stick')).toBeVisible();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await frame.locator('#dash').tap();
    await expect(frame.locator('#dash')).toHaveAttribute('aria-disabled', 'true');
    await expect(frame.locator('#timer')).not.toHaveText('00:00');
    await screenshot(page, 'phone-battle');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(frame.locator('#rotate')).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(frame.locator('#sheet-title')).toHaveText('航行暂停');
    const time = await frame.locator('#timer').textContent();
    await expect(frame.locator('#timer')).toHaveText(time!);
    await frame.locator('[data-action="close"]').tap();
    await expect(frame.locator('#timer')).not.toHaveText(time!);
    expect(starts).toHaveLength(1);
  });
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
