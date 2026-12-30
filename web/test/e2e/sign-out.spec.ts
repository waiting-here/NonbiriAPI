import { withEnlargedView } from '../controls';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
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
      const warning = page.getByRole('alert').filter({ hasText: /connection failed/ });
      await expect(warning).toContainText(/Refresh to check if you signed out/);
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

test('admin sign-out stays unconfirmed until a new login succeeds', async ({ page }) => {
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => (finish = resolve));
  let exits = 0;
  let posts = 0;
  await page.route(ADMIN_ORIGIN + '/admin/api/logout', async (route) => {
    exits++;
    await pending;
    await route.fulfill({
      status: 503,
      json: { error: { code: 'service_unavailable', message: 'Please retry later.' } },
    });
  });
  await page.route(ADMIN_ORIGIN + '/admin/api/login', (route) => {
    posts++;
    return route.fulfill(
      posts === 1
        ? { status: 401, json: { error: { code: 'unauthorized', message: 'Sign in required' } } }
        : { json: { admin: { username: 'fixture-admin' } } },
    );
  });
  await page.goto(ADMIN_ORIGIN + '/');
  const menu = page.locator('.nb-account-trigger');
  await menu.click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect.poll(() => exits).toBe(1);
  const warning = page.getByRole('alert').filter({ hasText: /still be signed in/ });
  try {
    await withEnlargedView(page, 280, 'both', async () => {
      await page.setViewportSize({ width: 280, height: 320 });
      await expect(menu).toHaveCount(0);
      finish();
      await expect(warning).toContainText(/Refresh/);
      await expect(warning).toBeInViewport({ ratio: 0.99 });
      await expect(warning).toContainText('Please retry later.');
      const form = page.locator('.login-form');
      await form.locator('input[autocomplete=username]').fill('fixture-admin');
      const password = form.locator('input[type=password]');
      await password.fill('example');
      await password.press('Enter');
      await expect(form.getByRole('alert')).toContainText('Check your username');
      await expect(warning).toBeVisible();
      await password.fill('other');
      await password.press('Enter');
      await expect(menu).toBeVisible();
      await expect(warning).toHaveCount(0);
      await expect(page.getByText('Please retry later.')).toHaveCount(0);
    });
  } finally {
    finish();
  }
  expect(posts).toBe(2);
  expect(exits).toBe(1);
});

for (const station of ['user', 'admin'] as const) {
  test(`${station} does not accept a replacement page as confirmation of sign-out`, async ({
    page,
  }) => {
    const admin = station === 'admin';
    const root = admin ? ADMIN_ORIGIN : USER_ORIGIN;
    const logout = admin ? '/admin/api/logout' : '/api/auth/logout';
    const session = admin ? '/admin/api/session' : '/api/session';
    await mockRoleSession(page, station, station);
    await mockPublicConfig(page, station);
    let exits = 0;
    let readsAfterExit = 0;
    await page.route(root + session, (route) => {
      if (exits) readsAfterExit++;
      return route.fallback();
    });
    await page.route(root + logout, (route) => {
      exits++;
      return route.fulfill({
        contentType: 'text/html',
        body: '<h1>Unexpected gateway content</h1>',
      });
    });
    await page.goto(root + (admin ? '/' : '/account'));
    const menu = page.locator('.nb-account-trigger');
    await menu.click();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole('alert').filter({ hasText: /still be signed in/ })).toContainText(
      'invalid response',
    );
    await expect(page.getByText('Unexpected gateway content')).toHaveCount(0);
    expect(exits).toBe(1);
    expect(readsAfterExit).toBe(0);
  });
}

test('confirmed admin sign-out returns to the form without waiting for a session read', async ({
  page,
  context,
}) => {
  await page.clock.install();
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  let confirmed = false;
  let laterReads = 0;
  let finish!: () => void;
  const held = new Promise<void>((resolve) => (finish = resolve));
  await page.route(ADMIN_ORIGIN + '/admin/api/session', async (route) => {
    if (confirmed) {
      laterReads++;
      await held;
    }
    return route.fallback();
  });
  await page.route(ADMIN_ORIGIN + '/admin/api/logout', (route) => {
    confirmed = true;
    return route.fulfill({ status: 204 });
  });
  await page.goto(ADMIN_ORIGIN + '/');
  const menu = page.locator('.nb-account-trigger');
  await menu.click();
  try {
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect.poll(() => confirmed).toBe(true);
    const form = page.locator('.login-form');
    await expect(form).toBeVisible();
    await page.clock.fastForward(17_000);
    await context.setOffline(true);
    await context.setOffline(false);
    await expect(menu).toHaveCount(0);
    await expect(form).toBeVisible();
    expect(laterReads).toBe(0);
  } finally {
    finish();
  }
});
