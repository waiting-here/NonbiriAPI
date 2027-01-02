import {
  clickDisclosure,
  expectControlsInFrame,
  expectSingleLineActions,
  expectWholeWords,
  setControlChecked,
  withEnlargedView,
} from '../controls';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  test,
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import type { ImageTask } from '../../src/shared/picturebook/publicTypes';
import type { SizeCapability } from '../../src/shared/picturebook/capabilities';
import type { ActivityWallet, PictureBookDetail } from '../../src/shared/limitedactivities/api';
import type { AdminModel } from '../../src/admin/features/picturebook/adminApi';

interface FixtureState {
  user_url: string;
  admin_url: string;
  control_url: string;
  control_token: string;
  users: {
    id: string;
    level: number;
    cookie: { Name: string; Value: string };
  }[];
  admin_cookie: { Name: string; Value: string };
  private_markers: string[];
  model_id: string;
}
const base = '/api/limited-activities/picture-book';
const adminBase = '/admin/api/limited-activities/picture-book';
const modelName = 'Browser canvas <svg onload=alert(1)> is plain text.';
const modelDescription = '<img src=x onerror=alert(1)> is displayed as text.';
const statePath = process.env.NONBIRI_IMAGE_BROWSER_STATE!;
const previewDir = process.env.NONBIRI_IMAGE_BROWSER_PREVIEW || join(dirname(statePath), 'preview');
function fixture(): FixtureState {
  return JSON.parse(readFileSync(statePath, 'utf8')) as FixtureState;
}
async function context(browser: Browser, index = 0, language = 'en', admin = false) {
  const state = fixture();
  const origin = admin ? state.admin_url : state.user_url;
  const cookie = admin ? state.admin_cookie : state.users[index].cookie;
  const result = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  await result.addCookies([
    {
      name: cookie.Name,
      value: cookie.Value,
      domain: new URL(origin).hostname,
      path: admin ? '/admin' : '/api',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await result.addInitScript((language) => {
    if (!['http:', 'https:'].includes(location.protocol)) return;
    localStorage.setItem('nb.lang', language);
    localStorage.setItem('nb.theme', language === 'zh' ? 'dark' : 'light');
  }, language);
  return result;
}
async function api(
  context: BrowserContext,
  path: string,
  method = 'GET',
  data?: unknown,
  admin = false,
) {
  const origin = admin ? fixture().admin_url : fixture().user_url;
  return context.request.fetch(origin + path, {
    method,
    data,
    headers: {
      Origin: origin,
      'Idempotency-Key': randomBytes(16).toString('base64url'),
    },
  });
}
async function control(context: BrowserContext, action: string, data = {}) {
  const state = fixture();
  const response = await context.request.post(state.control_url + '/' + action, {
    data,
    headers: { Authorization: 'Bearer ' + state.control_token },
  });
  expect(response.status()).toBe(200);
  return response.json();
}
async function task(context: BrowserContext, id: string): Promise<ImageTask> {
  const response = await api(context, base + '/tasks/' + id);
  expect(response.status()).toBe(200);
  const result = (await response.json()) as ImageTask;
  const raw = JSON.stringify(result);
  for (const marker of fixture().private_markers) expect(raw).not.toContain(marker);
  return result;
}
async function waitTask(context: BrowserContext, id: string, status: ImageTask['status']) {
  await expect.poll(async () => (await task(context, id)).status, { timeout: 20_000 }).toBe(status);
  return task(context, id);
}
async function submit(page: Page, prompt: string, n: number): Promise<ImageTask> {
  await page.getByRole('textbox', { name: /^Prompt/ }).fill(prompt);
  await page.getByLabel('Image count').fill(String(n));
  const receipt = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === base + '/tasks' &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Reserve currency and join queue' }).click();
  const response = await receipt;
  expect(response.status()).toBe(200);
  return ((await response.json()) as { task: ImageTask }).task;
}
function details(page: Page) {
  return page.getByRole('heading', { name: 'Task details', exact: true }).locator('..');
}
async function preview(page: Page, name: string) {
  mkdirSync(previewDir, { recursive: true });
  await page.screenshot({ path: join(previewDir, name), fullPage: true });
}
async function noHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
}
function privacy(page: Page) {
  const requests: string[] = [],
    bodies: string[] = [],
    pending: Promise<void>[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith('http')) requests.push(new URL(request.url()).origin);
  });
  page.on('response', (response) => {
    if (
      new URL(response.url()).pathname.startsWith(base) &&
      response.headers()['content-type']?.includes('json')
    ) {
      pending.push(
        response
          .text()
          .then((text) => {
            bodies.push(text);
          })
          .catch(() => {}),
      );
    }
  });
  return async () => {
    await Promise.all(pending);
    expect([...new Set(requests)]).toEqual([fixture().user_url]);
    for (const marker of fixture().private_markers) expect(bodies.join('\n')).not.toContain(marker);
    expect(bodies.join('\n')).not.toContain('private-browser-prompt');
  };
}

async function chooseLinkedSize(page: Page | Locator, mode: SizeCapability['mode']) {
  if (mode === 'width_height') {
    await page.getByLabel('Width', { exact: true }).fill('1024');
    await page.getByLabel('Height', { exact: true }).fill('768');
  } else {
    await page.getByLabel('Aspect ratio', { exact: true }).selectOption('4:3');
    const resolution = page.getByLabel('Resolution', { exact: true });
    if (await resolution.count()) await resolution.selectOption('standard');
  }
}

test.describe.configure({ mode: 'serial' });
test('changing accounts between quote and submission cannot charge the next artist', async ({
  browser,
}) => {
  const original = await context(browser);
  const next = await context(browser, 1);
  const editor = await context(browser);
  const snapshot = async () => {
    const values = [];
    for (const owner of [original, next]) {
      for (const path of ['/wallet', '/tasks?page_size=20']) {
        const response = await api(owner, base + path);
        expect(response.status()).toBe(200);
        values.push(await response.json());
      }
    }
    return values;
  };
  try {
    const page = await editor.newPage();
    await page.goto(fixture().user_url + '/activities/picture-book');
    const prompt = page.getByRole('textbox', { name: /^Prompt/ });
    await prompt.fill('draft for the first account');
    const before = await snapshot();
    const calls: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === base + '/tasks') {
        calls.push(request.headers()['x-expected-user-id'] ?? '');
      }
    });
    await page.route(
      '**' + base + '/quote',
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await editor.addCookies(await next.cookies(fixture().user_url + base));
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const submission = page.waitForResponse(fixture().user_url + base + '/tasks');
    await page.getByRole('button', { name: 'Reserve currency and join queue' }).click();
    expect((await submission).status()).toBe(409);
    await expect(page.getByRole('heading', { name: 'Your account changed' })).toBeVisible();
    await page.getByRole('button', { name: 'Reload page' }).click();
    await expect(prompt).toHaveValue('');
    expect(calls).toEqual([fixture().users[0].id]);
    expect(await snapshot()).toEqual(before);
  } finally {
    await editor.close();
    await next.close();
    await original.close();
  }
});

