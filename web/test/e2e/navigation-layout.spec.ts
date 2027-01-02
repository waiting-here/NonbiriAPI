import {
  clickControlEdge,
  expectControlsInFrame,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { numberedResponse } from './numbered-fixtures';
import { mockConnectionResources } from './connection-fixtures';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import {
  assertReadablePlaceholder,
  assertReadableSelection,
  collectConsoleViolations,
  mockJson,
  mockPublicConfig,
  mockRoleSession,
  userSession,
} from './support';
import { expect, test, type Page } from './test';

test('the enlarged announcement link and public brand fit before and after navigation', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'user');
  const siteName = 'Fixture Site with a long custom name';
  await mockPublicConfig(page, 'user', {
    site_name: siteName,
    legal_privacy_override_en: '## Privacy\n\nExample.',
  });
  await page.route(`${USER_ORIGIN}/api/announcements?**`, (route) =>
    route.fulfill({ json: numberedResponse([], '1', 20) }),
  );
  await page.goto(USER_ORIGIN + '/announcements');
  const footer = page.getByRole('contentinfo');
  const short = footer.getByRole('link', { name: 'News', exact: true });
  await expect(footer.getByRole('link', { name: 'Announcements' })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '24px';
    document.documentElement.style.zoom = '2';
  });
  await expect(short).toHaveAttribute('href', '/announcements');
  await expect(short).toBeVisible();
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  await expect.poll(fits).toBe(true);
  const checkFooter = async () => {
    await expectWholeWords(footer.locator(':scope > span:first-child, a'));
    await expect.poll(fits).toBe(true);
  };
  await withEnlargedView(page, 280, 'both', checkFooter);
  await withEnlargedView(page, 475, 'both', async () => {
    await page.setViewportSize({ width: 475, height: 740 });
    const header = page.locator('.nb-user-header');
    await expect(header).toHaveCSS('position', 'sticky');
    const terms = footer.locator('a[href="/terms"]');
    await terms.focus();
    await page.evaluate(() =>
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }),
    );
    for (const href of ['/privacy', '/report', '/announcements']) {
      await page.keyboard.press('Shift+Tab');
      const link = footer.locator('a[href="' + href + '"]');
      await expect(link).toBeFocused();
      await expect
        .poll(async () => {
          const box = (await link.boundingBox())!;
          const top = (await header.boundingBox())!;
          return box.y >= top.y + top.height && box.y + box.height <= page.viewportSize()!.height;
        })
        .toBe(true);
    }
  });
  await footer.locator('a[href="/privacy"]').click();
  const brand = page.locator('.nb-public-shell__header .nb-brand');
  await expect(brand).toHaveText(siteName);
  await expect.poll(fits).toBe(true);
  await withEnlargedView(page, 280, 'both', async () => {
    await checkFooter();
    const theme = page.locator('.nb-public-shell__actions .theme-select');
    await expectControlsInFrame(theme, '.nb-public-shell__actions');
    await assertReadableSelection(theme);
  });
  await withEnlargedView(page, 770, 'both', async () => {
    const header = page.locator('.nb-public-shell__header');
    await expectControlsInFrame(brand.locator('img, .nb-brand__name'), '.nb-brand');
    await expectControlsInFrame(header.locator('.lang-switcher, .theme-select'), 'header');
    const mark = (await brand.locator('.nb-brand__mark').boundingBox())!;
    const language = (await header.locator('.lang-switcher').boundingBox())!;
    expect(mark.x + mark.width <= language.x || mark.y + mark.height <= language.y).toBe(true);
    await expect.poll(fits).toBe(true);
  });
  await page.goBack();
  await expect(short).toBeVisible();
  await expect.poll(fits).toBe(true);
  guard.assertNone();
});

for (const station of ['admin', 'user'] as const)
  test(`keyboard focus follows responsive navigation on the ${station} station`, async ({
    page,
  }) => {
    const guard = collectConsoleViolations(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    await mockPublicConfig(page, station);
    await mockRoleSession(page, station, station);
    if (station === 'user')
      await mockConnectionResources(
        page,
        () => [],
        () => [],
      );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(station === 'user' ? USER_ORIGIN + '/endpoints' : ADMIN_ORIGIN + '/alerts');
    const toggle = page.locator('.nb-menu-button');
    const nav = page.locator('#' + station + '-navigation');
    const target = nav.getByRole('link').first();
    const main = page.locator('main');
    await expect(main.locator('h1').first()).toBeVisible();
    await target.focus();
    await expect(target).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(nav).toBeHidden();
    await expect(toggle).toBeFocused();
    await clickControlEdge(toggle, 'bottom');
    await expect(nav).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await expect(toggle).toBeFocused();
    await withEnlargedView(page, 320, 'both', async () => {
      await clickControlEdge(toggle, 'top');
      await expect(nav).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(nav).toBeHidden();
      await expect(toggle).toBeFocused();
    });
    // A virtual click, like a WebKit pointer click, can leave the previous
    // control focused until the account popover takes focus.
    const account = page.locator('.nb-account-trigger');
    await account.dispatchEvent('click');
    const menu = page.locator('.nb-account-popover');
    await expect.poll(() => menu.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(account).toBeFocused();
    await toggle.focus();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(toggle).toBeHidden();
    await expect.poll(() => nav.evaluate((n) => n.contains(document.activeElement))).toBe(true);
    await main.focus();
    await page.evaluate(() => {
      document.documentElement.style.zoom = '2';
    });
    await expect(toggle).toBeVisible();
    await expect(main).toBeFocused();
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('zoom');
    });
    await expect(toggle).toBeHidden();
    await expect(main).toBeFocused();
    if (station === 'admin') {
      const input = nav.getByRole('textbox', { name: 'Find a page' });
      await input.fill('never-match-qcy489');
      await expect(nav.getByRole('link')).toHaveCount(0);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
      });
      await expect(toggle).toBeFocused();
      await page.evaluate(() => {
        document.documentElement.style.removeProperty('font-size');
      });
      await expect(input).toBeFocused();
      await expect(input).toHaveValue('never-match-qcy489');
    }
    guard.assertNone();
  });

