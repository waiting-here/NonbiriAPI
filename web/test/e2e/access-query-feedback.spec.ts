import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expectControlsInFrame, expectWholeWords, withEnlargedView } from '../controls';
import { expect, test, type Page } from './test';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import { mockPublicConfig, mockRoleSession } from './support';

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function picture(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.NONBIRI_VISUAL_DIR) {
    await mkdir(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
    await page.screenshot({
      path: join(process.env.NONBIRI_VISUAL_DIR, name + '.png'),
      fullPage: true,
    });
  }
}

for (const variant of [
  { role: 'admin', station: 'admin', width: 1440, theme: 'light' },
  { role: 'level6', station: 'user', width: 390, theme: 'dark' },
] as const) {
  test(`access summary and event queries show separate progress and recover for ${variant.role}`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: variant.width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((theme) => {
      localStorage.setItem('nb.lang', 'en');
      localStorage.setItem('nb.theme', theme);
    }, variant.theme);
    await mockPublicConfig(page, variant.station);
    await mockRoleSession(page, variant.station, variant.role);
    await page.clock.install();
    const summaryGate = deferred(),
      eventsGate = deferred(),
      retryGate = deferred();
    let summaryReads = 0,
      eventReads = 0;
    const summary = {
      authenticated_events: 1,
      anonymous_events: 0,
      model_list_events: 1,
      generation_requests: 2,
      model_generation_ratio: 0.5,
      coverage: { capture_started_at: 1799913600, dropped: 0, last_gap_at: null },
      paths: [],
    };
    const origin = variant.station === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
    const api =
      variant.station === 'admin' ? '/admin/api/abuse-audit/' : '/api/steward/abuse-audit/';
    await page.route(origin + api + 'access-summary?**', async (route) => {
      summaryReads++;
      if (summaryReads === 2) {
        await summaryGate.promise;
        await route.fulfill({
          status: 503,
          json: { error: { code: 'service_unavailable', message: 'Access summary timed out' } },
        });
        return;
      }
      if (summaryReads === 3) await retryGate.promise;
      await route.fulfill({ json: summary });
    });
    await page.route(origin + api + 'access-events?**', async (route) => {
      eventReads++;
      if (eventReads === 2) await eventsGate.promise;
      const filtered = new URL(route.request().url()).searchParams.has('path_kind');
      await route.fulfill({
        json: {
          data: filtered
            ? []
            : [
                {
                  id: 'aev_AAAAAAAAAAAAAAAAAAAAAA',
                  user_id: '6',
                  caller_key_generation: '3',
                  path_kind: 'models',
                  method: 'GET',
                  http_status: 200,
                  response_kind: 'api_json',
                  source: { effective_ip: '192.0.2.72', ip_quality: 'direct_peer' },
                  occurred_at: 1799999999,
                },
              ],
          page: '1',
          page_size: 20,
          total_items: filtered ? '0' : '1',
          total_pages: '1',
          watermark: '1',
          changed: false,
          from: 1799913600,
          to: 1800000000,
        },
      });
    });
    try {
      const path = variant.station === 'admin' ? '/abuse-audit?' : '/steward?tab=risk&';
      await page.goto(
        origin +
          path +
          'audit_tab=access&audit_access_from=1799913600&audit_access_to=1800000000&audit_access_watermark=1&audit_access_total=1',
      );
      const audit = page.locator('.audit-page');
      const row = audit.getByText('GET /v1/models · 200 · api_json', { exact: true });
      await expect(row).toBeVisible();
      await expect(audit.getByText('No capture gaps recorded', { exact: true })).toBeVisible();
      // Reconnecting refreshes the same authorized selection while retaining
      // its results. Changing filters instead mounts an initial LoadingState.
      await page.context().setOffline(true);
      await page.context().setOffline(false);
      const feedback = audit.locator('.nb-query-feedback');
      await expect(feedback).toHaveCount(2);
      await expect(feedback.first()).toContainText('Updating results');
      await page.clock.fastForward(8_100);
      await expect(feedback.first()).toContainText('still running');
      await expect(feedback.last()).toContainText('still running');
      await expect(feedback.first().locator('.nb-query-feedback__indicator')).toHaveCSS(
        'animation-name',
        'none',
      );
      await picture(page, `access-${variant.role}-pending`);
      summaryGate.release();
      await expect(audit.getByRole('alert')).toBeVisible();
      await expect(row).toBeVisible();
      await expect(feedback).toHaveCount(1);
      eventsGate.release();
      await expect(feedback).toHaveCount(0);
      await picture(page, `access-${variant.role}-summary-failed`);
      await audit.getByRole('button', { name: 'Retry', exact: true }).click();
      await expect(audit.getByRole('alert')).toHaveCount(0);
      await expect(feedback).toHaveCount(1);
      await expect(feedback).toContainText('Updating results');
      retryGate.release();
      await expect(feedback).toHaveCount(0);
      await expect(audit.getByRole('alert')).toHaveCount(0);
      await expect(row).toBeVisible();
      await picture(page, `access-${variant.role}-recovered`);
      const pathKind = audit.getByRole('combobox', { name: 'Path category', exact: true });
      await pathKind.selectOption('v1_billing_subscription');
      const value = 'GET /v1/dashboard/billing/subscription';
      const label = audit.locator('.nb-wrapping-select__label').filter({ hasText: value });
      await expect(label).toBeVisible();
      await withEnlargedView(page, 320, 'page', async () => {
        await pathKind.focus();
        await expect(pathKind).toBeFocused();
        await expect(pathKind).toHaveValue('v1_billing_subscription');
        await expect(label).toHaveText(value);
        expect(
          await label.evaluate(
            (node) =>
              node.scrollWidth <= node.clientWidth + 1 &&
              node.scrollHeight <= node.clientHeight + 1,
          ),
        ).toBe(true);
        await expectControlsInFrame(pathKind, '.card');
      });
      await pathKind.press('Home');
      await expect(pathKind).toHaveValue('');
      expect(summaryReads).toBe(3);
      expect(eventReads).toBe(2);

      const user = audit.getByLabel('User ID', { exact: true });
      const generation = audit.getByLabel('CallerKey generation', { exact: true });
      const status = audit.getByLabel('HTTP status class', { exact: true });
      const search = audit.getByRole('button', { name: 'Search', exact: true });
      await user.fill('6');
      await generation.fill('3');
      await pathKind.selectOption('v1_billing_subscription');
      await status.selectOption('5');
      const query = page.waitForRequest((req) => {
        const url = new URL(req.url());
        return (
          url.pathname.endsWith('/access-events') &&
          url.searchParams.get('path_kind') === 'v1_billing_subscription'
        );
      });
      await search.click();
      const filters = new URL((await query).url()).searchParams;
      expect(Object.fromEntries(filters)).toMatchObject({
        user_id: '6',
        key_generation: '3',
        path_kind: 'v1_billing_subscription',
        status_class: '5',
      });
      await expect(page).toHaveURL(/audit_access_total=0/);
      await expect(row).toHaveCount(0);
      await audit.getByRole('button', { name: 'Reset', exact: true }).click();
      await expect(page).not.toHaveURL(/audit_access_path=/);
      await expect(page).toHaveURL(/audit_access_total=1/);
      await expect(row).toBeVisible();
      await expect(pathKind).toHaveValue('');
      await expect(generation).toBeDisabled();
      await page.goBack();
      await expect(page).toHaveURL(/audit_access_total=0/);
      await expect(row).toHaveCount(0);
      await expect(user).toHaveValue('6');
      await expect(generation).toHaveValue('3');
      await expect(status).toHaveValue('5');
      await expect(pathKind).toHaveValue('v1_billing_subscription');
      await expect(label).toHaveText(value);
      await page.goForward();
      await expect(row).toBeVisible();
      await expect(user).toHaveValue('');
      await expect(generation).toBeDisabled();
      await expect(status).toHaveValue('');
      await expect(pathKind).toHaveValue('');
      await user.fill('invalid');
      await search.click();
      const error = audit.getByText(/Enter a valid account ID/);
      await expect(error).toBeVisible();
      await page.goBack();
      await expect(user).toHaveValue('6');
      await expect(error).toHaveCount(0);

      // The list fixes its own result window with replaceState. Back can arrive
      // after the reset is pushed but before React has rendered the new filters.
      await page.goto(
        origin +
          path +
          'audit_tab=access&audit_access_path=v1_billing_subscription&audit_access_status=5&audit_access_user=6&audit_access_key=3&audit_lookback_hours=168',
      );
      await expect(page).toHaveURL(/audit_access_total=0/);
      const reset = audit.getByRole('button', { name: 'Reset', exact: true });
      const filteredAddress = page.url();
      await reset.evaluate(
        (button: HTMLButtonElement) =>
          new Promise<void>((resolve) => {
            const push = history.pushState;
            history.pushState = function (...args) {
              history.pushState = push;
              push.apply(this, args);
              history.back();
            };
            addEventListener('popstate', () => resolve(), { once: true });
            button.click();
          }),
      );
      await expect(page).toHaveURL(filteredAddress);
      await expect(user).toHaveValue('6');
      await expect(pathKind).toHaveValue('v1_billing_subscription');
      await reset.click();
      await expect(page).toHaveURL(/audit_access_total=1/);
      await expect(row).toBeVisible();
      await expect(user).toHaveValue('');
      await expect(generation).toHaveValue('');
      await expect(generation).toBeDisabled();
      await expect(status).toHaveValue('');
      await expect(pathKind).toHaveValue('');
      expect(errors).toEqual([]);
    } finally {
      summaryGate.release();
      eventsGate.release();
      retryGate.release();
    }
  });
}

