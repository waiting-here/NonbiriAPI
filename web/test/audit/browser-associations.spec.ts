import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type BrowserContext } from '@playwright/test';
import { expectWholeWords, withEnlargedView } from '../controls';
import { pixelContrastSamples } from '../e2e/appearance-contrast';

interface Fixture {
  admin_url: string;
  user_url: string;
  admin_cookie: { Name: string; Value: string };
  users: { id: string; level: number; cookie: { Name: string; Value: string } }[];
}

test.skip(process.env.NONBIRI_MANAGEMENT_BROWSER !== '1', 'Requires the management fixture.');

function managementFixture(): Fixture {
  return JSON.parse(readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8')) as Fixture;
}

const cookie = async (
  context: BrowserContext,
  origin: string,
  value: { Name: string; Value: string },
  admin = false,
) => {
  await context.addCookies([
    {
      name: value.Name,
      value: value.Value,
      domain: new URL(origin).hostname,
      path: admin ? '/admin' : '/api',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
};

for (const lang of ['zh', 'en'] as const) {
  test(`account review preserves words and copyable model names in ${lang}`, async ({ page }) => {
    const fixture = managementFixture();
    const origin = fixture.user_url;
    const steward = fixture.users.find((user) => user.level === 6)!;
    const member = fixture.users.find((user) => user.level === 1)!;
    await cookie(page.context(), origin, steward.cookie);
    await page.addInitScript((value) => localStorage.setItem('nb.lang', value), lang);
    await page.goto(origin + '/steward?tab=risk&audit_tab=users&audit_user=' + member.id);
    const name = '[公益]browser/unbound';
    const label = page.locator('.review-comparison > summary strong').first();
    const heading = (lang === 'zh' ? '同模型对照: ' : 'Same-model comparison: ') + name;
    await expect(label).toHaveText(heading);
    const titles = page.locator('.review-stats .nb-fold--plain > summary strong');
    await expect(titles).toHaveCount(3);
    for (const mode of ['text', 'page'] as const) {
      await withEnlargedView(page, 320, mode, async () => {
        await expectWholeWords(titles, '\\[公益\\]|[A-Za-z]{3,}');
        expect(
          await label.evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.toString();
          }),
        ).toBe(heading);
      });
    }
    const summary = page.locator('.review-comparison > summary').first();
    await summary.press('Enter');
    await expect(page.locator('.review-comparison').first()).toHaveAttribute('open', '');
    await summary.press('Enter');
    await expect(page.locator('.review-comparison').first()).not.toHaveAttribute('open');
  });
}

test('direct account review keeps the selected identity and return action in view', async ({
  page,
}) => {
  const fixture = managementFixture();
  const origin = fixture.user_url;
  const steward = fixture.users.find((user) => user.level === 6)!;
  const member = fixture.users.find((user) => user.level === 1)!;
  await cookie(page.context(), origin, steward.cookie);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 568, height: 320 });
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'zh');
    const apply = () => {
      if (!document.documentElement) return false;
      document.documentElement.style.zoom = '2';
      return true;
    };
    if (!apply()) {
      const observer = new MutationObserver(() => {
        if (apply()) observer.disconnect();
      });
      observer.observe(document, { childList: true });
    }
  });
  await page.goto(origin + '/steward?tab=risk&audit_tab=users&audit_user=' + member.id);
  const title = page.locator('.review-user-title');
  await expect(title.locator('bdi')).toBeVisible();
  await expect(title).toBeFocused();
  const back = page.locator('.review-controls .nb-actions button').first();
  for (const target of [title, back]) {
    await expect(target).toBeInViewport({ ratio: 0.99 });
    expect(
      await target.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return [box.top + 2, box.bottom - 2].every((y) =>
          el.contains(document.elementFromPoint(box.left + box.width / 2, y)),
        );
      }),
    ).toBe(true);
  }
  await back.click();
  const row = page.locator('[data-review-id="' + member.id + '"]:visible').first();
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();
});

test('steward account review and association notes remain readable over artwork', async ({
  page,
}) => {
  const fixture = managementFixture();
  const origin = fixture.user_url;
  const steward = fixture.users.find((user) => user.level === 6)!;
  const member = fixture.users.find((user) => user.level === 1)!;
  await cookie(page.context(), origin, steward.cookie);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'zh');
    localStorage.setItem('nb.theme', 'light');
  });
  await page.route(origin + '/api/appearance', (route) =>
    route.fulfill({
      json: {
        selected: 'wandering',
        unlocked: ['default', 'wandering'],
        visible: ['default', 'wandering'],
        updated_at: null,
      },
    }),
  );
  const checkText = async (text: string) => {
    const matching = page.getByText(text, { exact: false });
    const target = text === '覆盖范围' ? matching.last() : matching.first();
    await expect(target).toBeVisible();
    await target.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const samples = (await pixelContrastSamples(page)).filter((sample) =>
      sample.text.includes(text),
    );
    expect(samples.length, text).toBeGreaterThan(0);
    expect(
      samples.filter((sample) => sample.ratio < sample.required),
      text,
    ).toEqual([]);
  };
  for (const [query, labels] of [
    ['users', ['用户 ID', '审计依据说明']],
    ['browsers', ['同浏览器多账号', '只记录已登录的网页会话']],
    ['user_ips', ['按Discord身份查看']],
    ['users&audit_user=' + member.id, ['请求与命中原因', '覆盖范围']],
  ] as const) {
    await page.goto(origin + '/steward?tab=risk&audit_tab=' + query);
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'wandering');
    const art = page.locator('.nb-user-shell > .nb-art-stage');
    await expect(art.locator(':scope > *').first()).toBeAttached();
    await art
      .locator('img')
      .evaluateAll((images) =>
        Promise.all(images.map((image) => (image as HTMLImageElement).decode())),
      );
    await page.evaluate(() => document.fonts.ready);
    for (const label of labels) await checkText(label);
  }
});

