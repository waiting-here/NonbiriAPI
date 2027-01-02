import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import copy from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import type { ManagedResource } from '../../src/shared/operations/managedResources';

interface Fixture {
  admin_url: string;
  user_url: string;
  admin_cookie: { Name: string; Value: string };
  users: { id: string; level: number; cookie: { Name: string; Value: string } }[];
}
interface Policy {
  revision: string;
  donation_scope: 'none' | 'standard' | 'enhanced' | 'full';
  permissions: Record<string, boolean>;
  limits: Record<string, string>;
}
const fixture = () =>
  JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
test.skip(process.env.NONBIRI_MANAGEMENT_BROWSER !== '1', 'Requires management fixtures.');

test('resource inventory is read only for default level 5 and adjustable through the admin form', async ({
  browser,
}) => {
  const state = fixture();
  const owner = state.users.find((user) => user.level === 1)!;
  const admin = await session(browser, state, 'admin');
  const steward = await session(browser, state, 5);
  const senior = await session(browser, state, 6);
  const adminPath = `/admin/api/users/${owner.id}/resources`;
  const stewardPath = `/api/steward/users/${owner.id}/resources`;
  let adjusted = false;
  const original = (
    (await get(admin, state.admin_url, adminPath)).resources as ManagedResource[]
  ).find((r) => r.id === 'lake:coins')!;
  try {
    const visitor = await steward.newPage();
    await visitor.goto(`${state.user_url}/steward?tab=users&user=${owner.id}`);
    await visitor.getByRole('tab', { name: copy.management.resources.title, exact: true }).click();
    await expect(
      visitor.getByText(copy.management.resources.readOnly, { exact: true }),
    ).toBeVisible();
    await expect(
      visitor.getByRole('button', { name: copy.management.resources.adjust, exact: true }),
    ).toHaveCount(0);
    const intent = {
      asset: 'lake:coins',
      direction: 'increase',
      quantity: '7',
      expected_quantity: original.quantity,
      reason: 'Resource browser verification',
    };
    const denied = await steward.request.patch(state.user_url + stewardPath, {
      headers: { Origin: state.user_url, 'Idempotency-Key': randomUUID() },
      data: intent,
    });
    expect(denied.status()).toBe(403);
    expect((await denied.json()).error.code).toBe('steward_permission_denied');
    const page = await admin.newPage();
    await page.goto(`${state.admin_url}/users?user=${owner.id}`);
    await page.getByRole('tab', { name: copy.management.resources.title, exact: true }).click();
    const resources = page.getByRole('region', {
      name: copy.management.resources.title,
      exact: true,
    });
    await resources
      .getByLabel(copy.management.resources.search, { exact: true })
      .fill('Lake coins');
    await resources
      .getByRole('button', { name: copy.management.resources.adjust, exact: true })
      .click();
    await resources.getByLabel(copy.management.resources.quantity, { exact: true }).fill('7');
    await resources
      .getByLabel(copy.management.resources.reason, { exact: true })
      .fill(intent.reason);
    await resources
      .getByRole('button', { name: copy.management.resources.review, exact: true })
      .click();
    const dialog = page.getByRole('alertdialog', { name: copy.management.resources.confirmTitle });
    await expect(dialog).toContainText(`${original.quantity} → ${BigInt(original.quantity) + 7n}`);
    await dialog
      .getByRole('button', { name: copy.management.resources.confirm, exact: true })
      .click();
    await expect(resources.getByText(copy.common.outcome.saved, { exact: true })).toBeVisible();
    adjusted = true;
    const current = (
      (await get(admin, state.admin_url, adminPath)).resources as ManagedResource[]
    ).find((r) => r.id === original.id)!;
    expect(current.quantity).toBe((BigInt(original.quantity) + 7n).toString());
    const visual = process.env.NONBIRI_VISUAL_DIR;
    if (visual) {
      mkdirSync(visual, { recursive: true });
      for (const theme of ['light', 'dark'])
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 900 });
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          await page
            .getByRole('heading', { name: copy.management.resources.title, exact: true })
            .scrollIntoViewIfNeeded();
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          await resources.screenshot({
            path: resolve(visual, `resources-${theme}-${width}.png`),
            animations: 'disabled',
          });
        }
    }
  } finally {
    try {
      if (adjusted) {
        const restored = await senior.request.patch(state.user_url + stewardPath, {
          headers: { Origin: state.user_url, 'Idempotency-Key': randomUUID() },
          data: {
            asset: original.id,
            direction: 'decrease',
            quantity: '7',
            expected_quantity: (BigInt(original.quantity) + 7n).toString(),
            reason: 'Restore browser fixture inventory',
          },
        });
        expect.soft(restored.ok(), `Restore resources: HTTP ${restored.status()}`).toBe(true);
      }
    } finally {
      await Promise.all([admin.close(), steward.close(), senior.close()]);
    }
  }
});

