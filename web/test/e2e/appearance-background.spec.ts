import { resolve } from 'node:path';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import { expect, test } from './test';
import {
  assertReadableSelection,
  collectConsoleViolations,
  mockPublicConfig,
  mockRoleSession,
  userSession,
  webGLReadbackWarning,
} from './support';
import { USER_ORIGIN } from './ports';
import { loanActivity } from '../fixtures/loans';
import { appearanceFixtures } from './appearance-fixtures';
import { connection, mockConnectionResources } from './connection-fixtures';

for (const design of ['celestial', 'wandering', 'amber', 'heart-thief', 'elopement'])
  for (const mode of ['light', 'dark'])
    for (const width of [1440, 390])
      test(`background appreciation preserves page state ${design} ${mode} ${width}`, async ({
        page,
      }) => {
        const romance = design === 'heart-thief' || design === 'elopement';
        const guard = collectConsoleViolations(page, romance ? webGLReadbackWarning : undefined);
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.addInitScript((value) => {
          localStorage.setItem('nb.lang', 'zh');
          localStorage.setItem('nb.theme', value);
        }, mode);
        await mockRoleSession(page, 'user', 'user');
        await mockPublicConfig(page, 'user');
        await page.route('**/api/events', (route) =>
          route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' }),
        );
        await page.route('**/api/activities', (route) => route.fulfill({ json: loanActivity() }));
        await page.route('**/api/limited-activities', (route) => route.fulfill({ json: [] }));
        await page.route('**/api/gacha/entry', (route) =>
          route.fulfill({ json: { enabled: false, entered: false, pools: [] } }),
        );
        let selected = 'default';
        let unlocked = ['default'];
        let visible = ['default'];
        await page.route('**/api/appearance', (route) => {
          expect(route.request().method()).toBe('GET');
          return route.fulfill({
            json: { selected, unlocked, visible, updated_at: null },
          });
        });
        await page.goto(USER_ORIGIN + '/activities');
        const trigger = page.getByRole('button', { name: '欣赏背景', exact: true });
        await expect(page.locator('.loan-card')).toBeVisible();
        await expect(trigger).toHaveCount(0);
        const appearance = page.getByRole('button', { name: '装扮', exact: true });

        await appearance.click();
        await expect(page.locator('.nb-appearance-option')).toHaveCount(1);
        await expect(page.getByText('获得对应 SP 卡牌后解锁', { exact: true })).toHaveCount(0);
        await page.getByRole('button', { name: '关闭', exact: true }).click();
        visible = ['default', design];
        await page.reload();

        await appearance.click();
        await expect(page.locator('.nb-appearance-option')).toHaveCount(2);
        await expect(page.getByText('获得对应 SP 卡牌后解锁', { exact: true })).toBeVisible();
        await expect(page.locator('.nb-appearance-option input:disabled')).toHaveCount(1);
        await page.getByRole('button', { name: '关闭', exact: true }).click();
        selected = design;
        unlocked = ['default', design];
        await page.reload();
        const amount = page.locator('.loan-card select');
        await amount.selectOption('2');
        if (width < 1024) {
          // The drawer header cannot blur the page underneath it. Its
          // surface must still hide labels as they scroll past the menu.
          const opacity = await page.locator('.nb-user-header').evaluate((header) => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 1;
            const ctx = canvas.getContext('2d')!;
            ctx.fillStyle = getComputedStyle(header).backgroundColor;
            ctx.fillRect(0, 0, 1, 1);
            return ctx.getImageData(0, 0, 1, 1).data[3];
          });
          expect(opacity).toBe(255);
          await appearance.click();
        }
        await trigger.click();
        const view = page.getByRole('dialog', { name: '欣赏背景', exact: true });
        await expect(view).toBeVisible();
        await expect(page.locator('.nb-user-shell')).toBeHidden();
        const back = view.getByRole('button', { name: '返回页面', exact: true });
        await expect(back).toBeFocused();
        const artwork = page.locator('.nb-art-stage');
        if (width === 390) {
          const full = (await artwork.boundingBox())!;
          expect(full.width).toBe(width);
          expect(full.height).toBeCloseTo((width * 9) / 16, 1);
          expect(full.y + full.height / 2).toBeCloseTo(844 / 2, 1);
        }
        await page.keyboard.press('Tab');
        await expect(page.locator('.nb-user-shell :focus')).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (design === 'heart-thief') {
          await expect
            .poll(() =>
              page.locator('.nb-romance-still-character').evaluate((element) => {
                const stage = element.parentElement!.getBoundingClientRect();
                const box = element.getBoundingClientRect();
                const toe = box.top + (box.height * 1437) / 1488;
                return (stage.bottom - toe) / stage.height;
              }),
            )
            .toBeGreaterThan(0.03);
        }
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              `background-${design}-${mode}-${width}.png`,
            ),
          });
        await back.click();
        await expect(view).toHaveCount(0);
        await expect(page.locator('.nb-user-shell')).toBeVisible();
        await expect(amount).toHaveValue('2');
        await expect(trigger).toBeFocused();
        await trigger.click();
        if (romance) {
          await expect(view).toBeVisible();
          // Sample the first frame after returning, before a later reflow can hide a gap.
          await artwork.evaluate((stage) => {
            const observer = new ResizeObserver(() => {
              if (document.documentElement.dataset.backgroundView) return;
              observer.disconnect();
              const bounds = stage.getBoundingClientRect();
              const image = stage.querySelector('.nb-appearance-still')!.getBoundingClientRect();
              stage.dataset.firstFrameCovered = String(
                image.top <= bounds.top + 1 &&
                  image.bottom >= bounds.bottom - 1 &&
                  image.left <= bounds.left + 1 &&
                  image.right >= bounds.right - 1,
              );
            });
            observer.observe(stage);
          });
        }
        await page.keyboard.press('Escape');
        await expect(view).toHaveCount(0);
        await expect(trigger).toBeFocused();
        if (romance) {
          await expect(artwork).toHaveAttribute('data-first-frame-covered', 'true');
        }
        if (width < 1024) {
          await page.getByRole('button', { name: '关闭', exact: true }).click();
          await expect(page.locator('.nb-appearance-option').first()).toBeHidden();
          await page.evaluate(() => window.scrollTo(0, 0));
          await expect(artwork).toHaveCSS('position', 'relative');
          const frame = (await artwork.boundingBox())!;
          const header = (await page.locator('.nb-user-header').boundingBox())!;
          expect(frame.x).toBe(0);
          expect(frame.width).toBe(width);
          expect(frame.y).toBeCloseTo(header.height, 0);
          expect(frame.height).toBeGreaterThan(180);
          expect(frame.height).toBeLessThan(300);
          const main = (await page.locator('main').boundingBox())!;
          expect(main.y).toBeCloseTo(frame.y + frame.height, 0);
          await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
          await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
          expect((await artwork.boundingBox())!.y).toBeLessThan(frame.y);
          await page.evaluate(() => window.scrollTo(0, 0));
          const cover = page.getByRole('button', { name: '放大封面', exact: true });
          if (design === 'celestial' && mode === 'light')
            await cover.evaluate((button: HTMLButtonElement) => button.click());
          else await cover.click();
          await expect(view).toBeVisible();
          await back.click();
          await expect(cover).toBeFocused();
          await expect(amount).toHaveValue('2');
        }
        if (process.env.NONBIRI_VISUAL_DIR)
          await page.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              `background-restored-${design}-${mode}-${width}.png`,
            ),
          });
        if (romance) {
          const canvas = page.locator('.nb-appearance-backdrop');
          await page.emulateMedia({ reducedMotion: 'no-preference' });
          await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 15000 });
          const start = Number(await canvas.getAttribute('data-time'));
          await expect
            .poll(async () => Number(await canvas.getAttribute('data-time')))
            .toBeGreaterThan(start);
          if (process.env.NONBIRI_VISUAL_DIR)
            await page.screenshot({
              path: resolve(
                process.env.NONBIRI_VISUAL_DIR,
                `background-moving-${design}-${mode}-${width}.png`,
              ),
            });
        }
        guard.assertNone();
      });

