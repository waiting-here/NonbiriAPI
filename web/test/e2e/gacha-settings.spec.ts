import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from './test';
import {
  expectControlsInFrame,
  expectReadableNumbers,
  expectWholeWords,
  setControlChecked,
  withEnlargedView,
} from '../controls';
import {
  assertReadableSelection,
  collectConsoleViolations,
  mockPublicConfig,
  mockRoleSession,
} from './support';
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

async function setup(
  page: Page,
  theme = 'light',
  includeRated = false,
  prepare?: (config: Configuration, pool: Pool) => void,
  language = 'zh',
) {
  await page.addInitScript(
    ({ theme, language }) => {
      localStorage.setItem('nb.lang', language);
      localStorage.setItem('nb.theme', theme);
      document.addEventListener(
        'submit',
        () => {
          const root = document.documentElement;
          root.dataset.gachaSubmits = String(Number(root.dataset.gachaSubmits ?? 0) + 1);
        },
        true,
      );
    },
    { theme, language },
  );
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
  prepare?.(configuration, pool);
  const writes: AdminInput[] = [];
  await page.route('**/admin/api/gacha', async (route) => {
    if (route.request().method() === 'POST') {
      const write = route.request().postDataJSON() as AdminInput;
      writes.push(write);
      if (write.kind === 'settings') {
        Object.assign(configuration, {
          rules: write.rules,
          shop: { ...write.shop, revision: configuration.revision + 1 },
          entry_enabled: write.entry_enabled,
          revision: configuration.revision + 1,
        });
      } else if (write.kind === 'pool') {
        const saved = { ...write.pool, revision: write.expected_revision + 1 };
        configuration.pools = [
          ...configuration.pools.filter((item) => item.id !== saved.id),
          saved,
        ];
      }
    }
    await route.fulfill({ json: configuration });
  });
  await page.goto(ADMIN_ORIGIN + '/activities/gacha');
  await page
    .getByRole('tab', { name: language === 'zh' ? '配置模板' : 'Templates', exact: true })
    .click();
  return writes;
}

async function checkChangeList(changes: Locator) {
  const page = changes.page();
  await expect(changes).toBeVisible();
  const values = await changes.textContent();
  for (const width of [640, 320]) {
    await withEnlargedView(page, width, 'both', async () => {
      await expectControlsInFrame(changes.locator('dt,dd,dd > *'), '.gacha-admin-changes');
      await expectWholeWords(
        changes,
        'Activity|entry|Visible|Hidden|活动|入口|显示|隐藏|Paused|Ends|Yes',
      );
      await expect(changes).toHaveText(values!);
    });
  }
}

