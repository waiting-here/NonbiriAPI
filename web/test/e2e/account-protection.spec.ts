import { expect, test } from './test';
import {
  clickDisclosure,
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertReadablePlaceholder,
  assertReadableSelection,
  assertResponsiveOperationTables,
  collectConsoleViolations,
  mockPublicConfig,
  mockRoleSession,
} from './support';
import deletionSnapshots from '../fixtures/account-deletion-alerts.json' with { type: 'json' };

async function setup(page: import('@playwright/test').Page) {
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  await page.emulateMedia({ reducedMotion: 'reduce' });
}
async function layout(
  page: import('@playwright/test').Page,
  name: string,
  multilineNote?: import('@playwright/test').Locator,
) {
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    if (multilineNote) {
      await expect(multilineNote).toHaveCSS('white-space', 'pre-wrap');
      await expect(multilineNote).toHaveCSS('overflow-wrap', 'anywhere');
      const lineGeometry = await multilineNote.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const fragments = Array.from(range.getClientRects());
        const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
        return {
          fragmentCount: fragments.length,
          fragmentHeight: fragments[0]?.height ?? 0,
          height: range.getBoundingClientRect().height,
          lineHeight,
        };
      });
      expect(lineGeometry.fragmentCount).toBeGreaterThanOrEqual(3);
      expect(lineGeometry.height).toBeGreaterThanOrEqual(lineGeometry.lineHeight * 3 - 1);
    }
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
    expect(
      await page
        .locator('main button')
        .evaluateAll(
          (buttons) =>
            buttons.filter(
              (button) =>
                !button.matches(
                  '.btn, .nb-btn, .nb-more__menu [role^="menuitem"], .nb-pager button, .nb-tabs [role="tab"]',
                ),
            ).length,
        ),
    ).toBe(0);
    expect(
      await page.locator('main form input, main form button').evaluateAll(
        (nodes) =>
          nodes.filter((node) => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && (rect.left < 0 || rect.right > innerWidth + 1);
          }).length,
      ),
    ).toBe(0);
    await page.screenshot({ path: `../tmp/${name}-${width}.png`, fullPage: true });
  }
}

async function openDeletionSnapshots(page: import('@playwright/test').Page) {
  await expect(
    page.locator('details.nb-fold').filter({ hasText: 'Balances before deletion' }).first(),
  ).toBeVisible();
  for (const fold of await page
    .locator('details.nb-fold')
    .filter({ hasText: 'Balances before deletion' })
    .all()) {
    if ((await fold.getAttribute('open')) === null) await fold.locator('summary').click();
  }
}

test('deletion alerts can be filtered and resolved in a selected batch', async ({ page }) => {
  const errors = collectConsoleViolations(page);
  await setup(page);
  let done = false;
  await page.route('**/admin/api/alerts**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST') {
      expect(url.pathname).toBe('/admin/api/alerts/resolve');
      expect(request.postDataJSON()).toEqual({ ids: ['7'] });
      done = true;
      await route.fulfill({ json: { resolved_count: 1 } });
      return;
    }
    const kind = url.searchParams.get('kind') ?? 'account_deleted';
    const data = done
      ? []
      : [
          {
            id: '7',
            kind,
            message: 'Review',
            ref: null,
            subject_user_id: null,
            created_at: 1800000000,
            resolved: false,
            resolved_at: null,
            ...(kind === 'account_deleted'
              ? {
                  account_deletion: {
                    user_id: '42',
                    discord_id: '123456789012345678',
                    general_balance: '-2500.125',
                    game_balance: '12',
                    donation_credit: '120',
                    sketch_paper: '1',
                    sketch_brush: '0',
                  },
                }
              : {}),
          },
        ];
    await route.fulfill({
      json: {
        data,
        next_cursor: null,
        pagination: {
          page: '1',
          page_size: 20,
          total_items: String(data.length),
          total_pages: '1',
        },
      },
    });
  });
  await page.goto(`${ADMIN_ORIGIN}/alerts`);
  await page.getByLabel('Alert type').selectOption('account_deleted');
  await openDeletionSnapshots(page);
  await expect(page.getByText('123456789012345678')).toBeVisible();
  await expect(page.getByText('-2500.125')).toBeVisible();
  await layout(page, 'deletion-alert');
  await withEnlargedView(page, 320, 'text', async () => {
    await expectSingleLineActions(page.locator('.alert-actions button'), 2);
    await expectWholeWords(page.locator('th.is-select .nb-table-check'));
  });
  const kind = page.getByLabel('Alert type');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await assertReadableSelection(kind);
  }
  await page.getByRole('checkbox', { name: 'Select alert 7' }).check();
  await page.getByRole('button', { name: 'Resolve selected (1)' }).click();
  await page
    .getByRole('alertdialog', { name: 'Resolve selected (1)' })
    .getByRole('button', { name: 'Resolve', exact: true })
    .click();
  await expect(page.getByText('123456789012345678')).toHaveCount(0);
  expect(done).toBe(true);
  errors.assertNone();
});