test('editing a draft while its real quote is in flight leaves the queue and wallet untouched', async ({
  browser,
}) => {
  const user = await context(browser);
  const snapshot = async () => {
    const state = [];
    for (const path of ['/wallet', '/queue', '/tasks?page_size=20']) {
      const response = await api(user, base + path);
      expect(response.status()).toBe(200);
      state.push(await response.json());
    }
    return state;
  };
  try {
    const page = await user.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(fixture().user_url + '/activities/picture-book');
    const prompt = page.getByRole('textbox', { name: /^Prompt/ });
    const count = page.getByLabel('Image count');
    await prompt.fill('first private-browser-prompt');
    await count.fill('2');
    await page.getByLabel('Width', { exact: true }).fill('288');
    await page.getByLabel('Height', { exact: true }).fill('400');
    const before = await snapshot();
    const posts: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') posts.push(new URL(r.url()).pathname);
    });
    let complete!: (status: number) => void;
    const delivered = new Promise<number>((resolve) => {
      complete = resolve;
    });
    await page.route(
      '**' + base + '/quote',
      async (route) => {
        const response = await route.fetch();
        await count.fill('1');
        await prompt.fill('updated private-browser-prompt');
        await route.fulfill({ response });
        complete(response.status());
      },
      { times: 1 },
    );
    const reserve = page.getByRole('button', { name: 'Reserve currency and join queue' });
    await reserve.click();
    expect(await delivered).toBe(200);
    await expect(page.getByText(/Price check canceled/)).toBeVisible();
    await expect(reserve).toBeEnabled();
    await expect(prompt).toHaveValue('updated private-browser-prompt');
    await expect(count).toHaveValue('1');
    expect(await snapshot()).toEqual(before);
    expect(posts).toEqual([base + '/quote']);
    await noHorizontalOverflow(page);
  } finally {
    await user.close();
  }
});

