import {
  clickDisclosure,
  expectControlsInFrame,
  expectWholeWords,
  setControlChecked,
  withEnlargedView,
} from '../controls';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { contentHash, parseLevel } from '../../src/shared/fatfish/engine/canonical';
import { ENGINE_VERSION } from '../../src/shared/fatfish/engine/types';
import type { InputTuple } from '../../src/shared/fatfish/engine/types';

type Cookie = { Name: string; Value: string };
interface Fixture {
  admin_url: string;
  user_url: string;
  control_url: string;
  control_token: string;
  admin_cookie: Cookie;
  users: { id: string; level: number; cookie: Cookie }[];
}
interface Example {
  id: string;
  title: string;
  title_en: string;
  hint: { en: string };
  url: string;
  content_hash: string;
}
interface Proof {
  passed: boolean;
  stars: number;
  result: {
    content_hash: string;
    commitment_verified: boolean;
    ticket_charge: string;
    ticket_refund: string;
    rewards: string;
  };
}
const base = '/admin/api/limited-activities/fat-fish';
const fixture = () =>
  JSON.parse(readFileSync(process.env.NONBIRI_FISH_BROWSER_STATE!, 'utf8')) as Fixture;
const examples = (
  JSON.parse(readFileSync('public/examples/fatfish/manifest.json', 'utf8')) as {
    examples: Example[];
  }
).examples.map((example) => ({ ...example, title: example.title_en }));

async function capture(page: Page, name: string) {
  const directory = process.env.NONBIRI_FISH_PREVIEW_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  const previous = page.viewportSize();
  for (const [label, width, height] of [
    ['desktop', 1440, 1000],
    ['mobile-viewport', 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    const menu = page.getByRole('button', { name: 'Close navigation', exact: true });
    if (await menu.isVisible()) await menu.click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: resolve(directory, `${name}-${label}.png`),
      fullPage: true,
      animations: 'disabled',
    });
  }
  if (previous) await page.setViewportSize(previous);
}

async function verifyLocalMusic(page: Page, player: Locator) {
  const toggle = player.locator('[data-fatfish-music-toggle]');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(player.locator('[data-fatfish-music]')).toHaveCount(0);
  const loaded = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/assets/fatfish/music/monkeys-spinning-monkeys.mp3',
  );
  await toggle.click();
  const response = await loaded;
  expect([200, 206]).toContain(response.status());
  expect(new URL(response.url()).origin).toBe(new URL(page.url()).origin);
  const audio = player.locator('[data-fatfish-music]');
  await expect(audio).toHaveCount(1);
  await expect
    .poll(() =>
      audio.evaluate(
        (element: HTMLAudioElement) =>
          !element.paused && element.currentTime > 0.1 && element.loop && element.error === null,
      ),
    )
    .toBe(true);
  expect(await audio.evaluate((element: HTMLAudioElement) => element.duration)).toBeGreaterThan(
    120,
  );
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(await audio.evaluate((element: HTMLAudioElement) => element.paused)).toBe(true);
}

async function session(browser: Browser, role: 'admin' | 1 | 5 | 6, mobile = false) {
  const f = fixture();
  const origin = role === 'admin' ? f.admin_url : f.user_url;
  const cookie =
    role === 'admin' ? f.admin_cookie : f.users.find((user) => user.level === role)!.cookie;
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    hasTouch: mobile,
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
  await context.addInitScript(() => {
    if (location.protocol === 'http:') {
      localStorage.setItem('nb.lang', 'en');
      localStorage.setItem('nb.theme', 'light');
    }
  });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return [f.admin_url, f.user_url].includes(url.origin)
      ? route.continue()
      : route.abort('blockedbyclient');
  });
  return context;
}
async function control(context: BrowserContext, path: string, data: unknown = {}) {
  const f = fixture();
  const response = await context.request.post(f.control_url + path, {
    data,
    headers: { Authorization: 'Bearer ' + f.control_token },
  });
  expect(response.ok()).toBe(true);
  return response.json() as Promise<Record<string, number>>;
}
async function adminAPI(context: BrowserContext, path: string, method = 'GET', data?: unknown) {
  const origin = fixture().admin_url;
  return context.request.fetch(origin + base + path, {
    method,
    data,
    headers: { Origin: origin, 'Idempotency-Key': randomBytes(24).toString('hex') },
  });
}
async function started(player: Locator) {
  await expect
    .poll(async () =>
      Number(await player.locator('[data-fish-tick]').getAttribute('data-fish-tick')),
    )
    .toBeGreaterThan(0);
}
async function boardPoint(player: Locator, x: number, y: number) {
  const board = player.locator('[data-fish-board]');
  await board.scrollIntoViewIfNeeded();
  const box = await board.boundingBox();
  if (!box) throw new Error('The playfield is not visible.');
  return { x: box.x + ((x + 128) * box.width) / 736, y: box.y + ((y + 128) * box.height) / 816 };
}
async function returnPreplacedTool(player: Locator, toolID: number) {
  const piece = player.locator('[data-piece-id="' + toolID + '"]');
  if (await piece.isVisible()) {
    if ((await piece.getAttribute('aria-pressed')) !== 'true') await piece.click();
  } else {
    await player
      .getByRole('combobox', { name: /^Choose a piece \(or drag it directly\)/ })
      .selectOption(String(toolID));
  }
  await player.getByRole('button', { name: 'Return tool', exact: true }).click();
}
async function submitCurrentResult(player: Locator, automatic = false) {
  const finish = player.getByRole('button', { name: 'Finish', exact: true });
  const submit = player.getByRole('button', { name: 'Submit for verification', exact: true });
  if ((await finish.isVisible()) && (await finish.isEnabled())) {
    try {
      await finish.click({ timeout: 2000 });
    } catch (error) {
      // Play can end while the click scrolls into view. The result assertion
      // below waits for asynchronous verification after that transition.
      if ((await finish.isVisible()) && (await finish.isEnabled())) throw error;
    }
    const confirmation = player.page().getByRole('alertdialog', { name: 'Finish', exact: true });
    if (await confirmation.isVisible()) {
      await confirmation.getByRole('button', { name: 'Finish', exact: true }).click();
    }
  }
  if (!automatic) await submit.click();
  await expect(player.getByText(/^Verified · /)).toBeVisible({ timeout: 20_000 });
  if (!automatic) {
    await expect(player.locator('.ff-receipt')).toContainText('Ticket charged');
    await expect(player.locator('.ff-receipt')).toContainText('Rewards');
    await capture(player.page(), '12a-receipt');
  }
  await player
    .getByRole('button', { name: automatic ? 'Back to editor' : 'Back to levels', exact: true })
    .click();
}
async function recordedInputs(page: Page, hash: string): Promise<InputTuple[]> {
  return page.evaluate(
    (expectedHash) =>
      indexedDB.databases().then((databases) => {
        if (!databases.some((database) => database.name === 'nonbiri-fatfish-inputs-v1')) return [];
        return new Promise<InputTuple[]>((resolve, reject) => {
          const request = indexedDB.open('nonbiri-fatfish-inputs-v1');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('sessions')) {
              db.close();
              reject(new Error('The durable input store is missing.'));
              return;
            }
            const transaction = db.transaction(['sessions', 'input-batches'], 'readonly');
            const records = transaction.objectStore('sessions').getAll();
            let inputs: InputTuple[] = [];
            records.onsuccess = () => {
              const match = (
                records.result as { id: string; content_hash: string; inputs: InputTuple[] }[]
              ).find((record) => record.content_hash === expectedHash);
              if (!match) return;
              const prefix = transaction
                .objectStore('input-batches')
                .getAll(IDBKeyRange.bound([match.id, 0], [match.id, 72000]));
              prefix.onsuccess = () => {
                inputs = (prefix.result as { inputs: InputTuple[] }[])
                  .flatMap((b) => b.inputs)
                  .concat(match.inputs);
              };
            };
            transaction.oncomplete = () => {
              db.close();
              resolve(inputs);
            };
            transaction.onerror = () => {
              db.close();
              reject(transaction.error);
            };
          };
        });
      }),
    hash,
  );
}
async function selectImmutableVersion(
  page: Page,
  version: { id: string; version_number: string; content_hash: string },
) {
  const read = page.waitForResponse(
    (response) =>
      response.url().endsWith(base + '/versions/' + version.id) &&
      response.request().method() === 'GET',
  );
  await page
    .locator('.fatfish-shelf')
    .getByRole('button', { name: 'Version ' + version.version_number + ' · 0★', exact: true })
    .click();
  const response = await read;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({
    id: version.id,
    content_hash: version.content_hash,
  });
}

