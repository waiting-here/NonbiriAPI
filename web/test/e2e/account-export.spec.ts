import { readFile } from 'node:fs/promises';
import { expect, test } from './test';
import { expectWholeWords, withEnlargedView } from '../controls';
import { USER_ORIGIN } from './ports';
import {
  collectConsoleViolations,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';

for (const locale of ['en', 'zh'] as const) {
  test(`downloads the current account export after verification in ${locale}`, async ({ page }) => {
    const guard = collectConsoleViolations(page);
    await page.setViewportSize({ width: locale === 'zh' ? 390 : 1440, height: 900 });
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/me',
      body: userSession('user'),
    });
    await page.addInitScript((language) => {
      localStorage.setItem('nb.lang', language);
      sessionStorage.setItem('nb.pending.elevation', 'export');
      sessionStorage.setItem('nb.pending.elevation.account', '1');
      document.cookie = 'nb_elevated=synthetic_export_capability; Path=/; SameSite=Lax';
    }, locale);
    const exportedDocument = {
      schema_version: 44,
      generated_at: 1_700_000_000,
      user: { id: '1' },
      bluewhale: {
        sessions: [],
        bests: [],
        express_first_cleared: false,
        voyage_first_cleared: false,
      },
    };
    let requests = 0;
    await page.route(`${USER_ORIGIN}/api/account/export`, async (route) => {
      requests++;
      expect(route.request().method()).toBe('POST');
      expect(route.request().headers()['x-elevated-token']).toBe('synthetic_export_capability');
      await route.fulfill({
        headers: {
          'content-type': 'application/json',
          'content-disposition': 'attachment; filename="nonbiriapi-account-export-v44.json"',
          'cache-control': 'no-store',
        },
        body: JSON.stringify(exportedDocument),
      });
    });
    const pending = page.waitForEvent('download');
    await page.goto(`${USER_ORIGIN}/account`);
    const download = await pending;
    expect(download.suggestedFilename()).toBe('nonbiriapi-account-export-v44.json');
    expect(JSON.parse(await readFile((await download.path())!, 'utf8'))).toEqual(exportedDocument);
    expect(requests).toBe(1);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(await page.evaluate(() => document.cookie)).not.toContain('nb_elevated');
    expect(await page.evaluate(() => sessionStorage.getItem('nb.pending.elevation'))).toBeNull();
    guard.assertNone();
  });

  test(`failed export verification keeps a usable retry action in ${locale}`, async ({ page }) => {
    const { user } = userSession('user');
    await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), locale);
    await mockPublicConfig(page, 'user');
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/session',
      body: { user: { ...user, lang: locale, discord_access: 'unavailable' } },
    });
    let attempts = 0;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(USER_ORIGIN + '/api/auth/elevate', async (route) => {
      expect(route.request().method()).toBe('POST');
      attempts += 1;
      if (attempts === 1) await pending;
      return route.fulfill({
        status: 503,
        json: { error: { code: 'service_unavailable', message: 'Unavailable.' } },
      });
    });
    await page.goto(USER_ORIGIN + '/account');
    const card = page.getByRole('main').locator('.core-card').nth(1);
    const start = card.getByRole('button');
    const retry = page.getByRole('main').locator('.core-card').first().getByRole('button');
    await expect(start).toBeEnabled();
    await withEnlargedView(page, 280, 'both', async () => {
      await page.setViewportSize({ width: 280, height: 656 });
      try {
        await start.press('Enter');
        await expect(start).toBeDisabled();
        await expect(start).toBeFocused();
        await page.keyboard.press('Space');
        await page.keyboard.press('Enter');
        if (locale === 'en') await retry.focus();
      } finally {
        release();
      }
      const alert = card.getByRole('alert');
      await expect(alert).toContainText('Discord');
      await expectWholeWords(alert, '[A-Za-z]{3,}|无法|开始|身份|验证');
      await expect(start).toBeEnabled();
      const current = locale === 'en' ? retry : start;
      await expect(current).toBeFocused();
      await expect(current).toBeInViewport({ ratio: 0.99 });
      expect(attempts).toBe(1);
      await start.press('Enter');
      await expect.poll(() => attempts).toBe(2);
      await expect(start).toBeEnabled();
      await expect(start).toBeFocused();
      await expect(start).toBeInViewport({ ratio: 0.99 });
    });
    expect(await page.evaluate(() => sessionStorage.getItem('nb.pending.elevation'))).toBeNull();
    expect(attempts).toBe(2);
  });
}
