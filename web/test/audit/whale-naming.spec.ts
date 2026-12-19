import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { Profile } from '../../src/user/games/whale-haven/api';

type FixtureUser = { level: number; cookie: { Name: string; Value: string } };

test('a keeper reviews both names after two tabs save the same revision', async ({
  page,
  context,
  request,
}) => {
  const fixture: {
    user_url: string;
    admin_url: string;
    users: FixtureUser[];
    admin_cookie: FixtureUser['cookie'];
  } = JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8'));
  // The conch scenario adopts a whale for the first keeper.
  const owner = fixture.users.filter((user) => user.level === 1)[1]!.cookie;
  await context.addCookies([
    {
      name: owner.Name,
      value: owner.Value,
      domain: new URL(fixture.user_url).hostname,
      path: '/api',
    },
  ]);
  await context.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  const config = '/admin/api/games/config';
  const haven = '/admin/api/games/whale-haven/config';
  const base = fixture.user_url + '/api/games/whale-haven';
  const visit = fixture.user_url + '/games/whale-haven';
  async function settings(path: string, data?: object) {
    const admin = fixture.admin_cookie;
    const response = await request.fetch(fixture.admin_url + path, {
      method: data ? 'PATCH' : 'GET',
      data,
      headers: {
        Origin: fixture.admin_url,
        Cookie: admin.Name + '=' + admin.Value,
        'Idempotency-Key': randomUUID(),
      },
    });
    expect(response.status()).toBe(200);
    return response.json();
  }
  async function profile(): Promise<Profile> {
    const response = await context.request.get(base + '/profile');
    expect(response.status()).toBe(200);
    return response.json();
  }
  async function edit(tab: Page) {
    await tab.goto(visit);
    await tab.locator('.hud-status-trigger').click();
    await tab.getByRole('button', { name: '改名', exact: true }).click();
    return tab.getByRole('textbox', { name: '鲸鱼昵称' });
  }

  const gamesBefore = await settings(config);
  const havenBefore = await settings(haven);
  const other = await context.newPage();
  try {
    if (!gamesBefore.master_enabled)
      await settings(config, { expected_revision: gamesBefore.revision, master_enabled: true });
    if (!havenBefore.enabled)
      await settings(haven, { expected_revision: havenBefore.revision, enabled: true });
    expect((await profile()).snapshot.whale.hasCompletedNaming).toBe(false);
    await page.goto(visit);
    await other.goto(visit);
    const firstName = page.locator('#whale-init-name');
    await firstName.fill('栗子');
    await page.getByRole('checkbox', { name: /开放小筑/ }).uncheck();
    await other.locator('#whale-init-name').fill('小鱼');
    await other.getByRole('button', { name: /领养回家/ }).click();
    await expect(other.locator('.hud-whale-name')).toHaveText('小鱼');
    await page.getByRole('button', { name: /领养回家/ }).click();
    await expect(page.locator('.whale-adoption [role="status"]')).toContainText('小筑已开放');
    await expect(firstName).toHaveValue('栗子');
    await firstName.press('Enter');
    expect((await profile()).snapshot.whale.name).toBe('小鱼');
    await page.getByRole('button', { name: '使用我的名字', exact: true }).click();
    await expect(page.locator('.hud-whale-name')).toHaveText('栗子');
    await expect(page.getByRole('checkbox', { name: /开放小筑/ })).toBeChecked();
    expect((await profile()).social.open).toBe(true);

    const draft = await edit(page);
    const second = await edit(other);
    const newer = (await second.inputValue()) === '清茶' ? '月光' : '清茶';
    const wanted = '鲸🐬蓝莓🍓鲸🐬蓝莓🍓';
    await draft.fill(wanted);
    await second.fill(newer);

    // Keep the first write in flight until the other tab commits the same revision.
    let release!: () => void;
    const waiting = new Promise<void>((done) => {
      release = done;
    });
    await page.route(
      base + '/actions',
      async (route) => {
        await waiting;
        await route.continue();
      },
      { times: 1 },
    );
    const sent = page.waitForRequest(base + '/actions');
    const reply = page.waitForResponse(base + '/actions');
    try {
      await draft.press('Enter');
      await sent;
      await second.press('Enter');
      await expect(other.locator('.hud-whale-name')).toHaveText(newer);
    } finally {
      release();
    }
    expect((await reply).status()).toBe(409);
    await expect(page.locator('.hud-whale-name')).toHaveText(newer);
    await expect(draft).toHaveValue(wanted);
    await expect(page.locator('.hud-popover--left')).toContainText(newer);
    expect((await profile()).snapshot.whale.name).toBe(newer);
    await page.getByRole('button', { name: '使用我的名字', exact: true }).click();
    await expect(page.locator('.hud-whale-name')).toHaveText(wanted);
    await expect(draft).toBeHidden();
    await other.reload();
    await expect(other.locator('.hud-whale-name')).toHaveText(wanted);
    expect((await profile()).snapshot.whale.name).toBe(wanted);
  } finally {
    await other.close();
    if (!havenBefore.enabled)
      await settings(haven, {
        expected_revision: (await settings(haven)).revision,
        enabled: false,
      });
    if (!gamesBefore.master_enabled)
      await settings(config, {
        expected_revision: (await settings(config)).revision,
        master_enabled: false,
      });
  }
});
