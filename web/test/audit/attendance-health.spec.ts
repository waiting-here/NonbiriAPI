import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import {
  expectControlsInFrame,
  expectReadableNumbers,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import type { AttendancePeriod, SignInResult } from '../../src/shared/attendance/api';

test.skip(process.env.NONBIRI_V136_BROWSER !== '1', 'Requires the isolated v1.3.6 fixture.');

type Fixture = {
  admin_url: string;
  user_url: string;
  admin_cookie: { Name: string; Value: string };
  control_url: string;
  control_token: string;
  users: { level: number; cookie: { Name: string; Value: string } }[];
  management: { resource_health: { donation_id: string } };
};
const fixture = () =>
  JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;

async function session(
  browser: Browser,
  role: 'owner' | 'admin' | 'steward',
  language: 'zh' | 'en' = 'en',
) {
  const f = fixture();
  const origin = role === 'admin' ? f.admin_url : f.user_url;
  const cookie =
    role === 'admin'
      ? f.admin_cookie
      : f.users.find((u) => u.level === (role === 'owner' ? 1 : 6))!.cookie;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    timezoneId: 'America/New_York',
    reducedMotion: 'reduce',
  });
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
  await context.addInitScript((lang) => {
    localStorage.setItem('nb.lang', lang);
    localStorage.setItem('nb.theme', 'light');
  }, language);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { context, page, origin, errors };
}

async function control(page: Page, path: string, data = {}) {
  const f = fixture();
  const response = await page.request.post(f.control_url + '/v136/' + path, {
    headers: { Authorization: 'Bearer ' + f.control_token },
    data,
  });
  expect(response.ok()).toBe(true);
  return response.json();
}

async function screenshots(page: Page, target: Locator, name: string) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        localStorage.setItem('nb.theme', value);
        document.documentElement.dataset.theme = value;
      }, theme);
      await target.scrollIntoViewIfNeeded();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true);
      if (process.env.NONBIRI_VISUAL_DIR) {
        mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
        await target.screenshot({
          path: resolve(process.env.NONBIRI_VISUAL_DIR, `${name}-${width}-${theme}.png`),
        });
      }
    }
  }
}