test('the full painting stays in the viewport midway through a long list of services', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await appearanceFixtures(page, 'celestial', 'cover:h', 'user');
  await mockConnectionResources(page, undefined, () =>
    Array.from({ length: 20 }, (_, i) => ({
      ...connection,
      id: String(i + 1),
      name: '测试服务 ' + (i + 1),
    })),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(USER_ORIGIN + '/endpoints');
  const last = page.getByText('测试服务 20', { exact: true }).first();
  await expect(last).toBeVisible();
  await page.evaluate(() => window.scrollTo({ top: 600, behavior: 'instant' }));
  const appearance = page.getByRole('button', { name: '装扮', exact: true });
  await appearance.click();
  const trigger = page.getByRole('button', { name: '欣赏背景', exact: true });
  // Like a touch browser that activates a button without giving it focus.
  await trigger.evaluate((button: HTMLButtonElement) => button.click());
  const viewer = page.getByRole('dialog', { name: '欣赏背景', exact: true });
  await expect(viewer).toBeVisible();
  const stage = page.locator('.nb-art-stage');
  await expect(stage).toBeInViewport({ ratio: 1 });
  const full = (await stage.boundingBox())!;
  expect(full.y + full.height / 2).toBeCloseTo(844 / 2, 0);
  await viewer.getByRole('button', { name: '返回页面', exact: true }).click();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeHidden();
  await expect(appearance).toBeFocused();
  await expect(last).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBeCloseTo(600, 0);
  guard.assertNone();
});