for (const language of ['zh', 'en'] as const) {
  test(`pool controls and the activity entry fit the panel in ${language}`, async ({ page }) => {
    const zh = language === 'zh';
    const writes = await setup(
      page,
      'light',
      false,
      (config) => {
        config.entry_enabled = zh;
      },
      language,
    );
    const pools = page.getByRole('tab', { name: zh ? '限定奖池' : 'Limited pools', exact: true });
    await pools.click();
    const entry = page.getByRole('button', {
      name: zh ? '活动入口已显示 · 调整' : 'Entry hidden · Change',
    });
    const actions = page.locator('.gacha-admin-page .nb-panel__head .gacha-admin-actions > button');
    await expect(actions).toHaveCount(2);
    for (const mode of ['page', 'text', 'both'] as const) {
      await withEnlargedView(page, mode === 'page' ? 390 : 320, mode, async () => {
        await expectControlsInFrame(entry, '.nb-panel__body');
        await expectControlsInFrame(actions, '.nb-panel__head');
        await expectWholeWords(entry, '[A-Za-z]{3,}|活动|入口|调整');
        await expectWholeWords(actions, '[A-Za-z]{3,}|配置|模板|新建|奖池');
      });
    }
    await entry.click();
    await expect(
      page.getByRole('tab', { name: zh ? '规则与商店' : 'Rules and shop', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    const toggle = page.getByLabel(
      zh ? '在用户站活动页显示入口' : 'Show the entry on the user activity page',
    );
    await setControlChecked(toggle, !zh);
    const changes = page.locator('.gacha-admin-settings .gacha-admin-changes');
    await expect(changes.locator('dd > span').first()).toContainText(zh ? '显示' : 'Hidden');
    await expect(changes.locator('strong')).toContainText(zh ? '隐藏' : 'Visible');
    await checkChangeList(changes);
    await setControlChecked(toggle, zh);
    await expect(changes).toHaveCount(0);
    await pools.click();
    await expect(entry).toBeVisible();
    await actions.first().click();
    await expect(
      page.getByRole('tab', { name: zh ? '配置模板' : 'Templates', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    await page
      .getByRole('button', { name: zh ? '编辑模板' : 'Edit template', exact: true })
      .click();
    const template = page.getByRole('dialog', {
      name: zh ? '编辑模板' : 'Edit template',
      exact: true,
    });
    await withEnlargedView(page, 320, 'both', async () => {
      await expectWholeWords(
        template.locator('h2, h3[data-anchor="basics"], .gacha-admin-rates'),
        '[A-Za-z]{3,}|编辑|模板|奖池|[0-9]+[.][0-9]+%',
      );
      const names = template.locator('section').first().locator('input[required]');
      await expect(names).toHaveCount(2);
      for (const name of await names.all()) {
        await expect
          .poll(() => name.evaluate((n) => n.scrollWidth - n.clientWidth))
          .toBeLessThanOrEqual(1);
      }
    });
    expect(writes).toHaveLength(0);
  });
}

async function expectNoSubmit(page: Page) {
  expect(await page.locator('html').getAttribute('data-gacha-submits')).toBeNull();
}

async function capture(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.NONBIRI_VISUAL_DIR) {
    await page.screenshot({
      path: resolve(process.env.NONBIRI_VISUAL_DIR, name + '.png'),
      animations: 'disabled',
    });
  }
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
      if (process.env.NONBIRI_VISUAL_DIR)
        await expect
          .poll(() =>
            sr
              .locator('img')
              .evaluateAll(
                (images) =>
                  images.filter(
                    (image) => image instanceof HTMLImageElement && image.naturalWidth > 0,
                  ).length,
              ),
          )
          .toBe(5);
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
      const template = page.getByRole('dialog', { name: '编辑模板', exact: true });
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
  const price = page.getByLabel('常驻券单价', { exact: true });
  await withEnlargedView(page, 320, 'text', async () => {
    const reading = price.locator('../..').locator('.nb-number-groups');
    await price.fill('8999999999999.999');
    await expect(reading).toHaveText('8,999,999,999,999.999');
    await price.blur();
    await expect(price).toHaveValue('8,999,999,999,999.999');
    await expect(reading).toHaveText('8,999,999,999,999.999');
    await price.focus();
    await expect(price).toHaveValue('8999999999999.999');
    await price.fill('10000');
    await expect(reading).toHaveCount(0);
  });
  await price.fill('10000.00');
  await expect(price).toHaveValue('10000.00');
  await expect(page.getByRole('button', { name: '保存规则与商店设置', exact: true })).toHaveCount(
    0,
  );
  await price.pressSequentially('1');
  await expect(price).toHaveValue('10000.001');
  // The save bar appears after the first real edit. It must not cover the input.
  await expect
    .poll(() =>
      price.evaluate((input) => {
        const rect = input.getBoundingClientRect();
        return document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 2) === input;
      }),
    )
    .toBe(true);
  await price.blur();
  await expect(price).toHaveValue('10,000.001');
  await capture(page, 'gacha-ticket-price');
  const nRate = page.getByLabel('N 基础概率（%）', { exact: true });
  await nRate.fill('');
  await nRate.pressSequentially('0.05');
  await page.getByLabel('R 基础概率（%）', { exact: true }).fill('89.95');
  const cap = page.getByLabel('每月常驻券合计上限', { exact: true });
  const save = page.getByRole('button', { name: '保存规则与商店设置', exact: true });
  await cap.fill('');
  await expect(cap).toHaveValue('');
  await expect(save).toBeDisabled();
  await cap.fill('9007199254740992');
  await expect(page.getByText('最多 9,007,199,254,740,991。')).toBeVisible();
  await cap.fill('0');
  await withEnlargedView(page, 390, 'text', async () => {
    const bar = page.locator('.nb-savebar');
    for (const action of [bar.getByRole('button').first(), save]) {
      await page.setViewportSize({ width: 390, height: 800 });
      await expect(bar).toHaveAttribute('data-inline', '');
      await action.focus();
      await expect(action).toBeInViewport({ ratio: 1 });
      // The bar is already in document flow. A shorter viewport must still
      // reveal the focused action without a click or another press of Tab.
      await page.setViewportSize({ width: 390, height: 360 });
      await expect(bar).toHaveAttribute('data-inline', '');
      await expect(action).toBeFocused();
      await expect(action).toBeInViewport({ ratio: 1 });
      await expect
        .poll(() =>
          action.evaluate((button) => {
            const box = button.getBoundingClientRect();
            return [box.top + 2, box.bottom - 2].every((y) =>
              button.contains(document.elementFromPoint(box.left + box.width / 2, y)),
            );
          }),
        )
        .toBe(true);
    }
    expect(writes).toHaveLength(0);
  });
  await save.click();
  await expect.poll(() => writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    kind: 'settings',
    expected_revision: 1,
    rules: { weights: [5, 8995, 900, 100] },
    shop: { permanent_cap: 0, permanent_price: '10000.001' },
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

test('review a future period at site midnight and find it again without losing template filters', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = await setup(page);
  const search = page.getByRole('searchbox', { name: '搜索模板、卡牌或角色' });
  await search.fill('Claude');
  await page.getByRole('button', { name: '读取并微调' }).click();
  const editor = page.getByRole('dialog', { name: '限定奖池' });
  await editor.getByLabel('奖池名称', { exact: true }).fill('明日夏花');
  await editor.getByRole('button', { name: '明天零点开始' }).click();
  await editor.getByRole('button', { name: '7 天', exact: true }).click();
  await editor.getByText('发布奖池，按配置时间开放', { exact: true }).click();
  await capture(page, 'gacha-start-tomorrow-mobile');
  await editor.getByRole('button', { name: '核对后保存' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('明日夏花');
  expect(writes).toHaveLength(0);
  await capture(page, 'gacha-confirm-mobile');
  await confirm.getByRole('button', { name: '保存并按计划开放' }).click();
  await expect(editor).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    kind: 'pool',
    pool: {
      name: '明日夏花',
      published: true,
      paused: false,
      starts_at: Date.parse('2027-01-16T00:00:00+08:00') / 1000,
      ends_at: Date.parse('2027-01-23T00:00:00+08:00') / 1000,
    },
  });
  await expect(search).toHaveValue('Claude');
  await page.getByRole('button', { name: '查看该奖池' }).click();
  const row = page.locator('.gacha-admin-pools article');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('明日夏花');
  await expect(row).toContainText('即将开放');
  await expect(row).toBeFocused();
  await capture(page, 'gacha-scheduled-mobile');
  await page.getByRole('button', { name: /已结束/ }).click();
  await expect(page.getByText('没有匹配的奖池。')).toBeVisible();
  await page.getByRole('button', { name: '清空筛选' }).click();
  await expect(row).toHaveCount(1);
});

test('retry an uncertain draft save with the same identity and payload from the editor', async ({
  page,
}) => {
  const writes = await setup(page, 'dark');
  const attempts: { key: string; body: unknown }[] = [];
  await page.route('**/admin/api/gacha', async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      attempts.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      if (attempts.length === 1) {
        await route.fulfill({
          status: 504,
          json: { error: { code: 'gateway_timeout', message: 'Operation result unknown' } },
        });
        return;
      }
    }
    await route.fallback();
  });
  await page.getByRole('button', { name: '读取并微调' }).click();
  const editor = page.getByRole('dialog', { name: '限定奖池' });
  await editor.getByRole('button', { name: '保存草稿' }).click();
  const retry = editor.getByRole('button', { name: '重试保存' });
  await expect(retry).toBeEnabled();
  await expect(editor.getByLabel('奖池名称', { exact: true })).toBeDisabled();
  await capture(page, 'gacha-retry-dark');
  await retry.click();
  await expect(editor).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(attempts).toHaveLength(2);
  expect(attempts[0].key).toHaveLength(22);
  expect(attempts[0]).toEqual(attempts[1]);
});

test('an opened pool locks the roster and allows a pause with an extension, but no backdating', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const writes = await setup(
    page,
    'dark',
    false,
    (config, pool) => {
      config.pools = [
        {
          ...pool,
          name: 'Firework nights',
          published: true,
          starts_at: config.server_time - 60,
          ends_at: config.server_time + 3617,
          revision: 3,
        },
      ];
    },
    'en',
  );
  await page.getByRole('tab', { name: 'Limited pools', exact: true }).click();
  const row = page.locator('.gacha-admin-pools article');
  await expect(row).toContainText('Firework nights');
  await row.getByText('Cards and pity').click();
  await expect(row.locator('details li')).toHaveCount(10);
  await capture(page, 'gacha-list-en-dark');
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Limited pool' });
  await expect(dialog.getByLabel('Starts at', { exact: true })).toBeDisabled();
  await expect(dialog.locator('.gacha-admin-roster input').first()).toBeDisabled();
  await expect(dialog.getByLabel('N base rate (%)', { exact: true })).toBeDisabled();
  await dialog.getByLabel('Ends at', { exact: true }).fill('2027-01-15T16:50:00');
  await expect(dialog.getByText('An opened pool can only be extended.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Review and save' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Restore schedule' }).click();
  await dialog.getByRole('button', { name: '7 days', exact: true }).click();
  await dialog.getByText('Pause drawing and limited exchanges', { exact: true }).click();
  await capture(page, 'gacha-locked-dark');
  await checkChangeList(dialog.locator('.gacha-admin-changes'));
  await dialog.getByRole('button', { name: 'Review and save' }).click();
  const confirmation = page.getByRole('alertdialog');
  await checkChangeList(confirmation.locator('.gacha-admin-changes'));
  await confirmation.getByRole('button', { name: 'Save and pause' }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    kind: 'pool',
    expected_revision: 3,
    pool: {
      published: true,
      paused: true,
      starts_at: 1799999940,
      ends_at: 1800003617 + 604800,
      featured: [...srCards, ...ssrCards],
      rules,
    },
  });
  await expect(row).toContainText('Paused');
});

test('server revision changes retain only edited shop values and a confirmed save clears dirty state', async ({
  page,
}) => {
  let latest: Configuration;
  const writes = await setup(
    page,
    'light',
    false,
    (config) => {
      latest = config;
    },
    'en',
  );
  await page.getByRole('tab', { name: 'Rules and shop', exact: true }).click();
  const limit = page.getByLabel('Monthly standard ticket limit', { exact: true });
  const save = page.getByRole('button', { name: 'Save rules and shop settings', exact: true });
  let conflict = true;
  await page.route('**/admin/api/gacha', async (route) => {
    if (route.request().method() === 'POST' && conflict) {
      conflict = false;
      latest.revision++;
      latest.shop = { ...latest.shop, revision: latest.revision, chibi_r: 21 };
      await route.fulfill({
        status: 409,
        json: { error: { code: 'conflict', message: 'Configuration has changed' } },
      });
      return;
    }
    await route.fallback();
  });
  await limit.fill('0');
  await save.click();
  await page.getByRole('button', { name: 'Keep edits and review' }).click();
  await expect(limit).toHaveValue('0');
  await expect(page.getByLabel('R shards per chibi card')).toHaveValue('21');
  await capture(page, 'gacha-settings-conflict-merged');
  await save.click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await expect(save).toHaveCount(0);
  await expect(page.getByText('Keep edits and review')).toHaveCount(0);
  expect(writes).toEqual([
    expect.objectContaining({
      kind: 'settings',
      expected_revision: 2,
      shop: expect.objectContaining({ revision: 2, chibi_r: 21, permanent_cap: 0 }),
    }),
  ]);
});

test('narrow pool schedule previews keep dates and clocks whole without changing the draft', async ({
  page,
}) => {
  const writes = await setup(page, 'light', false, undefined, 'en');
  await page.getByRole('button', { name: 'Load and adjust', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Limited pool', exact: true });
  await dialog.getByRole('button', { name: 'Start tomorrow at midnight' }).click();
  const dates = dialog.locator('.nb-date-control');
  const values = ['2027-01-16 00:00:00', '2027-02-15 00:00:00'];
  await withEnlargedView(page, 320, 'both', async () => {
    const previews = dates.locator('time');
    await expect(previews).toHaveText(values);
    await expectControlsInFrame(previews, '.nb-date-control');
    await expectWholeWords(previews, '[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{2}:[0-9]{2}:[0-9]{2}');
    const end = dates.last().locator('input');
    await end.focus();
    await expect(end).toBeFocused();
    await end.blur();
    await expect(previews).toHaveText(values);
  });
  expect(writes).toHaveLength(0);
});

test('enlarged pool navigation reaches the visible section and leaves the draft unsaved', async ({
  page,
}) => {
  const writes = await setup(page, 'light', false, undefined, 'en');
  await page.getByRole('button', { name: 'Load and adjust', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Limited pool', exact: true });
  const nav = dialog.getByRole('navigation', { name: 'Jump to a section' });
  const jump = nav.getByRole('combobox', { name: 'Jump to a section' });
  for (const width of [1024, 640, 320]) {
    const compact = width < 1024;
    await withEnlargedView(page, width, compact ? 'both' : 'page', async () => {
      await expectControlsInFrame(
        dialog.locator(
          '.gacha-admin-nav, .gacha-admin-editor, .gacha-admin-scroll, .gacha-admin-footer',
        ),
        '.gacha-admin-dialog',
      );
      await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeInViewport();
      if (compact) await assertReadableSelection(jump);
      for (const [key, label] of [
        ['cover', 'Cover'],
        ['cards', 'Cards 10'],
        ['rules', 'Rates'],
        ['review', 'Review'],
      ]) {
        if (compact) await jump.selectOption(key);
        else await nav.getByRole('button', { name: label, exact: true }).click();
        const heading = dialog.locator(`h3[data-anchor="${key}"]`);
        await expect(heading).toBeFocused();
        await expect(heading).toBeInViewport({ ratio: 0.9 });
        await expect(nav).toBeInViewport({ ratio: 1 });
      }
      if (compact) {
        await jump.selectOption('actions');
        await expect(dialog.locator('.gacha-admin-footer')).toBeFocused();
      }
      await expect(
        dialog.getByRole('button', { name: 'Save draft', exact: true }),
      ).toBeInViewport();
      await expectWholeWords(
        dialog.locator('.gacha-admin-roster .gacha-admin-choice, h3, .gacha-admin-footer button'),
      );
    });
  }
  expect(writes).toHaveLength(0);
});

test('narrow English editor keeps filtered selections and corrects a rate total before saving', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const writes = await setup(page, 'light', false, undefined, 'en');
  await assertReadableSelection(page.getByRole('combobox', { name: 'Artwork rating' }).first());
  await page.getByRole('button', { name: 'Load and adjust', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Limited pool', exact: true });
  const navigation = dialog.getByRole('navigation', { name: 'Jump to a section' });
  await navigation.getByRole('button', { name: 'Cover', exact: true }).click();
  await expect(navigation).toBeInViewport({ ratio: 1 });
  await capture(page, 'gacha-covers-en-mobile');
  await navigation.getByRole('button', { name: 'Cards 10', exact: true }).click();
  const search = dialog.getByRole('searchbox', { name: 'Search cards or themes' });
  await search.fill('Claude');
  await dialog.getByRole('button', { name: 'SR', exact: true }).click();
  const group = dialog
    .locator('.gacha-admin-roster')
    .filter({ has: page.locator('input:checked') })
    .first();
  await expect(group.getByRole('checkbox')).toHaveCount(1);
  await group.getByRole('button', { name: 'Toggle matching cards' }).click();
  await expect(navigation.getByRole('button', { name: 'Cards 9', exact: true })).toBeVisible();
  await navigation.getByRole('button', { name: 'Rates', exact: true }).click();
  const n = dialog.getByLabel('N base rate (%)', { exact: true });
  await n.fill('54.99');
  await withEnlargedView(page, 320, 'text', async () => {
    const rates = dialog.locator('.gacha-rate-fields input');
    await expect(rates).toHaveCount(4);
    await expectReadableNumbers(rates, '.gacha-rate-fields');
    await expect(n).toHaveValue('54.99');
  });
  await expect(dialog.getByRole('button', { name: 'Save draft' })).toBeDisabled();
  await capture(page, 'gacha-rates-en-mobile');
  await dialog.getByRole('button', { name: 'Set N to 55%' }).click();
  await expect(n).toHaveValue('55');
  await navigation.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(navigation).toBeInViewport({ ratio: 1 });
  await expect(navigation.getByRole('button', { name: 'Review', exact: true })).toHaveAttribute(
    'aria-current',
    'location',
  );
  await capture(page, 'gacha-changes-en-mobile');
  for (const area of ['.gacha-admin-nav', '.gacha-admin-scroll', '.gacha-admin-footer']) {
    expect(
      await dialog.locator(area).evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
  }
  await dialog.getByRole('button', { name: 'Save draft' }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    kind: 'pool',
    pool: { featured: [...srCards.filter((id) => id !== 'h-claude'), ...ssrCards] },
  });
  await page.getByRole('tab', { name: 'Rules and shop', exact: true }).click();
  const nShard = page.getByLabel('N shards per chibi card');
  const rShard = page.getByLabel('R shards per chibi card');
  await nShard.scrollIntoViewIfNeeded();
  expect((await rShard.boundingBox())!.y).toBeGreaterThan((await nShard.boundingBox())!.y);
  await capture(page, 'gacha-shards-en-mobile');
});

test('an editor crossing the start time restores only locked fields and keeps the proposed name', async ({
  page,
}) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1024, height: 768 });
  const writes = await setup(page, 'light', false, (config, pool) => {
    config.pools = [
      {
        ...pool,
        published: true,
        starts_at: config.server_time + 60,
        ends_at: config.server_time + 3600,
        revision: 4,
      },
    ];
  });
  await page.getByRole('tab', { name: '限定奖池', exact: true }).click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '限定奖池', exact: true });
  const title = dialog.getByLabel('奖池名称', { exact: true });
  await title.fill('夏夜花火 · 加场');
  const sr = dialog
    .locator('.gacha-admin-roster')
    .filter({ has: page.getByRole('heading', { name: '万象化身 · SR', exact: true }) });
  await sr.getByRole('button', { name: '全选／取消本组' }).click();
  await expect(sr.locator('input:checked')).toHaveCount(0);
  await page.clock.fastForward(120000);
  await expect(dialog.getByRole('button', { name: '核对后保存' })).toBeDisabled();
  await dialog.getByRole('button', { name: '处理已锁定的改动' }).click();
  await capture(page, 'gacha-started-during-edit');
  await dialog.getByRole('button', { name: '恢复锁定项' }).click();
  await expect(sr.locator('input:checked')).toHaveCount(5);
  await expect(title).toHaveValue('夏夜花火 · 加场');
  await dialog.getByRole('button', { name: '核对后保存' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '更新开放中的奖池' }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    kind: 'pool',
    expected_revision: 4,
    pool: {
      name: '夏夜花火 · 加场',
      published: true,
      starts_at: 1800000060,
      ends_at: 1800003600,
      featured: [...srCards, ...ssrCards],
    },
  });
});
