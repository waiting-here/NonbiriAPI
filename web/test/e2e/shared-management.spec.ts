import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { expect, test } from './test';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertReadablePlaceholder,
  assertReadableSelection,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';
import en from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import zh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };

for (const scenario of [
  { role: 'admin', language: 'zh', theme: 'light', width: 1280 },
  { role: 'steward', language: 'en', theme: 'dark', width: 390 },
] as const) {
  test(`shared user and announcement management: ${scenario.role}`, async ({ page }) => {
    const station = scenario.role === 'admin' ? 'admin' : 'user';
    const origin = station === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
    const api = station === 'admin' ? '/admin/api' : '/api/steward';
    const copy = (scenario.language === 'zh' ? zh : en).management;
    await page.setViewportSize({ width: scenario.width, height: 900 });
    await page.addInitScript(({ language, theme }) => {
      localStorage.setItem('nb.lang', language);
      localStorage.setItem('nb.theme', theme);
    }, scenario);
    await mockPublicConfig(page, station);
    await mockRoleSession(page, station, station === 'admin' ? 'admin' : 'level6');
    const fields = Object.fromEntries(
      Object.entries(userSession('user').user).filter(
        ([key]) =>
          ![
            'avatar',
            'effective_level',
            'level_display_name',
            'charity_profile_public',
            'automatic_restrictions',
          ].includes(key),
      ),
    );
    const target = {
      ...fields,
      id: '7',
      username: 'Managed member',
      discord_id: null,
      is_admin: false,
      discord_gate_policy: 'inherit',
      banned_reason: '',
      level: { manual: null, automatic: 1, effective: 1, display_name: 'Lv1' },
      revision: '1',
      game_balance: '-2.5',
      rpm_limit: '120',
      effective_rpm_limit: '120',
    };
    const id = 'ann_' + 'A'.repeat(22);
    const latestTitle = 'Latest ' + 'B'.repeat(120);
    const notice = {
      id,
      state: 'draft',
      revision: '1',
      draft: {
        zh: null as null | { title: string; body: string },
        en: null as null | { title: string; body: string },
      },
      published: null,
      severity: 'info',
      pinned: false,
      dismissible: true,
      expires_at: null,
      withdrawn_at: null,
      created_at: 1_800_000_000,
      updated_at: 1_800_000_000,
    };
    const writes: { path: string; body: Record<string, unknown> }[] = [];
    const pageBody = (data: unknown[]) => ({
      data,
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: String(data.length), total_pages: '1' },
    });
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      if (
        url.origin !== origin ||
        ![
          api + '/users',
          api + '/users/7',
          api + '/announcements',
          api + '/announcements/' + id,
        ].includes(path)
      ) {
        await route.fallback();
        return;
      }
      if (request.method() !== 'GET') writes.push({ path, body: request.postDataJSON() });
      if (path === api + '/users') {
        await route.fulfill({ json: pageBody([target]) });
        return;
      }
      if (path === api + '/users/7') {
        if (request.method() === 'PATCH') {
          const body = request.postDataJSON();
          for (const field of [
            'endpoint_limit',
            'rpm_limit',
            'concurrency_limit',
            'light_rpm_limit',
            'light_concurrency_limit',
            'global_rpm_limit',
          ]) {
            if (Object.hasOwn(body, field)) Reflect.set(target, field, body[field]);
          }
          target.revision = '2';
          if (body.rpm_limit === null) target.effective_rpm_limit = '60';
        }
        await route.fulfill({ json: target });
        return;
      }
      if (path === api + '/announcements' && request.method() === 'POST') {
        const body = request.postDataJSON();
        notice.draft.zh = { title: body.title_zh, body: body.body_zh };
        notice.draft.en = { title: body.title_en, body: body.body_en };
        await route.fulfill({ status: 201, json: { id, revision: '1' } });
        return;
      }
      if (request.method() === 'PATCH' && path === api + '/announcements/' + id) {
        notice.revision = '2';
        notice.draft.en!.title = latestTitle;
        await route.fulfill({
          status: 409,
          json: { error: { code: 'revision_conflict', message: 'Changed' } },
        });
        return;
      }
      await route.fulfill({ json: path === api + '/announcements' ? pageBody([]) : notice });
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin + (station === 'admin' ? '/users?user=7' : '/steward?tab=users&user=7'));
    await page.getByRole('tab', { name: copy.users.tabLimits, exact: true }).click();
    await page.getByLabel(copy.users.endpointLimit, { exact: true }).fill('99');
    await page.getByLabel(copy.users.rpmLimit, { exact: true }).fill('');
    await page.getByLabel(copy.users.concurrencyLimit, { exact: true }).fill('999');
    const enlarge = async () => {
      await page.setViewportSize({ width: 320, height: 750 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
      });
    };
    const restore = async () => {
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });
      await page.setViewportSize({ width: scenario.width, height: 900 });
    };
    await enlarge();
    const level = page.getByRole('combobox', { name: copy.users.levelControl, exact: true });
    await assertReadablePlaceholder(page.getByLabel(copy.users.rpmLimit, { exact: true }));
    await assertReadableSelection(level);
    await level.press('End');
    await expect(level).toHaveValue(station === 'admin' ? '6' : '5');
    await level.press('Home');
    await expect(level).toHaveValue('');
    if (station === 'admin') {
      await assertReadableSelection(
        page.getByRole('combobox', { name: copy.users.discordGatePolicy, exact: true }),
      );
    }
    await restore();
    await page.getByRole('button', { name: copy.users.saveProfile, exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].body).toEqual({
      mode: 'profile',
      endpoint_limit: '99',
      rpm_limit: null,
      concurrency_limit: '999',
      expected_revision: '1',
    });
    if (station === 'user') {
      await expect(page.getByRole('button', { name: copy.users.delete, exact: true })).toHaveCount(
        0,
      );
      await expect(
        page.getByLabel(copy.users.levelControl).locator('option[value="5"]'),
      ).toBeEnabled();
      await expect(
        page.getByLabel(copy.users.levelControl).locator('option[value="6"]'),
      ).toHaveCount(0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const screenshotDir = process.env.NONBIRI_MANAGEMENT_SCREENSHOTS;
    if (screenshotDir) {
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({
        path: join(screenshotDir, `users-${scenario.role}.png`),
        fullPage: true,
      });
    }
    if (station === 'user')
      await page.getByRole('tab', { name: copy.announcements.title, exact: true }).click();
    else await page.goto(origin + '/announcements');
    await page.getByRole('button', { name: copy.announcements.createDraft, exact: true }).click();
    await page
      .getByLabel(copy.announcements.englishTitle, { exact: true })
      .fill('Shared editor notice');
    const zhBody = page.getByLabel(copy.announcements.chineseMarkdown, { exact: true });
    const enBody = page.getByLabel(copy.announcements.englishMarkdown, { exact: true });
    const chinese = Array.from(
      { length: 8 },
      (_, i) => `第${i + 1}段。${'请按服务名称核对模型版本和计费方式。'.repeat(7)}`,
    ).join('\n\n');
    const english = Array.from(
      { length: 8 },
      (_, i) =>
        `Part ${i + 1}. ${'Compare the model versions before applying the new price. '.repeat(3).trim()}`,
    ).join('\n\n');
    await page.getByLabel(copy.announcements.chineseTitle, { exact: true }).fill('共享编辑器公告');
    await zhBody.fill(chinese);
    await enBody.fill(english);
    const state = page.getByLabel(copy.announcements.stateLabel, { exact: true });
    await state.selectOption('draft');
    await expect(page).toHaveURL(/state=draft/);
    if (station === 'user') {
      await page.locator('.nb-tabs--workspace [role="tab"][aria-selected="false"]').first().click();
      const leave = page.getByRole('alertdialog');
      await leave.getByRole('button', { name: en.common.leave.stay, exact: true }).click();
      await expect(state).toHaveValue('draft');
    }
    const checkDraft = async () => {
      await expect(zhBody).toHaveValue(chinese);
      await expect(enBody).toHaveValue(english);
      for (const field of [zhBody, enBody]) {
        await field.focus();
        const box = await field.evaluate((node) => ({
          height: node.clientHeight,
          overflows: node.scrollWidth > node.clientWidth + 1,
          top: node.getBoundingClientRect().top + window.scrollY,
        }));
        expect(box.height).toBeGreaterThanOrEqual(360);
        expect(box.overflows).toBe(false);
        await (field === enBody ? zhBody : enBody).focus();
        expect(
          Math.abs(
            (await field.evaluate((node) => node.getBoundingClientRect().top + window.scrollY)) -
              box.top,
          ),
        ).toBeLessThanOrEqual(1);
      }
    };
    await checkDraft();
    const create = page.getByRole('button', {
      name: copy.announcements.createPrivateDraft,
      exact: true,
    });
    await enlarge();
    if (scenario.language === 'zh') await expectSingleLineActions(create);
    else await expectWholeWords(create);
    await create.click();
    await restore();
    await expect(
      page.getByRole('heading', { name: copy.announcements.detail.editorTitle, exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel(copy.announcements.englishTitle, { exact: true })).toHaveValue(
      'Shared editor notice',
    );
    await checkDraft();
    expect(writes[1].path).toBe(api + '/announcements');
    await enlarge();
    const actions = copy.announcements.detail;
    for (const name of [actions.saveDraft, actions.discard, actions.permanentlyDelete]) {
      const button = page.getByRole('button', { name, exact: true });
      if (scenario.language === 'zh') await expectSingleLineActions(button);
      else await expectWholeWords(button);
    }
    const details = page.locator('.announcement-editor-head summary');
    await expectControlsInFrame(details, '.announcement-editor-head');
    await details.click();
    await expect(details.locator('..').locator('.nb-fold__body')).toBeVisible();
    await expectControlsInFrame(details, '.announcement-editor-head');
    await details.click();
    await restore();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    if (screenshotDir)
      await page.screenshot({
        path: join(screenshotDir, `announcements-${scenario.role}.png`),
        fullPage: true,
      });
    const title = page.getByLabel(copy.announcements.englishTitle, { exact: true });
    const mine = 'Local ' + 'A'.repeat(120);
    await title.fill(mine);
    const save = page.getByRole('button', { name: actions.saveDraft, exact: true });
    await save.click();
    const comparison = page.getByRole('region', {
      name: copy.announcements.englishTitle,
      exact: true,
    });
    await expect(comparison).toBeVisible();
    await expect(save).toBeDisabled();
    await withEnlargedView(page, 320, 'both', async () => {
      const values = comparison.locator('.announcement-conflict__value');
      await expect(values).toHaveText([mine, latestTitle]);
      const buttons = comparison.getByRole('button');
      await expect(buttons).toHaveCount(2);
      for (const [i, label] of [actions.yourVersion, actions.latestVersion].entries()) {
        const text = values.nth(i);
        await expect(text).toHaveAttribute('tabindex', '0');
        await expect(text).toHaveAccessibleName(`${copy.announcements.englishTitle} · ${label}`);
        await buttons.nth(i).press('Shift+Tab');
        await expect(text).toBeFocused();
        await text.press('End');
        await expect.poll(() => text.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      }
      await expectControlsInFrame(values, '.announcement-conflict__versions dd');
      await expectControlsInFrame(buttons, '.announcement-conflict__versions dd');
      await expectWholeWords(buttons, '[A-Za-z]{3,}|使用|我的|最新|版本');
      await comparison.getByRole('button', { name: actions.useLatest }).click();
      await expect(title).toHaveValue(latestTitle);
      await expect(comparison).toHaveCount(0);
      await expect(save).toBeDisabled();
    });
    expect(writes).toHaveLength(3);
    expect(writes[2].body).toMatchObject({ expected_revision: '1', title_en: mine });
    expect(errors).toEqual([]);
  });
}
