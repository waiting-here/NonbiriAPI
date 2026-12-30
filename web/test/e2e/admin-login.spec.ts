import { expectControlsInFrame, withEnlargedView } from '../controls';
import { numberedResponse } from './numbered-fixtures';
import { ADMIN_ORIGIN } from './ports';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { test, expect } from './test';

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

for (const status of [401, 429, 503]) {
  test(`editing during a pending sign-in keeps the next draft (${status})`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    await mockPublicConfig(page, 'admin');
    await mockRoleSession(page, 'admin', 'anonymous');
    let posts = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route(ADMIN_ORIGIN + '/admin/api/login', async (route) => {
      posts++;
      await gate;
      const code =
        status === 401 ? 'unauthorized' : status === 429 ? 'rate_limited' : 'unavailable';
      await route.fulfill({ status, json: { error: { code, message: 'Fixture response' } } });
    });
    await page.goto(ADMIN_ORIGIN + '/alerts');
    const form = page.locator('.login-form');
    const name = form.locator('input[autocomplete=username]');
    const password = form.locator('input[type=password]');
    const submit = form.getByRole('button');
    const feedback = form.getByRole('alert');
    await expect(name).toBeVisible();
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
