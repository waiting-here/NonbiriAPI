import { resolve } from 'node:path';
import { expect, test, type Page } from './test';
import {
  collectConsoleViolations,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';
import { USER_ORIGIN } from './ports';
import { pixelContrastSamples } from './appearance-contrast';
import { loanActivity } from '../fixtures/loans';
import { gachaSnapshot } from '../fixtures/gacha';
import {
  clickControlEdge,
  expectControlsInFrame,
  expectWholeWords,
  withEnlargedView,
} from '../controls';

type Locator = ReturnType<Page['locator']>;
const defaultRules = {
  weights: [5500, 3500, 900, 100],
  sr_pity: 10,
  ssr_pity: 60,
  sr_featured: 5000,
  ssr_featured: 5000,
  sr_guarantee: true,
  ssr_guarantee: true,
};

const now = 1_800_000_000;
const entrances = [
  {
    id: 'gp_summer',
    name: '夏夜花火',
    name_en: 'Summer Fireworks',
    cover: 'i',
    featured: [
      'i-chatgpt',
      'i-claude',
      'i-glm',
      'i-deepseek',
      'i-gemini',
      'h-chatgpt',
      'h-claude',
      'h-glm',
      'h-deepseek',
      'h-gemini',
    ],
    starts_at: now - 86400,
    ends_at: now + 86400,
  },
  {
    id: 'gp_celestial',
    name: '星月神话',
    name_en: 'Celestial Myth',
    cover: 'l',
    featured: ['l-chatgpt'],
    starts_at: now - 86400,
    ends_at: now + 86400,
  },
];

const ratedEntrance = {
  id: 'gp_sweet',
  name: '糖夜迷藏',
  name_en: 'Sweet Hide-and-Seek',
  cover: 's',
  featured: ['s-chatgpt', 's-claude'],
  starts_at: now - 86400,
  ends_at: now + 86400,
};

async function ratedFixture(
  page: Page,
  theme: 'light' | 'dark',
  disabled = false,
  snapshot = gachaSnapshot(),
  { reduced = true, lang = 'en' } = {},
) {
  await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await page.clock.setFixedTime(new Date(now * 1000));
  await page.addInitScript(
    ({ theme, reduced, lang }) => {
      localStorage.setItem('nb.lang', lang);
      localStorage.setItem('nb.theme', theme);
      localStorage.setItem(
        'nb.gacha.preferences',
        JSON.stringify({ music: false, sound: false, reduced }),
      );
    },
    { theme, reduced, lang },
  );
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user', { artwork_r18_disabled: disabled });
  await page.route('**/api/events', (route) =>
    route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' }),
  );
  await page.route('**/api/activities', (route) => route.fulfill({ json: loanActivity() }));
  await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/gacha/entry', (route) =>
    route.fulfill({ json: { enabled: true, entered: false, pools: [ratedEntrance] } }),
  );
  snapshot.visible_themes.push('s');
  snapshot.pools.push({
    ...snapshot.pools[0],
    ...ratedEntrance,
    kind: 'limited',
    group: ratedEntrance.id,
  });
  await page.route('**/api/gacha/state', (route) => route.fulfill({ json: snapshot }));
  let enters = 0;
  await page.route('**/api/gacha/actions', (route) => {
    expect(route.request().postDataJSON().action).toBe('enter');
    enters++;
    return route.fulfill({ json: { snapshot } });
  });
  return () => enters;
}

test('entering a pool starts at the top without losing the activities scroll position', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 741 });
  const entries = await ratedFixture(page, 'light', true);
  await page.goto(USER_ORIGIN + '/activities');
  const home = page.getByRole('link', { name: 'Open the collection', exact: true });
  await expect(home).toBeVisible();
  await withEnlargedView(page, 393, 'page', async () => {
    await home.evaluate((link) => link.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(home).toBeInViewport({ ratio: 1 });
    const start = await page.evaluate(() => window.scrollY);
    expect(start).toBeGreaterThan(840);
    await home.press('Enter');
    await expect(page.locator('#gacha-pool-title')).toBeVisible();
    const back = page.getByRole('link', { name: 'Back to activities', exact: true });
    await expect(back).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    const pool = page.getByRole('tab', { name: ratedEntrance.name_en });
    await expect(pool).toBeVisible();
    await pool.click();
    await expect(page.locator('#gacha-pool-title')).toHaveText(ratedEntrance.name_en);
    await expect(pool).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await page
      .locator('.gacha-footer')
      .evaluate((el) => el.scrollIntoView({ block: 'end', behavior: 'instant' }));
    const end = await page.evaluate(() => window.scrollY);
    expect(end).toBeGreaterThan(840);
    await page.goBack();
    await expect(home).toBeInViewport({ ratio: 1 });
    await expect(home).toBeFocused();
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - start)).toBeLessThanOrEqual(2);
    expect(entries()).toBe(1);

    await page.goForward();
    await expect(page.locator('#gacha-pool-title')).toHaveText(ratedEntrance.name_en);
    await expect
      .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - end))
      .toBeLessThanOrEqual(2);
    await page.goBack();
    await expect(home).toBeInViewport({ ratio: 1 });
    await expect(home).toBeFocused();
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - start)).toBeLessThanOrEqual(2);
    expect(entries()).toBe(2);
  });
});

test('a login change does not automatically enter the pool for the next player', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const entries = await ratedFixture(page, 'light');
  const current = userSession('user');
  const original = current.user.id;
  await page.route('**/api/session', (route) => route.fulfill({ json: current }));
  const requests: string[] = [];
  await page.route('**/api/gacha/actions', (route) => {
    const req = route.request();
    const account = req.headers()['x-expected-user-id'];
    requests.push(req.postDataJSON().action + '-' + account);
    if (account !== current.user.id)
      return route.fulfill({
        status: 409,
        json: { error: { code: 'refresh_required', message: 'Check the current account.' } },
      });
    return route.fallback();
  });
  const path = '/activities/gacha?pool=permanent';
  await page.goto(USER_ORIGIN + path);
  const once = page.getByRole('button', { name: /^Summon once/ }).first();
  await expect(once).toBeEnabled();
  current.user.id = '2';
  current.user.username = 'second-player';
  await once.click();
  await expect(page.getByRole('heading', { name: 'Your account changed' })).toBeVisible();
  await expect(page.locator('.gacha-shell')).toHaveCount(0);
  expect(entries()).toBe(1);
  expect(requests).toEqual(['enter-' + original, 'draw-' + original]);
  const confirm = page.getByRole('button', { name: 'Open collection' });
  const back = page.getByRole('link', { name: 'Back to activities' });
  await expect(back).toHaveAttribute('href', '/activities');
  await expectControlsInFrame(page.locator('main .state-actions > *'), '.state-actions');
  await withEnlargedView(page, 320, 'text', async () => {
    await expectControlsInFrame(page.locator('main .state-actions > *'), '.notice-page');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
  });
  await confirm.click();
  await expect(once).toBeEnabled();
  await expect(page).toHaveURL(USER_ORIGIN + path);
  expect(entries()).toBe(2);
  expect(requests).toEqual(['enter-' + original, 'draw-' + original, 'enter-2']);
});

test('summoning stays in the draw panel when a container captures fixed controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 741 });
  const entries = await ratedFixture(page, 'dark');
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=gp_sweet');
  const bar = page.locator('.gacha-draw-actions');
  await expect(bar).toHaveCSS('position', 'fixed');
  await expect(bar).toBeInViewport({ ratio: 1 });
  // Older engines use the panel as a containing block for fixed descendants.
  await page.addStyleTag({ content: '.gacha-shell { contain: layout; }' });
  await expect(bar).toHaveCSS('position', 'static');
  const once = bar.getByRole('button', { name: /Summon once/ });
  const ten = bar.getByRole('button', { name: /Summon ten/ });
  await bar.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await expect(bar).toBeInViewport({ ratio: 1 });
  await expectControlsInFrame(bar.locator('button'), '.gacha-drawbar');
  for (const button of [once, ten]) {
    await expect(button).toBeEnabled();
    await button.click({ trial: true });
  }
  expect(
    await bar.evaluate((el) => {
      const frame = el.getBoundingClientRect();
      const next = document.querySelector('.gacha-underbar')!.getBoundingClientRect();
      return (
        frame.bottom <= next.top + 1 &&
        [...el.querySelectorAll('button')].every((button) => {
          const box = button.getBoundingClientRect();
          return button.contains(
            document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
          );
        })
      );
    }),
  ).toBe(true);
  await ten.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(entries()).toBe(1);
});

test('opening the collection from the pool footer starts at the collection controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 741 });
  const state = gachaSnapshot();
  state.visible_themes = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const entries = await ratedFixture(page, 'light', false, state);
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  const open = page.getByRole('button', { name: /Open your collection/ });
  const album = page.locator('#gacha-panel-0');
  const views = album.getByRole('tablist', { name: 'Collection view' });
  const tab = page.locator('#gacha-tab-collection');
  const pools = page.locator('#gacha-tab-pools');
  for (const input of ['Enter', 'click']) {
    await expect(open).toBeVisible();
    await open.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    if (input === 'Enter') await open.press('Enter');
    else await open.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(album).toBeFocused();
    await expect(views).toBeInViewport({ ratio: 1 });
    expect(
      await album.locator('.gacha-section-heading').evaluate((e) => {
        const r = e.getBoundingClientRect();
        return (
          r.top >= document.querySelector('.site-header')!.getBoundingClientRect().bottom &&
          r.bottom <= innerHeight
        );
      }),
    ).toBe(true);
    await page.keyboard.press('Tab');
    await expect(views.getByRole('tab', { selected: true })).toBeFocused();
    await pools.click();
  }
  await pools.focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab).toBeFocused();
  await expect(views).toBeVisible();
  expect(entries()).toBe(1);
});

for (const lang of ['zh', 'en']) {
  test(
    'the collection shortcut keeps whole words and progress together ' + lang,
    async ({ page }) => {
      const entries = await ratedFixture(page, 'dark', true, gachaSnapshot(), { lang });
      await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
      const open = page.getByRole('button', {
        name: lang === 'zh' ? /翻开收藏册/ : /Open your collection/,
      });
      await expect(open).toBeVisible();
      for (const width of [393, 280]) {
        await withEnlargedView(page, width, 'both', async () => {
          await expectControlsInFrame(open, '.gacha-collection-summary');
          await expectWholeWords(open, '翻开|收藏册|[A-Za-z]{3,}|[0-9]+ / [0-9]+');
          await expectWholeWords(
            page.locator('.gacha-home-bottom :is(.gacha-eyebrow,h3,p)'),
            '收藏册|分级|进度|[A-Za-z]{3,}',
          );
          await open.press('Enter');
          await expectWholeWords(
            page.locator(
              '.gacha-section-heading :is(.gacha-eyebrow,h2,.gacha-collection-progress-note)',
            ),
            '相遇|值得|分级|进度|[A-Za-z]{3,}',
          );
          await expect(page.locator('.gacha-section-heading h2')).toBeInViewport({ ratio: 1 });
          await page.locator('#gacha-tab-pools').click();
        });
      }
      expect(entries()).toBe(1);
    },
  );
}

test('the focused pool preview stays between the header and the summon controls in landscape', async ({
  page,
}) => {
  await page.setViewportSize({ width: 741, height: 393 });
  const entries = await ratedFixture(page, 'dark');
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  const history = page.getByRole('button', { name: 'History', exact: true });
  const preview = page.locator('.gacha-hero-card');
  const actions = page.locator('.gacha-draw-actions');
  for (const [width, height] of [
    [741, 393],
    [768, 393],
    [568, 320],
  ]) {
    await page.setViewportSize({ width, height });
    await history.focus();
    await page.evaluate(() => document.fonts.ready);
    for (let i = 0; i < 14 && !(await preview.evaluate((el) => el.matches(':focus'))); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(preview).toBeFocused();
    await expect
      .poll(() =>
        preview.evaluate((el) => {
          const card = el.getBoundingClientRect();
          const header = document.querySelector('.site-header')!.getBoundingClientRect();
          const controls = document.querySelector('.gacha-draw-actions')!;
          const bottom =
            getComputedStyle(controls).position === 'fixed'
              ? controls.getBoundingClientRect().top
              : innerHeight;
          return Math.min(card.top - Math.max(0, header.bottom), bottom - card.bottom);
        }),
      )
      .toBeGreaterThanOrEqual(3);
    await page.keyboard.press('Tab');
    await expect(page.locator('.gacha-character-picker button').first()).toBeFocused();
  }
  await page.setViewportSize({ width: 393, height: 741 });
  await expect(actions).toHaveCSS('position', 'fixed');
  expect(entries()).toBe(1);
});

test('the lower edge of a card stays clickable on hover in each catalogue', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 741 });
  const entries = await ratedFixture(page, 'light');
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  async function openFromEdge(card: Locator) {
    await clickControlEdge(card, 'bottom');
    await expect(
      page.locator('dialog[open] .gacha-card, dialog[open] .gacha-spotlight__stage').first(),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(card).toBeFocused();
  }
  await openFromEdge(page.locator('.gacha-hero-card'));
  await page.locator('#gacha-tab-collection').click();
  await openFromEdge(page.locator('.gacha-catalog button.gacha-card').first());
  await page.locator('#gacha-tab-shop').click();
  await page.locator('#gacha-shop-cards-tab').click();
  await openFromEdge(page.locator('#gacha-shop-cards button.gacha-card').first());
  expect(entries()).toBe(1);
});