for (const station of ['admin', 'user'] as const)
  test(`the ${station} landscape drawer reveals keyboard focus at double zoom`, async ({
    page,
  }) => {
    const guard = collectConsoleViolations(page);
    await page.setViewportSize({ width: 568, height: 320 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
    await mockPublicConfig(page, station);
    await mockRoleSession(page, station, station);
    if (station === 'user') await mockConnectionResources(page);
    await page.goto(station === 'user' ? USER_ORIGIN + '/endpoints' : ADMIN_ORIGIN + '/alerts');
    const toggle = page.locator('.nb-menu-button');
    const drawer = page.locator('#' + station + '-navigation');
    const first = drawer.getByRole('link').first();
    for (const size of [16, 32]) {
      await page.evaluate((font) => {
        document.documentElement.style.zoom = '2';
        document.documentElement.style.fontSize = font + 'px';
      }, size);
      await toggle.focus();
      await page.keyboard.press('Enter');
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport({ ratio: 1 });
      await expect(drawer.locator('.nb-drawer-close')).toBeInViewport({ ratio: 1 });
      if (station === 'admin') {
        const input = drawer.getByRole('textbox');
        await page.keyboard.press('Control+k');
        await expect(input).toBeFocused();
        await expect(input).toBeInViewport({ ratio: 1 });
        await page.keyboard.type('a');
        await expect(input).toBeInViewport({ ratio: 1 });
        await page.keyboard.press('Escape');
        await expect(input).toHaveValue('');
      }
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      await expect(toggle).toBeFocused();
    }
    guard.assertNone();
  });

for (const station of ['admin', 'user'] as const)
  test(`opening the ${station} drawer halfway down a long page keeps both ends reachable`, async ({
    page,
  }) => {
    const guard = collectConsoleViolations(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockPublicConfig(page, station);
    await mockRoleSession(page, station, station);
    if (station === 'user') await mockConnectionResources(page);
    await page.setViewportSize({ width: 390, height: 640 });
    await page.goto(station === 'user' ? USER_ORIGIN + '/endpoints' : ADMIN_ORIGIN + '/alerts');
    const toggle = page.locator('.nb-menu-button');
    const drawer = page.locator('#' + station + '-navigation');
    await expect(toggle).toBeVisible();
    // Reproduce engines where the station's size container also contains fixed descendants.
    await page.addStyleTag({
      content: '.nb-user-shell, .nb-admin-frame { contain: layout } main { min-height: 2300px }',
    });
    for (const zoom of [1, 2]) {
      await page.setViewportSize({ width: 390 * zoom, height: 640 });
      await page.evaluate((value) => {
        document.documentElement.style.zoom = String(value);
        window.scrollTo({ top: 600, behavior: 'instant' });
      }, zoom);
      await expect(toggle).toBeInViewport();
      await toggle.click();
      await expect(drawer).toHaveAttribute('aria-modal', 'true');
      const close = drawer.locator('.nb-drawer-close');
      await expect(close).toBeInViewport({ ratio: 1 });
      await expect(drawer.getByRole('link').first()).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width: 390 * zoom, height: 540 });
      await expect(drawer).toBeInViewport({ ratio: 1 });
      await drawer.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await expect(drawer.getByRole('link').last()).toBeInViewport({ ratio: 1 });
      await expect(close).toBeInViewport({ ratio: 1 });
      await close.click();
      await expect(drawer).toBeHidden();
      await expect(toggle).toBeFocused();
      expect(await page.evaluate(() => scrollY)).toBeCloseTo(600, 0);
    }
    guard.assertNone();
  });

test('admin search shortcut can open a closed drawer and reuse its current search', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(ADMIN_ORIGIN + '/alerts');
  const nav = page.locator('#admin-navigation');
  const toggle = page.locator('.nb-menu-button');
  const lookup = nav.getByRole('textbox', { name: 'Find a page' });
  await expect(toggle).toBeVisible();
  await expect(nav).toBeHidden();
  await toggle.focus();
  await page.keyboard.press('Control+k');
  await expect(lookup).toBeFocused();
  await expect(lookup).toBeInViewport({ ratio: 1 });
  await lookup.fill('Reports');
  await nav.getByRole('button', { name: 'Close navigation', exact: true }).click();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Meta+k');
  await expect(lookup).toBeFocused();
  await expect(lookup).toHaveValue('Reports');
  expect(
    await lookup.evaluate((n: HTMLInputElement) => [n.selectionStart, n.selectionEnd]),
  ).toEqual([0, 7]);
  await page.keyboard.type('Users');
  await expect(lookup).toHaveValue('Users');
  await page.keyboard.press('Escape');
  await expect(lookup).toHaveValue('');
  await expect(lookup).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(nav).toBeHidden();
  guard.assertNone();
});

test('admin navigation gives the current page room when just text or zoom changes', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(ADMIN_ORIGIN + '/alerts');
  const toggle = page.locator('.nb-menu-button');
  const nav = page.locator('#admin-navigation');
  const main = page.locator('main');
  const heading = main.locator('h1').first();
  const search = nav.getByRole('textbox', { name: 'Find a page' });
  await expect(heading).toBeVisible();
  await expect(nav).toBeVisible();
  await expect(toggle).toBeHidden();
  await search.fill('Users');
  const checkContent = async () => {
    await expect(nav).toBeHidden();
    await expect(toggle).toBeVisible();
    expect((await heading.boundingBox())!.width).toBeGreaterThan(320);
    expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
  };
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  await checkContent();
  await toggle.click();
  await expect(search).toHaveValue('Users');
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await page.setViewportSize({ width: 1025, height: 800 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  await checkContent();
  await toggle.press('Enter');
  await expect(nav).toHaveAttribute('role', 'dialog');
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();
  await page.evaluate(() => {
    document.documentElement.style.removeProperty('zoom');
    document.documentElement.style.removeProperty('font-size');
  });
  await expect(nav).toBeVisible();
  await expect(toggle).toBeHidden();
  await expect(nav).not.toHaveAttribute('role', 'dialog');
  await expect(page.locator('.shell-overlay')).toHaveCount(0);
  await expect(search).toHaveValue('Users');
  await expect(search).toBeFocused();
  await expect(main).not.toHaveAttribute('aria-hidden', 'true');
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).overflow))
    .not.toBe('hidden');
  guard.assertNone();
});