test('all alert filters and retained details accept current deletion snapshots and reject partial metadata', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await setup(page);
  let resolved = false;
  let malformed = false;
  const rows = () =>
    [
      { id: '9', kind: 'fetch_failed', message: 'Other synthetic alert', resolved: false },
      {
        id: '8',
        kind: 'account_deleted',
        message: 'Account deleted.',
        resolved: true,
        account_deletion: deletionSnapshots.v2,
      },
      {
        id: '7',
        kind: 'account_deleted',
        message: 'Account deleted.',
        resolved,
        account_deletion: malformed
          ? { ...deletionSnapshots.legacy, snapshot_version: 1 }
          : deletionSnapshots.v1,
      },
    ].map((row) => ({
      ...row,
      ref: null,
      subject_user_id: null,
      created_at: 1_700_000_000,
      resolved_at: row.resolved ? 1_700_000_001 : null,
    }));
  await page.route('**/admin/api/alerts**', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST') {
      expect(url.pathname).toBe('/admin/api/alerts/7/resolve');
      expect(route.request().postDataJSON()).toEqual({ resolved: true });
      resolved = true;
      await route.fulfill({ json: rows()[2] });
      return;
    }
    const focused = rows().find((row) => url.pathname === `/admin/api/alerts/${row.id}`);
    if (focused) {
      await route.fulfill({
        json: {
          alert: focused,
          context_version: 0,
          occurred_facts: [],
          targets: [
            { kind: 'deleted_account', id: focused.id, available: true, status: 'retained' },
          ],
          current_state: [],
          related_logs: null,
          resolution_kind: 'legacy',
        },
      });
      return;
    }
    expect(url.pathname).toBe('/admin/api/alerts');
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('page_size')).toBe('20');
    const resolutionFilter = url.searchParams.get('resolved');
    const kindFilter = url.searchParams.get('kind');
    expect([null, 'true', 'false']).toContain(resolutionFilter);
    expect([null, 'account_deleted']).toContain(kindFilter);
    const data = rows().filter(
      (row) =>
        (resolutionFilter === null || row.resolved === (resolutionFilter === 'true')) &&
        (kindFilter === null || row.kind === kindFilter),
    );
    await route.fulfill({
      json: {
        data,
        next_cursor: null,
        pagination: {
          page: '1',
          page_size: 20,
          total_items: String(data.length),
          total_pages: '1',
        },
      },
    });
  });
  await page.goto(`${ADMIN_ORIGIN}/alerts?resolved=all`);
  await openDeletionSnapshots(page);
  for (const width of [1280, 1440, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.getByText(deletionSnapshots.v1.discord_id)).toBeVisible();
    await expect(page.getByText(deletionSnapshots.v2.discord_id)).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
  await expect(page.getByLabel('Resolution status')).toHaveValue('all');
  const fetchAlert = page.getByRole('row').filter({
    hasText:
      'Could not fetch the model list. Check the provider URL, key and permissions to list models.',
  });
  await expect(fetchAlert).toBeVisible();
  await expect(page.getByText('Other synthetic alert')).toHaveCount(0);
  await fetchAlert.getByRole('button', { name: 'Details', exact: true }).click();
  const alertHeading = page.getByRole('heading', { name: 'Alert details #9' });
  await expect(alertHeading).toBeVisible();
  await withEnlargedView(page, 280, 'both', () => expectWholeWords(alertHeading));
  await expect(page.getByText('Other synthetic alert', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close details' }).click();
  await expect(page.getByText('Other synthetic alert')).toHaveCount(0);
  await page.getByLabel('Alert type').selectOption('account_deleted');
  await expect(fetchAlert).toHaveCount(0);
  for (const [id, snapshot] of [
    ['7', deletionSnapshots.v1],
    ['8', deletionSnapshots.v2],
  ] as const) {
    const row = page.getByRole('row').filter({ hasText: snapshot.discord_id });
    await row.getByRole('button', { name: 'Details', exact: true }).click();
    await expect(page.getByRole('heading', { name: `Alert details #${id}` })).toBeVisible();
    await page.getByRole('button', { name: 'Close details' }).click();
  }
  await page.getByLabel('Resolution status').selectOption('true');
  await expect(page.getByText(deletionSnapshots.v1.discord_id)).toHaveCount(0);
  await openDeletionSnapshots(page);
  await expect(page.getByText(deletionSnapshots.v2.discord_id)).toBeVisible();
  await page.getByLabel('Resolution status').selectOption('false');
  await expect(page.getByText(deletionSnapshots.v2.discord_id)).toHaveCount(0);
  await openDeletionSnapshots(page);
  await expect(page.getByText(deletionSnapshots.v1.discord_id)).toBeVisible();
  await page.getByRole('button', { name: 'Resolve', exact: true }).click();
  await expect(page.getByText(deletionSnapshots.v1.discord_id)).toHaveCount(0);
  expect(resolved).toBe(true);
  await page.getByLabel('Resolution status').selectOption('all');
  await openDeletionSnapshots(page);
  await expect(page.getByText(deletionSnapshots.v1.discord_id)).toBeVisible();
  await expect(page.getByText(deletionSnapshots.v2.discord_id)).toBeVisible();
  await page.getByLabel('Alert type').selectOption('all');
  await expect(fetchAlert).toBeVisible();
  await expect(page.getByText('Other synthetic alert')).toHaveCount(0);
  malformed = true;
  await page.reload();
  await expect(
    page.getByText('The service returned an invalid response.', { exact: true }),
  ).toBeVisible();
  await expect(fetchAlert).toHaveCount(0);
  await expect(page.getByText('Other synthetic alert')).toHaveCount(0);
  errors.assertNone();
});

test('blacklist review never offers a different Discord ID after a long paste', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await setup(page);
  let writes = 0;
  await page.route('**/admin/api/blacklist**', async (route) => {
    if (route.request().method() !== 'GET') writes++;
    await route.fulfill({
      json: {
        data: [],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
      },
    });
  });
  await page.goto(`${ADMIN_ORIGIN}/blacklist`);
  await page.getByRole('button', { name: 'Add to blacklist', exact: true }).click();
  const id = page.getByLabel('Discord ID', { exact: true });
  const reason = page.getByLabel('Reason', { exact: true });
  const submit = page.getByRole('button', { name: 'Add and permanently ban' });
  const dialog = page.getByRole('alertdialog');
  const allowed = '12345678901234567890';
  await reason.fill('Manual review');
  await id.focus();
  await page.keyboard.insertText(allowed + '7');
  await id.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(id).toHaveValue(allowed + '7');
  await expect(id).toHaveAttribute('aria-invalid', 'true');
  await expect(submit).toBeDisabled();
  await id.fill(allowed);
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(dialog).toContainText(allowed);
  await expect(dialog).toContainText('Manual review');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(id).toHaveValue(allowed);
  expect(writes).toBe(0);
  errors.assertNone();
});

