import { expect, test, type Page } from './test';
import { withEnlargedView } from '../controls';
import { ADMIN_ORIGIN } from './ports';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';

async function prepareHistory(page: Page) {
  const guard = collectConsoleViolations(page);
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  const person = { id: '7', name: 'Example operator', role: 'admin' };
  const operations = ['29', '28', '27'].map((id) => ({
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
          snapshot_max_id: '29',
        },
      });
    }
    const selected = operations.find((row) => url.pathname === path + '/' + row.id);
    if (selected) return route.fulfill({ json: selected });
    if (url.pathname.endsWith('/items')) {
      return route.fulfill({ json: { ...pageInfo, total: '0', items: [] } });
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
    await expect(reader.getByRole('button', { name: 'Close details' })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(row('29')).toBeFocused();
  });
  guard.assertNone();
});