for (const lang of ['en', 'zh'] as const) {
  test(`admin drawer keeps search and action names readable at large zoom in ${lang}`, async ({
    page,
  }) => {
    const guard = collectConsoleViolations(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((locale) => localStorage.setItem('nb.lang', locale), lang);
    await mockPublicConfig(page, 'admin');
    await mockRoleSession(page, 'admin', 'admin');
    await page.goto(ADMIN_ORIGIN + '/alerts');
    await mockJson(page, {
      origin: ADMIN_ORIGIN,
      method: 'GET',
      path: '/admin/api/announcements?page=1&page_size=20',
      body: numberedResponse([], '1', 20),
    });
    const drawer = page.locator('#admin-navigation');
    const input = drawer.getByRole('textbox', {
      name: lang === 'zh' ? '查找管理页面' : 'Find a page',
    });
    const term = lang === 'zh' ? '用户' : 'User';
    const labels = drawer.locator(
      '.nb-drawer-heading strong, .nb-nav-lookup label, .nb-admin-sidebar__label, .nb-admin-sidebar__group-title',
    );
    const terms =
      '[A-Za-z]{3,}|查找|管理|页面|导航|用户|模型|端点|公益|日志|审计|统计|公告|设置|授权|黑名单|记录|专款|兑换码';
    for (const mode of ['page', 'both'] as const) {
      await withEnlargedView(page, 320, mode, async () => {
        const toggle = page.locator('.nb-menu-button');
        await toggle.click();
        await expectWholeWords(labels, terms);
        await assertReadablePlaceholder(input);
        await input.fill(term);
        await expect(input).toBeFocused();
        await expectControlsInFrame(input, '.nb-nav-lookup');
        await expectWholeWords(labels, terms);
        await input.press('ArrowDown');
        await expect(drawer.getByRole('link').first()).toBeFocused();
        const clear = drawer.locator('.nb-nav-lookup__input button');
        await clear.click();
        await expect(input).toBeFocused();
        await expect(input).toHaveValue('');
        await page.keyboard.press('Escape');
        await expect(toggle).toBeFocused();
      });
    }
    await withEnlargedView(page, 320, 'both', async () => {
      await page.keyboard.press('Control+k');
      await expect(input).toBeFocused();
      await input.fill('/announcements');
      await expect(drawer.getByRole('link')).toHaveCount(1);
      await expectWholeWords(labels, terms);
      await input.press('Enter');
      await expect(page).toHaveURL(ADMIN_ORIGIN + '/announcements');
      await expect(drawer).toBeHidden();
    });
    guard.assertNone();
  });
}

test('the longest navigation word fits the narrow admin drawer with enlarged text', async ({
  page,
}) => {
  await page.setViewportSize({ width: 305, height: 820 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  await page.goto(ADMIN_ORIGIN + '/alerts');
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = '32px';
    await document.fonts.ready;
  });
  const menu = page.locator('.nb-menu-button');
  const sidebar = page.locator('.nb-admin-sidebar');
  await menu.click();
  const announcements = sidebar.getByRole('link', { name: 'Announcements', exact: true });
  const text = announcements.locator('.nb-admin-sidebar__label');
  await expect(text).toBeVisible();
  const lines = () =>
    text.evaluate((node) => {
      const r = document.createRange();
      r.selectNodeContents(node);
      return r.getClientRects().length;
    });
  expect(await lines()).toBe(1);
  const search = sidebar.getByRole('textbox', { name: 'Find a page', exact: true });
  await assertReadablePlaceholder(search);
  await search.fill('Announcements');
  await expect(announcements.locator('.nb-nav-return')).toBeVisible();
  expect(await lines()).toBe(1);
  expect(await sidebar.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await search.press('Enter');
  await expect(page).toHaveURL(/\/announcements$/);
  await expect(sidebar).toBeHidden();
});

async function expectHeaderControls(page: Page) {
  const overlaps = await page.locator('.nb-user-header, .nb-admin-header').evaluate((el) => {
    const items = Array.from(
      el.querySelectorAll(
        '.nb-menu-button,.nb-user-header .nb-brand,.nb-brand__mark,.nb-brand__name,.nb-admin-header__suffix,.site-actions :is(button,a,select)',
      ),
    )
      .map((node) => ({
        node,
        label: node.classList[0] || node.tagName,
        box: node.getBoundingClientRect(),
      }))
      .filter((item) => item.box.width > 1);
    const issues: string[] = [];
    for (const languages of el.querySelectorAll('.lang-switcher')) {
      if (languages.scrollWidth > languages.clientWidth + 1) issues.push('language switch clipped');
    }
    const brand = el.querySelector('.nb-user-header .nb-brand');
    const mark = brand?.querySelector('.nb-brand__mark')?.getBoundingClientRect();
    if (brand && mark) {
      const link = brand.getBoundingClientRect();
      const name = brand.querySelector('.nb-brand__name');
      const menu = el.querySelector('.nb-menu-button');
      if (
        menu &&
        !menu.getBoundingClientRect().width &&
        name &&
        name.clientWidth > 0 &&
        name.scrollWidth > name.clientWidth + 1 &&
        name.getBoundingClientRect().width < mark.width * 1.4
      ) {
        issues.push('site name reduced to a fragment');
      }
      if (mark.left < link.left - 1 || mark.right > link.right + 1)
        issues.push('logo outside link');
      const x = link.left + link.width / 2;
      const y = link.top + link.height / 2;
      if (y > 0 && y < innerHeight && !brand.contains(document.elementFromPoint(x, y)))
        issues.push('home link covered');
    }
    for (const [i, { node, label, box }] of items.entries()) {
      if (box.left < -1 || box.right > document.documentElement.clientWidth + 1) issues.push(label);
      for (const other of items.slice(i + 1)) {
        if (node.contains(other.node)) continue;
        const width = Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left);
        const height = Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top);
        if (width > 1 && height > 1) issues.push(label + ' / ' + other.label);
      }
    }
    return issues;
  });
  expect(overlaps).toEqual([]);
}