test('real queue cancellation and partial success retain exact accounting and browser privacy', async ({
  browser,
}) => {
  const user = await context(browser),
    other = await context(browser, 1);
  try {
    const page = await user.newPage(),
      checkPrivacy = privacy(page);
    await page.clock.install({ time: new Date() });
    await page.goto(fixture().user_url + '/activities/picture-book');
    await expect(page.getByRole('heading', { name: 'Create images' })).toBeVisible();
    await expect(
      page.getByText('<img src=x onerror=alert(1)> is displayed as text.'),
    ).toBeVisible();
    expect(await page.locator('img[src="x"]').count()).toBe(0);
    await noHorizontalOverflow(page);
    await preview(page, 'user-form-en-1280.png');
    await page.getByLabel('Width', { exact: true }).fill('288');
    await page.getByLabel('Height', { exact: true }).fill('400');
    const acceptedRequest = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === base + '/tasks' && request.method() === 'POST',
    );
    const held = await submit(page, 'hold private-browser-prompt', 1);
    await waitTask(user, held.id, 'running');
    await page.clock.runFor(5000);
    const waiting = details(page).locator('.picturebook-wait');
    const frames = waiting.locator('img');
    const visibleFrame = waiting.locator('.picturebook-wait__frame--visible');
    const pause = waiting.getByRole('button', { name: 'Pause waiting animation', exact: true });
    const resume = waiting.getByRole('button', { name: 'Resume waiting animation', exact: true });
    await expect(pause).toBeVisible();
    await expect(frames).toHaveCount(4);
    await expect(waiting.locator('.picturebook-wait__frames')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    await expect
      .poll(() =>
        frames.evaluateAll((images) =>
          images.map((node) => {
            const image = node as HTMLImageElement;
            return {
              complete: image.complete,
              width: image.naturalWidth,
              height: image.naturalHeight,
            };
          }),
        ),
      )
      .toEqual(Array.from({ length: 4 }, () => ({ complete: true, width: 1280, height: 720 })));
    const frameSources = await frames.evaluateAll((images) =>
      images.map((image) => image.getAttribute('src')!),
    );
    expect(new Set(frameSources).size).toBe(4);
    expect(
      frameSources.every((src) => new URL(src, fixture().user_url).origin === fixture().user_url),
    ).toBe(true);
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000));
    const initialFrame = frameSources.indexOf((await visibleFrame.getAttribute('src'))!);
    expect(initialFrame).toBeGreaterThanOrEqual(0);
    await page.clock.runFor(2000);
    const nextFrame = frameSources[(initialFrame + 1) % frameSources.length];
    await expect(visibleFrame).toHaveAttribute('src', nextFrame);
    await noHorizontalOverflow(page);
    await preview(page, 'user-wait-running-en-1280.png');
    await pause.focus();
    await page.keyboard.press('Space');
    await expect(resume).toHaveAttribute('aria-pressed', 'true');
    await page.clock.runFor(4000);
    await expect(visibleFrame).toHaveAttribute('src', nextFrame);
    await page.setViewportSize({ width: 390, height: 844 });
    await noHorizontalOverflow(page);
    await preview(page, 'user-wait-paused-en-390.png');
    await page.keyboard.press('Space');
    await expect(pause).toHaveAttribute('aria-pressed', 'false');
    await page.clock.runFor(2000);
    await expect(visibleFrame).toHaveAttribute(
      'src',
      frameSources[(initialFrame + 2) % frameSources.length],
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(pause).toHaveCount(0);
    await expect(resume).toHaveCount(0);
    await expect(visibleFrame).toHaveAttribute('src', frameSources[0]);
    await page.clock.runFor(4000);
    await expect(visibleFrame).toHaveAttribute('src', frameSources[0]);
    await noHorizontalOverflow(page);
    await preview(page, 'user-wait-reduced-en-390.png');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1280, height: 900 });
    const request = await acceptedRequest;
    const beforeReplay = await control(user, 'stats');
    const replay = await user.request.post(fixture().user_url + base + '/tasks', {
      data: request.postDataJSON(),
      headers: {
        Origin: fixture().user_url,
        'Idempotency-Key': request.headers()['idempotency-key'],
      },
    });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).task.id).toBe(held.id);
    expect((await control(user, 'stats')).submissions).toBe(beforeReplay.submissions);
    const conflict = await user.request.post(fixture().user_url + base + '/tasks', {
      data: { ...request.postDataJSON(), prompt: 'changed replay prompt' },
      headers: {
        Origin: fixture().user_url,
        'Idempotency-Key': request.headers()['idempotency-key'],
      },
    });
    expect(conflict.status()).toBe(409);
    const queued = await submit(page, 'success queued private-browser-prompt', 2);
    expect(queued.charge).toEqual({ paper: '4', brush: '2' });
    await expect(waiting).toBeVisible();
    await expect(visibleFrame).toHaveAttribute('src', frameSources[0]);
    await expect(waiting.getByRole('button')).toHaveCount(0);
    await page.clock.runFor(6000);
    await expect(visibleFrame).toHaveAttribute('src', frameSources[0]);
    await noHorizontalOverflow(page);
    await preview(page, 'user-wait-queued-en-1280.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await noHorizontalOverflow(page);
    await preview(page, 'user-wait-queued-en-390.png');
    await withEnlargedView(page, 320, 'page', async () => {
      await noHorizontalOverflow(page);
      const cancel = details(page).getByRole('button', { name: 'Cancel and refund reservation' });
      await expectControlsInFrame(cancel, '.card');
      await expectWholeWords(cancel);
    });
    // A viewport that is wide in pixels can still be too narrow for two panels.
    await withEnlargedView(page, 1024, 'text', async () => {
      await expectControlsInFrame(page.locator('.picturebook-checkout'), '.picturebook-main');
      await expectControlsInFrame(
        page.locator('.limited-exchange-footer'),
        '.limited-exchange-main',
      );
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.clock.resume();
    const admin = await context(browser, 0, 'en', true);
    try {
      const current = await (
        await api(admin, adminBase + '/models/' + fixture().model_id, 'GET', undefined, true)
      ).json();
      const repriced = await api(
        admin,
        adminBase + '/models/' + current.id,
        'PUT',
        {
          expected_revision: current.revision,
          enabled: true,
          price: { paper: '7', brush: '3' },
        },
        true,
      );
      expect(repriced.status()).toBe(200);
      expect((await task(user, queued.id)).charge).toEqual({
        paper: '4',
        brush: '2',
      });
      expect((await task(user, held.id)).charge).toEqual({
        paper: '2',
        brush: '1',
      });
      const receipt = await repriced.json();
      expect(
        (
          await api(
            admin,
            adminBase + '/models/' + current.id,
            'PUT',
            {
              expected_revision: receipt.revision,
              enabled: true,
              price: { paper: '2', brush: '1' },
            },
            true,
          )
        ).status(),
      ).toBe(200);
    } finally {
      await admin.close();
    }
    await expect(
      details(page).getByRole('button', {
        name: 'Cancel and refund reservation',
      }),
    ).toBeVisible();
    const queue = await (await api(other, base + '/queue')).json();
    expect(queue.own).toEqual([]);
    expect(Object.keys(queue).sort()).toEqual(['dispatch_paused', 'own', 'queued', 'running']);
    expect((await api(other, base + '/tasks/' + held.id)).status()).toBe(404);
    await details(page).getByRole('button', { name: 'Cancel and refund reservation' }).click();
    const cancelled = await waitTask(user, queued.id, 'cancelled');
    await expect(waiting).toHaveCount(0);
    expect(cancelled.billing_state).toBe('refunded');
    expect(cancelled.charge).toEqual({ paper: '0', brush: '0' });
    expect(cancelled.refund).toEqual({ paper: '4', brush: '2' });
    await control(user, 'release');
    await control(user, 'advance', { seconds: 30 });
    await waitTask(user, held.id, 'succeeded');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Create images' })).toBeVisible();
    const partial = await submit(page, 'partial private-browser-prompt', 4);
    expect(partial.charge).toEqual({ paper: '8', brush: '4' });
    await waitTask(user, partial.id, 'running');
    await control(user, 'advance', { seconds: 6 });
    const finished = await waitTask(user, partial.id, 'succeeded');
    expect(finished.actual_images).toBe(2);
    expect(finished.charge).toEqual({ paper: '8', brush: '4' });
    expect(finished.refund).toEqual({ paper: '0', brush: '0' });
    await expect(details(page).getByRole('img', { name: /Generated image/ })).toHaveCount(2);
    await expect(waiting).toHaveCount(0);
    await expect
      .poll(() =>
        details(page)
          .getByRole('img', { name: /Generated image/ })
          .first()
          .evaluate((node) => {
            const image = node as HTMLImageElement;
            return {
              complete: image.complete,
              width: image.naturalWidth,
              height: image.naturalHeight,
            };
          }),
      )
      .toEqual({ complete: true, width: 8, height: 8 });
    await expect(details(page).getByText(/charged the full submitted price/)).toBeVisible();
    const saveFirstOriginal = async () => {
      const download = page.waitForEvent('download');
      await details(page).getByRole('link', { name: 'Download original' }).first().click();
      const original = await download;
      expect(original.suggestedFilename()).toMatch(/\.png$/);
      const originalPath = await original.path();
      expect(originalPath).not.toBeNull();
      return readFileSync(originalPath!);
    };
    const originalBytes = await saveFirstOriginal();
    expect(originalBytes.length).toBe(finished.images[0].bytes);
    expect([...originalBytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    await control(user, 'advance', { seconds: 601 });
    await expect.poll(async () => (await task(user, partial.id)).result_available).toBe(false);
    const results = details(page).getByRole('region', { name: 'Generated images' });
    await expect(results.getByRole('status')).toContainText(/before leaving/);
    await expect(results.getByRole('img', { name: /Generated image/ })).toHaveCount(2);
    expect(await saveFirstOriginal()).toEqual(originalBytes);
    expect((await task(user, partial.id)).billing_state).toBe('charged');
    await preview(page, 'user-results-en.png');
    expect(
      await page.evaluate(() =>
        JSON.stringify({
          local: { ...localStorage },
          session: { ...sessionStorage },
        }),
      ),
    ).not.toContain('private-browser-prompt');
    await page.reload();
    await page
      .getByRole('article')
      .filter({ has: page.getByText(/\b4\s+images$/) })
      .getByRole('button', { name: 'View task' })
      .click();
    await expect(results.getByRole('status')).toContainText(/unavailable/);
    await expect(results.getByRole('link', { name: 'Download original' })).toHaveCount(0);
    await expect(results.getByRole('img', { name: /Generated image/ })).toHaveCount(0);
    await checkPrivacy();
  } finally {
    await user.close();
    await other.close();
  }
});

test('real close and restart restore known work, refund lost queue memory and never refund completed images', async ({
  browser,
}) => {
  const user = await context(browser);
  try {
    let page = await user.newPage();
    await page.goto(fixture().user_url + '/activities/picture-book');
    const completed = await submit(page, 'synchronous before restart', 1);
    await control(user, 'advance', { seconds: 5 });
    await waitTask(user, completed.id, 'succeeded');
    expect((await task(user, completed.id)).result_available).toBe(true);
    const held = await submit(page, 'hold private-browser-prompt', 1);
    await waitTask(user, held.id, 'running');
    const queued = await submit(page, 'success queued before restart', 1);
    await waitTask(user, queued.id, 'queued');
    const before = (await control(user, 'stats')) as { submissions: number };
    await page.close();
    expect((await task(user, held.id)).status).toBe('running');
    await control(user, 'restart');
    const lost = await waitTask(user, queued.id, 'cancelled');
    expect(lost.error_code).toBe('service_restarted');
    expect(lost.billing_state).toBe('refunded');
    expect(lost.refund).toEqual({ paper: '2', brush: '1' });
    const unavailable = await task(user, completed.id);
    expect(unavailable.result_available).toBe(false);
    expect(unavailable.actual_images).toBe(1);
    expect(unavailable.billing_state).toBe('charged');
    await control(user, 'release');
    await control(user, 'advance', { seconds: 90 });
    await waitTask(user, held.id, 'succeeded');
    expect(((await control(user, 'stats')) as { submissions: number }).submissions).toBe(
      before.submissions,
    );
    page = await user.newPage();
    await page.goto(fixture().user_url + '/activities/picture-book');
    await expect(page.getByRole('textbox', { name: /^Prompt/ })).toHaveValue('');
    await expect(page.getByText(/service restarted; queued tasks were refunded/i)).toHaveCount(0);
    const failed = await submit(page, 'fail private-browser-prompt', 2);
    await waitTask(user, failed.id, 'running');
    await control(user, 'advance', { seconds: 6 });
    const failure = await waitTask(user, failed.id, 'failed');
    expect(failure.billing_state).toBe('refunded');
    expect(failure.refund).toEqual({ paper: '4', brush: '2' });
    expect(failure.charge).toEqual({ paper: '0', brush: '0' });
    await expect(details(page).getByText('4 paper + 2 brushes', { exact: true })).toBeVisible();
    const wallet = (await (await api(user, base + '/wallet')).json()) as {
      sketch_paper: string;
    };
    expect(BigInt(wallet.sketch_paper)).toBeGreaterThan(0n);
    await expect(
      page
        .locator('.limited-facts dt')
        .filter({ hasText: /^Sketch paper$/ })
        .locator('xpath=following-sibling::dd[1]'),
    ).toHaveText(wallet.sketch_paper);
  } finally {
    await user.close();
  }
});

test('real administrator editor and narrow bilingual user pages preserve role and origin boundaries', async ({
  browser,
}) => {
  const admin = await context(browser, 0, 'en', true);
  try {
    const page = await admin.newPage();
    await page.goto(fixture().admin_url + '/limited-activities?activity=picture-book');
    await page.getByRole('tab', { name: 'Image generation service', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Image generation service' })).toBeVisible();
    await page.getByRole('tab', { name: 'Model catalog', exact: true }).click();
    const model = await (
      await api(admin, adminBase + '/models/' + fixture().model_id, 'GET', undefined, true)
    ).json();
    await page.getByLabel('Choose a model to configure').selectOption(model.id);
    const editor = page
      .getByRole('heading', { name: 'Model availability and pricing', exact: true })
      .locator('xpath=ancestor::section[1]');
    await expect(editor.getByText(modelName, { exact: true })).toBeVisible();
    await expect(editor.getByText(modelDescription, { exact: true })).toBeVisible();
    expect(await page.locator('svg[onload], img[src="x"]').count()).toBe(0);
    await expect(
      page.getByLabel(/Public display name|Public description|JSON|catalog_type_pointer/),
    ).toHaveCount(0);
    await editor.getByLabel('Sketch paper per image').fill('3');
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/models/' + model.id) &&
        response.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: 'Save model settings' }).click();
    const receipt = await saved;
    expect(receipt.status()).toBe(200);
    expect(Object.keys(receipt.request().postDataJSON()).sort()).toEqual([
      'enabled',
      'expected_revision',
      'price',
      'pricing',
    ]);
    await expect(editor.getByLabel('Sketch paper per image')).toBeEnabled();
    const current = await (
      await api(admin, adminBase + '/models/' + model.id, 'GET', undefined, true)
    ).json();
    expect(current.description).toBe(modelDescription);
    expect(current.display_name).toBe(modelName);
    expect(current.price).toEqual({ paper: '3', brush: '1' });
    expect(
      (
        await api(
          admin,
          adminBase + '/models/' + model.id,
          'PUT',
          {
            expected_revision: current.revision,
            enabled: true,
            price: current.price,
            parameters: [],
          },
          true,
        )
      ).status(),
    ).toBe(400);
    const upstream = await (
      await api(admin, adminBase + '/upstream', 'GET', undefined, true)
    ).json();
    expect(
      (
        await api(
          admin,
          adminBase + '/upstream',
          'PUT',
          {
            expected_revision: upstream.revision,
            base_url: upstream.base_url,
            secret: { mode: 'keep' },
            adapter: {},
          },
          true,
        )
      ).status(),
    ).toBe(400);
    expect(
      (
        await api(admin, adminBase + '/upstream/capability-profile', 'GET', undefined, true)
      ).status(),
    ).toBe(404);
    await preview(page, 'admin-settings-en.png');
    await withEnlargedView(page, 320, 'page', async () => {
      const modelPicker = page.getByLabel('Choose a model to configure');
      const label = modelPicker.locator('..').locator('.nb-wrapping-select__label');
      await expect(label).toContainText(current.upstream_model_id);
      await expect(label).toContainText(current.enabled ? 'Enabled' : 'Not enabled');
      await expectControlsInFrame(label, '.nb-field');
      await modelPicker.focus();
      await expect(modelPicker).toBeFocused();
      await expectControlsInFrame(
        page.getByRole('button', { name: 'Refresh model catalog' }),
        '.nb-panel',
      );
      await expectControlsInFrame(
        page.locator('.picturebook-catalog-list button:visible'),
        '.picturebook-catalog-list',
      );
    });
  } finally {
    await admin.close();
  }
  for (const index of [0, 2, 3]) {
    const user = await context(browser, index, 'zh');
    try {
      const page = await user.newPage(),
        checkPrivacy = privacy(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(fixture().user_url + '/activities/picture-book');
      await expect(page.getByRole('heading', { name: '创作图片' })).toBeVisible();
      await expect(page.getByText(modelDescription, { exact: true })).toBeVisible();
      await expect(page.locator('select option:checked').filter({ hasText: modelName })).toHaveText(
        modelName,
      );
      expect(await page.locator('svg[onload], img[src="x"]').count()).toBe(0);
      await page.getByRole('textbox', { name: /^提示词/ }).focus();
      await page.keyboard.type('keyboard-only prompt');
      await expect(page.getByRole('textbox', { name: /^提示词/ })).toHaveValue(
        'keyboard-only prompt',
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true);
      for (const method of ['GET', 'PUT']) {
        const result = await api(
          user,
          '/admin/api/limited-activities/picture-book/upstream',
          method,
          method === 'PUT' ? {} : undefined,
          true,
        );
        expect([401, 403]).toContain(result.status());
      }
      await checkPrivacy();
      if (index === 0) {
        await preview(page, 'user-form-zh-390.png');
        const exchange = page.getByRole('button', { name: '确认兑换', exact: true });
        await expectSingleLineActions(exchange);
        await withEnlargedView(page, 320, 'page', async () => {
          await expectSingleLineActions(exchange);
          const modelPicker = page.getByRole('combobox', { name: '图像模型' });
          const label = modelPicker.locator('..').locator('.nb-wrapping-select__label');
          await expect(label).toHaveText(modelName);
          await expectControlsInFrame(label, '.nb-field');
          await modelPicker.focus();
          await expect(modelPicker).toBeFocused();
          await expectWholeWords(page.locator('.picturebook-form summary'), '高级参数');
        });
      }
    } finally {
      await user.close();
    }
  }
});

test('the catalog keeps keyboard browsing separate from opening a model', async ({ browser }) => {
  const admin = await context(browser, 0, 'en', true);
  try {
    const page = await admin.newPage();
    await page.goto(fixture().admin_url + '/limited-activities?activity=picture-book');
    await page.getByRole('tab', { name: 'Model catalog', exact: true }).click();
    const picker = page.getByLabel('Choose a model to configure');
    const editor = page.getByRole('group', { name: 'Edit model', exact: true });
    await expect(picker.locator('option')).toHaveCount(6);
    const values = await picker
      .locator('option')
      .evaluateAll((items) => items.map((item) => (item as HTMLOptionElement).value));
    const browse = async (key: string, index: number) => {
      await page.keyboard.press(key);
      await expect(picker).toHaveValue(values[index]);
      // Selection used to move focus on the next frame, before another key could reach it.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await expect(picker).toBeFocused();
    };
    await picker.focus();
    await browse('ArrowDown', 1);
    await browse('ArrowDown', 2);
    await browse('End', 5);
    await browse('ArrowUp', 4);
    await page.keyboard.press('Enter');
    await expect(editor).toBeFocused();
    await expect(picker).toHaveValue(values[4]);
    await picker.focus();
    await picker.selectOption(values[1]);
    await expect(editor).toBeFocused();
    const paper = page.getByRole('textbox', { name: 'Sketch paper per image', exact: true });
    await paper.fill('187');
    await picker.focus();
    await page.keyboard.press('ArrowDown');
    const keep = page.getByRole('button', { name: 'Keep draft and switch' });
    await expect(keep).toBeVisible();
    await expect(picker).toHaveValue(values[1]);
    await page.getByRole('button', { name: 'Continue editing' }).click();
    await expect(editor).toBeFocused();
    await expect(paper).toHaveValue('187');
  } finally {
    await admin.close();
  }
});

test('real linked size editors preserve drafts and quote all four modes without consumption', async ({
  browser,
}) => {
  const admin = await context(browser, 0, 'en', true);
  const user = await context(browser);
  try {
    const page = await admin.newPage();
    const userPage = await user.newPage();
    const beforeStats = await control(user, 'stats');
    const beforeWallet = await (await api(user, base + '/wallet')).json();
    const beforeTasks = await (await api(user, base + '/tasks')).json();
    const writes: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET') writes.push(new URL(request.url()).pathname);
    });
    const models = (await (await api(admin, adminBase + '/models', 'GET', undefined, true)).json())
      .data as AdminModel[];
    expect(models).toHaveLength(5);
    const model = models.find((item) => item.id === fixture().model_id)!;
    const beforeIDs = models.map((item) => item.id).sort();
    await page.goto(fixture().admin_url + '/limited-activities?activity=picture-book');
    await page.getByRole('tab', { name: 'Model catalog', exact: true }).click();
    const editor = page
      .getByRole('heading', { name: 'Model availability and pricing', exact: true })
      .locator('xpath=ancestor::section[1]');
    for (const [index, model] of models.entries()) {
      const capability = model.size_capability!;
      const hasTier = capability.combinations?.some((row) => row.tier === 'standard') ?? false;
      await page.setViewportSize({
        width: index % 2 ? 390 : 1280,
        height: 900,
      });
      await page.getByLabel('Choose a model to configure').selectOption(model.id);
      await expect(editor.getByText(model.display_name, { exact: true })).toBeVisible();
      await expect(page.getByLabel(/JSON|catalog_type_pointer/)).toHaveCount(0);
      await editor.getByLabel('Sketch paper per image').fill('2');
      await editor.getByLabel('Brushes per image', { exact: true }).fill('1');
      await setControlChecked(editor.getByLabel('Make this model available'), true);
      if (!(await editor.getByRole('button', { name: 'Add tier price', exact: true }).isVisible()))
        await clickDisclosure(editor.getByText('Optional size prices', { exact: true }));
      if (hasTier) {
        await page.getByRole('button', { name: 'Add tier price', exact: true }).click();
        await editor.getByLabel('Tier sketch paper 1').fill('4');
        await editor.getByLabel('Tier brushes 1').fill('2');
      } else
        await expect(
          page.getByRole('button', { name: 'Add tier price', exact: true }),
        ).toBeDisabled();
      await page.getByRole('button', { name: 'Add size price', exact: true }).click();
      await editor.getByLabel('Price width 1').fill('1024');
      await editor.getByLabel('Price height 1').fill('768');
      await editor.getByLabel('Size sketch paper 1').fill('7');
      await editor.getByLabel('Size brushes 1').fill('3');
      await clickDisclosure(
        editor.getByText('Try parameters and prices (no charge)', { exact: true }),
      );
      if (capability.mode === 'resolution_ratio_grid') {
        await expect(editor.getByLabel('Aspect ratio', { exact: true })).toHaveValue('4:3');
        await expect(
          editor.getByLabel('Resolution', { exact: true }).locator('option'),
        ).toHaveCount(1);
      }
      await page.getByRole('textbox', { name: /^Prompt/ }).fill('Synthetic no-charge preview');
      await editor.getByLabel('Image count').fill('2');
      await chooseLinkedSize(editor, capability.mode);
      const checked = page.waitForResponse(
        (response) => new URL(response.url()).pathname === adminBase + '/models/check',
      );
      await page.getByRole('button', { name: 'Check draft', exact: true }).click();
      const checkResponse = await checked;
      expect(checkResponse.status()).toBe(200);
      const check = await checkResponse.json();
      expect(check.valid, JSON.stringify(check.issues)).toBe(true);
      const price =
        capability.mode !== 'ratio_resolution'
          ? { paper: '14', brush: '6' }
          : hasTier
            ? { paper: '8', brush: '4' }
            : { paper: '4', brush: '2' };
      expect(check.quote.total).toEqual(price);
      expect(check.quote.basis).toBe(
        capability.mode !== 'ratio_resolution' ? 'size' : hasTier ? 'tier' : 'default',
      );
      if (
        capability.mode === 'ratio_size_map' ||
        (capability.mode === 'ratio_resolution' && !hasTier)
      )
        expect(check.effective_parameters).not.toHaveProperty('resolution');
      else if (hasTier) expect(check.effective_parameters.resolution).toBe('standard');
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === adminBase + '/models/' + model.id &&
          response.request().method() === 'PUT',
      );
      const reread = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === adminBase + '/models/' + model.id &&
          response.request().method() === 'GET',
      );
      await page.getByRole('button', { name: 'Save model settings', exact: true }).click();
      const receipt = await saved;
      expect(receipt.status()).toBe(200);
      expect(Object.keys(receipt.request().postDataJSON()).sort()).toEqual([
        'enabled',
        'expected_revision',
        'price',
        'pricing',
      ]);
      const accepted = await (await reread).json();
      expect(accepted.size_capability).toEqual(capability);
      expect(accepted.capability_readiness).toBe('ready');
      expect(accepted.capability_issues).toEqual([]);
      expect(accepted.parameter_capabilities).toEqual(model.parameter_capabilities);
      if (model.configured) expect(accepted.capability_revision).toBe(model.capability_revision);
      expect(accepted.display_name).toBe(model.display_name);
      expect(accepted.description).toBe(model.description);
      await expect(
        page.getByRole('button', { name: 'Save model settings', exact: true }),
      ).toBeEnabled();
      await userPage.setViewportSize({
        width: index % 2 ? 1280 : 390,
        height: 844,
      });
      await userPage.goto(fixture().user_url + '/activities/picture-book');
      await userPage.getByRole('combobox', { name: /^Image model/ }).selectOption(model.id);
      await userPage.getByRole('textbox', { name: /^Prompt/ }).fill('Synthetic no-charge preview');
      await userPage.getByLabel('Image count').fill('2');
      await chooseLinkedSize(userPage, capability.mode);
      await expect(
        userPage.getByText(`${price.paper} paper + ${price.brush} brushes`, {
          exact: true,
        }),
      ).toBeVisible();
      const quote = await api(user, base + '/quote', 'POST', {
        model_id: model.id,
        expected_model_revision: accepted.revision,
        expected_pricing_revision: accepted.pricing_revision,
        ...check.effective_parameters,
      });
      expect(quote.status()).toBe(200);
      expect((await quote.json()).total).toEqual(price);
      expect(
        await userPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByLabel('Choose a model to configure').selectOption(model.id);
    await expect(editor.getByText(model.display_name, { exact: true })).toBeVisible();
    await editor.getByLabel('Sketch paper per image').fill('6');
    await page.locator('a[href="/"]').first().click();
    await expect(page.getByRole('button', { name: 'Save and leave' })).toBeVisible();
    await page.getByRole('button', { name: 'Continue editing' }).click();
    await expect(editor.getByLabel('Sketch paper per image')).toHaveValue('6');
    await page.locator('a[href="/"]').first().click();
    await page.getByRole('button', { name: 'Save and leave' }).click();
    await expect(page).toHaveURL(fixture().admin_url + '/');
    const savedModel = await (
      await api(admin, adminBase + '/models/' + model.id, 'GET', undefined, true)
    ).json();
    expect(savedModel.price).toEqual({ paper: '6', brush: '1' });
    expect(savedModel.display_name).toBe(modelName);
    expect(savedModel.description).toBe(modelDescription);
    const second = await (
      await api(
        admin,
        adminBase + '/models/' + models.find((item) => item.id !== model.id)!.id,
        'GET',
        undefined,
        true,
      )
    ).json();
    const changes = [savedModel, second].map((item) => ({
      id: item.id,
      input: {
        expected_revision: item.revision,
        enabled: true,
        price: { paper: '8', brush: '1' },
        pricing: { ...item.pricing, default: { paper: '8', brush: '1' } },
      },
    }));
    const rejected = await api(
      admin,
      adminBase + '/models/batch',
      'POST',
      {
        models: [
          changes[0],
          {
            ...changes[1],
            input: { ...changes[1].input, expected_revision: '999999' },
          },
        ],
      },
      true,
    );
    expect(rejected.status()).toBe(200);
    const rejection = await rejected.json();
    expect(rejection.applied).toBe(false);
    expect(rejection.receipts).toEqual([]);
    for (const unchanged of [savedModel, second]) {
      const current = await (
        await api(admin, adminBase + '/models/' + unchanged.id, 'GET', undefined, true)
      ).json();
      expect(current.revision).toBe(unchanged.revision);
      expect(current.pricing).toEqual(unchanged.pricing);
    }
    const batch = await api(admin, adminBase + '/models/batch', 'POST', { models: changes }, true);
    expect(batch.status()).toBe(200);
    const batchReceipt = await batch.json();
    expect(batchReceipt.applied).toBe(true);
    expect(batchReceipt.receipts).toHaveLength(2);
    for (const change of changes) {
      const current = await (
        await api(admin, adminBase + '/models/' + change.id, 'GET', undefined, true)
      ).json();
      expect(current.pricing).toEqual(change.input.pricing);
    }
    const afterModels = (
      await (await api(admin, adminBase + '/models', 'GET', undefined, true)).json()
    ).data as AdminModel[];
    expect(afterModels.map((item) => item.id).sort()).toEqual(beforeIDs);
    expect(await control(user, 'stats')).toEqual(beforeStats);
    expect(await (await api(user, base + '/wallet')).json()).toEqual(beforeWallet);
    expect(await (await api(user, base + '/tasks')).json()).toEqual(beforeTasks);
    expect(writes.filter((path) => /\/quote|\/tasks/.test(path))).toEqual([]);
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain(
      'private-browser-prompt',
    );
  } finally {
    await admin.close();
    await user.close();
  }
});

test('two administrator tabs keep unrelated drafts when a model changes before the batch save', async ({
  browser,
}) => {
  const admin = await context(browser, 0, 'en', true);
  const user = await context(browser);
  try {
    const beforeStats = await control(user, 'stats');
    const beforeWallet = await (await api(user, base + '/wallet')).json();
    const beforeTasks = await (await api(user, base + '/tasks')).json();
    const models = (await (await api(admin, adminBase + '/models', 'GET', undefined, true)).json())
      .data as AdminModel[];
    const first = models.find((item) => item.id === fixture().model_id)!;
    const [second, third] = models.filter((item) => item.id !== first.id);
    const read = async (model: AdminModel) =>
      (await (
        await api(admin, adminBase + '/models/' + model.id, 'GET', undefined, true)
      ).json()) as AdminModel;
    const open = async (width: number) => {
      const tab = await admin.newPage();
      await tab.setViewportSize({ width, height: 844 });
      await tab.goto(fixture().admin_url + '/limited-activities?activity=picture-book');
      await tab.getByRole('tab', { name: 'Model catalog', exact: true }).click();
      const name = tab.getByLabel('Choose a model to configure');
      const paper = tab.getByRole('textbox', { name: 'Sketch paper per image', exact: true });
      const edit = async (model: AdminModel, price: string, keep = false) => {
        await name.selectOption(model.id);
        if (keep) await tab.getByRole('button', { name: 'Keep draft and switch' }).click();
        await expect(name).toHaveValue(model.id);
        await paper.fill(price);
        await tab.getByRole('textbox', { name: 'Brushes per image', exact: true }).fill('1');
      };
      const saveOne = async (model: AdminModel, price: string) => {
        await edit(model, price);
        const written = tab.waitForResponse(
          (r) => r.url().endsWith('/models/' + model.id) && r.request().method() === 'PUT',
        );
        await tab.getByRole('button', { name: 'Save model settings', exact: true }).click();
        expect((await written).status()).toBe(200);
        await expect(paper).toBeEditable();
        expect((await read(model)).price.paper).toBe(price);
      };
      return { tab, paper, edit, saveOne };
    };
    const a = await open(390),
      b = await open(1280);
    const batchPosts: string[][] = [];
    a.tab.on('request', (request) => {
      if (request.url().endsWith('/models/batch') && request.method() === 'POST')
        batchPosts.push(request.postDataJSON().models.map((row: { id: string }) => row.id));
    });
    const select = async (model: AdminModel) =>
      a.tab.getByRole('checkbox', { name: model.upstream_model_id, exact: true }).check();
    await select(first);
    await select(second!);
    await a.edit(first, '11');
    await a.edit(second!, '22', true);
    const save = a.tab.getByRole('button', { name: 'Save selected models', exact: true });
    await expect(save).toBeEnabled();
    expect(batchPosts).toHaveLength(0);
    await b.saveOne(first, '77');
    await save.click();
    const discard = a.tab.getByRole('button', { name: 'Discard this draft and reload' });
    await expect(discard).toBeVisible();
    await noHorizontalOverflow(a.tab);
    expect((await read(first)).price.paper).toBe('77');
    expect((await read(second!)).revision).toBe(second!.revision);
    await expect(a.paper).toHaveValue('22');
    await discard.click();
    await expect(save).toBeEnabled();
    await expect(discard).toHaveCount(0);
    await expect(a.paper).toHaveValue('22');
    await b.saveOne(third!, '33');
    await save.click();
    await expect(a.tab.getByText('Saved 2 models together.')).toBeVisible();
    await expect(a.paper).toBeEditable();
    expect(batchPosts).toEqual([
      [first.id, second!.id],
      [first.id, second!.id],
    ]);
    for (const [model, price] of [
      [first, '77'],
      [second!, '22'],
      [third!, '33'],
    ] as const)
      expect((await read(model)).price.paper).toBe(price);
    expect(await control(user, 'stats')).toEqual(beforeStats);
    expect(await (await api(user, base + '/wallet')).json()).toEqual(beforeWallet);
    expect(await (await api(user, base + '/tasks')).json()).toEqual(beforeTasks);
  } finally {
    await admin.close();
    await user.close();
  }
});

test('real endpoint adaptation hides saved values and blocks stale browser writes', async ({
  browser,
}) => {
  const owner = await context(browser);
  const other = await context(browser, 1);
  try {
    const created = await api(owner, '/api/endpoints', 'POST', {
      source: 'custom',
      connector_type: 'openai-compatible',
      base_url: 'https://adaptation.example/v1',
      note: 'Browser adaptation',
      enabled: true,
    });
    expect(created.status()).toBe(201);
    const endpoint = await created.json();
    const path = '/api/endpoints/' + endpoint.id + '/request-adaptation';
    const page = await owner.newPage();
    await page.goto(fixture().user_url + '/endpoints/' + endpoint.id);
    await clickDisclosure(page.getByText('Request rewriting (advanced)', { exact: true }));
    const fixed = page.getByRole('group', {
      name: 'Headers added to requests',
      exact: true,
    });
    await fixed.getByRole('button', { name: 'Add field' }).click();
    await fixed.getByLabel('Header or path').fill('X-Synthetic-Header');
    await fixed.getByLabel('Value', { exact: true }).fill('synthetic-private-header');
    const protection = fixed.getByRole('combobox', {
      name: 'Response protection: X-Synthetic-Header',
      exact: true,
    });
    await protection.selectOption('whole');
    const forced = page.getByRole('group', {
      name: 'Fixed parameters (always override)',
      exact: true,
    });
    await forced.getByRole('button', { name: 'Add field' }).click();
    await forced.getByLabel('Header or path').fill('/reasoning_effort');
    await forced.getByLabel('Value', { exact: true }).fill('"medium"');
    await page
      .getByRole('group', { name: 'Allowed client headers', exact: true })
      .getByRole('textbox')
      .fill('X-Client-Tag');
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === path && response.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: 'Save request rewriting' }).click();
    const receipt = await saved;
    expect(receipt.status()).toBe(200);
    expect(await receipt.text()).not.toContain('synthetic-private-header');
    await expect(fixed.getByText('Saved value is hidden')).toBeVisible();
    await page.reload();
    await clickDisclosure(page.getByText('Request rewriting (advanced)', { exact: true }));
    await expect(fixed.getByText('Saved value is hidden')).toBeVisible();
    await expect(protection).toHaveValue('whole');
    await fixed.getByRole('combobox', { name: 'Edit', exact: true }).selectOption('replace');
    await expect(fixed.getByLabel('Value', { exact: true })).toHaveValue('');
    await fixed.getByLabel('Value', { exact: true }).fill('synthetic-replacement');
    const currentResponse = await api(owner, path);
    expect(currentResponse.status()).toBe(200);
    const current = await currentResponse.json();
    expect(current.forward_headers.values).toEqual(['X-Client-Tag']);
    expect(current.fixed_headers.values['X-Synthetic-Header'].sensitive_paths).toEqual(['']);
    expect(JSON.stringify(current)).not.toContain('synthetic-private-header');
    expect((await api(other, path)).status()).toBe(404);
    const concurrent = await api(owner, path, 'PUT', {
      expected_revision: current.revision,
      body_forced: {
        mode: 'replace',
        values: { '/reasoning_effort': { action: 'replace', value: 'low' } },
      },
    });
    expect(concurrent.status()).toBe(200);
    const stale = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === path && response.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: 'Save request rewriting' }).click();
    expect((await stale).status()).toBe(409);
    await expect(page.getByRole('button', { name: 'Save request rewriting' })).toBeDisabled();
    await page.getByRole('button', { name: 'Refresh configuration', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save request rewriting' })).toBeEnabled();
    await expect(fixed.getByText('Saved value is hidden')).toBeVisible();
    expect(
      await page.evaluate(() =>
        JSON.stringify({
          local: { ...localStorage },
          session: { ...sessionStorage },
        }),
      ),
    ).not.toContain('synthetic-');
  } finally {
    await owner.close();
    await other.close();
  }
});