test('blacklist searches keep complete filters and follow a full Discord ID into user management', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await setup(page);
  const fullID = '18446744073709551615';
  const actor = '9223372036854775807';
  const reads: URL[] = [];
  const users: URL[] = [];
  const row = {
    discord_id: fullID,
    reason: 'An earlier review',
    user_id: '7',
    created_at: 1_800_000_000,
    first_actor_kind: 'steward6',
    first_actor_user_id: actor,
  };
  await page.route('**/admin/api/blacklist**', async (route) => {
    const url = new URL(route.request().url());
    reads.push(url);
    const data = url.searchParams.has('q') ? [] : [row];
    await route.fulfill({
      json: {
        data,
        next_cursor: null,
        pagination: {
          page: '1',
          page_size: 20,
          total_items: String(data.length),
          total_pages: '1',
        },
      },
    });
  });
  await page.route('**/admin/api/users?**', async (route) => {
    users.push(new URL(route.request().url()));
    await route.fulfill({
      json: {
        data: [],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
      },
    });
  });
  await page.goto(`${ADMIN_ORIGIN}/blacklist`);
  const link = page.getByRole('link', { name: 'Account #7', exact: true });
  await expect(link).toBeVisible();
  const bar = page.locator('.blacklist-management .nb-filter');
  const search = bar.getByLabel('Search Discord ID or first note');
  const scope = bar.getByText('Search Discord ID or first note', { exact: true });
  for (const mode of ['text', 'page', 'both'] as const) {
    await withEnlargedView(page, 320, mode, async () => {
      await expectControlsInFrame(scope, '.nb-field');
      await expectWholeWords(scope);
      await expect(search).not.toHaveAttribute('placeholder');
    });
  }
  const submit = bar.getByRole('button', { name: 'Search', exact: true });
  const limit = '查'.repeat(170) + 'ab';
  const initial = reads.length;
  await search.focus();
  await page.keyboard.insertText(limit + 'c');
  await expect(search).toHaveAccessibleDescription(/512 bytes/);
  await expect(submit).toBeDisabled();
  await search.press('Enter');
  expect(reads).toHaveLength(initial);
  await search.fill('  ' + limit + '  ');
  await submit.click();
  await expect(page.getByRole('heading', { name: 'No matching blacklist entries' })).toBeVisible();
  expect(reads.at(-1)!.searchParams.get('q')).toBe(limit);
  await page.goBack();
  await expect(link).toBeVisible();
  await expect(search).toHaveValue('');
  const discord = bar.getByLabel('Exact Discord ID');
  if (!(await discord.isVisible())) await bar.locator('summary').click();
  const staff = bar.getByLabel('First actor user ID');
  await discord.focus();
  await page.keyboard.insertText(fullID + '0');
  await expect(discord).toHaveValue(fullID + '0');
  await expect(submit).toBeDisabled();
  await discord.fill(fullID);
  await staff.focus();
  await page.keyboard.insertText(actor + '0');
  await expect(staff).toHaveValue(actor + '0');
  await expect(submit).toBeDisabled();
  await staff.fill(actor);
  await submit.click();
  await expect.poll(() => reads.at(-1)?.searchParams.get('actor_user_id')).toBe(actor);
  expect(reads.at(-1)!.searchParams.get('discord_id')).toBe(fullID);
  await link.click();
  await expect.poll(() => users.at(-1)?.searchParams.get('discord_id')).toBe(fullID);
  const list = page.locator('.user-management .nb-filter');
  const exact = list.getByLabel('Discord ID', { exact: true });
  if (!(await exact.isVisible())) await list.locator('summary').click();
  await expect(exact).toHaveValue(fullID);
  await withEnlargedView(page, 320, 'text', async () => {
    await assertReadablePlaceholder(
      list.getByRole('searchbox', { name: 'Search by username or Discord ID' }),
    );
    const more = list.locator('.nb-filter__more > summary');
    await expect(more).toContainText('More filters · 1');
    await expectWholeWords(more);
  });
  await exact.focus();
  await page.keyboard.insertText('0');
  await expect(exact).toHaveValue(fullID + '0');
  await expect(list.getByRole('button', { name: 'Search', exact: true })).toBeDisabled();
  await exact.press('Enter');
  expect(users.every((url) => url.searchParams.get('discord_id') === fullID)).toBe(true);
  errors.assertNone();
});

