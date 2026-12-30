import { expectControlsInFrame, withEnlargedView } from '../controls';
import { numberedResponse } from './numbered-fixtures';
import { ADMIN_ORIGIN } from './ports';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { test, expect, type Page } from './test';

test('admin sign-in keeps the intended page and distinguishes rejection from an inactive session', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  const guard = collectConsoleViolations(page);
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  let signedIn = false;
  let posts = 0;
  await page.route(ADMIN_ORIGIN + '/admin/api/session', (route) =>
    signedIn
      ? route.fallback()
      : route.fulfill({
          status: 401,
          json: { error: { code: 'unauthorized', message: 'Sign in required' } },
        }),
  );
  const replies = [
    [401, 'unauthorized'],
    [429, 'rate_limited'],
    [503, 'service_unavailable'],
    [200, ''],
    [200, ''],
  ] as const;
  await page.route(ADMIN_ORIGIN + '/admin/api/login', (route) => {
    expect(route.request().method()).toBe('POST');
    const [status, code] = replies[posts++]!;
    signedIn = posts === replies.length;
    return route.fulfill({
      status,
      json:
        status === 200
          ? { admin: { username: 'fixture-admin' } }
          : { error: { code, message: 'Fixture failure' } },
    });
  });
  const destination = ADMIN_ORIGIN + '/alerts?resolved=true';
  let loaded = false;
  await page.route(
    ADMIN_ORIGIN + '/admin/api/alerts?resolved=true&page=1&page_size=20',
    (route) => {
      loaded = true;
      return route.fulfill({ json: numberedResponse([], '1', 20) });
    },
  );
  await page.goto(destination);
  const form = page.locator('.login-form');
  const name = form.locator('input[autocomplete=username]');
  const password = form.locator('input[type=password]');
  const submit = form.locator('button[type=submit]');
  const feedback = form.getByRole('alert');
  await expect(password).toBeVisible();
  await withEnlargedView(page, 320, 'both', async () => {
    await submit.press('Enter');
    await expect(feedback).toContainText('请输入用户名和密码');
    expect(posts).toBe(0);
    await name.fill('   ');
    await password.fill('example');
    await expect(feedback).toContainText('请输入用户名和密码');
    await name.fill('fixture-admin');
    await expect(feedback).toHaveCount(0);
    for (const [i, hint] of [/用户名和密码/, /尝试过多/, /暂时不可用/, /会话/].entries()) {
      await password.fill('sample');
      if (i < 2) await expect(feedback).toHaveCount(0);
      else await expect(feedback).toContainText(i === 2 ? /尝试过多/ : /暂时不可用/);
      await password.press('Enter');
      await expect(feedback).toContainText(hint);
      await expect(form.getByRole('link')).toHaveCount(0);
      await expect(feedback).toBeInViewport({ ratio: 0.75 });
      await expect(password).toBeFocused();
      await expectControlsInFrame(feedback, '.login-card');
      await expect(name).toHaveValue('fixture-admin');
      await expect(password).toHaveValue('');
      await expect(submit).toBeEnabled();
      await expect(page).toHaveURL(destination);
      expect(posts).toBe(i + 1);
      if (i === 0) {
        await page.locator('.lang-switcher button').last().click();
        await expect(feedback).toContainText('username and password');
        await page.locator('.lang-switcher button').first().click();
        await expect(feedback).toContainText(hint);
      }
    }
  });
  await password.fill('sample');
  await expect(feedback).toContainText('会话');
  await password.press('Enter');
  await expect(page.locator('.nb-admin-header__actions')).toBeVisible();
  await expect(form).toHaveCount(0);
  await expect(page).toHaveURL(destination);
  await expect.poll(() => loaded).toBe(true);
  expect(posts).toBe(replies.length);
  guard.assertResourceErrors([401, 401, 429, 503, 401]);
});

async function openLogin(page: Page, reply: Parameters<Page['route']>[1]) {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'anonymous');
  await page.route(ADMIN_ORIGIN + '/admin/api/login', reply);
  await page.goto(ADMIN_ORIGIN + '/alerts');
  const form = page.locator('.login-form');
  const name = form.locator('input[autocomplete=username]');
  await expect(name).toBeVisible();
  return {
    form,
    name,
    password: form.locator('input[type=password]'),
    submit: form.getByRole('button'),
    feedback: form.getByRole('alert'),
  };
}

