import { clickDisclosure } from '../controls';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { GamesConfig } from '../../src/admin/features/operations/economy';
import type { Voyage } from '../../src/user/games/bluewhale/platform';
import { creditsToMilli } from '../../src/user/games/common/strict';

type Cookie = { Name: string; Value: string };
interface Fixture {
  admin_url: string;
  user_url: string;
  admin_cookie: Cookie;
  management: { current_user: { cookie: Cookie } };
}
type Config = Pick<GamesConfig, 'revision' | 'master_enabled' | 'bluewhale'>;
type Wallets = { balance: string; game_balance: string };

test.skip(process.env.NONBIRI_MANAGEMENT_BROWSER !== '1', 'Requires the management fixture.');
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test('a returning player claims an old honor and a paid retired voyage records no new clear', async ({
  browser,
  request,
}) => {
  const fixture: Fixture = JSON.parse(
    await readFile(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8'),
  );
  // This ordinary player is independent of the export and audit-wallet fixtures.
  const cookie = fixture.management.current_user.cookie;
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    reducedMotion: 'reduce',
  });
  await context.addCookies([
    {
      name: cookie.Name,
      value: cookie.Value,
      domain: new URL(fixture.user_url).hostname,
      path: '/api',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await context.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  const configPath = '/admin/api/games/config';
  const base = '/api/games/bluewhale';
  async function config(patch?: Partial<Config> & { expected_revision: string }): Promise<Config> {
    const result = await request.fetch(fixture.admin_url + configPath, {
      method: patch ? 'PATCH' : 'GET',
      data: patch,
      headers: {
        Origin: fixture.admin_url,
        Cookie: fixture.admin_cookie.Name + '=' + fixture.admin_cookie.Value,
        ...(patch ? { 'Idempotency-Key': randomUUID() } : {}),
      },
    });
    expect(result.status(), await result.text()).toBe(200);
    return result.json();
  }
  async function read<T>(path: string): Promise<T> {
    const res = await context.request.get(fixture.user_url + path);
    expect(res.status(), await res.text()).toBe(200);
    return res.json();
  }
  const original = await config();
  let changed = false;
  try {
    expect(original.bluewhale.enabled).toBe(false);
    const page = await context.newPage();
    const frame = page.frameLocator('iframe.harbor-frame');
    const documentResponse = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/assets/bluewhale/harbor.html',
    );
    await page.goto(fixture.user_url + '/games/bluewhale');
    const csp = (await documentResponse).headers()['content-security-policy'];
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).toContain("frame-ancestors 'self'");
    await expect(frame.getByRole('button', { name: '暂未开放' })).toBeDisabled();

    const ticket = '2.125';
    const settings = {
      ...original.bluewhale,
      enabled: true,
      price: ticket,
      express_first_clear_reward_a4: '0.001',
      voyage_first_clear_reward_a8: '4111',
      endless_first_clear_reward_a8: '0',
      voyage_first_clear_reward_a17: '5117',
      endless_first_clear_reward_a17: '0.001',
      bossrush_first_clear_reward: '550',
      escort_first_clear_reward: '1501',
    };
    await config({
      expected_revision: original.revision,
      master_enabled: true,
      bluewhale: settings,
    });
    changed = true;
    expect((await config()).bluewhale).toEqual(settings);
    const before = await read<Wallets>('/api/games');
    await page.reload();
    await expect(frame.locator('#terms')).toContainText(ticket);
    await expect(frame.locator('#honors .honor')).toHaveCount(6);
    const visual = process.env.NONBIRI_VISUAL_DIR;
    if (visual) await page.screenshot({ path: `${visual}/whale-harbor.png` });
    await frame.locator('#honors .honor').first().click();
    await expect(frame.locator('.honor-view')).toContainText('急速航次 · 通关 A10');
    const dialog = frame.getByRole('dialog');
    const claim = dialog.getByRole('button', { name: '领取 10 捐赠回馈', exact: true });
    const close = dialog.getByRole('button', { name: '回到港口' });
    await expect(claim).toHaveCount(0);
    await close.click();

    const donationCredit = async () =>
      creditsToMilli(
        (await read<{ user: { donation_credit: string } }>('/api/me')).user.donation_credit,
      );
    const creditBefore = await donationCredit();
    const honor = frame.getByRole('button', { name: /^十王尽黯，/ });
    await expect(honor).toHaveClass(/is-unclaimed/);
    await honor.click();
    await expect(claim).toBeEnabled();
    expect(await donationCredit()).toBe(creditBefore);
    await claim.click();
    await expect(dialog.getByRole('status')).toContainText('+10 捐赠回馈');
    await expect(claim).toHaveCount(0);
    expect(await donationCredit()).toBe(creditBefore + 10_000n);
    await expect(honor).not.toHaveClass(/is-unclaimed/);
    expect(await read<Wallets>('/api/games')).toMatchObject({
      balance: before.balance,
      game_balance: before.game_balance,
    });
    if (visual) await page.screenshot({ path: `${visual}/whale-claim-receipt.png` });
    await page.reload();
    await expect(honor).toHaveAccessibleName(/已领取/);
    await honor.click();
    await expect(claim).toHaveCount(0);
    await expect(dialog.getByRole('status')).toHaveText('已领取 10 捐赠回馈');
    await close.click();
    await frame.locator('[data-mode="voyage"]').click();
    await frame.locator('#challenge').click();
    await frame.locator('[data-challenge-page="1"]').click();
    await expect(frame.locator('[data-level="8"]')).toContainText('4111');
    if (visual) await page.screenshot({ path: `${visual}/whale-challenges.png` });
    await frame.locator('[data-challenge-page="3"]').click();
    const a20 = frame.locator('[data-level="20"]');
    await expect(a20).toBeDisabled();
    await expect(a20).toContainText('首通 5117 通用积分');
    await expect(a20).toContainText('深潜 0.001 通用积分');
    await frame.locator('[data-challenge-page="3"]').press('End');
    await expect(a20).toBeInViewport();
    await frame.locator('[data-action="close"]').click();
    await frame.locator('[data-mode="express"]').click();
    const sailing = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' && new URL(res.url()).pathname === base + '/sessions',
    );
    await frame.locator('#start').click();
    const started = await sailing;
    expect(started.status()).toBe(200);
    expect(new URL(started.url()).search).toBe('?rules=3');
    expect(started.request().postDataJSON()).toEqual({
      mode: 'express',
      challenge: 0,
      expected_price: ticket,
    });
    const session = await read<Voyage>(base + '/session');
    expect(session).toMatchObject({ mode: 'express', status: 'playing' });
    const after = await read<Wallets>('/api/games');
    expect(creditsToMilli(before.balance) - creditsToMilli(after.balance)).toBe(
      creditsToMilli(session.payment.general),
    );
    expect(creditsToMilli(before.game_balance) - creditsToMilli(after.game_balance)).toBe(
      creditsToMilli(session.payment.game),
    );
    expect(creditsToMilli(session.payment.general) + creditsToMilli(session.payment.game)).toBe(
      creditsToMilli(ticket),
    );

    await expect(frame.locator('#pause')).toBeFocused();
    await page.keyboard.down('ArrowRight');
    await page.keyboard.press('Space');
    await expect(frame.locator('#timer')).not.toHaveText('00:00');
    await page.keyboard.up('ArrowRight');
    await page.keyboard.press('KeyP');
    await expect(frame.locator('#sheet-title')).toHaveText('航行暂停');
    const local = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem('nb.bluewhale.voyage') ?? 'null'),
    );
    expect(local).toMatchObject({
      id: session.id,
      body: { commands: expect.stringMatching(/.+/) },
    });
    const savedCommands = Buffer.from(local.body.commands, 'base64');

    const stateRead = page.waitForResponse(
      (res) => new URL(res.url()).pathname === base + '/state',
    );
    await page.reload();
    expect(await (await stateRead).json()).toMatchObject({
      current: { id: session.id, mode: session.mode, seed: session.seed, status: 'playing' },
    });
    await expect(frame.locator('#start')).toHaveText('返回本航次');
    await frame.locator('#start').click();
    await expect(frame.locator('#hud')).toBeVisible();
    await frame.locator('#pause').click();
    await frame.getByRole('button', { name: '进阶词条', exact: true }).click();
    await expect(frame.locator('.voyage-rules [aria-current] b')).toHaveText('A0');
    await frame.locator('[data-challenge-page="3"]').click();
    await expect(frame.locator('.voyage-rules li').last()).toContainText('生命上限');
    await frame.getByRole('button', { name: '回到暂停菜单' }).click();
    await frame.locator('[data-action="leave"]').click();
    const returning = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === base + '/sessions/' + session.id + '/finish',
    );
    await frame.locator('[data-action="retire"]').click();
    const settled = await returning;
    expect(settled.status()).toBe(200);
    expect(new URL(settled.url()).search).toBe('?segment=0&rules=3');
    expect(settled.request().postDataJSON()).toMatchObject({
      retired: true,
      commands: expect.stringMatching(/.+/),
    });
    const submitted = Buffer.from(settled.request().postDataJSON().commands, 'base64');
    expect(submitted.subarray(0, savedCommands.length)).toEqual(savedCommands);
    const receipt = await read<Voyage>(base + '/session');
    expect(receipt).toMatchObject({
      id: session.id,
      status: 'returned',
      first_clear: false,
      reward: '0',
    });
    await expect(frame.locator('#receipt')).toContainText('已返航');
    await page.reload();
    await expect(page.locator('#harbor-last')).toContainText(
      'Express A0 · Returned to harbor · ' + receipt.score + ' points',
    );
    const history = page.getByRole('region', { name: 'Voyage receipts' });
    await clickDisclosure(history.getByText('Rule change history', { exact: true }));
    await expect(history).toContainText('No voyages ended because of a rule change');
    const boards = page.locator('#game-rankings');
    await expect(boards).toContainText('No qualifying runs match these filters.');
    await expect(boards.getByRole('radiogroup', { name: 'Mode' }).getByRole('radio')).toHaveCount(
      5,
    );
    await boards
      .getByRole('radiogroup', { name: 'Mode' })
      .getByText('Endless', { exact: true })
      .click();
    await boards.getByRole('combobox', { name: 'Challenge level' }).selectOption('0');
    await expect(boards).toContainText('No qualifying runs match these filters.');
    await boards
      .getByRole('radiogroup', { name: 'Mode' })
      .getByText('Escort', { exact: true })
      .click();
    await expect(boards.getByRole('combobox', { name: 'Challenge level' })).toHaveCount(0);
    const lastWallets = await read<Wallets>('/api/games');
    expect([lastWallets.balance, lastWallets.game_balance]).toEqual([
      after.balance,
      after.game_balance,
    ]);
  } finally {
    try {
      if (changed) {
        try {
          const active = await read<Voyage | null>(base + '/session');
          if (active?.status === 'playing') {
            const res = await context.request.post(
              fixture.user_url +
                base +
                '/sessions/' +
                active.id +
                '/abandon?segment=' +
                (active.segment ?? 0) +
                '&rules=3',
              { headers: { Origin: fixture.user_url, 'Idempotency-Key': randomUUID() }, data: {} },
            );
            expect(res.status(), await res.text()).toBe(200);
          }
        } finally {
          const latest = await config();
          await config({
            expected_revision: latest.revision,
            master_enabled: original.master_enabled,
            bluewhale: original.bluewhale,
          });
        }
      }
    } finally {
      await context.close();
    }
  }
});
