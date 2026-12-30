import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import { mockPublicConfig, mockRoleSession } from './support';
import { test, expect } from './test';

for (const [station, path, read] of [
  ['admin', '/alerts?resolved=true', '/admin/api/session'],
  ['admin', '/alerts?resolved=true', '/admin/api/config'],
  ['user', '/account', '/api/config?view=site'],
  ['user', '/', '/api/session'],
  ['user', '/account', '/api/session'],
] as const) {
  test(`retrying ${read} on ${path} preserves the control and the destination`, async ({
    page,
  }) => {
    const admin = station === 'admin';
    const origin = admin ? ADMIN_ORIGIN : USER_ORIGIN;
    await page.setViewportSize({ width: 280, height: 320 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockRoleSession(page, station, admin ? 'admin' : 'user');
    await mockPublicConfig(page, station);
    const attempts = read.includes('config') ? 2 : 1;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    await page.route(
      (url) => url.href === origin + read,
      async (route) => {
        calls++;
        if (calls <= attempts) return route.abort('failed');
        if (calls > 2 * attempts) return route.fallback();
        await pending;
        return route.fulfill({
          status: 503,
          json: { error: { code: 'service_unavailable', message: 'Check failed again' } },
        });
      },
    );
    await page.goto(origin + path);
    await page.evaluate(async () => {
      const { style } = document.documentElement;
      style.fontSize = '32px';
      style.zoom = '2';
      await document.fonts.ready;
    });
    const alert = page
      .getByRole('alert')
      .filter({ has: page.getByRole('button', { name: 'Retry' }) });
    const retry = alert.getByRole('button', { name: 'Retry' });
    try {
      await expect(alert).toContainText(/network/i);
      await expect(alert.locator('p')).toBeInViewport({ ratio: 0.99 });
      await expect(retry).toBeInViewport({ ratio: 0.99 });
      expect(calls).toBe(attempts);
      await retry.press('Enter');
      await expect.poll(() => calls).toBe(attempts + 1);
      await expect(retry).toHaveAttribute('aria-busy', 'true');
      await expect(retry).toBeDisabled();
      await expect(retry).toBeFocused();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
    } finally {
      release();
    }
    await expect(alert).toContainText('Check failed again');
    await expect(retry).toBeEnabled();
    await expect(retry).toBeFocused();
    await expect(retry).toBeInViewport({ ratio: 0.99 });
    expect(calls).toBe(2 * attempts);
    await page.keyboard.press('Enter');
    await expect(page.locator('.nb-account-trigger')).toBeVisible();
    await expect(page).toHaveURL(origin + path);
    await expect(page.getByText('Check failed again')).toHaveCount(0);
    await expect(page.getByRole('main')).toBeFocused();
    expect(calls).toBe(2 * attempts + 1);
  });
}