for (const lang of ['zh', 'en']) {
  test('enlarged appearance controls, locks and save in ' + lang, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((locale) => localStorage.setItem('nb.lang', locale), lang);
    await appearanceFixtures(page, 'wandering', 'cover:h', 'user');
    const state = {
      selected: 'wandering',
      unlocked: ['default', 'wandering', 'celestial'],
      visible: ['default', 'wandering', 'celestial', 'amber'],
      updated_at: 1,
    };
    const saves: string[] = [];
    await page.route('**/api/appearance', (route) => {
      if (route.request().method() === 'POST') {
        state.selected = route.request().postDataJSON().selected;
        saves.push(state.selected);
      }
      return route.fulfill({ json: state });
    });
    await page.goto(USER_ORIGIN + '/activities');
    const open = page.getByRole('button', {
      name: lang === 'zh' ? '装扮' : 'Appearance',
      exact: true,
    });
    await open.click();
    const panel = page.locator('.nb-sheet:has(.nb-appearance-options)');
    const select = panel.locator('select.theme-select');
    const save = panel.locator('.nb-sheet__foot button');
    await expect(panel.locator('[data-preview="amber"] input')).toBeDisabled();
    for (const width of [280, 320, 432, 540, 820, 1200]) {
      await withEnlargedView(page, width, 'both', async () => {
        await expectControlsInFrame(
          panel.locator(
            '.nb-sheet__head, .nb-sheet__body, .nb-appearance-option, .nb-seg, .nb-sheet__foot button',
          ),
          '.nb-sheet',
        );
        await expectControlsInFrame(
          panel.locator('.nb-appearance-option__copy'),
          '.nb-appearance-option',
        );
        await expectWholeWords(
          panel.locator(
            '.nb-sheet__title, .nb-seg label, .nb-appearance-setting > strong, .nb-appearance-option__copy, .nb-sheet__foot button, .nb-background-view-in-sheet:visible',
          ),
          '[A-Za-z]{3,}|已选择|跟随系统|完整动效|静态画面|均衡|应用装扮|欣赏背景',
        );
      });
    }
    await withEnlargedView(page, 320, 'both', async () => {
      await assertReadableSelection(select);
      await select.selectOption('dark');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await assertReadableSelection(select);
      await panel.getByText(lang === 'zh' ? '静态画面' : 'Still image', { exact: true }).click();
      await panel.getByText(lang === 'zh' ? '最高' : 'Highest', { exact: true }).click();
      await panel.getByText(lang === 'zh' ? '均衡' : 'Balanced', { exact: true }).click();
      await panel.locator('[data-preview="celestial"] input').check();
      expect(saves).toEqual([]);
      await save.scrollIntoViewIfNeeded();
      await expect(save).toBeInViewport({ ratio: 0.99 });
      await save.click();
      await expect(panel).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('data-appearance', 'celestial');
      expect(saves).toEqual(['celestial']);
    });
  });
}

