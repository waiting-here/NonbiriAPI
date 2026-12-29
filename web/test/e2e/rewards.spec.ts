import { resolve } from 'node:path';
import { expect, test, type Page } from './test';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import type { Campaign, Input, Receipt } from '../../src/shared/rewards/api';

const assets = [
  {
    id: 'general',
    name: '通用积分',
    name_en: 'General credits',
    group: 'credits',
    precision: 3,
    maximum: '1000000000',
  },
  {
    id: 'gacha:limited',
    name: '限定抽奖券',
    name_en: 'Limited ticket',
    group: 'gacha',
    precision: 0,
    maximum: '9007199254740991',
  },
];
async function capture(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.NONBIRI_VISUAL_DIR) {
    await page.screenshot({
      path: resolve(process.env.NONBIRI_VISUAL_DIR, name + '.png'),
      fullPage: true,
    });
    await page.screenshot({
      path: resolve(process.env.NONBIRI_VISUAL_DIR, name + '-viewport.png'),
    });
  }
}
for (const theme of ['light', 'dark'] as const)
  for (const width of [1440, 390]) {
    test(`reward creation and redemption ${theme} ${width}`, async ({ page }) => {
      const guard = collectConsoleViolations(page);
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(
        ({ theme }) => {
          localStorage.setItem('nb.lang', 'zh');
          localStorage.setItem('nb.theme', theme);
        },
        { theme },
      );
      await mockRoleSession(page, 'admin', 'admin');
      await mockPublicConfig(page, 'admin');
      const campaigns: Campaign[] = [];
      await page.route('**/admin/api/rewards**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith('/assets')) return route.fulfill({ json: assets });
        if (path.endsWith('/preview'))
          return route.fulfill({ json: { matched: 2, banned: 0, at: 1800000000 } });
        if (path.endsWith('/create')) {
          const body = route.request().postDataJSON() as Input;
          expect(route.request().headers()['idempotency-key']).toBeTruthy();
          const c: Campaign = {
            ...body,
            id: 'rw_' + String(campaigns.length).padStart(22, '0'),
            code: body.kind === 'code' ? body.code || 'AUTO-GIFT' : undefined,
            created_at: 1800000000,
            revision: 1,
            claimed: 0,
            matched: 2,
            skipped: 0,
            pending: 0,
            failed: 0,
          };
          campaigns.unshift(c);
          return route.fulfill({ json: c });
        }
        if (path.endsWith('/update')) {
          const body = route.request().postDataJSON();
          expect(body).not.toHaveProperty('rewards');
          expect(body).not.toHaveProperty('conditions');
          const c = campaigns.find((c) => c.id === body.id)!;
          Object.assign(c, body, { revision: c.revision + 1 });
          return route.fulfill({ json: c });
        }
        return route.fulfill({ json: { items: campaigns, next_cursor: '' } });
      });
      await page.goto(ADMIN_ORIGIN + '/rewards');
      await page.getByLabel('奖励名称', { exact: true }).fill('秋日赠礼');
      if (width === 1440) {
        const search = page.getByRole('textbox', { name: '查找管理页面' });
        await search.fill('兑换码');
        await search.press('Enter');
        await expect(page.getByRole('tab', { name: '兑换码', exact: true })).toHaveAttribute(
          'aria-selected',
          'true',
        );
        await expect(page.getByLabel('奖励名称', { exact: true })).toHaveValue('');
        await page.getByLabel('奖励名称', { exact: true }).fill('保留的草稿');
        await page.goBack();
        await expect(page.getByLabel('奖励名称', { exact: true })).toHaveValue('秋日赠礼');
        expect(campaigns).toHaveLength(0);
      }
      await page.getByRole('button', { name: '添加奖励', exact: true }).click();
      await page.getByLabel('数量', { exact: true }).nth(0).fill('100.125');
      await page.locator('summary').filter({ hasText: '领取条件' }).click();
      await page.getByLabel('组合方式', { exact: true }).first().selectOption('and');
      await page.getByRole('button', { name: '添加条件', exact: true }).click();
      await page.getByLabel('组合方式', { exact: true }).nth(2).selectOption('not');
      await page.getByLabel('判断内容', { exact: true }).nth(1).selectOption('banned');
      await page.getByLabel('门槛', { exact: true }).nth(1).selectOption('true');
      await capture(page, `admin-reward-conditions-${theme}-${width}`);
      await page.getByRole('button', { name: '预览奖励', exact: true }).click();
      const dialog = page.getByRole('alertdialog', { name: '确认奖励' });
      await expect(dialog).toContainText('当前符合条件 2 人');
      await expect(dialog).toContainText('账号等级 ≥ 1 且 未封禁');
      await expect(dialog).toContainText('100.125');
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            `admin-reward-confirm-${theme}-${width}.png`,
          ),
        });
      await dialog.getByRole('button', { name: '确认发放', exact: true }).click();
      await expect(dialog).toBeHidden();
      expect(campaigns[0].conditions.children?.[1].op).toBe('not');
      await page.getByRole('tab', { name: '兑换码', exact: true }).click();
      await page.getByLabel('奖励名称', { exact: true }).fill('兑换礼包');
      await page.getByRole('textbox', { name: '兑换码', exact: true }).fill('AUTUMN-GIFT');
      // Enter text immediately after the tab click, including when an earlier draft exists.
      await expect(page.getByLabel('奖励名称', { exact: true })).toHaveValue('兑换礼包');
      await expect(page.getByText(/全站奖励.*未提交的草稿/)).toHaveCount(0);
      await page.getByLabel('可兑总人数', { exact: true }).fill('garbage');
      await expect(page.getByRole('button', { name: '预览奖励', exact: true })).toBeDisabled();
      await page.getByLabel('可兑总人数', { exact: true }).fill('10');
      await page.getByRole('button', { name: '预览奖励', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '创建兑换码', exact: true })
        .click();
      await expect(page.getByRole('alertdialog')).toBeHidden();
      await page.getByRole('button', { name: '调整设置', exact: true }).click();
      await page.getByRole('alertdialog').getByLabel('可兑总人数', { exact: true }).fill('12');
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '保存', exact: true })
        .click();
      await expect(page.getByRole('alertdialog')).toBeHidden();
      expect(campaigns[0].quota).toBe(12);
      expect(campaigns[0].title).toBe('兑换礼包');
      await capture(page, `admin-rewards-${theme}-${width}`);
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      let receipt: Receipt | undefined;
      await page.route('**/api/rewards/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith('/assets')) return route.fulfill({ json: assets });
        if (path.endsWith('/history'))
          return route.fulfill({ json: { items: receipt ? [receipt] : [], next_cursor: '' } });
        if (route.request().postDataJSON().code !== 'AUTUMN-GIFT')
          return route.fulfill({ json: { rejection: 'unavailable' } });
        if (receipt) return route.fulfill({ json: { ...receipt, already_claimed: true } });
        receipt = {
          id: 1,
          campaign_id: campaigns[0].id,
          title: '兑换礼包',
          kind: 'code',
          status: 'success',
          created_at: 1800000000,
          completed_at: 1800000000,
          results: [
            { asset: 'general', quantity: '100.125', granted: '100.125' },
            { asset: 'gacha:limited', quantity: '1', granted: '1' },
          ],
        };
        return route.fulfill({ json: { ...receipt, already_claimed: false } });
      });
      await page.goto(USER_ORIGIN + '/rewards');
      await capture(page, `user-rewards-empty-${theme}-${width}`);
      await page.getByRole('textbox', { name: '兑换码', exact: true }).fill('INVALID');
      await page.getByRole('button', { name: '领取奖励', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('请核对兑换码和领取时间');
      await capture(page, `user-rewards-error-${theme}-${width}`);
      await page.getByRole('textbox', { name: '兑换码', exact: true }).fill('AUTUMN-GIFT');
      await page.getByRole('button', { name: '领取奖励', exact: true }).click();
      await expect(page.getByText('奖励已到账', { exact: true })).toBeVisible();
      await expect(page.locator('.reward-list')).toContainText('100.125');
      await capture(page, `user-rewards-${theme}-${width}`);
      await page.reload();
      await page.getByRole('textbox', { name: '兑换码', exact: true }).fill('AUTUMN-GIFT');
      await page.getByRole('button', { name: '领取奖励', exact: true }).click();
      await expect(page.getByText('你已领取过此兑换码', { exact: true })).toBeVisible();
      await expect(page.getByText('奖励已到账', { exact: true })).toHaveCount(0);
      await expect(page.locator('.reward-list > article')).toHaveCount(1);
      await expect(page.locator('.reward-form').locator('..')).toContainText('下方是当时的奖励');
      await capture(page, `user-rewards-already-claimed-${theme}-${width}`);
      guard.assertNone();
    });
  }

