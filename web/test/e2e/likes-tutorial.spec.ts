import { testDuelText } from '../../src/user/games/common/duel/copy.test-support';
import { duelCopyKeys } from '../../src/user/games/common/duel/copy';
import { expect, test, type Page } from './test';
import {
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  withEnlargedView,
} from '../controls';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { catalogWire } from '../../src/user/games/likes/testCatalog';
import { tutorialData } from '../../src/user/games/likes/tutorial/data';
import { tutorialSteps } from '../../src/user/games/likes/tutorial/steps';
import { tutorialStorageKey } from '../../src/user/games/likes/tutorial/storage';

async function setup(page: Page, { open = false, mismatch = false } = {}) {
  const snapshot = gamesSnapshotWire();
  const hash = mismatch ? 'a'.repeat(64) : tutorialData.contentHash;
  if (open) {
    snapshot.likes.enabled = true;
    snapshot.likes.modes.quick.enabled = true;
    snapshot.likes.modes.quick.content_hash = hash;
    snapshot.likes.modes.standard.enabled = true;
  }
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  let queued = false;
  const writes: string[] = [];
  await page.route('**/api/games**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') writes.push(path);
    if (path === '/api/games') return route.fulfill({ json: snapshot });
    if (path.endsWith('/catalog'))
      return route.fulfill({
        json: catalogWire({ quick: hash, standard: 'b'.repeat(64) }),
      });
    if (path.endsWith('/state'))
      return route.fulfill({
        json: {
          server_now: 1800000000,
          current: null,
          latest_result: null,
          queue: queued
            ? {
                mode: 'quick',
                id: 'likq_AAAAAAAAAAAAAAAAAAAAAA',
                revision: '1',
                deadline: 1800000110,
                ticket: '1',
                payment: { general: '1', game: '0' },
                terms_hash: 'a'.repeat(64),
                rules_version: 1,
                loadout: tutorialData.selection,
              }
            : null,
        },
      });
    return route.fallback();
  });
  await page.goto(`${USER_ORIGIN}/games/likes`);
  return {
    writes,
    queue: () => {
      queued = true;
    },
  };
}

