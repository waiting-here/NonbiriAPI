import { expect, test, type Page } from './test';
import { ADMIN_ORIGIN } from './ports';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';

const scanID = 'scn_BBBBBBBBBBBBBBBBBBBBBQ';
const scan = {
  id: scanID,
  state: 'completed',
  status: 'completed',
  reason: '',
  from: 1_799_900_000,
  to: 1_800_000_000,
  kind: 'users',
  call_kind: 'total',
  model: '',
  candidates: '41',
  scanned: '41',
  scanned_candidates: '41',
  matched: 41,
  rule_count: 0,
  created_at: 1_800_000_000,
  updated_at: 1_800_000_001,
  expires_at: 1_800_086_400,
  filter_revision: 1,
  changed: false,
  coverage: 'complete',
};
const user = (index: number) => ({
  user_id: String(index),
  rpm_committed: 1,
  rpm_denied: 0,
  concurrency_denied: 0,
  peak: 1,
  occupancy_millis: 1000,
  complete_minutes: index === 2 ? 851 : 1,
  incomplete_minutes: index === 2 ? 18 : 0,
  high_rpm_minutes: 0,
  high_concurrency_minutes: 0,
  rpm_risk: false,
  concurrency_risk: false,
  risk_scope: 'total',
});

async function openAccountScan(page: Page) {
  const errors = collectConsoleViolations(page);
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  await page.route('**/admin/api/abuse-audit/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/scans')) {
      await route.fulfill({ json: { items: [scan] } });
      return;
    }
    if (url.pathname.endsWith('/results')) {
      const size = Number(url.searchParams.get('page_size'));
      const requested = Number(url.searchParams.get('page'));
      const pages = Math.ceil(41 / size);
      const current = Math.min(requested, pages);
      const start = (current - 1) * size;
      await route.fulfill({
        json: {
          scan,
          items: Array.from({ length: Math.min(size, 41 - start) }, (_, index) =>
            user(start + index + 1),
          ),
          page: String(current),
          page_size: size,
          total_items: '41',
          total_pages: String(pages),
          coverage: 'complete',
        },
      });
      return;
    }
    await route.fulfill({ status: 404, json: { error: 'unmatched audit fixture' } });
  });
  await page.goto(ADMIN_ORIGIN + '/abuse-audit?audit_tab=users&audit_users_scan=' + scanID);
  return errors;
}

test('minute counts retain their unit in enlarged audit cards', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  const errors = await openAccountScan(page);
  const coverage = page
    .locator('.review-accounts tbody tr')
    .nth(1)
    .locator('td[data-column="coverage"]');
  await expect(coverage).toContainText('计入 851 条');
  await expect(coverage).toContainText('未计入 18 条');
  await withEnlargedView(page, 320, 'both', async () => {
    await expectWholeWords(coverage, '\\d+\\s+条');
  });
  await errors.assertNone();
});

for (const lang of ['zh', 'en'] as const) {
  test(`enlarged audit cards keep scan dates, times and controls readable (${lang})`, async ({
    page,
  }) => {
    await page.addInitScript((value) => localStorage.setItem('nb.lang', value), lang);
    const errors = await openAccountScan(page);
    const panel = page.locator('.review-run');
    const progress = panel.locator('.review-frozen summary');
    await expect(progress).toBeVisible();
    await withEnlargedView(page, 305, 'both', async () => {
      const basis = page.locator('.review-entry summary');
      await expectWholeWords(basis, '审计|依据|说明|[A-Za-z]{3,}');
      await basis.click();
      await expectWholeWords(page.locator('.review-entry .nb-fold__body p'));
      await basis.click();
      const toggle = page.locator('.review-options-toggle');
      await expectWholeWords(toggle, '筛选|历史|全站|查询|[A-Za-z]{3,}');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      const form = page.locator('.review-controls');
      await expectWholeWords(form.locator('h2'), '账号|复核|[A-Za-z]{3,}');
      const buttons = form.locator('.nb-filter__actions button');
      await expect(buttons).toHaveCount(2);
      await expectControlsInFrame(buttons, '.nb-filter__actions');
      await expectWholeWords(buttons, '开始查询|重置|[A-Za-z]{3,}');
      await expectWholeWords(form.locator('small'));
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await progress.click();
      const conditions = panel.locator('.review-frozen p');
      await expect(conditions).toHaveCount(2);
      await expect(conditions.last()).toBeVisible();
      await expect(conditions.last()).toContainText(/\d{2}:\d{2}/);
      await expectWholeWords(conditions, '(?:\\d{2,4}/){2}\\d{2,4}|\\d{2}:\\d{2}(?:\\s[AP]M)?');
      await expectWholeWords(progress, '扫描|进度|详情|[A-Za-z]{3,}');
      await expectWholeWords(
        panel.getByRole('button', { name: lang === 'zh' ? '刷新' : 'Refresh' }),
        '刷新|Refresh',
      );
    });
    await withEnlargedView(page, 568, 'both', async () => {
      const form = page.locator('.review-controls');
      await form.locator('.review-options-toggle').click();
      const history = form.locator('.review-section-line .nb-wrapping-select__label');
      await expect(history).toContainText(/\d\d:\d\d/);
      await expectWholeWords(
        history,
        '(?:\\d{2,4}/){2}\\d{2,4}|\\d{2}:\\d{2}(?:\\s[AP]M)?|[A-Za-z]{3,}',
      );
    });
    errors.assertNone();
  });
}

test('user audit task pages restore URL state on desktop and mobile', async ({ page }) => {
  const errors = await openAccountScan(page);
  const pager = page.getByRole('navigation', { name: 'Pagination', exact: true });
  await expect(pager).toContainText('41 items');
  await pager.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(pager).toContainText('Page 2 of 3');
  await expect(page.getByText('User ID: 21', { exact: true })).toBeVisible();
  await pager.getByRole('button', { name: '3', exact: true }).click();
  await expect(pager).toContainText('Page 3 of 3');
  await page.reload();
  await expect(pager).toContainText('Page 3 of 3');
  await page.goBack();
  await expect(pager).toContainText('Page 2 of 3');
  await withEnlargedView(page, 568, 'page', async () => {
    await page.setViewportSize({ width: 568, height: 320 });
    const previous = pager.getByRole('button', { name: 'Previous', exact: true });
    const next = pager.getByRole('button', { name: 'Next', exact: true });
    const current = pager.locator('.nb-pager__mobile');
    for (const [step, number] of [
      [previous, 1],
      [next, 2],
    ] as const) {
      await step.press('Enter');
      await expect(current).toHaveText('Page ' + number + ' of 3');
      for (const item of [current, previous, next]) {
        await expect(item).toBeInViewport({ ratio: 0.99 });
      }
    }
  });
  await pager.locator('select').selectOption('50');
  await expect(pager).toContainText('41 items');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  }
  await errors.assertNone();
});