test('loads public site configuration while the home page module is still downloading', async ({
  page,
}) => {
  await mockPublicConfig(page, 'user');
  const download = deferred();
  const chunk = page.waitForRequest((request) =>
    /\/assets\/HomePage-[^/]+\.js$/.test(new URL(request.url()).pathname),
  );
  await page.route('**/assets/HomePage-*.js', async (route) => {
    await download.promise;
    await route.continue();
  });
  const config = page.waitForResponse(
    (response) => response.url() === USER_ORIGIN + '/api/config?view=site',
  );
  try {
    await page.goto(USER_ORIGIN + '/', { waitUntil: 'commit' });
    await chunk;
    expect((await config).ok()).toBe(true);
  } finally {
    download.release();
  }
});

test('a delayed legal section opens at its link and the mobile directory stays within reach', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'anonymous');
  await mockPublicConfig(page, 'user', {
    legal_privacy_override_en:
      ['Account', 'Requests', 'Retention', 'Contact']
        .map((name) => '## ' + name + '\n\n' + 'Example paragraph.\n\n'.repeat(24))
        .join('\n\n') +
      '| Data | Duration |\n| --- | --- |\n| Logs | 30 days |\n\n' +
      '| Item | Source | Use | Duration |\n| --- | --- | --- | --- |\n| A | B | C | D |',
  });
  const delayed = deferred();
  await page.route(USER_ORIGIN + '/api/config', async (route) => {
    await delayed.promise;
    await route.fallback();
  });
  try {
    await page.goto(USER_ORIGIN + '/privacy#privacy-section-3');
    await expect(page.getByRole('heading', { name: 'Privacy policy' })).toBeVisible();
    await expect(page.locator('.legal-layout__body')).toHaveCount(0);
    delayed.release();
    const retention = page.locator('#privacy-section-3');
    const requests = page.locator('#privacy-section-2');
    const directory = page.locator('.legal-toc--mobile');
    await expect(retention).toBeInViewport();
    const tables = page.locator('.legal-markdown .nb-markdown__table');
    expect(await tables.first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const wide = tables.last();
    expect(
      await wide.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
        const end = el.querySelector('th:last-child')!.getBoundingClientRect().right;
        const reachedEnd = el.scrollLeft > 0 && end <= el.getBoundingClientRect().right + 1;
        el.scrollLeft = 0;
        return reachedEnd && el.scrollLeft === 0;
      }),
    ).toBe(true);
    await expect(directory.locator('summary')).toBeInViewport();
    await directory.locator('summary').press('Enter');
    await directory.getByRole('link', { name: 'Requests' }).press('Enter');
    await expect(directory.locator('details')).not.toHaveAttribute('open', '');
    await expect(requests).toBeFocused();
    await expect(requests).toBeInViewport();
    expect(await requests.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(
      await directory.evaluate((el) => el.getBoundingClientRect().bottom),
    );
    await page.goBack();
    await expect(retention).toBeInViewport();

    // A second history traversal can restore the scroll position while
    // leaving keyboard focus on the section we just left.
    await page.evaluate(() => window.scrollBy(0, 300));
    const before = await retention.evaluate((el) => el.getBoundingClientRect().top);
    await directory.locator('summary').click();
    await directory.getByRole('link', { name: 'Contact' }).click();
    await expect(page.locator('#privacy-section-4')).toBeFocused();
    await page.goBack();
    await expect(retention).toBeFocused();
    await expect
      .poll(() => retention.evaluate((el) => el.getBoundingClientRect().top))
      .toBeCloseTo(before, 0);
    await page.reload();
    await expect(retention).toBeInViewport();
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await page.setViewportSize({ width: 568, height: 235 });
    await directory.locator('summary').press('Enter');
    const contactLink = directory.getByRole('link', { name: 'Contact' });
    await contactLink.focus();
    await expect(contactLink).toBeInViewport({ ratio: 0.99 });
    await expect(directory.locator('summary')).toBeInViewport({ ratio: 0.99 });
    await contactLink.press('Enter');
    const contact = page.locator('#privacy-section-4');
    await expect(contact).toBeFocused();
    await expect(contact).toBeInViewport({ ratio: 0.99 });
    expect(await contact.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(
      await directory.evaluate((el) => el.getBoundingClientRect().bottom),
    );

    await withEnlargedView(page, 320, 'page', async () => {
      const toggle = directory.locator('summary');
      await expectWholeWords(toggle);
      await page.setViewportSize({ width: 568, height: 320 });
      await toggle.press('Enter');
      await contactLink.focus();
      await expect(contactLink).toBeInViewport({ ratio: 0.99 });
      await expect(toggle).toBeInViewport({ ratio: 0.99 });
      await directory.getByRole('link', { name: 'Requests' }).press('Enter');
      await expect(requests).toBeFocused();
      await expect(requests).toBeInViewport({ ratio: 0.99 });
      await page.goBack();
      await expect(contact).toBeFocused();
      await expect(contact).toBeInViewport({ ratio: 0.99 });
      await page.goForward();
      await expect(requests).toBeFocused();
      await expect(requests).toBeInViewport({ ratio: 0.99 });
    });
  } finally {
    delayed.release();
  }
});

