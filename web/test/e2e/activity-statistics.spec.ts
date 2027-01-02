import { expect, test, type Page } from './test';
import { expectWholeWords, withEnlargedView } from '../controls';
import { contrastFailures } from './appearance-contrast';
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
  // Distinct counts across overlapping populations. Membership in a group
  // can exceed that of any one item. It cannot exceed their sum.
  const filters = params.getAll('any').map((list) => list.split(','));
  const mixed = filters.length > 1;
  const games = !mixed && filters[0]?.length === 3;
  const login = filters[0]?.includes('login');
  const row = (
    key: string,
    group: string,
    day: number,
    week: number,
    month: number,
    players: number,
    both: number,
  ) => ({
    key,
    group,
    day,
    week,
    month,
    period: month,
    matching: mixed ? both : games ? players : key === 'login' && !login ? 11058 : month,
  });
  const categories = [
    row('login', 'login', 2100, 5310, 14100, 720, 196),
    row('charity', 'api', 1270, 2530, 9065, 540, 112),
    row('personal', 'api', 586, 1725, 4980, 326, 219),
    row('setup', 'services', 362, 910, 3604, 212, 83),
    row('gacha', 'activities', 417, 1130, 2951, 238, 0),
    row('bluewhale', 'games', 134, 352, 608, 608, 166),
    row('fishing', 'games', 88, 191, 420, 420, 92),
    row('gwent', 'games', 64, 118, 339, 339, 74),
  ];
  const groups = [
    categories[0],
    row('api', 'api', 1638, 3294, 10561, 681, 219),
    row('services', 'services', 362, 910, 3604, 212, 83),
    row('activities', 'activities', 417, 1130, 2951, 238, 0),
    row('games', 'games', 238, 514, 789, 789, 219),
  ];
  if (!filters.length)
    filters.push(categories.filter((row) => row.key !== 'login').map((row) => row.key));
  const without = params.get('without')?.split(',') ?? [];
  const period = windowEnding(mixed ? 219 : login ? 15390 : games ? 789 : 12348, 30);
  const trend = Array.from({ length: 30 }, (_, index) => {
    const day = new Date(Date.parse(period.from) + index * 86400000).toISOString().slice(0, 10);
    const entry = windowEnding(
      mixed ? 69 : games ? 238 : (login ? 2440 : 1920) + Math.round(385 * Math.cos(index / 1.68)),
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
    week: windowEnding(mixed ? 145 : games ? 514 : login ? 6120 : 3760, 7),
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
for (const width of [1440, 390, 344, 768]) {
  test(
    'participation filters combine actions and keep cleanup sitewide at ' + width,
    async ({ page }) => {
      if (width !== 390)
        await page.addInitScript(
          (dark) => {
            localStorage.setItem('nb.lang', 'zh');
            localStorage.setItem('nb.theme', dark ? 'dark' : 'light');
          },
          width === 344 || width === 1440,
        );
      await install(page);
      await page.setViewportSize({ width, height: 860 });
      await page.goto(ADMIN_ORIGIN + '/activity-stats');
      const capture = async (name: string, fullPage = false) => {
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({
            path: `${process.env.NONBIRI_VISUAL_DIR}/active-${name}-${width}.png`,
            animations: 'disabled',
            fullPage,
          });
      };
      const cards = page.locator('.activity-topline');
      await expect(cards).toContainText(/12,?348/);
      const copy = (await page.locator('html').getAttribute('lang'))?.startsWith('zh')
        ? zh.admin.activityStats
        : en.admin.activityStats;
      const overview = page.locator('#activity-filters');
      const logins = overview.getByRole('switch', { name: copy.includeLogin });
      await expect(logins).not.toBeChecked();
      expect(await contrastFailures(page)).toEqual([]);
      await capture('summary', true);
      for (const date of await cards.locator('time').all()) {
        expect(
          await date.evaluate(
            (item) => item.clientHeight <= parseFloat(getComputedStyle(item).lineHeight) + 2,
          ),
        ).toBe(true);
      }
      const range = overview.getByRole('button', { name: copy.dateRange, exact: true });
      await range.click();
      await withEnlargedView(page, 280, 'both', async () => {
        const dates = overview.locator('.activity-dates');
        await expectWholeWords(dates.locator('label'), 'Through|inclusive|开始|结束|日期|当天');
        await expectWholeWords(dates.locator('time'), '[0-9]{4}-[0-9]{2}-[0-9]{2}');
        const start = dates.locator('input[type="date"]').first();
        const original = await start.inputValue();
        await start.fill('');
        await start.blur();
        const prompt = start.locator('..').locator('.nb-date-prompt');
        await expect(prompt).toHaveAttribute('aria-hidden', 'true');
        await expect(dates.getByRole('button', { name: copy.apply, exact: true })).toBeDisabled();
        if (
          await page.evaluate(() =>
            CSS.supports('selector(input::-webkit-calendar-picker-indicator)'),
          )
        ) {
          await expect(prompt).toBeVisible();
          await start.focus();
          await page.keyboard.press('1');
          await start.blur();
          expect(await start.evaluate((el: HTMLInputElement) => el.validity.badInput)).toBe(true);
          await expect(prompt).toBeHidden();
        }
        await start.fill(original);
        await expect(start.locator('..').locator('time')).toHaveText(original);
        await dates.getByRole('button', { name: copy.cancel, exact: true }).click();
      });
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
      await capture('conditions');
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
      const amount = cleanup.locator('.activity-balance strong').first();
      await expect(amount).toHaveText('123,456,789.123');
      expect(
        await amount.evaluate(
          (item) =>
            item.scrollWidth <= item.clientWidth + 1 &&
            item.clientHeight <= parseFloat(getComputedStyle(item).lineHeight) + 2,
        ),
      ).toBe(true);
      await capture('combined', true);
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