test('blacklist add and remove work on desktop and narrow screens', async ({ page }) => {
  const errors = collectConsoleViolations(page);
  await setup(page);
  const reason = `Policy review\n<img src=x onerror="window.blacklistNoteRan=true">\n${'x'.repeat(160)}`;
  let listed = false;
  await page.route('**/admin/api/blacklist**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST') {
      expect(request.headers()['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{22}$/);
      listed = !url.pathname.endsWith('/remove');
      if (listed)
        expect(request.postDataJSON()).toEqual({
          discord_id: '123456789012345678',
          reason,
        });
      else expect(request.postDataJSON()).toEqual({ expected_version: 'a'.repeat(64) });
      await route.fulfill({ status: 204 });
      return;
    }
    if (url.pathname.endsWith('/events')) {
      await route.fulfill({
        json: {
          data: [
            {
              id: '1',
              actor_kind: 'admin',
              actor_user_id: '9',
              reason_codes: [],
              safe_note: reason,
              created_at: 1800000000,
            },
          ],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
        },
      });
      return;
    }
    const data = listed
      ? [
          {
            discord_id: '123456789012345678',
            reason,
            created_at: 1800000000,
            user_id: '42',
            version: 'a'.repeat(64),
            event_count: '1',
          },
        ]
      : [];
    await route.fulfill({
      json: {
        data,
        next_cursor: null,
        pagination: {
          page: '1',
          page_size: 20,
          total_items: String(data.length),
          total_pages: '1',
        },
      },
    });
  });
  await page.goto(`${ADMIN_ORIGIN}/blacklist`);
  await page.getByRole('button', { name: 'Add to blacklist', exact: true }).click();
  await page.getByLabel('Discord ID', { exact: true }).fill('123456789012345678');
  await page.getByLabel('Reason', { exact: true }).fill(reason);
  await page.getByRole('button', { name: 'Add and permanently ban' }).click();
  expect(listed).toBe(false);
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toContainText('123456789012345678');
  await expect(confirmation).toContainText(reason);
  await confirmation.getByRole('button', { name: 'Add and permanently ban' }).click();
  await expect(page.getByRole('link', { name: 'Account #42', exact: true })).toBeVisible();
  await expect(page.locator('.blacklist-first-reason')).toHaveText(reason);
  await assertResponsiveOperationTables(page, { required: true });
  const table = page.locator('.blacklist-management .nb-table-wrap');
  await expect(table.locator('[data-column="time"]').last()).toBeVisible();
  const more = table.getByText('Full reason', { exact: true });
  await clickDisclosure(more);
  await expect(table.locator('.nb-text-summary-full')).toHaveText(reason);
  await expect(table.locator('.nb-text-summary-full')).toHaveCSS('white-space', 'pre-wrap');
  await clickDisclosure(more);
  await expect(table.locator('.nb-text-summary-full')).toBeHidden();
  await page.getByRole('button', { name: 'Action: 123456789012345678', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Events', exact: true }).click();
  const reasonNote = page.locator('.nb-blacklist-note');
  await expect(reasonNote).toBeVisible();
  expect(await reasonNote.textContent()).toBe(reason);
  await expect(reasonNote.locator('img')).toHaveCount(0);
  const details = page.getByRole('region', { name: 'Events: 123456789012345678' });
  await expect(details).toBeFocused();
  await expect(details.getByRole('heading')).toBeInViewport();
  await layout(page, 'blacklist', reasonNote);
  await withEnlargedView(page, 320, 'text', async () => {
    await expectWholeWords(page.locator('.blacklist-results td summary'));
    await expectControlsInFrame(details.getByRole('heading'), '.blacklist-events');
  });
  await details.getByRole('button', { name: 'Close' }).click();
  const trigger = page.getByRole('button', { name: 'Action: 123456789012345678', exact: true });
  await expect(trigger).toBeFocused();
  await expect(trigger).toBeInViewport();
  await trigger.press('Enter');
  await page.getByRole('menuitem', { name: 'Remove from blacklist' }).click();
  await confirmation.getByRole('button', { name: 'Remove from blacklist', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Account #42', exact: true })).toHaveCount(0);
  expect(listed).toBe(false);
  errors.assertNone();
});

test('administrator can inspect an old deleted account without mutation controls', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await setup(page);
  const discordID = '123456789012345678';
  const deleted = {
    record_id: '7',
    former_user_id: '42',
    discord_id: discordID,
    snapshot_version: 1,
    registered_at: null,
    deleted_at: 1_800_000_000,
    effective_level: null,
    ban: { state: 'unknown', active_at_deletion: null, reason: null, until: null },
    charity_pause: { state: 'unknown', active_at_deletion: null, reason: null, until: null },
    source: 'unknown',
    actor_user_id: null,
    blacklist_action: 'unknown',
    blacklist_reason_codes: [],
    general_balance: '-2',
    game_balance: null,
    donation_credit: null,
    sketch_paper: null,
    sketch_brush: null,
    alert_id: '7',
  };
  const pageBody = (data: unknown[]) => ({
    data,
    next_cursor: null,
    pagination: {
      page: '1',
      page_size: 20,
      total_items: String(data.length),
      total_pages: '1',
    },
  });
  await page.route('**/admin/api/users**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/admin/api/users') {
      expect(url.searchParams.get('account_state')).toBe('all');
      await route.fulfill({ json: pageBody([{ account_state: 'deleted', deleted }]) });
    } else if (url.pathname === '/admin/api/users/deleted/7') {
      await route.fulfill({ json: deleted });
    } else if (url.pathname === '/admin/api/users/deletion-duel-aborts') {
      expect(url.searchParams.get('discord_id')).toBe(discordID);
      await route.fulfill({ json: pageBody([]) });
    } else {
      await route.fallback();
    }
  });
  await page.goto(`${ADMIN_ORIGIN}/users`);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Deleted account', exact: true })).toBeVisible();
  expect(await page.getByText('Unknown', { exact: true }).count()).toBeGreaterThan(0);
  await expect(page.getByText('No retained match cancellations')).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'All accounts for this Discord ID' }),
  ).toHaveAttribute('href', /discord_id=123456789012345678/);
  await expect(page.getByRole('button', { name: /ban|unban|delete|restore/i })).toHaveCount(0);
  errors.assertNone();
});

