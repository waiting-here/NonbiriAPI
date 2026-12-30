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

  test(`activity and authenticator text fits a narrow account page (${locale})`, async ({
    page,
  }) => {
    await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), locale);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    await page.goto(USER_ORIGIN + '/account');
    const policy = page.locator('.account-activity');
    const rules = policy.locator('summary');
    const authenticator = page.locator('.nb-panel:has(.mfa-stack)');
    const setup = authenticator.locator('.mfa-actions button');
    await expect(setup).toBeVisible();
    await expect(rules).toBeVisible();
    await withEnlargedView(page, 280, 'both', async () => {
      await page.setViewportSize({ width: 280, height: 320 });
      await rules.press('Enter');
      await expect(policy.locator('details')).toHaveAttribute('open', '');
      const details = policy.locator('h2, dt, dd, p, .nb-badge, summary');
      const controls = authenticator.locator('h2, p, .nb-btn');
      await expectControlsInFrame(details, '.account-activity');
      await expectControlsInFrame(controls, '.nb-panel');
      await expectWholeWords(
        details,
        '[A-Za-z]{3,}|账号|活跃|保护|政策|验证|登录|积分|操作|生效|游戏|衰减|豁免|管理员',
      );
      await expectWholeWords(controls, '[A-Za-z]{3,}|浏览器|操作|保护|设置|开启|验证器');
      await rules.press('Enter');
      await expect(policy.locator('details')).not.toHaveAttribute('open');
      for (const item of [policy.locator('h2'), authenticator.locator('h2'), setup]) {
        await item.focus();
        await expect(item).toBeInViewport({ ratio: 0.99 });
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

for (const moveAway of [false, true]) {
  test(`retry only the activity lookup without losing focus (leave=${moveAway})`, async ({
    page,
  }) => {
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const requests: string[] = [];
    const profile: string[] = [];
    let release!: () => void;
    const wait = new Promise<void>((done) => (release = done));
    await page.route(USER_ORIGIN + '/api/me', (route) => {
      profile.push(route.request().method());
      return route.fallback();
    });
    await page.route(USER_ORIGIN + '/api/inactivity-policy/status', async (route) => {
      const request = route.request();
      requests.push(request.method() + ' ' + request.headers()['x-expected-user-id']);
      if (requests.length === 2) await wait;
      if (requests.length > 2) return route.fallback();
      await route.fulfill({
        status: 429,
        json: { error: { code: 'rate_limited', message: 'Try again soon.' } },
      });
    });
    await page.goto(USER_ORIGIN + '/account');
    const panel = page.locator('.account-activity');
    await page.setViewportSize({ width: 280, height: 320 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
      document.documentElement.style.zoom = '2';
    });
    const retry = panel.getByRole('button');
    const other = page.locator('.account-profile .core-copy-value button');
    await expect(other).toBeVisible();
    await expect(panel.getByRole('alert')).toBeVisible();
    const before = profile.length;
    try {
      await retry.press('Enter');
      await expect(retry).toHaveAttribute('aria-busy', 'true');
      await expect(retry).toBeFocused();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      await expect.poll(() => requests.length).toBe(2);
    } finally {
      release();
    }
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(retry).toBeFocused();
    if (moveAway) {
      await other.focus();
      await retry.dispatchEvent('click');
    } else {
      await retry.press('Enter');
    }
    await expect(panel.locator('dl').first()).toBeVisible();
    const target = moveAway ? other : panel.getByRole('heading');
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport({ ratio: 0.99 });
    expect(requests).toEqual(['GET 1', 'GET 1', 'GET 1']);
    expect(profile).toHaveLength(before);
  });
}

for (const status of [200, 403]) {
  test(`a bad or denied activity response leaves the other account tools usable (${status})`, async ({
    page,
  }) => {
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    let reads = 0;
    await page.route(USER_ORIGIN + '/api/inactivity-policy/status', (route) => {
      reads++;
      return route.fulfill({ status, json: {} });
    });
    await page.goto(USER_ORIGIN + '/account');
    const panel = page.locator('.account-activity');
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(panel.getByRole('button')).toHaveCount(0);
    await expect(panel.locator('dl')).toHaveCount(0);
    await expect(page.locator('.account-profile .core-copy-value button')).toBeEnabled();
    await expect(page.locator('.account-delete-panel button')).toBeEnabled();
    expect(reads).toBe(1);
  });
}
