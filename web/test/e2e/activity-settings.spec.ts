import { withEnlargedView } from '../controls';
import { creditFund } from '../fixtures/creditFund';
import { attendancePage, attendanceAssets } from '../unit/attendance';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from './test';
import { ADMIN_ORIGIN } from './ports';
import { collectConsoleViolations, mockRoleSession, mockPublicConfig, mockJson } from './support';
import { limitedActivity } from '../fixtures/limitedActivities';

test('schedule Fat Fish from the directory without changing the picture book', async ({ page }) => {
  const guard = collectConsoleViolations(page);
  await page.setViewportSize({ width: 390, height: 860 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  const path = '/admin/api/limited-activities/';
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: path + 'picture-book',
    body: limitedActivity(),
  });
  const writes: Record<string, unknown>[] = [];
  let detail = {
    key: 'fat-fish',
    name: 'Fat Fish',
    cover_key: 'fat-fish',
    visible: false,
    paused: false,
    starts_at: null as number | null,
    ends_at: null as number | null,
    status: 'unconfigured',
    revision: '1',
    module_config: {},
  };
  await page.route(ADMIN_ORIGIN + path + 'fat-fish', async (route) => {
    const request = route.request();
    if (request.method() === 'PUT') {
      expect(request.headers()['idempotency-key']).toBeTruthy();
      const body = request.postDataJSON();
      writes.push(body);
      detail = {
        ...detail,
        visible: body.visible,
        starts_at: body.starts_at,
        ends_at: body.ends_at,
        status: 'scheduled',
        revision: '2',
      };
    }
    await route.fulfill({ json: detail });
  });
  await page.goto(ADMIN_ORIGIN + '/limited-activities');
  await expect(page.getByText('No scheduled dates')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Model catalog' })).toHaveAttribute(
    'href',
    '/limited-activities?activity=picture-book&section=models',
  );
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({
      path: resolve(process.env.NONBIRI_VISUAL_DIR, 'directory-390.png'),
      fullPage: true,
    });
  await page.getByRole('link', { name: 'Activity availability' }).click();
  await expect(page.getByRole('tab', { name: 'Activity availability' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByText('Show in activity directory', { exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Show in activity directory' })).toBeChecked();
  const open = page.getByLabel('Opening time', { exact: true }),
    close = page.getByLabel('Closing time (exclusive)', { exact: true });
  await open.fill('2031-12-10T10:00');
  await close.fill('2031-12-11T10:00');
  await expect(page.getByRole('button', { name: 'Undo edits' })).toBeVisible();
  await expect(page.getByLabel('Total cumulative brush exchange cap')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.NONBIRI_VISUAL_DIR) {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({
      path: resolve(process.env.NONBIRI_VISUAL_DIR, 'availability-390.png'),
      fullPage: true,
    });
  }
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    expected_revision: '1',
    visible: true,
    paused: false,
    module_config: {},
  });
  expect(Number(writes[0].ends_at) - Number(writes[0].starts_at)).toBe(86400);
  await page.getByRole('link', { name: 'Back to limited activities' }).click();
  await expect(page.getByText('No scheduled dates')).toHaveCount(0);
  guard.assertNone();
});

async function mockActivitySettings(page: Page, period: unknown = null) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/credit-fund',
    body: creditFund,
  });

  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/activities/config',
    body: {
      revision: '5',
      master_enabled: true,
      loan_enabled: true,
      loan_tiers: ['10000', '100000', '1000000'],
      loan_a: '0.9',
      loan_b: '1.3',
      welfare: { enabled: true, threshold: '1', cap: '2' },
      thursday: { enabled: false },
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/activities/thursday',
    body: { period },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/pools?page=1&page_size=20',
    body: {
      data: [],
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
    },
  });
  await page.route('**/admin/api/attendance**', (route) =>
    route.fulfill({ json: attendancePage([]) }),
  );
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/rewards/assets',
    body: [
      ...attendanceAssets,
      ...Array.from({ length: 32 }, (_, i) => ({
        id: 'example:' + i,
        name: '邮票' + i,
        name_en: 'Stamp ' + i,
        group: 'items',
        precision: 0,
        maximum: '10000',
      })),
    ],
  });
}

