import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test, expect } from './test';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import { mockPublicConfig, mockRoleSession } from './support';
import { USER_ORIGIN } from './ports';
import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { catalogWire, testCatalog } from '../../src/user/games/likes/testCatalog';
import { initialSelection } from '../../src/user/games/likes/selection';

for (const locale of ['en', 'zh'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`preset workspace uses ordered summaries and direct names (${locale}, ${theme})`, async ({
      page,
    }) => {
      await page.addInitScript(
        ({ locale, theme }) => {
          localStorage.setItem('nb.lang', locale);
          localStorage.setItem('nb.theme', theme);
        },
        { locale, theme },
      );
      await mockRoleSession(page, 'user', 'user');
      await mockPublicConfig(page, 'user');
      const snapshot = gamesSnapshotWire();
      snapshot.likes.enabled = true;
      snapshot.likes.modes.quick.enabled = true;
      const loadout = { ...initialSelection(testCatalog.modes.quick), harness: 'H01' };
      const slots = Array.from({ length: 10 }, (_, index) => ({
        slot: index + 1,
        name: `LongPreset🐟${index + 1}星星星星星星`,
        revision: '1',
        mode: 'quick',
        loadout: structuredClone(loadout),
        updated_at: 1800000000,
      }));
      const renames: unknown[] = [];
      await page.route('**/api/games**', async (route) => {
        const request = route.request(),
          path = new URL(request.url()).pathname;
        if (path === '/api/games') return route.fulfill({ json: snapshot });
        if (path.endsWith('/catalog')) return route.fulfill({ json: catalogWire() });
        if (path.endsWith('/state'))
          return route.fulfill({
            json: { server_now: 1800000000, current: null, queue: null, latest_result: null },
          });
        if (path === '/api/games/likes/loadouts')
          return route.fulfill({ json: { capacity: 10, slots } });
        if (request.method() === 'PATCH') {
          const input = request.postDataJSON();
          renames.push(input);
          slots[0] = {
            ...slots[0],
            name: input.name,
            revision: String(Number(slots[0].revision) + 1),
          };
          return route.fulfill({ json: slots[0] });
        }
        return route.fallback();
      });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(`${USER_ORIGIN}/games/likes`);
      const workspace = page.locator('.likes-custom-presets');
      await expect(workspace.locator('article')).toHaveCount(10);
      const card = workspace.locator('article').first();
      await expect(card.locator('.likes-preset-skills li')).toHaveText(
        loadout.skills.map(
          (id) => testCatalog.modes.quick.skills.find((skill) => skill.id === id)!.name,
        ),
      );
      await expect(card).toContainText(
        testCatalog.modes.quick.harnesses.find((h) => h.id === 'H01')!.name,
      );
      const input = card.getByRole('textbox');
      await input.fill('🐟'.repeat(20));
      await input.press('Enter');
      await expect(card.locator('strong').first()).toHaveText('🐟'.repeat(20));
      expect(renames).toEqual([{ expected_revision: '1', name: '🐟'.repeat(20) }]);
      expect(slots[0].loadout).toEqual(loadout);
      await card
        .getByRole('button', { name: locale === 'zh' ? '清空短名' : 'Clear name', exact: true })
        .click();
      await expect(input).toHaveValue('');
      await expect(card.locator('strong').first()).toHaveText(
        locale === 'zh' ? '预设1' : 'Preset1',
      );
      expect(slots[0].loadout).toEqual(loadout);
      if (theme === 'light') {
        const summary = page.locator('.likes-entry-bar__summary');
        await expect(summary).toContainText(locale === 'zh' ? '不携带' : 'None');
        await withEnlargedView(page, 1024, 'text', async () => {
          await expectControlsInFrame(
            page.locator('.likes-entry-bar .duel-terms'),
            '.likes-entry-bar__info',
          );
          await expectWholeWords(summary);
          await expectWholeWords(
            page.locator('.likes-role-option strong, .likes-harness-option strong'),
          );
        });
        await withEnlargedView(page, 320, 'page', async () => {
          await expectWholeWords(summary, '[a-zA-Z]{3,}|[\\u4e00-\\u9fff]{2,}');
          const steps = page.locator('.likes-loadout-step');
          await steps.last().locator(':scope > summary').click();
          await expect(workspace).toBeVisible();
          await expectControlsInFrame(workspace.locator('article button'), '.likes-custom-preset');
          await expectWholeWords(workspace.locator('article button, dd'));
          await expectWholeWords(page.locator('.likes-heading h1'));
          const picker = page.locator('.likes-preset-picker');
          await expectControlsInFrame(
            picker.locator('.nb-wrapping-select__label'),
            '.likes-preset-picker',
          );
          await expectWholeWords(picker.locator('.nb-wrapping-select__label'));
          const overlap = await page.locator('.likes-skill-option').evaluateAll((cards) =>
            cards.some((card) => {
              const info = card.querySelector('.likes-info')!.getBoundingClientRect();
              const label = card.querySelector('label > span')!.getBoundingClientRect();
              return label.top < info.bottom - 1 && label.right > info.left + 1;
            }),
          );
          expect(overlap).toBe(false);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
          await page.setViewportSize({ width: 568, height: 320 });
          await expect(page.locator('.likes-entry-bar .duel-terms')).toBeVisible();
          await input.focus();
          await expect(input).toBeInViewport({ ratio: 1 });
          const bar = page.locator('.game-actionbar');
          await expect(bar).toHaveAttribute('data-inline', 'true');
          await expect(bar).toHaveCSS('position', 'static');
          const box = (await input.boundingBox())!;
          const actions = (await bar.boundingBox())!;
          expect(actions.y + actions.height).toBeLessThanOrEqual(box.y);
          expect(
            await input.evaluate((field) => {
              const rect = field.getBoundingClientRect();
              const x = rect.x + rect.width / 2;
              const y = rect.y + rect.height / 2;
              return field === document.elementFromPoint(x, y);
            }),
          ).toBe(true);
          await steps.first().locator(':scope > summary').click();
          await expectControlsInFrame(page.locator('.likes-modes button'), '.likes-modes');
          await expectWholeWords(
            page.locator('.likes-modes strong'),
            '[a-zA-Z]{3,}|[\\u4e00-\\u9fff]{2,}',
          );
        });
        await page.locator('.likes-role-option').filter({ hasText: 'DeepSeek' }).click();
        await page
          .locator('.likes-harness-option button[aria-pressed]')
          .filter({ hasText: 'Antigravity' })
          .click();
        await expect(summary).toContainText('DeepSeek');
        await expect(summary).toContainText('Antigravity');
        await withEnlargedView(page, 280, 'both', async () => {
          const headings = page.locator('.likes-loadout-step > summary');
          await expectControlsInFrame(headings, '.likes-loadout-step');
          const words = String.raw`\d+\s(?:赞|轮|likes|rounds)|(?:技能|Skills)\s\d+/\d+|[a-zA-Z]{3,}|快速模式|标准模式`;
          await expectWholeWords(headings.locator('strong, span'), words);
          await expectWholeWords(page.locator('.likes-modes button > span'), words);
          await expectWholeWords(summary, words);
        });
        await card
          .getByRole('button', {
            name: locale === 'zh' ? '加载预设1' : 'Load Preset1',
            exact: true,
          })
          .click();
        await expect(summary).toContainText(
          testCatalog.modes.quick.harnesses.find((h) => h.id === 'H01')!.name,
        );
        const noHarness = page.locator('.likes-harness-grid > button');
        await noHarness.click();
        await expect(noHarness).toHaveAttribute('aria-pressed', 'true');
        await expect(summary).toContainText(locale === 'zh' ? '不携带' : 'None');
        await expect(summary).toContainText('4/4');
        expect(slots[0].loadout.harness).toBe('H01');
      }
      for (const [width, columns] of [
        [1440, 5],
        [900, 2],
        [390, 1],
      ] as const) {
        await page.setViewportSize({ width, height: 1000 });
        const skillsStep = page.locator('.likes-loadout-step').filter({ has: workspace });
        if (width < 640 && !(await skillsStep.getAttribute('open')))
          await skillsStep.locator(':scope > summary').click();
        await expect(workspace).toBeVisible();
        await workspace.scrollIntoViewIfNeeded();
        const layout = await workspace.evaluate((element) => {
          const grid = element.querySelector('.likes-custom-presets-grid')!;
          return {
            columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
            documentFits: document.documentElement.scrollWidth <= innerWidth,
            cardsFit: [...grid.children].every((card) => card.scrollWidth <= card.clientWidth + 1),
          };
        });
        expect(layout).toEqual({ columns, documentFits: true, cardsFit: true });
        if (process.env.NONBIRI_VISUAL_DIR && width !== 900) {
          const directory = resolve(process.env.NONBIRI_VISUAL_DIR);
          await mkdir(directory, { recursive: true });
          const target = width === 1440 ? workspace : workspace.locator('article').nth(1);
          await target.screenshot({
            path: resolve(directory, 'presets-' + locale + '-' + theme + '-' + width + '.png'),
          });
        }
      }
      expect(errors).toEqual([]);
    });
  }
}