test('authenticated browser associations remain review-only across accounts and both stations', async ({
  browser,
  context: previousBrowser,
}) => {
  test.setTimeout(150_000);
  const fixture = managementFixture();
  const first = fixture.users.find((user) => user.level === 1)!;
  const second = fixture.users.find((user) => user.level === 6)!;
  const observe = async (shared: BrowserContext) => {
    await cookie(shared, fixture.user_url, first.cookie);
    const session = await shared.request.get(fixture.user_url + '/api/session');
    expect(session.ok()).toBe(true);
    const issued = (await shared.cookies()).find((entry) => entry.name === 'nb_browser_audit');
    expect(issued).toBeDefined();
    expect(issued?.httpOnly).toBe(true);
    expect(issued?.sameSite).toBe('Lax');
    const denied = await shared.request.get(
      fixture.user_url + '/api/steward/abuse-audit/shared-browsers',
    );
    expect(denied.status()).toBe(403);

    await cookie(shared, fixture.user_url, second.cookie);
    expect((await shared.request.get(fixture.user_url + '/api/me')).ok()).toBe(true);
    const retained = (await shared.cookies()).find((entry) => entry.name === 'nb_browser_audit');
    expect(retained?.value === issued?.value).toBe(true);
    expect(retained?.expires).toBe(issued?.expires);
    const response = await shared.request.get(
      fixture.user_url +
        '/api/steward/abuse-audit/shared-browsers?page=1&page_size=100&q=' +
        first.id,
    );
    expect(response.ok()).toBe(true);
    const data = (await response.json()) as {
      can_read_users: boolean;
      items: { browser_id: string; users: number; preview: { user_id: string }[] }[];
    };
    expect(JSON.stringify(data).includes(issued!.value)).toBe(false);
    return data.items;
  };
  // An account can belong to multiple browser groups, even with the same other user.
  const previous = await observe(previousBrowser);
  const earlier = previous.find(
    (entry) => entry.users === 2 && entry.preview.some((member) => member.user_id === second.id),
  );
  expect(earlier).toBeDefined();
  const shared = await browser.newContext();
  try {
    const groups = await observe(shared);
    const added = groups.filter(
      (entry) => !previous.some((old) => old.browser_id === entry.browser_id),
    );
    expect(added).toHaveLength(1);
    const group = added[0]!;
    expect(groups.some((entry) => entry.browser_id === earlier!.browser_id)).toBe(true);
    expect(group.preview.map((account) => account.user_id)).toEqual(
      expect.arrayContaining([first.id, second.id]),
    );
    expect(group).toBeDefined();
    expect(group.users).toBe(2);
    const members = await shared.request.get(
      fixture.user_url + '/api/steward/abuse-audit/shared-browsers/' + group.browser_id,
    );
    expect(members.ok()).toBe(true);
    expect(
      ((await members.json()) as { associations: { user_id: string }[] }).associations.map(
        (entry) => entry.user_id,
      ),
    ).toEqual(expect.arrayContaining([first.id, second.id]));

    for (const role of ['admin', 'steward'] as const) {
      for (const width of [1440, 390]) {
        for (const theme of ['light', 'dark']) {
          const origin = role === 'admin' ? fixture.admin_url : fixture.user_url;
          const context = await browser.newContext({
            viewport: { width, height: 950 },
            colorScheme: theme === 'dark' ? 'dark' : 'light',
          });
          try {
            await cookie(
              context,
              origin,
              role === 'admin' ? fixture.admin_cookie : second.cookie,
              role === 'admin',
            );
            await context.addInitScript((theme) => {
              localStorage.setItem('nb.lang', 'zh');
              localStorage.setItem('nb.theme', theme);
            }, theme);
            const page = await context.newPage();
            const path = role === 'admin' ? '/abuse-audit?' : '/steward?tab=risk&';
            await page.goto(
              origin +
                path +
                'audit_tab=browsers&audit_browser_size=100&audit_browser=' +
                encodeURIComponent(group.browser_id),
            );
            await expect(
              page.getByRole('heading', { name: '同浏览器多账号', exact: true }),
            ).toBeVisible();
            const browserCard = (id: string) =>
              page.locator('.review-browser').filter({
                has: page.locator(`[id="browser-group-${id}"]`),
              });
            const card = browserCard(group.browser_id);
            const other = browserCard(earlier!.browser_id);
            const account = (id: string) =>
              card.getByRole('link', { name: '用户 ' + id, exact: true });
            await expect(card.getByRole('group', { name: '关联账号分页' })).toBeVisible();
            await expect(card.locator('.nb-browser-preview')).toHaveCount(0);
            await expect(other.locator('.nb-browser-preview')).toBeVisible();
            await expect(
              other.getByRole('link', { name: '用户 ' + first.id, exact: true }),
            ).toBeVisible();
            await expect(account(first.id)).toBeVisible();
            await expect(account(second.id)).toBeVisible();
            await expect(page.getByText(/不能据此认定是同一个人/)).toBeVisible();
            expect(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            ).toBe(true);
            if (process.env.NONBIRI_VISUAL_DIR) {
              mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
              await page.screenshot({
                path: resolve(
                  process.env.NONBIRI_VISUAL_DIR,
                  `browser-${role}-${width}-${theme}.png`,
                ),
                fullPage: true,
              });
            }
            await expect(card.getByText('用户 ' + first.id, { exact: true })).toHaveCount(1);
            if (width === 390) {
              const options = page.getByRole('button', { name: '查找账号、筛选和排序' });
              await expect(options).toHaveAttribute('aria-expanded', 'false');
              await options.click();
            }
            await page.getByRole('searchbox', { name: '查找账号' }).fill(first.id);
            await page.getByRole('searchbox', { name: '查找账号' }).press('Enter');
            await page.getByLabel('排序方式').selectOption('active');
            await page.getByLabel('成员加入时间').selectOption('24');
            const collapsed = card.locator('summary').filter({ hasText: '查看关联账号' });
            await collapsed.click();
            await expect(card.getByRole('group', { name: '关联账号分页' })).toBeVisible();
            const accountLink = account(second.id);
            const expectedList = new URL(page.url());
            expect(expectedList.searchParams.get('audit_browser_q')).toBe(first.id);
            expect(expectedList.searchParams.get('audit_browser_sort')).toBe('active');
            expect(expectedList.searchParams.get('audit_browser_hours')).toBe('24');
            expect(expectedList.searchParams.get('audit_browser')).toBe(group.browser_id);
            await accountLink.click();
            const back = page.getByRole('link', { name: '返回同浏览器多账号' });
            await expect(back).toBeVisible();
            expect(new URL(page.url()).searchParams.get('user')).toBe(second.id);
            if (theme === 'dark') await page.goBack();
            else await back.click();
            await expect(page).toHaveURL(expectedList.href);
            await expect(page.getByRole('searchbox', { name: '查找账号' })).toHaveValue(first.id);
            await expect(page.getByLabel('排序方式')).toHaveValue('active');
            await expect(page.getByLabel('成员加入时间')).toHaveValue('24');
            await expect(page.getByRole('group', { name: '关联账号分页' })).toBeVisible();
            await page.getByRole('tab', { name: '同一身份的多个 IP', exact: true }).click();
            await expect(
              page.getByRole('tab', { name: '同一身份的多个 IP', exact: true }),
            ).toHaveAttribute('aria-selected', 'true');
            await page.getByRole('tab', { name: '同浏览器多账号', exact: true }).click();
            await expect(account(first.id)).toBeVisible();
            if (theme === 'dark') {
              await card.locator(`button[data-review-id="${first.id}"]`).click();
              await page.getByRole('link', { name: '同浏览器多账号', exact: true }).click();
              await expect(
                page.getByText('只看包含站内用户 #' + first.id + ' 的组', { exact: true }),
              ).toBeVisible();
              await expect(account(second.id)).toBeVisible();
              const selected = card.locator('.review-person[data-selected]');
              await expect(selected).toHaveCount(1);
              await expect(other.locator('.review-person[data-selected]')).toHaveCount(1);
              await expect(selected).toContainText('用户 ' + first.id);
              await expect(selected).toContainText('所查账号');
              await collapsed.click();
              await expect(card.getByRole('group', { name: '关联账号分页' })).toBeVisible();
              await expect(card.getByText('最近加入', { exact: true }).first()).toBeVisible();
              await expect(
                card.getByRole('link', { name: '用户 ' + first.id, exact: true }),
              ).toHaveCount(1);
              const edges = await card
                .locator('.review-person > button')
                .evaluateAll((buttons) =>
                  buttons.map((button) => button.getBoundingClientRect().right),
                );
              expect(edges.length).toBeGreaterThanOrEqual(2);
              expect(Math.max(...edges) - Math.min(...edges)).toBeLessThanOrEqual(1);
              const scoped = new URL(page.url()).searchParams;
              expect(scoped.get('audit_browser_user')).toBe(first.id);
              expect(scoped.has('audit_browser_q')).toBe(false);
              await page.getByRole('button', { name: '清除账号筛选' }).click();
              await expect(page.getByRole('button', { name: '清除账号筛选' })).toHaveCount(0);
            }
          } finally {
            await context.close();
          }
        }
      }
    }
  } finally {
    await shared.close();
  }
});