test('an appearance save for an earlier login reloads the session without replaying the draft', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await appearanceFixtures(page, 'wandering', 'cover:h', 'user');
  const current = userSession('user');
  const original = current.user.id;
  let switched = false;
  const saves: (string | null)[] = [];
  const reads: (string | null)[] = [];
  await page.route('**/api/session', (route) => route.fulfill({ json: current }));
  await page.route('**/api/appearance', (route) => {
    const request = route.request();
    const account = request.headers()['x-expected-user-id'] ?? null;
    if (request.method() === 'POST') saves.push(account);
    else reads.push(account);
    if (switched && account !== current.user.id) {
      return route.fulfill({
        status: 409,
        json: { error: { code: 'conflict', message: 'profile changed' } },
      });
    }
    return route.fulfill({
      json: {
        selected: switched ? 'default' : 'wandering',
        unlocked: ['default', 'wandering', 'celestial'],
        updated_at: 1,
      },
    });
  });
  await page.goto(USER_ORIGIN + '/activities');
  const open = page.getByRole('button', { name: 'Appearance', exact: true });
  await open.click();
  const sheet = page.locator('.nb-sheet:has(.nb-appearance-options)');
  await sheet.locator('[data-preview="celestial"] input').check();
  current.user.id = '2';
  current.user.username = 'second-account';
  switched = true;
  await sheet.locator('.nb-sheet__foot button').click();
  await expect.poll(() => saves).toEqual([original]);
  await expect.poll(() => reads.at(-1)).toBe(current.user.id);
  expect(reads[0]).toBe(original);
  await expect(sheet).toHaveCount(0);
  await open.click();
  await expect(sheet.locator('[data-preview="default"] input')).toBeChecked();
  expect(saves).toEqual([original]);
});

test('looking at the current background preserves the unconfirmed appearance until dismissal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await appearanceFixtures(page, 'wandering', 'cover:h', 'user');
  let saves = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/appearance' && request.method() !== 'GET')
      saves++;
  });
  await page.goto(USER_ORIGIN + '/activities');
  const open = page.getByRole('button', { name: 'Appearance', exact: true });
  await open.click();
  const panel = page.getByRole('dialog', { name: 'Appearance', exact: true });
  const current = panel.locator('[data-preview="wandering"] input');
  const alternative = panel.locator('[data-preview="celestial"] input');
  await expect(current).toBeChecked();
  await alternative.check();
  await expect(alternative).toBeChecked();
  const look = panel.getByRole('button', { name: 'View background' });
  await look.click();
  const viewer = page.getByRole('dialog', { name: 'View background' });
  await expect(viewer).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'wandering');
  await page.keyboard.press('Escape');
  await expect(look).toBeFocused();
  await expect(look).toBeInViewport({ ratio: 0.99 });
  await expect(alternative).toBeChecked();
  const moments = panel.locator('[data-preview="heart-moment"] input');
  await moments.check();
  const choice = panel.locator('input[name="heart-moment"][value="cover:permanent"]');
  await choice.check();
  const search = panel.locator('.nb-moment-picker input:not([type="radio"])').first();
  await search.fill('no matching design');
  await look.click();
  await expect(viewer).toBeVisible();
  await viewer.getByRole('button', { name: 'Return to page' }).click();
  await expect(moments).toBeChecked();
  await expect(search).toHaveValue('no matching design');
  await search.fill('');
  await expect(choice).toBeChecked();
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await open.click();
  await expect(current).toBeChecked();
  expect(saves).toBe(0);
});