test('a fixed draw bar cannot cover the last mobile navigation link', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const entries = await ratedFixture(page, 'dark');
  await page.goto(USER_ORIGIN + '/activities/gacha');
  const actions = page.locator('.gacha-draw-actions');
  await expect(actions).toBeInViewport();
  const toggle = page.locator('.nb-menu-button');
  await toggle.click();
  const drawer = page.locator('#user-navigation.is-open');
  await expect(drawer.getByRole('link').first()).toBeFocused();
  await page.evaluate(() => document.fonts.ready);
  await drawer.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  const last = drawer.getByRole('link').last();
  await expect(last).toBeInViewport({ ratio: 1 });

  // Inert buttons can still obscure an active link. Check the actual pixels
  // with and without the bar, in the same viewport and rendering engine.
  const painted = await last.screenshot({ animations: 'disabled' });
  const unobstructed = await last.screenshot({
    animations: 'disabled',
    style: '.gacha-draw-actions { visibility: hidden !important; }',
  });
  expect(painted.equals(unobstructed), 'Navigation must paint over the draw bar').toBe(true);
  await last.click({ trial: true });
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await actions.getByRole('button').first().click({ trial: true });
  expect(entries()).toBe(1);
});

async function expectDialogFit(dialog: Locator) {
  const cropped = await dialog.evaluate((frame) => {
    const edge = frame.getBoundingClientRect();
    if (
      edge.left < -1 ||
      edge.top < -1 ||
      edge.right > innerWidth + 1 ||
      edge.bottom > innerHeight + 1
    )
      return ['dialog outside the viewport'];
    const controls = frame.querySelectorAll<HTMLElement>(
      'button, h2, [role=tab], [role=tablist], input, dt, dd, .gacha-rates strong',
    );
    return [frame, ...controls].flatMap((el) => {
      const box = el.getBoundingClientRect();
      return el.scrollWidth > el.clientWidth + 1 ||
        box.left < edge.left - 1 ||
        box.right > edge.right + 1
        ? [el.getAttribute('aria-label') || el.textContent || el.tagName]
        : [];
    });
  });
  expect(cropped).toEqual([]);
}

async function expectPosterLabels(hero: Locator) {
  await expect(hero).toBeVisible();
  const problems = await hero.evaluate(async (card) => {
    await document.fonts.ready;
    const result: string[] = [];
    // Read unrotated layout coordinates so the tilted poster does not
    // produce false intersections between two adjacent lines.
    const parts = Array.from(
      card.querySelectorAll<HTMLElement>(
        '.gacha-hero-card__rank, .gacha-hero-card__name small, .gacha-hero-card__name strong, .nb-artwork-badge, .nb-artwork-placeholder small',
      ),
    );
    const boxes = parts.map((el) => {
      let x = 0;
      let y = 0;
      for (
        let p: HTMLElement | null = el;
        p && p !== card;
        p = p.offsetParent as HTMLElement | null
      ) {
        x += p.offsetLeft;
        y += p.offsetTop;
      }
      const right = x + el.offsetWidth;
      const bottom = y + el.offsetHeight;
      const label = el.textContent ?? '';
      if (
        x < -1 ||
        y < -1 ||
        el.offsetHeight < 1 ||
        el.offsetWidth < 1 ||
        right > card.clientWidth + 1 ||
        bottom > card.clientHeight + 1 ||
        el.scrollWidth > el.clientWidth + 1 ||
        el.scrollHeight > el.clientHeight + 1
      )
        result.push(label);
      if (el.matches('strong, .gacha-hero-card__rank')) {
        const text = document.createRange();
        text.selectNodeContents(el);
        if (text.getClientRects().length !== 1) result.push(label);
      }
      return { x, y, right, bottom, label };
    });
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) {
        const width = Math.min(a.right, b.right) - Math.max(a.x, b.x);
        const height = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
        if (width > 1 && height > 1) result.push(a.label + ' / ' + b.label);
      }
    }
    return result;
  });
  expect(problems).toEqual([]);
}

test('keyboard focus stays visible on the selected pool, artwork and summon actions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 800 });
  const state = gachaSnapshot();
  state.tickets.permanent = 10;
  const entries = await ratedFixture(page, 'dark', false, state);
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  const pool = page.locator('.gacha-pool-nav [role=tab][aria-selected=true]');
  await pool.press('Home');
  const focused = async (target: Locator) => {
    await expect(target).toBeFocused();
    await expect(target).toHaveCSS('outline-style', 'solid');
  };
  await focused(pool);
  const poster = page.locator('.gacha-hero-card');
  await poster.focus();
  await focused(poster);
  const choices = page.locator('.gacha-character-picker button');
  await expect(choices).toHaveCount(5);
  const summon = page.locator('.gacha-draw-actions button');
  await expect(summon).toHaveCount(2);
  for (const button of [...(await choices.all()), ...(await summon.all())]) {
    await page.keyboard.press('Tab');
    await focused(button);
  }
  expect(entries()).toBe(1);
});

