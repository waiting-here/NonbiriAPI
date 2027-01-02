import { expect, test } from './test';
import { ADMIN_ORIGIN } from './ports';
import { collectConsoleViolations, mockJson, mockPublicConfig, mockRoleSession } from './support';

const base = '/admin/api/limited-activities/fat-fish';
const level = {
  id: 'ffl_first',
  title: 'First level',
  description: 'Fixture',
  revision: '1',
  created_at: 1,
  updated_at: 1,
};
const period = {
  id: 'ffp_first',
  title: 'Autumn period',
  description: 'Fixture',
  state: 'draft',
  visible: false,
  paused: false,
  past_public: false,
  starts_at: 1_917_000_000,
  ends_at: 1_919_000_000,
  revision: '1',
  leaderboard_final: false,
  nodes: [
    {
      id: 'ffn_first',
      period_id: 'ffp_first',
      title: 'First node',
      description: '',
      map_x: 200,
      map_y: 200,
      order: 0,
      revision: '1',
      version_id: 'ffv_first',
      hidden: false,
      amounts: {
        unlock_cost: '0',
        ticket_price: '0',
        first_clear_reward: '0',
        star_rewards: ['0', '0', '0'],
      },
    },
  ],
};

test('admin level and period editors remain usable at desktop and mobile widths', async ({
  page,
}) => {
  const consoleGuard = collectConsoleViolations(page);
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: `${base}/levels?page=1`,
    body: { items: [level], page: 1, page_size: 20, has_more: false },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: base,
    body: {
      key: 'fat-fish',
      name: 'Fat Fish',
      cover_key: 'fat-fish',
      revision: '1',
      visible: true,
      paused: false,
      starts_at: period.starts_at,
      ends_at: period.ends_at,
      status: 'scheduled',
      module_config: {},
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: `${base}/periods?page=1`,
    body: { items: [period], page: 1, page_size: 20, has_more: false },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: `${base}/periods/${period.id}`,
    body: period,
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: `${base}/periods/${period.id}/validate`,
    body: {
      publishable: false,
      reachable: ['ffn_first'],
      unreachable: [],
      missing_playtests: ['ffv_first'],
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/examples/fatfish/manifest.json',
    body: {
      format: 'nonbiri-fatfish-examples',
      version: 1,
      license: 'AGPL-3.0',
      source: 'Fixtures',
      examples: Array.from({ length: 8 }, (_, index) => ({
        id: `example_${index}`,
        title: `Example ${index + 1}`,
        url: `/examples/fatfish/0${index + 1}-example.fatfish.json`,
        content_hash: 'a'.repeat(64),
      })),
    },
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: base + '/playtests/current',
    body: null,
  });
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: base + '/periods/ffp_first/layout',
    body: { revision: '0', nodes: [{ node_id: 'ffn_first', map_x: 200, map_y: 200 }] },
  });
  await page.goto(`${ADMIN_ORIGIN}/limited-activities/fat-fish`);
  await expect(page.getByRole('heading', { name: 'Level directory' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Fish' })).toBeVisible();
  await expect(page.getByLabel('Level canvas')).toBeVisible();
  const original = page.viewportSize();
  for (const [width, font] of [
    [1280, 16],
    [320, 32],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(async (size) => {
      document.documentElement.style.fontSize = size + 'px';
      await document.fonts.ready;
    }, font);
    await page.emulateMedia({ forcedColors: 'active' });
    const snap = page.locator('.ff-tools-toggles .nb-toggle').first();
    const toggle = snap.getByRole('switch');
    const marked = () =>
      snap.evaluate((node) => getComputedStyle(node, '::after').borderTopStyle === 'solid');
    const before = await toggle.isChecked();
    expect(await marked()).toBe(before);
    await toggle.press('Space');
    await expect(toggle).toBeChecked({ checked: !before });
    expect(await marked()).toBe(!before);
    await toggle.press('Space');
    await expect(toggle).toBeChecked({ checked: before });
    await page.emulateMedia({ forcedColors: 'none' });
    const fields = page.locator('.ff-rules .nb-field__label,.ff-targets .nb-field__label');
    await expect(fields).toHaveCount(5);
    const split = await fields.evaluateAll((labels) =>
      labels.flatMap((label) => {
        const parts: string[] = [];
        const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (const word of (node.textContent ?? '').matchAll(/[a-z]+/gi)) {
            const range = document.createRange();
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            if (range.getClientRects().length > 1) parts.push(word[0]);
          }
        }
        return parts;
      }),
    );
    expect(split).toEqual([]);
  }
  await page.evaluate(() => {
    document.documentElement.style.removeProperty('font-size');
  });
  if (original) await page.setViewportSize(original);
  const pieces = page.getByRole('button', { name: 'All 12 pieces' });
  await expect(pieces).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Add Hazard' })).toBeVisible();
  await pieces.click();
  const tray = page.locator('.ff-tile-tray');
  await expect(tray.getByRole('button')).toHaveCount(12);
  expect(await tray.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Show less' }).click();
  await expect(pieces).toHaveAttribute('aria-expanded', 'false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByLabel('Title').fill('Unsaved example');
  expect(
    await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  ).toBe(true);
  await page.getByRole('tab', { name: 'Periods and nodes' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stay here' }).click();
  await expect(page.getByRole('heading', { name: 'Level directory' })).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('Unsaved example');
  await page.getByRole('tab', { name: 'Periods and nodes' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Leave page' }).click();
  await expect(page.getByRole('heading', { name: 'Period directory' })).toBeVisible();
  await page.getByRole('button', { name: /Autumn period · draft/ }).click();
  await expect(page.getByRole('button', { name: /First node/ })).toBeVisible();
  await page.getByRole('button', { name: 'Preview publishing checks' }).click();
  await expect(page.getByText(/Missing one-star playtest.*First node/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByLabel('Draggable node layout')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  consoleGuard.assertNone();
});

test('anonymous visitors cannot load the administrator editor data', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  const requests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith(base)) requests.push(request.url());
  });
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'anonymous');
  await page.goto(`${ADMIN_ORIGIN}/limited-activities/fat-fish`);
  await expect(page.getByRole('heading', { name: 'Admin sign-in', exact: true })).toBeVisible();
  expect(requests).toEqual([]);
});