test('enlarged background viewer fits the entire artwork and keeps both controls operable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await appearanceFixtures(page, 'wandering', 'cover:h', 'user');
  await page.goto(USER_ORIGIN + '/activities');
  const field = page.locator('.loan-card select');
  await field.selectOption('2');
  const trigger = page.getByRole('button', { name: 'View background', exact: true });
  await trigger.click();
  const viewer = page.getByRole('dialog', { name: 'View background' });
  const back = viewer.getByRole('button', { name: 'Return to page' });
  const art = page.locator('.nb-art-stage');
  for (const [width, height] of [
    [1440, 900],
    [568, 320],
    [320, 844],
  ]) {
    await withEnlargedView(page, width, 'both', async () => {
      await page.setViewportSize({ width, height });
      await expect(viewer).toBeVisible();
      const frame = (await art.boundingBox())!;
      const target = Math.min(width, (height * 16) / 9);
      expect(frame.width).toBeCloseTo(target, 0);
      expect(frame.height).toBeCloseTo((target * 9) / 16, 0);
      expect(frame.x + frame.width / 2).toBeCloseTo(width / 2, 0);
      expect(frame.y + frame.height / 2).toBeCloseTo(height / 2, 0);
      await expect(back).toBeInViewport({ ratio: 0.99 });
      await back.click({ trial: true });
      expect(await viewer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (width === 320) {
        const near = viewer.getByRole('button', { name: 'Close-up', exact: true });
        await expect(near).toBeInViewport({ ratio: 0.99 });
        const caption = viewer.locator('.nb-background-view__caption');
        await expectWholeWords(caption.locator('strong'));
        await expect(caption).toHaveAttribute('tabindex', '0');
        await near.focus();
        await page.keyboard.press('Tab');
        await expect(caption).toBeFocused();
        await page.keyboard.press('End');
        await expect
          .poll(() => caption.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
          .toBeLessThanOrEqual(1);
        await page.keyboard.press('Tab');
        await expect(back).toBeFocused();
        const desc = (await caption.boundingBox())!;
        expect(desc.y).toBeGreaterThanOrEqual(frame.y + frame.height - 1);
        expect(desc.y + desc.height).toBeLessThanOrEqual(height + 1);
        await near.click();
        const full = viewer.getByRole('button', { name: 'Full scene', exact: true });
        await expect(full).toBeInViewport({ ratio: 0.99 });
        const zoomed = (await art.boundingBox())!;
        const actions = (await viewer.locator('.nb-background-view__actions').boundingBox())!;
        expect(zoomed.y).toBeGreaterThanOrEqual(actions.y + actions.height - 1);
        expect(zoomed.height).toBeGreaterThan(frame.height);
        await full.click();
        await expect(near).toBeVisible();
        await back.click();
        await expect(page.getByRole('button', { name: 'Appearance', exact: true })).toBeFocused();
      }
    });
  }
  await expect(viewer).toHaveCount(0);
  await expect(field).toHaveValue('2');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.nb-art-open').click();
  await expect(viewer).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(field).toHaveValue('2');
});

for (const [path, ready] of [
  ['/activities', '.loan-card select'],
  ['/keys', '.api-key-summary .nb-stack strong'],
]) {
  test('portrait artwork gives enlarged content its own row on ' + path, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await appearanceFixtures(page, 'amber', 'cover:h', 'user');
    await page.goto(USER_ORIGIN + path);
    await expect(page.locator(ready).first()).toBeVisible();
    const art = page.locator('.nb-art-stage');
    const main = page.locator('main');
    const actor = art.locator('.nb-amber-still-character');
    await expect(actor).toBeVisible();
    await expect(art).toHaveCSS('position', 'fixed');
    const original = (await main.boundingBox())!;
    expect(original.width).toBeLessThan(1440);
    for (const width of [1407, 1408, 1440]) {
      await withEnlargedView(page, width, 'both', async () => {
        await expect(art).toHaveCSS('position', 'relative');
        const banner = (await art.boundingBox())!;
        const header = (await page.locator('.nb-user-header').boundingBox())!;
        const body = (await main.boundingBox())!;
        expect(banner.y).toBeCloseTo(header.y + header.height, 0);
        expect(banner.width).toBeCloseTo(width, 0);
        expect(banner.height).toBeGreaterThan(0);
        expect(banner.height).toBeLessThan(420);
        expect(body.y).toBeGreaterThanOrEqual(banner.y + banner.height - 1);
        expect(body.width).toBeCloseTo(width, 0);
        expect((await page.locator('.nb-user-shell__footer').boundingBox())!.width).toBeCloseTo(
          width,
          0,
        );
        await expect
          .poll(async () => {
            const hero = (await actor.boundingBox())!;
            return (
              hero.x >= banner.x &&
              hero.x + hero.width <= banner.x + banner.width + 1 &&
              hero.y >= banner.y - 1 &&
              hero.y + hero.height <= banner.y + banner.height + 1
            );
          })
          .toBe(true);
      });
    }
    await expect(art).toHaveCSS('position', 'fixed');
    expect((await main.boundingBox())!.width).toBeCloseTo(original.width, 0);
  });
}