for (const locale of ['en', 'zh'] as const) {
  test('redemption retry identity and ban feedback ' + locale, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), locale);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    await page.route('**/api/rewards/assets', (route) => route.fulfill({ json: assets }));
    await page.route('**/api/rewards/history*', (route) =>
      route.fulfill({ json: { items: [], next_cursor: '' } }),
    );
    const keys: string[] = [];
    await page.route('**/api/rewards/redeem', (route) => {
      keys.push(route.request().headers()['idempotency-key']);
      if (keys.length === 1) return route.abort('failed');
      if (keys.length === 4)
        return route.fulfill({ json: { rejection: 'banned', banned_until: 1_800_086_400 } });
      return route.fulfill({ json: { rejection: 'conditions' } });
    });
    await page.goto(USER_ORIGIN + '/rewards');
    const submit = locale === 'en' ? 'Claim rewards' : '领取奖励';
    const input = page.getByLabel(locale === 'en' ? 'Redemption code' : '兑换码', { exact: true });
    await input.fill('SYNTHETIC-CODE');
    await page.getByRole('button', { name: submit, exact: true }).click();
    await page
      .getByRole('button', { name: locale === 'en' ? 'Retry' : '重试', exact: true })
      .click();
    await expect(page.getByRole('button', { name: submit, exact: true })).toBeEnabled();
    await page.getByRole('button', { name: submit, exact: true }).click();
    await expect.poll(() => keys.length).toBe(3);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
    let refreshes = 0;
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/session', async (route) => {
      refreshes++;
      await hold;
      await route.fulfill({
        status: 401,
        json: { error: { code: 'unauthorized', message: 'Session ended' } },
      });
    });
    await page.getByRole('button', { name: submit, exact: true }).click();
    await expect(
      page.getByText(
        locale === 'en'
          ? /Repeated invalid code submissions have restricted/
          : /兑换码重复违规提交，账号已被暂时限制至/,
      ),
    ).toBeVisible();
    await expect.poll(() => refreshes).toBe(1);
    expect(keys[3]).not.toBe(keys[2]);
    const refreshed = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/session',
    );
    release();
    await refreshed;
  });
}

