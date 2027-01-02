import {
  clickDisclosure,
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  setControlChecked,
  withEnlargedView,
} from '../controls';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from './test';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertNoSensitiveBrowserPersistence,
  assertReadableSelection,
  assertReadablePlaceholder,
  installURLPersistenceObserver,
  mockPublicConfig,
  mockRoleSession,
} from './support';
import { MFA_FIXTURE_SECRET, MFA_FIXTURE_SESSION, mockAccountMfa } from '../fixtures/mfa';
import { managedUserFixture } from '../fixtures/managedUsers';
import en from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import zh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };

for (const width of [1440, 390])
  for (const theme of ['light', 'dark'] as const) {
    test(`account MFA setup ${width} ${theme}`, async ({ page, context }) => {
      const language = theme === 'dark' ? 'zh' : 'en';
      const copy = (language === 'zh' ? zh : en).mfa;
      const errors: { type: string; length: number }[] = [];
      page.on('pageerror', (error) =>
        errors.push({ type: 'pageerror', length: error.message.length }),
      );
      page.on('console', (message) => {
        if (!['error', 'warning'].includes(message.type())) return;
        if (/^Failed to load resource:.*403/.test(message.text())) return;
        errors.push({ type: message.type(), length: message.text().length });
      });
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(
        ({ theme, language }) => {
          localStorage.setItem('nb.theme', theme);
          localStorage.setItem('nb.lang', language);
        },
        { theme, language },
      );
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      const fixture = await mockAccountMfa(page, { required: true });
      await installURLPersistenceObserver(context, [MFA_FIXTURE_SECRET]);
      await page.goto(USER_ORIGIN + '/account');
      await expect(page.getByRole('heading', { name: copy.setupTitle, exact: true })).toBeVisible();
      const qr = page.getByRole('img', { name: copy.qrLabel });
      await expect(qr).toBeVisible();
      await expect.poll(() => qr.evaluate((node) => (node as HTMLCanvasElement).width)).toBe(224);
      await expect(
        page.getByRole('button', { name: copy.confirmSetup, exact: true }),
      ).toBeInViewport({ ratio: 1 });
      if (language === 'zh' && width === 390) {
        await withEnlargedView(page, 320, 'text', async () => {
          const summary = page.locator('.mfa-setup summary');
          await expectControlsInFrame(summary, '.mfa-setup');
          await expectSingleLineActions(summary.locator('strong'));
        });
      }
      await clickDisclosure(page.getByText(copy.manualKey, { exact: true }));
      await expect(page.getByLabel(copy.setupKey, { exact: true })).toHaveValue(MFA_FIXTURE_SECRET);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const directory = process.env.NONBIRI_VISUAL_DIR;
      if (directory) {
        await mkdir(directory, { recursive: true });
        await page.screenshot({ path: join(directory, `mfa-setup-${width}-${theme}.png`) });
      }
      await page.getByLabel(copy.code, { exact: true }).fill('000000');
      await page.getByRole('button', { name: copy.confirmSetup, exact: true }).click();
      await expect(page.getByText(copy.invalidCode, { exact: true })).toBeVisible();
      await expect(page.getByLabel(copy.code, { exact: true })).toHaveValue('');
      if (directory)
        await page.screenshot({ path: join(directory, `mfa-error-${width}-${theme}.png`) });
      await page.getByLabel(copy.code, { exact: true }).fill('123456');
      await page.getByLabel(copy.code, { exact: true }).press('Enter');
      await expect(
        page.getByRole('heading', { name: copy.accountTitle, exact: true }),
      ).toBeVisible();
      await expect(qr).toHaveCount(0);
      await expect(page.getByRole('button', { name: copy.disable, exact: true })).toHaveCount(0);
      expect(
        fixture.writes
          .filter((write) => write.path.endsWith('/confirm'))
          .map((write) => write.code),
      ).toEqual(['000000', '123456']);
      expect(fixture.sessionChecks).not.toContain(false);
      await assertNoSensitiveBrowserPersistence(page, [MFA_FIXTURE_SECRET]);
      expect(errors).toEqual([]);
    });
  }

test('a missing login check stops enrollment until the user reloads', async ({ page }) => {
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const fixture = await mockAccountMfa(page, { required: true });
  await page.route(
    USER_ORIGIN + '/api/session',
    (route) =>
      route.fulfill({
        status: 403,
        json: { error: { code: 'mfa_required', message: 'Authenticator required.' } },
      }),
    { times: 1 },
  );
  await page.goto(USER_ORIGIN + '/account');
  await expect(page.getByRole('alert')).toContainText(en.common.checkAccountBeforeRetry);
  await expect(page.getByRole('img', { name: en.mfa.qrLabel })).toHaveCount(0);
  expect(fixture.sessionChecks).toEqual([]);
  await page.getByRole('button', { name: en.common.reload, exact: true }).click();
  await expect(page.getByRole('img', { name: en.mfa.qrLabel })).toBeVisible();
  expect(fixture.sessionChecks).toContain(true);
  expect(fixture.sessionChecks).not.toContain(false);
  expect(fixture.writes.map((write) => write.path)).toEqual(['/api/auth/mfa/setup']);
});

