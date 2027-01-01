import { submitPendingReview } from '../controls';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Browser, type BrowserContext } from '@playwright/test';
import copy from '../../src/shared/i18n/common/en.json' with { type: 'json' };

interface User {
  id: string;
  cookie: { Name: string; Value: string };
}
interface Sample {
  donation_id: string;
  description: string;
  category: 'subscription' | 'api_platform';
  channel_name: string;
  base_url: string;
  tags: string[];
}
interface Fixture {
  admin_url: string;
  user_url: string;
  admin_cookie: User['cookie'];
  users: User[];
  donation_context: {
    owner: User;
    stewards: { five: User; six: User };
    donations: Sample[];
    handling_donations?: Record<'admin' | 'five' | 'six' | 'legacy', Sample>;
  };
}
interface Source {
  category?: string;
  base_url: string;
  endpoint_tags?: string[];
}
interface Detail {
  id: string;
  owner?: unknown;
  keys: { safe_source: Source }[];
}

test.skip(
  process.env.NONBIRI_DONATION_CONTEXT_BROWSER !== '1',
  'Requires the isolated donation context fixture.',
);
const fixture = () =>
  JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;

async function session(
  browser: Browser,
  state: Fixture,
  actor: 'admin' | 'five' | 'six' | 'owner',
) {
  const admin = actor === 'admin';
  const origin = admin ? state.admin_url : state.user_url;
  const cookie = admin
    ? state.admin_cookie
    : actor === 'owner'
      ? state.donation_context.owner.cookie
      : state.donation_context.stewards[actor].cookie;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'reduce',
  });
  const origins = new Set([state.admin_url, state.user_url]);
  await context.route('**/*', (route) =>
    origins.has(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort('blockedbyclient'),
  );
  await context.addCookies([
    {
      name: cookie.Name,
      value: cookie.Value,
      domain: new URL(origin).hostname,
      path: admin ? '/admin' : '/api',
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

async function read<T>(context: BrowserContext, origin: string, path: string): Promise<T> {
  const response = await context.request.get(origin + path, { headers: { Origin: origin } });
  expect(response.status()).toBe(200);
  return response.json() as Promise<T>;
}
function assertSource(source: Source, sample: Sample) {
  expect(source.base_url).toBe(sample.base_url);
  expect(source.category).toBe(sample.category);
  expect(source.endpoint_tags).toEqual(sample.tags);
}

test('owner pages size the workspace to the task and center their state illustrations', async ({
  browser,
}) => {
  const state = fixture();
  const context = await session(browser, state, 'owner');
  const page = await context.newPage();
  const sample = state.donation_context.donations[0]!;
  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const contentWidths: number[] = [];
      for (const path of [
        '/charity?tab=models',
        '/charity?tab=donations',
        '/models',
        '/endpoints',
        '/charity/donations/' + sample.donation_id,
      ]) {
        await page.goto(state.user_url + path);
        const content = page.locator('main > .page');
        await expect(content.getByRole('heading', { level: 1 })).toBeVisible();
        const box = (await content.boundingBox())!;
        expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThanOrEqual(1);
        contentWidths.push(box.width);
        if (path === '/charity?tab=donations')
          await expect(page.locator('.economy-charity-sidebar')).toHaveCount(0);
        if (path === '/charity?tab=models') {
          const ranking = page.locator('.rank-empty');
          await expect(ranking.locator('svg')).toBeVisible();
          const cloud = (await ranking.locator('svg').boundingBox())!;
          const card = (await ranking.boundingBox())!;
          expect(Math.abs(cloud.x + cloud.width / 2 - card.x - card.width / 2)).toBeLessThanOrEqual(
            1,
          );
        }
      }
      const [overview, donations, models, services, detail] = contentWidths;
      expect(donations).toBe(overview);
      expect(models).toBe(services);
      if (width === 1440) {
        expect(overview!).toBeGreaterThan(models!);
        expect(models!).toBeGreaterThan(detail!);
      } else expect(new Set(contentWidths).size).toBe(1);
      for (const [path, title] of [
        ['/missing-preview-page', copy.common.notFoundTitle],
        ['/maintenance', copy.common.maintenanceTitle],
        ['/access-denied', copy.common.reasons.signInStatus],
      ] as const) {
        await page.goto(state.user_url + path);
        if (path === '/missing-preview-page') {
          // The nested 404 switches from the anonymous to the account shell on sign-in.
          await expect(page.getByRole('button', { name: copy.shell.accountMenu })).toBeVisible();
        }
        const panel = page.locator('.nb-state').filter({
          has: page.getByRole('heading', { level: 1, name: title, exact: true }),
        });
        if (path === '/access-denied') {
          // A direct visit has no sign-in denial grant. Wait for the final status before measuring.
          await expect(panel.getByRole('status')).toHaveText(copy.common.reasons.recheckLogin);
          await expect(
            page.getByRole('heading', { level: 1, name: copy.common.forbiddenTitle, exact: true }),
          ).toHaveCount(0);
        }
        const art = panel.locator('.nb-state__art svg');
        await expect(art, path + ' at ' + width).toBeVisible();
        const geometry = await art.evaluate((svg) => {
          const drawing = svg.getBoundingClientRect();
          const host = svg.parentElement!.getBoundingClientRect();
          return {
            width: drawing.width,
            hostWidth: host.width,
            centerOffset: Math.abs(drawing.x + drawing.width / 2 - host.x - host.width / 2),
          };
        });
        expect(geometry.width).toBeGreaterThan(0);
        expect(geometry.width).toBeLessThanOrEqual(geometry.hostWidth + 1);
        expect(geometry.centerOffset).toBeLessThanOrEqual(1);
      }
    }
  } finally {
    await context.close();
  }
});

for (const actor of ['admin', 'five', 'six'] as const) {
  test(`${actor} enters donation review with source classifications and current labels`, async ({
    browser,
  }, info) => {
    const state = fixture();
    const context = await session(browser, state, actor);
    const origin = actor === 'admin' ? state.admin_url : state.user_url;
    const api = actor === 'admin' ? '/admin/api/donations' : '/api/steward/donations';
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      for (const sample of state.donation_context.donations) {
        const query = new URLSearchParams({
          charity_section: 'donations',
          donation_status: 'pending',
          q: sample.description,
        });
        if (actor !== 'admin') query.set('tab', 'charity');
        const [list] = await Promise.all([
          page.waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              response.request().method() === 'GET' &&
              url.pathname === api &&
              url.searchParams.get('q') === sample.description
            );
          }),
          page.goto(origin + (actor === 'admin' ? '/charity?' : '/steward?') + query),
        ]);
        expect(list.status()).toBe(200);
        const listed = (await list.json()) as { data: { id: string; sources: Source[] }[] };
        const summary = listed.data.find((item) => item.id === sample.donation_id);
        expect(summary).toBeDefined();
        assertSource(summary!.sources[0], sample);
        const row = page.getByRole('row').filter({ hasText: sample.description });
        await expect(row).toBeVisible();
        const [received] = await Promise.all([
          page.waitForResponse(
            (response) =>
              response.request().method() === 'GET' &&
              new URL(response.url()).pathname === api + '/' + sample.donation_id,
          ),
          row.getByRole('button', { name: 'Review', exact: true }).click(),
        ]);
        expect(received.status()).toBe(200);
        const detail = (await received.json()) as Detail;
        assertSource(detail.keys[0].safe_source, sample);
        if (actor === 'five') expect(detail.owner).toBeNull();
        await expect(page).toHaveURL(new RegExp('donation_id=' + sample.donation_id));
        await expect(
          page.getByRole('heading', { name: copy.common.donationReview.title, exact: true }),
        ).toBeVisible();
        const keys = await read<{ data: { id: string; safe_source: Source }[] }>(
          context,
          origin,
          api + '/' + sample.donation_id + '/keys?page=1&page_size=20',
        );
        assertSource(keys.data[0].safe_source, sample);
        const editor = page.locator('.donation-key-editor').first();
        await expect(editor).toBeVisible();
        const label = (
          sample.category === 'subscription'
            ? copy.common.operations.charity.mainstreamSubscription
            : copy.common.operations.charity.mainstreamApiPlatform
        ).replace('{{name}}', sample.channel_name);
        await expect(editor).toContainText(label);
        const catalog = page
          .locator('summary')
          .filter({ hasText: copy.common.connections.keyCatalog.title })
          .first();
        const [catalogResponse] = await Promise.all([
          page.waitForResponse(
            (response) =>
              response.request().method() === 'GET' &&
              new URL(response.url()).pathname ===
                api + '/' + sample.donation_id + '/keys/' + keys.data[0].id + '/catalog',
          ),
          catalog.click(),
        ]);
        expect(catalogResponse.status()).toBe(200);
        const models = (await catalogResponse.json()) as { data: { model_id: string }[] };
        const panel = catalog.locator('..');
        await expect(panel.getByRole('searchbox')).toBeVisible();
        if (models.data.length) {
          await expect(panel).toContainText(models.data[0].model_id);
        } else {
          await expect(panel).toContainText(copy.common.connections.keyCatalog.empty);
        }
        await catalog.click();
        const labels = editor.getByLabel(copy.common.operations.charity.currentEndpointTags);
        for (const tag of sample.tags) {
          const text =
            copy.management.endpoints.tag[tag as keyof typeof copy.management.endpoints.tag];
          await expect(labels.getByText(text, { exact: true })).toBeVisible();
        }
        if (sample.category === 'api_platform') {
          await expect(
            labels.getByText(copy.management.endpoints.tag.mysterious, { exact: true }),
          ).toHaveCount(0);
        }
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
            await labels.scrollIntoViewIfNeeded();
            await expect(editor).toContainText(label);
            expect(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            ).toBe(true);
            const name = `donation-source-${actor}-${sample.category}-${theme}-${width}.png`;
            const target = process.env.NONBIRI_VISUAL_DIR
              ? resolve(process.env.NONBIRI_VISUAL_DIR, name)
              : info.outputPath(name);
            if (process.env.NONBIRI_VISUAL_DIR)
              mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
            await page.screenshot({ path: target, animations: 'disabled' });
          }
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

for (const actor of ['admin', 'five', 'six'] as const) {
  test(`${actor} reads user donation history and details from the real response`, async ({
    browser,
  }) => {
    const state = fixture();
    const context = await session(browser, state, actor);
    const origin = actor === 'admin' ? state.admin_url : state.user_url;
    const target = state.donation_context.owner.id;
    const api = `${actor === 'admin' ? '/admin/api' : '/api/steward'}/users/${target}/donations`;
    const page = await context.newPage();
    try {
      await page.goto(
        origin + (actor === 'admin' ? '/users?user=' : '/steward?tab=users&user=') + target,
      );
      const [response] = await Promise.all([
        page.waitForResponse(
          (value) => value.request().method() === 'GET' && new URL(value.url()).pathname === api,
        ),
        page.getByRole('tab', { name: copy.management.permissions.history, exact: true }).click(),
      ]);
      expect(response.status()).toBe(200);
      const history = (await response.json()) as {
        data: { id: string; sources: Source[]; owner: unknown }[];
      };
      const table = page.getByRole('table', { name: copy.common.donationHistory.title });
      for (const sample of state.donation_context.donations) {
        const item = history.data.find((value) => value.id === sample.donation_id);
        expect(item).toBeDefined();
        assertSource(item!.sources[0], sample);
        if (actor === 'five') expect(item!.owner).toBeNull();
        const row = table.getByRole('row').filter({ hasText: sample.description });
        await expect(row).toBeVisible();
        const [received] = await Promise.all([
          page.waitForResponse(
            (value) => new URL(value.url()).pathname === `${api}/${sample.donation_id}`,
          ),
          row.getByRole('button', { name: copy.management.users.view, exact: true }).click(),
        ]);
        expect(received.status()).toBe(200);
        const detail = (await received.json()) as { sources: Source[] };
        assertSource(detail.sources[0], sample);
        await expect(
          page.getByRole('heading', { name: copy.common.donationHistory.detail, exact: true }),
        ).toBeVisible();
        await page
          .getByRole('button', { name: copy.common.donationHistory.back, exact: true })
          .click();
        await expect(row).toBeVisible();
      }
    } finally {
      await context.close();
    }
  });
}

test('owner donation APIs keep management source metadata private', async ({ browser }) => {
  const state = fixture();
  const context = await session(browser, state, 'owner');
  try {
    const list = await read<{ data: { id: string }[] }>(
      context,
      state.user_url,
      '/api/donations?view=all&page=1&page_size=100',
    );
    for (const sample of state.donation_context.donations) {
      expect(list.data.some((item) => item.id === sample.donation_id)).toBe(true);
      const detail = await read<Detail>(
        context,
        state.user_url,
        '/api/donations/' + sample.donation_id,
      );
      const keys = await read<unknown>(
        context,
        state.user_url,
        '/api/donations/' + sample.donation_id + '/keys?page=1&page_size=20',
      );
      expect(detail.keys[0].safe_source.base_url).toBe(sample.base_url);
      for (const value of [list, detail, keys]) {
        expect(JSON.stringify(value)).not.toMatch(/"(?:category|channel_revision|endpoint_tags)":/);
      }
    }
  } finally {
    await context.close();
  }
});

for (const actor of ['admin', 'five', 'six'] as const) {
  test(`${actor} returns a donation and updates follow-up within current access`, async ({
    browser,
  }, info) => {
    test.skip(
      process.env.NONBIRI_DONATION_HANDLING_BROWSER !== '1',
      'Requires isolated handling donations.',
    );
    const state = fixture();
    const sample = state.donation_context.handling_donations![actor];
    const legacy = state.donation_context.handling_donations!.legacy;
    const context = await session(browser, state, actor);
    const origin = actor === 'admin' ? state.admin_url : state.user_url;
    const api = actor === 'admin' ? '/admin/api' : '/api/steward';
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const path = actor === 'admin' ? '/charity?' : '/steward?tab=charity&';
    const capture = async () => {
      const name = `donation-handling-${actor}.png`;
      if (process.env.NONBIRI_VISUAL_DIR)
        mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
      await page.screenshot({
        path: process.env.NONBIRI_VISUAL_DIR
          ? resolve(process.env.NONBIRI_VISUAL_DIR, name)
          : info.outputPath(name),
        animations: 'disabled',
      });
    };
    try {
      const before = await read<{ pending_count: string }>(
        context,
        origin,
        api + '/donations/badge',
      );
      const manageName = copy.common.operations.charity.sourceBrowser.manageDonation.replace(
        '{{id}}',
        sample.donation_id,
      );
      const manage = page.getByRole('button', { name: manageName, exact: true });
      const sourceCard = page.locator('article').filter({ has: manage });
      const donationRow = page.getByRole('row').filter({ hasText: sample.description });
      if (actor === 'five') {
        await page.goto(
          origin +
            path +
            new URLSearchParams({ charity_section: 'donations', q: sample.description }),
        );
        await donationRow.getByRole('button', { name: 'Review', exact: true }).click();
      } else {
        await page.goto(
          origin +
            path +
            new URLSearchParams({
              charity_section: 'sources',
              source_scope: 'all',
              source_q: sample.base_url,
            }),
        );
        await page
          .locator('.charity-source-browser__source-button')
          .filter({ hasText: sample.base_url })
          .click();
        await expect(
          sourceCard.getByText(copy.common.donationHandling.states.pending, { exact: true }),
        ).toBeVisible();
        await manage.click();
      }
      const handling = page.getByRole('region', {
        name: copy.common.donationHandling.title,
        exact: true,
      });
      await expect(
        handling.getByRole('button', { name: copy.common.donationHandling.process, exact: true }),
      ).toBeVisible();
      await page
        .getByLabel(copy.common.connections.reviewReason, { exact: true })
        .fill('Please correct this submission.');
      const [review, badge] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname ===
              api + '/donations/' + sample.donation_id + '/pending-review',
        ),
        page.waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname === api + '/donations/badge',
        ),
        submitPendingReview(page, copy.common.connections.rejectAllUses),
      ]);
      expect(review.status()).toBe(200);
      expect((await review.json()).handling).toMatchObject({
        state: 'closed',
        revision: '2',
        closed_reason: 'rejected',
      });
      expect(badge.status()).toBe(200);
      expect((await badge.json()).pending_count).toBe(
        (BigInt(before.pending_count) - 1n).toString(),
      );
      if (actor === 'five') {
        await expect(page.getByText(copy.common.pendingReviews.noLongerPending)).toBeVisible();
        await expect(handling).toHaveCount(0);
        // Standard scope requires an active eligible key. The saved review
        // receipt remains available, while terminal resources leave the queue.
        for (const id of [sample.donation_id, legacy.donation_id]) {
          const response = await context.request.get(origin + api + '/donations/' + id, {
            headers: { Origin: origin },
          });
          expect(response.status()).toBe(404);
        }
        await page.goBack();
        await expect(donationRow).toHaveCount(0);
        expect(errors).toEqual([]);
        await capture();
        return;
      }
      await expect(
        handling.getByText(copy.common.donationHandling.states.closed, { exact: true }),
      ).toBeVisible();
      await expect(
        handling.getByRole('button', { name: copy.common.donationHandling.process, exact: true }),
      ).toHaveCount(0);
      await page.goBack();
      const returned = sourceCard;
      await expect(
        returned.getByText(copy.common.donationHandling.states.closed, { exact: true }),
      ).toBeVisible();
      await expect(
        returned.getByText(copy.common.donationHandling.states.pending, { exact: true }),
      ).toHaveCount(0);

      const historical = await read<{ handling: unknown }>(
        context,
        origin,
        api + '/donations/' + legacy.donation_id,
      );
      expect(historical.handling).toMatchObject({
        state: 'closed',
        revision: '1',
        closed_at: null,
        closed_reason: 'rejected',
      });
      await page.goto(
        origin +
          path +
          new URLSearchParams({ charity_section: 'donations', donation_id: legacy.donation_id }),
      );
      await expect(
        handling.getByText(copy.common.donationHandling.states.closed, { exact: true }),
      ).toBeVisible();
      await expect(
        handling.getByRole('button', { name: copy.common.donationHandling.process, exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: copy.common.connections.approveAllUses, exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: copy.common.connections.rejectAllUses, exact: true }),
      ).toHaveCount(0);
      await handling.scrollIntoViewIfNeeded();
      await capture();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
