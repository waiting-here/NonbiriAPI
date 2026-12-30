import { USER_ORIGIN } from './ports';
import { mockPublicConfig, mockRoleSession } from './support';
import { expect, test } from './test';

for (const confirmed of [false, true]) {
  test(`the signed-out page stays closed after reconnect and navigation (confirmed: ${confirmed})`, async ({
    page,
    context,
  }) => {
    await page.clock.install();
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    let signOuts = 0;
    let repeatedReads = 0;
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => (finish = resolve));
    // A failed request can leave a session active. Another tab can also sign
    // in after a successful sign-out. Neither should reopen the current page.
    await page.route(USER_ORIGIN + '/api/session', (route) => {
      if (signOuts) repeatedReads++;
      return route.fallback();
    });
    await page.route(USER_ORIGIN + '/api/auth/logout', async (route) => {
      signOuts++;
      await pending;
      if (!confirmed) return route.abort('failed');
      await route.fulfill({ status: 204 });
    });
    await page.goto(USER_ORIGIN + '/account');
    const account = page.getByRole('heading', { name: 'Account', exact: true });
    const menu = page.locator('.nb-account-trigger');
    const main = page.locator('main');
    await expect(account).toBeVisible();
    try {
      await menu.click();
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect.poll(() => signOuts).toBe(1);
      await expect(menu).toHaveCount(0);
      await expect(account).toHaveCount(0);
    } finally {
      finish();
    }
    if (confirmed) {
      await expect(page).toHaveURL(USER_ORIGIN + '/');
      await expect(main.getByRole('link', { name: 'Sign in with Discord' })).toBeVisible();
    } else {
      await expect(page.getByRole('alert').first()).toBeVisible();
    }
    await page.clock.fastForward(17_000);
    await context.setOffline(true);
    await context.setOffline(false);
    await page.locator('footer a[href="/privacy"]').click();
    await expect(page).toHaveURL(USER_ORIGIN + '/privacy');
    await page.goBack();
    await expect(page).toHaveURL(USER_ORIGIN + (confirmed ? '/' : '/account'));
    await expect(main.locator('a[href="/api/auth/discord/start"]')).toBeVisible();
    await expect(menu).toHaveCount(0);
    await expect(account).toHaveCount(0);
    await expect(main).not.toContainText('fixture-user');
    expect(signOuts).toBe(1);
    expect(repeatedReads).toBe(0);
  });
}