test('exchange checks the displayed price and recovers the same receipt across price changes', async ({
  browser,
}) => {
  const user = await context(browser, 1);
  const admin = await context(browser, 0, 'en', true);
  const readWallet = async () => {
    const response = await api(user, base + '/wallet');
    expect(response.status()).toBe(200);
    return (await response.json()) as ActivityWallet;
  };
  const readConfig = async () => {
    const response = await api(admin, adminBase, 'GET', undefined, true);
    expect(response.status()).toBe(200);
    return (await response.json()) as PictureBookDetail;
  };
  const price = async (paper_price: string) => {
    const { revision, visible, paused, starts_at, ends_at, module_config } = await readConfig();
    const { brush_price, brush_cap } = module_config;
    const response = await api(
      admin,
      adminBase,
      'PUT',
      {
        expected_revision: revision,
        visible,
        paused,
        starts_at,
        ends_at,
        module_config: { paper_price, brush_price, brush_cap },
      },
      true,
    );
    expect(response.status()).toBe(200);
  };
  const original = (await readConfig()).module_config.paper_price;
  try {
    expect(original).toBe('1000');
    const wallet = await readWallet();
    const page = await user.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(fixture().user_url + '/activities/picture-book');
    const panel = page.locator('.limited-exchange-card');
    const confirm = panel.getByRole('button', { name: 'Confirm exchange' });
    const quantity = panel.getByRole('textbox', { name: /^Quantity/ });
    await quantity.fill('2');
    await expect(panel.locator('output')).toHaveText('2,000');
    await price('2750.5');
    const exchangePath = base + '/exchange';
    const conflict = page.waitForResponse(fixture().user_url + exchangePath);
    await confirm.click();
    expect((await conflict).status()).toBe(409);
    await expect(panel.getByText(/No credits were charged/)).toBeVisible();
    await expect(quantity).toHaveValue('2');
    await expect(panel.locator('output')).toHaveText('5,501');
    expect(await readWallet()).toEqual(wallet);

    // Lose only the response. Change the offer again before the user sees the result.
    await page.route(
      '**' + exchangePath,
      async (route) => {
        const saved = await route.fetch();
        expect(saved.status()).toBe(200);
        await price(original);
        await route.abort('failed');
      },
      { times: 1 },
    );
    await confirm.click();
    const retry = panel.getByRole('button', { name: 'Retry the same exchange' });
    await expect(retry).toBeEnabled();
    await expect(quantity).toBeDisabled();
    await expect(panel.locator('output')).toHaveText('5,501');
    const paid = {
      ...wallet,
      general: String(BigInt(wallet.general) - 5501n),
      sketch_paper: String(BigInt(wallet.sketch_paper) + 2n),
    };
    expect(await readWallet()).toEqual(paid);
    await retry.click();
    await expect(panel.getByText(/Exchanged 2 .*General credits charged 5,501/)).toBeVisible();
    await expect(panel.locator('output')).toHaveText('2,000');
    expect(await readWallet()).toEqual(paid);
  } finally {
    if ((await readConfig()).module_config.paper_price !== original) await price(original);
    await admin.close();
    await user.close();
  }
});