test('returning to the same legal section keeps separate reading positions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'en');
    Reflect.deleteProperty(Crypto.prototype, 'randomUUID');
  });
  await mockRoleSession(page, 'user', 'anonymous');
  await mockPublicConfig(page, 'user', {
    legal_terms_override_en: ['Accounts', 'Requests', 'Retention']
      .map((name) => '## ' + name + '\n\n' + 'A short example.\n\n'.repeat(24))
      .join('\n\n'),
  });
  await page.goto(USER_ORIGIN + '/terms#terms-section-2');
  const menu = page.locator('.legal-toc--mobile');
  const second = page.locator('#terms-section-2');
  const top = () => second.evaluate((el) => el.getBoundingClientRect().top);
  const visit = async (name: string, number: number) => {
    await menu.locator('summary').click();
    await menu.getByRole('link', { name, exact: true }).click();
    await expect(page.locator('#terms-section-' + number)).toBeFocused();
  };
  await expect(second).toBeInViewport();
  await page.evaluate(() => {
    history.replaceState({ ...history.state, marker: 'kept' }, '');
    window.scrollBy(0, 230);
  });
  const firstPosition = await top();
  const toggle = menu.locator('summary');
  await toggle.click();
  await expect(menu.getByRole('link', { name: 'Accounts' })).toBeVisible();
  await toggle.click();
  await expect(menu.locator('details')).not.toHaveAttribute('open', '');
  await expect.poll(top).toBeCloseTo(firstPosition, 0);
  await visit('Accounts', 1);
  await visit('Requests', 2);
  await page.evaluate(() => window.scrollBy(0, 420));
  const laterPosition = await top();
  expect(firstPosition - laterPosition).toBeGreaterThan(150);
  await visit('Retention', 3);
  await page.goBack();
  await expect(second).toBeFocused();
  await expect.poll(top).toBeCloseTo(laterPosition, 0);
  await page.goBack();
  await expect(page.locator('#terms-section-1')).toBeFocused();
  await page.goBack();
  await expect(second).toBeFocused();
  await expect.poll(top).toBeCloseTo(firstPosition, 0);
  expect(await page.evaluate(() => history.state.marker)).toBe('kept');
  await page.goForward();
  await page.goForward();
  await expect(second).toBeFocused();
  await expect.poll(top).toBeCloseTo(laterPosition, 0);
});

