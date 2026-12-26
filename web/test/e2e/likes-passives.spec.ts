import { expect, test, type Page } from './test';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { catalogWire, legacyCatalogWire } from '../../src/user/games/likes/testCatalog';
import wire from '../../src/user/games/likes/testdata/passives.json' with { type: 'json' };

const now = 1_800_000_000,
  id = 'lik_AAAAAAAAAAAAAAAAAAAAAA';
async function pausePresentationClock(page: Page) {
  // Install before rendering so the application and test share one monotonic
  // clock and all presentation intervals are controlled by runFor.
  const pausedAt = new Date();
  await page.clock.install({ time: new Date(pausedAt.getTime() - 1000) });
  await page.clock.pauseAt(pausedAt);
}
async function setup(
  page: Page,
  name: keyof typeof wire,
  offset = 0,
  manualClock = false,
  persistentCache = false,
) {
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  const source = structuredClone(wire[name]);
  const cache = {
    key: 'B07:原版',
    buffId: 'B07:原版',
    kind: 'CACHE',
    name: '短效缓存·Flash',
    positive: true,
    category: 'buff',
    p: 30,
    q: 3,
    remaining: 0,
    layers: 3,
    activeFrom: 1,
    persistentLayers: 3,
  };
  const after = persistentCache
    ? {
        ...source.after,
        players: [{ ...source.after.players[0], effects: [cache] }, source.after.players[1]],
      }
    : source.after;
  const summary = persistentCache
    ? {
        ...source.summary,
        after: {
          ...source.summary.after,
          players: [
            {
              ...source.summary.after.players[0],
              effects: [
                {
                  key: cache.key,
                  buff_id: cache.buffId,
                  kind: cache.kind,
                  layers: 3,
                  remaining: 0,
                  active_from: 1,
                  persistent_layers: 3,
                },
              ],
            },
            source.summary.after.players[1],
          ],
        },
      }
    : source.summary;
  const catalog = {
    ...catalogWire({ quick: wire.partial.content_hash, standard: wire.chain.content_hash }),
    compatible_modes: legacyCatalogWire(),
  };
  await page.route('**/api/games**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/games') return route.fulfill({ json: gamesSnapshotWire() });
    if (path.endsWith('/catalog')) return route.fulfill({ json: catalog });
    if (path.endsWith('/rounds'))
      return route.fulfill({
        json: {
          items: [
            {
              round: 1,
              before: source.before,
              after: source.after,
              facts: source.facts,
              start_events: null,
              timeouts: [false, false],
            },
          ],
          next_cursor: null,
          server_now: now + offset,
        },
      });
    if (path.endsWith('/state'))
      return route.fulfill({
        json: {
          server_now: now + offset,
          queue: null,
          latest_result: null,
          current: {
            id,
            game: 'likes',
            mode: source.mode,
            rules_version: 1,
            content_hash: source.content_hash,
            revision: '2',
            phase_seq: '2',
            phase: 'settlement',
            round: 1,
            deadline: now + source.seconds,
            server_now: now + offset,
            you: 0,
            locked: [true, true],
            ticket: '1',
            rake_bp: { platform: 0, welfare: 0, thursday: 0 },
            own_payment: { general: '1', game: '0' },
            profiles: [{ kind: 'anonymous' }, { kind: 'anonymous' }],
            view: after,
            resolution: {
              round: 1,
              started_at: now,
              ends_at: now + source.seconds,
              summary,
            },
            round_start: null,
          },
        },
      });
    return route.fallback();
  });
  await page.goto(`${USER_ORIGIN}/games/likes`);
  if (manualClock) {
    // Let asynchronous query notifications render while presentation time
    // advances only by controlled milliseconds, independent of machine speed.
    await expect
      .poll(
        async () => {
          await page.clock.runFor(50);
          return page.locator('.likes-arena').count();
        },
        { intervals: [10, 25, 50] },
      )
      .toBe(1);
  }
  await expect(page.locator('.likes-arena')).toBeVisible();
}

