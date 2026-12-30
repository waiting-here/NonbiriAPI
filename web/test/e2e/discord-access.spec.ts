import { expect, test } from './test';
import { mockPublicConfig, userSession } from './support';
import { USER_ORIGIN } from './ports';

test('refreshing Discord eligibility keeps focus without submitting twice', async ({ page }) => {
  await mockPublicConfig(page, 'user');
  const { user } = userSession('user');
  let loads = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(USER_ORIGIN + '/api/session', async (route) => {
    loads += 1;
    if (loads > 1) await pending;
    return route.fulfill({ json: { user: { ...user, discord_access: 'unavailable' } } });
  });
  await page.setViewportSize({ width: 393, height: 762 });
  await page.goto(USER_ORIGIN + '/account');
  const refresh = page.locator('.core-card').first().getByRole('button');
  await expect(refresh).toHaveAccessibleName('Refresh status');
  try {
    await refresh.press('Enter');
    await expect(refresh).toHaveAccessibleName('Refreshing…');
    await expect(refresh).toBeDisabled();
    await expect(refresh).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    expect(loads).toBe(2);
  } finally {
    release();
  }
  await expect(refresh).toHaveAccessibleName('Refresh status');
  await expect(refresh).toBeEnabled();
  await expect(refresh).toBeFocused();
  expect(loads).toBe(2);
});