test('returning to sign-in help follows the contact heading in the new language', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'anonymous');
  const sections = (names: string[]) =>
    names.map((name) => '## ' + name + '\n\n' + 'Example.\n\n'.repeat(20)).join('\n\n');
  await mockPublicConfig(page, 'user', {
    legal_terms_override_en: sections(['Accounts', 'Contact', 'Retention']),
    legal_terms_override_zh: sections(['联系我们', '账号', '保存时间']),
  });
  await page.goto(USER_ORIGIN + '/terms#contact');
  await expect(page.locator('#terms-section-2')).toBeFocused();
  const menu = page.locator('.legal-toc--mobile');
  await menu.locator('summary').click();
  await menu.getByRole('link', { name: 'Retention' }).click();
  await expect(page.locator('#terms-section-3')).toBeFocused();
  await page.getByText('中文', { exact: true }).click();
  await expect(page.locator('#terms-section-3')).toHaveAccessibleName('保存时间');
  await page.goBack();
  await expect(page).toHaveURL(USER_ORIGIN + '/terms#contact');
  const contact = page.getByRole('heading', { name: '联系我们' });
  await expect(contact).toBeFocused();
  await expect(contact).toBeInViewport();
});

test('leaving the contact hint does not hide the requested section', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'anonymous');
  await mockPublicConfig(page, 'user', {
    legal_terms_override_en: '## Rules\n\n' + 'Example.\n\n'.repeat(22) + '## Privacy\n\nLast.',
  });
  await page.goto(USER_ORIGIN + '/terms#contact');
  const hint = page.getByText(/Search this page for/);
  await expect(hint).toBeInViewport();
  const menu = page.locator('.legal-toc--mobile');
  await menu.locator('summary').click();
  await menu.getByRole('link', { name: 'Rules' }).click();
  await expect(hint).not.toBeVisible();
  await expect(page.locator('#terms-section-1')).toBeInViewport();
  await page.goBack();
  await expect(hint).toBeInViewport();
});

