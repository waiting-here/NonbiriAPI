import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

interface Fixture {
  user_url: string;
  users: { id: string; cookie: { Name: string; Value: string } }[];
  management: {
    account_export: { user_id: string; elevated_token: string };
    model_quotas: { donation_id: string; key_id: string; upstream_models: string[] };
  };
}

test.skip(
  process.env.NONBIRI_MANAGEMENT_BROWSER !== '1',
  'Requires the optional management fixture.',
);

test('account page downloads the current export with personal session-header settings and donated model usage', async ({
  browser,
}) => {
  const state = JSON.parse(
    await readFile(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8'),
  ) as Fixture;
  const account = state.management.account_export;
  const user = state.users.find((candidate) => candidate.id === account.user_id)!;
  const context = await browser.newContext({ locale: 'en-GB' });
  let release!: () => void;
  const chineseDisplayed = new Promise<void>((done) => {
    release = done;
  });
  try {
    await context.addCookies([
      {
        name: user.cookie.Name,
        value: user.cookie.Value,
        domain: new URL(state.user_url).hostname,
        path: '/api',
        httpOnly: true,
        sameSite: 'Lax',
      },
      {
        name: 'nb_elevated',
        value: account.elevated_token,
        domain: new URL(state.user_url).hostname,
        path: '/',
        httpOnly: false,
        sameSite: 'Lax',
      },
    ]);
    // Device B's real session response is stamped first and arrives after A's foreground display.
    const page = await context.newPage();
    let stamped!: () => void;
    const serverResponded = new Promise<void>((done) => {
      stamped = done;
    });
    await page.route(
      '**/api/session',
      async (route) => {
        const response = await route.fetch();
        stamped();
        await Promise.all([chineseDisplayed, new Promise<void>((done) => setTimeout(done, 1200))]);
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page.goto(state.user_url + '/privacy', { waitUntil: 'domcontentloaded' });
    await serverResponded;
    const chinese = await browser.newContext({ locale: 'zh-CN' });
    try {
      await chinese.addCookies(
        (await context.cookies()).filter((cookie) => cookie.name === user.cookie.Name),
      );
      const first = await chinese.newPage();
      const observed = first.waitForResponse(
        (r) =>
          r.request().method() === 'PUT' &&
          new URL(r.url()).pathname === '/api/me/foreground-language',
      );
      await first.goto(state.user_url + '/privacy');
      await expect(first.locator('html')).toHaveAttribute('lang', 'zh-CN');
      expect((await observed).status()).toBe(204);
      const rejection = await context.request.get(state.user_url + '/api/me?invalid=1', {
        headers: { 'Accept-Language': '' },
      });
      expect(rejection.headers()['content-language']).toBe('zh');
      expect((await rejection.json()).error.code).toBe('invalid_request');
    } finally {
      await chinese.close();
    }
    await page.bringToFront();
    const calibrated = page.waitForResponse(
      (r) =>
        r.request().method() === 'HEAD' &&
        new URL(r.url()).pathname === '/api/me/foreground-language',
    );
    const observed = page.waitForResponse(
      (r) =>
        r.request().method() === 'PUT' &&
        new URL(r.url()).pathname === '/api/me/foreground-language',
    );
    release();
    expect((await calibrated).status()).toBe(204);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    expect((await observed).status()).toBe(204);
    const sessionHeaders = [
      { name: 'x-message', idle_seconds: 0, format: 'opencode_message' },
      { name: 'x-session', idle_seconds: 300, format: 'uuid_v4' },
    ];
    const created = await context.request.post(state.user_url + '/api/models', {
      headers: { Origin: state.user_url, 'Idempotency-Key': randomUUID() },
      data: { provider: 'export', model: 'session-headers', session_headers: sessionHeaders },
    });
    expect(created.status()).toBe(201);
    const model = (await created.json()) as { id: string };
    const rejection = await context.request.get(state.user_url + '/api/me?invalid=1', {
      headers: { 'Accept-Language': '' },
    });
    expect(rejection.headers()['content-language']).toBe('en');
    await page.evaluate((accountId) => {
      sessionStorage.setItem('nb.pending.elevation', 'export');
      sessionStorage.setItem('nb.pending.elevation.account', accountId);
    }, account.user_id);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const filename = 'nonbiriapi-account-export-v44.json';
    const [, download] = await Promise.all([
      page
        .waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === '/api/account/export',
        )
        .then((response) => {
          expect(response.status()).toBe(200);
          expect(response.headers()['content-disposition']).toBe(
            `attachment; filename="${filename}"`,
          );
        }),
      page.waitForEvent('download'),
      page.goto(state.user_url + '/account'),
    ]);
    expect(download.suggestedFilename()).toBe(filename);
    const games = ['bidding', 'likes', 'gwent'] as const;
    const exported = JSON.parse(await readFile((await download.path())!, 'utf8')) as Record<
      (typeof games)[number],
      { companion: unknown }
    > & {
      schema_version: number;
      bluewhale: unknown;
      donations: {
        id: string;
        keys: { id: string; model_limits: { upstream_model_id: string }[] }[];
      }[];
      user: { id: string; foreground_language: string; foreground_language_at_ms: number };
      models: { id: string; session_headers: unknown }[];
    };
    expect(exported.schema_version).toBe(44);
    expect(exported.bluewhale).toMatchObject({
      sessions: [],
      bests: [],
      progress: {
        clears: { express: [], voyage: [], endless: [], bossrush: [], escort: [] },
        badges: [],
        claimed_badges: [],
      },
      express_first_cleared: false,
      voyage_first_cleared: false,
    });
    for (const game of games) {
      expect(exported[game].companion).toMatchObject({
        preferences: { memory: 'none', contribute: false },
        matches: [],
        programs: [],
      });
    }
    const quota = state.management.model_quotas;
    const donated = exported.donations.find((donation) => donation.id === quota.donation_id);
    const key = donated?.keys.find((key) => key.id === quota.key_id);
    expect(
      key?.model_limits.find((limit) => limit.upstream_model_id === quota.upstream_models[0]),
    ).toMatchObject({
      used: { credits: '1.125', calls: '2', tokens: '5' },
      reserved: { credits: '0', calls: '0' },
      historical_costs_partial: false,
    });
    expect(exported.user.id).toBe(account.user_id);
    expect(exported.user.foreground_language).toBe('en');
    expect(exported.user.foreground_language_at_ms).toBeGreaterThan(0);
    expect(exported.models.find((entry) => entry.id === model.id)?.session_headers).toEqual(
      sessionHeaders,
    );
    expect(await page.evaluate(() => document.cookie)).not.toContain('nb_elevated');
    expect(await page.evaluate(() => sessionStorage.getItem('nb.pending.elevation'))).toBeNull();
    expect(
      await page.evaluate(() => sessionStorage.getItem('nb.pending.elevation.account')),
    ).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    release();
    await context.close();
  }
});
