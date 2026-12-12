import { expect, test, type Page } from './test';
import { mockRoleSession, mockPublicConfig } from './support';
import { ADMIN_ORIGIN } from './ports';
import zh from '../../src/admin/i18n/zh.json' with { type: 'json' };
import en from '../../src/admin/i18n/en.json' with { type: 'json' };
import type { Period, Report } from '../../src/admin/features/audience/report';

const today = '2026-12-12';
function windowEnding(active: number, days: number, through = today): Period {
  return {
    from: new Date(Date.parse(through) - (days - 1) * 86400000).toISOString().slice(0, 10),
    through,
    days,
    observed: days,
    active,
    current: Math.max(0, active - 5),
  };
}
function sample(params: URLSearchParams): Report {
  const categories = [
    ['login', 'login'],
    ['charity', 'api'],
    ['personal', 'api'],
    ['setup', 'services'],
    ['gacha', 'activities'],
    ['bluewhale', 'games'],
    ['fishing', 'games'],
    ['gwent', 'games'],
  ].map(([key, group], i) => ({
    key,
    group,
    day: 320 - i * 21,
    week: 550 - i * 24,
    month: 1130 - i * 53,
    period: 1130 - i * 53,
    matching: 215 - i * 11,
  }));
  const groups = [...new Set(categories.map((item) => item.group))].map((key, i) => ({
    ...categories[i],
    key,
    group: key,
  }));
  const filters = params.getAll('any').map((list) => list.split(','));
  if (!filters.length)
    filters.push(categories.filter((row) => row.key !== 'login').map((row) => row.key));
  const without = params.get('without')?.split(',') ?? [];
  const mixed = filters.length > 1;
  const period = windowEnding(
    mixed ? 219 : filters[0].includes('login') ? 15390 : filters[0].length === 3 ? 789 : 12348,
    30,
  );
  const trend = Array.from({ length: 30 }, (_, index) => {
    const day = new Date(Date.parse(period.from) + index * 86400000).toISOString().slice(0, 10);
    const entry = windowEnding(
      mixed ? 69 : 1920 + Math.round(385 * Math.cos(index / 1.68)),
      1,
      day,
    );
    return index > 3 ? entry : { ...entry, observed: 0, active: 0, current: 0 };
  });
  return {
    now: Date.parse('2026-12-12T07:00:00Z') / 1000,
    offset_minutes: 480,
    registered: 24576,
    started_at: Date.parse('2026-11-17T00:00:00Z') / 1000,
    earliest: '2025-11-08',
    today,
    grain: 'day',
    filter: { any: filters, without },
    categories,
    groups,
    period: { ...period, observed: 26 },
    previous: { ...windowEnding(0, 30, '2026-11-12'), observed: 0 },
    day: trend[29],
    week: windowEnding(mixed ? 145 : 3760, 7),
    month: { ...period, observed: 26 },
    trend,
    cleanup: {
      decay: 16,
      no_charge: 3,
      protection: 6,
      people: null,
      protected_now: 48,
      general_milli: '123456789123',
      game_milli: '33005',
      trend: trend.map((_, i) => ({
        decay: i === 3 ? 16 : 0,
        no_charge: i === 3 ? 3 : 0,
        protection: i === 16 ? 6 : 0,
      })),
    },
  };
}
async function install(page: Page) {
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  await page.route(ADMIN_ORIGIN + '/admin/api/activity-stats**', async (route) => {
    const request = route.request();
    expect(request.method()).toBe('GET');
    await route.fulfill({ json: sample(new URL(request.url()).searchParams) });
  });
}
for (const width of [1440, 390]) {
  test(
    'participation filters combine actions and keep cleanup sitewide at ' + width,
    async ({ page }) => {
      await install(page);
      await page.setViewportSize({ width, height: 860 });
      await page.goto(ADMIN_ORIGIN + '/activity-stats');
      const cards = page.locator('.activity-topline');
      await expect(cards).toContainText(/12,?348/);
      const copy = (await page.locator('html').getAttribute('lang'))?.startsWith('zh')
        ? zh.admin.activityStats
        : en.admin.activityStats;
      const overview = page.locator('#activity-filters');
      const logins = overview.getByRole('switch', { name: copy.includeLogin });
      await expect(logins).not.toBeChecked();
      if (width === 390) await overview.getByText(copy.includeLogin, { exact: true }).click();
      else await logins.press('Space');
      await expect(logins).toBeChecked();
      await expect(cards).toContainText(/15,?390/);
      await overview.getByRole('button', { name: copy.gamesAll }).click();
      await expect(cards.locator('strong').first()).toHaveText('789');
      expect(new URL(page.url()).searchParams.getAll('any')).toEqual(['bluewhale,fishing,gwent']);
      await overview.getByRole('button', { name: copy.custom }).click();
      const modal = page.getByRole('dialog');
      await modal.getByRole('button', { name: copy.newRule }).click();
      await modal.getByRole('checkbox', { name: copy.source_personal }).check();
      await modal.getByRole('button', { name: copy.excludeRule }).click();
      await modal.getByRole('checkbox', { name: copy.source_gacha }).check();
      await modal.getByRole('button', { name: copy.apply }).click();
      await expect(cards.locator('strong').first()).toHaveText('219');
      expect(new URL(page.url()).searchParams.getAll('any')).toEqual([
        'bluewhale,fishing,gwent',
        'personal',
      ]);
      expect(new URL(page.url()).searchParams.get('without')).toBe('gacha');
      await page.getByRole('slider', { name: copy.people }).press('Home');
      await expect(page.locator('.activity-cursor')).toContainText(copy.unavailable);
      await page.getByText(copy.ungrouped, { exact: true }).click();
      await expect(page.getByRole('radio', { name: copy.ungrouped })).toBeChecked();
      await expect(page.locator('.activity-breakdown tbody tr')).toHaveCount(8);
      const cleanup = page.locator('#cleanup');
      await expect(cleanup).toContainText(copy.deidentified);
      await expect(cleanup).toContainText('33.005');
      const link = cleanup.getByRole('link', { name: new RegExp(copy.game) });
      const audit = new URL((await link.getAttribute('href')) ?? '', page.url());
      expect(audit.pathname).toBe('/economy-audit');
      expect(audit.searchParams.get('asset')).toBe('game');
      expect(audit.searchParams.has('any')).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    },
  );
}
