import { withEnlargedView, expectControlsInFrame } from '../controls';
import { expect, test } from './test';
import { ADMIN_ORIGIN } from './ports';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';

test('completed scans paginate matches, restore history and refresh without rescanning', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  const scan = {
    id: 'scn_AAAAAAAAAAAAAAAAAAAAAA',
    state: 'completed',
    reason: '',
    from: 1800000000,
    to: 1800086400,
    kind: 'client_hits',
    call_kind: 'total',
    status: 'completed',
    signal: '',
    filter_revision: 1,
    coverage: 'complete',
    changed: false,
    truncated_reason: '',
    scanned_candidates: '257',
    model: '云'.repeat(170) + 'aZ',
    candidates: '257',
    scanned: '257',
    matched: 119,
    rule_count: 1,
    created_at: 1800086400,
    updated_at: 1800086410,
    expires_at: 1800172800,
  };
  let creates = 0;
  await page.route('**/admin/api/abuse-audit/scans**', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST') {
      creates++;
      expect(route.request().postDataJSON()).toMatchObject({
        kind: 'client_hits',
        model: scan.model,
        call_kind: 'total',
        request_token: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      });
      await route.fulfill({ json: scan });
      return;
    }
    if (url.pathname.endsWith('/results')) {
      const size = Number(url.searchParams.get('page_size'));
      const current = Math.min(Number(url.searchParams.get('page')), Math.ceil(119 / size));
      const count = Math.min(size, 119 - (current - 1) * size);
      await route.fulfill({
        json: {
          scan,
          coverage: 'complete',
          page: String(current),
          page_size: size,
          total_items: '119',
          total_pages: String(Math.ceil(119 / size)),
          items: Array.from({ length: count }, (_, i) => ({
            log_id: String((current - 1) * size + i + 1),
            user_id: '7',
            request_id: 'matched-request-' + ((current - 1) * size + i + 1),
            call_kind: 'self',
            occurred_at: 1800000010,
            model: scan.model,
            outcome: 'succeeded',
            dispatched: true,
            error_code: '',
            rejection_reason: '',
            duration_millis: 17,
            response_started: true,
            source: {
              effective_ip: '192.0.2.1',
              ip_quality: 'trusted',
              user_agent: 'Tavo/1.0',
              origin: '',
              referer: '',
              http_referer: '',
              openrouter_title: '',
              legacy_title: '',
              sdk_lang: '',
              sdk_version: '',
              sdk_runtime: '',
              sdk_runtime_version: '',
              quality: {},
            },
            matches: [
              {
                rule_id: 'rsk_example',
                revision: 1,
                name: 'Tavo',
                status: 'suspected',
                evidence_note: '',
                evidence_url: '',
                quality: 'recorded',
                fields: ['user_agent'],
              },
            ],
            match_count: 1,
            matches_truncated: false,
          })),
        },
      });
      return;
    }
    await route.fulfill({ json: { items: creates ? [scan] : [] } });
  });
  await page.goto(ADMIN_ORIGIN + '/abuse-audit?audit_tab=clients');
  const model = page.getByRole('textbox', { name: 'Model', exact: true });
  const start = page.getByRole('button', { name: 'Start new scan', exact: true });
  for (const input of ['a'.repeat(512) + 'Z', '云'.repeat(171)]) {
    await model.fill('');
    await model.focus();
    await page.keyboard.insertText(input);
    await expect(model).toHaveValue(input);
    await expect(model).toHaveAccessibleDescription(/512 bytes/);
    await expect(start).toBeDisabled();
    await model.press('Enter');
    expect(creates).toBe(0);
  }
  await model.fill(scan.model);
  await start.click();
  const recent = page.getByRole('combobox', { name: 'Recent scans', exact: true });
  await expect(recent).toHaveValue(scan.id);
  const selected = page
    .locator('.review-section-line .nb-wrapping-select__label')
    .filter({ hasText: scan.model });
  await expect(selected).toHaveText(await recent.locator('option:checked').innerText());
  await withEnlargedView(page, 390, 'page', async () => {
    await expectControlsInFrame(recent, '.review-controls');
    expect(
      await selected.evaluate(
        (node) =>
          node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1,
      ),
    ).toBe(true);
    await expect(recent).toHaveValue(scan.id);
  });
  const pager = page.getByRole('navigation', { name: 'Pagination', exact: true });
  await expect(pager).toContainText('119 items');
  await pager.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(pager).toContainText('Page 2 of 6');
  await expect(page.getByText('matched-request-21', { exact: true })).toBeVisible();
  await pager.getByRole('button', { name: '6', exact: true }).click();
  await expect(pager).toContainText('Page 6 of 6');
  await page.reload();
  await expect(pager).toContainText('Page 6 of 6');
  expect(creates).toBe(1);
  await page.goBack();
  await expect(pager).toContainText('Page 2 of 6');
  await pager.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(pager).toContainText('Page 1 of 6');
  await pager.locator('select').selectOption('50');
  await expect(pager).toContainText('Page 1 of 3');
  await expect(page.getByText('matched-request-50', { exact: true })).toBeAttached();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  }
  await errors.assertNone();
});