for (const [device, width, height] of [
  ['desktop', 1440, 1000],
  ['mobile', 390, 844],
  ['landscape', 639, 360],
] as const)
  test(`local tutorial completes ten authoritative rounds on ${device}`, async ({ page }) => {
    test.setTimeout(120000);
    const errors = collectConsoleViolations(page);
    const mobile = device !== 'desktop';
    await page.setViewportSize({ width, height });
    await page.emulateMedia({
      reducedMotion: mobile ? 'reduce' : 'no-preference',
      colorScheme: mobile ? 'dark' : 'light',
    });
    const { writes } = await setup(page);
    await page.getByRole('button', { name: 'Start tutorial', exact: true }).click();
    const dialog = page.locator('.likes-tutorial');
    await expect(dialog).toBeVisible();
    await page.clock.install();
    const steps = tutorialSteps(testDuelText(duelCopyKeys));
    const heading = dialog.locator('.likes-tutorial-tip h3');
    const jump = dialog.getByRole('button', { name: 'Show action', exact: true });
    for (const [index, step] of steps.entries()) {
      await expect(heading).toHaveText(step.title);
      if (device === 'landscape' && index > 0) {
        await expect(heading).toBeFocused();
        await expect(heading).toBeInViewport({ ratio: 1 });
      }
      if (step.kind === 'finish') break;
      if (step.kind === 'resolution') {
        await page.clock.runFor(tutorialData.rounds[step.round - 1].seconds * 1000 + 200);
        continue;
      }
      const target =
        step.target === 'continue'
          ? dialog.locator('[data-tutorial-next]')
          : dialog.locator('[data-guide-active]');
      if (step.target !== 'continue') {
        await expect(target).toHaveCount(1);
        if (device === 'landscape') {
          await page.keyboard.press('Tab');
          await expect(jump).toBeFocused();
          if (index === 1) {
            await page.setViewportSize({ width: 390, height: 844 });
            await expect(jump).toBeFocused();
            await expect(jump).toBeInViewport();
          }
          await page.keyboard.press('Enter');
          if (index === 1) {
            await expect(target).toBeFocused();
            await page.setViewportSize({ width, height });
            await expect
              .poll(() =>
                target.evaluate((element) => {
                  const rect = element.getBoundingClientRect();
                  return element.contains(
                    document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
                  );
                }),
              )
              .toBe(true);
          }
        } else {
          await expect(jump).toBeHidden();
        }
        await expect(target).toBeFocused();
        await expect(target).toBeInViewport();
        expect(
          await dialog
            .locator('.likes-tutorial-surface button:not([inert]):not([data-guide-active])')
            .count(),
        ).toBe(0);
      }
      if ([1, 7, 16, 45].includes(index))
        await page.screenshot({
          path: `../tmp/tutorial-${device}-${index}.png`,
        });
      if (step.value) await target.selectOption(step.value);
      else await target.click();
    }
    await expect(dialog.locator('.likes-tutorial-tip h3')).toContainText('66–60');
    expect(await page.evaluate((key) => localStorage.getItem(key), tutorialStorageKey)).toBe(
      'completed',
    );
    await page.getByRole('button', { name: 'Use teaching loadout' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.likes-skill-option input:checked')).toHaveCount(5);
    expect(writes).toEqual([]);
    errors.assertNone();
  });

for (const lang of ['zh', 'en'] as const)
  test(`first practice invitation keeps actions readable at high zoom in ${lang}`, async ({
    page,
  }) => {
    await page.addInitScript((value) => localStorage.setItem('nb.lang', value), lang);
    const { writes } = await setup(page);
    const invite = page.locator('.likes-tutorial-invite');
    const buttons = invite.getByRole('button');
    await expect(buttons).toHaveCount(2);
    for (const width of [280, 393]) {
      await withEnlargedView(page, width, 'both', async () => {
        await expectControlsInFrame(buttons, '.nb-note');
        await expectWholeWords(
          invite.locator('strong,button'),
          '[A-Za-z]{3,}|第一次|一起|练习|一局|开始|新手|引导|暂时|跳过',
        );
        if (lang === 'zh') await expectSingleLineActions(buttons, 2);
      });
    }
    expect(writes).toEqual([]);
  });

test('practice stays on screen and returns to the mode step after the invitation disappears', async ({
  page,
}) => {
  const { writes } = await setup(page, { open: true });
  await withEnlargedView(page, 280, 'both', async () => {
    await page.getByRole('button', { name: 'Start tutorial', exact: true }).click();
    const dialog = page.locator('.likes-tutorial');
    const next = dialog.locator('[data-tutorial-next]');
    await expect(next).toBeVisible();
    await expect(dialog).toBeInViewport({ ratio: 0.99 });
    await expectWholeWords(
      dialog.locator(
        'header h2, header button, .likes-tutorial-toolbar button, .likes-tutorial-tip small, [data-tutorial-next]',
      ),
    );
    await next.click();
    await expect(dialog.locator('.likes-tutorial-tip h3')).toBeFocused();
    const jump = dialog.getByRole('button', { name: 'Show action' });
    await jump.click();
    const target = dialog.locator('[data-guide-active]');
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport({ ratio: 0.99 });
    await expectWholeWords(
      dialog.locator('.likes-role-option > strong, .likes-harness-grid button > strong'),
    );
    await target.click();
    await jump.click();
    const name = target.locator(':scope > strong');
    await expect(name).toHaveText('Codex');
    await expect(name).toBeInViewport({ ratio: 0.99 });
    const portrait = page.viewportSize()!;
    await page.setViewportSize({ width: 812, height: 400 });
    await expect(target).toBeFocused();
    await expect(name).toBeInViewport({ ratio: 0.99 });
    await page.setViewportSize(portrait);
    await expect(name).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press('Escape');
    const mode = page.locator('.likes-loadout-step > summary').first();
    await expect(mode).toBeFocused();
    await expect(mode).toBeInViewport();
    await page.keyboard.press('Tab');
    await expect(page.locator('.likes-modes button[aria-pressed="true"]')).toBeFocused();
  });
  expect(writes).toEqual([]);
});

test('the practice version warning fits a zoomed desktop and returns to the chosen mode', async ({
  page,
}) => {
  const { writes } = await setup(page, { open: true, mismatch: true });
  await withEnlargedView(page, 1280, 'both', async () => {
    const standard = page.locator('.likes-modes button').filter({ hasText: 'Standard' });
    await standard.click();
    await page.getByRole('button', { name: 'Start tutorial', exact: true }).click();
    const dialog = page.locator('.likes-tutorial');
    await expect(dialog.getByRole('alert')).toContainText('does not match');
    await expect(dialog).toBeInViewport({ ratio: 0.99 });
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(standard).toBeFocused();
    await expect(standard).toBeInViewport();
    await expect(standard).toHaveAttribute('aria-pressed', 'true');
  });
  expect(writes).toEqual([]);
});

test('skipping the invitation keeps the other tab on its current control', async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  const here = await setup(page, { open: true });
  const there = await setup(other, { open: true });
  const more = other.getByRole('button', { name: 'More', exact: true });
  await expect(other.locator('.likes-tutorial-invite')).toBeVisible();
  await more.focus();
  await page.getByRole('button', { name: 'Skip for now', exact: true }).click();
  await expect(page.locator('.likes-modes button[aria-pressed="true"]')).toBeFocused();
  await expect(other.locator('.likes-tutorial-invite')).toHaveCount(0);
  await expect(more).toBeFocused();
  expect([...here.writes, ...there.writes]).toEqual([]);
  await other.close();
});

test('skipping persists, replay and refresh restart, unavailable storage remains usable', async ({
  page,
}) => {
  const { writes } = await setup(page);
  await page.getByRole('button', { name: 'Start tutorial', exact: true }).click();
  await page.locator('[data-tutorial-next]').click();
  await page.getByRole('button', { name: 'Skip tutorial', exact: true }).click();
  expect(await page.evaluate((key) => localStorage.getItem(key), tutorialStorageKey)).toBe(
    'skipped',
  );
  await page.reload();
  await expect(page.locator('.likes-tutorial-invite')).toHaveCount(0);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Tutorial', exact: true }).click();
  await expect(page.locator('.likes-tutorial-tip h3')).toHaveText('Let’s play a practice match');
  await page.locator('[data-tutorial-next]').click();
  await page.reload();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Tutorial', exact: true }).click();
  await expect(page.locator('.likes-tutorial-tip h3')).toHaveText('Let’s play a practice match');
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new Error('storage unavailable');
    };
  });
  await page.getByRole('button', { name: 'Skip tutorial', exact: true }).click();
  await expect(page.locator('.likes-tutorial')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'More', exact: true })).toBeFocused();
  expect(writes).toEqual([]);
});

