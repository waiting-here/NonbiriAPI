import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import type { WhaleConfig } from '../../src/admin/features/games/whaleConfig';

test('Whale Haven saves whole visit percentages and host limits without changing exchange rates', async ({
  page,
  context,
}) => {
  const fixture: { admin_url: string; admin_cookie: { Name: string; Value: string } } = JSON.parse(
    readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8'),
  );
  const origin = fixture.admin_url;
  const path = origin + '/admin/api/games/whale-haven/config';
  await context.addCookies([
    {
      name: fixture.admin_cookie.Name,
      value: fixture.admin_cookie.Value,
      domain: new URL(origin).hostname,
      path: '/admin',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'zh');
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const read = async (): Promise<WhaleConfig> => {
    const response = await context.request.get(path, { headers: { Origin: origin } });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const original = await read();
  const previous = {
    forage_visit_percent: original.values.forage_visit_percent,
    forage_host_limit: original.values.forage_host_limit,
  };
  expect(original.fields.find((f) => f.key === 'forage_visit_percent')).toMatchObject({
    unit: 'whole_percent',
    min: 0,
    max: 100,
  });
  expect(original.fields.find((f) => f.key === 'forage_host_limit')).toMatchObject({
    unit: 'households',
    min: 1,
    max: 128,
  });
  const settings = [
    { forage_visit_percent: 0, forage_host_limit: 1 },
    { forage_visit_percent: 100, forage_host_limit: 128 },
  ];
  if (previous.forage_visit_percent === 0) settings.reverse();
  try {
    await page.goto(origin + '/games');
    await page.getByRole('searchbox', { name: '查找游戏和设置' }).fill('蹭饭');
    await page.getByRole('link', { name: '鲸鱼湾小筑' }).click();
    const filter = page.getByRole('searchbox', { name: '查找小筑设置' });
    await expect(filter).toHaveValue('蹭饭');
    const chance = page.locator('[name="forage_visit_percent"]'),
      limit = page.locator('[name="forage_host_limit"]');
    await expect(chance).toHaveValue(String(previous.forage_visit_percent));
    await expect(limit).toHaveValue(String(previous.forage_host_limit));
    await expect(chance).toBeInViewport();
    await expect(limit).toHaveAccessibleName(/1–128 户/);
    if (process.env.NONBIRI_VISUAL_DIR)
      await page.screenshot({ path: process.env.NONBIRI_VISUAL_DIR + '/haven-search.png' });
    for (const values of settings) {
      await chance.fill(String(values.forage_visit_percent));
      await limit.fill(String(values.forage_host_limit));
      const receipt = page.waitForResponse(
        (r) => r.url() === path && r.request().method() === 'PATCH',
      );
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      expect((await receipt).status()).toBe(200);
      expect((await read()).values).toEqual({ ...original.values, ...values });
      await page.reload();
      await filter.fill('邻居');
      await expect(chance).toHaveValue(String(values.forage_visit_percent));
      await expect(limit).toHaveValue(String(values.forage_host_limit));
    }
  } finally {
    const latest = await read();
    if (latest.revision !== original.revision) {
      const restore = await context.request.patch(path, {
        headers: { Origin: origin, 'Idempotency-Key': randomUUID() },
        data: { expected_revision: latest.revision, values: previous },
      });
      expect(restore.ok()).toBeTruthy();
      expect((await read()).values).toEqual(original.values);
    }
  }
});
