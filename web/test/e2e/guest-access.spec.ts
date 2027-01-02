import { expectWholeWords, withEnlargedView } from '../controls';
import { USER_ORIGIN } from './ports';
import { mockPublicConfig } from './support';
import { expect, test } from './test';

for (const language of ['zh', 'en']) {
  test(`sign-in stays inside a protected page when registration is closed (${language})`, async ({
    page,
  }) => {
    await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), language);
    await mockPublicConfig(page, 'user', { registration_open: false });
    await page.route(USER_ORIGIN + '/api/session', (route) =>
      route.fulfill({
        status: 401,
        json: { error: { code: 'unauthorized', message: 'Sign in required' } },
      }),
    );
    await page.goto(USER_ORIGIN + '/account');
    const panel = page.locator('main .auth-panel');
    const login = panel.getByRole('link');
    await expect(login).toHaveAttribute('href', '/api/auth/discord/start');
    await withEnlargedView(page, 280, 'both', async () => {
      await page.setViewportSize({ width: 280, height: 320 });
      await expect(panel.locator('.inline-notice')).toContainText(
        language === 'zh' ? '已有账号仍可登录' : 'Existing users can still sign in',
      );
      await login.focus();
      await expect(login).toBeInViewport({ ratio: 0.99 });
      await expect(login).toBeFocused();
      await expectWholeWords(
        panel.locator('h2, p, a'),
        '[A-Za-z]{3,}|使用|登录|需要|注册|已有|账号|关闭|模型|服务',
      );
      const over = await panel.evaluate((node) => {
        const root = document.documentElement;
        return Math.max(root.scrollWidth - root.clientWidth, node.scrollWidth - node.clientWidth);
      });
      expect(over).toBeLessThanOrEqual(1);
    });
  });
}

test('the sign-in link on an unauthorized steward page fits in one line', async ({ page }) => {
  await mockPublicConfig(page, 'user');
  await page.route(USER_ORIGIN + '/api/session', (route) =>
    route.fulfill({
      status: 401,
      json: { error: { code: 'unauthorized', message: 'Sign in required' } },
    }),
  );
  await page.goto(USER_ORIGIN + '/steward');
  const panel = page.locator('main').getByRole('alert');
  const login = panel.getByRole('link', { name: 'Sign in', exact: true });
  await expect(login).toHaveAttribute('href', '/api/auth/discord/start');
  await withEnlargedView(page, 280, 'both', async () => {
    await page.setViewportSize({ width: 280, height: 320 });
    await login.focus();
    await expect(login).toBeInViewport({ ratio: 0.99 });
    await expectWholeWords(panel.locator('h2, p, a'), 'Sign in|[A-Za-z]{3,}');
  });
});
