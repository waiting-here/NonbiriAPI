import { clickDisclosure, expectWholeWords, withEnlargedView } from '../controls';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';

test.skip(
  process.env.NONBIRI_MANAGEMENT_BROWSER !== '1',
  'Requires the isolated management fixture.',
);

test('current service failures are visible to owner and managers and recover through the existing action', async ({
  browser,
}) => {
  const fixture = JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as {
    admin_url: string;
    user_url: string;
    admin_cookie: { Name: string; Value: string };
    users: { level: number; cookie: { Name: string; Value: string } }[];
    management: { resource_health: { donation_id: string; key_id: string; model_id: string } };
  };
  const ids = fixture.management.resource_health;
  for (const role of ['owner', 'admin', 'steward'] as const) {
    const origin = role === 'admin' ? fixture.admin_url : fixture.user_url;
    const cookie =
      role === 'admin'
        ? fixture.admin_cookie
        : fixture.users.find((u) => u.level === (role === 'owner' ? 1 : 6))!.cookie;
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      reducedMotion: 'reduce',
    });
    try {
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
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(
        origin +
          (role === 'owner'
            ? `/charity/donations/${ids.donation_id}`
            : role === 'admin'
              ? `/charity?donation_id=${ids.donation_id}`
              : `/steward?tab=charity&donation_id=${ids.donation_id}`),
      );
      const health = page.getByRole('region', { name: 'Service health' }).first();
      await expect(
        page.getByText('Some services available', { exact: true }).first(),
      ).toBeVisible();
      await expect(
        health.getByText('Paused after consecutive failures', { exact: true }),
      ).toBeVisible();
      await expect(health.getByText('Consecutive failures (10)', { exact: true })).toBeVisible();
      await expect(health).toContainText('reset failures to resume');
      await expect(
        page.getByRole('button', { name: 'Reset eligible uses', exact: true }),
      ).toBeVisible();
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => {
            localStorage.setItem('nb.theme', value);
            document.documentElement.dataset.theme = value;
          }, theme);
          await health.scrollIntoViewIfNeeded();
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          ).toBe(true);
          if (process.env.NONBIRI_VISUAL_DIR) {
            mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
            await page.screenshot({
              path: resolve(process.env.NONBIRI_VISUAL_DIR, `${role}-${width}-${theme}.png`),
            });
          }
        }
      }
      if (role === 'admin') {
        await page.goto(`${origin}/charity?charity_section=sources&source_q=Browser+service`);
        await page
          .locator('.charity-source-browser__source-button')
          .filter({ hasText: /: Browser service/ })
          .click();
        const keys = page.locator('.charity-source-browser__keys');
        const search = keys.getByRole('searchbox', { name: 'Search keys' });
        await search.fill('Service health example');
        await search.press('Enter');
        const key = keys.locator('.charity-source-browser__key').filter({
          has: page.getByRole('button', {
            name: `Manage donated key #${ids.key_id}`,
            exact: true,
          }),
        });
        await expect(key.getByText('Some services available', { exact: true })).toBeVisible();
        await withEnlargedView(page, 280, 'both', async () => {
          await expectWholeWords(key.locator('.charity-source-browser__key-heading .nb-badge'));
          await expectWholeWords(key.locator('.charity-source-browser__actions button'));
        });
        await page.goto(`${origin}/charity?charity_section=models&charity_model=${ids.model_id}`);
        await expect(page.getByText('health-upstream', { exact: true })).toBeVisible();
        const binding = page
          .locator('.charity-binding-main')
          .filter({ hasText: 'health-upstream' })
          .first();
        await expect(binding.getByText('All services auto-paused', { exact: true })).toBeVisible();
        await binding.locator('summary').filter({ hasText: 'Details' }).click();
        const bindingHealth = binding.getByRole('region', { name: 'Service health' }).first();
        await expect(bindingHealth).toContainText('Paused after consecutive failures');
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          for (const theme of ['light', 'dark']) {
            await page.evaluate((value) => {
              localStorage.setItem('nb.theme', value);
              document.documentElement.dataset.theme = value;
            }, theme);
            await bindingHealth.scrollIntoViewIfNeeded();
            expect(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            ).toBe(true);
            if (process.env.NONBIRI_VISUAL_DIR)
              await page.screenshot({
                path: resolve(process.env.NONBIRI_VISUAL_DIR, `binding-${width}-${theme}.png`),
              });
          }
        }
      }
      if (role !== 'owner') {
        const base = role === 'admin' ? '/charity?' : '/steward?tab=charity&';
        await page.goto(origin + base + 'charity_section=models&charity_model=' + ids.model_id);
        await page.getByRole('button', { name: 'Edit connection', exact: true }).click();
        const draft = page.getByRole('dialog');
        await clickDisclosure(draft.getByText('Adjust upstream services', { exact: true }));
        const extra = draft.getByRole('checkbox', { name: 'Embeddings', exact: true });
        await extra.check();
        const [details] = await Promise.all([
          context.waitForEvent('page'),
          draft.getByRole('link', { name: /View this key’s service health/ }).click(),
        ]);
        await expect(details.getByRole('region', { name: 'Service health' }).first()).toContainText(
          'Consecutive failures (10)',
        );
        expect(new URL(details.url()).searchParams.get('donation_key')).toBe(ids.key_id);
        await details.close();
        await expect(extra).toBeChecked();
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
  // Batch reset must clear actual service health and retain a truthful audit.
  const context = await browser.newContext();
  try {
    const cookie = fixture.admin_cookie;
    await context.addCookies([
      {
        name: cookie.Name,
        value: cookie.Value,
        domain: new URL(fixture.admin_url).hostname,
        path: '/admin',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
    await context.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    const page = await context.newPage();
    await page.goto(`${fixture.admin_url}/charity?donation_id=${ids.donation_id}`);
    const reset = page.locator('.failure-reset-control:visible').first();
    await clickDisclosure(reset.getByText('Reset failure count', { exact: true }));
    await reset.getByRole('button', { name: 'Reset all matching keys', exact: true }).click();
    const confirmation = page.getByRole('alertdialog', { name: 'Reset failure count' });
    await expect(
      confirmation.getByText(`Donation ${ids.donation_id} · key ${ids.key_id}`, { exact: true }),
    ).toBeVisible();
    const completed = page.waitForResponse(
      (response) =>
        response.url().endsWith('/admin/api/donation-keys/failure-streak-reset') &&
        response.request().method() === 'POST',
    );
    await confirmation.getByRole('button', { name: 'Reset failure count', exact: true }).click();
    const response = await completed;
    expect(response.ok()).toBe(true);
    const receipt = await response.json();
    expect(receipt.counts.recovered).toBe('1');
    expect(receipt.results[0].services).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          native_service: 'chat_completions',
          status: 'reset',
          failure_streak_before: '10',
          failure_disabled_before: true,
        }),
      ]),
    );
    await expect(reset).toContainText('Failures cleared: 1');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          localStorage.setItem('nb.theme', value);
          document.documentElement.dataset.theme = value;
        }, theme);
        await reset.scrollIntoViewIfNeeded();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        ).toBe(true);
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({
            path: resolve(process.env.NONBIRI_VISUAL_DIR, `reset-receipt-${width}-${theme}.png`),
          });
      }
    }
    const history = await page.request.get(
      fixture.admin_url +
        '/admin/api/management-operations?view=operations&page=1&page_size=20&domain=donation-keys',
    );
    expect(history.ok()).toBe(true);
    const operations = await history.json();
    const operation = operations.operations.find(
      (entry: { action: string }) => entry.action === 'failure-streak-reset',
    );
    expect(operation).toBeTruthy();
    expect(operation.outcome).toBe('succeeded');
    const audit = await page.request.get(
      fixture.admin_url +
        '/admin/api/management-operations/' +
        operation.id +
        '/items?page=1&page_size=20',
    );
    expect(audit.ok()).toBe(true);
    const audited = await audit.json();
    expect(JSON.stringify(audited)).toContain('donation_service_health');
    expect(JSON.stringify(audited)).toContain('Service health example');
    expect(JSON.stringify(audited)).toContain('recovered');
    await expect(page.getByRole('region', { name: 'Service health' }).first()).not.toContainText(
      'Paused after consecutive failures',
    );
    await page.goto(
      `${fixture.admin_url}/charity?charity_section=models&charity_model=${ids.model_id}`,
    );
    const binding = page
      .locator('.charity-binding-main')
      .filter({ hasText: 'health-upstream' })
      .first();
    await binding.locator('summary').filter({ hasText: 'Details' }).click();
    const modelStatus = binding.getByRole('region', { name: 'Service health' }).first();
    await expect(modelStatus).toContainText('Google model daily request quota exhausted');
    await expect(modelStatus).toContainText('Rate limit wait until');
    await expect(modelStatus).not.toContainText('Paused after consecutive failures');
    if (process.env.NONBIRI_VISUAL_DIR) {
      await modelStatus.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: resolve(process.env.NONBIRI_VISUAL_DIR, 'model-quota-wait.png'),
      });
    }
    await page.goto(`${fixture.admin_url}/charity?donation_id=${ids.donation_id}`);
    const controls = page.locator('.donation-key-use-controls').first();
    await controls.getByRole('button', { name: 'Release rate limit', exact: true }).click();
    await expect(controls).toContainText('Saved');
    await page.goto(
      `${fixture.admin_url}/charity?charity_section=models&charity_model=${ids.model_id}`,
    );
    await expect(page.getByText('Connection available', { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});