test('a history filter cannot mix a later purchase with the first wallet', async ({ browser }) => {
  const oldPage = await context(browser);
  const buyer = await context(browser, 1);
  try {
    const result = await api(buyer, base + '/exchange', 'POST', {
      asset: 'sketch_paper',
      quantity: '7',
      expected_unit_price: '1000',
    });
    expect(result.status()).toBe(200);
    const wallet = (await result.json()).wallet as ActivityWallet;
    const page = await oldPage.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(fixture().user_url + '/credits');
    const direction = page.getByRole('combobox', { name: 'Money in / out' });
    const table = page.locator('.credit-history__table');
    await expect(table).toBeVisible();
    await expect(table).not.toContainText('7,000');
    await oldPage.addCookies(await buyer.cookies(fixture().user_url + base));
    const filtered = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/credits/history',
    );
    await direction.selectOption('expense');
    expect((await filtered).status()).toBe(409);
    await expect(page.getByRole('heading', { name: 'Your account changed' })).toBeVisible();
    await expect(table).toHaveCount(0);
    await page.getByRole('button', { name: 'Reload page' }).click();
    await expect(table).toContainText('7,000');
    await expect(
      page.locator('.credit-history__overview').getByText(wallet.sketch_paper, { exact: true }),
    ).toBeVisible();
  } finally {
    await buyer.close();
    await oldPage.close();
  }
});
