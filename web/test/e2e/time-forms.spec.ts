import { expect, test } from './test';
import { expectWholeWords, withEnlargedView } from '../controls';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';

const announcementID = `ann_${'A'.repeat(22)}`;
const originalEpoch = 1793511047; // The earlier occurrence of 01:30:47 in New York.
const cases = [
  {
    zone: 'America/New_York',
    locale: 'en',
    theme: 'light',
    width: 430,
    original: '2026-11-01T01:30',
    input: '2026-11-01T01:15:00',
    instant: 1793513700,
    local: '2026-11-01T01:15:00',
    offset: -18000,
    adjustment: 'fold_later',
  },
  {
    zone: 'America/New_York',
    locale: 'en',
    theme: 'dark',
    width: 390,
    original: '2026-11-01T01:30',
    instant: 1772955000,
    local: '2026-03-08T03:30:00',
    offset: -14400,
    adjustment: 'gap_shifted',
  },
  {
    zone: 'America/New_York',
    locale: 'zh',
    theme: 'light',
    width: 320,
    original: '2026-11-01T01:30',
    instant: 1772955000,
    local: '2026-03-08T03:30:00',
    offset: -14400,
    adjustment: 'gap_shifted',
  },
  {
    zone: 'UTC',
    locale: 'en',
    theme: 'light',
    width: 1280,
    original: '2026-11-01T05:30',
    instant: 1772937000,
    local: '2026-03-08T02:30:00',
    offset: 0,
    adjustment: 'none',
  },
  {
    zone: 'Asia/Kolkata',
    locale: 'zh',
    theme: 'dark',
    width: 360,
    original: '2026-11-01T11:00',
    instant: 1772917200,
    local: '2026-03-08T02:30:00',
    offset: 19800,
    adjustment: 'none',
  },
] as const;

test('announcement settings stay usable when title and body validation changes', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  await page.route('**/admin/api/time-context', (route) =>
    route.fulfill({ json: { mode: 'site', offset_minutes: 330 } }),
  );
  await page.route('**/admin/api/announcements**', async (route) => {
    expect(route.request().method()).toBe('GET');
    await route.fulfill({
      json: {
        data: [],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
      },
    });
  });
  await page.goto(`${ADMIN_ORIGIN}/announcements`);
  await page.getByRole('button', { name: '创建草稿', exact: true }).click();
  const expiry = page.getByLabel('到期时间（可选）', { exact: true });
  const pin = page.getByRole('checkbox', { name: '置顶', exact: true });
  const save = page.getByRole('button', { name: '创建私有草稿', exact: true });
  const body = page.getByLabel('中文正文', { exact: true });
  await expect(expiry).toBeEnabled();
  await pin.check();
  await page.getByLabel('中文标题', { exact: true }).fill('时间测试');
  await body.focus();
  await expect(save).toBeDisabled();
  await expect(pin).toBeVisible();
  await body.fill('测试正文');
  await expect(save).toBeEnabled();
  await expect(expiry).toBeVisible();
  await expect(pin).toBeChecked();
  await pin.uncheck();
  await expect(pin).not.toBeChecked();

  // The first native date segment can change without any input or change event.
  await expiry.focus();
  await page.keyboard.press('1');
  await expect(save).toBeDisabled();
  await expiry.blur();
  await expect(expiry).toHaveAttribute('aria-invalid', 'true');
  await expiry.fill('2027-01-15T11:03');
  await expect(save).toBeEnabled();
  await expiry.fill('');
  await expect(save).toBeEnabled();
  await expect(expiry).not.toHaveAttribute('aria-invalid', 'true');
  guard.assertNone();
});