async function checkLargeStationHeader(page: Page) {
  const original = await page.evaluate(() => {
    const style = document.documentElement.style;
    return { fontSize: style.fontSize, zoom: style.zoom };
  });
  try {
    for (const [width, size, zoom] of [
      [305, 16, 2],
      [320, 16, 2],
      [320, 24, 2],
      [535, 24, 2],
      [568, 32, 2],
      [530, 16, 1.5],
      [572, 18, 1.5],
      [768, 24, 1.5],
      [1440, 18, 1.25],
      [2255, 18, 2],
      [3990, 32, 2],
      ...[320, 535, 536, 540, 896, 1120].map((width) => [width, 32, 2]),
    ]) {
      await page.setViewportSize({ width, height: width < 535 ? 844 : 440 });
      await page.evaluate(
        ([font, scale]) => {
          const style = document.documentElement.style;
          style.fontSize = font + 'px';
          style.zoom = String(scale);
        },
        [size, zoom],
      );
      await expectHeaderControls(page);
      const header = page.locator('.nb-user-header, .nb-admin-header');
      expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  } finally {
    await page.evaluate((values) => {
      Object.assign(document.documentElement.style, values);
    }, original);
  }
}

async function checkZoomedMenus(page: Page) {
  const originalFont = await page.evaluate(() => {
    const style = document.documentElement.style;
    const original = style.fontSize;
    style.fontSize = '16px';
    style.zoom = '2';
    return original;
  });
  for (const width of [305, 320, 390, 464, 568]) {
    await page.setViewportSize({ width, height: 844 });
    await expectHeaderControls(page);
  }
  await checkDrawerMenus(page, 320, 844);
  if (await page.locator('#user-navigation').count()) {
    await withEnlargedView(page, 320, 'both', async () => checkDrawerMenus(page, 320, 844));
  }
  await page.evaluate((font) => {
    document.documentElement.style.removeProperty('zoom');
    document.documentElement.style.fontSize = font;
  }, originalFont);
}

async function checkDrawerMenus(page: Page, width = 568, height = 320) {
  await page.setViewportSize({ width, height });
  const toggle = page.locator('.nb-menu-button');
  await toggle.click();
  const drawer = page.locator('#admin-navigation.is-open, #user-navigation.is-open');
  await expect
    .poll(() => drawer.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  const first = drawer.getByRole('link').first();
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport({ ratio: 1 });
  if ((await drawer.getAttribute('id')) === 'user-navigation') {
    await expectWholeWords(
      drawer.locator('.nb-drawer-heading strong, a'),
      '[A-Za-z]{2,}|导航|首页|接入|公益|我的|服务|模型|记录|活动|游戏|协管|中心|积分|兑换码|问题|调试',
    );
  }
  expect(
    await first.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return el.contains(
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
      );
    }),
  ).toBe(true);
  await drawer.getByRole('link').last().click({ trial: true });
  const close = drawer.locator('.nb-drawer-close');
  await expect(close).toBeInViewport({ ratio: 1 });
  await close.click();
  await expect(toggle).toBeFocused();

  const account = page.locator('.nb-account-trigger');
  await account.click();
  const menu = page.locator('.nb-account-popover');
  await expect(menu).toBeInViewport({ ratio: 0.99 });
  const signOut = menu.getByRole('button').last();
  await expect
    .poll(() => menu.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await signOut.click({ trial: true });
  await expect(signOut).toBeInViewport({ ratio: 1 });
  expect(
    await menu.evaluate(
      (el) =>
        (el.scrollHeight <= el.clientHeight || el.scrollTop > 0) &&
        el.getBoundingClientRect().bottom <= innerHeight,
    ),
  ).toBe(true);
  await page.keyboard.press('Escape');
  await expect(account).toBeFocused();
}

test('user management separates identifiers and copies Discord IDs exactly at desktop and mobile sizes', async ({
  page,
  context,
}) => {
  const errors = collectConsoleViolations(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/maintenance',
    body: { enabled: false, revision: '1' },
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ADMIN_ORIGIN });
  const user = {
    ...Object.fromEntries(
      Object.entries(userSession('user').user).filter(
        ([key]) =>
          ![
            'avatar',
            'effective_level',
            'level_display_name',
            'charity_profile_public',
            'automatic_restrictions',
          ].includes(key),
      ),
    ),
    id: '7',
    discord_id: '1234567890123456789',
    is_admin: false,
    discord_gate_policy: 'inherit',
    banned_reason: '',
    level: { manual: null, automatic: 1, effective: 1, display_name: 'Lv1' },
    revision: '1',
  };
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/users?account_state=all&page=1&page_size=20',
    body: numberedResponse([user], '1', 20),
  });
  await page.setViewportSize({ width: 1935, height: 1000 });
  await page.goto(`${ADMIN_ORIGIN}/users`);
  const table = page.locator('.nb-md__list .nb-table');
  await expect(table.getByRole('columnheader', { name: 'Username', exact: true })).toBeVisible();
  const identity = table.getByRole('cell').filter({
    has: page.getByRole('button', { name: 'fixture-user', exact: true }),
  });
  await expect(identity).toContainText('fixture-user');
  await expect(identity).toContainText('#7');
  await expect(identity).toContainText('1234…6789');
  await mockJson(page, {
    origin: ADMIN_ORIGIN,
    method: 'GET',
    path: '/admin/api/users/7',
    body: user,
  });
  const openUser = identity.getByRole('button', { name: 'fixture-user', exact: true });
  const listWidth = (await table.boundingBox())!.width;
  await openUser.click();
  await expect(table).toBeHidden();
  expect((await page.locator('.nb-md__detail').boundingBox())!.width).toBeGreaterThanOrEqual(
    listWidth,
  );
  await page.getByRole('button', { name: 'Copy Discord ID', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(user.discord_id);
  const expectReadableUserCard = async () => {
    const name = (await identity.boundingBox())!;
    const level = (await table.getByText('Lv1', { exact: true }).boundingBox())!;
    expect(level.y).toBeGreaterThanOrEqual(name.y + name.height);
  };
  await page.getByRole('button', { name: 'Back to list', exact: true }).click();
  await expect(openUser).toBeFocused();
  expect((await table.boundingBox())!.width).toBe(listWidth);
  await openUser.click();
  await withEnlargedView(page, 320, 'both', async () => {
    const card = page.locator('.user-authority > .card:has(.user-identity)');
    const copy = card.getByRole('button', { name: 'Copy Discord ID', exact: true });
    const actions = card.locator('button, .status-badge');
    await expectControlsInFrame(actions, '.card');
    await expectWholeWords(actions);
    await copy.press('Enter');
    await expect(copy).toHaveText('Copied');
    await expectControlsInFrame(actions, '.card');
    await expectWholeWords(actions);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(user.discord_id);
  });
  for (const width of [320, 390, 1440, 1935]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await expect(table).toBeHidden();
    await expect(
      page.locator('.nb-md__detail').getByText(user.discord_id, { exact: true }),
    ).toBeVisible();
    const box = await page
      .locator('.nb-md__detail')
      .getByText(user.discord_id, { exact: true })
      .boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 390, height: 900 });
  await page.getByRole('button', { name: 'Back to list', exact: true }).click();
  await expectReadableUserCard();
  const sidebar = page.locator('.nb-admin-sidebar');
  const toggle = page.locator('.nb-menu-button');
  await expect(sidebar).toBeHidden();
  await toggle.focus();
  for (let step = 0; step < 8; step++) {
    await page.keyboard.press('Tab');
    expect(await sidebar.evaluate((node) => node.contains(document.activeElement))).toBe(false);
  }
  await toggle.click();
  await expect(sidebar).toBeVisible();
  await expect(sidebar.locator('a').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sidebar).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.click();
  const close = sidebar.getByRole('button', { name: 'Close navigation', exact: true });
  await expect(close).toBeVisible();
  if (process.env.NONBIRI_VISUAL_DIR)
    await page.screenshot({ path: process.env.NONBIRI_VISUAL_DIR + '/aria-admin-drawer.png' });
  await close.click();
  await expect(sidebar).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.click();
  await close.focus();
  await close.press('Enter');
  await expect(sidebar).toBeHidden();
  await expect(toggle).toBeFocused();
  errors.assertNone();
});

