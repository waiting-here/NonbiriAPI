import { resolve } from 'node:path';
import { expect, test, type Page } from './test';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { ADMIN_ORIGIN } from './ports';
import { artworkCatalog } from '../../src/shared/artwork/catalog';
import type { AdminInput, Configuration, Pool } from '../../src/user/activities/gacha/types';

const srCards = ['h-chatgpt', 'h-claude', 'h-glm', 'h-deepseek', 'h-gemini'];
const ssrCards = ['i-chatgpt', 'i-claude', 'i-glm', 'i-deepseek', 'i-gemini'];
const rules: Configuration['rules'] = {
  weights: [5500, 3500, 900, 100],
  sr_pity: 10,
  ssr_pity: 60,
  sr_featured: 5000,
  ssr_featured: 5000,
  sr_guarantee: true,
  ssr_guarantee: true,
};

async function setup(page: Page, theme = 'light', includeRated = false) {
  await page.addInitScript((theme) => {
    localStorage.setItem('nb.lang', 'zh');
    localStorage.setItem('nb.theme', theme);
    document.addEventListener(
      'submit',
      () => {
        const root = document.documentElement;
        root.dataset.gachaSubmits = String(Number(root.dataset.gachaSubmits ?? 0) + 1);
      },
      true,
    );
  }, theme);
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  const pool: Pool = {
    id: 'gp_summer',
    name: '夏夜花火',
    kind: 'limited',
    cover: 'i',
    group: '',
    rules,
    featured: [...srCards, ...ssrCards],
    starts_at: null,
    ends_at: null,
    paused: false,
    published: false,
    revision: 0,
    rates: [0.55, 0.35, 0.09, 0.01],
  };
  const configuration: Configuration = {
    entry_enabled: true,
    rules,
    shop: {
      permanent_price: '10000',
      limited_price: '10000',
      n_ticket: 20,
      r_ticket: 10,
      sr_ticket: 5,
      ssr_tickets: 1,
      permanent_cap: 20,
      limited_cap: 10,
      sr_card: 10,
      ssr_card: 3,
      sp_card: 9,
      chibi_n: 30,
      chibi_r: 15,
      revision: 1,
    },
    pools: [],
    presets: [{ id: 'gt_summer', name: '夏日配置', revision: 1, pool }],
    revision: 1,
    server_time: 1_800_000_000,
    time_zone: 'UTC',
  };
  if (includeRated)
    configuration.presets.push({
      id: 'after-midnight',
      revision: 1,
      name: '守岁以后',
      pool: {
        ...pool,
        id: '',
        name: '守岁以后',
        name_en: 'After Midnight',
        cover: 'ab',
        featured: ['ab-claude'],
        rules: { ...rules, ssr_featured: 1500, ssr_guarantee_misses: 2 },
      },
    });
  const writes: AdminInput[] = [];
  await page.route('**/admin/api/gacha', async (route) => {
    if (route.request().method() === 'POST') {
      const write = route.request().postDataJSON() as AdminInput;
      writes.push(write);
      if (write.kind === 'settings') {
        Object.assign(configuration, {
          rules: write.rules,
          shop: write.shop,
          entry_enabled: write.entry_enabled,
          revision: configuration.revision + 1,
        });
      }
    }
    await route.fulfill({ json: configuration });
  });
  await page.goto(ADMIN_ORIGIN + '/activities/gacha');
  await page.getByRole('tab', { name: '配置模板', exact: true }).click();
  return writes;
}

async function expectNoSubmit(page: Page) {
  expect(await page.locator('html').getAttribute('data-gacha-submits')).toBeNull();
}

async function capture(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({ path: resolve(process.env.NONBIRI_VISUAL_DIR, name + '.png') });
}