test('a stale tab keeps its unsaved name through a conflict and a loadout overwrite', async ({
  page,
  context,
}) => {
  let saved = {
    slot: 1,
    name: 'Before',
    revision: '9007199254740993',
    mode: 'quick',
    loadout: initialSelection(testCatalog.modes.quick),
    updated_at: 1800000000,
  };
  const writes: { method: string; revision: string; name?: string }[] = [];
  const other = await context.newPage();
  const tab = async (p: typeof page) => {
    await p.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    await mockRoleSession(p, 'user', 'user');
    await mockPublicConfig(p, 'user');
    const snapshot = gamesSnapshotWire();
    snapshot.likes.enabled = true;
    snapshot.likes.modes.quick.enabled = true;
    await p.route('**/api/games**', async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      if (path === '/api/games') return route.fulfill({ json: snapshot });
      if (path.endsWith('/catalog')) return route.fulfill({ json: catalogWire() });
      if (path.endsWith('/state'))
        return route.fulfill({
          json: { server_now: 1800000000, current: null, queue: null, latest_result: null },
        });
      if (path === '/api/games/likes/loadouts')
        return route.fulfill({ json: { capacity: 10, slots: [saved] } });
      if (path !== '/api/games/likes/loadouts/1') return route.fallback();
      const body = req.postDataJSON();
      writes.push({ method: req.method(), revision: body.expected_revision, name: body.name });
      if (body.expected_revision !== saved.revision)
        return route.fulfill({
          status: 409,
          json: { error: { code: 'conflict', message: 'state conflict' } },
        });
      saved = {
        ...saved,
        name: body.name ?? saved.name,
        loadout: body.loadout ?? saved.loadout,
        revision: String(BigInt(saved.revision) + 1n),
      };
      return route.fulfill({ json: saved });
    });
    await p.setViewportSize({ width: 1120, height: 820 });
    await p.goto(USER_ORIGIN + '/games/likes');
    const card = p.locator('.likes-custom-preset').first();
    const input = card.getByRole('textbox');
    await expect(input).toHaveValue('Before');
    return { card, input };
  };
  const a = await tab(page);
  const b = await tab(other);
  await b.input.fill('Unsaved 🐟');
  await a.input.fill('From A');
  await a.input.press('Enter');
  await expect(a.card.locator('strong').first()).toHaveText('From A');
  await b.input.press('Enter');
  await expect(other.getByText(/Custom presets changed elsewhere/)).toBeVisible();
  await expect(b.card.locator('strong').first()).toHaveText('From A');
  await expect(b.input).toHaveValue('Unsaved 🐟');
  await b.card.getByRole('button', { name: 'Overwrite Preset1' }).click();
  await other.getByRole('button', { name: 'Confirm overwrite' }).click();
  await expect(other.getByText('Preset saved.', { exact: true })).toBeVisible();
  await expect(b.input).toBeEnabled();
  expect(saved.name).toBe('From A');
  expect(writes).toEqual([
    { method: 'PATCH', revision: '9007199254740993', name: 'From A' },
    { method: 'PATCH', revision: '9007199254740993', name: 'Unsaved 🐟' },
    { method: 'PUT', revision: '9007199254740994', name: undefined },
  ]);
  await expect(b.input).toHaveValue('Unsaved 🐟');
  await expect(b.input).toHaveAccessibleDescription('Name draft');
  await b.card.getByRole('button', { name: 'Save name' }).click();
  await expect(b.card.locator('strong').first()).toHaveText('Unsaved 🐟');
  await expect(b.input).toHaveAccessibleDescription('');
  expect(writes).toHaveLength(4);
  expect(writes[3]).toEqual({ method: 'PATCH', revision: '9007199254740995', name: 'Unsaved 🐟' });
  await other.close();
});