test('admin search reveals the first result and opens the price templates workspace on mobile', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'admin', 'admin');
  await mockPublicConfig(page, 'admin');
  await page.route(`${ADMIN_ORIGIN}/admin/api/donations?*`, (route) =>
    route.fulfill({ json: numberedResponse([], '1', 20) }),
  );
  await page.route(`${ADMIN_ORIGIN}/admin/api/charity-price-templates?*`, (route) =>
    route.fulfill({ json: numberedResponse([], '1', 20) }),
  );
  await page.setViewportSize({ width: 1440, height: 560 });
  await page.goto(`${ADMIN_ORIGIN}/charity`);
  await expect(page.getByRole('tab', { name: '捐赠审核队列' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const nav = page.getByRole('navigation', { name: '管理导航' });
  const input = nav.getByRole('textbox', { name: '查找管理页面' });
  await nav.getByRole('link', { name: 'AI 助手' }).scrollIntoViewIfNeeded();
  await page.keyboard.press('Control+k');
  await expect(input).toBeFocused();
  await input.fill('游戏');
  const first = nav.getByRole('link').first();
  await expect(first).toHaveAccessibleName('游戏');
  await expect(nav.getByRole('status')).toContainText('按回车打开「游戏」');
  const bounds = (await input.boundingBox())!;
  expect((await first.boundingBox())!.y).toBeGreaterThanOrEqual(bounds.y + bounds.height);
  await input.press('ArrowDown');
  await expect(first).toBeFocused();
  await page.keyboard.press('Control+k');
  await input.press('Escape');
  await page.setViewportSize({ width: 390, height: 900 });
  const toggle = page.locator('.nb-menu-button');
  const drawer = page.getByRole('dialog', { name: '管理导航' });
  const search = drawer.getByRole('textbox', { name: '查找管理页面' });
  const result = drawer.getByRole('link', { name: '价格模板', exact: true });
  await toggle.click();
  await search.fill('价格');
  await expect(result).toBeVisible();
  await search.press('Enter');
  await expect(page).toHaveURL(`${ADMIN_ORIGIN}/charity?charity_section=templates`);
  await expect(drawer).toBeHidden();
  await expect(page.getByRole('tab', { name: '价格模板' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('heading', { name: '没有匹配的价格模板' })).toBeVisible();
  await toggle.click();
  await expect(search).toHaveValue('');
  await search.fill('pricing');
  await expect(result).toHaveAttribute('aria-current', 'page');
  await search.press('Escape');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  guard.assertNone();
});

for (const locale of ['en', 'zh'] as const) {
  for (const role of ['user', 'level5', 'level6'] as const) {
    test(`user shell keeps desktop navigation in one row and mobile drawer controls ${locale}/${role}`, async ({
      page,
    }) => {
      const guard = collectConsoleViolations(page);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript((language) => {
        localStorage.setItem('nb.lang', language);
        localStorage.setItem('nb.theme', language === 'zh' ? 'dark' : 'light');
      }, locale);
      await mockPublicConfig(page, 'user');
      await mockRoleSession(page, 'user', role);
      if (role === 'level5') {
        await page.addInitScript(() => localStorage.setItem('nb.font-size', 'large'));
        await mockJson(page, {
          origin: USER_ORIGIN,
          method: 'GET',
          path: '/api/steward/donations/badge',
          body: { pending_count: '101', server_now: 1800000000 },
        });
        await mockJson(page, {
          origin: USER_ORIGIN,
          method: 'GET',
          path: '/api/appearance',
          body: {
            selected: 'tomorrow',
            unlocked: ['default', 'tomorrow'],
            visible: ['default', 'tomorrow'],
            updated_at: 1800000000,
          },
        });
      }
      const displayName = 'Example account with a long display name';
      const session = userSession(role);
      session.user.username = displayName;
      await mockJson(page, {
        origin: USER_ORIGIN,
        method: 'GET',
        path: '/api/session',
        body: session,
      });
      await mockConnectionResources(
        page,
        () => [],
        () => [],
      );
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${USER_ORIGIN}/endpoints`);
      const nav = page.locator('#user-navigation');
      const toggle = page.locator('.nb-menu-button');
      const account = page.locator('.nb-account-trigger');
      await expect(account).toBeVisible();
      if (role === 'level5') {
        await expect(page.locator('.donation-pending-badge__count')).toHaveText('99+');
        await expect(page.locator('.nb-user-header .nb-background-view-trigger')).toBeVisible();
      }
      if (role === 'user') {
        const header = page.locator('main .nb-page-header').first();
        await withEnlargedView(page, 320, 'both', async () => {
          const controls = header.locator('h1,.nb-page-header__actions > .nb-btn');
          await expect(controls).toHaveCount(2);
          await expectControlsInFrame(controls, '.nb-page-header');
          await expectWholeWords(controls, '[A-Za-z]{2,}|添加|我的|服务');
        });
      }
      await checkZoomedMenus(page);
      await checkLargeStationHeader(page);
      for (const width of [1920, 1441, 1440, 1280, 1152, 1120, 1119, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: width < 1024 ? 1024 : 900 });
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
          .toBe(true);
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({
            path: `${process.env.NONBIRI_VISUAL_DIR}/shell-${role}-${locale}-${width}.png`,
          });
        const spaces = await page.locator('.nb-user-header').evaluate((header) => {
          const lastRight = Math.max(
            ...Array.from(
              header.querySelectorAll(
                '.nb-brand__mark, .nb-brand__name, .nb-user-header__nav-list > li',
              ),
            )
              .filter((item) => getComputedStyle(item).visibility !== 'hidden')
              .map((item) => item.getBoundingClientRect().right),
          );
          const firstLeft = Math.min(
            ...Array.from(
              header.querySelectorAll('.nb-user-header__actions a,.nb-user-header__actions button'),
            )
              .map((item) => item.getBoundingClientRect())
              .filter((box) => box.width > 0)
              .map((box) => box.left),
          );
          return firstLeft - lastRight;
        });
        expect(spaces, `room for header actions at ${width}px`).toBeGreaterThanOrEqual(4);
        // Both standard and large text still fit at 1120px.
        if (width >= 1120) {
          await expect(toggle).toBeHidden();
          await expect(nav).toBeVisible();
          const boxes = await nav.locator('li').evaluateAll((nodes) =>
            nodes.map((node) => {
              const box = node.getBoundingClientRect();
              return { top: box.top, left: box.left, right: box.right };
            }),
          );
          expect(new Set(boxes.map((box) => Math.round(box.top))).size).toBe(1);
          const brand = (await page.locator('.nb-user-header .nb-brand').boundingBox())!;
          const actions = (await page.locator('.nb-user-header__actions').boundingBox())!;
          expect(
            boxes[0].left,
            JSON.stringify({ width, boxes, brand, actions }),
          ).toBeGreaterThanOrEqual(brand.x + brand.width);
          expect(boxes.at(-1)!.right).toBeLessThanOrEqual(actions.x);
        } else {
          await expect(toggle).toBeVisible();
          await expect(nav).toBeHidden();
          const clippedName = (await account.locator('.nb-account-trigger__name').boundingBox())!;
          expect(clippedName.width).toBeLessThanOrEqual(1);
          await account.click();
          await expect(page.locator('.nb-account-menu')).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(account).toBeFocused();
          await toggle.click();
          await expect(nav).toBeVisible();
          await expect(nav.locator('a').first()).toBeFocused();
          const tops = await nav
            .locator('li')
            .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top));
          expect(new Set(tops).size).toBe(tops.length);
          await page.keyboard.press('Escape');
          await expect(nav).toBeHidden();
          await expect(toggle).toBeFocused();
          await toggle.click();
          const close = nav.getByRole('button', {
            name: locale === 'zh' ? '关闭导航' : 'Close navigation',
            exact: true,
          });
          await expect(close).toBeVisible();
          if (process.env.NONBIRI_VISUAL_DIR && width === 390 && locale === 'en' && role === 'user')
            await page.screenshot({
              path: process.env.NONBIRI_VISUAL_DIR + '/aria-user-drawer.png',
            });
          await close.click();
          await expect(nav).toBeHidden();
          await expect(toggle).toBeFocused();
          await toggle.click();
          await close.focus();
          await close.press('Enter');
          await expect(nav).toBeHidden();
          await expect(toggle).toBeFocused();
          const actions = page.locator('[data-component="page-header"] .nb-page-header__actions');
          const buttons = actions.locator('button, a');
          if (width < 640 && (await buttons.count()) >= 2) {
            const first = (await buttons.nth(0).boundingBox())!;
            const second = (await buttons.nth(1).boundingBox())!;
            expect(Math.abs(first.y - second.y)).toBeLessThan(1);
            expect(Math.abs(first.width - second.width)).toBeLessThan(1);
          }
        }
      }
      await toggle.click();
      await expect(nav).toBeVisible();
      await page.setViewportSize({ width: 1120, height: 900 });
      await expect(toggle).toBeHidden();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(await page.evaluate(() => document.documentElement.style.overflow)).not.toBe('hidden');

      await page.evaluate(() => {
        document.documentElement.style.fontSize = '22px';
      });
      // A 320px window with a persistent scrollbar leaves about 305px for the page.
      for (const width of [305, 320, 375, 1120, 1280, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        const edges = await page.locator('.nb-user-header').evaluate((el) => {
          const acct = el.querySelector('.nb-account-trigger')!.getBoundingClientRect();
          return { right: acct.right, overflow: el.scrollWidth - el.clientWidth };
        });
        expect(edges.right).toBeLessThanOrEqual(width);
        expect(edges.overflow).toBeLessThanOrEqual(1);
        if (width === 1440) {
          await expect(toggle).toBeHidden();
          await expect(nav).toBeVisible();
        } else {
          await toggle.click();
          await expect(nav.locator('a').first()).toBeFocused();
          await expect(nav.locator('a').first()).toBeInViewport();
          await expect(nav).toHaveCSS('top', '0px');
          await nav.locator('a').last().click({ trial: true });
          await page.keyboard.press('Escape');
          await expect(toggle).toBeFocused();
        }
      }
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
      });
      for (const width of [305, 320, 401, 1133]) {
        await page.setViewportSize({ width, height: 800 });
        await expectHeaderControls(page);
      }
      await checkDrawerMenus(page, 320, 640);
      await checkDrawerMenus(page);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '22px';
      });
      await checkDrawerMenus(page);
      await page.setViewportSize({ width: 1120, height: 900 });
      await toggle.click();
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });
      await expect(toggle).toBeHidden();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(await page.evaluate(() => document.documentElement.style.overflow)).not.toBe('hidden');
      guard.assertNone();
    });
  }
}
for (const locale of ['en', 'zh'] as const) {
  test(`empty announcements and single-page charity keep compact pagers ${locale}`, async ({
    page,
  }) => {
    const guard = collectConsoleViolations(page);
    await page.addInitScript((language) => {
      localStorage.setItem('nb.lang', language);
      localStorage.setItem('nb.theme', language === 'zh' ? 'dark' : 'light');
    }, locale);
    await mockRoleSession(page, 'user', 'user');
    await mockPublicConfig(page, 'user');
    await page.route(`${USER_ORIGIN}/api/announcements?**`, (route) =>
      route.fulfill({ json: numberedResponse([], '1', 20) }),
    );
    await page.route(`${USER_ORIGIN}/api/donations?**`, (route) =>
      route.fulfill({ json: numberedResponse([], '1', 20) }),
    );
    const model = {
      recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
      effective_discount: { source: 'none', percent: 100, next_change_at: null },

      model_types: ['chat_completions', 'embeddings'],
      id: '1',
      provider: 'Example',
      model: 'chat',
      full_name: '[公益]Example/chat',
      pricing: {
        current_user_price_milli: '1000',
        current_user_prices_milli: null,

        mode: 'per_request',
        user_price_milli: '1000',
        discounted_user_price_milli: '1000',
        user_prices_milli: null,
        discounted_user_prices_milli: null,
      },
      discount: { enabled: false, percent: 100, start_at: 0, end_at: 0 },
    };
    await page.route(`${USER_ORIGIN}/api/charity/models**`, (route) => {
      const catalog = new URL(route.request().url()).searchParams.get('view') === 'catalog';
      return route.fulfill({
        json: catalog
          ? {
              models: [
                {
                  ...model,
                  public_description: '',
                  enabled: true,
                  allowed_levels: [1, 2, 3, 4, 5],
                  level_allowed: true,
                  availability: 'available',
                  currently_available: true,
                  available_types: ['chat_completions', 'embeddings'],
                  available_for_me: true,
                  usable_types: ['chat_completions', 'embeddings'],
                },
              ],
              pagination: numberedResponse([model], '1', 20).pagination,
              donation_intake: 'closed',
              server_now: 1_800_000_000,
            }
          : {
              state: 'available',
              models: [model],
              donation_intake: 'closed',
              server_now: 1_800_000_000,
            },
      });
    });
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 1024 });
      await page.goto(`${USER_ORIGIN}/announcements`);
      await expect(page.locator('.empty-state')).toBeVisible();
      await expect(page.locator('.page-pagination')).toHaveCount(0);
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: `${process.env.NONBIRI_VISUAL_DIR}/announcements-empty-${locale}-${width}.png`,
        });
      await page.goto(`${USER_ORIGIN}/charity`);
      await expect(page.getByText('[公益]Example/chat', { exact: true }).first()).toBeVisible();
      const pager = page.locator('.page-pagination');
      await expect(pager).toHaveCount(1);
      await expect(pager.locator('button, input, select')).toHaveCount(0);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        .toBe(true);
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: `${process.env.NONBIRI_VISUAL_DIR}/charity-one-page-${locale}-${width}.png`,
        });
    }
    guard.assertNone();
  });
}

for (const locale of ['en', 'zh'] as const) {
  test(`the password field stays visible below the login header in a short window (${locale})`, async ({
    page,
  }) => {
    await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), locale);
    await mockPublicConfig(page, 'admin');
    await mockRoleSession(page, 'admin', 'anonymous');
    await page.goto(ADMIN_ORIGIN + '/alerts');
    const header = page.locator('.nb-admin-header');
    const password = page.locator('input[type="password"]');
    await expect(password).toBeVisible();

    await withEnlargedView(page, 320, 'both', async () => {
      const controls = header.locator('.lang-switcher button,.theme-select');
      await expectControlsInFrame(controls, '.nb-admin-header');
      await assertReadableSelection(header.locator('.theme-select'));
      await expectControlsInFrame(page.locator('.login-form :is(input,button)'), '.login-card');
      await expectWholeWords(
        page.locator('.login-card :is(h1,label,.page-description,button)'),
        '[A-Za-z]{3,}|管理员|登录|用户名|密码',
      );
      await page.keyboard.press('Tab');
      const skip = page.locator('.auth-shell .skip-link');
      await expect(skip).toBeFocused();
      await expect(skip).toBeInViewport({ ratio: 0.99 });
      await page.keyboard.press('Enter');
      await expect(page.locator('#main')).toBeFocused();
      await expect(page.locator('#admin-login-title')).toBeInViewport({ ratio: 0.95 });
      await page.keyboard.press('Tab');
      await expect(page.locator('.login-form input').first()).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(password).toBeFocused();
      await expect(password).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Tab');
      const submit = page.locator('.login-form button');
      await expect(submit).toBeFocused();
      await expect(submit).toBeInViewport({ ratio: 1 });
      await submit.press('Enter');
      await expect(page.locator('.login-form [role=alert]')).toBeVisible();
      await page.setViewportSize({ width: 480, height: 760 });
      await expectWholeWords(page.locator('.login-card h1'), '[A-Za-z]{3,}|管理员|登录');
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1);
    });

    await page.goto(ADMIN_ORIGIN + '/alerts');
    await expect(password).toBeVisible();
    await withEnlargedView(page, 280, 'both', async () => {
      await page.setViewportSize({ width: 280, height: 320 });
      const skip = page.locator('.auth-shell .skip-link');
      await skip.focus();
      await skip.press('Enter');
      await expect(page.locator('#main')).toBeFocused();
      await expect(page.locator('#admin-login-title')).toBeInViewport({ ratio: 0.95 });
      await page.keyboard.press('Tab');
      await expect(page.locator('input[autocomplete=username]')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(password).toBeFocused();
      await expect(password).toBeInViewport({ ratio: 1 });
      await password.press('Enter');
      await expect(page.locator('.login-form [role=alert]')).toBeInViewport();
      await expectWholeWords(
        page.locator('.login-card :is(h1,p,label,button)'),
        '[A-Za-z]{3,}|管理员|登录|用户名|密码|账号|服务|配置',
      );
    });

    await withEnlargedView(page, 320, 'page', async () => {
      await expect(header).toHaveCSS('position', 'sticky');
      await page.setViewportSize({ width: 320, height: 320 });
      const checkField = async () => {
        await expect(password).toBeFocused();
        await expect
          .poll(() =>
            password.evaluate((field) => {
              const r = field.getBoundingClientRect();
              return [r.top + 3, r.bottom - 3].every(
                (y) => document.elementFromPoint(r.left + r.width / 2, y) === field,
              );
            }),
          )
          .toBe(true);
      };
      await header.locator('.site-actions button').first().focus();
      await password.focus();
      await checkField();
      await page.locator('.login-form input').first().focus();
      await page.keyboard.press('Tab');
      await checkField();
      await page.setViewportSize({ width: 320, height: 844 });
      await expect(header).toHaveCSS('position', 'sticky');
      await expect(password).toBeFocused();
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await password.focus();
    await expect(password).toBeInViewport({ ratio: 1 });
    // The window can shrink without another focus event, e.g. on keyboard entry.
    await page.setViewportSize({ width: 390, height: 345 });
    await expect(password).toBeFocused();
    await expect(password).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Shift+Tab');
    const username = page.locator('.login-form input').first();
    await expect(username).toBeFocused();
    await expect
      .poll(() =>
        username.evaluate((field) => {
          const r = field.getBoundingClientRect();
          return document.elementFromPoint(r.left + r.width / 2, r.top + 3) === field;
        }),
      )
      .toBe(true);
  });

  for (const role of ['anonymous', 'admin'] as const) {
    test(`admin station label stays clear of header controls (${locale}, ${role})`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript((lang) => localStorage.setItem('nb.lang', lang), locale);
      await mockPublicConfig(page, 'admin');
      await mockRoleSession(page, 'admin', role);
      await page.goto(`${ADMIN_ORIGIN}/alerts`);
      await expect(
        page.locator(role === 'admin' ? '.nb-admin-header__actions' : '#admin-login-title'),
      ).toBeVisible();
      const header = page.locator('.nb-admin-header');
      await expect(header.locator('.nb-admin-header__suffix')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      for (const font of ['default', 'large', '32px', '22px', '24px']) {
        await page.evaluate((v) => {
          if (v.endsWith('px')) document.documentElement.style.fontSize = v;
          else document.documentElement.dataset.fontSize = v;
        }, font);
        for (const width of [305, 320, 375, 390, 401, 641, 768]) {
          await page.setViewportSize({ width, height: 850 });
          await expectHeaderControls(page);
          const { gap, overflow } = await header.evaluate((el) => {
            const label = el.querySelector('.nb-admin-header__suffix')!.getBoundingClientRect();
            const actions = el.querySelector('.site-actions')!.getBoundingClientRect();
            return { gap: actions.left - label.right, overflow: el.scrollWidth - el.clientWidth };
          });
          expect(gap, `${width}px ${font}`).toBeGreaterThanOrEqual(4);
          expect(overflow, `${width}px ${font}`).toBeLessThanOrEqual(1);
          if (role === 'anonymous') {
            expect(
              await page
                .locator('#admin-login-title')
                .evaluate((el) => el.scrollWidth - el.clientWidth),
            ).toBeLessThanOrEqual(1);
          }
        }
      }
      await checkLargeStationHeader(page);
      if (role === 'admin') {
        await checkZoomedMenus(page);
        await checkDrawerMenus(page);
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '32px';
        });
        await checkDrawerMenus(page, 320, 640);
        await checkDrawerMenus(page);
      }
    });
  }
}

for (const locale of ['en', 'zh'] as const) {
  test(`site logo leaves room for sign-in on small screens (${locale})`, async ({ page }) => {
    await page.addInitScript((language) => {
      localStorage.setItem('nb.lang', language);
      localStorage.setItem('nb.font-size', 'large');
    }, locale);
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'anonymous');
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(USER_ORIGIN + '/');
    await expect(page.locator('.nb-user-header a[href="/api/auth/discord/start"]')).toBeVisible();
    const mark = (await page.locator('.nb-user-header .nb-brand__mark').boundingBox())!;
    const language = (await page.locator('.nb-user-header .lang-switcher').boundingBox())!;
    expect(mark.x + mark.width).toBeLessThan(language.x);
    expect(language.height).toBeLessThanOrEqual(48);
    await checkLargeStationHeader(page);
    for (const font of ['22px', '24px', '32px']) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, font);
      for (const width of [305, 320, 353, 375, 416, 425, 466]) {
        await page.setViewportSize({ width, height: 800 });
        await expectHeaderControls(page);
        const header = page.locator('.nb-user-header');
        const logo = (await header.locator('.nb-brand__mark').boundingBox())!;
        const languages = (await header.locator('.lang-switcher').boundingBox())!;
        expect(logo.x + logo.width).toBeLessThan(languages.x);
        expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
    }
  });
}