for (const mobile of [false, true]) {
  test(`partial resistance stays readable ${mobile ? 'on a reduced-motion phone' : 'on desktop'}`, async ({
    page,
  }) => {
    const errors = collectConsoleViolations(page);
    await page.setViewportSize({ width: mobile ? 390 : 1440, height: 1000 });
    await page.emulateMedia({
      reducedMotion: mobile ? 'reduce' : 'no-preference',
      colorScheme: mobile ? 'dark' : 'light',
    });
    const steps = wire.partial.summary.timeline,
      at = steps.findIndex((s) => s.stage === 'score');
    const offset = Math.ceil(steps.slice(0, at).reduce((n, s) => n + s.duration_ms, 0) / 1000);
    await pausePresentationClock(page);
    await setup(page, 'partial', offset, true);
    await expect(page.locator('.likes-application-result').first()).toContainText(
      'Applied 1 / Resisted 1',
    );
    await expect(page.locator('.likes-application-result').last()).toContainText(
      'Applied 0 / Resisted 1',
    );
    const reaction = page.locator('.likes-player[data-side="opponent"] .likes-reaction');
    await expect(reaction).toHaveAttribute('data-result', 'partial');
    await expect(reaction).toContainText('Applied 1 · Resisted 2');
    if (mobile)
      expect(await reaction.evaluate((node) => getComputedStyle(node).animationName)).toBe('none');
    await expect(page.locator('.likes-character-passive')).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.locator('.likes-application-result').first().scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `../tmp/passive-partial-${mobile ? 'mobile' : 'desktop'}.png`,
      fullPage: true,
    });
    await page.clock.resume();
    await page.getByRole('button', { name: 'Round log', exact: true }).click();
    await page.locator('.duel-round > summary').click();
    const attempts = page
      .locator('.likes-event')
      .filter({ has: page.locator('summary', { hasText: 'Debuff hit and resistance' }) });
    await expect(attempts).toHaveCount(3);
    await attempts.first().locator('summary').click();
    await expect(attempts.first()).toContainText('Candidate count');
    await expect(attempts.first()).toContainText('125');
    errors.assertNone();
  });
}

test('long Flash chain reveals each authoritative cast pair once', async ({ page }) => {
  const errors = collectConsoleViolations(page);
  await page.setViewportSize({ width: 390, height: 1000 });
  await pausePresentationClock(page);
  await setup(page, 'chain', 0, true);
  const steps = wire.chain.summary.timeline;
  let elapsed = 0,
    seen = 0;
  let followups = 0;
  for (const step of steps) {
    const pair = wire.chain.summary.events.filter(
      (e) => step.event_ids.includes(e.id) && e.kind === 'cast' && e.data.derived,
    );
    if (pair.length) {
      followups++;
      await page.clock.runFor(Math.max(0, elapsed + 500 - seen));
      seen = elapsed + 500;
      await expect(
        page.locator('.likes-cast-facts strong').filter({ hasText: 'Follow-up' }),
      ).toHaveCount(2);
      await expect(
        page.locator('.likes-hit-label span').filter({ hasText: `FOLLOW-UP ×${followups}` }),
      ).toHaveCount(2);
      await expect(page.locator('.likes-character-passive').first()).toContainText(
        'World knowledge',
      );
    }
    elapsed += step.duration_ms;
  }
  await page.screenshot({ path: '../tmp/passive-flash-mobile.png', fullPage: true });
  errors.assertNone();
});

test('battle log keeps the current field and return action visible on a short display', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await page.setViewportSize({ width: 568, height: 320 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setup(page, 'partial');
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  const trigger = page.getByRole('button', { name: 'Round log', exact: true });
  await trigger.click();
  const log = page.locator('dialog:visible').last();
  await log.locator('.duel-round > summary').press('Enter');
  const first = log.locator('.likes-event').first();
  await first.locator('summary').press('Enter');
  const field = first.locator('.likes-event-data > div').first();
  await expect(field).toBeVisible();
  await field.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  expect(
    await field.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
    }),
  ).toBe(true);
  const back = log.getByRole('button', { name: 'Return to battle' });
  await expect(back).toBeInViewport({ ratio: 0.98 });
  await page.setViewportSize({ width: 305, height: 810 });
  const footer = log.locator('.duel-actions button').last();
  await footer.scrollIntoViewIfNeeded();
  expect(await log.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const timer = log.locator('.likes-log-return strong');
  await expect(timer).toHaveText(/^\d+s$/);
  expect(
    await timer.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size;
    }),
  ).toBe(1);
  await back.click();
  await expect(trigger).toBeFocused();
  errors.assertNone();
});

test('saved legacy catalog displays its original passives and round facts', async ({ page }) => {
  const errors = collectConsoleViolations(page);
  await setup(page, 'legacy');
  await expect(page.locator('.likes-character-passive')).toHaveCount(0);
  await page.getByRole('button', { name: 'Round log', exact: true }).click();
  await page.locator('.duel-round > summary').click();
  await expect(
    page.locator('.likes-event').filter({ hasText: 'Debuff hit and resistance' }),
  ).toHaveCount(0);
  await expect(page.locator('.likes-round-log')).toContainText('Successful cast');
  errors.assertNone();
});

test('persistent cache keeps its live label, layer count and original guide identity', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setup(page, 'partial', wire.partial.seconds + 1, false, true);
  const cache = page.getByRole('button', { name: /Persistent cache·Flash/ });
  await expect(cache).toContainText('Persistent layers: 3');
  await expect(cache).not.toContainText('Short-lived layers');
  await cache.click();
  const reader = page.locator('.likes-reader');
  await expect(reader.locator('.likes-reader-main h3')).toHaveText('短效缓存·Flash · Original');
  await expect(reader.locator('.likes-reader-main')).toContainText(
    'Persistent and ordinary layers share the 3-layer cap',
  );
  await expect(reader.locator('figcaption')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  errors.assertNone();
});