test('legal text keeps its column when zoom changes the room for the directory', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'anonymous');
  await mockPublicConfig(page, 'user', {
    legal_privacy_override_en: ['Account', 'Requests', 'Retention', 'Contact']
      .map((name) => '## ' + name + '\n\n' + 'Example paragraph.\n\n'.repeat(12))
      .join('\n\n'),
  });
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.goto(USER_ORIGIN + '/privacy');
  const desktop = page.locator('.legal-toc--desktop');
  const directory = page.locator('.legal-toc--mobile');
  const retention = page.locator('#privacy-section-3');
  await expect(desktop).toBeVisible();
  await withEnlargedView(page, 1024, 'both', async () => {
    const article = page.locator('.legal-layout__body');
    await expect(directory).toBeVisible();
    await expectControlsInFrame(article, '.legal-layout');
    await expectControlsInFrame(retention, '.legal-layout__body');
    await directory.locator('summary').press('Enter');
    await directory.getByRole('link', { name: 'Retention' }).press('Enter');
    await expect(retention).toBeFocused();
    await expect(retention).toBeInViewport({ ratio: 0.99 });
  });
  await expect(desktop).toBeVisible();
  await expect(directory).toBeHidden();
});

test('maintenance, registration and sign-in fit enlarged public notices', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'anonymous');
  await mockPublicConfig(page, 'user', { maintenance_mode: true });
  for (const path of ['/registration-closed', '/maintenance', '/activities']) {
    await page.goto(USER_ORIGIN + path);
    const notice = page.locator('main .notice-page');
    const heading = notice.getByRole('heading');
    await expect(heading).toHaveText(
      path === '/registration-closed' ? 'Registration is closed' : 'Under maintenance',
    );
    for (const [width, mode] of [
      [320, 'text'],
      [360, 'both'],
      [280, 'both'],
    ] as const) {
      await withEnlargedView(page, width, mode, async () => {
        await expectWholeWords(heading);
        await expectWholeWords(notice.locator('p'));
        await expectControlsInFrame(notice.locator('h1, p, svg, a'), '.notice-page');
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBeLessThanOrEqual(1);
        if (width === 280) {
          await page.setViewportSize({ width: 720, height: 320 });
          await page.locator('.skip-link').press('Enter');
          await expect(page.locator('#main')).toBeFocused();
          await expect(heading).toBeInViewport({ ratio: 0.95 });
        }
        if (path === '/registration-closed') {
          const signIn = notice.getByRole('link', { name: 'Sign in' });
          await expect(signIn).toHaveAttribute('href', '/api/auth/discord/start');
          await expectWholeWords(signIn);
          if (width === 280) {
            await page.keyboard.press('Tab');
            await expect(signIn).toBeFocused();
            await expect(signIn).toBeInViewport({ ratio: 1 });
          }
        }
      });
    }
  }
});