test('resource recovery reads the exact receipt and only a confirmed retry can apply a missed adjustment', async ({
  browser,
}) => {
  const state = fixture();
  const target = state.users.find((user) => user.level === 1)!;
  const admin = await session(browser, state, 'admin');
  const root = state.admin_url;
  const path = `/admin/api/users/${target.id}/resources`;
  const t = copy.management.resources;
  const read = async () =>
    BigInt(
      ((await get(admin, root, path)).resources as ManagedResource[]).find(
        (r) => r.id === 'lake:coins',
      )!.quantity,
    );
  const before = await read();
  const page = await admin.newPage();
  const open = async (tab: Page, quantity: string, reason: string) => {
    await tab.goto(`${root}/users?user=${target.id}`);
    await tab.getByRole('tab', { name: t.title, exact: true }).click();
    const panel = tab.getByRole('region', { name: t.title, exact: true });
    await panel.getByLabel(t.search, { exact: true }).fill('Lake coins');
    await panel.getByRole('button', { name: t.adjust, exact: true }).click();
    await panel.getByLabel(t.quantity, { exact: true }).fill(quantity);
    await panel.getByLabel(t.reason, { exact: true }).fill(reason);
    return panel;
  };
  const submit = async (tab: Page) => {
    await tab.getByRole('button', { name: t.review, exact: true }).click();
    const review = tab.getByRole('alertdialog');
    await expect(review).toContainText('#' + target.id);
    await review.getByRole('button', { name: t.confirm, exact: true }).click();
  };
  const writes: { key: string; body: string | null }[] = [],
    checks: typeof writes = [];
  page.on('request', (request) => {
    const item = () => ({ key: request.headers()['idempotency-key'], body: request.postData() });
    if (request.url() === root + path && request.method() === 'PATCH') writes.push(item());
    if (request.url() === root + path + '/status' && request.method() === 'POST')
      checks.push(item());
  });
  let lose: 'before' | 'after' | null = 'before';
  await page.route(root + path, async (route) => {
    if (route.request().method() !== 'PATCH' || !lose) return route.continue();
    if (lose === 'after') {
      const result = await route.fetch();
      expect(result.status()).toBe(200);
    }
    lose = null;
    await route.fulfill({
      status: 503,
      json: { error: { code: 'temporarily_unavailable', message: 'Simulated reply loss' } },
    });
  });
  try {
    const note = '🐋'.repeat(300) + ' full note';
    const panel = await open(page, '7', note);
    const action = (name: string) => panel.getByRole('button', { name, exact: true });
    const saved = panel.getByText(copy.common.outcome.saved, { exact: true });
    await submit(page);
    await expect(action(t.inspect)).toBeEnabled();
    await page.getByRole('tab', { name: copy.management.users.tabOverview, exact: true }).click();
    await page.getByRole('tab', { name: t.title, exact: true }).click();
    await action(copy.common.outcome.recheck).click();
    await expect(action(t.inspect)).toBeEnabled();
    expect(writes).toHaveLength(1);
    expect(checks).toEqual([writes[0], writes[0]]);
    expect(await read()).toBe(before);
    await action(t.inspect).click();
    await expect(page.getByRole('alertdialog')).toContainText(note);
    await page.getByRole('button', { name: t.again, exact: true }).click();
    await expect(saved).toBeVisible();
    expect(writes).toEqual([writes[0], writes[0]]);
    expect(checks).toEqual([writes[0], writes[0], writes[0]]);
    expect(await read()).toBe(before + 7n);
    await open(page, '4', 'Lost after commit');
    const second = await admin.newPage();
    const other = await open(second, '9', 'Other tab');
    await submit(second);
    await expect(other.getByText(copy.common.outcome.saved, { exact: true })).toBeVisible();
    await second.close();
    // First show the real stale-quantity conflict before simulating a lost reply.
    await submit(page);
    await action(copy.common.outcome.reload).click();
    await expect(panel.getByLabel(t.reason, { exact: true })).toHaveValue('Lost after commit');
    await expect(
      panel.getByText(`${before + 16n} → ${before + 20n}`, { exact: true }),
    ).toBeVisible();
    lose = 'after';
    await submit(page);
    await expect(saved).toBeVisible();
    expect(writes).toHaveLength(4);
    expect(checks).toHaveLength(4);
    expect(checks.at(-1)).toEqual(writes.at(-1));
    expect(writes[2].key).not.toBe(writes[3].key);
    expect(await read()).toBe(before + 20n);
  } finally {
    try {
      const now = await read();
      if (now > before) {
        const restore = await admin.request.patch(root + path, {
          headers: { Origin: root, 'Idempotency-Key': randomUUID() },
          data: {
            asset: 'lake:coins',
            direction: 'decrease',
            quantity: String(now - before),
            expected_quantity: String(now),
            reason: 'Restore resource test inventory',
          },
        });
        expect.soft(restore.status()).toBe(200);
        expect.soft(await read()).toBe(before);
      }
    } finally {
      await admin.close();
    }
  }
});