test('template search keeps a rated roster while its cover is switched off', async ({ page }) => {
  const requested = new Set<string>();
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (artworkCatalog.assetRating(path) === 'r18') requested.add(path);
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = await setup(page, 'dark', true);
  const search = page.getByRole('searchbox', { name: '搜索模板、卡牌或角色' });
  const rows = page.locator('.gacha-admin-presets article');
  await search.fill('CLAUDE');
  await expect(rows).toHaveCount(2);
  await search.fill('Claude 不存在');
  await expect(page.getByText('没有匹配的模板。')).toBeVisible();
  await search.fill('羊年 Claude R-18');
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('heading', { name: '守岁以后' })).toBeVisible();
  await search.fill('2027 general');
  await expect(rows).toHaveCount(0);
  await search.fill('Claude Midnight');
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('heading', { name: '守岁以后' })).toBeVisible();
  await expect(rows.getByText('SP · Claude')).toBeVisible();
  await expect(rows.locator('img')).toHaveCount(0);
  await capture(page, 'gacha-template-rated-dark-390');
  await rows.getByRole('button', { name: '读取并微调' }).click();
  const dialog = page.getByRole('dialog', { name: '限定奖池', exact: true });
  await expect(dialog.getByText(/此封面暂不可用/)).toBeVisible();
  const save = dialog.getByRole('button', { name: '保存草稿', exact: true });
  await expect(save).toBeDisabled();
  const saveAs = dialog.getByRole('button', { name: '另存为配置模板', exact: true });
  await expect(saveAs).toBeDisabled();
  const name = dialog.getByLabel('奖池名称', { exact: true });
  await name.fill('守岁以后第二期');
  const cards = dialog.getByRole('searchbox', { name: '搜索卡牌或主题' });
  await cards.fill('羊年 全年龄 Claude');
  await expect(dialog.locator('.gacha-admin-singles label')).toHaveCount(1);
  await expect(dialog.locator('.gacha-admin-singles label')).toContainText('窗花成双');
  await cards.press('Enter');
  await expect(dialog.locator('.gacha-admin-roster input:checked')).toHaveCount(0);
  await cards.fill('2027 R18 Claude');
  const single = dialog.locator('.gacha-admin-singles label');
  await single.scrollIntoViewIfNeeded();
  const preview = await single.getByRole('img').boundingBox();
  expect(preview!.width).toBeLessThan((await single.boundingBox())!.width / 3);
  await capture(page, 'gacha-single-390');
  await expect(dialog.locator('.gacha-admin-roster input:checked')).toHaveCount(1);
  await expect(name).toHaveValue('守岁以后第二期');
  await expectNoSubmit(page);
  await dialog.getByRole('button', { name: '去选封面' }).click();
  await expect(dialog.getByRole('heading', { name: '内置封面' })).toBeFocused();
  await dialog.getByRole('button', { name: '真·抽卡模拟器', exact: true }).click();
  await expect(saveAs).toBeEnabled();
  await save.click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    kind: 'pool',
    pool: {
      name: '守岁以后第二期',
      cover: 'entry',
      featured: ['ab-claude'],
      rules: { ssr_featured: 1500, ssr_guarantee_misses: 2 },
    },
  });
  await expect(search).toHaveValue('Claude Midnight');
  await page.setViewportSize({ width: 1440, height: 900 });
  await search.clear();
  await expect(rows).toHaveCount(2);
  await capture(page, 'gacha-template-search-dark-1440');
  expect([...requested]).toEqual([]);
  await mockPublicConfig(page, 'admin', { artwork_r18_disabled: false });
  await page.reload();
  await search.fill('守岁以后');
  await expect(rows.locator('img')).toHaveAttribute('src', '/assets/gacha/covers/ab.webp');
  await expect.poll(() => requested.has('/assets/gacha/covers/ab.webp')).toBe(true);
});

