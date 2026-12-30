import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import { USER_ORIGIN } from './ports';
import { mockPublicConfig, mockRoleSession, userSession } from './support';
import { expect, test } from './test';

for (const locale of ['en', 'zh'] as const) {
  test(`account preferences stay readable in narrow cards (${locale})`, async ({ page }) => {
    await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), locale);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    await page.goto(USER_ORIGIN + '/account');
    const preferences = page.locator('.core-account-preferences');
    const groups = preferences.getByRole('radiogroup');
    await expect(groups).toHaveCount(6);
    await withEnlargedView(page, 280, 'both', async () => {
      await expectWholeWords(
        page.locator('.account-workspace .page-description'),
        '[A-Za-z]{3,}|管理|账号|资料|语言|浏览器|显示|偏好',
      );
      const text = preferences.locator('h2, h3, p, .nb-seg label');
      await expectControlsInFrame(text, '.core-card');
      await expectWholeWords(
        text,
        '[A-Za-z]{3,}|保存|生效|系统|大小|浏览器|游戏|音乐|音质|音效|中文|英文|间距',
      );
      await page.locator('.account-profile .core-copy-value button').focus();
      for (const group of await groups.all()) {
        const selected = group.getByRole('radio', { checked: true });
        await expect(selected).toHaveCount(1);
        await page.keyboard.press('Tab');
        await expect(selected).toBeFocused();
        await expect(group.locator('label[data-selected]')).toBeInViewport({ ratio: 0.99 });
      }
    });
  });

  test(`export and deletion stay readable in the account workspace (${locale})`, async ({
    page,
  }) => {
    await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), locale);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    await page.goto(USER_ORIGIN + '/account');
    const panels = page.locator('.account-workspace > .core-card').filter({
      has: page.getByRole('button', { name: /^(Export|Delete account|导出|删除账户)…$/ }),
    });
    await expect(panels).toHaveCount(2);
    await withEnlargedView(page, 280, 'both', async () => {
      await page.setViewportSize({ width: 280, height: 320 });
      const text = panels.locator('h2, p, button');
      await expectControlsInFrame(text, '.core-card');
      await expectWholeWords(
        text,
        '[A-Za-z]{3,}|账户|导出|下载|删除|不可逆|管理员|删号|黑名单|身份|访问权',
      );
      for (const button of await panels.getByRole('button').all()) {
        await button.focus();
        await expect(button).toBeInViewport({ ratio: 0.99 });
      }
    });
  });

  test(`profile copy feedback stays inside its card at high zoom (${locale})`, async ({ page }) => {
    await page.addInitScript((lang) => {
      localStorage.setItem('nb.lang', lang);
      let copied = false;
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value: string) => {
            if (copied || value !== '1') throw new Error('Unavailable');
            copied = true;
          },
        },
      });
      document.execCommand = () => false;
    }, locale);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    await page.goto(USER_ORIGIN + '/account');
    const profile = page.locator('.account-profile');
    const copy = profile.getByRole('button');
    const status = profile.getByRole('status');
    await expect(copy).toHaveText(locale === 'zh' ? '复制' : 'Copy');
    await withEnlargedView(page, 280, 'both', async () => {
      const check = async () => {
        await expectControlsInFrame(profile.locator('dt, dd, time, button'), '.core-card');
        await expectWholeWords(profile.locator('dt, button'), '[A-Za-z]{3,}|账户|用户名|已复制');
        await expect(copy).toBeFocused();
        await expect(copy).toBeInViewport({ ratio: 0.99 });
      };
      await copy.focus();
      await check();
      await copy.press('Enter');
      await expect(copy).toHaveText(locale === 'zh' ? '已复制' : 'Copied');
      await check();
      await copy.press('Space');
      await expect(status).toContainText(locale === 'zh' ? '手动复制' : 'manually');
      await expectWholeWords(status, '[A-Za-z]{3,}|复制|失败|选中|文字|手动');
      await check();
    });
  });
}

test('the profile shows the complete account ID even above safe numeric precision', async ({
  page,
}) => {
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'level5');
  const { user } = userSession('level5');
  const id = '9223372036854775807';
  for (const path of ['/api/session', '/api/me']) {
    await page.route(USER_ORIGIN + path, (route) =>
      route.fulfill({ json: { user: { ...user, id } } }),
    );
  }
  await page.goto(USER_ORIGIN + '/account');
  const profile = page.locator('.account-profile');
  await expect(profile.locator('.core-copy-value code')).toHaveText(id);
  await withEnlargedView(page, 280, 'both', async () => {
    await expectControlsInFrame(profile.locator('dd, code, button'), '.core-card');
  });
});