for (const status of [401, 429, 503]) {
  test(`editing during a pending sign-in keeps the next draft (${status})`, async ({ page }) => {
    let posts = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { name, password, submit, feedback } = await openLogin(page, async (route) => {
      posts++;
      await gate;
      const code =
        status === 401 ? 'unauthorized' : status === 429 ? 'rate_limited' : 'unavailable';
      await route.fulfill({ status, json: { error: { code, message: 'Fixture response' } } });
    });
    const width = status === 429 ? 844 : 280;
    await withEnlargedView(page, width, 'both', async () => {
      await page.setViewportSize({ width, height: 320 });
      await name.fill('fixture');
      await password.fill('example');
      try {
        await password.press('Enter');
        await expect(submit).toBeDisabled();
        await expect(password).toHaveValue('');
        await password.fill('next-example');
        await password.press('Enter');
        await expect.poll(() => posts).toBe(1);
      } finally {
        release();
      }
      await expect(submit).toBeEnabled();
      await expect(password).toHaveValue('next-example');
      await expect(password).toBeFocused();
      await expect(password).toBeInViewport({ ratio: 0.99 });
      if (status === 401) {
        await expect(feedback).toHaveCount(0);
      } else {
        await expect(feedback).toContainText(status === 429 ? 'Too many' : 'right now');
        await expect(feedback).toBeInViewport({ ratio: 0.99 });
        await expectControlsInFrame(feedback, '.login-card');
      }
      expect(posts).toBe(1);
    });
  });
}

test('submitting from the username keeps sign-in feedback next to the active field', async ({
  page,
}) => {
  let posts = 0;
  const { form, name, password, feedback } = await openLogin(page, (route) => {
    posts++;
    return route.fulfill({
      status: 401,
      json: { error: { code: 'unauthorized', message: 'Rejected' } },
    });
  });
  await withEnlargedView(page, 280, 'both', async () => {
    await page.setViewportSize({ width: 280, height: 513 });
    await form.locator('button[type=submit]').press('Enter');
    await expect(name).toBeFocused();
    await expect(name).toBeInViewport({ ratio: 0.99 });
    await expect(feedback).toBeInViewport({ ratio: 0.99 });
    await page.setViewportSize({ width: 280, height: 320 });
    await expect(feedback).toBeInViewport({ ratio: 0.99 });
    await name.fill('   ');
    await password.fill('sample');
    await password.press('Enter');
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await expect(name).toHaveAccessibleDescription(/username/);
    await expect(name).toBeInViewport({ ratio: 0.99 });
    await expect(feedback).toBeInViewport({ ratio: 0.99 });
    await expect(password).toHaveValue('sample');
    await password.clear();
    await name.fill('fixture');
    await name.press('Enter');
    await expect(password).toBeFocused();
    await expect(password).toHaveAttribute('aria-invalid', 'true');
    await expect(password).toHaveAccessibleDescription(/password/);
    await expect(password).toBeInViewport({ ratio: 0.99 });
    await expect(feedback).toBeInViewport({ ratio: 0.99 });
    expect(posts).toBe(0);
    await password.fill('sample');
    await expect(feedback).toHaveCount(0);
    await expect(form.locator('[aria-invalid=true]')).toHaveCount(0);
    await name.press('Enter');
    await expect(feedback).toContainText('Check your username');
    await expect(name).toBeFocused();
    await expect(name).toBeInViewport({ ratio: 0.99 });
    await expect(feedback).toBeInViewport({ ratio: 0.99 });
    await expect(password).toHaveValue('');
    expect(posts).toBe(1);
  });
});

test('a transport failure leaves a readable message and allows a manual retry', async ({
  page,
}) => {
  let posts = 0;
  const { form, name, password, feedback } = await openLogin(page, (route) => {
    posts++;
    if (posts === 1) return route.abort('failed');
    return route.fulfill({
      status: 500,
      json: { error: { code: 'internal', message: 'Sign-in failed. Try again.' } },
    });
  });
  await withEnlargedView(page, 280, 'both', async () => {
    await page.setViewportSize({ width: 280, height: 320 });
    await name.fill('fixture');
    for (const [i, message] of [/connection/, /Sign-in failed/].entries()) {
      await password.fill('sample');
      await password.press('Enter');
      await expect(feedback).toContainText(message);
      await expect(feedback).toBeInViewport({ ratio: 0.99 });
      await expect(password).toBeFocused();
      await expect(password).toBeInViewport({ ratio: 0.99 });
      await expect(password).toHaveValue('');
      await expect(name).toHaveValue('fixture');
      await expect(form.locator('[aria-invalid=true]')).toHaveCount(0);
      expect(posts).toBe(i + 1);
    }
  });
});

