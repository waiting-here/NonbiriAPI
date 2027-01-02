import { resolve } from 'node:path';
import { expect, test, type Page } from './test';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { loanActivity } from '../fixtures/loans';

async function checkThemeRewards(page: Page) {
  await page.getByRole('tab', { name: '主题回忆' }).click();
  const themes = page.locator('.gacha-theme');
  for (const width of [320, 920]) {
    await withEnlargedView(page, width, 'both', async () => {
      await expectControlsInFrame(themes.locator('.gacha-theme__reward'), '.gacha-theme');
      await expectControlsInFrame(
        themes.locator('.gacha-theme__reward button'),
        '.gacha-theme__reward',
      );
      await expectWholeWords(themes.locator('button'), '领取|奖励|集齐|解锁|欣赏|插画');
      const coverTitles = themes.locator('.gacha-theme__image > span');
      const covered = await coverTitles.evaluateAll(
        (nodes) =>
          nodes.filter((label) => {
            const image = label.parentElement!.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(label);
            const rect = range.getBoundingClientRect();
            return rect.top < image.top - 1 || rect.bottom > image.bottom + 1;
          }).length,
      );
      expect(covered).toBe(0);
      const members = themes.locator('.gacha-theme__members button');
      const smallest = await members.evaluateAll((nodes) =>
        Math.min(...nodes.map((btn) => btn.clientWidth)),
      );
      expect(smallest).toBeGreaterThanOrEqual(32);
    });
  }
  const complete = themes.filter({ has: page.locator('.gacha-theme__image:enabled') }).first();
  await expect(complete.getByRole('button', { name: '领取奖励' })).toBeEnabled();
  await expect(complete.locator('.gacha-theme__credits')).toContainText('10,000');
  const locked = themes.filter({ has: page.locator('.gacha-theme__image:disabled') }).first();
  await expect(locked.getByRole('button', { name: '待集齐' })).toBeDisabled();
  const character = locked.locator('.gacha-theme__members button').last();
  await character.click();
  await expect(page.locator('.gacha-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(character).toBeFocused();
}

async function checkAlbumTiles(page: Page) {
  const tiles = page.locator('.gacha-collection .gacha-catalog > .gacha-card');
  await expect(tiles.first()).toBeVisible();
  for (const width of [320, 920, 1440]) {
    await withEnlargedView(page, width, 'both', async () => {
      await expectControlsInFrame(tiles, '.gacha-catalog');
      await expectWholeWords(tiles, 'ChatGPT|DeepSeek|Claude|Gemini|SSR|未收集|已珍藏');
      const clipped = await tiles.evaluateAll((nodes) =>
        nodes.flatMap((tile) => {
          const bounds = tile.getBoundingClientRect();
          const parts = Array.from(
            tile.querySelectorAll('.gacha-card__rarity,.gacha-card__owned,.gacha-card__footer > *'),
          );
          const boxes = parts.map((item) => item.getBoundingClientRect());
          const bad = boxes.some(
            (box, i) =>
              box.top < bounds.top - 1 ||
              box.bottom > bounds.bottom + 1 ||
              boxes
                .slice(i + 1)
                .some(
                  (b) =>
                    Math.min(b.right, box.right) - Math.max(b.left, box.left) > 1 &&
                    Math.min(b.bottom, box.bottom) - Math.max(b.top, box.top) > 1,
                ),
          );
          return bad ? [tile.getAttribute('aria-label')] : [];
        }),
      );
      expect(clipped).toEqual([]);
    });
  }
}

async function checkCollectionFilters(page: Page) {
  const album = page.locator('.gacha-collection');
  const cards = album.locator('.gacha-catalog > .gacha-card');
  const total = await cards.count();
  expect(total).toBeGreaterThan(ownedCards.length);
  await withEnlargedView(page, 320, 'both', async () => {
    const more = album.locator('.nb-filter summary');
    await more.click();
    const selects = album.getByRole('combobox');
    await expect(selects).toHaveCount(3);
    const values = album.locator('.nb-wrapping-select__label:visible');
    const checkValues = async () => {
      await expectControlsInFrame(album.locator('.nb-filter'), '.gacha-collection');
      await expectControlsInFrame(values, '.nb-filter');
      await expect(values).toHaveText(
        await selects.evaluateAll((nodes: HTMLSelectElement[]) =>
          nodes.map((node) => node.selectedOptions[0].text),
        ),
      );
      await expectWholeWords(values, '全部|角色|稀有度|未收集|已拥有');
    };
    await checkValues();
    await selects.last().press('End');
    await expect(selects.last()).toHaveValue('no');
    await expect(cards).toHaveCount(total - ownedCards.length);
    await checkValues();
    await album.getByRole('textbox').fill('no results zzz');
    await expect(cards).toHaveCount(0);
    const clear = album.getByRole('button', { name: '清除筛选' });
    await expectControlsInFrame(clear, '.gacha-collection');
    await expect(more).toHaveText('更多筛选 · 2');
    await expectWholeWords(more, '更多筛选 · 2');
    await expectWholeWords(album.locator('summary,.nb-btn:visible'), '更多|清除|筛选|重置');
    await clear.click();
    await expect(cards).toHaveCount(total);
    await expect(album.getByRole('textbox')).toHaveValue('');
    await expect(selects.last()).toHaveValue('');
    await checkValues();
    await more.click();
  });
}

async function checkEnlargedPicker(page: Page, frame: string) {
  const picker = page.locator('.nb-moment-picker');
  const search = picker.getByRole('textbox');
  await expect(search).toHaveAccessibleName('搜索主题或角色');
  const selected = picker.getByRole('radio', { checked: true });
  const choice = await selected.inputValue();
  const ready = await picker.getByRole('radio').count();
  for (const width of [320, 920, 1440]) {
    await withEnlargedView(page, width, 'both', async () => {
      const inspect = async () => {
        await expectControlsInFrame(picker, frame);
        await expectControlsInFrame(
          picker.locator(
            '.nb-tabs,.nb-panel__body,.nb-moment-picker__copy button,.nb-moment-picker__grid,.nb-filter',
          ),
          '.nb-moment-picker',
        );
        await expectWholeWords(
          picker.locator(
            '.nb-tabs [role=tab],.nb-moment-picker__copy button,.nb-filter button:visible,.nb-panel__head p',
          ),
          '设为|心动时刻|卡牌|插画|卡池|重置',
        );
      };
      await inspect();
      if (width === 320) {
        await search.fill('unmatched item');
        await expectWholeWords(picker.locator('.nb-filter label'), '搜索|主题|角色');
        await expect(picker.getByRole('radio')).toHaveCount(0);
        await expect(picker.locator('.empty-state')).toBeVisible();
        await inspect();
        await picker.locator('.nb-filter button').first().click();
        await expect(search).toHaveValue('');
        await expect(picker.getByRole('radio')).toHaveCount(ready);
        await expect(selected).toHaveValue(choice);
      }
    });
  }
}

const ownedCards = [
  'a-chatgpt',
  'a-claude',
  'a-glm',
  'a-deepseek',
  'a-gemini',
  'g-chatgpt',
  'l-chatgpt',
];
const options = [
  'cover:permanent',
  'cover:i',
  ...ownedCards.map((id) => 'card:' + id),
  'illustration:a',
  'illustration:l',
];
const snapshot = {
  visible_themes: ['a', 'g', 'i', 'l'],
  tickets: { permanent: 2, limited: 2 },
  fragments: { N: 0, R: 0, SR: 0, SSR: 0 },
  credits: { general: '10000', game: '10000' },
  owned: Object.fromEntries(ownedCards.map((id) => [id, { at: 1800000000, source: 'reward' }])),
  pity: {},
  newcomer: true,
  checked_in: false,
  limited_checked_in: false,
  claimed: [],
  redeemed: [],
  month_used: { permanent: 0, limited: 0 },
  donation: '0',
  server_time: 1800000000,
  time_zone: 'UTC',
  pools: [
    {
      id: 'permanent',
      name: '永续智能',
      kind: 'permanent',
      cover: 'permanent',
      featured: [],
      group: 'permanent',
      starts_at: null,
      ends_at: null,
      paused: false,
      published: true,
      revision: 1,
      rates: [0.55, 0.35, 0.09, 0.01],
      rules: {
        weights: [5500, 3500, 900, 100],
        sr_pity: 10,
        ssr_pity: 60,
        sr_featured: 5000,
        ssr_featured: 5000,
        sr_guarantee: true,
        ssr_guarantee: true,
      },
    },
  ],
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
};

const shopSnapshot = {
  ...snapshot,
  visible_themes: [...snapshot.visible_themes, 'h', 'j'],
  pools: [
    ...snapshot.pools,
    {
      ...snapshot.pools[0],
      id: 'limited',
      kind: 'limited',
      cover: 'h',
      featured: ['h-chatgpt', 'j-chatgpt', 'l-chatgpt'],
      starts_at: snapshot.server_time - 60,
      ends_at: snapshot.server_time + 60,
    },
  ],
};

for (const mode of ['light', 'dark'])
  for (const width of [1440, 390])
    test('heartfelt moments selection and persistence ' + mode + ' ' + width, async ({ page }) => {
      const guard = collectConsoleViolations(page);
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript((mode) => {
        localStorage.setItem('nb.lang', 'zh');
        localStorage.setItem('nb.theme', mode);
        localStorage.setItem(
          'nb.gacha.preferences',
          JSON.stringify({ music: false, sound: false, reduced: true }),
        );
      }, mode);
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      await page.route('**/api/events', (route) =>
        route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' }),
      );
      await page.route('**/api/activities', (route) => route.fulfill({ json: loanActivity() }));
      await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));
      await page.route('**/api/gacha/entry', (route) =>
        route.fulfill({ json: { enabled: true, entered: true, pools: [] } }),
      );
      await page.route('**/api/gacha/state', (route) => route.fulfill({ json: shopSnapshot }));
      let enters = 0;
      await page.route('**/api/gacha/actions', (route) => {
        expect(route.request().postDataJSON().action).toBe('enter');
        enters++;
        return route.fulfill({ json: { snapshot: shopSnapshot } });
      });
      const appearance = {
        selected: 'default',
        moment: 'cover:permanent',
        moments: options,
        unlocked: ['default', 'heart-moment', 'celestial'],
        visible: ['default', 'heart-moment', 'celestial'],
        updated_at: 1800000000,
      };
      const saves: unknown[] = [];
      await page.route('**/api/appearance', (route) => {
        if (route.request().method() === 'POST') {
          const input = route.request().postDataJSON();
          saves.push(input);
          appearance.selected = input.selected;
          if (input.moment) appearance.moment = input.moment;
        }
        return route.fulfill({ json: appearance });
      });
      const openAppearance = async () => {
        await page.getByRole('button', { name: '装扮', exact: true }).click();
      };
      await page.goto(USER_ORIGIN + '/activities');
      await openAppearance();
      await page.locator('input[name="appearance"][value="heart-moment"]').check();
      if (mode === 'light' && width === 390) await checkEnlargedPicker(page, '.nb-sheet');
      await page.getByRole('button', { name: '设为心动时刻', exact: true }).click();
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(page.locator('.nb-moment-backdrop')).toHaveAttribute(
        'data-moment',
        'cover:permanent',
      );
      expect(enters).toBe(0);
      await page.goto(USER_ORIGIN + '/activities/gacha');
      await page.getByRole('tab', { name: /^我的图鉴/ }).click();
      if (mode === 'light' && width === 390) {
        await checkCollectionFilters(page);
        await checkAlbumTiles(page);
        await checkThemeRewards(page);
      }
      await page.getByRole('tab', { name: '心动时刻', exact: true }).click();
      const picker = page.locator('.nb-moment-picker');
      await expect(picker.getByRole('radio')).toHaveCount(options.length);
      await expect(picker.locator('input[value="card:b-chatgpt"]')).toHaveCount(0);
      await picker.locator('input[value="card:l-chatgpt"]').check();
      await expect(picker.locator('.nb-moment-picker__copy small')).toContainText('专属');
      if (mode === 'light' && width === 390) await checkEnlargedPicker(page, '.gacha-collection');
      await picker.getByRole('button', { name: '设为心动时刻', exact: true }).click();
      await expect(page.locator('.nb-moment-backdrop')).toHaveAttribute(
        'data-moment',
        'card:l-chatgpt',
      );
      await expect(page.locator('.nb-moment-character canvas')).toHaveAttribute(
        'data-ready',
        'false',
      );
      expect(saves.at(-1)).toEqual({ selected: 'heart-moment', moment: 'card:l-chatgpt' });
      if (process.env.NONBIRI_VISUAL_DIR) {
        await picker.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            'moment-picker-' + mode + '-' + width + '.png',
          ),
        });
      }
      await picker.getByRole('tab', { name: '卡牌', exact: true }).click();
      await expect(picker.getByRole('radio')).toHaveCount(ownedCards.length);
      await picker.getByRole('textbox').fill('不存在的素材');
      await expect(picker.getByRole('radio')).toHaveCount(0);
      await picker.getByRole('textbox').fill('ChatGPT');
      await expect(picker.getByRole('radio')).toHaveCount(3);
      await page.goto(USER_ORIGIN + '/activities');
      await expect(page.locator('.nb-moment-backdrop')).toHaveAttribute(
        'data-moment',
        'card:l-chatgpt',
      );
      await openAppearance();
      await page.locator('input[name="appearance"][value="default"]').check();
      await page.getByRole('button', { name: '应用装扮', exact: true }).click();
      await expect(page.locator('.nb-moment-backdrop')).toHaveCount(0);
      expect(
        await page.evaluate(() =>
          document.documentElement.style.getPropertyValue('--nb-moment-hue'),
        ),
      ).toBe('');
      await openAppearance();
      await page.locator('input[name="appearance"][value="heart-moment"]').check();
      await page.getByRole('button', { name: '设为心动时刻', exact: true }).click();
      await page.reload();
      await expect(page.locator('.nb-moment-backdrop')).toHaveAttribute(
        'data-moment',
        'card:l-chatgpt',
      );
      if (width === 390) await openAppearance();
      await page.getByRole('button', { name: '欣赏背景', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '欣赏背景', exact: true })).toBeVisible();
      await expect(page.locator('.nb-user-shell')).toBeHidden();
      await expect
        .poll(() =>
          page
            .locator('.nb-moment-backdrop img')
            .evaluateAll((images) =>
              images.every(
                (image) =>
                  (image as HTMLImageElement).complete &&
                  (image as HTMLImageElement).naturalWidth > 0,
              ),
            ),
        )
        .toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            'moment-background-' + mode + '-' + width + '.png',
          ),
        });
      await page.getByRole('button', { name: '返回页面', exact: true }).click();
      if (width === 390)
        await page
          .getByRole('dialog', { name: '装扮', exact: true })
          .getByRole('button', { name: '关闭', exact: true })
          .click();
      await expect(page.locator('.loan-card')).toBeVisible();
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            'moment-page-' + mode + '-' + width + '.png',
          ),
        });
      await page.goto(USER_ORIGIN + '/activities/gacha');
      await page.getByRole('tab', { name: '神秘商店', exact: true }).click();
      await page.getByRole('tab', { name: '卡牌收藏', exact: true }).click();
      await expect(
        page.getByText('兑换需要：30 N 碎片 和 15 R 碎片', { exact: true }).first(),
      ).toBeVisible();
      const price = page.getByText('兑换需要：9 SSR 碎片', { exact: true });
      await expect(price).toBeVisible();
      await price.scrollIntoViewIfNeeded();
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            'shop-prices-' + mode + '-' + width + '.png',
          ),
        });
      guard.assertNone();
    });
