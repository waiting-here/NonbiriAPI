import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import { expect, test } from './test';
import { USER_ORIGIN } from './ports';
import { collectConsoleViolations, mockJson, mockPublicConfig, mockRoleSession } from './support';
import type { FatFishPeriod } from '../../src/shared/fatfish/api';

test('player routes keep every stage reachable and the ranking selector inside a narrow page', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'level4');
  const base = '/api/limited-activities/fat-fish';
  const get = (path: string, body: unknown) =>
    mockJson(page, { origin: USER_ORIGIN, method: 'GET', path: base + path, body });
  const period: FatFishPeriod = {
    id: 'ffp_pond',
    title: 'Tide pools',
    description: '',
    visible: true,
    paused: false,
    state: 'open',
    past_public: true,
    revision: '1',
    leaderboard_final: false,
    starts_at: 1,
    ends_at: 2_000_000_000,
    entry: {
      state: 'open',
      starts_at: 1,
      ends_at: 2_000_000_000,
      server_now_ms: 1_900_000_000_000,
    },
  };
  const nodes = Array.from({ length: 128 }, (_, i) => ({
    id: 'ffn_' + i,
    period_id: period.id,
    order: 0,
    map_x: 0,
    map_y: 0,
    hidden: false,
    eligible: i < 2,
    title: i === 127 ? 'W'.repeat(128) : i === 0 ? 'Rice introduction' : 'Pool ' + (i + 1),
    progress: {
      unlocked: false,
      passed: false,
      best_score_units: '0',
      best_stars: 0,
      best_at_ms: null,
    },
    condition_hint:
      i < 2 ? { kind: 'none', met: true } : { kind: 'stars', min: 2, node_id: 'ffn_1', met: false },
  }));
  const empty = { page: 1, page_size: 20, items: [], has_more: false };
  await get('/periods?page=1', { ...empty, items: [period] });
  await get('/periods/ffp_pond', { ...period, nodes });
  await get('/periods/ffp_pond/nodes/ffn_127', nodes[127]);
  await get('/challenges/current', null);
  await get('/history?page=1&limit=20', empty);
  const ranking = {
    period_id: period.id,
    page: 1,
    page_size: 20,
    total: 0,
    final: false,
    rows: [],
  };
  await get('/periods/ffp_pond/leaderboard?page=1&page_size=20', ranking);
  await get('/periods/ffp_pond/leaderboard?page=1&page_size=20&node_id=ffn_0', ranking);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(USER_ORIGIN + '/activities/fat-fish?period=ffp_pond');
  const stages = page.locator('.fatfish-node-list button');
  await expect(stages).toHaveCount(128);
  await page.getByRole('searchbox').fill('no such stage');
  await expect(stages).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.locator('.ff-toggle-map').click();
  await stages.last().click();
  await expect(page.locator('.fatfish-node-detail')).toBeFocused();
  const frame = page.locator('.fatfish-map-viewport');
  await expect(frame.locator('button[aria-current="step"]')).toHaveText('128');
  await expect
    .poll(async () =>
      frame.evaluate((el) => {
        const parent = el.getBoundingClientRect();
        const selected = el.querySelector('[aria-current="step"]')?.getBoundingClientRect();
        return (
          selected &&
          selected.x >= parent.x &&
          selected.y >= parent.y &&
          selected.right <= parent.right &&
          selected.bottom <= parent.bottom
        );
      }),
    )
    .toBe(true);
  for (const width of [320, 744, 1366]) {
    await page.setViewportSize({ width, height: 768 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      )
      .toBe(0);
    const bounds = await page.locator('.fatfish-scope-filter select').boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  }
  const scope = page.locator('.fatfish-scope-filter');
  await scope.locator('select').selectOption('ffn_0');
  for (const [width, zoom] of [
    [305, 'page'],
    [320, 'both'],
  ] as const) {
    await withEnlargedView(page, width, zoom, async () => {
      const label = scope.locator('.nb-wrapping-select__label');
      await expect(label).toHaveText('Rice introduction');
      await expectControlsInFrame(label, '.nb-panel__head');
      await expectWholeWords(label);
    });
  }
  await scope.locator('select').selectOption('');
  await expect(scope.locator('.nb-wrapping-select__label')).toHaveText('Period total');
  guard.assertNone();
});