for (const scenario of cases) {
  const inputLocal = 'input' in scenario ? scenario.input : '2026-03-08T02:30:00';
  test.describe(`${scenario.zone} ${scenario.locale} ${scenario.theme}`, () => {
    test.use({ timezoneId: scenario.zone, viewport: { width: scenario.width, height: 1000 } });
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(({ locale, theme }) => {
        localStorage.setItem('nb.lang', locale);
        localStorage.setItem('nb.theme', theme);
      }, scenario);
      await page.emulateMedia({ reducedMotion: 'reduce' });
    });

    test('administrator preserves an unchanged instant in site time, saves and reloads', async ({
      page,
    }) => {
      const guard = collectConsoleViolations(page);
      await mockPublicConfig(page, 'admin');
      await mockRoleSession(page, 'admin', 'admin');
      const siteOffset = scenario.zone === 'UTC' ? 0 : scenario.zone === 'Asia/Kolkata' ? 330 : 480;
      const originalSiteText = new Date((originalEpoch + siteOffset * 60) * 1000)
        .toISOString()
        .slice(0, 16);
      const editedEpoch = Date.parse(inputLocal + 'Z') / 1000 - siteOffset * 60;
      await page.route('**/admin/api/time-context', (route) =>
        route.fulfill({ json: { mode: 'site', offset_minutes: siteOffset } }),
      );
      const browserZone = await page.evaluate(
        () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      );
      expect(
        scenario.zone === 'Asia/Kolkata' ? ['Asia/Kolkata', 'Asia/Calcutta'] : [scenario.zone],
      ).toContain(browserZone);
      let authority = {
        id: announcementID,
        state: 'draft',
        revision: '1',
        published: null,
        draft: {
          zh: { title: '时间测试', body: '测试正文' },
          en: { title: 'Time example', body: 'Example body' },
        },
        severity: 'important',
        pinned: false,
        dismissible: true,
        expires_at: originalEpoch,
        withdrawn_at: null,
        created_at: 1770000000,
        updated_at: 1770000000,
      };
      const submitted: number[] = [];
      await page.route('**/admin/api/announcements**', async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === 'GET') {
          await route.fulfill({
            json: path.endsWith(announcementID)
              ? authority
              : {
                  data: [authority],
                  next_cursor: null,
                  pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
                },
          });
        } else if (request.method() === 'PATCH' && path.endsWith(announcementID)) {
          const body = request.postDataJSON();
          expect(body.expected_revision).toBe(authority.revision);
          expect(body.severity).toBe('important');
          expect(Number.isSafeInteger(body.expires_at)).toBe(true);
          submitted.push(body.expires_at);
          authority = {
            ...authority,
            draft: {
              zh: { title: body.title_zh, body: body.body_zh },
              en: { title: body.title_en, body: body.body_en },
            },
            expires_at: body.expires_at,
            revision: String(Number(authority.revision) + 1),
          };
          await route.fulfill({ json: { id: announcementID, revision: authority.revision } });
        } else await route.fallback();
      });
      await page.route('**/admin/api/time/resolve?**', async (route) => {
        throw new Error(
          'Site time must not use the browser-zone resolver: ' + route.request().url(),
        );
      });
      await page.goto(`${ADMIN_ORIGIN}/announcements`);
      const pin = scenario.locale === 'en' ? 'Pinned' : '置顶';
      const pinned = page.getByRole('checkbox', { name: pin, exact: true });
      // Click as soon as the editor mounts, before waiting for the time input to settle.
      await page.evaluate((text) => {
        const observer = new MutationObserver(() => {
          const label = Array.from(document.querySelectorAll('label')).find(
            (item) => item.textContent === text,
          );
          if (label) {
            observer.disconnect();
            label.click();
          }
        });
        observer.observe(document.body, { childList: true, subtree: true });
      }, pin);
      await page
        .getByRole('button', { name: scenario.locale === 'en' ? 'Edit' : '编辑', exact: true })
        .click();
      const expiry = page.getByLabel(scenario.locale === 'en' ? 'Expiry' : '到期时间', {
        exact: true,
      });
      const save = page.getByRole('button', {
        name: scenario.locale === 'en' ? 'Save private draft' : '保存私有草稿',
        exact: true,
      });
      await expect(pinned).toBeChecked();
      await expect(expiry).toHaveValue(originalSiteText);
      await withEnlargedView(page, 320, 'both', async () => {
        const readout = expiry.locator('..').locator('time');
        await expect(readout).toHaveAttribute('datetime', originalSiteText);
        await expectWholeWords(readout, '[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{2}:[0-9]{2}');
        await withEnlargedView(page, 280, 'both', async () => {
          await expectWholeWords(
            readout,
            `[0-9]{4}|${originalSiteText.slice(5, 10)}|[0-9]{2}:[0-9]{2}`,
          );
        });
        const dismiss = scenario.locale === 'en' ? 'Dismissible' : '允许关闭';
        const label = page.getByText(pin, { exact: true });
        const severity = page.getByRole('combobox', {
          name: scenario.locale === 'en' ? 'Severity' : '严重度',
          exact: true,
        });
        await expect(severity).toHaveValue('important');
        const choice = page.locator('.nb-wrapping-select__label');
        const important = scenario.locale === 'en' ? 'Important' : '重要';
        await expect(choice).toHaveText(important);
        await expectWholeWords(choice, important);
        await severity.selectOption('warning');
        await expect(severity).toHaveValue('warning');
        await severity.selectOption('important');
        await expectWholeWords(label, pin);
        await expectWholeWords(page.getByText(dismiss, { exact: true }), dismiss);
        await pinned.press('Space');
        await expect(pinned).not.toBeChecked();
        await label.click();
        await expect(pinned).toBeChecked();
        await pinned.press('Space');
        await expect(pinned).not.toBeChecked();
        const zone = page.locator('.time-input-hint').filter({ hasText: 'UTC' });
        await expectWholeWords(zone, 'UTC[+-][0-9]{2}:[0-9]{2}|[A-Za-z]{4,}');
      });
      await page
        .getByLabel(scenario.locale === 'en' ? 'Chinese title' : '中文标题', { exact: true })
        .fill('时间测试更新');
      await save.click();
      await expect.poll(() => submitted).toEqual([originalEpoch]);
      await expect(save).toBeDisabled();
      await expect(expiry).toBeEnabled();
      await page.reload();
      await expect(expiry).toHaveValue(originalSiteText);
      await expiry.fill(inputLocal.slice(0, 16));
      await expect(save).toBeEnabled();
      await expiry.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `../tmp/time-admin-${scenario.locale}-${scenario.width}.png`,
        fullPage: true,
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await save.click();
      await expect.poll(() => submitted).toEqual([originalEpoch, editedEpoch]);
      await expect(save).toBeDisabled();
      await expect(expiry).toBeEnabled();
      await page.reload();
      await expect(expiry).toHaveValue(inputLocal.slice(0, 16));
      guard.assertNone();
    });

    test('ordinary user applies and clears a locally resolved history filter', async ({ page }) => {
      const guard = collectConsoleViolations(page);
      await mockPublicConfig(page, 'user');
      await mockRoleSession(page, 'user', 'user');
      const browserZone = await page.evaluate(
        () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      );
      expect(
        scenario.zone === 'Asia/Kolkata' ? ['Asia/Kolkata', 'Asia/Calcutta'] : [scenario.zone],
      ).toContain(browserZone);
      const queries: URLSearchParams[] = [];
      await page.route('**/api/limited-activities/picture-book/wallet', (route) =>
        route.fulfill({ json: { general: '0', sketch_paper: '0', sketch_brush: '0' } }),
      );
      await page.route('**/api/credits/history**', async (route) => {
        const params = new URL(route.request().url()).searchParams;
        queries.push(params);
        await route.fulfill({
          json: {
            data: [],
            page: '1',
            page_size: 20,
            total: '0',
            total_pages: '1',
            anchor: null,
            game_balance: '0',
            current_balance: '0',
            server_now: 1800000000,
          },
        });
      });
      let releaseTime!: () => void;
      const pendingTime = new Promise<void>((resolve) => {
        releaseTime = resolve;
      });
      await page.route('**/api/time/resolve?**', async (route) => {
        const params = new URL(route.request().url()).searchParams;
        expect(params.get('local')).toBe(inputLocal);
        expect(params.get('time_zone')).toBe(browserZone);
        await pendingTime;
        await route.fulfill({
          json: {
            instant: scenario.instant,
            local: scenario.local,
            time_zone: browserZone,
            offset_seconds: scenario.offset,
            adjustment: scenario.adjustment,
          },
        });
      });
      await page.goto(`${USER_ORIGIN}/credits`);
      await expect(page.locator('.nb-filter')).toBeVisible();
      const more = page.locator('.nb-filter__more > summary');
      if (await more.isVisible()) await more.click();
      const from = page.locator('input[type="datetime-local"]').first();
      await withEnlargedView(page, 280, 'both', async () => {
        const prompt = from.locator('..').locator('.nb-date-prompt');
        await expect(prompt).toHaveAttribute('aria-hidden', 'true');
        await expect(prompt).toHaveText(scenario.locale === 'en' ? 'Date & time' : '日期和时间');
        await expect(from).toHaveValue('');
        const frame = from.locator('..');
        const height = await frame.evaluate((element) => element.clientHeight);
        await from.focus();
        await expect(from).toBeFocused();
        await expect(prompt).toBeHidden();
        expect(await frame.evaluate((element) => element.clientHeight)).toBe(height);
        await from.blur();
        if (
          await page.evaluate(() =>
            CSS.supports('selector(input::-webkit-calendar-picker-indicator)'),
          )
        ) {
          await expect(prompt).toBeVisible();
          await expectWholeWords(prompt, 'Date|time|日期|时间');
        }
      });
      await from.focus();
      await page.keyboard.press('1');
      await from.blur();
      await expect(from).toHaveAttribute('aria-invalid', 'true');
      await page.locator('.nb-filter__actions button').last().click();
      await expect(from).not.toHaveAttribute('aria-invalid', 'true');
      expect(await from.evaluate((element: HTMLInputElement) => element.validity.badInput)).toBe(
        false,
      );
      if ((await more.isVisible()) && !(await from.isVisible())) await more.click();
      await from.fill(inputLocal.slice(0, 16));
      const apply = page.getByRole('button', {
        name: scenario.locale === 'en' ? 'Apply filters' : '应用筛选',
        exact: true,
      });
      await apply.click();
      await expect(page.locator('.credit-history .field-error[role="alert"]')).toBeVisible();
      expect(queries.some((query) => query.has('from'))).toBe(false);
      const resolved = page.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/time/resolve',
      );
      releaseTime();
      await resolved;
      if (scenario.adjustment !== 'none')
        await expect(
          page.getByText(scenario.local.replace('T', ' '), { exact: false }),
        ).toBeVisible();
      await expect(apply).toBeEnabled();
      await from.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `../tmp/time-user-${scenario.locale}-${scenario.width}.png`,
        fullPage: true,
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await apply.click();
      await expect.poll(() => queries.at(-1)?.get('from')).toBe(String(scenario.instant));
      await page
        .getByRole('button', {
          name: scenario.locale === 'en' ? 'Reset' : '重置',
          exact: true,
        })
        .click();
      await expect(from).toHaveValue('');
      expect(new URL(page.url()).searchParams.has('from')).toBe(false);
      await page.reload();
      await expect(from).toHaveValue('');
      await expect.poll(() => queries.at(-1)?.has('from')).toBe(false);
      guard.assertNone();
    });
  });
}