for (const [width, lang, theme] of [
  [390, 'zh', 'dark'],
  [1440, 'en', 'light'],
] as const) {
  test('funded rewards and code limits ' + lang + ' ' + width, async ({ page }) => {
    const guard = collectConsoleViolations(page);
    const text = (zh: string, en: string) => (lang === 'zh' ? zh : en);
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(
      ({ lang, theme }) => {
        localStorage.setItem('nb.lang', lang);
        localStorage.setItem('nb.theme', theme);
      },
      { lang, theme },
    );
    await mockRoleSession(page, 'admin', 'admin');
    await mockPublicConfig(page, 'admin');
    const at = 1800000000;
    let available = '200249';
    let submitted = false;
    const code: Campaign = {
      title: text('初雪兑换码', 'First snow'),
      id: 'rw_1234567890123456789012',
      kind: 'code',
      code: 'SNOW',
      enabled: true,
      funding: 'fund',
      rewards: [{ asset: 'general', quantity: '100.125' }],
      conditions: { op: 'all' },
      quota: 4,
      claimed: 1,
      revision: 1,
      matched: 0,
      failed: 0,
      pending: 0,
      skipped: 0,
      reserved_milli: '300375',
      created_at: at,
    };
    await page.route('**/admin/api/credit-fund', (route) =>
      route.fulfill({ json: { at, available_milli: available } }),
    );
    await page.route('**/admin/api/rewards**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/assets')) return route.fulfill({ json: assets });
      if (path.endsWith('/preview'))
        return route.fulfill({
          json: { at, matched: 2, banned: 1, required_milli: '200250', preview_token: 'fresh' },
        });
      if (path.endsWith('/create')) {
        const body = route.request().postDataJSON();
        expect(body).toMatchObject({
          funding: 'fund',
          preview_token: 'fresh',
          rewards: [
            { asset: 'general', quantity: '100.125' },
            { asset: 'gacha:limited', quantity: '1' },
          ],
        });
        submitted = true;
        available = '0';
        return route.fulfill({
          json: {
            ...code,
            ...body,
            id: 'rw_abcdefghijklmnopqrstuv',
            reserved_milli: '200250',
            matched: 2,
            claimed: 0,
          },
        });
      }
      return route.fulfill({ json: { items: [code], next_cursor: '' } });
    });
    await page.goto(ADMIN_ORIGIN + '/rewards');
    await page
      .getByLabel(text('奖励名称', 'Reward name'), { exact: true })
      .fill(text('围炉夜话', 'Winter gathering'));
    await page.getByLabel(text('数量', 'Quantity'), { exact: true }).fill('100.125');
    await page.getByRole('button', { name: text('添加奖励', 'Add reward'), exact: true }).click();
    const added = page.getByLabel(text('数量', 'Quantity'), { exact: true }).nth(1);
    await expect(added).toBeFocused();
    await expect(added).toBeInViewport({ ratio: 0.98 });
    await page.getByRole('radio', { name: text('普通发放', 'Standard') }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: text('使用专款', 'Use fund') })).toBeChecked();
    const preview = page.getByRole('button', {
      name: text('预览奖励', 'Preview reward'),
      exact: true,
    });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await capture(page, 'reward-fund-composer-' + width);
    await preview.click();
    const prompt = page.getByRole('alertdialog');
    const send = prompt.getByRole('button', { name: text('确认发放', 'Send reward') });
    await expect(send).toBeDisabled();
    await expect(prompt).toContainText('0.001');
    await expect(prompt.getByRole('link')).toHaveAttribute('href', '/credit-fund');
    await capture(page, 'reward-fund-short-' + width);
    available = '340282366920938463463374607431768211455';
    await prompt.getByRole('button', { name: text('刷新余额', 'Refresh balance') }).click();
    await expect(send).toBeEnabled();
    await expect(prompt).toContainText('340,282,366,920,938,463,463,374,607,431,768,211.455');
    expect(
      await prompt.locator('.nb-dialog__scroll').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await capture(page, 'reward-fund-restored-' + width);
    await send.click();
    await expect(prompt).toBeHidden();
    expect(submitted).toBe(true);
    await page.getByRole('button', { name: text('调整设置', 'Adjust settings') }).click();
    await prompt.getByLabel(text('可兑总人数', 'Total recipients')).fill('3');
    await expect(prompt).toContainText(text('退回专款', 'Return to fund'));
    await expect(prompt.getByRole('button', { name: text('保存', 'Save') })).toBeEnabled();
    await prompt.getByText(text('退回专款', 'Return to fund')).scrollIntoViewIfNeeded();
    await capture(page, 'reward-fund-edit-' + width);
    await page.keyboard.press('Escape');
    await expect(prompt).toBeHidden();
    guard.assertNone();
  });
}