test('tabbing back to a tall disclosure reveals the title above the description', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await mockActivitySettings(page);
  await page.goto(ADMIN_ORIGIN + '/activities');
  const summary = page.locator('main summary').filter({ hasText: 'Cyber loan amounts and ratios' });
  const title = summary.locator('strong').first();
  await expect(title).toBeVisible();
  await withEnlargedView(page, 320, 'text', async () => {
    await page.setViewportSize({ width: 320, height: 360 });
    const checkTitle = async () => {
      await expect(summary).toBeFocused();
      await expect
        .poll(() =>
          title.evaluate((element) => {
            const r = element.getBoundingClientRect();
            return [r.top + 3, r.bottom - 3].every((y) =>
              element
                .closest('summary')!
                .contains(document.elementFromPoint(r.left + r.width / 2, y)),
            );
          }),
        )
        .toBe(true);
    };
    for (const edited of [false, true]) {
      if (edited) {
        await page.getByText('Enable loans', { exact: true }).click();
        await expect(page.locator('.nb-savebar')).toBeVisible();
      }
      await summary.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await checkTitle();
      await page.keyboard.press('Enter');
      await expect(summary.locator('..')).toHaveAttribute('open', '');
      await checkTitle();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await checkTitle();
      await page.keyboard.press('Space');
      await expect(summary.locator('..')).not.toHaveAttribute('open', '');
      await checkTitle();
    }
  });
  guard.assertNone();
});

test('Thursday progress remains readable after enlarging text and rotating the screen', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  const { period } = JSON.parse(
    readFileSync(
      resolve(process.cwd(), '..', 'internal/activities/testdata/admin_thursday_state.json'),
      'utf8',
    ),
  );
  await mockActivitySettings(page, period);
  await page.goto(ADMIN_ORIGIN + '/activities#thursday');
  const facts = page.locator('#thursday .nb-facts').first();
  await expect(facts.getByText('1 / 2', { exact: true })).toBeVisible();
  await expect(facts.getByText('3 (2 eligible at freeze)', { exact: true })).toBeVisible();

  for (const [width, height, font] of [
    [320, 568, 32],
    [568, 320, 32],
    [1440, 900, 16],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate((size) => (document.documentElement.style.fontSize = size + 'px'), font);
    const result = await facts.evaluate((group) => {
      const { left, right } = group.getBoundingClientRect();
      const cells = Array.from(group.querySelectorAll('dt,dd'));
      const clipped = cells.filter((cell) => {
        const box = cell.getBoundingClientRect();
        return (
          box.width < 1 ||
          box.left < left - 1 ||
          box.right > right + 1 ||
          cell.scrollWidth > cell.clientWidth + 1
        );
      });
      const label = cells.find((el) => el.textContent === 'Participants processed')!;
      const value = label.nextElementSibling!.getBoundingClientRect();
      return {
        clipped: clipped.map((cell) => cell.textContent),
        width: value.width,
        below: value.top >= label.getBoundingClientRect().bottom - 1,
        overhang: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(result.clipped).toEqual([]);
    expect(result.width).toBeGreaterThan(font * 3);
    expect(result.below).toBe(font === 32);
    expect(result.overhang).toBeLessThanOrEqual(1);
  }
  guard.assertNone();
});

test('mobile sign-in editor extends the event to cover the last milestone', async ({ page }) => {
  const guard = collectConsoleViolations(page);
  await mockActivitySettings(page);
  await page.goto(ADMIN_ORIGIN + '/activities#attendance');
  await page.getByRole('button', { name: 'Create activity' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Activity title').fill('Autumn rewards');
  await dialog.getByLabel('Required days').fill('14');
  await dialog.getByRole('button', { name: 'Save activity' }).click();
  await expect(dialog.getByLabel('End date')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({ path: resolve(process.env.NONBIRI_VISUAL_DIR, 'attendance-390.png') });
  await dialog.getByRole('button', { name: 'Extend to 2026-11-17' }).click();
  await expect(dialog.getByLabel('End date')).toHaveValue('2026-11-17');
  await expect(dialog.getByLabel('Required days')).toHaveValue('14');
  await dialog.getByRole('button', { name: 'Reward · General credits' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose a reward' });
  await picker.getByLabel('Find a reward').fill('邮票21');
  await picker.getByRole('button', { name: 'Stamp 21', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Reward · Stamp 21' })).toBeVisible();
  await expect(dialog.getByLabel('Activity title')).toHaveValue('Autumn rewards');
  guard.assertNone();
});