test('owner, admin and steward release cooldowns and show consistent station times', async ({
  browser,
}) => {
  const f = fixture();
  for (const role of ['owner', 'admin', 'steward'] as const) {
    const { context, page, origin, errors } = await session(browser, role);
    try {
      await control(page, 'health');
      const id = f.management.resource_health.donation_id;
      const path =
        role === 'owner'
          ? `/charity/donations/${id}`
          : role === 'admin'
            ? `/charity?donation_id=${id}`
            : `/steward?tab=charity&donation_id=${id}`;
      await page.goto(origin + path);
      const health = page.getByRole('region', { name: 'Service health', exact: true }).first();
      const controls = page.locator('.donation-key-use-controls').first();
      await expect(health).toContainText('Consecutive failures (10)');
      await controls.getByRole('button', { name: 'Release rate limit', exact: true }).click();
      await expect(health).not.toContainText('Rate limit wait until');
      await expect(health).toContainText('Consecutive failures (10)');
      await expect(health).toContainText('Paused after consecutive failures');

      const { until } = await control(page, 'health');
      await page.reload();
      await expect(health).toContainText('Rate limit wait until');
      const expected = new Intl.DateTimeFormat('en-US', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: role === 'owner' ? 'America/New_York' : 'UTC',
      }).format(new Date((until + (role === 'owner' ? 0 : 480 * 60)) * 1000));
      await expect(health).toContainText('Rate limit wait until ' + expected);
      await controls.getByRole('button', { name: 'Reset eligible uses', exact: true }).click();
      await expect(controls).toContainText('Rate-limit wait retained until ' + expected);
      await expect(controls).toContainText('Smart backoff retained until ' + expected);
      await expect(health).not.toContainText('Consecutive failures (10)');
      await expect(health).toContainText('Rate limit wait until ' + expected);
      await screenshots(page, controls.locator('..'), 'health-' + role);
      await controls.getByRole('button', { name: 'Release rate limit', exact: true }).click();
      await expect(health).not.toContainText('Rate limit wait until');
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

test('Chinese activity switches keep the last two characters together at large text sizes', async ({
  browser,
}) => {
  const { page, context, origin } = await session(browser, 'admin', 'zh');
  try {
    await page.goto(origin + '/activities');
    const heading = page.locator('.nb-toggle__text strong').filter({ hasText: /^启用低保活动$/ });
    await expect(heading).toBeVisible();
    await withEnlargedView(page, 320, 'text', async () => {
      const lines = await heading.evaluate((el) => {
        const text = el.firstChild!;
        const range = document.createRange();
        range.setStart(text, text.textContent!.length - 2);
        range.setEnd(text, text.textContent!.length);
        return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
      });
      expect(lines).toBe(1);
      await expectControlsInFrame(heading, '.nb-toggle');
      const toggle = page.locator('.nb-toggle').filter({ has: heading });
      const track = toggle.locator('.nb-toggle__indicator');
      const control = toggle.getByRole('switch');
      const initial = await control.isChecked();
      const knobGap = () =>
        track.evaluate((el) => {
          const knob = getComputedStyle(el, '::after');
          const box = el.getBoundingClientRect();
          const top = parseFloat(knob.top);
          const x =
            parseFloat(knob.left) +
            new DOMMatrix(knob.transform === 'none' ? '' : knob.transform).e;
          const bottom = box.height - top - parseFloat(knob.height);
          const side = el.parentElement!.hasAttribute('data-selected')
            ? box.width - x - parseFloat(knob.width)
            : x;
          return Math.max(top, bottom, side) - Math.min(top, bottom, side);
        });
      await expect.poll(knobGap).toBeLessThan(1);
      await heading.click();
      await expect(control).toBeChecked({ checked: !initial });
      await expect.poll(knobGap).toBeLessThan(1);
      await track.click();
      await expect(control).toBeChecked({ checked: initial });
      await expect.poll(knobGap).toBeLessThan(1);
    });
  } finally {
    await context.close();
  }
});

test('admin configures sparse periods and the seventh independent sign-in automatically awards', async ({
  browser,
}) => {
  const admin = await session(browser, 'admin');
  const user = await session(browser, 'owner');
  try {
    await admin.page.goto(admin.origin + '/activities');
    await admin.page.getByText('Master enabled', { exact: true }).click();
    await expect(
      admin.page.getByRole('switch', { name: 'Master enabled', exact: true }),
    ).toBeChecked();
    const saveSettings = admin.page.getByRole('button', {
      name: 'Save activity settings',
      exact: true,
    });
    await withEnlargedView(admin.page, 320, 'text', async () => {
      const destinations = admin.page.locator('.activities-admin-page .nb-page-header .nb-btn');
      await expectWholeWords(destinations);
      await expectControlsInFrame(destinations, '.activities-admin-page');
      const dates = admin.page.locator('.activity-thursday-time > span');
      await expect(dates).toHaveCount(2);
      await expectControlsInFrame(dates, '.activity-thursday-time');
      const actions = admin.page.locator('.nb-savebar__actions button');
      await expect(actions).toHaveCount(2);
      await expectWholeWords(actions);
      await expectControlsInFrame(actions, '.nb-savebar');
      await actions.first().focus();
      await admin.page.keyboard.press('Tab');
      await expect(saveSettings).toBeFocused();
      await expect(saveSettings).toBeInViewport();
    });
    const [enabled] = await Promise.all([
      admin.page.waitForResponse(
        (r) => r.url().endsWith('/admin/api/activities/config') && r.request().method() === 'PATCH',
      ),
      saveSettings.click(),
    ]);
    expect(enabled.ok()).toBe(true);
    const management = admin.page.getByRole('region', { name: 'Sign-in activities', exact: true });
    await expect(management.getByText('No sign-in activities', { exact: true })).toBeVisible();
    await management.getByRole('button', { name: 'Create activity', exact: true }).click();
    const dialog = admin.page.getByRole('dialog');
    const tiers = dialog.locator('.attendance-editor__tiers');
    const amount = tiers.locator('.reward-item input');
    await expect(amount).toHaveValue('100');
    for (const mode of ['text', 'page', 'both'] as const) {
      await withEnlargedView(admin.page, 320, mode, async () => {
        await expectReadableNumbers(tiers.locator('input'), '.attendance-editor__tier');
        await expectControlsInFrame(tiers.locator('button'), '.attendance-editor__tiers');
        await expectWholeWords(tiers.locator('button, label'));
        const overflow = await dialog.evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);
        await amount.fill('8999999999999.125');
        const reading = tiers.locator('.nb-number-entry__reading');
        await expect(reading).toContainText('8,999,999,999,999.125');
        await expectControlsInFrame(reading, '.attendance-editor__tier');
        await expect(amount).toHaveValue('8999999999999.125');
        await amount.fill('100');
        await expect(reading).toHaveCount(0);
      });
    }
    const title = 'Slow afternoons · Seven days together';
    await dialog.getByRole('textbox', { name: 'Activity title' }).fill(title);
    await dialog
      .getByRole('textbox', { name: 'Description', exact: true })
      .fill('A daily moment with our five companions. **Rewards arrive with your sign-in.**');
    const starts = dialog.getByLabel('Start date', { exact: true });
    const ends = dialog.getByLabel('End date', { exact: true });
    const firstDay = await starts.inputValue();
    const lastDay = await ends.inputValue();
    const extend = dialog.getByRole('button', { name: 'Extend to ' + lastDay });
    // Inserting the extension action must not collapse the controls needed to fix the dates.
    for (const automatic of [false, true]) {
      await ends.fill(firstDay);
      await expect(extend).toBeVisible();
      await expect(starts).toBeVisible();
      await expect(ends).toBeVisible();
      if (automatic) await extend.click();
      else await ends.fill(lastDay);
      await expect(extend).toHaveCount(0);
      await expect(starts).toBeVisible();
      await expect(starts).toHaveValue(firstDay);
      await expect(ends).toBeVisible();
      await expect(ends).toHaveValue(lastDay);
    }
    await dialog.getByRole('spinbutton', { name: 'Required days' }).fill('8');
    await dialog.getByRole('button', { name: 'Save activity' }).click();
    await expect(dialog).toContainText('the date range must cover the highest reward day');
    await expect(dialog.getByRole('textbox', { name: 'Activity title' })).toHaveValue(title);
    await dialog.getByRole('spinbutton', { name: 'Required days' }).fill('1');
    const originalSize = admin.page.viewportSize()!;
    await admin.page.setViewportSize({ width: 390, height: 844 });
    await dialog.getByRole('button', { name: 'Add milestone' }).click();
    const newTier = tiers.locator('.attendance-editor__tier').nth(1);
    const days = newTier.getByRole('spinbutton', { name: 'Required days' });
    await expect(days).toBeFocused();
    await days.fill('7');
    await newTier.getByRole('button', { name: 'Add reward' }).click();
    const items = newTier.locator('.reward-item');
    const added = items.nth(1).getByLabel('Quantity');
    await expect(added).toBeFocused();
    await expect(added).toBeInViewport({ ratio: 0.98 });
    expect(
      await added.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === el;
      }),
    ).toBe(true);
    await items.nth(1).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(items).toHaveCount(1);
    await expect(items.first()).toBeFocused();
    await admin.page.setViewportSize(originalSize);
    await dialog.getByRole('checkbox', { name: 'Day 7', exact: true }).check();
    await dialog.getByLabel('Image source').selectOption('collection');
    await dialog.getByLabel('Image', { exact: true }).selectOption('r');
    await dialog.getByLabel('Image fit').selectOption('contain');
    await screenshots(admin.page, dialog, 'attendance-editor');
    const created = admin.page.waitForResponse(
      (r) => r.url().endsWith('/admin/api/attendance') && r.request().method() === 'POST' && r.ok(),
    );
    await dialog.getByRole('button', { name: 'Save activity' }).click();
    const period = (await (await created).json()) as AttendancePeriod;
    expect(period.cover).toEqual({ kind: 'collection', value: 'r', fit: 'contain' });
    expect(period.tiers.filter((tier) => tier.featured).map((tier) => tier.days)).toEqual([7]);
    await expect(dialog).not.toBeVisible();
    const second = await admin.page.request.post(admin.origin + '/admin/api/attendance', {
      headers: { Origin: admin.origin, 'Idempotency-Key': randomUUID() },
      data: {
        title: 'A steady little streak',
        description: 'Missed days restart the streak. Earned rewards stay yours.',
        start_date: period.start_date,
        end_date: period.end_date,
        mode: 'consecutive',
        published: true,
        tiers: [
          { days: 1, rewards: [{ asset: 'game', quantity: '2' }] },
          { days: 3, rewards: [{ asset: 'general', quantity: '5' }] },
        ],
      },
    });
    expect(second.ok()).toBe(true);
    await user.page.goto(user.origin + '/activities');
    let first = user.page.getByRole('region', { name: title, exact: true });
    await expect(first.getByRole('button', { name: 'Not started' })).toBeDisabled();
    await expect(first.locator('.attendance-cover img')).toHaveAttribute(
      'src',
      '/assets/gacha/groups/r.webp',
    );
    await expect(first.locator('.attendance-milestone--featured')).toContainText('Day 7');
    await control(user.page, 'advance', { seconds: 86400 });
    let firstDate = '';
    let firstKey = '';
    for (let day = 1; day <= 7; day++) {
      if (day > 1) await control(user.page, 'advance', { seconds: 86400 });
      await user.page.reload();
      first = user.page.getByRole('region', { name: title, exact: true });
      const [raw] = await Promise.all([
        user.page.waitForResponse(
          (r) =>
            r.url().endsWith(`/api/attendance/${period.id}/sign-in`) &&
            r.request().method() === 'POST',
        ),
        first.getByRole('button', { name: 'Sign in today', exact: true }).click(),
      ]);
      expect(raw.ok()).toBe(true);
      const result = (await raw.json()) as SignInResult;
      expect(result.period.total_days).toBe(day);
      expect(result.awards.map((award) => award.days)).toEqual(day === 1 || day === 7 ? [day] : []);
      const complete = day === 7;
      expect(Boolean(result.period.rewards_complete)).toBe(complete);
      await expect(
        first.getByRole('button', { name: complete ? 'Period complete' : 'Signed in today' }),
      ).toBeDisabled();
      if (complete) {
        await expect(first).toContainText('You’ve collected every reward in this event!');
      }
      const other = user.page.getByRole('region', { name: 'A steady little streak', exact: true });
      await expect(other.getByRole('button', { name: 'Sign in today' })).toBeEnabled();
      if (day === 1 || day === 3) {
        const otherResponse = user.page.waitForResponse(
          (r) =>
            r.url().includes('/api/attendance/') &&
            r.url().endsWith('/sign-in') &&
            r.request().method() === 'POST',
        );
        await other.getByRole('button', { name: 'Sign in today' }).click();
        const otherResult = (await (await otherResponse).json()) as SignInResult;
        expect(otherResult.period.current_streak).toBe(1);
        expect(otherResult.awards.map((award) => award.days)).toEqual(day === 1 ? [1] : []);
      }
      if (day === 1) {
        firstDate = result.site_date;
        firstKey = raw.request().headers()['idempotency-key'];
      }
    }
    const replay = await user.page.request.post(
      user.origin + `/api/attendance/${period.id}/sign-in`,
      {
        headers: { Origin: user.origin, 'Idempotency-Key': firstKey },
        data: { site_date: firstDate },
      },
    );
    expect(replay.ok()).toBe(true);
    const replayed = (await replay.json()) as SignInResult;
    expect(replayed.site_date).toBe(firstDate);
    expect(replayed.period.total_days).toBe(7);
    expect(replayed.awards.map((award) => award.days)).toEqual([1]);
    const section = user.page.getByRole('region', { name: 'Sign-in activities', exact: true });
    await expect(section).toContainText('UTC+08:00');
    await expect(first.locator('.attendance-tier.is-awarded')).toHaveCount(2);
    await expect(first.getByRole('button', { name: /Claim/ })).toHaveCount(0);
    await screenshots(user.page, section, 'attendance-user');
    await admin.page.reload();
    await management
      .getByRole('region', { name: title, exact: true })
      .getByRole('button', { name: 'Edit activity' })
      .click();
    await expect(dialog.getByLabel('Start date')).toBeDisabled();
    await expect(dialog.getByRole('textbox', { name: 'Activity title' })).toBeEnabled();
    await dialog.getByRole('checkbox', { name: 'Day 1', exact: true }).check();
    const portrait = 'https://images.example.test/sign-in/portrait.webp';
    const portraitBody = readFileSync(resolve('public/assets/gacha/cards/a-chatgpt.webp'));
    for (const station of [admin.page, user.page]) {
      await station.route(portrait, (route) =>
        route.fulfill({
          contentType: 'image/webp',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: portraitBody,
        }),
      );
    }
    await dialog.getByLabel('Image source').selectOption('external');
    await dialog.getByLabel('HTTPS image address').fill(portrait);
    await dialog.getByLabel('Image fit').selectOption('contain');
    const preview = dialog.locator('.attendance-cover img');
    await preview.scrollIntoViewIfNeeded();
    await expect
      .poll(() => preview.evaluate((element: HTMLImageElement) => element.naturalHeight))
      .toBeGreaterThan(0);
    expect(
      await preview.evaluate(
        (element: HTMLImageElement) =>
          element.naturalHeight > element.naturalWidth &&
          getComputedStyle(element).objectFit === 'contain',
      ),
    ).toBe(true);
    const edited = admin.page.waitForResponse(
      (response) =>
        response.url().endsWith('/admin/api/attendance/' + period.id) &&
        response.request().method() === 'PUT',
    );
    await dialog.getByRole('button', { name: 'Save activity' }).click();
    expect((await edited).ok()).toBe(true);
    const [listing] = await Promise.all([
      user.page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          new URL(response.url()).pathname === '/api/attendance',
      ),
      user.page.reload(),
    ]);
    expect(listing.status()).toBe(200);
    await expect(first.locator('.attendance-milestone--featured.is-awarded')).toHaveCount(2);
    await expect(first.locator('.attendance-cover img')).toHaveAttribute('src', portrait);
    const cards = section.getByRole('region');
    await expect(cards).toHaveCount(2);
    await expect(
      cards.filter({ has: user.page.getByText('In progress', { exact: true }) }),
    ).toHaveCount(2);
    expect(admin.errors).toEqual([]);
    expect(user.errors).toEqual([]);
  } finally {
    await admin.context.close();
    await user.context.close();
  }
});