test('an actual queue discovered while teaching takes precedence immediately', async ({ page }) => {
  const errors = collectConsoleViolations(page);
  const fixture = await setup(page);
  await page.getByRole('button', { name: 'Start tutorial', exact: true }).click();
  await expect(page.locator('.likes-tutorial')).toBeVisible();
  fixture.queue();
  await expect(page.locator('.likes-tutorial')).toHaveCount(0);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Tutorial', exact: true })).toBeDisabled();
  expect(fixture.writes).toEqual([]);
  errors.assertNone();
});

test('mobile loadout details restore the control that opened them without native click focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { writes } = await setup(page, { open: true });
  await page.getByRole('button', { name: 'Skip for now', exact: true }).click();
  await page.locator('.likes-modes button').last().click();
  const steps = page.locator('.likes-loadout-step > summary');
  const editor = page.locator('.likes-loadout');
  const role = editor.locator('[data-guide="role:DeepSeek"]');
  const details = editor.locator('.nb-expandable-panel');
  const glossary = page.locator('.likes-glossary');
  // A pointer click on WebKit may not move focus before the panel opens.
  await editor.evaluate((el) =>
    el.addEventListener('mousedown', (event) => event.preventDefault()),
  );
  await steps.nth(1).click();
  await role.click();
  await expect(details.locator('h2')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(role).toBeFocused();
  await role.press('Enter');
  await details.locator('.likes-term').click();
  await expect(glossary).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(role).toBeFocused();
  await expect(role).toHaveAttribute('aria-pressed', 'true');
  await steps.nth(2).click();
  const harness = editor.locator('[data-guide="harness:H03"]');
  await harness.click();
  await expect(glossary).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(harness).toBeFocused();
  const info = editor.locator('.likes-harness-option .likes-info').first();
  await info.click();
  await glossary.locator('header button').first().click();
  await expect(info).toBeFocused();
  await expect(harness).toHaveAttribute('aria-pressed', 'true');
  await steps.last().click();
  const skill = editor.locator('[data-guide="equip:DS01"]');
  await expect(skill).toBeChecked();
  await skill.click();
  await expect(glossary).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(skill).toBeFocused();
  await expect(skill).not.toBeChecked();
  await steps.nth(1).click();
  await role.click();
  await expect(details.locator('h2')).toBeFocused();
  await details.locator('.nb-expandable-panel__head button').click();
  await expect(role).toBeFocused();
  await expect(skill).not.toBeChecked();
  await role.click();
  const other = editor.locator('[data-guide="role:ChatGPT"]');
  await other.click();
  await expect(details.locator('h2')).toHaveText('ChatGPT');
  await expect(details.locator('h2')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(other).toBeFocused();
  await expect(harness).toHaveAttribute('aria-pressed', 'true');
  await other.click();
  await steps.last().click();
  await expect(details).toBeHidden();
  await expect(editor.locator('[data-guide="equip:GPT01"]')).toBeChecked();
  expect(writes).toEqual([]);
});

test('Chinese rules support related reading and versions on a narrow dark screen', async ({
  page,
}) => {
  const errors = collectConsoleViolations(page);
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'zh');
    localStorage.setItem('nb.theme', 'dark');
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await page.locator('.likes-loadout-step > summary').filter({ hasText: '4 · 技能' }).click();
  await page
    .locator('.likes-skill-option')
    .filter({ has: page.locator('[data-guide="equip:GPT01"]') })
    .getByRole('button')
    .click();
  const reader = page.locator('.likes-reader');
  await expect(reader).toBeVisible();
  await reader.getByRole('button', { name: '蒸馏 II', exact: true }).click();
  const term = reader.locator('.likes-reader-main .likes-term').first();
  await expect(term).toHaveCSS('text-decoration-line', 'underline');
  expect(
    await term.evaluate(
      (el) => getComputedStyle(el).color !== getComputedStyle(el.parentElement!).color,
    ),
  ).toBe(true);
  await term.click();
  await reader.getByRole('button', { name: '← 返回上一词条' }).click();
  await expect(reader.getByRole('button', { name: '蒸馏 II', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(reader.locator('.likes-flavor blockquote')).toBeVisible();
  await expect(reader.locator('.likes-flavor figcaption')).toHaveCount(0);
  await expect(reader).not.toContainText('玩梗台词');
  await expect(reader).not.toContainText('Buff ID');
  const navigation = reader.getByRole('navigation');
  const search = navigation.getByRole('textbox');
  const title = reader.locator('.likes-reader-main > h3');
  const original = await title.textContent();
  await search.fill('no-such-entry');
  await expect(navigation.getByRole('button')).toHaveCount(0);
  await expect(navigation.getByRole('status')).toContainText('清空搜索框');
  await expect(search).toBeFocused();
  await expect(title).toHaveText(original!);
  const fullName = '短效缓存·普攻 · 原版';
  await search.fill(' ' + fullName + ' ');
  const result = navigation.getByRole('button', { name: fullName, exact: true });
  await expect(navigation.getByRole('status')).toHaveCount(0);
  await search.press('Tab');
  await expect(result).toBeFocused();
  await result.press('Enter');
  await expect(title).toHaveText(fullName);
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(result).toHaveAttribute('aria-current', 'page');
  await reader.getByRole('button', { name: '← 返回上一词条' }).click();
  await expect(title).toHaveText(original!);
  await expect(search).toHaveValue(' ' + fullName + ' ');
  await expect(reader.getByRole('button', { name: '蒸馏 II', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await search.fill('');
  await page.screenshot({ path: '../tmp/player-guide-zh-mobile.png' });
  await reader
    .getByRole('navigation')
    .getByRole('button', { name: '长效缓存', exact: true })
    .click();
  await expect(reader.locator('.likes-reader-main')).toContainText('本轮新获得的缓存不包括在内');
  await expect(reader.locator('.likes-reader-main')).toContainText(
    '持久层不会自然过期或因跳过／过载清空',
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await reader
    .getByRole('navigation')
    .getByRole('button', { name: '最强多模态', exact: true })
    .click();
  await expect(reader.locator('.likes-reader-related')).toHaveCount(0);
  const layout = await reader.locator('.likes-reader-grid').evaluate((grid) => {
    const main = grid.querySelector('.likes-reader-main')!;
    const style = getComputedStyle(main);
    return {
      columnStart: style.gridColumnStart,
      columnEnd: style.gridColumnEnd,
      rightGap: grid.getBoundingClientRect().right - main.getBoundingClientRect().right,
      mainWidth: main.getBoundingClientRect().width,
      gridWidth: grid.getBoundingClientRect().width,
    };
  });
  expect(layout.columnStart).toBe('2');
  expect(layout.columnEnd).toBe('-1');
  expect(Math.abs(layout.rightGap)).toBeLessThanOrEqual(1);
  expect(layout.mainWidth).toBeGreaterThan(layout.gridWidth * 0.65);
  await page.screenshot({ path: '../tmp/player-guide-zh-desktop-width.png' });
  errors.assertNone();
});
