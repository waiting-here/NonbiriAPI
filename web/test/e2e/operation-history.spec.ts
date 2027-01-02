import { expect, test, type Page } from './test';
import { expectWholeWords, withEnlargedView } from '../controls';
import { ADMIN_ORIGIN } from './ports';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';

async function prepareHistory(page: Page, language: 'en' | 'zh' = 'en', latest = '29') {
  const guard = collectConsoleViolations(page);
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), language);
  const person = { id: '7', name: 'Example operator', role: 'admin' };
  const operations = [latest, '28', '27'].map((id) => ({
    id,
    event_id: 'event-' + id,
    created_at: 1700000000000,
    source: 'web',
    executor_kind: 'human',
    actor: person,
    authorizer: person,
    domain: 'users',
    action: 'update',
    outcome: 'succeeded',
    code: '',
    summary: 'Saved operation ' + id,
    targets: '1',
    succeeded: '1',
    skipped: '0',
    failed: '0',
  }));
  const path = '/admin/api/management-operations';
  await page.route(ADMIN_ORIGIN + path + '**', async (route) => {
    const url = new URL(route.request().url());
    expect(route.request().method()).toBe('GET');
    const pageInfo = { page: 1, page_size: 20 };
    if (url.pathname === path) {
      expect(url.searchParams.get('view')).toBe('operations');
      return route.fulfill({
        json: {
          ...pageInfo,
          view: 'operations',
          groups: [],
          operations,
          total: '3',
          snapshot_max_id: latest,
        },
      });
    }
    const selected = operations.find((row) => url.pathname === path + '/' + row.id);
    if (selected) return route.fulfill({ json: selected });
    if (url.pathname.endsWith('/items')) {
      const target = {
        ordinal: '1',
        action: 'update',
        target_kind: 'user',
        target_id: '2',
        target_name: 'Saved target',
        outcome: 'succeeded',
        code: '',
        changes: [],
      };
      return route.fulfill({ json: { ...pageInfo, total: '1', items: [target] } });
    }
    return route.fallback();
  });
  await page.goto(ADMIN_ORIGIN + '/management-operations?mh_view=operations');
  return guard;
}

test('adjacent operations keep focus and Escape inside the sheet', async ({ page }) => {
  const guard = await prepareHistory(page);
  const row = (id: string) => page.getByRole('button', { name: 'Details · ' + id });
  const reader = page.getByRole('dialog');
  const heading = (id: string) => reader.getByRole('heading', { name: 'Operation ' + id });
  await row('28').press('Enter');
  await expect(heading('28')).toBeFocused();
  await reader.getByRole('button', { name: 'Next record' }).click();
  await expect(heading('27')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(reader).toHaveCount(0);
  await expect(row('27')).toBeFocused();
  await withEnlargedView(page, 320, 'both', async () => {
    await row('28').click();
    await expect(heading('28')).toBeInViewport();
    await reader.getByRole('button', { name: 'Previous record' }).press('Enter');
    await expect(heading('29')).toBeFocused();
    await expect(heading('29')).toBeInViewport();
    await expectWholeWords(heading('29'));
    await expect(reader.getByRole('button', { name: 'Close details' })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(row('29')).toBeFocused();
  });
  guard.assertNone();
});

test('a long operation number leaves the Chinese heading intact', async ({ page }) => {
  const id = '8123456789012345629';
  const guard = await prepareHistory(page, 'zh', id);
  await page.goto(ADMIN_ORIGIN + '/management-operations?mh_view=operations&mh_detail=' + id);
  const title = page.getByRole('heading', { name: '操作记录 ' + id });
  await expect(title).toBeFocused();
  for (const width of [360, 375, 390, 393]) {
    await page.setViewportSize({ width, height: 320 });
    await expectWholeWords(title, '操作记录');
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  guard.assertNone();
});

test('operation details keep results and counts in view', async ({ page }) => {
  const guard = await prepareHistory(page);
  await page.getByRole('button', { name: 'Details · 28' }).click();
  const reader = page.getByRole('dialog');
  await expect(reader.getByText('Saved target')).toBeVisible();
  const references = reader.locator('.management-history__references');
  await references.locator('summary').click();
  await expect(references.locator('dl')).toBeVisible();
  const check = async () => {
    const result = reader.locator('td .management-history__outcome');
    await expect(result).toBeVisible();
    await expect
      .poll(() =>
        reader.evaluate((sheet) => {
          const nodes = sheet.querySelectorAll(
            '.nb-sheet__body, .management-history__overview, .management-history__outcome, td',
          );
          return Math.max(...[sheet, ...nodes].map((el) => el.scrollWidth - el.clientWidth));
        }),
      )
      .toBeLessThanOrEqual(1);
  };
  await check();
  await withEnlargedView(page, 1440, 'both', check);
  await withEnlargedView(page, 280, 'both', check);
  guard.assertNone();
});