for (const required of [false, true]) {
  test(`large text keeps authenticator setup square and readable (required=${required})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    await mockAccountMfa(page, { required });
    await page.goto(USER_ORIGIN + '/account');
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
    });
    await page.evaluate(async () => await document.fonts.ready);
    if (!required) {
      const enable = page.getByRole('button', { name: en.mfa.enable, exact: true });
      await expect(enable).toBeVisible();
      const overflow = await page
        .locator(
          '.account-preference-row .nb-seg, .account-preference-row .nb-seg label, .mfa-actions button',
        )
        .evaluateAll((elements) =>
          elements
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => [el.className, el.clientWidth, el.scrollWidth]),
        );
      expect.soft(overflow).toEqual([]);
      await withEnlargedView(page, 390, 'page', async () => {
        await expectWholeWords(enable);
      });
      await enable.click();
    }
    const qr = page.getByRole('img', { name: en.mfa.qrLabel });
    await expect(qr).toBeVisible();
    await expect.poll(() => qr.evaluate((el) => (el as HTMLCanvasElement).width)).toBe(224);
    const confirm = page.getByRole('button', { name: en.mfa.confirmSetup, exact: true });
    await expect(confirm).toBeVisible();
    for (const width of [320, 305, 390, 568, 641]) {
      await page.setViewportSize({ width, height: 740 });
      if (required) {
        const languages = page.locator('.nb-public-shell__actions .lang-switcher');
        const labels = await languages.evaluate((group) => {
          const frame = group.getBoundingClientRect();
          return Array.from(group.querySelectorAll('button'), (button) => {
            const range = document.createRange();
            range.selectNodeContents(button);
            const box = button.getBoundingClientRect();
            return {
              text: button.textContent,
              lines: new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top)))
                .size,
              inside: box.left >= frame.left && box.right <= frame.right && box.right <= innerWidth,
            };
          });
        });
        expect.soft(labels, String(width)).toEqual([
          { text: '中文', lines: 1, inside: true },
          { text: 'EN', lines: 1, inside: true },
        ]);
      }
      const metrics = await qr.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const frame = el.closest('[role="alertdialog"], .mfa-challenge')!;
        const parent = el.parentElement!.getBoundingClientRect();
        return {
          width: rect.width,
          height: rect.height,
          offset: Math.round(rect.left),
          right: rect.right,
          inside: rect.left >= parent.left - 1 && rect.right <= parent.right + 1,
          overflow: document.documentElement.scrollWidth - innerWidth,
          clipped: Array.from(
            frame.querySelectorAll('button,summary,h2,p,form,.mfa-setup,.mfa-stack'),
          )
            .filter((e) => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1)
            .map((e) => [e.className, e.clientWidth, e.scrollWidth]),
        };
      });
      expect.soft(metrics.width, JSON.stringify(metrics)).toBeGreaterThan(0);
      expect
        .soft(Math.abs(metrics.height - metrics.width), JSON.stringify(metrics))
        .toBeLessThan(1);
      expect.soft(metrics.right, JSON.stringify(metrics)).toBeLessThanOrEqual(width + 1);
      expect.soft(metrics.offset).toBeGreaterThanOrEqual(0);
      expect.soft(metrics.inside).toBe(true);
      expect.soft(metrics.overflow).toBeLessThanOrEqual(0);
      expect.soft(metrics.clipped).toEqual([]);
    }
  });
}

for (const outcome of ['recover', 'leave', 'denied'] as const) {
  test(`retry authenticator status without repeating account actions (${outcome})`, async ({
    page,
  }) => {
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    const fixture = await mockAccountMfa(page);
    const requests: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route(USER_ORIGIN + '/api/auth/mfa', async (route) => {
      const req = route.request();
      requests.push(req.method());
      expect(req.headers()['x-mfa-session']).toBe(MFA_FIXTURE_SESSION);
      if (requests.length === 2) await gate;
      if (requests.length > 2) {
        if (outcome !== 'denied') return route.fallback();
        return route.fulfill({
          status: 403,
          json: { error: { code: 'forbidden', message: 'Access denied.' } },
        });
      }
      return route.fulfill({
        status: 429,
        json: { error: { code: 'rate_limited', message: 'Try again soon.' } },
      });
    });
    await page.goto(USER_ORIGIN + '/account');
    const panel = page.locator('.mfa-stack');
    const retry = panel.getByRole('button', { name: en.common.retry });
    const other = page.locator('.account-profile .core-copy-value button');
    await expect(other).toBeVisible();
    await expect(panel.getByRole('alert')).toBeVisible();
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
    await expect(retry).toBeEnabled();
    await expect(retry).toBeFocused();
    if (outcome === 'leave') {
      await other.focus();
      await retry.dispatchEvent('click');
    } else {
      await retry.press('Enter');
    }
    await expect(retry).toHaveCount(0);
    if (outcome === 'denied') {
      await expect(panel.getByRole('alert')).toBeVisible();
      await expect(panel.getByRole('button')).toHaveCount(0);
    } else {
      await expect(panel.getByRole('button', { name: en.mfa.enable })).toBeVisible();
    }
    const title = page.getByRole('heading', { name: en.mfa.accountTitle, exact: true });
    await expect(outcome === 'leave' ? other : title).toBeFocused();
    expect(requests).toEqual(['GET', 'GET', 'GET']);
    expect(fixture.writes).toEqual([]);
  });
}

test('optional account enables and disables an authenticator with a new code', async ({ page }) => {
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const fixture = await mockAccountMfa(page);
  await page.goto(USER_ORIGIN + '/account');
  await page.getByRole('button', { name: en.mfa.enable, exact: true }).click();
  await page.getByLabel(en.mfa.code, { exact: true }).fill('123456');
  await page.getByRole('button', { name: en.mfa.confirmSetup, exact: true }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await page.getByRole('button', { name: en.mfa.disable, exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByText(en.mfa.freshCodeHelp, { exact: true })).toBeVisible();
  await dialog.getByLabel(en.mfa.code, { exact: true }).fill('654321');
  await dialog.getByRole('button', { name: en.mfa.disableConfirm, exact: true }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: en.mfa.enable, exact: true })).toBeVisible();
  expect(fixture.state.enrolled).toBe(false);
  expect(fixture.sessionChecks).not.toContain(false);
});

test('expiry preserves the announcement editor and never replays a write', async ({ page }) => {
  await mockRoleSession(page, 'user', 'level6');
  await mockPublicConfig(page, 'user');
  const fixture = await mockAccountMfa(page, { enrolled: true, verified: true });
  const id = 'ann_' + 'A'.repeat(22);
  const notice = {
    id,
    state: 'draft',
    revision: '1',
    draft: { zh: null, en: { title: 'Original title', body: 'Original body' } },
    published: null,
    severity: 'info',
    pinned: false,
    dismissible: true,
    expires_at: null,
    withdrawn_at: null,
    created_at: 1800000000,
    updated_at: 1800000000,
  };
  let writes = 0;
  await page.route('**/api/steward/announcements/**', async (route) => {
    if (route.request().method() === 'PATCH') writes++;
    if (!fixture.state.verified) {
      await route.fulfill({
        status: 403,
        json: { error: { code: 'mfa_required', message: 'Verify authenticator.' } },
      });
      return;
    }
    await route.fulfill({ json: notice });
  });
  await page.goto(USER_ORIGIN + '/steward?tab=announcements&announcement=' + id);
  const input = page.getByLabel('English title', { exact: true });
  await input.fill('Keep this edited title');
  await input.evaluate((node) => node.setAttribute('data-kept-input', 'same'));
  fixture.state.verified = false;
  await page.getByRole('button', { name: 'Save private draft', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: en.mfa.verifyTitle });
  await expect(dialog).toBeVisible();
  await expect(input).toHaveAttribute('data-kept-input', 'same');
  const directory = process.env.NONBIRI_VISUAL_DIR;
  if (directory) {
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: join(directory, 'mfa-recovery-dialog.png') });
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(input).toHaveValue('Keep this edited title');
  await page.getByRole('button', { name: en.mfa.verify, exact: true }).click();
  await page.getByLabel(en.mfa.code, { exact: true }).fill('654321');
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: en.mfa.verify, exact: true })
    .click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(input).toHaveValue('Keep this edited title');
  await expect(input).toHaveAttribute('data-kept-input', 'same');
  expect(writes).toBe(1);
  expect(fixture.sessionChecks).not.toContain(false);
});

test('administrator reset requires confirmation and fresh elevation', async ({ page }) => {
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  const target = managedUserFixture();
  let enrolled = true;
  let resets = 0;
  let elevations = 0;
  await page.route('**/admin/api/auth/elevate', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ password: 'synthetic-password' });
    elevations++;
    await route.fulfill({
      json: { token: 'synthetic-elevation', expires_at: Math.floor(Date.now() / 1000) + 300 },
    });
  });
  await page.route('**/admin/api/users**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/mfa/reset')) {
      expect(route.request().headers()['x-elevated-token']).toBe('synthetic-elevation');
      expect(route.request().postData()).toBeNull();
      resets++;
      enrolled = false;
      await route.fulfill({ json: { enrolled: false } });
    } else if (path.endsWith('/mfa')) await route.fulfill({ json: { enrolled } });
    else if (path.endsWith('/7')) await route.fulfill({ json: target });
    else
      await route.fulfill({
        json: {
          data: [target],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
        },
      });
  });
  await page.goto(ADMIN_ORIGIN + '/users?user=7');
  await page.getByRole('button', { name: en.mfa.reset, exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: en.mfa.resetTitle });
  await expect(
    dialog.getByRole('button', { name: en.mfa.resetConfirm, exact: true }),
  ).toBeDisabled();
  expect(resets).toBe(0);
  await dialog
    .getByLabel(en.management.users.elevatedPassword, { exact: true })
    .fill('synthetic-password');
  await page.keyboard.press('Control+k');
  await expect(
    dialog.getByLabel(en.management.users.elevatedPassword, { exact: true }),
  ).toBeFocused();
  await expect(page.locator('#admin-navigation.is-open')).toHaveCount(0);
  const directory = process.env.NONBIRI_VISUAL_DIR;
  if (directory) {
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: join(directory, 'mfa-admin-reset-dialog.png') });
  }
  await dialog.getByRole('button', { name: en.mfa.resetConfirm, exact: true }).click();
  await expect(page.getByText(en.mfa.resetDone, { exact: true })).toBeVisible();
  expect(resets).toBe(1);
  expect(elevations).toBe(1);
  await expect(page.getByRole('button', { name: en.mfa.reset, exact: true })).toHaveCount(0);
});

test('administrator level requirements default off and save independently', async ({ page }) => {
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  const catalog = Array.from({ length: 6 }, (_, index) => {
    const level = index + 1;
    const key = `mfa_required_level_${level}`;
    return {
      key,
      group: 'access',
      type: 'boolean',
      title: { zh: `L${level} 要求验证器`, en: `Require authenticator for L${level}` },
      description: {
        zh: '按当前有效等级要求验证器。',
        en: 'Require an authenticator for the current effective level.',
      },
      unit: null,
      nullable: false,
      null_writable: false,
      raw_default: false,
      effective_fallback: false,
      minimum: null,
      maximum: null,
      step: null,
      allowed_values: [],
      zero_semantics: { zh: '不适用', en: 'Not applicable' },
      null_semantics: { zh: '不接受', en: 'Not accepted' },
      empty_semantics: { zh: '不接受', en: 'Not accepted' },
      independent_gates: [],
      write_endpoint: '/admin/api/site-config/' + key,
    };
  });
  let revision = '1';
  const values: Record<string, boolean> = Object.fromEntries(
    catalog.map((entry) => [entry.key, false]),
  );
  let saved: unknown;
  await page.route('**/admin/api/site-config**', async (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/catalog')) {
      await route.fulfill({ json: { data: catalog } });
    } else if (route.request().method() === 'PATCH') {
      const input = route.request().postDataJSON() as {
        values: Record<string, boolean>;
        expected_revision: string;
      };
      saved = input;
      Object.assign(values, input.values);
      revision = '2';
      await route.fulfill({ json: { revision, changed_keys: Object.keys(input.values) } });
    } else await route.fulfill({ json: { revision, values } });
  });
  await page.goto(ADMIN_ORIGIN + '/settings?group=access');
  for (let level = 1; level <= 6; level++)
    await expect(
      page.getByRole('switch', { name: `Require authenticator for L${level}`, exact: true }),
    ).not.toBeChecked();
  await setControlChecked(
    page.getByRole('switch', { name: 'Require authenticator for L6', exact: true }),
    true,
  );
  for (const [width, mode] of [
    [320, 'text'],
    [1152, 'text'],
    [1140, 'page'],
  ] as const) {
    await withEnlargedView(page, width, mode, async () => {
      const item = page.locator('.nb-setting.is-dirty');
      await expectControlsInFrame(
        item.locator('.nb-toggle, .nb-setting__metadata, .nb-badge, summary, button'),
        '.nb-setting',
      );
      await expectWholeWords(item.locator('.nb-toggle, .nb-setting__metadata'));
      const group = page.getByRole('combobox', { name: 'Setting groups', exact: true });
      await expect(group).toHaveValue('access');
      await assertReadableSelection(group);
      await assertReadablePlaceholder(page.locator('input.settings-search'));
    });
  }
  await page.getByRole('button', { name: 'Save all changes', exact: true }).click();
  expect(saved).toBeUndefined();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Save all changes', exact: true })
    .click();
  await expect
    .poll(() => saved)
    .toEqual({ expected_revision: '1', values: { mfa_required_level_6: true } });
  for (let level = 1; level <= 5; level++)
    await expect(
      page.getByRole('switch', { name: `Require authenticator for L${level}`, exact: true }),
    ).not.toBeChecked();
});