test('Chinese public notices keep the words in each title together', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'anonymous');
  await mockPublicConfig(page, 'user', { maintenance_mode: true });
  for (const path of ['/registration-closed', '/maintenance']) {
    await page.goto(USER_ORIGIN + path);
    const heading = page.locator('main .notice-page h1');
    const title = path === '/registration-closed' ? '注册已关闭' : '站点维护中';
    await expect(heading).toHaveAccessibleName(title);
    await withEnlargedView(page, 320, 'both', async () => {
      await expectWholeWords(heading, '注册|关闭|站点|维护');
      await expectControlsInFrame(heading, '.notice-page');
      await expectWholeWords(page.locator('main .notice-page p'), '注册|已有|账号|用户|登录|维护');
      await page.setViewportSize({ width: 320, height: 320 });
      await page.locator('.skip-link').press('Enter');
      await expect(heading).toBeInViewport({ ratio: 0.95 });
    });
  }
});

test('a missing page in a short window identifies the error before the return link', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'zh'));
  await mockRoleSession(page, 'user', 'user');
  await mockPublicConfig(page, 'user');
  await page.goto(USER_ORIGIN + '/foundation/deep-route');
  const heading = page.locator('main .notice-page h1');
  await expect(heading).toHaveAccessibleName('页面未找到');
  await withEnlargedView(page, 280, 'both', async () => {
    await page.setViewportSize({ width: 280, height: 320 });
    await page.locator('.skip-link').press('Enter');
    await expect(heading).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press('Tab');
    const back = page.locator('.notice-page a');
    await expect(back).toBeFocused();
    await expect(back).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1280, height: 769 });
    await page.locator('.skip-link').press('Enter');
    await expect(heading).toBeInViewport({ ratio: 0.99 });
  });
});

test('the public shell fetches only site data and shares one legal request across footer links', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockRoleSession(page, 'user', 'anonymous');
  await mockPublicConfig(page, 'user', {
    maintenance_mode: true,
    legal_privacy_override_en: 'Privacy on this site',
    legal_terms_override_en: 'Terms on this site',
  });
  const reads: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === USER_ORIGIN && url.pathname === '/api/config') reads.push(url.search);
  });
  const delayed = deferred();
  const full = page.waitForRequest(USER_ORIGIN + '/api/config');
  await page.route(USER_ORIGIN + '/api/config', async (route) => {
    await delayed.promise;
    await route.fallback();
  });
  try {
    await page.goto(USER_ORIGIN + '/maintenance');
    const footer = page.getByRole('contentinfo');
    await expect(footer.getByRole('link', { name: 'Privacy' })).toBeVisible();
    expect(reads).toEqual(['?view=site']);
    await footer.getByRole('link', { name: 'Privacy' }).click();
    await full;
    await expect(page.getByRole('heading', { name: 'Privacy policy' })).toBeVisible();
    await expect(page.locator('.legal-layout__body')).toHaveCount(0);
    await expect(page.getByText(/Deployment template/)).toHaveCount(0);
    delayed.release();
    await expect(page.getByText('Privacy on this site')).toBeVisible();
    await footer.getByRole('link', { name: 'Terms' }).click();
    await expect(page.getByText('Terms on this site')).toBeVisible();
    expect(reads).toEqual(['?view=site', '']);
  } finally {
    delayed.release();
  }
});