async function editorAction(page: Page, name: string) {
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

async function importedVersion(page: Page, example: Example) {
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto(fixture().admin_url + '/limited-activities/fat-fish');
  await expect(page.getByRole('heading', { name: 'Level directory' })).toBeVisible();
  await editorAction(page, 'Example level');
  await page.getByLabel('Example level', { exact: true }).selectOption(example.id);
  await page.getByRole('button', { name: 'Load into draft', exact: true }).click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(example.title);
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue(example.hint.en);
  if (example.id === examples[0].id) await capture(page, '01-level-editor');
  const downloadPromise = page.waitForEvent('download');
  await editorAction(page, 'Export draft');
  const download = await downloadPromise;
  const saved = await download.path();
  expect(saved).not.toBeNull();
  const exported = JSON.parse(readFileSync(saved!, 'utf8')) as { draft: unknown };
  expect(contentHash(parseLevel(JSON.stringify(exported.draft)))).toBe(example.content_hash);
  await page.getByLabel('Import level file').setInputFiles({
    name: example.id + '.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(exported)),
  });
  const discard = page.getByRole('alertdialog', { name: 'Discard changes', exact: true });
  await expect(discard).toContainText('Discard unsaved draft and import?');
  await discard.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(discard).toHaveCount(0);
  const savedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(base + '/levels') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  expect((await savedResponse).status()).toBe(200);
  const publishedResponse = page.waitForResponse(
    (response) =>
      response.url().includes(base + '/levels/') &&
      response.url().endsWith('/versions') &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Publish version', exact: true }).click();
  const published = await publishedResponse;
  expect(published.status()).toBe(200);
  const version = (await published.json()) as {
    id: string;
    version_number: string;
    content_hash: string;
  };
  expect(version.content_hash).toBe(example.content_hash);
  await selectImmutableVersion(page, version);
  await expect(page.getByRole('heading', { name: 'No-charge playtest' })).toBeVisible();
  if (example.id === examples[0].id) await capture(page, '02-version-and-playtest');
  return version;
}

async function playExample(page: Page, example: Example) {
  const version = await importedVersion(page, example);
  await page.getByRole('button', { name: 'Playtest this version', exact: true }).click();
  await page.getByRole('button', { name: 'Start playtest', exact: true }).click();
  const player = page.getByRole('region', { name: 'Fat fish play', exact: true });
  const level = parseLevel(readFileSync('public' + example.url, 'utf8'));
  await started(player);
  const move = async (fromX: number, fromY: number, toX: number, toY: number) => {
    const from = await boardPoint(player, fromX, fromY);
    const to = await boardPoint(player, toX, toY);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await expect(player).toHaveAttribute('data-dragging', 'true');
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    await expect(player).toHaveAttribute('data-dragging', 'false');
  };
  const waitForDiners = (count: number) =>
    expect(player.locator('[data-fish-fed]')).toHaveAttribute('data-fish-fed', String(count), {
      timeout: 30_000,
    });
  switch (example.id) {
    case '01-first-rice':
      await returnPreplacedTool(player, 100);
      break;
    case '02-buffer-pool':
      await move(544, 280, 218, 280);
      await returnPreplacedTool(player, 101);
      break;
    case '03-narrow-bridge':
    case '04-two-turns':
    case '06-power-button':
      await returnPreplacedTool(player, 101);
      await returnPreplacedTool(player, 100);
      break;
    case '05-last-barrier':
      await move(235, 624, 240, 280);
      await returnPreplacedTool(player, 101);
      await returnPreplacedTool(player, 102);
      break;
    case '07-one-way-stream':
      await move(262, 624, 269, 119);
      await returnPreplacedTool(player, 100);
      await waitForDiners(8);
      await returnPreplacedTool(player, 101);
      break;
    case '08-rice-buffet':
      await move(117, 94, 202, 94);
      await move(117, 466, 202, 466);
      await waitForDiners(8);
      await returnPreplacedTool(player, 101);
      await returnPreplacedTool(player, 100);
      break;
    default:
      throw new Error('Missing playthrough for ' + example.id);
  }
  if (example.id === examples[0].id) {
    await verifyLocalMusic(page, player);
    await capture(page, '03-administrator-play');
  }
  await waitForDiners(level.fish.length);
  await submitCurrentResult(player, true);
  await expect(
    page
      .locator('.fatfish-shelf')
      .getByText('Recent playtests with at least one star: Available', { exact: true }),
  ).toBeVisible();
  if (example.id === examples[0].id) await capture(page, '04-verified-playtest');
  const response = await adminAPI(page.context(), '/playtests?version_id=' + version.id);
  expect(response.status()).toBe(200);
  const proofs = (await response.json()) as Proof[];
  expect(proofs).toHaveLength(1);
  expect(proofs[0].passed).toBe(true);
  expect(proofs[0].stars).toBe(3);
  expect(proofs[0].result.content_hash).toBe(example.content_hash);
  expect(proofs[0].result.commitment_verified).toBe(true);
  expect(proofs[0].result.ticket_charge).toBe('0');
  expect(proofs[0].result.ticket_refund).toBe('0');
  expect(proofs[0].result.rewards).toBe('0');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('eight examples import, roundtrip and pass actual administrator play with server verification', async ({
  browser,
}) => {
  test.setTimeout(360_000);
  const context = await session(browser, 'admin');
  try {
    const before = await control(context, '/snapshot');
    for (const [index, example] of examples.entries()) {
      const page = await context.newPage();
      await page.setViewportSize(
        index % 2 ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      );
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await playExample(page, example);
      expect(errors).toEqual([]);
      await page.close();
    }
    const after = await control(context, '/snapshot');
    expect(after.verified_passes - before.verified_passes).toBe(8);
    expect(after.versions - before.versions).toBe(8);
    expect(after.ledger_seq).toBe(before.ledger_seq);
    expect(after.periods).toBe(0);
    expect(after.progress).toBe(0);
    expect(after.default_closed).toBe(1);
  } finally {
    await context.close();
  }
});

test('two level editors combine independent edits and preserve incompatible boards as separate drafts', async ({
  browser,
}) => {
  const context = await session(browser, 'admin');
  try {
    const a = await context.newPage(),
      b = await context.newPage();
    const errors: string[] = [];
    for (const page of [a, b]) page.on('pageerror', (error) => errors.push(error.message));
    const entry = fixture().admin_url + '/limited-activities/fat-fish';
    const name = 'Folding estuary',
      note = 'Start by opening the left passage.';
    const title = (page: Page) => page.getByLabel('Title', { exact: true });
    const hint = (page: Page) => page.getByLabel('Description', { exact: true });
    const duration = (page: Page) => page.getByLabel('Duration (seconds)', { exact: true });
    const write = (page: Page, id?: string) =>
      page.waitForResponse(
        (r) =>
          r.url().endsWith(base + '/levels' + (id ? '/' + id : '')) &&
          r.request().method() === (id ? 'PUT' : 'POST'),
      );
    const save = (page: Page) => page.getByRole('button', { name: 'Save draft', exact: true });
    const commit = async (page: Page, id?: string) => {
      const next = write(page, id);
      await save(page).click();
      const result = await next;
      expect(result.status()).toBe(200);
      return result.json() as Promise<{ id: string; revision: string }>;
    };
    const read = async (id: string) => (await adminAPI(context, '/levels/' + id)).json();
    await a.goto(entry);
    await title(a).fill(name);
    const level = await commit(a);
    await b.setViewportSize({ width: 390, height: 844 });
    await b.goto(entry);
    await b.getByRole('button', { name, exact: true }).click();
    await expect(title(b)).toHaveValue(name);
    await hint(b).fill(note);
    await duration(a).fill('100');
    await duration(a).press('Tab');
    const first = await commit(a, level.id);
    const merge = b.getByRole('button', { name: 'Combine edits for review', exact: true });
    if (!(await merge.isVisible())) await save(b).click();
    await expect(merge).toBeVisible();
    await expect(save(b)).toBeDisabled();
    await merge.click();
    await expect(hint(b)).toHaveValue(note);
    await expect(duration(b)).toHaveValue('100');
    expect(await read(level.id)).toMatchObject({
      revision: first.revision,
      description: '',
      draft: { duration_seconds: 100 },
    });
    await commit(b, level.id);
    await duration(b).fill('110');
    await duration(b).press('Tab');
    await duration(a).fill('120');
    await duration(a).press('Tab');
    const review = a.locator('.ff-level-review');
    if (!(await review.isVisible())) await save(a).click();
    await expect(review.getByText(/This level changed elsewhere/)).toBeVisible();
    await review.getByRole('button', { name: 'Combine edits for review' }).click();
    await expect(hint(a)).toHaveValue(note);
    await expect(duration(a)).toHaveValue('120');
    const latest = await commit(a, level.id);
    const overlap = b.getByText(/Both drafts changed layout and rules/);
    if (!(await overlap.isVisible())) await save(b).click();
    await expect(overlap).toBeVisible();
    await expect(merge).toHaveCount(0);
    await clickDisclosure(b.getByText('View latest layout and description', { exact: true }));
    await capture(b, '16-conflicting-level');
    await b.locator('.ff-level-review').getByRole('button', { name: 'Save as new level' }).click();
    const dialog = b.getByRole('alertdialog');
    await expect(dialog.getByLabel('New level title')).toHaveValue(name + ' (copy)');
    const created = write(b);
    await dialog.getByRole('button', { name: 'Save as new level' }).click();
    const copy = (await (await created).json()) as { id: string };
    expect(copy.id).not.toBe(level.id);
    await expect(title(b)).toHaveValue(name + ' (copy)');
    await expect(duration(b)).toHaveValue('110');
    await expect(b.locator('.ff-level-review')).toHaveCount(0);
    expect(await read(copy.id)).toMatchObject({
      title: name + ' (copy)',
      description: note,
      draft: { duration_seconds: 110 },
    });
    expect(await read(level.id)).toMatchObject({
      title: name,
      revision: latest.revision,
      description: note,
      draft: { duration_seconds: 120 },
    });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('expanded editor preserves palette drops, linked pieces and a shoal as single edits', async ({
  browser,
}) => {
  const context = await session(browser, 'admin');
  const page = await context.newPage();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const writes: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'GET' && new URL(req.url()).pathname.startsWith(base))
      writes.push(new URL(req.url()).pathname);
  });
  try {
    await page.goto(fixture().admin_url + '/limited-activities/fat-fish');
    await field('Title').fill('Workbench direct edits');
    await button('Expand editor').click();
    await expect(page.getByRole('dialog', { name: 'Edit level draft' })).toBeVisible();
    const canvas = field('Level canvas');
    const screenPoint = async (x: number, y: number) => {
      const rect = await canvas.boundingBox();
      if (!rect) throw new Error('Missing board');
      return {
        x: rect.x + ((x + 128) * rect.width) / 736,
        y: rect.y + ((y + 128) * rect.height) / 816,
      };
    };
    const start = await button('Add Fixed obstacle').boundingBox();
    if (!start) throw new Error('Missing fixed obstacle');
    const drop = await screenPoint(136, 144);
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(drop.x, drop.y, { steps: 8 });
    await expect(canvas.locator('.fatfish-placement-ghost')).toBeVisible();
    await page.mouse.up();
    await expect(field('Center X')).toHaveValue('136');
    await expect(field('Center Y')).toHaveValue('144');
    const grip = canvas.locator('[data-transform=resize] rect');
    const handle = await grip.boundingBox();
    if (!handle) throw new Error('Missing resize handle');
    const end = await screenPoint(184, 160);
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      handle.x + handle.width / 2 + end.x - drop.x,
      handle.y + handle.height / 2 + end.y - drop.y,
      { steps: 6 },
    );
    await page.mouse.up();
    // The first key after pointerup must see a finished resize.
    await canvas.press('r');
    await expect(field('Width')).toHaveValue('56');
    await expect(field('Height')).toHaveValue('96');
    await canvas.press('Control+z');
    await expect(field('Width')).toHaveValue('96');
    await expect(field('Height')).toHaveValue('56');
    await canvas.press('Control+Shift+z');
    await expect(field('Width')).toHaveValue('56');
    await expect(field('Height')).toHaveValue('96');
    await canvas.press('Control+d');
    await expect(field('Select object').locator('option')).toHaveCount(5);
    await canvas.press('Control+z');
    await expect(field('Select object').locator('option')).toHaveCount(4);
    await button('Add Gate').click();
    await button('Add and link a switch').click();
    await expect(canvas.locator('.fatfish-control-link')).toHaveCount(1);
    await button('Add Fish').click();
    await page.getByRole('combobox', { name: 'Fish per tap', exact: true }).selectOption('4');
    const shoal = await screenPoint(312, 400);
    await page.mouse.click(shoal.x, shoal.y);
    await button('Done placing').click();
    await expect(field('Select object').locator('option')).toHaveCount(10);
    await button('Undo').click();
    await expect(field('Select object').locator('option')).toHaveCount(6);
    await button('Redo').click();
    await expect(field('Select object').locator('option')).toHaveCount(10);
    await button('Zoom in').click();
    await button('Exit expanded view').click();
    await expect(field('Title')).toHaveValue('Workbench direct edits');
    await expect(button('Fit screen')).toHaveText('125%');
    await button('Expand editor').click();
    await button('Local preview').click();
    const trial = page.locator('.ff-window:visible');
    await trial.getByRole('button', { name: 'Step one frame', exact: true }).click();
    await trial.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(trial).toHaveCount(0);
    await expect(button('Exit expanded view')).toBeVisible();
    expect(writes).toEqual([]);
    const saved = page.waitForResponse(
      (res) => res.url().endsWith(base + '/levels') && res.request().method() === 'POST',
    );
    await button('Save draft').click();
    const response = await saved;
    expect(response.status()).toBe(200);
    const detail = await adminAPI(context, '/levels/' + (await response.json()).id);
    const { draft } = await detail.json();
    expect(draft.solids).toHaveLength(1);
    expect(draft.gates[0].switch_ids).toEqual([draft.switches[0].id]);
    expect(draft.fish).toHaveLength(5);
    expect(draft.bowls[0].capacity).toBe(5);
    expect(draft.fish.slice(1).map((fish: { y: number }) => fish.y / 64)).toEqual([
      352, 384, 416, 448,
    ]);
  } finally {
    await context.close();
  }
});

test('workbench edits survive save and reload, and library deletion preserves published versions', async ({
  browser,
}) => {
  const context = await session(browser, 'admin');
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(fixture().admin_url + '/limited-activities/fat-fish');
    await page.getByLabel('Title', { exact: true }).fill('Workbench layout regression');
    await setControlChecked(page.getByLabel('Snap to 8-pixel grid'), false);
    await page.getByRole('button', { name: 'Memory module', exact: true }).click();
    const map = page.getByLabel('Level canvas', { exact: true });
    await map.scrollIntoViewIfNeeded();
    const box = await map.boundingBox();
    if (!box) throw new Error('The editor map is not visible.');
    const point = (x: number, y: number) => ({
      x: box.x + ((x + 128) * box.width) / 736,
      y: box.y + ((y + 128) * box.height) / 816,
    });
    const centerX = Number(await page.getByLabel('X', { exact: true }).first().inputValue());
    const centerY = Number(await page.getByLabel('Y', { exact: true }).first().inputValue());
    const start = point(centerX, centerY),
      finish = point(560, 250);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(finish.x, finish.y, { steps: 5 });
    await page.mouse.up();
    await map.press('ArrowRight');
    await map.press('Shift+ArrowLeft');
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith(base + '/levels') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    const response = await saved;
    expect(response.status()).toBe(200);
    const record = (await response.json()) as { id: string };
    await page.reload();
    await page.getByRole('button', { name: 'Workbench layout regression', exact: true }).click();
    const detail = await adminAPI(context, '/levels/' + record.id);
    expect(detail.status()).toBe(200);
    const layout = (await detail.json()) as {
      draft: { tools: { x: number; y: number; placed: boolean }[] };
    };
    expect(layout.draft.tools).toHaveLength(1);
    expect(layout.draft.tools[0].x / 64).toBeCloseTo(564, 0);
    expect(layout.draft.tools[0].y / 64).toBeCloseTo(250, 0);
    expect(layout.draft.tools[0].placed).toBe(true);
    const settings = page.locator('.fatfish-settings-fold > summary');
    if (await settings.isVisible()) await settings.click();
    await page.getByLabel('Duration (seconds)', { exact: true }).fill('0');
    await page.getByLabel('Duration (seconds)', { exact: true }).press('Tab');
    await expect(
      page.getByRole('button', { name: 'Duration must be 10–600 seconds.', exact: true }),
    ).toBeVisible();
    await expect(map).toBeVisible();
    await map.press('Control+z');
    await expect(page.getByLabel('Duration (seconds)', { exact: true })).toHaveValue('90');
    await expect(
      page.getByRole('button', { name: 'Duration must be 10–600 seconds.', exact: true }),
    ).toHaveCount(0);
    const stage = page.locator('.fatfish-level-stage');
    const fittedWidth = await stage.evaluate((node) => node.getBoundingClientRect().width);
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect
      .poll(() => stage.evaluate((node) => node.getBoundingClientRect().width))
      .toBeGreaterThan(fittedWidth * 1.2);
    await page.getByRole('button', { name: 'Fit screen', exact: true }).click();
    await expect
      .poll(async () =>
        Math.abs(
          (await stage.evaluate((node) => node.getBoundingClientRect().width)) - fittedWidth,
        ),
      )
      .toBeLessThan(1);
    await capture(page, '15-workbench-saved-layout');
    const published = page.waitForResponse(
      (result) => result.url().endsWith('/versions') && result.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Publish version', exact: true }).click();
    const versionResponse = await published;
    expect(versionResponse.status()).toBe(200);
    const version = (await versionResponse.json()) as { id: string };
    const deleted = page.waitForResponse(
      (result) =>
        result.url().endsWith('/levels/' + record.id) && result.request().method() === 'DELETE',
    );
    await editorAction(page, 'Delete level');
    const deletion = page.getByRole('alertdialog', { name: 'Delete level', exact: true });
    expect((await adminAPI(context, '/levels/' + record.id)).status()).toBe(200);
    await deletion.getByRole('button', { name: 'Delete level', exact: true }).click();
    expect((await deleted).status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'New level draft', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Workbench layout regression/ })).toHaveCount(0);
    expect((await adminAPI(context, '/levels/' + record.id)).status()).toBe(404);
    expect((await adminAPI(context, '/versions/' + version.id)).status()).toBe(200);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('legacy rules convert only through a saved draft and retain the published version', async ({
  browser,
}) => {
  const context = await session(browser, 'admin');
  try {
    const draft = {
      ...parseLevel(readFileSync('public' + examples[0].url, 'utf8')),
      engine_version: 1,
    };
    const created = await adminAPI(context, '/levels', 'POST', {
      title: 'Legacy rules conversion',
      description: 'Preserved layout and speed',
      draft,
    });
    expect(created.status()).toBe(200);
    const level = (await created.json()) as { id: string; revision: string };
    const published = await adminAPI(context, '/levels/' + level.id + '/versions', 'POST', {
      expected_revision: level.revision,
    });
    expect(published.status()).toBe(200);
    const original = (await published.json()) as {
      id: string;
      engine_version: number;
      content_hash: string;
    };
    expect(original.engine_version).toBe(1);
    const originalContent = await (await adminAPI(context, '/versions/' + original.id)).json();
    expect(originalContent.content).toEqual(draft);
    const page = await context.newPage();
    await page.goto(fixture().admin_url + '/limited-activities/fat-fish');
    await page.getByRole('button', { name: 'Legacy rules conversion', exact: true }).click();
    await expect(
      page.getByText('This level uses older rules. Convert it to continue editing.', {
        exact: true,
      }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Convert to new draft', exact: true }).click();
    await expect(
      page.getByText('This level uses older rules. Convert it to continue editing.', {
        exact: true,
      }),
    ).toHaveCount(0);
    const publish = page.getByRole('button', {
      name: 'Publish version',
      exact: true,
    });
    await expect(publish).toBeDisabled();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(
      page.getByText('This level uses older rules. Convert it to continue editing.', {
        exact: true,
      }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    const saving = page.waitForResponse(
      (response) =>
        response.url().endsWith(base + '/levels/' + level.id) &&
        response.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    expect((await saving).status()).toBe(200);
    const saved = await (await adminAPI(context, '/levels/' + level.id)).json();
    expect(saved.draft).toEqual({ ...draft, engine_version: ENGINE_VERSION });
    await expect(publish).toBeEnabled();
    const publishing = page.waitForResponse(
      (response) =>
        response.url().endsWith(base + '/levels/' + level.id + '/versions') &&
        response.request().method() === 'POST',
    );
    await publish.click();
    const response = await publishing;
    expect(response.status()).toBe(200);
    const converted = (await response.json()) as {
      id: string;
      engine_version: number;
      content_hash: string;
    };
    expect(converted.engine_version).toBe(ENGINE_VERSION);
    expect(converted.id).not.toBe(original.id);
    expect(converted.content_hash).not.toBe(original.content_hash);
    expect(await (await adminAPI(context, '/versions/' + original.id)).json()).toEqual(
      originalContent,
    );
    const proofs = await adminAPI(context, '/playtests?version_id=' + converted.id);
    expect(proofs.status()).toBe(200);
    expect(await proofs.json()).toEqual([]);
    await capture(page, '16-explicit-rules-conversion');
  } finally {
    await context.close();
  }
});

test('ordinary users and both steward levels cannot read or mutate the editor', async ({
  browser,
}) => {
  for (const role of [1, 5, 6] as const) {
    const context = await session(browser, role);
    try {
      for (const [path, method, data] of [
        ['/levels?page=1', 'GET', undefined],
        ['/levels', 'POST', {}],
        ['/levels/ffl_forbidden', 'DELETE', { expected_revision: '1' }],
        ['/playtests', 'POST', {}],
      ] as const) {
        const response = await adminAPI(context, path, method, data);
        expect([401, 403]).toContain(response.status());
      }
      const logs = await context.request.get(
        fixture().user_url + '/api/steward/logs?usage_total_mismatch=true',
      );
      expect(logs.status()).toBe(role === 1 ? 403 : 200);
    } finally {
      await context.close();
    }
  }
});

for (const touch of [false, true]) {
  test(`${touch ? 'touch' : 'mouse'} moves preplaced and outside tools only after start, with durable server-verified inputs`, async ({
    browser,
  }) => {
    const context = await session(browser, 'admin', touch);
    try {
      const title = touch ? 'Touch workshop' : 'Mouse workshop';
      const draft = parseLevel(readFileSync('public' + examples[0].url, 'utf8'));
      draft.fish = [{ id: 1, x: 70 * 64, y: 510 * 64, heading: 0 }];
      draft.speed_pixels_per_second = 16;
      draft.duration_seconds = 20;
      draft.thresholds = [1, 1, 1];
      draft.bowls[0].capacity = 1;
      const saved = await adminAPI(context, '/levels', 'POST', { title, description: '', draft });
      expect(saved.status(), await saved.text()).toBe(200);
      const level = (await saved.json()) as { id: string; revision: string };
      const published = await adminAPI(context, '/levels/' + level.id + '/versions', 'POST', {
        expected_revision: level.revision,
      });
      expect(published.status()).toBe(200);
      const version = (await published.json()) as {
        id: string;
        version_number: string;
        content_hash: string;
      };
      const page = await context.newPage();
      page.on('dialog', (dialog) => void dialog.accept());
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(fixture().admin_url + '/limited-activities/fat-fish');
      await page.getByRole('button', { name: title, exact: true }).click();
      await selectImmutableVersion(page, version);
      await page.getByRole('button', { name: 'Playtest this version', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Start playtest', exact: true })).toBeVisible();
      const player = page.getByRole('region', { name: 'Fat fish play', exact: true });
      expect(await recordedInputs(page, version.content_hash)).toEqual([]);
      await expect(player).toHaveAttribute('data-can-play', 'false');
      await page.getByRole('button', { name: 'Start playtest', exact: true }).click();
      await started(player);
      const board = player.locator('[data-fish-board]');
      await board.evaluate((element) => element.scrollIntoView({ block: 'center' }));
      const cdp = touch ? await context.newCDPSession(page) : null;
      const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        expect(
          await page.evaluate(({ x, y }) => {
            const target = document.elementFromPoint(x, y);
            return !!target?.closest('[data-fish-board], [data-tool-id]');
          }, from),
        ).toBe(true);
        if (cdp) {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ ...from, id: 1 }],
          });
          for (let step = 1; step <= 6; step++)
            await cdp.send('Input.dispatchTouchEvent', {
              type: 'touchMove',
              touchPoints: [
                {
                  x: from.x + ((to.x - from.x) * step) / 6,
                  y: from.y + ((to.y - from.y) * step) / 6,
                  id: 1,
                },
              ],
            });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await page.mouse.move(from.x, from.y);
          await page.mouse.down();
          await page.mouse.move(to.x, to.y, { steps: 6 });
          await page.mouse.up();
        }
        await expect(player).toHaveAttribute('data-dragging', 'false');
      };
      const lastToolInput = async (id: number) =>
        (await recordedInputs(page, version.content_hash))
          .filter((input) => input[3] === id)
          .at(-1)
          ?.slice(2);
      await expect(player.locator('[data-tool-id="100"]')).toHaveCount(0);
      await drag(await boardPoint(player, 174, 430), await boardPoint(player, 214, 440));
      await expect.poll(() => lastToolInput(100)).toEqual(['place', 100, 210 * 64, 430 * 64]);
      await drag(await boardPoint(player, 136, 624), await boardPoint(player, 350, 80));
      await expect.poll(() => lastToolInput(101)).toEqual(['place', 101, 350 * 64, 80 * 64]);
      await drag(await boardPoint(player, 350, 80), await boardPoint(player, 350, 150));
      await expect.poll(() => lastToolInput(101)).toEqual(['place', 101, 350 * 64, 150 * 64]);
      await drag(await boardPoint(player, 350, 150), await boardPoint(player, 400, 624));
      await expect.poll(() => lastToolInput(101)).toEqual(['place', 101, 400 * 64, 624 * 64]);
      await drag(await boardPoint(player, 400, 624), await boardPoint(player, 330, 620));
      await expect.poll(() => lastToolInput(101)).toEqual(['place', 101, 330 * 64, 620 * 64]);
      await player.getByRole('button', { name: 'Return tool', exact: true }).click();
      await expect.poll(() => lastToolInput(101)).toEqual(['return', 101]);
      const inputs = await recordedInputs(page, version.content_hash);
      expect(inputs.length).toBeGreaterThanOrEqual(4);
      const perTick = new Map<number, number>();
      for (const input of inputs) perTick.set(input[0], (perTick.get(input[0]) ?? 0) + 1);
      expect(Math.max(...perTick.values())).toBeLessThanOrEqual(2);
      await expect(player.getByText('Verified · 0/1 · 0★ · 0.00', { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      const proofs = (await (
        await adminAPI(context, '/playtests?version_id=' + version.id)
      ).json()) as Proof[];
      expect(proofs).toHaveLength(1);
      expect(proofs[0].passed).toBe(false);
      expect(proofs[0].stars).toBe(0);
      expect(proofs[0].result.commitment_verified).toBe(true);
      expect(proofs[0].result.ticket_charge).toBe('0');
      expect(proofs[0].result.rewards).toBe('0');
      expect(errors).toEqual([]);
      await cdp?.detach();
    } finally {
      await context.close();
    }
  });
}

test('a local season publishes explicitly and the original user tab resumes, settles and shows its results', async ({
  browser,
}) => {
  const administrator = await session(browser, 'admin');
  const participant = await session(browser, 1);
  try {
    let levels = (await (await adminAPI(administrator, '/levels?page=1')).json()) as {
      items: { id: string; title: string }[];
    };
    if (!levels.items.some((item) => item.title === examples[0].title)) {
      const preparation = await administrator.newPage();
      await playExample(preparation, examples[0]);
      await preparation.close();
      levels = await (await adminAPI(administrator, '/levels?page=1')).json();
    }
    const level = levels.items.find((item) => item.title === examples[0].title)!;
    expect(level).toBeDefined();
    const versions = (await (
      await adminAPI(administrator, '/levels/' + level.id + '/versions?page=1')
    ).json()) as { items: { id: string }[] };
    const now = Math.floor(Date.now() / 60_000) * 60;
    const adminPage = await administrator.newPage();
    adminPage.on('dialog', (dialog) => void dialog.accept());
    await adminPage.goto(fixture().admin_url + '/limited-activities/fat-fish');
    await adminPage.getByRole('tab', { name: 'Periods and nodes', exact: true }).click();
    await adminPage.getByRole('button', { name: 'New period', exact: true }).click();
    const periodEditor = adminPage.locator('.fatfish-period-editor');
    const periodInput = {
      title: 'Rice garden season',
      description:
        'Guide the fish to a meal, unlock connected ponds, and improve your personal best.',
      visible: true,
      paused: false,
      past_public: true,
      starts_at: now - 60,
      ends_at: now + 3601,
    };
    await periodEditor.getByLabel('Title', { exact: true }).fill(periodInput.title);
    await periodEditor.getByLabel('Description', { exact: true }).fill(periodInput.description);
    await setControlChecked(periodEditor.getByLabel('Visible in directory', { exact: true }), true);
    await setControlChecked(periodEditor.getByLabel('Pause challenges', { exact: true }), false);
    await setControlChecked(periodEditor.getByLabel('Public after close', { exact: true }), true);
    await periodEditor
      .getByLabel('Start time', { exact: true })
      .fill(new Date(periodInput.starts_at * 1000).toISOString().slice(0, 19).replace(/:00$/, ''));
    await periodEditor
      .getByLabel('Closing time', { exact: true })
      .fill(new Date(periodInput.ends_at * 1000).toISOString().slice(0, 19).replace(/:00$/, ''));
    const creating = adminPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === base + '/periods' &&
        response.request().method() === 'POST',
    );
    await periodEditor.getByRole('button', { name: 'Save period', exact: true }).click();
    const created = await creating;
    expect(created.status()).toBe(200);
    expect(created.request().postDataJSON()).toEqual(periodInput);
    let period = (await created.json()) as { id: string; revision: string };
    expect(await (await adminAPI(administrator, '/periods/' + period.id)).json()).toMatchObject({
      ...periodInput,
      state: 'draft',
    });
    await expect(
      periodEditor.getByRole('heading', { name: 'Edit period', exact: true }),
    ).toBeVisible();
    const nodes: { id: string; revision: string }[] = [];
    for (let index = 0; index < 3; index++) {
      const nodeInput = {
        title: ['Rice introduction', 'The connected pond', 'A second helping'][index],
        description: 'Rescue at least five fish.',
        version_id: versions.items[0].id,
        map_x: [160, 390, 600][index],
        map_y: [100, 240, 100][index],
        order: index,
        condition: index ? { passed: nodes[index - 1].id } : {},
        hidden_until_eligible: false,
        amounts: {
          unlock_cost: '1',
          ticket_price: '1',
          first_clear_reward: '2',
          star_rewards: ['1', '1', '1'],
        },
        expected_period_revision: period.revision,
      };
      await periodEditor.getByRole('button', { name: 'Add node', exact: true }).click();
      const nodeEditor = periodEditor.locator('.fatfish-node-editor');
      await nodeEditor.getByLabel('Title', { exact: true }).fill(nodeInput.title);
      await nodeEditor.getByLabel('Description', { exact: true }).fill(nodeInput.description);
      await nodeEditor.getByLabel('Map X', { exact: true }).fill(String(nodeInput.map_x));
      await nodeEditor.getByLabel('Map Y', { exact: true }).fill(String(nodeInput.map_y));
      await nodeEditor
        .getByRole('spinbutton', { name: 'Sort order', exact: true })
        .fill(String(index));
      await nodeEditor.getByRole('combobox', { name: /^Level/ }).selectOption(level.id);
      await nodeEditor
        .getByRole('combobox', { name: /^Published version/ })
        .selectOption(nodeInput.version_id);
      await setControlChecked(nodeEditor.getByLabel('Hide until eligible', { exact: true }), false);
      await nodeEditor
        .getByRole('combobox', { name: /^Condition/ })
        .selectOption(index ? 'passed' : 'none');
      if (index)
        await nodeEditor.getByRole('combobox', { name: /^Node/ }).selectOption(nodes[index - 1].id);
      await nodeEditor.getByLabel('Unlock cost', { exact: true }).fill('1');
      await nodeEditor.getByLabel('Ticket price', { exact: true }).fill('1');
      await nodeEditor.getByLabel('First-clear reward', { exact: true }).fill('2');
      for (let stars = 1; stars <= 3; stars++)
        await nodeEditor.getByLabel(`${stars}★ reward`, { exact: true }).fill('1');
      const saving = adminPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === base + '/periods/' + period.id + '/nodes' &&
          response.request().method() === 'POST',
      );
      const refreshing = adminPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === base + '/periods/' + period.id &&
          response.request().method() === 'GET',
      );
      await nodeEditor.getByRole('button', { name: 'Save node', exact: true }).click();
      const saved = await saving;
      expect(saved.status()).toBe(200);
      expect(saved.request().postDataJSON()).toEqual(nodeInput);
      nodes.push(await saved.json());
      period = await (await refreshing).json();
      expect(
        await (
          await adminAPI(administrator, '/periods/' + period.id + '/nodes/' + nodes[index].id)
        ).json(),
      ).toMatchObject({
        title: nodeInput.title,
        description: nodeInput.description,
        version_id: nodeInput.version_id,
        map_x: nodeInput.map_x,
        map_y: nodeInput.map_y,
        order: index,
        condition: nodeInput.condition,
        amounts: nodeInput.amounts,
      });
      await expect(nodeEditor.getByLabel('Title', { exact: true })).toHaveValue(nodeInput.title);
    }
    await adminPage.getByRole('button', { name: /^2\. The connected pond/ }).click();
    await expect(adminPage.getByRole('heading', { name: 'Edit node', exact: true })).toBeVisible();
    await capture(adminPage, '05-period-layout-and-conditions');
    await test.step('link stages on a narrow map without duplicating an existing condition', async () => {
      const previous = adminPage.viewportSize();
      await adminPage.setViewportSize({ width: 390, height: 844 });
      const map = periodEditor.locator('.fatfish-node-map');
      const markers = map.locator('svg > g');
      await expect(markers).toHaveCount(3);
      await expect
        .poll(async () =>
          markers
            .first()
            .locator('circle')
            .first()
            .evaluate((circle) => circle.getBoundingClientRect().width),
        )
        .toBeGreaterThanOrEqual(44);
      await withEnlargedView(adminPage, 305, 'page', async () => {
        const tools = map.locator('.ff-map-nav');
        const scale = tools.locator('div > span');
        const initial = await scale.innerText();
        const magnify = tools.getByRole('button', { name: 'Zoom in' });
        const pan = tools.getByRole('button', { name: 'Pan left' });
        await expectControlsInFrame(tools.locator('button, div > span'), '.ff-map-nav');
        await expectControlsInFrame(
          periodEditor.locator('.fatfish-schedule .nb-actions'),
          '.fatfish-schedule',
        );
        await expect(tools.locator('div > button')).toHaveCount(6);
        expect(
          await tools
            .locator('div > button')
            .evaluateAll((buttons) =>
              buttons.every((button) => button.getBoundingClientRect().width >= 44),
            ),
        ).toBe(true);
        await magnify.focus();
        await magnify.press('Enter');
        await expect(scale).not.toHaveText(initial);
        const scene = map.locator('.ff-node-grid > svg');
        const view = await scene.getAttribute('viewBox');
        await pan.click();
        await expect(scene).not.toHaveAttribute('viewBox', view!);
        await tools.getByRole('button', { name: 'Fit all' }).click();
        await expect(scale).toHaveText(initial);
      });
      await map.getByRole('button', { name: 'Link stages' }).click();
      await markers.first().click();
      await expect(map.getByText(/Choose a target.*Rice introduction/)).toBeVisible();
      await markers.nth(1).click();
      await expect(periodEditor.getByText('That clear is already required.')).toHaveCount(1);
      await expect(map.getByText('That clear is already required.')).toBeVisible();
      await expect(map.locator('line')).toHaveCount(2);
      if (previous) await adminPage.setViewportSize(previous);
    });
    await test.step('two admin tabs keep different node edits and independent layout revisions', async () => {
      const peer = await administrator.newPage();
      await peer.goto(fixture().admin_url + '/limited-activities/fat-fish?tab=periods');
      await peer.getByRole('button', { name: 'Rice garden season · draft', exact: true }).click();
      await peer.getByRole('button', { name: /^2\. The connected pond/ }).click();
      const mine = adminPage.locator('.fatfish-node-editor'),
        theirs = peer.locator('.fatfish-node-editor');
      await expect(theirs.getByLabel('Title', { exact: true })).toHaveValue('The connected pond');
      const hint = 'Stop the fish going astray before guiding them to rice.';
      await mine.getByLabel('Description', { exact: true }).fill(hint);
      await theirs.getByLabel('2★ reward', { exact: true }).fill('1.200');
      const put = (tab: Page) =>
        tab.waitForResponse(
          (response) =>
            response.request().method() === 'PUT' &&
            response.url().endsWith('/nodes/' + nodes[1].id),
        );
      const saved = put(peer);
      await theirs.getByRole('button', { name: 'Save node', exact: true }).click();
      expect((await saved).status()).toBe(200);
      await expect(theirs.getByLabel('2★ reward', { exact: true })).toHaveValue('1.2');
      const keep = mine.getByRole('button', { name: 'Keep my changes and review', exact: true });
      if (!(await keep.isVisible()))
        await mine.getByRole('button', { name: 'Save node', exact: true }).click();
      await expect(keep).toBeVisible();
      await expect(mine.getByLabel('Description', { exact: true })).toHaveValue(hint);
      await capture(adminPage, '05-conflicting-node');
      await withEnlargedView(adminPage, 305, 'page', async () => {
        const labels = mine.locator('.nb-wrapping-select__label');
        await expectWholeWords(mine.locator('.fatfish-condition .nb-wrapping-select__label'));
        await expectControlsInFrame(labels, '.fatfish-node-editor');
        await expect(labels).toHaveCount(4);
        for (const select of await mine.getByRole('combobox').all()) {
          const text = await select.locator('option:checked').innerText();
          await expect(select.locator('..').locator('.nb-wrapping-select__label')).toHaveText(text);
        }
        await expectControlsInFrame(keep, '.fatfish-node-editor');
        await expectWholeWords(keep);
      });
      await keep.click();
      await expect(mine.getByLabel('2★ reward', { exact: true })).toHaveValue('1.2');
      const confirmed = put(adminPage);
      await mine.getByRole('button', { name: 'Save node', exact: true }).click();
      expect((await confirmed).status()).toBe(200);
      await expect(mine.getByText('Saved “The connected pond”', { exact: true })).toBeVisible();
      await expect(
        periodEditor.getByText('Saved “The connected pond”', { exact: true }),
      ).toHaveCount(1);
      await expect(periodEditor.getByText('That clear is already required.')).toHaveCount(0);
      const latest = await (
        await adminAPI(administrator, '/periods/' + period.id + '/nodes/' + nodes[1].id)
      ).json();
      expect(latest).toMatchObject({
        description: hint,
        amounts: { star_rewards: ['1', '1.2', '1'] },
      });
      await peer.close();
      const layoutPath = '/periods/' + period.id + '/layout';
      const readLayout = async () => (await adminAPI(administrator, layoutPath)).json();
      const first = await readLayout();
      await adminPage.getByRole('button', { name: 'Preview tidy layout', exact: true }).click();
      await capture(adminPage, '05-arrange-preview');
      await adminPage.getByRole('button', { name: 'Cancel layout', exact: true }).click();
      expect(await readLayout()).toEqual(first);
      await adminPage.getByRole('button', { name: 'Preview tidy layout', exact: true }).click();
      await adminPage.getByRole('button', { name: 'Save layout', exact: true }).click();
      await adminPage.getByRole('button', { name: 'Undo layout change', exact: true }).click();
      await expect
        .poll(async () => await readLayout())
        .toEqual({ revision: '2', nodes: first.nodes });
      await expect(mine.getByLabel('Description', { exact: true })).toHaveValue(hint);
    });
    await adminPage.getByRole('button', { name: 'Preview publishing checks', exact: true }).click();
    await capture(adminPage, '06-publication-check');
    const publishing = adminPage.waitForResponse((response) =>
      response.url().endsWith('/periods/' + period.id + '/publish'),
    );
    await adminPage.getByRole('button', { name: 'Publish period', exact: true }).click();
    await adminPage
      .getByRole('alertdialog', { name: 'Rice garden season', exact: true })
      .getByRole('button', { name: 'Publish period', exact: true })
      .click();
    expect((await publishing).status()).toBe(200);
    await expect(
      adminPage.getByRole('button', { name: 'Close period', exact: true }),
    ).toBeVisible();
    await expect(
      adminPage.getByRole('button', { name: 'Rice garden season · open', exact: true }),
    ).toBeVisible();
    await capture(adminPage, '07-published-period');
    const activity = (await (await adminAPI(administrator, '')).json()) as { revision: string };
    const configured = await adminAPI(administrator, '', 'PUT', {
      expected_revision: activity.revision,
      visible: true,
      paused: false,
      starts_at: now - 60,
      ends_at: now + 3600,
      module_config: {},
    });
    expect(configured.status()).toBe(200);
    const page = await participant.newPage();
    page.on('dialog', (dialog) => void dialog.accept());
    await page.goto(fixture().user_url + '/activities');
    await expect(page.locator('a[href="/activities/fat-fish"]')).toBeVisible();
    const cover = page.getByRole('img', {
      name: 'Fat Fish move obstacles and happily head toward bowls of rice',
      exact: true,
    });
    await cover.scrollIntoViewIfNeeded();
    await expect
      .poll(() => cover.evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBe(1536);
    await capture(page, '08-user-activity-directory');
    const path = '/activities/fat-fish?period=' + period.id + '&node=' + nodes[0].id;
    await test.step('the published period and node can be read by the participant', async () => {
      for (const suffix of [
        '/periods/' + period.id,
        '/periods/' + period.id + '/nodes/' + nodes[0].id,
        '/challenges/current',
      ]) {
        const response = await participant.request.get(
          fixture().user_url + '/api/limited-activities/fat-fish' + suffix,
          { timeout: 10_000 },
        );
        expect(response.status(), suffix).toBe(200);
      }
    });
    await test.step('phone navigation reaches a prerequisite without a charge and keeps the map optional', async () => {
      const initial = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      const writes: string[] = [];
      const mutation = (request: import('@playwright/test').Request) => {
        if (
          request.method() === 'POST' &&
          request.url().includes('/api/limited-activities/fat-fish')
        )
          writes.push(request.url());
      };
      page.on('request', mutation);
      await page.locator('a[href="/activities/fat-fish"]').click();
      await page.getByRole('button', { name: /Rice garden season/ }).click();
      const map = page.locator('.fatfish-map-viewport');
      await expect(map).toBeHidden();
      await page.getByRole('button', { name: 'Show map', exact: true }).click();
      await expect(map).toBeVisible();
      await page
        .locator('.fatfish-node-list')
        .getByRole('button', { name: /The connected pond/ })
        .click();
      const details = page.locator('.fatfish-node-detail');
      await expect(details).toBeFocused();
      await expect(details).not.toContainText('ffn_');
      await expect(details.getByRole('button', { name: 'Unlock stage' })).toHaveCount(0);
      await capture(page, '08-stage-prerequisite');
      await withEnlargedView(page, 305, 'page', async () => {
        await expectControlsInFrame(page.locator('.fatfish-node-list button'), '.ff-route');
        await expectWholeWords(page.locator('.fatfish-node-list .ff-name, .ff-requirement button'));
        await expectControlsInFrame(details.locator('.fatfish-facts > *'), '.fatfish-node-detail');
        // The map can pan inside its own frame. Both ends must remain reachable.
        const visible = await map.evaluate((el) => {
          const initial = el.scrollLeft;
          const buttons = Array.from(el.querySelectorAll('button'));
          const frame = el.getBoundingClientRect();
          el.scrollLeft = el.scrollWidth;
          const right = Math.max(...buttons.map((b) => b.getBoundingClientRect().right));
          el.scrollLeft = 0;
          const left = Math.min(...buttons.map((b) => b.getBoundingClientRect().left));
          el.scrollLeft = initial;
          return buttons.length > 0 && left >= frame.left - 1 && right <= frame.right + 1;
        });
        expect(visible).toBe(true);
      });
      await withEnlargedView(page, 1024, 'text', async () => {
        await expectWholeWords(page.locator('.fatfish-node-list .ff-name'));
        await expectControlsInFrame(page.locator('.fatfish-map-controls button'), '.ff-route');
      });
      await details.getByRole('button', { name: 'Rice introduction', exact: true }).click();
      await expect(
        details.getByRole('heading', { name: 'Rice introduction', exact: true }),
      ).toBeVisible();
      await expect(details).toBeFocused();
      await expect(
        details.getByRole('button', { name: 'Unlock stage', exact: true }),
      ).toBeInViewport();
      await details.getByRole('button', { name: 'Back to stages', exact: true }).click();
      await expect(page.locator('.ff-route')).toBeFocused();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBeLessThanOrEqual(0);
      expect(writes).toEqual([]);
      page.off('request', mutation);
      if (initial) await page.setViewportSize(initial);
    });
    await test.step('the participant opens the published node', async () => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(fixture().user_url + path, {
        waitUntil: 'domcontentloaded',
        timeout: 30_000,
      });
      await expect(page.getByRole('button', { name: 'Unlock stage', exact: true })).toBeVisible();
      expect(errors).toEqual([]);
    });
    await capture(page, '09-user-map-and-unlock');
    await page.getByRole('button', { name: 'Unlock stage', exact: true }).click();
    const unlock = page.getByRole('alertdialog', { name: 'Unlock stage', exact: true });
    await expect(unlock).toContainText('1 general credit?');
    const unlocking = page.waitForResponse(
      (response) =>
        response.url().endsWith('/nodes/' + nodes[0].id + '/unlock') &&
        response.request().method() === 'POST',
    );
    await unlock.getByRole('button', { name: 'Unlock stage', exact: true }).click();
    expect((await unlocking).status()).toBe(200);
    await page.getByRole('button', { name: 'Prepare challenge (free)', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Confirm ticket and start', exact: true }),
    ).toBeVisible();
    await capture(page, '10-prepared-challenge');
    const preview = page.locator('.ff-window .fatfish-player');
    await withEnlargedView(page, 305, 'page', async () => {
      const license = preview.getByRole('link', { name: 'CC BY 4.0' });
      await license.focus();
      await expect(license).toBeFocused();
      await expect(license).toBeInViewport({ ratio: 0.95 });
      expect(await license.evaluate((link) => link.getClientRects().length)).toBe(1);
    });
    await withEnlargedView(page, 320, 'page', async () => {
      await expectWholeWords(preview.locator('.ff-caption'));
      await expectControlsInFrame(preview.locator('.ff-actions button'), '.ff-head');
      const message = preview.locator('.ff-message');
      await expect(message).toContainText('Start within');
      const fee = message.locator('strong').filter({ hasText: 'Ticket' });
      await expect(fee).toContainText('1 credit');
      await fee.scrollIntoViewIfNeeded();
      await expect(fee).toBeInViewport({ ratio: 0.95 });
      const tools = preview.locator('.fatfish-player__selection');
      await tools.locator('select').selectOption({ index: 1 });
      await expect(tools.locator('.nb-wrapping-select__label')).toHaveText(
        await tools.locator('option:checked').innerText(),
      );
      await expectControlsInFrame(
        preview.locator('.fatfish-player__equipment button, .nb-wrapping-select__label'),
        '.fatfish-player__equipment',
      );
      await tools.locator('select').selectOption('');
    });
    await withEnlargedView(page, 1637, 'text', async () => {
      const board = preview.locator('.fatfish-player__board');
      for (const position of ['top', 'bottom'] as const) {
        await preview.evaluate((el, to) => {
          el.scrollTop = to === 'top' ? 0 : el.scrollHeight;
        }, position);
        await expect(board).toBeInViewport({ ratio: 0.99 });
      }
    });
    await page.getByRole('button', { name: 'Confirm ticket and start', exact: true }).click();
    const starting = page.waitForResponse(
      (response) => response.url().endsWith('/start') && response.request().method() === 'POST',
    );
    await page
      .getByRole('alertdialog', { name: 'Confirm ticket and start', exact: true })
      .getByRole('button', { name: 'Confirm ticket and start', exact: true })
      .click();
    expect((await starting).status()).toBe(200);
    let player = page.getByRole('region', { name: 'Fat fish play', exact: true });
    await started(player);
    await returnPreplacedTool(player, 100);
    await verifyLocalMusic(page, player);
    await expect
      .poll(async () =>
        Number(await player.locator('[data-fish-tick]').getAttribute('data-fish-tick')),
      )
      .toBeGreaterThan(1);
    await capture(page, '11-user-live-challenge');
    await test.step('a copied live tab remains read-only after refresh', async () => {
      const popup = page.waitForEvent('popup');
      await page.evaluate(() => {
        window.open(location.href, '_blank');
      });
      const copy = await popup;
      await expect(
        copy.getByText(
          'This tab cannot continue playing. Wait for expiry or abandon the challenge.',
          { exact: true },
        ),
      ).toBeVisible();
      await copy.reload();
      await expect(
        copy.getByText(
          'This tab cannot continue playing. Wait for expiry or abandon the challenge.',
          { exact: true },
        ),
      ).toBeVisible();
      await copy.getByRole('button', { name: 'Retry recovery here' }).click();
      await expect(copy.getByRole('button', { name: 'Retry recovery here' })).toBeVisible();
      await expect(copy.locator('[data-tool-id]')).toHaveCount(0);
      await expect(copy.locator('[data-fish-board]')).toHaveCount(0);
      await copy.close();
    });
    await page.bringToFront();
    await test.step('play continues offline and the active challenge survives an application restart', async () => {
      await participant.setOffline(true);
      const before = Number(
        await player.locator('[data-fish-tick]').getAttribute('data-fish-tick'),
      );
      await expect
        .poll(async () =>
          Number(await player.locator('[data-fish-tick]').getAttribute('data-fish-tick')),
        )
        .toBeGreaterThan(before + 30);
      await control(administrator, '/restart');
      await participant.setOffline(false);
    });
    await page.reload();
    player = page.getByRole('region', { name: 'Fat fish play', exact: true });
    await expect(player).toBeVisible();
    await expect
      .poll(
        async () => Number(await player.locator('[data-fish-fed]').getAttribute('data-fish-fed')),
        {
          timeout: 95_000,
        },
      )
      .toBeGreaterThanOrEqual(5);
    await capture(page, '12-restored-challenge');
    await submitCurrentResult(player);
    await expect(
      page.locator('.fatfish-history').getByText('Passed', { exact: true }),
    ).toBeVisible();
    await capture(page, '13-results-ranking-and-history');
    await expect(page.locator('.fatfish-board')).toContainText('#1');
    const scope = page.locator('.fatfish-scope-filter');
    const ranking = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname.endsWith('/leaderboard') && url.searchParams.get('node_id') === nodes[0].id
      );
    });
    await scope.locator('select').selectOption(nodes[0].id);
    expect((await ranking).status()).toBe(200);
    await expect(page.locator('.fatfish-board')).toContainText('#1');
    await withEnlargedView(page, 320, 'page', async () => {
      const label = scope.locator('.nb-wrapping-select__label');
      await expect(label).toHaveText('Rice introduction');
      await expectControlsInFrame(label, '.nb-panel__head');
      await expectWholeWords(label);
      await expectControlsInFrame(
        page.locator('.fatfish-node-detail button:visible'),
        '.fatfish-node-detail',
      );
      await expectWholeWords(page.locator('.fatfish-board .public-game-identity__name'));
    });
    await scope.locator('select').selectOption('');
    expect(await page.locator('.fatfish-history').innerText()).toContain(
      'Ticket: 1 credit · Refund: 0 credits · Rewards:',
    );
    const response = await participant.request.get(
      fixture().user_url +
        '/api/limited-activities/fat-fish/periods/' +
        period.id +
        '/nodes/' +
        nodes[1].id,
    );
    expect(response.status()).toBe(200);
    expect(((await response.json()) as { eligible: boolean }).eligible).toBe(true);
    await adminPage.getByRole('button', { name: 'Close period', exact: true }).click();
    await adminPage
      .getByRole('alertdialog', { name: 'Rice garden season', exact: true })
      .getByRole('button', { name: 'Close period', exact: true })
      .click();
    await expect(
      adminPage.getByRole('button', { name: 'Reopen period', exact: true }),
    ).toBeVisible();
    await capture(adminPage, '14-closed-period');
  } finally {
    await participant.close().catch(() => undefined);
    await administrator.close().catch(() => undefined);
  }
});

test('editor exposes invalid geometry, collision ghosts, and touch zoom with property editing', async ({
  browser,
}) => {
  for (const mobile of [false, true]) {
    const context = await session(browser, 'admin', mobile);
    const page = await context.newPage();
    try {
      await page.goto(fixture().admin_url + '/limited-activities/fat-fish');
      const save = page.getByRole('button', { name: 'Save draft', exact: true });
      await expect(save).toBeDisabled();
      await page.getByLabel('Title', { exact: true }).fill('Direct manipulation');
      await expect(save).toBeEnabled();
      const map = page.getByLabel('Level canvas', { exact: true });
      const point = async (x: number, y: number) => {
        await map.scrollIntoViewIfNeeded();
        const box = await map.boundingBox();
        if (!box) throw new Error('Missing editor canvas');
        return {
          x: box.x + ((x + 128) * box.width) / 736,
          y: box.y + ((y + 128) * box.height) / 816,
        };
      };
      if (!mobile) {
        await page.getByRole('button', { name: 'Add Fixed obstacle', exact: true }).click();
        await page.getByRole('button', { name: 'Edit vertices', exact: true }).click();
        const x = Number(await page.getByLabel('X', { exact: true }).first().inputValue());
        const y = Number(await page.getByLabel('Y', { exact: true }).first().inputValue());
        const a = await point(x, y),
          b = await point(x + 65, y + 30);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 5 });
        await expect(map.locator('[data-invalid="true"]')).not.toHaveCount(0);
        await page.mouse.up();
        await expect(save).toBeDisabled();
        await map.press('Escape');
        await expect(save).toBeEnabled();
        await page.getByRole('button', { name: 'Add Fish', exact: true }).click();
        const collision = await point(x + 24, y + 20);
        await page.mouse.move(collision.x, collision.y);
        await expect(map.locator('.fatfish-placement-ghost')).toHaveAttribute(
          'data-invalid',
          'true',
        );
        await page.mouse.click(collision.x, collision.y);
        await expect(
          page.getByRole('status').filter({ hasText: 'This position hits an obstacle' }),
        ).toBeVisible();
        await map.press('Escape');
      } else {
        const at = await point(88, 400);
        await page.touchscreen.tap(at.x, at.y);
        await expect(page.getByRole('heading', { name: 'Fish #1', exact: true })).toBeVisible();
        const heading = page
          .locator('.fatfish-inspector')
          .getByLabel('Angle (clockwise, 0° points right)');
        await heading.fill('90');
        await heading.press('Enter');
        await expect(
          page.locator('.fatfish-inspector').getByRole('button', { name: 'Down', exact: true }),
        ).toHaveAttribute('aria-pressed', 'true');
        await map.scrollIntoViewIfNeeded();
        const box = await map.boundingBox();
        if (!box) throw new Error('Missing touch canvas');
        const x = box.x + box.width / 2,
          y = box.y + box.height / 2;
        const cdp = await context.newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [
            { x: x - 25, y, id: 1 },
            { x: x + 25, y, id: 2 },
          ],
        });
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [
            { x: x - 45, y, id: 1 },
            { x: x + 45, y, id: 2 },
          ],
        });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect
          .poll(() => map.evaluate((node) => node.getBoundingClientRect().width))
          .toBeGreaterThan(box.width * 1.2);
        await cdp.detach();
      }
    } finally {
      await context.close();
    }
  }
});