test('a long workspace fits the wallpaper below the header even when the shell contains it', async ({
  page,
}) => {
  const guard = collectConsoleViolations(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await appearanceFixtures(page, 'amber', 'cover:h', 'user');
  await page.goto(USER_ORIGIN + '/keys');
  await expect(page.locator('.api-key-summary .nb-stack strong').first()).toBeVisible();
  const stage = page.locator('.nb-art-stage');
  await expect(stage).toHaveCSS('position', 'fixed');
  await page.addStyleTag({ content: '.nb-user-shell { contain: layout; min-height: 3400px; }' });
  const checkFrame = async () => {
    await expect
      .poll(async () =>
        stage.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const header = document.querySelector('.nb-user-header')!.getBoundingClientRect();
          return Math.max(
            Math.abs(box.top - header.bottom),
            Math.abs(box.bottom - innerHeight),
            Math.abs(box.width - document.documentElement.clientWidth),
          );
        }),
      )
      .toBeLessThanOrEqual(1);
  };
  for (const top of [0, 600, 2200]) {
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), top);
    await checkFrame();
    expect(await page.evaluate(() => scrollY)).toBeCloseTo(top, 0);
  }
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    document.documentElement.style.zoom = '2';
  });
  await checkFrame();
  await page.evaluate(() => document.documentElement.style.removeProperty('zoom'));
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(stage).toHaveCSS('position', 'relative');
  // The media query switches first. Wait for the resize observer to remove
  // the sticky slot before comparing boxes from the same layout.
  await expect(stage).toHaveCSS('order', '0');
  await expect(stage).toHaveCSS('margin-bottom', '0px');
  const band = (await stage.boundingBox())!;
  expect((await page.locator('main').boundingBox())!.y).toBeGreaterThanOrEqual(
    band.y + band.height - 1,
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkFrame();
  guard.assertNone();
});

test('the lunar portrait band clears the enlarged header once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await appearanceFixtures(page, 'ink-spring');
  await page.goto(USER_ORIGIN + '/activities');
  const art = page.locator('.nb-art-stage[data-lunar]');
  await expect(art.locator('.nb-lunar__actor')).toBeVisible();
  await withEnlargedView(page, 1440, 'both', async () => {
    await expect(art).toHaveCSS('position', 'relative');
    const header = (await page.locator('.nb-user-header').boundingBox())!;
    const banner = (await art.boundingBox())!;
    const main = (await page.locator('main').boundingBox())!;
    expect(banner.y).toBeCloseTo(header.y + header.height, 0);
    expect(main.y).toBeGreaterThanOrEqual(banner.y + banner.height - 1);
  });
});

for (const moment of ['cover:permanent', 'illustration:a']) {
  test('shows the painting as a scrolling cover and expands ' + moment, async ({ page }) => {
    await appearanceFixtures(page, 'heart-moment', moment);
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    await page.goto(USER_ORIGIN + '/');
    const painting = page.locator('.nb-moment-backdrop__scene');
    await expect(page.locator('.nb-moment-backdrop')).toHaveAttribute('data-moment', moment);
    await expect(page.locator('.nb-art-stage img, .nb-art-stage canvas')).toHaveCount(1);
    await painting.evaluate((image: HTMLImageElement) => image.decode());

    for (const width of [1600, 1180, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(painting).toHaveCSS('object-fit', 'cover');
      await expect(page.locator('.nb-art-stage')).toHaveCSS('position', 'relative');
      const box = (await painting.boundingBox())!;
      const header = (await page.locator('.nb-user-header').boundingBox())!;
      expect(box.y).toBeCloseTo(header.y + header.height, 0);
      expect(box.width).toBe(width);
      expect(box.height).toBeLessThanOrEqual(800 * 0.36 + 1);
      if (width === 390) expect(box.height).toBeCloseTo((width * 9) / 16, 0);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
      expect((await painting.boundingBox())!.y).toBeLessThan(box.y);
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: resolve(
            process.env.NONBIRI_VISUAL_DIR,
            moment.split(':')[0] + '-' + width + '.png',
          ),
        });
      if (width < 1120) await page.getByRole('button', { name: 'Appearance', exact: true }).click();
      await page.getByRole('button', { name: 'View background', exact: true }).click();
      await expect(painting).toHaveCSS('object-fit', 'contain');
      expect(await painting.boundingBox()).toEqual({ x: 0, y: 0, width, height: 800 });
      await page.getByRole('button', { name: 'Return to page', exact: true }).click();
      if (width < 1120) await page.keyboard.press('Escape');
    }
  });
}

