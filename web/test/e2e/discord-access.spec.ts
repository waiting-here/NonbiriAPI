import { expect, test } from './test';
import { mockJson, mockPublicConfig, userSession } from './support';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import { USER_ORIGIN } from './ports';

test('refreshing Discord eligibility keeps focus without submitting twice', async ({ page }) => {
  await mockPublicConfig(page, 'user');
  const { user } = userSession('user');
  let loads = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(USER_ORIGIN + '/api/session', async (route) => {
    loads += 1;
    if (loads > 1) await pending;
    return route.fulfill({ json: { user: { ...user, discord_access: 'unavailable' } } });
  });
  await page.setViewportSize({ width: 393, height: 762 });
  await page.goto(USER_ORIGIN + '/account');
  const refresh = page.locator('.core-card').first().getByRole('button');
  await expect(refresh).toHaveAccessibleName('Refresh status');
  try {
    await refresh.press('Enter');
    await expect(refresh).toHaveAccessibleName('Refreshing…');
    await expect(refresh).toBeDisabled();
    await expect(refresh).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    expect(loads).toBe(2);
  } finally {
    release();
  }
  await expect(refresh).toHaveAccessibleName('Refresh status');
  await expect(refresh).toBeEnabled();
  await expect(refresh).toBeFocused();
  expect(loads).toBe(2);
});

test('an eligibility error shares one refresh and returns focus when retry disappears', async ({
  page,
}) => {
  await mockPublicConfig(page, 'user');
  const { user } = userSession('user');
  let loads = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(USER_ORIGIN + '/api/session', async (route) => {
    loads += 1;
    if (loads === 2)
      return route.fulfill({
        status: 503,
        json: { error: { code: 'service_unavailable', message: 'Unavailable.' } },
      });
    if (loads > 2) await pending;
    return route.fulfill({ json: { user: { ...user, discord_access: 'frozen' } } });
  });
  await page.setViewportSize({ width: 320, height: 420 });
  await page.goto(USER_ORIGIN + '/account');
  const recovery = page.locator('.core-card').first();
  const refresh = recovery.getByRole('button').first();
  await refresh.press('Enter');
  const retry = recovery.getByRole('alert').getByRole('button', { name: 'Retry' });
  await expect(retry).toBeEnabled();
  try {
    await retry.press('Enter');
    await expect.poll(() => loads).toBe(3);
    await expect(refresh).toBeDisabled();
    await expect(retry).toBeDisabled();
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await refresh.dispatchEvent('click');
    await retry.dispatchEvent('click');
    expect(loads).toBe(3);
  } finally {
    release();
  }
  await expect(retry).toHaveCount(0);
  await expect(refresh).toBeEnabled();
  await expect(refresh).toBeFocused();
  await expect(refresh).toBeInViewport({ ratio: 0.99 });
  expect(loads).toBe(3);
});

for (const locale of ['en', 'zh'] as const) {
  test(`Discord eligibility notices keep account recovery readable (${locale})`, async ({
    page,
  }) => {
    await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), locale);
    await mockPublicConfig(page, 'user');
    const { user } = userSession('user');
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/session',
      body: {
        user: {
          ...user,
          username: 'TestMember',
          lang: locale,
          discord_access: locale === 'zh' ? 'unavailable' : 'frozen',
        },
      },
    });
    await page.goto(USER_ORIGIN + '/account');
    const main = page.getByRole('main');
    const cards = main.locator('.core-card');
    await expect(cards).toHaveCount(3);
    await expect(main.getByRole('link').first()).toHaveAttribute('href', '/api/auth/discord/start');
    await expect(main.getByRole('link').last()).toHaveAttribute('href', '/terms#contact');
    await withEnlargedView(page, 280, 'both', async () => {
      await page.setViewportSize({ width: 280, height: 320 });
      await page.locator('.skip-link').press('Enter');
      await expect(main.getByRole('heading', { level: 1 })).toBeInViewport({ ratio: 0.99 });
      await expectControlsInFrame(cards.locator('h2, p, button, a.nb-btn'), '.core-card');
      await expectWholeWords(
        main.locator('h1, h2, .page-description, .core-card p, button, a'),
        '[A-Za-z]{3,}|登录|退出|状态|刷新|账号|密钥|积分|恢复|访问|导出|账户|删除|申诉',
      );
      for (const action of await main.locator('button, a.nb-btn').all()) {
        await action.focus();
        await expect(action).toBeInViewport({ ratio: 1 });
      }
      const remove = cards.last().getByRole('button');
      await expectWholeWords(remove, '删除账户…|account…');
      await remove.press('Enter');
      const confirmation = page.getByRole('alertdialog');
      await expect(confirmation).toBeVisible();
      await expectWholeWords(
        confirmation.locator('h2, .dialog-description, button'),
        '[A-Za-z]{3,}|账户|身份|管理员|黑名单|删除|取消|访问权|不可逆',
      );
      const cancel = confirmation.getByRole('button', {
        name: locale === 'zh' ? '取消' : 'Cancel',
        exact: true,
      });
      if (await confirmation.evaluate((dialog) => document.activeElement === dialog))
        await page.keyboard.press('Tab');
      await expect(cancel).toBeFocused();
      await expect(cancel).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Escape');
      await expect(confirmation).toHaveCount(0);
      await expect(remove).toBeFocused();
      await page.setViewportSize({ width: 720, height: 320 });
      await page.locator('.skip-link').press('Enter');
      await expect(main.getByRole('heading', { level: 1 })).toBeInViewport({ ratio: 0.99 });
    });
  });
}