test('level six can read administrator-origin blacklist events without a removal control', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await mockRoleSession(page, 'user', 'level6');
  await mockPublicConfig(page, 'user');
  const discordID = '123456789012345678';
  const note = `Account deletion attempt\n<img src=x onerror="window.blacklistNoteRan=true">\n${'y'.repeat(160)}`;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/steward/blacklist**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/events')) {
      await waiting;
      await route.fulfill({
        json: {
          data: [
            {
              id: '1',
              actor_kind: 'admin',
              actor_user_id: '9',
              reason_codes: [],
              safe_note: note,
              created_at: 1_800_000_000,
            },
          ],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
        },
      });
    } else {
      await route.fulfill({
        json: {
          data: [
            {
              discord_id: discordID,
              reason: note,
              created_at: 1_800_000_000,
              user_id: null,
              first_actor_kind: 'admin',
              first_actor_user_id: '9',
            },
          ],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
        },
      });
    }
  });
  await page.goto(`${USER_ORIGIN}/steward?tab=blacklist`);
  await expect(page.getByRole('cell', { name: 'Administrator #9' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove from blacklist' })).toHaveCount(0);
  const preview = page.locator('.blacklist-first-reason');
  await expect(preview).toHaveText(note);
  await expect(preview.locator('img')).toHaveCount(0);
  await assertResponsiveOperationTables(page, { required: true });
  const trigger = page.getByRole('button', { name: `Action: ${discordID}`, exact: true });
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 880 });
    await trigger.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Events', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Remove from blacklist' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(page.locator('.blacklist-management td[data-column="time"]')).toBeVisible();
    expect(await trigger.evaluate((button) => button.closest('.nb-table-wrap')!.scrollLeft)).toBe(
      0,
    );
  }
  await trigger.click();
  await expect(page.getByRole('menuitem', { name: 'Remove from blacklist' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Events', exact: true }).click();
  const details = page.getByRole('region', { name: `Events: ${discordID}` });
  try {
    await expect(details).toHaveAttribute('aria-busy', 'true');
    await expect(details).toBeFocused();
    await expect(details.getByRole('heading')).toBeInViewport();
    // The response must not steal focus after the operator goes back to the list.
    await trigger.focus();
  } finally {
    release();
  }
  const event = page.getByRole('listitem').filter({ hasText: 'Additional note:' });
  const eventNote = event.getByText(note, { exact: true });
  await expect(eventNote).toBeVisible();
  await expect(event).toContainText('Administrator #9');
  expect(await eventNote.textContent()).toBe(note);
  await expect(eventNote.locator('img')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(details).toHaveAttribute('aria-busy', 'false');
  await withEnlargedView(page, 320, 'text', async () => {
    await expectControlsInFrame(details.getByRole('heading'), '.blacklist-events');
    await expectWholeWords(page.locator('.blacklist-results td summary'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });
  await withEnlargedView(page, 390, 'page', async () => {
    await expectControlsInFrame(event, '.blacklist-events');
    await expect(eventNote).toHaveText(note);
  });
  await trigger.press('Enter');
  await page.getByRole('menuitem', { name: 'Events', exact: true }).press('Enter');
  await expect(details).toBeFocused();
  await expect(details.getByRole('heading')).toBeInViewport();
  await layout(page, 'steward-blacklist', eventNote);
  await page.goBack();
  await expect(details).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toBeInViewport();
  errors.assertNone();
});