for (const theme of ['light', 'dark'] as const)
  for (const width of [1440, 390]) {
    test(`gacha selections wait for explicit save ${theme} ${width}`, async ({ page }) => {
      const guard = collectConsoleViolations(page);
      await page.setViewportSize({ width, height: 900 });
      const writes = await setup(page, theme);
      await page.getByRole('button', { name: '读取并微调', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '限定奖池', exact: true });
      await dialog.getByLabel('奖池名称', { exact: true }).fill('夏夜微调');
      await dialog.getByRole('button', { name: '真·抽卡模拟器', exact: true }).click();
      const sr = dialog
        .locator('.gacha-admin-roster')
        .filter({ has: page.getByRole('heading', { name: '万象化身 · SR', exact: true }) });
      const ssr = dialog
        .locator('.gacha-admin-roster')
        .filter({ has: page.getByRole('heading', { name: '夏夜花火 · SSR', exact: true }) });
      const toggle = sr.getByRole('button', { name: '全选／取消本组', exact: true });
      await expect(sr.getByRole('checkbox', { checked: true })).toHaveCount(5);
      await toggle.click();
      await expectNoSubmit(page);
      await expect(sr.getByRole('checkbox', { checked: true })).toHaveCount(0);
      await expect(ssr.getByRole('checkbox', { checked: true })).toHaveCount(5);
      await toggle.click();
      await expect(sr.getByRole('checkbox', { checked: true })).toHaveCount(5);
      await toggle.press('Enter');
      await expect(sr.getByRole('checkbox', { checked: true })).toHaveCount(0);
      await expectNoSubmit(page);
      expect(writes).toEqual([]);
      await sr.scrollIntoViewIfNeeded();
      await capture(page, `gacha-selection-${theme}-${width}`);
      const save = dialog.getByRole('button', { name: '保存草稿', exact: true });
      await save.scrollIntoViewIfNeeded();
      await capture(page, `gacha-save-${theme}-${width}`);
      await save.click();
      await expect(dialog).toBeHidden();
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({
        kind: 'pool',
        expected_revision: 0,
        pool: { name: '夏夜微调', cover: 'entry', published: false, featured: ssrCards },
      });
      await expect(page.locator('html')).toHaveAttribute('data-gacha-submits', '1');

      await page.getByRole('button', { name: '编辑模板', exact: true }).click();
      const template = page.getByRole('dialog', { name: '编辑配置模板', exact: true });
      await template
        .locator('.gacha-admin-roster')
        .filter({ has: page.getByRole('heading', { name: '万象化身 · SR', exact: true }) })
        .getByRole('button', { name: '全选／取消本组', exact: true })
        .click();
      await expect(page.locator('html')).toHaveAttribute('data-gacha-submits', '1');
      expect(writes).toHaveLength(1);
      await template.getByRole('button', { name: '保存模板', exact: true }).click();
      await expect(template).toBeHidden();
      expect(writes).toHaveLength(2);
      expect(writes[1]).toMatchObject({
        kind: 'preset',
        expected_revision: 1,
        preset: { id: 'gt_summer', pool: { featured: ssrCards } },
      });
      await expect(page.locator('html')).toHaveAttribute('data-gacha-submits', '2');
      guard.assertNone();
    });
  }

test('gacha settings submit exact percentage digits and retain empty numeric drafts', async ({
  page,
}) => {
  const writes = await setup(page);
  const settings = page.getByRole('tab', { name: '规则与商店', exact: true });
  await settings.click();
  const nRate = page.getByLabel('N 基础概率（%）', { exact: true });
  await nRate.fill('');
  await nRate.pressSequentially('0.05');
  await page.getByLabel('R 基础概率（%）', { exact: true }).fill('89.95');
  const cap = page.getByLabel('每月常驻券合计上限', { exact: true });
  const save = page.getByRole('button', { name: '保存规则与商店设置', exact: true });
  await cap.fill('');
  await expect(cap).toHaveValue('');
  await expect(save).toBeDisabled();
  await cap.fill('0');
  await save.click();
  await expect.poll(() => writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    kind: 'settings',
    expected_revision: 1,
    rules: { weights: [5, 8995, 900, 100] },
    shop: { permanent_cap: 0 },
  });
  await page.getByRole('tab', { name: '配置模板', exact: true }).click();
  await settings.click();
  await expect(nRate).toHaveValue('0.05');
  await expect(cap).toHaveValue('0');
});

test('saving a gacha template does not also submit a pool', async ({ page }) => {
  const guard = collectConsoleViolations(page);
  const writes = await setup(page);
  await page.getByRole('button', { name: '读取并微调', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '限定奖池', exact: true });
  await dialog.getByLabel('奖池名称', { exact: true }).fill('新模板');
  await dialog.getByRole('button', { name: '另存为配置模板', exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('奖池名称', { exact: true })).toHaveValue('新模板');
  await expectNoSubmit(page);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    kind: 'preset',
    expected_revision: 0,
    preset: { name: '新模板', pool: { name: '新模板', featured: [...srCards, ...ssrCards] } },
  });
  await expect(dialog.getByText('模板已保存，奖池未改动。')).toBeVisible();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('放弃本次编辑？')).toHaveCount(0);
  guard.assertNone();
});
