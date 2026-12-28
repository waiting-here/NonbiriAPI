import { expect, test } from './test';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import { collectConsoleViolations, mockJson, mockPublicConfig, mockRoleSession } from './support';
import { numberedResponse } from './numbered-fixtures';

for (const locale of ['zh', 'en'] as const) {
  test(`shared page descriptions remain readable in both stations ${locale}`, async ({ page }) => {
    const guard = collectConsoleViolations(page);
    await page.addInitScript((lang) => {
      localStorage.setItem('nb.lang', lang);
      localStorage.setItem('nb.theme', lang === 'zh' ? 'dark' : 'light');
    }, locale);
    for (const station of ['user', 'admin'] as const) {
      await mockRoleSession(page, station, station);
      await mockPublicConfig(page, station);
    }
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/maintenance',
      body: { enabled: false, revision: '1' },
    });
    for (const path of ['/api/models', '/api/connections', '/admin/api/overview/endpoints']) {
      await page.route(`**${path}?**`, (route) =>
        route.fulfill({ json: numberedResponse([], '1', 20) }),
      );
    }
    for (const [origin, path] of [
      [USER_ORIGIN, '/models'],
      [USER_ORIGIN, '/endpoints'],
      [ADMIN_ORIGIN, '/endpoints'],
    ]) {
      await page.setViewportSize({ width: 3766, height: 900 });
      await page.goto(`${origin}${path}`);
      const header = page.locator('.nb-page-header');
      const servicesIndex = origin === USER_ORIGIN && path === '/endpoints';
      const heading = header.getByRole('heading', { level: 1 });
      await expect(heading).toBeVisible();
      const description = header.locator('.nb-page-header__description');
      const headerContent = servicesIndex ? header.getByRole('button') : description;
      await expect(headerContent).toBeVisible();
      const headerBox = (await header.boundingBox())!;
      if (servicesIndex) {
        await expect(headerContent).toHaveAccessibleName(
          locale === 'zh' ? '添加服务' : 'Add service',
        );
      } else {
        const descriptionBox = (await description.boundingBox())!;
        expect(descriptionBox.width).toBeLessThanOrEqual(Math.min(headerBox.width, 52 * 16) + 1);
        const lineHeight = await description.evaluate((node) =>
          parseFloat(getComputedStyle(node).lineHeight),
        );
        expect(descriptionBox.height).toBeLessThan(lineHeight * 1.5);
      }
      if (path === '/models') {
        const add = page.locator('.core-state__actions a');
        await expect(add).toHaveAttribute('href', '/endpoints?quickstart=1');
        for (const mode of ['text', 'page', 'both'] as const) {
          await withEnlargedView(page, 320, mode, async () => {
            await expectControlsInFrame(add, '.core-state');
            await expectWholeWords(add, '[a-zA-Z]{3,}|添加|服务');
          });
        }
      }
      if (process.env.NONBIRI_VISUAL_DIR && path === '/models') {
        await page.screenshot({
          path: `${process.env.NONBIRI_VISUAL_DIR}/models-${locale}-3766.png`,
        });
      }
      for (const width of [320, 390, 768, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(heading).toBeVisible();
        await expect(headerContent).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        const box = (await headerContent.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
    }
    guard.assertNone();
  });
}