test('featured characters and rates stay readable and clickable with enlarged text', async ({
  page,
}) => {
  await ratedFixture(page, 'light');
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  const hero = page.locator('.gacha-hero-card');
  const choices = page.locator('.gacha-character-picker button');
  const rates = page.locator('.gacha-underbar button');
  await expect(choices).toHaveCount(5);
  for (const mode of ['page', 'both'] as const) {
    await withEnlargedView(page, 320, mode, async () => {
      for (const choice of await choices.all()) {
        await choice.click();
        await expect(choice).toHaveAttribute('aria-pressed', 'true');
        await expect(hero.locator('strong')).toHaveText((await choice.getAttribute('aria-label'))!);
        await expectPosterLabels(hero);
      }
      await hero.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const banner = page.locator('.gacha-banner');
      await expect.poll(() => banner.evaluate((el) => el.scrollTop)).toBe(0);
      await hero.click();
      const detail = page.getByRole('dialog');
      await expect(detail).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();
      await expectWholeWords(page.locator('.gacha-checkins button, .gacha-underbar button'));
      await rates.click();
      await expect(page.getByRole('dialog', { name: 'Rates and activity rules' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();
    });
  }
});

for (const disabled of [true, false]) {
  test(`featured rating and character choices fit with artwork disabled: ${disabled}`, async ({
    page,
  }) => {
    await ratedFixture(page, 'dark', disabled);
    await page.goto(USER_ORIGIN + '/activities/gacha?pool=gp_sweet');
    const hero = page.locator('.gacha-hero-card');
    const choices = page.locator('.gacha-character-picker button');
    await expect(choices).toHaveCount(2);
    await expect(hero.locator('.nb-artwork-badge')).toHaveText('R-18');
    await expect(hero.locator('.gacha-art img')).toHaveCount(disabled ? 0 : 1);
    await expect(hero.locator('.nb-artwork-placeholder small')).toHaveCount(disabled ? 1 : 0);
    const inspect = async () => {
      for (const choice of await choices.all()) {
        await choice.click();
        await expect(choice).toHaveAttribute('aria-pressed', 'true');
        if (disabled) {
          const label = choice.locator('strong');
          await expect(label).toBeVisible();
          await expect(label).toHaveText((await choice.getAttribute('aria-label'))!);
        }
        const rating = choice.locator('.nb-artwork-badge');
        await expect(rating).toHaveText('R-18');
        await expectControlsInFrame(rating, 'button');
        await expectPosterLabels(hero);
      }
    };
    await page.setViewportSize({ width: 393, height: 741 });
    await inspect();
    await withEnlargedView(page, 320, 'both', inspect);
    await withEnlargedView(page, 320, 'text', inspect);
  });
}

test('enlarged check-in receipts stay readable beside the next ticket', async ({ page }) => {
  const snapshot = gachaSnapshot();
  await ratedFixture(page, 'dark', false, snapshot);
  const claims: string[] = [];
  await page.route('**/api/gacha/actions', (route) => {
    const { action } = route.request().postDataJSON();
    if (action === 'enter') return route.fallback();
    if (action === 'check-in') {
      snapshot.checked_in = true;
      snapshot.tickets.permanent++;
    } else if (action === 'limited-check-in') {
      snapshot.limited_checked_in = true;
      snapshot.tickets.limited++;
    } else throw new Error('Unexpected ticket action ' + action);
    claims.push(action);
    return route.fulfill({ json: { snapshot } });
  });
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  const buttons = page.locator('.gacha-checkins button');
  const receipt = page.locator('.gacha-toast');
  await expect(buttons).toHaveCount(2);
  await withEnlargedView(page, 320, 'both', async () => {
    await expectWholeWords(buttons);
    await buttons.first().click();
    await expect(receipt).toContainText('standard ticket');
    await expectWholeWords(receipt);
    await expect(buttons.first()).toBeDisabled();
    for (const viewport of [
      { width: 320, height: 840 },
      { width: 280, height: 320 },
    ]) {
      await page.setViewportSize(viewport);
      await buttons
        .last()
        .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await expect
        .poll(() =>
          buttons.last().evaluate((el) => {
            const box = el.getBoundingClientRect();
            const x = (box.left + box.right) / 2;
            return [box.top + 4, (box.top + box.bottom) / 2, box.bottom - 4].every((y) =>
              el.contains(document.elementFromPoint(x, y)),
            );
          }),
        )
        .toBe(true);
      await expect(receipt).toBeInViewport({ ratio: 1 });
      await expectWholeWords(receipt);
    }
    await buttons.last().click();
    await expect(receipt).toContainText('limited ticket');
    await expectWholeWords(receipt);
    await expect(buttons.last()).toBeDisabled();
  });
  await page.reload();
  await expect(buttons.first()).toBeDisabled();
  await expect(buttons.last()).toBeDisabled();
  expect(claims).toEqual(['check-in', 'limited-check-in']);
  expect(snapshot.tickets).toEqual({ permanent: 11, limited: 1 });
});

async function prepareThemedTabs(
  page: Page,
  lang: 'zh' | 'en' = 'en',
  state = gachaSnapshot(),
  appearance: 'heart-moment' | 'tomorrow' = 'heart-moment',
) {
  state.pools[0].name_en = 'Perpetual intelligence';
  state.visible_themes = ['f', 'g'];
  for (const key of state.visible_themes) {
    for (const name of ['chatgpt', 'claude', 'glm', 'deepseek', 'gemini']) {
      state.owned[key + '-' + name] = { source: 'draw', at: state.server_time };
    }
  }
  if (lang === 'zh') state.visible_themes.push('a');
  const enters = await ratedFixture(page, 'light', false, state, { lang });
  await page.route('**/api/appearance', (route) =>
    route.fulfill({
      json: {
        selected: appearance,
        visible: ['default', appearance],
        unlocked: ['default', appearance],
        updated_at: null,
        moment: 'cover:permanent',
        moments: ['cover:permanent'],
      },
    }),
  );
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', appearance);
  await expect(page.locator('#gacha-tab-pools')).toBeVisible();
  await page.setViewportSize({ width: 280, height: 320 });
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = '32px';
    document.documentElement.style.zoom = '2';
    await document.fonts.ready;
  });
  return enters;
}

// The vertical scrollbar takes space away from zoomed ticket details.
const scrollbarTest = test.extend({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

scrollbarTest(
  'a delayed theme illustration keeps the reward and close buttons in place',
  async ({ page }) => {
    const entries = await prepareThemedTabs(page);
    await page.setViewportSize({ width: 393, height: 741 });
    await page.evaluate(() => document.documentElement.style.removeProperty('zoom'));
    await page.locator('#gacha-tab-collection').click();
    let release!: () => void;
    const ready = new Promise<void>((resolve) => (release = resolve));
    const pending = page.waitForRequest('**/assets/gacha/groups/f.webp');
    await page.route('**/assets/gacha/groups/f.webp', async (route) => {
      await ready;
      await route.continue();
    });
    const view = page.getByRole('button', { name: 'View Beyond the clouds' });
    const cover = view.locator('img');
    const dialog = page.locator('.gacha-group-view[open]');
    const close = dialog.getByRole('button', { name: 'Close', exact: true });
    const claim = page.getByRole('button', { name: 'Claim reward', exact: true }).first();
    const position = () => claim.evaluate((el) => el.getBoundingClientRect().top + scrollY);
    let before: number, closeTop: number;
    try {
      await page.getByRole('tab', { name: 'Theme memories' }).click();
      await cover.scrollIntoViewIfNeeded();
      await pending;
      before = await position();
      await view.press('Enter');
      await expect(close).toBeFocused();
      closeTop = await close.evaluate((el) => el.getBoundingClientRect().top);
    } finally {
      release();
    }
    for (const image of [
      cover,
      dialog.getByRole('img', { name: 'Beyond the clouds group memory' }),
    ]) {
      await expect
        .poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
    }
    expect(
      Math.abs((await close.evaluate((el) => el.getBoundingClientRect().top)) - closeTop),
    ).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(view).toBeFocused();
    expect(Math.abs((await position()) - before)).toBeLessThanOrEqual(1);
    expect(entries()).toBe(1);
  },
);

test('closing a theme memory returns to the illustration even when a click skips focus', async ({
  page,
}) => {
  const entries = await prepareThemedTabs(page);
  await page.setViewportSize({ width: 393, height: 741 });
  await page.evaluate(() => document.documentElement.style.removeProperty('zoom'));
  await page.locator('#gacha-tab-collection').click();
  await page.getByRole('tab', { name: 'Theme memories' }).click();
  const view = page.getByRole('button', { name: 'View Beyond the clouds' });
  await view.scrollIntoViewIfNeeded();
  // WebKit can activate a button without moving focus to it.
  await view.evaluate((el: HTMLButtonElement) => el.click());
  const dialog = page.locator('.gacha-group-view[open]');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(view).toBeFocused();
  expect(entries()).toBe(1);
});

scrollbarTest(
  'album labels stay readable over bright artwork at normal and large text sizes',
  async ({ page }) => {
    const state = gachaSnapshot();
    state.visible_themes = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'i', 'h', 'l', 'j'];
    const entries = await ratedFixture(page, 'light', false, state);
    await page.setViewportSize({ width: 393, height: 741 });
    await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
    await page.locator('#gacha-tab-collection').click();
    for (const [tier, size, label] of [
      ['SR', 16, 'SR'],
      ['SP', 32, 'A Myth of Moon and Stars'],
    ] as const) {
      await page.evaluate(async (size) => {
        document.documentElement.style.fontSize = size + 'px';
        await document.fonts.ready;
      }, size);
      const card = page.locator('.gacha-catalog button.gacha-card--' + tier).first();
      await card.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await expect
        .poll(() => card.locator('img').evaluate((el) => (el as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
      const sample = (await pixelContrastSamples(page)).find((s) => s.text === label);
      if (!sample) throw new Error('Missing contrast sample for ' + label);
      expect.soft(sample.ratio, label).toBeGreaterThanOrEqual(sample.required);
    }
    expect(entries()).toBe(1);
  },
);

scrollbarTest(
  'Tomorrow keeps unclaimed collection counts legible in both themes',
  async ({ page }) => {
    await prepareThemedTabs(page, 'en', gachaSnapshot(), 'tomorrow');
    await page.setViewportSize({ width: 393, height: 741 });
    await page.evaluate(() => document.documentElement.style.removeProperty('zoom'));
    const tab = page.locator('#gacha-tab-collection');
    await tab.click();
    await expect(tab.locator('.gacha-reward-dot')).toHaveText('2');
    for (const theme of ['light', 'dark']) {
      await page.evaluate((mode) => {
        document.documentElement.dataset.theme = mode;
      }, theme);
      await tab.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const count = (await pixelContrastSamples(page)).find((s) =>
        s.selector.includes('.gacha-reward-dot'),
      );
      expect.soft(count?.ratio, theme).toBeGreaterThanOrEqual(4.5);
    }
  },
);

scrollbarTest(
  'the collection reward count fits its badge at large text sizes and follows claims',
  async ({ page }) => {
    const state = gachaSnapshot();
    const entries = await prepareThemedTabs(page, 'en', state);
    await page.setViewportSize({ width: 393, height: 741 });
    await page.evaluate(() => document.documentElement.style.removeProperty('zoom'));
    const collection = page.locator('#gacha-tab-collection');
    const badge = collection.locator('.gacha-reward-dot');
    await expect(badge).toHaveText('2');
    await collection.click();
    await collection.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const count = (await pixelContrastSamples(page)).find((s) =>
      s.selector.includes('.gacha-reward-dot'),
    );
    expect(count?.ratio).toBeGreaterThanOrEqual(4.5);
    await expectControlsInFrame(badge, '[role=tab]');
    await page.route('**/api/gacha/actions', (route) => {
      const { action, theme } = route.request().postDataJSON();
      expect(action).toBe('claim');
      state.claimed.push(theme);
      return route.fulfill({ json: { snapshot: state } });
    });
    await page.getByRole('tab', { name: 'Theme memories' }).click();
    const claim = page.getByRole('button', { name: 'Claim reward', exact: true });
    await claim.first().click();
    await expect(badge).toHaveText('1');
    await claim.first().click();
    await expect(badge).toHaveCount(0);
    expect([...state.claimed].sort()).toEqual(['f', 'g']);
    expect(entries()).toBe(1);
  },
);

scrollbarTest(
  'pool and activity tabs stay usable over a background at high zoom',
  async ({ page }) => {
    const enters = await prepareThemedTabs(page);
    await expectWholeWords(page.locator('.gacha-footer p'));
    const tabs = page.locator('.gacha-topbar [role=tab]');
    const reward = tabs.nth(1).locator('.gacha-reward-dot');
    await expect(reward).toHaveText('2');
    await expectWholeWords(tabs);
    await expectControlsInFrame(reward, '[role=tab]');
    await expectWholeWords(page.locator('.gacha-pool-nav [role=tab]'));
    await tabs.first().press('ArrowRight');
    await expect(tabs.nth(1)).toBeFocused();
    await expect(tabs.nth(1)).toHaveCSS('outline-style', 'solid');
    await expect(tabs.nth(1)).toBeInViewport({ ratio: 1 });
    const groups = page.locator('.gacha-collection > .nb-tabs-root [role=tab]');
    await expectWholeWords(groups);
    await groups.nth(1).click();
    await groups.nth(1).press('End');
    await expect(groups.last()).toBeFocused();
    await expect(groups.last()).toHaveCSS('outline-style', 'solid');
    await expect(groups.last()).toBeInViewport({ ratio: 1 });
    await tabs.last().click();
    await expectWholeWords(page.locator('.gacha-shop [role=tab]'));
    expect(enters()).toBe(1);
  },
);

scrollbarTest(
  'card details keep titles and replay buttons readable at high zoom',
  async ({ page }) => {
    const enters = await prepareThemedTabs(page);
    await page.getByRole('tab', { name: /^Collection/ }).click();
    const owned = page.getByRole('button', { name: /Origin echo · DeepSeek/ }).first();
    await owned.press('Enter');
    const detail = page.locator('.gacha-spotlight');
    await expect(detail).toBeVisible();
    await expectDialogFit(detail);
    await expectWholeWords(detail.locator('h2, h3, .gacha-replay-actions button'));
    await page.keyboard.press('Escape');
    await expect(owned).toBeFocused();
    await expect(owned).toHaveCSS('outline-style', 'solid');
    expect(enters()).toBe(1);
  },
);

scrollbarTest(
  'Chinese collection titles wrap between the theme and character at high zoom',
  async ({ page }) => {
    const enters = await prepareThemedTabs(page, 'zh');
    await page.getByRole('tab', { name: /^我的图鉴/ }).click();
    await expectWholeWords(
      page.locator('.gacha-footer p'),
      '抽卡|常规|积分|收益|卡牌|不能|交易|换回|集齐|主题|收藏册|奖励',
    );
    for (const title of ['本源回响·DeepSeek', '悠哉日常·DeepSeek']) {
      const card = page.getByRole('button', { name: new RegExp('^' + title + ',') });
      await card.press('Enter');
      const detail = page.getByRole('dialog', { name: title });
      await expect(detail.locator('h2')).toHaveText(title);
      await expectWholeWords(detail.locator('h2, h3'), '本源回响|悠哉日常|DeepSeek');
      await expectDialogFit(detail);
      await page.keyboard.press('Escape');
      await expect(card).toBeFocused();
    }
    expect(enters()).toBe(1);
  },
);

scrollbarTest(
  'the chosen ticket type stays in sight when switching by keyboard at high zoom',
  async ({ page }) => {
    const enters = await prepareThemedTabs(page);
    await page.locator('.gacha-wallet button').first().click();
    const dialog = page.getByRole('dialog', { name: 'Exchange credits for tickets' });
    const tabs = dialog.getByRole('tab');
    const qty = dialog.getByRole('textbox', { name: 'Quantity' });
    await tabs.first().press('ArrowRight');
    await expect(tabs.last()).toBeFocused();
    await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.last()).toBeInViewport({ ratio: 1 });
    await expectDialogFit(dialog);
    await expectWholeWords(dialog.locator('dt, [role=tab], .nb-btn--primary, p'));
    await qty.fill('100');
    await tabs.last().press('Home');
    await expect(tabs.first()).toBeFocused();
    await expect(tabs.first()).toBeInViewport({ ratio: 1 });
    await expect(qty).toHaveValue('100');
    await expect(dialog.locator('dd').last()).toHaveText('1,000,000 credits');
    await expect(dialog.getByRole('button', { name: 'Not enough credits' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(enters()).toBe(1);
  },
);

scrollbarTest(
  'a zoomed ticket wallet fits the label, balance and action in one button',
  async ({ page }) => {
    const enters = await prepareThemedTabs(page);
    const buttons = page.locator('.gacha-wallet button');
    await expectWholeWords(buttons);
    await expectControlsInFrame(buttons, '.gacha-wallet');
    for (const button of await buttons.all()) {
      await button.focus();
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    expect(enters()).toBe(1);
  },
);

scrollbarTest(
  'closing the ticket dialog returns to a visible control after zooming',
  async ({ page }) => {
    const enters = await prepareThemedTabs(page);
    const wallet = page.getByTitle('Buy standard tickets');
    const history = page.getByRole('button', { name: 'History', exact: true });
    await wallet.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Exchange credits for tickets' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(wallet).toBeFocused();
    await expect(wallet).toBeInViewport({ ratio: 1 });

    await page.setViewportSize({ width: 393, height: 741 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '16px';
      document.documentElement.style.zoom = '1';
    });
    await wallet.press('Enter');
    await expect(dialog).toBeVisible();
    await page.setViewportSize({ width: 280, height: 320 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
      document.documentElement.style.zoom = '2';
    });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(wallet).toBeFocused();
    await expect(wallet).toBeInViewport({ ratio: 1 });

    await page.route('**/api/gacha/history**', (route) => route.fulfill({ json: { items: [] } }));
    await history.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Draw history' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(history).toBeFocused();
    await expect(history).toBeInViewport({ ratio: 1 });
    expect(enters()).toBe(1);
  },
);

test('pool names and the rating fit the same control when zoomed', async ({ page }) => {
  const snapshot = gachaSnapshot();
  snapshot.pools[0].name_en = 'Perpetual intelligence';
  const enters = await ratedFixture(page, 'light', true, snapshot);
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  const tabs = page.getByRole('tablist', { name: 'Choose a pool' }).getByRole('tab');
  await expect(tabs).toHaveCount(2);
  for (const mode of ['page', 'both'] as const) {
    await withEnlargedView(page, 320, mode, async () => {
      await expectWholeWords(tabs);
      await expectControlsInFrame(tabs, '.gacha-pool-nav');
      await expectControlsInFrame(tabs.locator('.nb-artwork-badge'), '[role="tab"]');
      await tabs.last().click();
      await expect(page.locator('#gacha-pool-title')).toHaveText(ratedEntrance.name_en);
      await tabs.last().press('Home');
      await expect(page.locator('#gacha-pool-title')).toHaveText('Perpetual intelligence');
    });
  }
  expect(enters()).toBe(1);
});

for (const tickets of [0, 1]) {
  test(`a fast pool switch uses the selected ticket balance (${tickets} limited)`, async ({
    page,
  }) => {
    const snapshot = gachaSnapshot();
    snapshot.tickets.permanent = 5;
    snapshot.tickets.limited = tickets;
    const enters = await ratedFixture(page, 'light', false, snapshot);
    const pools: string[] = [];
    await page.route('**/api/gacha/actions', (route) => {
      const input = route.request().postDataJSON();
      if (input.action === 'enter') return route.fallback();
      expect(input.action).toBe('draw');
      pools.push(input.pool_id);
      return route.fulfill({ json: { snapshot, message: 'receipt-expired' } });
    });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
    const once = page.getByRole('button', { name: /Summon once/ });
    await expect(once).toContainText(/standard/i);
    // Do not wait for a new heading or URL between the two inputs.
    await page.getByRole('tab', { name: /Sweet Hide-and-Seek/ }).press('Enter');
    await once.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    expect(pools).toEqual(tickets ? [ratedEntrance.id] : []);
    await expect(dialog).toHaveAccessibleName(
      tickets ? 'Previous draw' : 'Exchange credits for tickets',
    );
    if (!tickets)
      await expect(dialog.getByRole('tab', { selected: true })).toContainText(/limited/i);
    expect(enters()).toBe(1);
  });
}

test('pool changes replace the old link without entering again or losing a pending draw', async ({
  page,
}) => {
  const snapshot = gachaSnapshot();
  snapshot.pools[0].name_en = 'Standard pool';
  snapshot.tickets.limited = 10;
  const enters = await ratedFixture(page, 'light', false, snapshot);
  snapshot.pools[1].id = 'pool/with+?&';
  const calls: { key: string; body: string }[] = [];
  await page.route('**/api/gacha/actions', (route) => {
    const request = route.request();
    if (request.postDataJSON().action === 'enter') return route.fallback();
    calls.push({ key: request.headers()['idempotency-key'], body: request.postData()! });
    return route.fulfill({
      json: calls.length === 1 ? {} : { snapshot, message: 'receipt-expired' },
    });
  });
  await page.setViewportSize({ width: 393, height: 741 });
  await page.goto(USER_ORIGIN + '/activities');
  await page.goto(USER_ORIGIN + '/activities/gacha?from=events&pool=retired#main');
  await page.getByRole('button', { name: /Sweet Hide-and-Seek/ }).click();
  const href = new URL(USER_ORIGIN + '/activities/gacha?from=events#main');
  href.searchParams.set('pool', snapshot.pools[1].id);
  await expect(page).toHaveURL(href.toString());
  await expect(page.getByRole('heading', { name: 'Sweet Hide-and-Seek' })).toBeFocused();
  expect(enters()).toBe(1);
  await page.reload();
  await expect(page.getByRole('tab', { name: /Sweet Hide-and-Seek/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(enters()).toBe(2);
  await page.getByRole('button', { name: /Summon once/ }).click();
  const retry = page.getByRole('button', { name: 'Retry original action' });
  await expect(retry).toBeVisible();
  await page.getByRole('tab', { name: 'Standard pool' }).click();
  href.searchParams.set('pool', 'permanent');
  await expect(page).toHaveURL(href.toString());
  await expect(page.getByRole('group', { name: 'Pending action' })).toContainText(
    'Sweet Hide-and-Seek',
  );
  expect(enters()).toBe(2);
  expect(calls).toHaveLength(1);
  expect(JSON.parse(calls[0].body).pool_id).toBe(snapshot.pools[1].id);
  await page.getByRole('button', { name: 'Review pending action' }).click();
  await retry.click();
  await expect(page.getByRole('dialog', { name: 'Previous draw' })).toBeVisible();
  expect(calls[0].key).toBeTruthy();
  expect(calls).toEqual([calls[0], calls[0]]);
  await page.goBack();
  await expect(page).toHaveURL(USER_ORIGIN + '/activities');
});

test('a missing pool has no draw controls until a player picks a replacement', async ({ page }) => {
  const snapshot = gachaSnapshot();
  const entries = await ratedFixture(page, 'light', true, snapshot);
  snapshot.pools[0].name_en = 'Standard collection';
  const name = 'LongUnbrokenPoolName'.repeat(3);
  snapshot.pools[1].name_en = name;
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=missing');
  const choices = page.getByRole('group', { name: /original pool is no longer listed/i });
  await expect(choices).toBeVisible();
  await expect(choices.getByText('R-18', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Summon once|Summon ten/ })).toHaveCount(0);
  await withEnlargedView(page, 320, 'both', async () => {
    await expectControlsInFrame(choices.getByRole('button'), '.gacha-pool-choice');
  });
  await choices.getByRole('button', { name: /LongUnbrokenPoolName/ }).press('Enter');
  const heading = page.getByRole('heading', { name, exact: true });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport({ ratio: 1 });
  const bar = page.locator('.gacha-draw-actions');
  expect(await heading.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await bar.evaluate((el) => el.getBoundingClientRect().top),
  );
  await expect(page.getByRole('button', { name: /Summon once.*limited ticket/ })).toBeEnabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(entries()).toBe(1);
});

test('a failed reload keeps the pending draw separate from the zoomed read button', async ({
  page,
}) => {
  const entries = await ratedFixture(page, 'dark');
  let draws = 0;
  await page.route('**/api/gacha/actions', (route) => {
    if (route.request().postDataJSON().action === 'enter') return route.fallback();
    draws++;
    return route.abort();
  });
  await page.setViewportSize({ width: 393, height: 741 });
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  await page.getByRole('button', { name: /Summon once/ }).click();
  const retry = page.getByRole('button', { name: 'Retry original action' });
  await expect(retry).toBeVisible();

  await page.route('**/api/gacha/state', (route) => route.abort(), { times: 1 });
  await page.reload();
  const reload = page.getByRole('button', { name: 'Reload activity' });
  await expect(reload).toBeVisible();
  await withEnlargedView(page, 280, 'both', async () => {
    await expectControlsInFrame(reload, '.gacha-loading');
    await expectWholeWords(page.locator('.gacha-loading p, .gacha-loading button'));
    await reload.scrollIntoViewIfNeeded();
    await expect(reload).toBeInViewport({ ratio: 0.99 });
    await reload.press('Enter');
  });
  await expect(retry).toBeVisible();
  expect(entries()).toBe(1);
  expect(draws).toBe(1);
});

test('the draw bar leads back to the pending action without sending a second draw', async ({
  page,
}) => {
  const state = gachaSnapshot();
  await ratedFixture(page, 'dark', false, state);
  const keys: string[] = [];
  await page.route('**/api/gacha/actions', (route) => {
    const request = route.request();
    if (request.postDataJSON().action === 'enter') return route.fallback();
    keys.push(request.headers()['idempotency-key']);
    return route.fulfill({
      json: keys.length === 1 ? {} : { snapshot: state, message: 'receipt-expired' },
    });
  });
  await page.setViewportSize({ width: 393, height: 741 });
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  const once = page.getByRole('button', { name: /Summon once/ });
  await expect(once).toBeEnabled();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await once.click();
  const review = page.getByRole('button', { name: 'Review pending action' });
  await expect(review).toBeInViewport();
  await review.press('Enter');
  const retry = page.getByRole('button', { name: 'Retry original action' });
  await expect(retry).toBeInViewport();
  await expect(retry).not.toBeFocused();
  await page.keyboard.press('Tab');
  await expect(retry).toBeFocused();
  await withEnlargedView(page, 320, 'both', async () => {
    await expectControlsInFrame(retry, '.nb-note');
    await expectWholeWords(retry);
  });
  await withEnlargedView(page, 393, 'page', async () => {
    await review.press('Enter');
    await page.keyboard.press('Tab');
    await expect(retry).toBeFocused();
    await retry.click({ trial: true });
  });
  expect(keys).toHaveLength(1);
  await retry.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Previous draw' })).toBeVisible();
  expect(keys).toEqual([keys[0], keys[0]]);
  await page.getByRole('button', { name: 'Got it' }).press('Enter');
  const wallet = page.getByRole('group', { name: 'Ticket balances' });
  await expect(wallet).toBeFocused();
  await expect(wallet).toBeInViewport();
});

test('unopened cards keep their backs until their turn or an explicit skip', async ({ page }) => {
  const snapshot = gachaSnapshot();
  snapshot.visible_themes.push('a', 'e');
  const entries = await ratedFixture(page, 'light', false, snapshot, { reduced: false });
  let draws = 0;
  await page.route('**/api/gacha/actions', (route) => {
    const action = route.request().postDataJSON();
    if (action.action === 'enter') return route.fallback();
    expect(action).toEqual({ action: 'draw', pool_id: 'permanent', quantity: 10 });
    draws++;
    snapshot.tickets.permanent -= 10;
    const draw = {
      id: 'show-one-sr',
      pool_id: 'permanent',
      pool_name: 'Standard',
      created_at: snapshot.server_time,
      items: Array.from({ length: 10 }, (_, i) => ({
        card_id: i === 0 ? 'e-chatgpt' : 'a-claude',
        duplicate: i > 1,
        guarantee: 'none',
      })),
    };
    return route.fulfill({ json: { snapshot, draw } });
  });
  await page.setViewportSize({ width: 393, height: 741 });
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  await page.getByRole('button', { name: /Summon ten/ }).click();
  const scene = page.locator('dialog.gacha-cinema');
  await expect(scene.locator('.gacha-draw-sr-caption')).toBeVisible({ timeout: 10000 });
  const fronts = scene.locator('.gacha-draw-front:visible');
  await expect(fronts).toHaveCount(1);
  await expect(fronts).toContainText('ChatGPT');
  await expect(scene.locator('[data-open="false"] .gacha-draw-back:visible')).toHaveCount(9);
  await scene.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(fronts).toHaveCount(1);
  await scene.getByRole('button', { name: 'Resume' }).click();
  await scene.getByRole('button', { name: 'Skip animation' }).click();
  await expect(fronts).toHaveCount(10);
  await expect(fronts.last()).toContainText('Claude');
  expect(entries()).toBe(1);
  expect(draws).toBe(1);
});

test('a recovered ten-pull names the original pool and price before a fresh draw', async ({
  page,
}) => {
  const snapshot = gachaSnapshot();
  snapshot.tickets.limited = 20;
  snapshot.pools[0].name_en = 'Standard pool';
  await ratedFixture(page, 'light', false, snapshot);
  const calls: { key: string; body: string }[] = [];
  await page.route('**/api/gacha/actions', (route) => {
    const request = route.request(),
      action = request.postDataJSON();
    if (action.action === 'enter') return route.fallback();
    calls.push({ key: request.headers()['idempotency-key'], body: request.postData()! });
    if (calls.length === 1) return route.fulfill({ json: {} });
    snapshot.tickets.limited -= 10;
    const draw = {
      id: 'draw-' + calls.length,
      pool_id: action.pool_id,
      pool_name: 'Previous name',
      created_at: snapshot.server_time,
      items: Array.from({ length: 10 }, (_, i) => ({
        card_id: 'a-chatgpt',
        duplicate: calls.length > 2 || i > 0,
        guarantee: 'none',
      })),
    };
    return route.fulfill({ json: { snapshot, draw } });
  });
  await page.setViewportSize({ width: 393, height: 741 });
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=gp_sweet');
  await page.getByRole('button', { name: /Summon ten/ }).click();
  const retry = page.getByRole('button', { name: 'Retry original action' });
  await expect(retry).toBeVisible();
  const standard = page.getByRole('tab', { name: 'Standard pool' });
  await standard.click();
  await retry.press('Enter');
  const results = page.getByRole('dialog', { name: 'Draw results' });
  const again = results.getByRole('button', { name: 'Draw ten more' });
  await expect(again).toHaveAccessibleDescription('Sweet Hide-and-Seek · 10 limited tickets');
  await expect(results.getByText('Sweet Hide-and-Seek', { exact: true })).toBeVisible();
  await again.hover();
  const label = (await pixelContrastSamples(page)).find(
    (sample) => sample.text === 'Draw ten more',
  );
  expect(label?.ratio).toBeGreaterThanOrEqual(4.5);
  const slots = results.getByRole('region', { name: 'All draw results' }).getByRole('button');
  await expect(slots).toHaveCount(10);
  await withEnlargedView(page, 320, 'text', async () => {
    const summary = results.locator('.gacha-draw-summary');
    await expectWholeWords(summary.getByRole('button'));
    await expectControlsInFrame(summary.getByRole('button'), '.gacha-draw-summary');
    const end = await slots.last().boundingBox();
    expect(end!.y + end!.height).toBeLessThanOrEqual((await summary.boundingBox())!.y + 1);
    await slots.last().click();
    await page.getByRole('button', { name: 'Close artwork' }).press('Escape');
    await expect(again).toBeVisible();
    await again.click({ trial: true });
  });
  await slots.last().press('Enter');
  const artwork = page.locator('dialog.gacha-inspect .gacha-art');
  await expect(artwork).toBeVisible();
  for (const [width, height] of [
    [720, 320],
    [680, 280],
    [393, 741],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(artwork).toBeInViewport({ ratio: 0.99 });
    const box = await artwork.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(150);
    expect(box!.height / box!.width).toBeCloseTo(1.5, 1);
  }
  await page.getByRole('button', { name: 'Close artwork' }).press('Escape');
  await expect(slots.last()).toBeFocused();
  expect(calls[0].key).toBeTruthy();
  expect(calls).toEqual([calls[0], calls[0]]);
  expect(JSON.parse(calls[0].body)).toEqual({ action: 'draw', pool_id: 'gp_sweet', quantity: 10 });
  await again.click();
  await expect(again).toHaveCount(0);
  await expect(results.getByText('0 new cards · 10 reunion shards')).toBeVisible();
  await expect.poll(() => calls.length).toBe(3);
  expect(calls[2].key).toBeTruthy();
  expect(calls[2].key).not.toBe(calls[0].key);
  expect(calls[2].body).toEqual(calls[0].body);
  await results.getByRole('button', { name: 'Keep these memories' }).press('Enter');
  await expect(standard).toHaveAttribute('aria-selected', 'true');
  const wallet = page.getByRole('group', { name: 'Ticket balances' });
  await expect(wallet).toBeFocused();
  await expect(wallet).toBeInViewport();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(wallet.getByRole('button').first()).toBeFocused();
  expect(calls).toHaveLength(3);
});

test('a rejected summon explains why beside the controls before opening an exchange', async ({
  page,
}) => {
  const snapshot = gachaSnapshot();
  snapshot.tickets.limited = 1;
  const enters = await ratedFixture(page, 'light', false, snapshot);
  const calls: string[] = [];
  await page.route('**/api/gacha/actions', (route) => {
    const input = route.request().postDataJSON();
    if (input.action === 'enter') return route.fallback();
    calls.push(input.action);
    snapshot.tickets.limited = 0;
    return route.fulfill({ json: { rejection: 'tickets-insufficient' } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=gp_sweet');
  const once = page.getByRole('button', { name: /Summon once/ });
  await expect(once).toBeEnabled();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await once.click();
  const reason = page.getByText(/You need more tickets/);
  await expect(reason).toBeInViewport({ ratio: 1 });
  await expect(once).toHaveAccessibleDescription(/You need more tickets/);
  await expect(once).toBeEnabled();
  const bar = page.locator('.gacha-draw-actions');
  await page.setViewportSize({ width: 680, height: 390 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  await expect(bar).toHaveCSS('position', 'static');
  await page.evaluate(() => {
    document.documentElement.style.removeProperty('font-size');
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(bar).toHaveCSS('position', 'fixed');
  await once.click();
  const buy = page.getByRole('dialog', { name: 'Exchange credits for tickets' });
  await expect(buy).toBeVisible();
  await expect(buy.getByText(/You need more tickets/)).toHaveCount(0);
  await expect(buy.getByRole('tab', { selected: true })).toContainText(/Limited/i);
  expect(calls).toEqual(['draw']);
  expect(enters()).toBe(1);
});

test('a mobile shop keeps the original retry and rejection by the offer', async ({ page }) => {
  const snapshot = gachaSnapshot();
  snapshot.fragments.SSR = 120;
  snapshot.month_used.limited = snapshot.shop.limited_cap;
  const enters = await ratedFixture(page, 'light', false, snapshot);
  const keys: string[] = [];
  await page.route('**/api/gacha/actions', (route) => {
    const request = route.request();
    const input = request.postDataJSON();
    if (input.action === 'enter') return route.fallback();
    expect(input).toMatchObject({
      action: 'redeem',
      product: 'ticket-ssr-unlimited',
      revision: snapshot.shop.revision,
    });
    keys.push(request.headers()['idempotency-key']);
    if (keys.length === 1) return route.fulfill({ json: {} });
    snapshot.fragments.SSR = 0;
    return route.fulfill({ json: { rejection: 'fragments-insufficient' } });
  });

  await page.setViewportSize({ width: 393, height: 660 });
  await page.goto(USER_ORIGIN + '/activities/gacha');
  await page.getByRole('tab', { name: 'Mystery shop' }).click();
  const ssr = page.getByRole('region', { name: 'SSR shard exchange' });
  await ssr.getByRole('button', { name: 'Exchange unlimited' }).click();
  const retry = page.getByRole('button', { name: 'Retry original action' });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await expect(ssr.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await expect(ssr.getByRole('alert')).toContainText('SSR shards · Unlimited · 2 limited tickets');
  expect(keys).toHaveLength(1);
  expect(keys[0]).toBeTruthy();

  await retry.press('Enter');
  await expect(ssr.getByText('Not enough card shards.')).toBeInViewport({ ratio: 1 });
  await expect(retry).toHaveCount(0);
  await expect(ssr.getByRole('button', { name: 'Need more shards' })).toBeDisabled();
  expect(keys).toEqual([keys[0], keys[0]]);
  expect(enters()).toBe(1);
});

for (const action of ['claim', 'check-in', 'limited-check-in'] as const) {
  test(`a mobile reward keeps its retry and refusal in view: ${action}`, async ({ page }) => {
    const snapshot = gachaSnapshot();
    const theme = action === 'claim';
    if (theme) {
      snapshot.visible_themes = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
      for (const character of ['chatgpt', 'claude', 'glm', 'deepseek', 'gemini']) {
        snapshot.owned['g-' + character] = { at: now, source: 'draw' };
      }
    }
    const enters = await ratedFixture(page, 'light', false, snapshot);
    const keys: string[] = [];
    await page.route('**/api/gacha/actions', (route) => {
      const request = route.request();
      const input = request.postDataJSON();
      if (input.action === 'enter') return route.fallback();
      expect(input).toEqual(theme ? { action, theme: 'g' } : { action });
      keys.push(request.headers()['idempotency-key']);
      if (keys.length === 1) return route.fulfill({ json: {} });
      return route.fulfill({
        json: { rejection: theme ? 'theme-incomplete' : 'already-claimed' },
      });
    });

    await page.setViewportSize({ width: 393, height: 660 });
    await page.goto(USER_ORIGIN + '/activities/gacha');
    const verify = async () => {
      if (theme) {
        await page.getByRole('tab', { name: /^Collection/ }).click();
        await page.getByRole('tab', { name: 'Theme memories' }).click();
        await page.getByRole('button', { name: 'Claim reward', exact: true }).click();
      } else {
        await page.setViewportSize({ width: 280, height: 320 });
        await page
          .getByRole('group', { name: 'Daily check-in' })
          .getByRole('button', { name: action === 'check-in' ? /standard/ : /limited/ })
          .click();
      }

      const retry = page.getByRole('button', { name: 'Retry original action' });
      const alert = page.getByRole('alert');
      await expect(retry).toBeInViewport({ ratio: 1 });
      await expect(alert).toBeInViewport({ ratio: 1 });
      await expect(alert).toContainText(
        theme ? 'Origin echo' : action === 'check-in' ? '1 standard ticket' : '1 limited ticket',
      );
      await expectWholeWords(alert);
      expect(keys).toHaveLength(1);
      expect(keys[0]).toBeTruthy();

      if (theme) {
        await page.getByRole('tab', { name: 'Cards', exact: true }).click();
        await page.getByRole('tab', { name: 'Theme memories' }).click();
      } else {
        await page.getByRole('button', { name: 'Review pending action' }).press('Enter');
        await expect(page.getByRole('group', { name: 'Pending action' })).toBeFocused();
      }
      await expect(alert).toBeInViewport({ ratio: 1 });
      await expect(retry).toBeInViewport({ ratio: 1 });
      expect(keys).toHaveLength(1);

      await retry.press('Enter');
      await expect(retry).toHaveCount(0);
      await expect(alert).toContainText(
        theme ? 'Complete this theme' : 'This reward has already been claimed',
      );
      await expect(alert).toBeInViewport({ ratio: 1 });
      await expectWholeWords(alert);
      expect(keys).toEqual([keys[0], keys[0]]);
      expect(enters()).toBe(1);
    };

    if (theme) await verify();
    else await withEnlargedView(page, 280, 'both', verify);
  });
}

for (const quantity of [1, 10]) {
  test(`holding Enter on a ticket exchange does not summon ${quantity} on return`, async ({
    page,
  }) => {
    const snapshot = gachaSnapshot();
    snapshot.credits.general = '2000000';
    snapshot.tickets.permanent = quantity === 1 ? 0 : 3;
    const needed = quantity - snapshot.tickets.permanent;
    const enters = await ratedFixture(page, 'dark', false, snapshot);
    const calls: { action: string; quantity: number }[] = [];
    const keys: string[] = [];
    await page.route('**/api/gacha/actions', (route) => {
      const request = route.request();
      const { action, quantity } = request.postDataJSON();
      if (action === 'enter') return route.fallback();
      calls.push({ action, quantity });
      keys.push(request.headers()['idempotency-key']);
      if (action !== 'buy') return route.fulfill({ json: { rejection: 'pool-closed' } });
      snapshot.tickets.permanent += quantity;
      return route.fulfill({ json: { snapshot } });
    });
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
    const summon = page.getByRole('button', {
      name: quantity === 1 ? /^Summon once/ : /^Summon ten/,
    });
    await summon.press('Enter');
    const buy = page.getByRole('dialog', { name: 'Exchange credits for tickets' });
    await expect(buy.getByRole('textbox')).toHaveValue(String(needed));
    await buy.getByRole('button', { name: /^Exchange for / }).focus();
    await page.keyboard.down('Enter');
    try {
      await expect(buy).toBeHidden();
      await expect(summon).toBeFocused();
      // The key is still down when the original summon button becomes actionable.
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
    } finally {
      await page.keyboard.up('Enter');
    }
    await expect(summon).toBeFocused();
    expect(calls).toEqual([{ action: 'buy', quantity: needed }]);

    await page.keyboard.press('Enter');
    await expect.poll(() => calls.length).toBe(2);
    expect(calls[1]).toEqual({ action: 'draw', quantity });
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
    expect(enters()).toBe(1);
  });
}

test('holding Enter to close the exchange does not reopen it', async ({ page }) => {
  const enters = await ratedFixture(page, 'light');
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  const wallet = page.getByTitle('Buy standard tickets');
  await wallet.press('Enter');
  const buy = page.getByRole('dialog', { name: 'Exchange credits for tickets' });
  await buy.getByRole('button', { name: 'Close' }).focus();
  await page.keyboard.down('Enter');
  try {
    await expect(wallet).toBeFocused();
    await page.keyboard.down('Enter');
  } finally {
    await page.keyboard.up('Enter');
  }
  await expect(wallet).toBeFocused();
  await expect(buy).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(buy).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(wallet).toBeFocused();
  expect(enters()).toBe(1);
});

async function expectTicketControlVisible(control: Locator) {
  await expect
    .poll(() =>
      control.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        return [rect.top + 3, rect.bottom - 3].every((y) =>
          el.contains(document.elementFromPoint(x, y)),
        );
      }),
    )
    .toBe(true);
}
for (const close of [true, false]) {
  test(`retrying an unconfirmed exchange ${close ? 'after closing the dialog' : 'in the dialog'} keeps the balance visible`, async ({
    page,
  }) => {
    const snapshot = gachaSnapshot();
    snapshot.tickets.permanent = 0;
    const enters = await ratedFixture(page, 'light', false, snapshot);
    const calls: { key: string; body: string }[] = [];
    await page.route('**/api/gacha/actions', (route) => {
      const request = route.request();
      if (request.postDataJSON().action === 'enter') return route.fallback();
      calls.push({ key: request.headers()['idempotency-key'], body: request.postData()! });
      if (calls.length === 1) return route.abort('failed');
      snapshot.tickets.permanent = 1;
      return route.fulfill({ json: { snapshot } });
    });
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
    await page.getByRole('button', { name: /^Summon once/ }).press('Enter');
    const buy = page.getByRole('dialog', { name: 'Exchange credits for tickets' });
    await buy.getByRole('button', { name: 'Exchange for 1 ticket', exact: true }).press('Enter');
    const details = page.getByRole('group', { name: 'Pending action' });
    const retry = page.getByRole('button', { name: 'Retry original action' });
    for (const open of close ? [true, false] : [true]) {
      if (!open) {
        await page.keyboard.press('Escape');
        await expect(buy).toBeHidden();
      }
      await expect(details).toBeFocused();
      await expect(details).toContainText('1 standard ticket');
      await expect(details).toBeInViewport({ ratio: 1 });
      await expect(retry).toBeInViewport({ ratio: 1 });
      await expectTicketControlVisible(retry);
      expect(calls).toHaveLength(1);
    }
    await page.keyboard.press('Tab');
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');
    const wallet = page.getByRole('group', { name: 'Ticket balances' });
    await expect(wallet).toBeFocused();
    await expectTicketControlVisible(wallet.getByRole('button').first());
    expect(calls[0].key).toBeTruthy();
    expect(JSON.parse(calls[0].body)).toMatchObject({
      action: 'buy',
      ticket: 'permanent',
      quantity: 1,
    });
    expect(calls).toEqual([calls[0], calls[0]]);
    expect(enters()).toBe(1);
  });
}

test('a ticket receipt leaves the purchased balance visible at high zoom', async ({ page }) => {
  const snapshot = gachaSnapshot();
  snapshot.tickets.limited = 0;
  snapshot.credits.general = '4000000';
  await ratedFixture(page, 'light', false, snapshot);
  const calls: string[] = [];
  await page.route('**/api/gacha/actions', (route) => {
    const request = route.request();
    const input = request.postDataJSON();
    if (input.action === 'enter') return route.fallback();
    expect(input).toMatchObject({ action: 'buy', ticket: 'limited', quantity: 10 });
    calls.push(request.headers()['idempotency-key']);
    if (calls.length === 1) return route.abort('failed');
    snapshot.tickets.limited = 10;
    return route.fulfill({ json: { snapshot } });
  });
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=permanent');
  const ticket = page.getByTitle('Buy limited tickets');
  await expect(ticket).toBeEnabled();
  await withEnlargedView(page, 393, 'both', async () => {
    await page.setViewportSize({ width: 393, height: 741 });
    await ticket.press('Enter');
    const buy = page.getByRole('dialog', { name: 'Exchange credits for tickets' });
    await buy.getByRole('button', { name: 'Exchange for 10 tickets', exact: true }).press('Enter');
    await expect(page.getByRole('group', { name: 'Pending action' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(buy).toBeHidden();
    await page.getByRole('button', { name: 'Retry original action' }).press('Enter');
    const receipt = page.getByRole('status').filter({ hasText: 'Tickets added' });
    await expect(receipt).toBeVisible();
    await expect(page.getByRole('group', { name: 'Ticket balances' })).toBeFocused();
    await expect(ticket).toContainText('10');
    await expect
      .poll(
        async () => {
          const notice = await receipt.boundingBox();
          if (!notice) return false;
          const balances = page.locator('.gacha-wallet button');
          const conflicts = await balances.evaluateAll(
            (buttons, zone) =>
              buttons.filter((button) => {
                const rect = button.getBoundingClientRect();
                return rect.top < zone.y + zone.height && rect.bottom > zone.y;
              }).length,
            notice,
          );
          return conflicts === 0;
        },
        { timeout: 2300 },
      )
      .toBe(true);
    await expectTicketControlVisible(ticket);
    await expect(receipt).toBeInViewport({ ratio: 1 });
    await expectWholeWords(receipt);
  });
  expect(calls[0]).toBeTruthy();
  expect(calls).toEqual([calls[0], calls[0]]);
});

test('a mobile exchange shows the rejection when the form returns from its busy state', async ({
  page,
}) => {
  const snapshot = gachaSnapshot();
  snapshot.credits.general = '2000000';
  const enters = await ratedFixture(page, 'dark', false, snapshot);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let purchases = 0;
  await page.route('**/api/gacha/actions', async (route) => {
    const input = route.request().postDataJSON();
    if (input.action === 'enter') return route.fallback();
    expect(input).toMatchObject({ action: 'buy', ticket: 'permanent', quantity: 10 });
    purchases++;
    await wait;
    return route.fulfill({ json: { rejection: 'credits-insufficient' } });
  });
  await page.setViewportSize({ width: 390, height: 656 });
  await page.goto(USER_ORIGIN + '/activities/gacha');
  await page.getByTitle('Buy standard tickets').click();
  const buy = page.getByRole('dialog', { name: 'Exchange credits for tickets' });
  await buy.getByRole('button', { name: 'Exchange for 10 tickets' }).click();
  await expect(buy.getByText(/Exchanging tickets/)).toBeVisible();
  release();
  const why = buy.getByText(/Not enough credits for this quantity/);
  await expect(why).toBeInViewport({ ratio: 1 });
  const count = buy.getByRole('textbox', { name: 'Quantity' });
  await expect(count).toHaveValue('10');
  await count.fill('8');
  await expect(why).toHaveCount(0);
  expect(purchases).toBe(1);
  expect(enters()).toBe(1);
});

scrollbarTest(
  'closing a card keeps the original row in view across grid breakpoints',
  async ({ page }) => {
    const state = gachaSnapshot();
    state.visible_themes = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    state.owned['g-deepseek'] = { source: 'draw', at: state.server_time };
    const enters = await ratedFixture(page, 'light', false, state);
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto(USER_ORIGIN + '/activities/gacha');
    await page.getByRole('tab', { name: /^Collection/ }).click();
    for (const name of [/Slow afternoons · DeepSeek/, /Origin echo · DeepSeek/]) {
      const card = page.getByRole('button', { name });
      await card.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await card.press('Enter');
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
      await expect(card).toBeFocused();
      await expect(card).toBeInViewport({ ratio: 0.9 });
    }
    expect(enters()).toBe(1);
  },
);

test('a keyboard user returns to the card after replaying a memory', async ({ page }) => {
  const state = gachaSnapshot();
  state.visible_themes.push('n');
  state.owned['n-gemini'] = { at: state.server_time, source: 'draw' };
  const enters = await ratedFixture(page, 'dark', false, state);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(USER_ORIGIN + '/activities/gacha');
  await page.getByRole('tab', { name: /^Collection/ }).click();
  const card = page.getByRole('button', { name: /Across the Mirror Sea · Gemini/ });
  await card.press('Enter');
  await page.getByRole('button', { name: 'Replay reunion' }).press('Enter');
  const replay = page.locator('.gacha-cinema');
  const check = async () => {
    const caption = replay.locator('.gacha-cinema__caption');
    await expect(caption).toBeVisible();
    await expectWholeWords(replay.locator('header h2, footer button, .gacha-cinema__quote'));
    const top = await replay.locator('header').evaluate((el) => el.getBoundingClientRect().bottom);
    const bottom = await replay.locator('footer').evaluate((el) => el.getBoundingClientRect().top);
    const bounds = await caption.evaluate((el) => el.getBoundingClientRect().toJSON());
    expect(bounds.top).toBeGreaterThanOrEqual(top - 1);
    expect(bounds.bottom).toBeLessThanOrEqual(bottom + 1);
    await expectControlsInFrame(replay.locator('footer button'), 'footer');
  };
  await page.setViewportSize({ width: 720, height: 320 });
  await check();
  await withEnlargedView(page, 280, 'both', async () => {
    await check();
    await page.setViewportSize({ width: 741, height: 393 });
    const art = replay.locator('.gacha-cinema__art img');
    const portrait = (await art.boundingBox())!;
    expect(portrait.height / portrait.width).toBeCloseTo(1.5, 1);
    const caption = (await replay.locator('.gacha-cinema__caption').boundingBox())!;
    expect(portrait.y + portrait.height / 3).toBeLessThan(caption.y);
    await page.setViewportSize({ width: 280, height: 840 });
    const pause = replay.getByRole('button', { name: 'Pause', exact: true });
    const resume = replay.getByRole('button', { name: 'Resume', exact: true });
    const status = replay.locator('footer [aria-live]');
    await pause.focus();
    try {
      await page.keyboard.down('Enter');
      await expect(resume).toBeFocused();
      await page.keyboard.down('Enter');
      await expect(status).toHaveText('1 / 1 · Paused');
    } finally {
      await page.keyboard.up('Enter');
    }
    await expectWholeWords(replay.locator('footer button'));
    await replay.locator('.gacha-cinema__quote').click();
    await expect(status).toHaveText('1 / 1 · Paused');
    await resume.press('Enter');
    await expect(status).toHaveText('1 / 1 · Click anywhere to continue');
    await replay.getByRole('button', { name: 'Close replay' }).click();
  });
  await expect(card).toBeFocused();
  await expect(card).toBeInViewport();
  expect(enters()).toBe(1);
});

test('draw buttons keep the action and ticket type readable when enlarged', async ({ page }) => {
  const enters = await ratedFixture(page, 'dark');
  await page.goto(USER_ORIGIN + '/activities/gacha?pool=gp_sweet');
  const draws = page.locator('.gacha-draw-actions button');
  await expect(draws).toHaveCount(2);
  for (const width of [320, 414, 912, 1152]) {
    await withEnlargedView(page, width, 'both', async () => {
      await expectWholeWords(draws);
      await expectControlsInFrame(draws, '.gacha-draw-actions');
    });
  }
  expect(enters()).toBe(1);
});

test('ticket totals, tabs and pool controls stay inside a narrow gacha page', async ({ page }) => {
  await page.setViewportSize({ width: 305, height: 568 });
  await ratedFixture(page, 'light');
  await page.goto(USER_ORIGIN + '/activities/gacha');
  await expect(page.locator('.gacha-wallet button')).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  for (const size of [16, 32]) {
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size + 'px';
    }, size);
    const cropped = await page.locator('.gacha-shell').evaluate((shell) => {
      const banner = shell.querySelector('.gacha-banner')!.getBoundingClientRect();
      const frame = shell.getBoundingClientRect();
      const controls = shell.querySelectorAll<HTMLElement>(
        '.gacha-wallet button, .gacha-topbar [role=tab], .gacha-checkins button, .gacha-character-picker button, .gacha-banner h2, .gacha-home-bottom button',
      );
      return Array.from(controls).flatMap((el) => {
        const box = el.getBoundingClientRect();
        const edge = el.closest('.gacha-banner') ? banner : frame;
        const croppedText =
          !el.closest('.gacha-character-picker') && el.scrollWidth > el.clientWidth + 1;
        return croppedText || box.left < edge.left - 1 || box.right > edge.right + 1
          ? [el.innerText || el.title]
          : [];
      });
    });
    expect(cropped).toEqual([]);
    const bar = page.locator('.gacha-draw-actions');
    await expect(bar).toHaveCSS('position', size === 32 ? 'static' : 'fixed');
    if (size === 32) {
      for (const button of await page
        .locator('.gacha-draw-actions button, .gacha-collection-summary button')
        .all()) {
        await button.evaluate((node) =>
          node.scrollIntoView({ block: 'center', behavior: 'instant' }),
        );
        await expect(button).toBeInViewport({ ratio: 1 });
        await button.click({ trial: true });
        const top = await page.locator('.site-header').boundingBox();
        expect((await button.boundingBox())!.y).toBeGreaterThanOrEqual(top!.y + top!.height - 1);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    for (const button of await page.locator('.gacha-wallet button').all()) {
      await button.click();
      const dialog = page.getByRole('dialog', { name: 'Exchange credits for tickets' });
      await expect(dialog).toBeVisible();
      const close = dialog.getByRole('button', { name: 'Close', exact: true });
      // Clicking would scroll an off-screen control into view before testing it.
      await expectDialogFit(dialog);
      await expect(close).toBeInViewport({ ratio: 1 });
      const other = await dialog.getByRole('tab', { selected: false }).innerText();
      await dialog.getByRole('tab', { selected: true }).press('ArrowRight');
      await expect(dialog.getByRole('tab', { selected: true })).toHaveText(other);
      await dialog.getByRole('textbox', { name: 'Quantity' }).fill('100');
      await expect(dialog.locator('dd').last()).toHaveText('1,000,000 credits');
      await expect(dialog.getByRole('button', { name: 'Not enough credits' })).toBeDisabled();
      await expectDialogFit(dialog);
      await withEnlargedView(page, 320, 'both', async () => {
        await expectDialogFit(dialog);
        await expectWholeWords(dialog.locator('dt, [role=tab], .nb-btn--primary'));
      });
      await close.click();
      await expect(dialog).toBeHidden();
    }
  }
  await page.setViewportSize({ width: 568, height: 320 });
  const actions = page.locator('.gacha-draw-actions');
  await expect(actions).toHaveCSS('position', 'static');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(actions).toBeInViewport();
});

const dateParts = '\\d{1,2}:\\d\\d(?:\\s*[AP]M)?|\\d+';

for (const theme of ['light', 'dark'] as const) {
  scrollbarTest(`draw history keeps small labels readable in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 800 });
    const cards = ['g-deepseek', 'f-gemini', 'c-glm', 'a-claude', 'l-chatgpt'];
    const snapshot = gachaSnapshot();
    snapshot.visible_themes.push('f', 'c', 'a', 'l');
    for (const id of cards) snapshot.owned[id] = { at: now, source: 'draw' };
    await ratedFixture(page, theme, false, snapshot);
    await page.route('**/api/gacha/history**', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: 'recent',
              pool_id: 'permanent',
              pool_name: 'Perpetual intelligence',
              created_at: now,
              items: cards.map((card_id, i) => ({ card_id, duplicate: i > 1, guarantee: 'none' })),
            },
          ],
        },
      }),
    );
    await page.goto(USER_ORIGIN + '/activities/gacha');
    await page.getByRole('button', { name: 'History', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Draw history' });
    await expect(dialog.locator('.gacha-rarity')).toHaveText(['SSR', 'SR', 'R', 'N', 'SP']);
    await expect(dialog.locator('article button').last()).toBeInViewport({ ratio: 1 });
    const time = await dialog.locator('article time').innerText();
    const samples = await pixelContrastSamples(page);
    const labels = samples.filter(
      (sample) =>
        sample.selector.includes('gacha-rarity') || ['NEW', '+1 shard'].includes(sample.text),
    );
    const parts = samples.filter((sample) => sample.selector.includes('gacha-date-part'));
    expect(labels).toHaveLength(10);
    expect(
      parts
        .map((part) => part.text)
        .join('')
        .replace(/\s+/gu, ''),
    ).toBe(time.replace(/\s+/gu, ''));
    expect([...labels, ...parts].filter((sample) => sample.ratio < 4.5)).toEqual([]);

    await withEnlargedView(page, 280, 'both', async () => {
      await expectWholeWords(dialog.locator('article time'), dateParts);
      await expectWholeWords(dialog.locator('article h3'));
      const row = dialog.locator('article button').nth(1);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(row).toBeFocused();
      await expect(row).toBeInViewport({ ratio: 0.99 });
      await expect(row).toHaveCSS('outline-style', 'solid');
      const ring = await row.evaluate((el) => {
        const style = getComputedStyle(el);
        const paper = getComputedStyle(el.closest('dialog')!).backgroundColor;
        const light = (color: string) => {
          const [r, g, b] = color.match(/\d+/g)!.map((part) => {
            const c = Number(part) / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const a = light(paper),
          b = light(style.outlineColor);
        return {
          ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
          width: parseFloat(style.outlineWidth),
          offset: parseFloat(style.outlineOffset),
        };
      });
      expect(ring.width).toBeGreaterThanOrEqual(2);
      expect(ring.offset + ring.width).toBeLessThanOrEqual(0);
      expect(ring.ratio).toBeGreaterThanOrEqual(3);
      await expectWholeWords(dialog.locator('article button'));
      await page.keyboard.press('Enter');
      await expect(page.locator('.gacha-spotlight')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(row).toBeFocused();
      await expect(row).toBeInViewport({ ratio: 0.99 });
    });
  });
}

test('a zoomed history retry keeps the current page, new cards and focus inside the dialog', async ({
  page,
}) => {
  const snapshot = gachaSnapshot();
  snapshot.visible_themes.push('a');
  snapshot.owned['a-chatgpt'] = { at: now, source: 'draw' };
  snapshot.owned['a-claude'] = { at: now, source: 'draw' };
  const entries = await ratedFixture(page, 'dark', false, snapshot);
  const history: string[] = [];
  await page.route('**/api/gacha/history**', (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor') ?? 'start';
    history.push(cursor);
    if (history.length === 2)
      return route.fulfill({
        status: 503,
        json: { error: { code: 'service_unavailable', message: 'Try again.' } },
      });
    return route.fulfill({
      json: {
        items: [
          {
            id: cursor,
            pool_name: cursor === 'start' ? 'New pool' : 'Earlier pool',
            pool_id: 'permanent',
            created_at: now,
            items: [
              { card_id: 'a-chatgpt', duplicate: false, guarantee: 'none' },
              { card_id: 'a-claude', duplicate: true, guarantee: 'none' },
            ],
          },
        ],
        next_cursor: cursor === 'start' ? 'earlier' : undefined,
      },
    });
  });
  await page.goto(USER_ORIGIN + '/activities/gacha');
  const open = page.getByRole('button', { name: 'History', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Draw history' });
  const cards = dialog.locator('article button');
  await expect(cards).toHaveCount(2);
  await withEnlargedView(page, 320, 'both', async () => {
    await expectDialogFit(dialog);
    await dialog.getByRole('button', { name: 'Load more' }).press('Enter');
    const retry = dialog.getByRole('button', { name: 'Retry' });
    await expect(retry).toBeFocused();
    await expectDialogFit(dialog);
    await expectWholeWords(dialog.getByRole('alert'));
    await retry.press('Enter');
    await expect(cards).toHaveCount(4);
    await expect(cards.nth(2)).toBeFocused();
    expect(history).toEqual(['start', 'earlier', 'earlier']);
    await expectDialogFit(dialog);
    await cards.nth(2).press('Enter');
    const detail = page.locator('.gacha-spotlight');
    await expect(detail).toBeVisible();
    await expectDialogFit(detail);
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(cards.nth(2)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });
  expect(entries()).toBe(1);
});

test('rates and sound previews fit the open dialog at narrow widths', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await ratedFixture(page, 'light', true);
  await page.goto(USER_ORIGIN + '/activities/gacha');
  await expect(page.locator('.gacha-wallet button')).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  for (const font of [16, 32]) {
    await page.evaluate((font) => {
      document.documentElement.style.fontSize = font + 'px';
    }, font);
    await page.getByRole('button', { name: 'Rules', exact: true }).click();
    const rates = page.getByRole('dialog', { name: 'Rates and activity rules' });
    await expect(rates.locator('.gacha-rates strong')).toHaveCount(4);
    await expectDialogFit(rates);
    await page.keyboard.press('Escape');
    await expect(rates).toBeHidden();
    await page.getByRole('button', { name: 'Sound & motion', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Sound & motion' });
    await settings.locator('summary').filter({ hasText: 'Listen to reveal sounds' }).click();
    await expect(settings.getByRole('button', { name: 'Theme unlock' })).toBeVisible();
    await expectDialogFit(settings);
    await withEnlargedView(page, 320, 'both', async () => {
      await expectDialogFit(settings);
      await expectWholeWords(
        settings.locator('summary, .nb-toggle__text strong, button:not([aria-label])'),
      );
    });
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(settings).toBeHidden();
  }
});

async function expectBlurred(cover: Locator) {
  const image = cover.locator('img');
  await expect(image).toBeVisible();
  await expect
    .poll(() =>
      image.evaluate((node) => {
        const blur = getComputedStyle(node).filter.match(/blur\(([\d.]+)px\)/);
        return Number(blur?.[1] ?? 0);
      }),
    )
    .toBeGreaterThan(0);
}

for (const theme of ['light', 'dark'] as const)
  for (const width of [1440, 390]) {
    test(`gacha entrances and direct pool navigation ${theme} ${width}`, async ({ page }) => {
      const guard = collectConsoleViolations(page);
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.clock.setFixedTime(new Date(now * 1000));
      await page.addInitScript(
        ({ theme }) => {
          localStorage.setItem('nb.lang', 'zh');
          localStorage.setItem('nb.theme', theme);
          localStorage.setItem(
            'nb.gacha.preferences',
            JSON.stringify({ music: false, sound: false, reduced: true }),
          );
        },
        { theme },
      );
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      await page.route('**/api/events', (route) =>
        route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' }),
      );
      await page.route('**/api/activities', (route) => route.fulfill({ json: loanActivity() }));
      await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));
      let enabled = false;
      await page.route('**/api/gacha/entry', (route) =>
        route.fulfill({ json: { enabled, entered: false, pools: enabled ? entrances : [] } }),
      );
      const snapshot = {
        visible_themes: ['a', 'g', 'i', 'l'],
        tickets: { permanent: 10, limited: 10 },
        fragments: { N: 0, R: 0, SR: 0, SSR: 0 },
        credits: { general: '-1', game: '10000' },
        owned: {},
        pity: {},
        newcomer: true,
        checked_in: false,
        limited_checked_in: false,
        claimed: [],
        redeemed: [],
        month_used: { permanent: 0, limited: 0 },
        donation: '0',
        server_time: now,
        time_zone: 'UTC+08:00',
        pools: [
          {
            id: 'permanent',
            name: '永续智能',
            kind: 'permanent',
            cover: 'permanent',
            featured: [],
            starts_at: null,
            ends_at: null,
          },
          ...entrances.map((pool) => ({ ...pool, kind: 'limited' })),
        ].map((pool) => ({
          ...pool,
          group: pool.id,
          rules: defaultRules,
          paused: false,
          published: true,
          revision: 1,
          rates: [0.51317544, 0.32656619, 0.13817568, 0.02208269],
        })),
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
      await page.route('**/api/gacha/state', (route) => route.fulfill({ json: snapshot }));
      let enters = 0;
      await page.route('**/api/gacha/actions', (route) => {
        const { action } = route.request().postDataJSON();
        if (action === 'enter') enters++;
        else if (action === 'check-in') {
          snapshot.checked_in = true;
          snapshot.tickets.permanent++;
        } else if (action === 'limited-check-in') {
          snapshot.limited_checked_in = true;
          snapshot.tickets.limited++;
        } else throw new Error('Unexpected action ' + action);
        return route.fulfill({ json: { snapshot } });
      });
      await page.goto(USER_ORIGIN + '/activities');
      await expect(page.locator('.loan-card')).toBeVisible();
      await expect(page.locator('.gacha-entry, .gacha-pool-entry')).toHaveCount(0);
      expect(enters).toBe(0);
      enabled = true;
      await page.reload();
      const main = page.locator('.gacha-entry');
      await expect(main).toBeVisible();
      await expect(page.locator('.gacha-pool-entry')).toHaveCount(2);
      const grid = (await page.locator('.economy-activities-grid').boundingBox())!;
      const loan = (await page.locator('.loan-card').boundingBox())!;
      const entry = (await main.boundingBox())!;
      expect(entry.y).toBeGreaterThanOrEqual(loan.y + loan.height);
      expect(Math.abs(entry.x - grid.x)).toBeLessThan(2);
      expect(Math.abs(entry.width - grid.width)).toBeLessThan(2);
      await expect(main.locator('img')).toHaveAttribute(
        'src',
        /^\/assets\/gacha\/covers\/permanent\.webp\?v=[0-9a-f]{16}$/,
      );
      await expect(main).toContainText('捐赠回馈');
      await expect(main).toContainText('主题装扮');
      await expect(main).not.toContainText('限定奖池');
      const special = page
        .locator('.gacha-pool-entry')
        .filter({ has: page.getByRole('heading', { name: '星月神话', exact: true }) });
      await expect(special).toContainText('ChatGPT');
      await expect(special.locator('.gacha-pool-entry__schedule')).toBeVisible();
      await expect(page.locator('.gacha-pool-entry__featured').first()).toContainText(
        '万象化身·DeepSeek和万象化身·Gemini',
      );
      if (width === 390) {
        await withEnlargedView(page, 280, 'both', async () => {
          const open = main.getByRole('link', { name: '开启星光收藏册' });
          await expectControlsInFrame(open, '.gacha-entry');
          await expectWholeWords(main.locator('h2, a'), '抽卡模拟器|开启|星光收藏册');
          await expectWholeWords(
            page.locator('.gacha-pool-entry .limited-entry__copy'),
            '夏夜花火|星月神话|万象化身|[a-zA-Z]{3,}|[0-9]{2,}',
          );
          await open.click({ trial: true });
        });
      }
      await expect(special.locator('img')).toHaveAttribute(
        'src',
        /^\/assets\/gacha\/covers\/l\.webp\?v=[0-9a-f]{16}$/,
      );
      expect(enters).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      if (process.env.NONBIRI_VISUAL_DIR) {
        await page.screenshot({
          path: resolve(process.env.NONBIRI_VISUAL_DIR, `gacha-entries-${theme}-${width}.png`),
          fullPage: true,
        });
      }
      await special.click();
      await expect(page).toHaveURL(USER_ORIGIN + '/activities/gacha?pool=gp_celestial');
      await expect(page.locator('#gacha-pool-title')).toHaveText('星月神话');
      expect(enters).toBe(1);
      async function checkDailyTickets() {
        if (width !== 390) return;
        await withEnlargedView(page, 320, 'both', async () => {
          const checks = page.locator('.gacha-checkins button');
          await expectWholeWords(checks, '签到|常驻券|限定券|已领取|[+]1');
          await expectControlsInFrame(checks, '.gacha-checkins');
        });
      }
      await checkDailyTickets();
      await page.getByRole('button', { name: '签到 · 常驻券 +1', exact: true }).click();
      await expect(page.getByRole('button', { name: '常驻券已领取', exact: true })).toBeDisabled();
      await checkDailyTickets();
      await page.getByRole('button', { name: '签到 · 限定券 +1', exact: true }).click();
      await expect(page.getByRole('button', { name: '限定券已领取', exact: true })).toBeDisabled();
      await checkDailyTickets();
      expect(snapshot.tickets).toEqual({ permanent: 11, limited: 11 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      if (process.env.NONBIRI_VISUAL_DIR) {
        await page.screenshot({
          path: resolve(process.env.NONBIRI_VISUAL_DIR, `gacha-daily-${theme}-${width}.png`),
          fullPage: true,
        });
        await page.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            `gacha-daily-${theme}-${width}-viewport.png`,
          ),
        });
      }
      guard.assertNone();
      await page.getByTitle('兑换常驻抽奖券', { exact: true }).click();
      const purchase = page.getByRole('dialog', { name: '兑换抽奖券' });
      const quantity = purchase.getByLabel('兑换数量');
      for (const wrong of ['101', '1e2', '2.5', '', '0']) {
        await quantity.fill(wrong);
        await quantity.press('Tab');
        await expect(quantity).toHaveValue(wrong);
        await expect(purchase.getByRole('button', { name: '请检查张数' })).toBeDisabled();
      }
      await quantity.fill('1');
      await expect(purchase).toContainText('-1 积分');
      await expect(purchase.getByRole('button', { name: '兑换 1 张' })).toBeEnabled();
      await purchase.getByRole('tab', { name: '限定抽奖券' }).click();
      await expect(purchase.getByRole('button', { name: '积分不足' })).toBeDisabled();
      if (process.env.NONBIRI_VISUAL_DIR) {
        await page.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            `gacha-negative-wallet-${theme}-${width}.png`,
          ),
        });
      }
      guard.assertNone();
    });
  }

async function expectCoverTextInFrame(cover: Locator) {
  const copy = cover.locator(
    '.gacha-pool-entry__hint, .nb-artwork-placeholder > :is(strong, small)',
  );
  await expectControlsInFrame(copy, '.limited-entry__cover');
  await expectWholeWords(copy);
  const bounds = (await cover.boundingBox())!;
  expect(bounds.height).toBeGreaterThanOrEqual((bounds.width * 9) / 16 - 1);
  expect(
    await copy.evaluateAll((parts) =>
      parts.every((part) => {
        const frame = part.closest('.limited-entry__cover')!.getBoundingClientRect();
        const box = part.getBoundingClientRect();
        return box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1;
      }),
    ),
  ).toBe(true);
}

for (const theme of ['light', 'dark'] as const)
  for (const width of [1440, 390]) {
    test(`rated gacha cover toggles without navigation ${theme} ${width}`, async ({ page }) => {
      const guard = collectConsoleViolations(page);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const enters = await ratedFixture(page, theme);
      await page.goto(USER_ORIGIN + '/activities');
      const entry = page.locator('.gacha-pool-entry').filter({
        has: page.getByRole('heading', { name: ratedEntrance.name_en, exact: true }),
      });
      const cover = entry.getByRole('button');
      const text = entry.getByRole('link');
      await expect(cover).toHaveAccessibleName('Reveal R-18 cover: ' + ratedEntrance.name_en);
      await expect(cover).toHaveAttribute('aria-pressed', 'false');
      await expect(cover.locator('img')).toHaveAttribute('src', '/assets/gacha/covers/s.webp');
      await expectBlurred(cover);
      await expectCoverTextInFrame(cover);
      await expect(entry.locator('.gacha-pool-entry__hint')).toBeVisible();
      await expect(entry.locator('.gacha-pool-entry__featured')).toHaveText(
        'Limited cards: Sweet Hide-and-Seek · ChatGPT and Sweet Hide-and-Seek · Claude',
      );
      await expect(text).toHaveAttribute('href', '/activities/gacha?pool=' + ratedEntrance.id);
      if (width === 390) {
        await withEnlargedView(page, 320, 'both', async () => {
          await expectCoverTextInFrame(cover);
          const home = page.locator('.gacha-entry');
          await expectControlsInFrame(home.getByRole('link'), '.gacha-entry');
          await expectWholeWords(home.locator('.gacha-entry__body'));
          await expectWholeWords(text);
          await expectBlurred(cover);
        });
      }
      if (process.env.NONBIRI_VISUAL_DIR) {
        await entry.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            `gacha-rated-blurred-${theme}-${width}.png`,
          ),
        });
      }
      await cover.click();
      await expect(cover).toHaveAttribute('aria-pressed', 'true');
      await expect(cover).toHaveAccessibleName('Blur R-18 cover: ' + ratedEntrance.name_en);
      await expect(cover.locator('img')).toHaveCSS('filter', 'none');
      if (process.env.NONBIRI_VISUAL_DIR) {
        await entry.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            `gacha-rated-revealed-${theme}-${width}.png`,
          ),
        });
      }
      await expect(page).toHaveURL(USER_ORIGIN + '/activities');
      expect(enters()).toBe(0);
      await cover.press('Enter');
      await expect(cover).toHaveAttribute('aria-pressed', 'false');
      await expectBlurred(cover);
      await expect(page).toHaveURL(USER_ORIGIN + '/activities');
      expect(enters()).toBe(0);
      await cover.click();
      await expect(cover).toHaveAttribute('aria-pressed', 'true');
      await page.reload();
      await expect(cover).toHaveAttribute('aria-pressed', 'false');
      await expectBlurred(cover);
      expect(enters()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await cover.click();
      await expect(cover).toHaveAttribute('aria-pressed', 'true');
      await text.focus();
      await expect(text).toBeFocused();
      await text.press('Enter');
      await expect(page).toHaveURL(USER_ORIGIN + '/activities/gacha?pool=' + ratedEntrance.id);
      await expect(page.locator('#gacha-pool-title')).toHaveText(ratedEntrance.name_en);
      expect(enters()).toBe(1);
      await page.getByRole('link', { name: 'Back to activities', exact: true }).click();
      await expect(page).toHaveURL(USER_ORIGIN + '/activities');
      await expect(cover).toHaveAttribute('aria-pressed', 'false');
      await expectBlurred(cover);
      expect(enters()).toBe(1);
      guard.assertNone();
    });
  }

test('disabled R-18 policy keeps the banner placeholder while its text link still opens the pool', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  const enters = await ratedFixture(page, 'dark', true);
  await page.goto(USER_ORIGIN + '/activities');
  const entry = page.locator('.gacha-pool-entry').filter({
    has: page.getByRole('heading', { name: ratedEntrance.name_en, exact: true }),
  });
  const cover = entry.getByRole('button');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await expect(cover).toBeDisabled();
    await expect(cover).toHaveAccessibleName('R-18 cover unavailable: ' + ratedEntrance.name_en);
    await expect(cover).toHaveAttribute('aria-pressed', 'false');
    await expect(cover.locator('.nb-artwork-placeholder')).toBeVisible();
    await expect(entry.locator('img')).toHaveCount(0);
    await cover.evaluate((button: HTMLButtonElement) => button.click());
    await expect(cover).toHaveAttribute('aria-pressed', 'false');
    await expect(entry.locator('img')).toHaveCount(0);
    await expect(page).toHaveURL(USER_ORIGIN + '/activities');
    expect(enters()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await withEnlargedView(page, 280, 'both', async () => {
    await expectCoverTextInFrame(cover);
    await expect(cover).toBeDisabled();
    await expect(entry.locator('img')).toHaveCount(0);
  });
  await entry.getByRole('link').click();
  await expect(page).toHaveURL(USER_ORIGIN + '/activities/gacha?pool=' + ratedEntrance.id);
  await expect(page.locator('#gacha-pool-title')).toHaveText(ratedEntrance.name_en);
  await expect(page.locator('.gacha-banner__art img')).toHaveCount(0);
  await page
    .getByRole('tab', { name: /^Collection/ })
    .first()
    .click();
  const blocked = page.locator('.gacha-catalog .gacha-card:has(.nb-artwork-placeholder)');
  await expect(blocked).toHaveCount(2);
  for (const width of [390, 320]) {
    const inspect = async () => {
      await expect(blocked.locator('img')).toHaveCount(0);
      const notices = blocked.locator('.nb-artwork-placeholder small');
      await expectControlsInFrame(notices, '.gacha-card');
      const covered = await notices.evaluateAll(
        (nodes) =>
          nodes.filter((note) => {
            const tile = note.closest('.gacha-card')!;
            const box = note.getBoundingClientRect();
            const badge = tile.querySelector('.nb-artwork-badge')!.getBoundingClientRect();
            const caption = tile.querySelector('.gacha-card__footer')!.getBoundingClientRect();
            return box.height === 0 || box.top < badge.bottom - 1 || box.bottom > caption.top + 1;
          }).length,
      );
      expect(covered).toBe(0);
    };
    if (width === 320) await withEnlargedView(page, width, 'both', inspect);
    else await inspect();
  }
  await page.getByRole('tab', { name: 'Theme memories' }).click();
  await withEnlargedView(page, 320, 'both', async () => {
    const badges = page.locator('.gacha-theme__members .nb-artwork-badge');
    await expect(badges).toHaveCount(2);
    await expectControlsInFrame(badges, 'button');
  });
  expect(enters()).toBe(1);
  guard.assertNone();
});

for (const language of ['zh', 'en'] as const)
  for (const theme of ['light', 'dark'] as const)
    for (const width of [1440, 390]) {
      test(`upcoming limited pool ${language} ${theme} ${width}`, async ({ page }) => {
        const guard = collectConsoleViolations(page);
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.clock.setFixedTime(new Date(now * 1000));
        await page.addInitScript(
          ({ language, theme }) => {
            localStorage.setItem('nb.lang', language);
            localStorage.setItem('nb.theme', theme);
            localStorage.setItem(
              'nb.gacha.preferences',
              JSON.stringify({ music: false, sound: false, reduced: true }),
            );
          },
          { language, theme },
        );
        await mockRoleSession(page, 'user', 'user');
        await mockPublicConfig(page, 'user');
        await page.route('**/api/events', (route) =>
          route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' }),
        );
        await page.route('**/api/activities', (route) => route.fulfill({ json: loanActivity() }));
        await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));

        const snapshot = gachaSnapshot();
        const future = {
          ...snapshot.pools[0],
          id: 'gp_future',
          name: '未来奖池',
          name_en: 'Future pool',
          kind: 'limited' as const,
          cover: 'i',
          group: 'gp_future',
          featured: ['i-chatgpt'],
          starts_at: now + 86400,
          ends_at: now + 172800,
        };
        snapshot.visible_themes.push('i');
        snapshot.tickets.limited = 10;
        snapshot.pools.push(future);
        await page.route('**/api/gacha/entry', (route) =>
          route.fulfill({ json: { enabled: true, entered: false, pools: [future] } }),
        );
        await page.route('**/api/gacha/state', (route) => route.fulfill({ json: snapshot }));
        await page.route('**/api/gacha/actions', (route) => {
          expect(route.request().postDataJSON().action).toBe('enter');
          return route.fulfill({ json: { snapshot } });
        });

        await page.goto(USER_ORIGIN + '/activities/gacha?pool=' + future.id);
        await expect(page.locator('#gacha-pool-title')).toHaveText(
          language === 'en' ? future.name_en : future.name,
        );
        await expect(page.locator('.gacha-kicker')).toHaveText(
          language === 'en' ? 'LIMITED · NOT STARTED' : '限定召唤 · 尚未开始',
        );
        const start = await page.evaluate(
          ({ timestamp, locale }) =>
            new Intl.DateTimeFormat(locale, {
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            }).format(new Date(timestamp * 1000)),
          { timestamp: future.starts_at, locale: language === 'en' ? 'en-US' : 'zh-CN' },
        );
        await expect(page.locator('.gacha-banner__time').first()).toHaveText(
          (language === 'en' ? 'Starts ' : '开始时间 ') + start,
        );
        if (width === 390) {
          await withEnlargedView(page, 280, 'both', async () => {
            const times = page.locator('.gacha-banner__time');
            await expect(times).toHaveCount(2);
            await expectWholeWords(times, dateParts);
          });
        }
        await expect(page.locator('.gacha-draw-actions__notice')).toHaveText(
          language === 'en'
            ? 'Pool not started yet. Summoning unavailable.'
            : '奖池尚未开始，暂不可召唤。',
        );
        const once = page.getByRole('button', {
          name: language === 'en' ? /Summon once/ : /召唤一次/,
        });
        const ten = page.getByRole('button', {
          name: language === 'en' ? /Summon ten/ : /十次召唤/,
        });
        await expect(once).toBeDisabled();
        await expect(ten).toBeDisabled();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );

        await page.locator('.gacha-banner').evaluate((element) => {
          element.scrollIntoView({ block: 'start', behavior: 'instant' });
        });
        await expect(page.locator('.gacha-kicker')).toBeInViewport();
        await expect(page.locator('.gacha-banner__time').first()).toBeInViewport();
        await expect(page.locator('.gacha-draw-actions__notice')).toBeInViewport();
        await expect(once).toBeInViewport();
        await expect(ten).toBeInViewport();
        const drawLayout = await page.locator('.gacha-draw-actions').evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const buttons = [...element.querySelectorAll('button')].map((button) =>
            button.getBoundingClientRect(),
          );
          const notice = element
            .querySelector('.gacha-draw-actions__notice')!
            .getBoundingClientRect();
          return {
            rightGap: bounds.right - Number.parseFloat(style.paddingRight) - buttons[1].right,
            rowOffset: buttons[0].top - buttons[1].top,
            noticeBottom: notice.bottom,
            buttonTop: buttons[0].top,
          };
        });
        expect(Math.abs(drawLayout.rightGap)).toBeLessThanOrEqual(1);
        expect(Math.abs(drawLayout.rowOffset)).toBeLessThanOrEqual(1);
        expect(drawLayout.noticeBottom).toBeLessThanOrEqual(drawLayout.buttonTop);
        if (width === 390) {
          const banner = page.locator('.gacha-banner');
          await banner
            .locator('.gacha-banner__back')
            .evaluate((image: HTMLImageElement) => image.decode());
          await banner
            .locator('.gacha-banner__copy')
            .evaluate((copy) => copy.scrollIntoView({ block: 'center', behavior: 'instant' }));
          const samples = (await pixelContrastSamples(page)).filter((sample) =>
            /gacha-(?:kicker|banner__tagline|banner__time|date-part)/u.test(sample.selector),
          );
          expect(samples.some((sample) => sample.selector.includes('gacha-banner__tagline'))).toBe(
            true,
          );
          expect(samples.some((sample) => sample.selector.includes('gacha-date-part'))).toBe(true);
          expect(samples.filter((sample) => sample.ratio < sample.required)).toEqual([]);
          await banner.evaluate((element) =>
            element.scrollIntoView({ block: 'start', behavior: 'instant' }),
          );
        }
        if (process.env.NONBIRI_VISUAL_DIR) {
          await page
            .locator('.gacha-banner__back, .gacha-hero-card img')
            .evaluateAll((images) =>
              Promise.all(images.map((image) => (image as HTMLImageElement).decode())),
            );
          await page.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              `gacha-upcoming-${language}-${theme}-${width}.png`,
            ),
            animations: 'disabled',
          });
        }
        if (width === 390) {
          const collection = page.locator('.gacha-collection-summary button');
          const expectClearOfDrawBar = async () => {
            const target = (await collection.boundingBox())!;
            const actions = (await page.locator('.gacha-draw-actions').boundingBox())!;
            expect(target.y + target.height).toBeLessThanOrEqual(actions.y);
          };
          await page.keyboard.press('Tab');
          await collection.evaluate((element) => element.scrollIntoView({ block: 'end' }));
          await collection.focus();
          await expect(collection).toBeFocused();
          await expectClearOfDrawBar();
          // Scrolling again after focus must keep the same clearance.
          await collection.evaluate((element) => element.scrollIntoView({ block: 'end' }));
          await expectClearOfDrawBar();
          if (process.env.NONBIRI_VISUAL_DIR)
            await page.screenshot({
              path: resolve(
                process.env.NONBIRI_VISUAL_DIR,
                `gacha-upcoming-${language}-${theme}-${width}-focus.png`,
              ),
            });
        }
        guard.assertNone();
      });
    }
