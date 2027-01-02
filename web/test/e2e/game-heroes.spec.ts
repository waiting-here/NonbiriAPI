import { gamesSnapshotWire } from '../../src/user/games/common/testFixtures';
import { clickControlEdge, expectWholeWords, withEnlargedView } from '../controls';
import { USER_ORIGIN } from './ports';
import { collectConsoleViolations, mockJson, mockPublicConfig, mockRoleSession } from './support';
import { expect, test } from './test';

const cases = [
  { name: 'English light desktop', language: 'en', theme: 'light', width: 1_440 },
  { name: 'Chinese dark 820px boundary', language: 'zh', theme: 'dark', width: 820 },
  { name: 'English dark narrow mobile', language: 'en', theme: 'dark', width: 390 },
] as const;

test('a game opens from the lower edge of the card with motion enabled', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/games',
    body: gamesSnapshotWire(),
  });
  await page.goto(USER_ORIGIN + '/games');
  const target = page.locator('a.game-center-card--rps');
  await expect(target).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await clickControlEdge(target, 'bottom');
  await expect(page).toHaveURL(USER_ORIGIN + '/games/rps');
});

test('the game center link restores only a card opened from this list', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 441 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  const snapshot = gamesSnapshotWire();
  const games = USER_ORIGIN + '/games';
  await page.route(USER_ORIGIN + '/api/games', (route) => route.fulfill({ json: snapshot }));
  await page.route(USER_ORIGIN + '/api/games/rps/state', (route) =>
    route.fulfill({ json: { kind: 'idle', tutorial_seen: true, modes: snapshot.rps.modes } }),
  );
  const back = page.locator('main a[href="/games"]').first();
  const card = page.locator('a.game-center-card--rps');
  await page.goto(games);
  await card.press('Enter');
  await expect(page).toHaveURL(games + '/rps');
  await back.press('Enter');
  await expect(page).toHaveURL(games);
  await expect(card).toBeFocused();
  await expect(card.locator('h2')).toBeInViewport({ ratio: 1 });
  await page.goBack();
  await expect(page).toHaveURL(games + '/rps');
  await expect(back).toBeVisible();

  // A new document has no originating card.
  await page.reload();
  await back.click();
  await expect(card).toBeVisible();
  await expect(page.locator('.game-center[data-restoring]')).toHaveCount(0);
  await expect(card).not.toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('the faction cover keeps its caption inside the artwork when enlarged', async ({ page }) => {
  await mockPublicConfig(page, 'user');
  await mockRoleSession(page, 'user', 'user');
  await mockJson(page, {
    origin: USER_ORIGIN,
    method: 'GET',
    path: '/api/games',
    body: gamesSnapshotWire(),
  });
  await page.goto(USER_ORIGIN + '/games');
  const caption = page.locator('.game-gwent-hero > span');
  await expect(caption).toHaveText('AI GWENT');
  for (const size of [280, 390, 640, 820, 1280]) {
    await withEnlargedView(page, size, 'both', async () => {
      await expectWholeWords(caption, 'AI GWENT');
      const inset = await caption.evaluate((node) => {
        const bounds = node.closest('.game-center-card__hero')!.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(node);
        const box = text.getBoundingClientRect();
        return Math.min(
          box.top - bounds.top,
          box.left - bounds.left,
          bounds.right - box.right,
          bounds.bottom - box.bottom,
        );
      });
      expect(inset).toBeGreaterThanOrEqual(-1);
    });
  }
});

for (const fixture of cases) {
  test(`game artwork is local, complete, and undistorted in ${fixture.name}`, async ({ page }) => {
    await page.setViewportSize({ width: fixture.width, height: 900 });
    await page.addInitScript(({ language, theme }) => {
      localStorage.setItem('nb.lang', language);
      localStorage.setItem('nb.theme', theme);
    }, fixture);
    await mockPublicConfig(page, 'user');
    await mockRoleSession(page, 'user', 'user');
    await mockJson(page, {
      origin: USER_ORIGIN,
      method: 'GET',
      path: '/api/games',
      body: gamesSnapshotWire(),
    });

    const imageRequests: string[] = [];
    page.on('request', (request) => {
      if (request.resourceType() === 'image') imageRequests.push(request.url());
    });
    const consoleGuard = collectConsoleViolations(page);
    await page.goto(`${USER_ORIGIN}/games`);

    const cards = page.locator('.game-center-card');
    const heroes = cards.locator('.game-center-card__hero img.game-hero');
    await expect(cards).toHaveCount(10);
    await expect(heroes).toHaveCount(8);
    for (const hero of await cards.locator('img').all()) {
      if (!(await hero.isVisible())) continue;
      await hero.scrollIntoViewIfNeeded();
      await expect(hero).toHaveJSProperty('complete', true);
      expect(
        await hero.evaluate((node) => (node as HTMLImageElement).naturalWidth),
      ).toBeGreaterThan(0);
    }

    const measurements = await heroes.evaluateAll((images) =>
      images.map((image) => {
        const element = image as HTMLImageElement;
        const box = element.getBoundingClientRect();
        const heroBox = element.parentElement?.getBoundingClientRect();
        const cardBox = element.closest('.game-center-card')?.getBoundingClientRect();
        const bodyBox = element
          .closest('.game-center-card')
          ?.querySelector('.game-center-card__body')
          ?.getBoundingClientRect();
        return {
          harbor: new URL(element.src).pathname === '/assets/bluewhale/cover.webp',
          alt: element.alt,
          ariaHidden: element.getAttribute('aria-hidden'),
          naturalWidth: element.naturalWidth,
          naturalHeight: element.naturalHeight,
          objectFit: getComputedStyle(element).objectFit,
          ratio: box.width / box.height,
          sameHeroBounds:
            heroBox !== undefined &&
            Math.abs(box.x - heroBox.x) < 0.5 &&
            Math.abs(box.y - heroBox.y) < 0.5 &&
            Math.abs(box.width - heroBox.width) < 0.5 &&
            Math.abs(box.height - heroBox.height) < 0.5,
          containedByCard:
            cardBox !== undefined &&
            box.left >= cardBox.left - 0.5 &&
            box.right <= cardBox.right + 0.5 &&
            box.top >= cardBox.top - 0.5 &&
            box.bottom <= cardBox.bottom + 0.5,
          thumbWidth: box.width,
          leftOfBody: bodyBox !== undefined && box.right <= bodyBox.left + 0.5,
          aboveBody: bodyBox !== undefined && box.bottom <= bodyBox.top + 0.5,
        };
      }),
    );

    expect(measurements).toHaveLength(8);
    for (const measurement of measurements) {
      expect(measurement).toMatchObject({
        alt: '',
        ariaHidden: 'true',
        naturalWidth: measurement.harbor ? 1672 : 960,
        naturalHeight: measurement.harbor ? 941 : 480,
        objectFit: 'cover',
        sameHeroBounds: true,
        containedByCard: true,
      });
      if (fixture.width < 640) {
        expect(measurement.leftOfBody).toBe(true);
        expect(measurement.thumbWidth).toBeCloseTo(112, 0);
      } else {
        expect(measurement.aboveBody).toBe(true);
        expect(measurement.ratio).toBeCloseTo(2, 2);
      }
    }

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    const cardBoxes = await cards.evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().toJSON()),
    );
    if (fixture.width <= 820) {
      expect(new Set(cardBoxes.map((box) => Math.round(box.x))).size).toBe(1);
    } else {
      expect(new Set(cardBoxes.map((box) => Math.round(box.x))).size).toBe(3);
    }

    const factionCovers = imageRequests.filter((url) => url.includes('_leader-cg-v1.webp'));
    expect(factionCovers).toHaveLength(fixture.width < 640 ? 1 : 4);
    for (const rawURL of imageRequests) {
      const imageURL = new URL(rawURL);
      expect(imageURL.origin).toBe(USER_ORIGIN);
    }
    const artworkRequests = imageRequests.filter((rawURL) =>
      /^\/assets\/media\/[\w-]+\.webp$/.test(new URL(rawURL).pathname),
    );
    expect(artworkRequests).toHaveLength(7);
    for (const rawURL of artworkRequests) {
      const imageURL = new URL(rawURL);
      expect(imageURL.pathname).toMatch(
        /^\/assets\/media\/(fishing|linklink|rps|bidding|likes|blackjack|steadycatch)-[A-Za-z0-9_-]+\.webp$/,
      );
    }
    consoleGuard.assertNone();
  });
}