async function session(browser: Browser, state: Fixture, role: 'admin' | 5 | 6) {
  const origin = role === 'admin' ? state.admin_url : state.user_url;
  const cookie =
    role === 'admin' ? state.admin_cookie : state.users.find((user) => user.level === role)!.cookie;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies([
    {
      name: cookie.Name,
      value: cookie.Value,
      domain: new URL(origin).hostname,
      path: role === 'admin' ? '/admin' : '/api',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await context.addInitScript(() => {
    localStorage.setItem('nb.lang', 'en');
    localStorage.setItem('nb.theme', 'light');
  });
  return context;
}
async function get(context: BrowserContext, origin: string, path: string) {
  const response = await context.request.get(origin + path, { headers: { Origin: origin } });
  expect(response.ok()).toBe(true);
  return response.json();
}

test('a steward can check a lost grant reply without reinstating a change an admin reversed', async ({
  browser,
}) => {
  const state = fixture();
  const target = state.users.find((user) => user.level === 5)!;
  const admin = await session(browser, state, 'admin');
  const senior = await session(browser, state, 6);
  const t = copy.management.permissions;
  const suffix = `/users/${target.id}/steward-permissions`;
  const api = state.admin_url + '/admin/api' + suffix;
  const path = state.user_url + '/api/steward' + suffix;
  const read = async () => (await get(admin, state.admin_url, '/admin/api' + suffix)) as Policy;
  const original = await read();
  const restore = async (policy: Policy) => {
    const result = await admin.request.put(api, {
      headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
      data: {
        expected_revision: policy.revision,
        limits: original.limits,
        donation_scope: original.donation_scope,
        permissions: original.permissions,
      },
    });
    expect(result.status()).toBe(200);
  };
  const rpm = 'users.rpm_limit_max';
  const page = await senior.newPage();
  const limit = page.getByRole('spinbutton', { name: t.limits.users_rpm_limit_max });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  let puts = 0,
    reads = 0;
  let last: { id: string; body: string | null } | undefined;
  await page.route(path, async (route) => {
    const req = route.request();
    if (req.method() !== 'PUT') return route.continue();
    puts++;
    const intent = { id: req.headers()['idempotency-key'], body: req.postData() };
    expect(intent.id).toBeTruthy();
    if (puts === 2) {
      expect(intent).toEqual(last);
      return route.continue();
    }
    last = intent;
    if (puts === 3) {
      // The later admin edit commits before the steward's receipt check.
      const applied = await route.fetch();
      expect(applied.status()).toBe(200);
      const latest = await read();
      expect(latest.limits[rpm]).toBe('680');
      await restore(latest);
    }
    await route.fulfill({
      status: 503,
      json: { error: { code: 'temporarily_unavailable', message: 'Simulated reply loss' } },
    });
  });
  await page.route(path + '/status', async (route) => {
    const req = route.request();
    expect(req.method()).toBe('POST');
    expect({ id: req.headers()['idempotency-key'], body: req.postData() }).toEqual(last);
    reads++;
    await route.continue();
  });
  const change = async (amount: string) => {
    await limit.fill(amount);
    await button(t.save).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('#' + target.id);
    await dialog.getByRole('button', { name: t.save, exact: true }).click();
  };
  try {
    await page.goto(state.user_url + `/steward?tab=users&user=${target.id}&panel=permissions`);
    await expect(limit).toHaveValue(original.limits[rpm]);
    const bar = page.locator('.nb-savebar');
    await limit.fill('470');
    const actions = bar.getByRole('button');
    await expect(actions).toHaveCount(2);
    await expect
      .poll(() =>
        actions.evaluateAll(([discard, save]) => {
          const left = discard.getBoundingClientRect();
          const right = save.getBoundingClientRect();
          return left.right <= right.left && Math.abs(left.top - right.top) < 1;
        }),
      )
      .toBe(true);
    const filter = page.locator('.perm-find input[type="search"]');
    await filter.fill('no-matching-permission');
    const reveal = bar.locator('.nb-savebar__state button');
    await withEnlargedView(page, 320, 'text', async () => {
      await expect(reveal).toBeVisible();
      await expectControlsInFrame(bar.getByRole('button'), '.nb-savebar');
      await expectWholeWords(reveal);
      await reveal.click();
      await expect(limit).toHaveValue('470');
    });
    await button(t.discard).click();
    await expect(limit).toHaveValue(original.limits[rpm]);
    expect(puts).toBe(0);
    await change('470');
    await expect(button(t.reviewRetry)).toBeEnabled();
    await button(copy.common.outcome.recheck).click();
    await expect(button(t.reviewRetry)).toBeEnabled();
    expect(puts).toBe(1);
    expect(reads).toBe(2);
    expect(await read()).toEqual(original);
    await button(t.reviewRetry).click();
    await button(t.retrySave).click();
    await expect(page.getByText(copy.common.outcome.saved, { exact: true })).toBeVisible();
    expect(puts).toBe(2);
    expect(reads).toBe(3);
    expect((await read()).limits[rpm]).toBe('470');
    await change('680');
    await expect(page.getByText(t.savedThenUpdated, { exact: true })).toBeVisible();
    await expect(limit).toHaveValue(original.limits[rpm]);
    await expect(button(t.reviewRetry)).toHaveCount(0);
    await expect(button(t.save)).toHaveCount(0);
    expect(puts).toBe(3);
    expect(reads).toBe(4);
    expect(await read()).toEqual({ ...original, revision: String(BigInt(original.revision) + 3n) });
  } finally {
    try {
      const now = await read();
      if (now.limits[rpm] !== original.limits[rpm]) await restore(now);
    } finally {
      await Promise.all([admin.close(), senior.close()]);
    }
  }
});

test('keyboard focus follows both site key switches across a rotation before any edit', async ({
  browser,
}) => {
  const state = fixture();
  const five = state.users.find((user) => user.level === 5)!;
  const admin = await session(browser, state, 'admin');
  try {
    const page = await admin.newPage();
    await page.goto(`${state.admin_url}/users?user=${five.id}&panel=permissions`);
    const read = page.locator('[id="grant-users.caller_keys.read"] .nb-toggle');
    const revoke = page.locator('[id="grant-users.caller_keys.revoke"] .nb-toggle');
    const summary = page
      .locator('.perm-pair details')
      .filter({ has: read })
      .locator(':scope > summary');
    // Click the actual title text. A click on the surrounding space hides a WebKit Tab loop.
    await summary.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    const title = summary.locator('strong');
    await expect(title).toBeVisible();
    const bounds = (await title.boundingBox())!;
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect(read).toBeVisible();
    await expect(summary).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(read.locator('input')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(summary).toBeFocused();
    await page.keyboard.press('Space');
    await expect(read).toBeHidden();
    await page.keyboard.press('Enter');
    await expect(read).toBeVisible();
    await withEnlargedView(page, 320, 'both', async () => {
      await summary.evaluate((node) => node.scrollIntoView({ block: 'start' }));
      await summary.focus();
      await page.keyboard.press('Tab');
      await expect(read.locator('input')).toBeFocused();
      await expect(read.locator('.nb-toggle__indicator')).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width: 640, height: 320 });
      await expect(read.locator('input')).toBeFocused();
      await expect(read.locator('.nb-toggle__indicator')).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Tab');
      await expect(revoke.locator('input')).toBeFocused();
      await expect(revoke.locator('.nb-toggle__indicator')).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Shift+Tab');
      await expect(read.locator('input')).toBeFocused();
      await expect(read.locator('.nb-toggle__indicator')).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect
        .poll(() =>
          read.evaluate((label) => {
            const mark = label.querySelector('.nb-toggle__indicator')!.getBoundingClientRect();
            const x = mark.left + mark.width / 2;
            return [mark.top + 2, mark.bottom - 2].every((y) =>
              label.contains(document.elementFromPoint(x, y)),
            );
          }),
        )
        .toBe(true);
      await expect(page.locator('.perm-editor .nb-savebar')).toHaveCount(0);
    });
  } finally {
    await admin.close();
  }
});

test('two admin tabs compare a conflicting limit without losing unrelated edits', async ({
  browser,
}) => {
  const state = fixture();
  const five = state.users.find((user) => user.level === 5)!;
  const admin = await session(browser, state, 'admin');
  const path = `/admin/api/users/${five.id}/steward-permissions`;
  const read = async () => (await get(admin, state.admin_url, path)) as Policy;
  const before = await read();
  const labels = copy.management.permissions;
  const limit = (page: Page) =>
    page.getByRole('spinbutton', { name: labels.limits.users_rpm_limit_max });
  const save = async (page: Page) => {
    await page.getByRole('button', { name: labels.save, exact: true }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: labels.save, exact: true })
      .click();
  };
  try {
    const first = await admin.newPage();
    const second = await admin.newPage();
    await first.goto(`${state.admin_url}/users?user_id=${five.id}`);
    await first.locator('.user-list-grants:visible').click();
    await expect(limit(first)).toHaveValue(before.limits['users.rpm_limit_max']!);
    await second.goto(first.url());
    await expect(limit(second)).toHaveValue(before.limits['users.rpm_limit_max']!);
    await limit(first).fill('320');
    await limit(second).fill('470');
    await second
      .getByRole('spinbutton', { name: labels.limits.users_endpoint_limit_max })
      .fill('79');
    await save(first);
    await expect(first.getByText(copy.common.outcome.saved, { exact: true })).toBeVisible();
    await save(second);
    await second.getByRole('button', { name: copy.common.outcome.reload, exact: true }).click();
    const conflict = second.locator('.perm-resolve');
    await expect(conflict).toHaveCount(1);
    await expect(conflict).toContainText('320');
    await expect(conflict).toContainText('470');
    await expect(second.getByRole('button', { name: labels.save, exact: true })).toBeDisabled();
    await conflict.getByRole('button', { name: labels.take }).click();
    await save(second);
    await expect(second.getByText(copy.common.outcome.saved, { exact: true })).toBeVisible();
    const after = await read();
    expect(after.permissions).toEqual(before.permissions);
    expect(after.permissions).not.toHaveProperty(['egress.read']);
    expect(after.donation_scope).toBe(before.donation_scope);
    expect(after.limits).toEqual({
      ...before.limits,
      'users.rpm_limit_max': '320',
      'users.endpoint_limit_max': '79',
    });
    expect(BigInt(after.revision)).toBe(BigInt(before.revision) + 2n);
  } finally {
    try {
      const current = await read();
      const restore = await admin.request.put(state.admin_url + path, {
        headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
        data: {
          expected_revision: current.revision,
          permissions: before.permissions,
          donation_scope: before.donation_scope,
          limits: before.limits,
        },
      });
      expect(restore.ok()).toBe(true);
    } finally {
      await admin.close();
    }
  }
});

test('admin and level 6 configure actual level-5 permissions while the shared UI retains hierarchy', async ({
  browser,
}) => {
  const state = fixture();
  const five = state.users.find((user) => user.level === 5)!;
  const six = state.users.find((user) => user.level === 6)!;
  const owner = state.users.find((user) => user.level === 1)!;
  const admin = await session(browser, state, 'admin');
  const steward = await session(browser, state, 5);
  const senior = await session(browser, state, 6);
  const path = `/admin/api/users/${five.id}/steward-permissions`;
  const original = (await get(admin, state.admin_url, path)) as Policy;
  try {
    const page = await admin.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${state.admin_url}/users?user_id=${five.id}`);
    const shortcut = page.locator('.user-list-grants:visible');
    await expect(shortcut).toHaveCount(1);
    await shortcut.click();
    await expect(
      page.getByRole('tab', { name: copy.management.permissions.title, exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => new URL(page.url()).searchParams.get('panel')).toBe('permissions');
    const categories = page.getByRole('combobox', { name: copy.management.permissions.categories });
    await withEnlargedView(page, 320, 'text', async () => {
      const viewUsers = page.locator('[id="grant-users.read"] .nb-toggle');
      await viewUsers.click();
      const required = page.locator('.permission-group > .perm-warn button').first();
      await expectControlsInFrame(required, '.permission-group');
      await expectWholeWords(required);
      await required.click();
      await expect(viewUsers).toBeInViewport();
      await page
        .getByRole('button', { name: copy.management.permissions.discard, exact: true })
        .click();

      await categories.selectOption('limits');
      const label = page.locator('.permission-categories .nb-wrapping-select__label');
      const amount = page.getByRole('spinbutton', {
        name: copy.management.permissions.limits.users_balance_adjustment_max_milli,
      });
      await amount.fill('8999999999999.999');
      await amount.blur();
      await expect(label).toHaveText(await categories.locator('option:checked').innerText());
      await expectWholeWords(label);
      const full = amount.locator('..').locator('.nb-number-entry__reading');
      await expect(full).toContainText('8,999,999,999,999.999');
      await expectControlsInFrame(full, '.perm-limit');
      await expect(amount).toHaveValue('8999999999999.999');
      await amount.fill('9000000000000.001');
      await expect(amount).toHaveAttribute('aria-invalid', 'true');
      await expect(
        page.getByRole('button', { name: copy.management.permissions.save, exact: true }),
      ).toBeDisabled();
      await page
        .getByRole('button', { name: copy.management.permissions.discard, exact: true })
        .click();
    });
    await categories.selectOption('limits');
    await page.setViewportSize({ width: 1280, height: 900 });
    const padded = page.getByRole('spinbutton', {
      name: copy.management.permissions.limits.users_balance_adjustment_max_milli,
    });
    const raw = '0000000000000000000000000000.001';
    await padded.fill(raw);
    await padded.blur();
    // A preview that displaces the maximum button can alternate between widths every frame.
    await expect
      .poll(() =>
        padded.evaluate(async (input) => {
          const samples = new Set<number>();
          for (let i = 0; i < 6; i++) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            samples.add(input.clientWidth);
          }
          return samples.size;
        }),
      )
      .toBe(1);
    await expect(padded).toHaveValue(raw);
    await withEnlargedView(page, 414, 'page', async () => {
      await expect(page.locator('.nb-savebar')).toHaveCSS('position', 'sticky');
      await padded.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await expect(padded).toBeFocused();
      await expect
        .poll(() =>
          padded.evaluate((input) => {
            const rect = input.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            return [rect.top + 4, rect.bottom - 4].every(
              (y) => document.elementFromPoint(x, y) === input,
            );
          }),
        )
        .toBe(true);
      await expect(padded).toHaveValue(raw);
    });
    await page
      .getByRole('button', { name: copy.management.permissions.discard, exact: true })
      .click();
    await page.setViewportSize({ width: 390, height: 844 });
    await categories.selectOption('safety');
    await expect(
      page.getByRole('region', { name: copy.management.permissions.groups.safety.title }),
    ).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(categories).toBeHidden();
    await expect(
      page.getByRole('navigation', { name: copy.management.permissions.categories }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: new RegExp(copy.management.permissions.groups.safety.title) })
      .click();
    const visual = process.env.NONBIRI_VISUAL_DIR;
    if (visual) {
      mkdirSync(visual, { recursive: true });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await page
            .getByRole('navigation', { name: copy.management.permissions.categories })
            .scrollIntoViewIfNeeded();
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          await page.screenshot({
            path: resolve(visual, `permissions-${theme}-${width}.png`),
            animations: 'disabled',
          });
          await page
            .getByRole('region', {
              name: copy.management.permissions.groups.safety.title,
              exact: true,
            })
            .screenshot({
              path: resolve(visual, `permission-controls-${theme}-${width}.png`),
              animations: 'disabled',
            });
        }
      }
      await categories.selectOption('limits');
      await page
        .getByRole('heading', { name: copy.management.permissions.limitsTitle })
        .scrollIntoViewIfNeeded();
      await page.screenshot({
        path: resolve(visual, 'permission-limits-mobile.png'),
        animations: 'disabled',
      });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await page.getByText(copy.management.permissions.allSettings, { exact: true }).click();
    await page.getByRole('button', { name: copy.management.permissions.none, exact: true }).click();
    await page.getByRole('button', { name: copy.management.permissions.save, exact: true }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: copy.management.permissions.save, exact: true })
      .click();
    await expect(page.getByText(copy.common.outcome.saved, { exact: true })).toBeVisible();
    const noGrants = (await get(admin, state.admin_url, path)) as Policy;
    expect(noGrants.donation_scope).toBe('none');
    expect(
      Object.entries(noGrants.permissions).every(([key, value]) =>
        key === 'ai.memory.edit' ? value === original.permissions[key] : !value,
      ),
    ).toBe(true);
    const visitor = await steward.newPage();
    await visitor.goto(`${state.user_url}/steward?tab=users`);
    await expect(
      visitor.getByText(copy.management.permissions.denied, { exact: true }),
    ).toBeVisible();
    await expect(visitor.getByRole('tab', { name: 'Users', exact: true })).toBeVisible();
    const me = await get(steward, state.user_url, '/api/me');
    expect(me.user.effective_level).toBe(5);
    const denied = await steward.request.get(state.user_url + '/api/steward/users');
    expect(denied.status()).toBe(403);
    expect((await denied.json()).error.code).toBe('steward_permission_denied');

    await page.getByText(copy.management.permissions.allSettings, { exact: true }).click();
    await page.getByRole('button', { name: copy.management.permissions.all, exact: true }).click();
    await page.getByRole('button', { name: copy.management.permissions.save, exact: true }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: copy.management.permissions.save, exact: true })
      .click();
    await expect(page.getByText(copy.common.outcome.saved, { exact: true })).toBeVisible();
    const full = (await get(admin, state.admin_url, path)) as Policy;
    expect(full.donation_scope).toBe('full');
    expect(Object.keys(full.permissions)).not.toContain('egress.read');
    expect(Object.keys(full.permissions).sort()).toEqual(Object.keys(original.permissions).sort());
    expect(
      Object.entries(full.permissions).every(([key, value]) =>
        key === 'ai.memory.edit' ? value === original.permissions[key] : value,
      ),
    ).toBe(true);
    expect(full.permissions).toMatchObject({
      'ai.chat': true,
      'ai.review.read': true,
      'ai.memory.edit': original.permissions['ai.memory.edit'],
      'risk.configure': true,
    });
    await visitor.goto(`${state.user_url}/endpoint-policies?view=routes`);
    await expect(
      visitor.getByText(copy.common.endpointPolicies.backoffDescription, { exact: true }),
    ).toBeVisible();
    await expect(
      visitor.getByText(copy.common.endpointPolicies.routesTab, { exact: true }),
    ).toHaveCount(0);
    await visitor.goto(`${state.user_url}/steward/endpoints`);
    await expect(
      visitor.getByRole('heading', { name: copy.management.endpoints.title, exact: true }),
    ).toBeVisible();
    await expect(
      visitor.getByRole('button', { name: copy.management.endpoints.addTag, exact: true }),
    ).toBeVisible();
    await visitor.goto(`${state.user_url}/steward?tab=users&user=${owner.id}`);
    await visitor
      .getByRole('tab', { name: copy.management.permissions.history, exact: true })
      .click();
    await expect(
      visitor.getByRole('heading', { name: copy.common.donationHistory.title, exact: true }),
    ).toBeVisible();
    await expect(
      visitor.getByText('The server returned an invalid response.', { exact: true }),
    ).toHaveCount(0);
    await expect(
      visitor.getByRole('tab', { name: copy.management.permissions.title, exact: true }),
    ).toHaveCount(0);
    const higher = await get(steward, state.user_url, `/api/steward/users/${six.id}`);
    const higherEdit = await steward.request.patch(
      `${state.user_url}/api/steward/users/${six.id}`,
      {
        headers: { Origin: state.user_url, 'Idempotency-Key': randomUUID() },
        data: { mode: 'profile', expected_revision: higher.revision, light_rpm_limit: '1' },
      },
    );
    expect(higherEdit.status()).toBe(403);
    const forbiddenDelegate = await steward.request.get(
      `${state.user_url}/api/steward/users/${five.id}/steward-permissions`,
    );
    expect(forbiddenDelegate.status()).toBe(403);
    await page.getByText(copy.management.permissions.allSettings, { exact: true }).click();
    await page
      .getByRole('button', { name: copy.management.permissions.defaults, exact: true })
      .click();
    await page
      .getByRole('button', { name: new RegExp(copy.management.permissions.groups.donations.title) })
      .click();
    const scope = page.getByRole('radiogroup', { name: copy.management.permissions.scope.title });
    const standard = scope.getByRole('radio', {
      name: copy.management.permissions.scope.standard.label,
    });
    await expect(standard).toBeChecked();
    await standard.press('ArrowRight');
    await expect(
      scope.getByRole('radio', { name: copy.management.permissions.scope.enhanced.label }),
    ).toBeChecked();
    await page.getByRole('button', { name: copy.management.permissions.save, exact: true }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: copy.management.permissions.save, exact: true })
      .click();
    await expect(page.getByText(copy.common.outcome.saved, { exact: true })).toBeVisible();
    expect(((await get(admin, state.admin_url, path)) as Policy).donation_scope).toBe('enhanced');
    const seniorPolicy = (await get(
      senior,
      state.user_url,
      `/api/steward/users/${five.id}/steward-permissions`,
    )) as Policy;
    const restore = await senior.request.put(
      `${state.user_url}/api/steward/users/${five.id}/steward-permissions`,
      {
        headers: { Origin: state.user_url, 'Idempotency-Key': randomUUID() },
        data: {
          expected_revision: seniorPolicy.revision,
          donation_scope: original.donation_scope,
          permissions: original.permissions,
          limits: original.limits,
        },
      },
    );
    expect(restore.ok()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    try {
      const current = (await get(admin, state.admin_url, path)) as Policy;
      const restored = await admin.request.put(state.admin_url + path, {
        headers: { Origin: state.admin_url, 'Idempotency-Key': randomUUID() },
        data: {
          expected_revision: current.revision,
          donation_scope: original.donation_scope,
          permissions: original.permissions,
          limits: original.limits,
        },
      });
      expect.soft(restored.ok(), `Restore permission policy: HTTP ${restored.status()}`).toBe(true);
    } finally {
      await Promise.all([admin.close(), steward.close(), senior.close()]);
    }
  }
});