test('a stale session cannot substitute for an unconfirmed admin sign-in', async ({ page }) => {
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  const account = { admin: { username: 'fixture-admin' } };
  const replies = [
    { status: 200, body: '<h1>Unexpected page</h1>', contentType: 'text/html' },
    { status: 204 },
    { status: 202, json: account },
    { status: 200, json: { admin: {} } },
    { status: 200, json: { admin: { username: 'unexpected' } } },
    { status: 200, json: account },
  ];
  let posts = 0;
  let reads = 0;
  await page.route(ADMIN_ORIGIN + '/admin/api/session', (route) => {
    reads++;
    return route.fallback();
  });
  await page.route(ADMIN_ORIGIN + '/admin/api/logout', (route) => route.abort('failed'));
  await page.route(ADMIN_ORIGIN + '/admin/api/login', (route) => {
    expect(route.request().method()).toBe('POST');
    return route.fulfill(replies[posts++]!);
  });
  await page.goto(ADMIN_ORIGIN + '/');
  const menu = page.locator('.nb-account-trigger');
  await menu.click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  const form = page.locator('.login-form');
  await form.locator('input[autocomplete=username]').fill('fixture-admin');
  const pass = form.locator('input[type=password]');
  for (let i = 0; i < replies.length - 1; i++) {
    await pass.fill('fixture');
    await pass.press('Enter');
    await expect.poll(() => posts).toBe(i + 1);
    await expect(form.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    await expect(form.getByRole('alert')).toContainText('invalid response');
    await expect(page.getByText('Unexpected page')).toHaveCount(0);
    await expect(pass).toHaveValue('');
    await expect(menu).toHaveCount(0);
    expect(reads).toBe(1);
  }
  await pass.fill('fixture');
  await pass.press('Enter');
  await expect(menu).toBeVisible();
  expect(posts).toBe(replies.length);
  expect(reads).toBe(2);
});

for (const confirmed of [true, false]) {
  test(`admin re-entry retries only the session check after sign-out (confirmed: ${confirmed})`, async ({
    page,
  }) => {
    await mockRoleSession(page, 'admin', 'admin');
    await mockPublicConfig(page, 'admin');
    let exits = 0;
    let logins = 0;
    let checks = 0;
    await page.route(ADMIN_ORIGIN + '/admin/api/logout', (route) => {
      exits++;
      return confirmed ? route.fulfill({ status: 204 }) : route.abort('failed');
    });
    await page.route(ADMIN_ORIGIN + '/admin/api/login', (route) => {
      logins++;
      return route.fulfill({ json: { admin: { username: 'fixture-admin' } } });
    });
    await page.route(ADMIN_ORIGIN + '/admin/api/session', (route) => {
      if (!exits) return route.fallback();
      checks++;
      if (checks === 1)
        return route.fulfill({
          status: 503,
          json: { error: { code: 'service_unavailable', message: 'Session check failed' } },
        });
      return route.fallback();
    });

    const destination = ADMIN_ORIGIN + '/alerts?resolved=true';
    await page.goto(destination);
    const menu = page.locator('.nb-account-trigger');
    await menu.click();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    const form = page.locator('.login-form');
    await form.locator('input[autocomplete=username]').fill('fixture-admin');
    const password = form.locator('input[type=password]');
    await password.fill('fixture');
    await password.press('Enter');
    const issue = page.getByRole('alert').filter({ hasText: 'Session check failed' });
    await expect(issue).toBeVisible();
    await expect(menu).toHaveCount(0);
    await expect(form).toHaveCount(0);
    await issue.getByRole('button', { name: 'Retry' }).press('Enter');
    await expect(menu).toBeVisible();
    await expect(page).toHaveURL(destination);
    await expect(page.locator('.nb-signout-warning')).toHaveCount(0);
    expect([exits, logins, checks]).toEqual([1, 1, 2]);
  });
}