for (const mode of ['light', 'dark']) {
  test('keeps the Hello Tomorrow crown below the actual header in ' + mode, async ({ page }) => {
    await appearanceFixtures(page, 'tomorrow');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((mode) => {
      localStorage.setItem('nb.lang', 'en');
      localStorage.setItem('nb.theme', mode);
    }, mode);
    await page.goto(USER_ORIGIN + '/activities');
    const hero = page.locator('.nb-tomorrow-still img').last();
    await hero.evaluate((img: HTMLImageElement) => img.decode());
    // The first opaque crown pixels are at row 8 in both 1024 × 1536 source plates.
    const header = page.locator('.nb-user-header');
    for (const [width, height] of [
      [1600, 900],
      [2560, 600],
      [1440, 1400],
      [1280, 720],
      [1265, 720],
      [1120, 720],
      [1119, 720],
      [768, 720],
      [844, 390],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      if (width < 1120) {
        const stage = page.locator('.nb-art-stage');
        await expect(stage).toHaveCSS('position', 'relative');
        const box = (await stage.boundingBox())!;
        expect(box.width).toBe(width);
        expect(box.height).toBeLessThanOrEqual(height * 0.36 + 1);
      } else if (width <= 1280) {
        const shell = (await page.locator('.nb-user-shell').boundingBox())!;
        const band = (await page.locator('.nb-art-stage').boundingBox())!;
        expect(band.x).toBe(shell.x);
        expect(band.width).toBe(shell.width);
        expect(band.height).toBeLessThanOrEqual(height * 0.36 + 1);
      }
      await expect
        .poll(async () => {
          const rect = (await hero.boundingBox())!;
          const bar = (await header.boundingBox())!;
          return rect.y + (rect.height * 8) / 1536 - (bar.y + bar.height);
        })
        .toBeGreaterThan(0);
      if (process.env.NONBIRI_VISUAL_DIR)
        await page.screenshot({
          path: resolve(process.env.NONBIRI_VISUAL_DIR, 'tomorrow-' + mode + '-' + width + '.png'),
        });
    }
    // The very first portrait frame must already restore the source plate's proportions.
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await page.getByRole('button', { name: 'View background', exact: true }).click();
    const back = page.getByRole('button', { name: 'Return to page', exact: true });
    await expect(back).toBeVisible();
    await expect
      .poll(async () => {
        const box = (await hero.boundingBox())!;
        return box.width / box.height;
      })
      .toBeCloseTo(2 / 3, 2);
    await hero.evaluate((image) => {
      const observer = new ResizeObserver(() => {
        if (document.documentElement.dataset.backgroundView) return;
        observer.disconnect();
        const box = image.getBoundingClientRect();
        image.dataset.firstAspect = String(box.width / box.height);
      });
      observer.observe(image.closest('.nb-art-stage')!);
    });
    await back.click();
    await expect(hero).toHaveAttribute('data-first-aspect', /.+/);
    expect(Number(await hero.getAttribute('data-first-aspect'))).toBeCloseTo(2 / 3, 2);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 800 });
    // Text scaling or wrapped controls can make the bar taller than the minimum 4.25rem.
    const loops = await header.evaluate(async (el) => {
      let count = 0;
      const record = (event: ErrorEvent) => {
        if (event.message.includes('ResizeObserver loop')) count++;
      };
      window.addEventListener('error', record);
      const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      try {
        for (const height of ['104px', '84px', '104px']) {
          el.style.minHeight = height;
          await paint();
          await paint();
        }
        return count;
      } finally {
        window.removeEventListener('error', record);
      }
    });
    expect(loops).toBe(0);
    const stage = page.locator('.nb-art-stage');
    await expect.poll(async () => (await stage.boundingBox())?.y).toBe(104);
    let fail = true;
    await page.route('**/motion/r-chatgpt/body.webp', (route) =>
      fail ? route.abort() : route.continue(),
    );
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Appearance', exact: true });
    await sheet.getByText('Full motion', { exact: true }).click();
    await expect(sheet.getByRole('status')).toContainText('Showing the still artwork');
    await expect(hero).toBeVisible();
    const still = (await hero.boundingBox())!;
    expect(still.y + (still.height * 8) / 1536).toBeGreaterThan(104);
    fail = false;
    await sheet.getByRole('button', { name: 'Retry animation' }).click();
    const canvas = stage.locator('canvas');
    await expect(canvas).toHaveCount(1);
    await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 25_000 });
    await expect(hero).toBeHidden();
    expect(await canvas.boundingBox()).toEqual(await stage.boundingBox());
    await sheet.getByRole('button', { name: 'Close', exact: true }).click();
    await expect
      .poll(async () => Number(await canvas.getAttribute('data-time')))
      .toBeGreaterThan(0);
    if (process.env.NONBIRI_VISUAL_DIR)
      await page.screenshot({
        path: resolve(process.env.NONBIRI_VISUAL_DIR, 'tomorrow-' + mode + '-motion.png'),
      });
  });
}
