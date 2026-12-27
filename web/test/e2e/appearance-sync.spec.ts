import { expect, test, type Page } from './test';
import { USER_ORIGIN } from './ports';
import { appearanceFixtures } from './appearance-fixtures';

const sheet = (page: Page) => page.locator('.nb-sheet:has(.nb-appearance-options)');
const option = (page: Page, id: string) => sheet(page).locator(`[data-preview="${id}"] input`);
const root = (page: Page) => page.locator('html');
async function open(page: Page) {
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await expect(sheet(page)).toBeVisible();
}
async function choose(page: Page, id: string) {
  if (!(await sheet(page).isVisible())) await open(page);
  await option(page, id).check();
  await sheet(page).locator('.nb-sheet__foot button').click();
}

async function setup(left: Page, initial = 'default') {
  const right = await left.context().newPage();
  const state = {
    selected: initial,
    moment: 'cover:permanent',
    moments: ['cover:permanent', 'cover:h'],
    unlocked: ['default', 'wandering', 'celestial', 'heart-moment'],
    updated_at: 1,
  };
  const writes: string[] = [];
  const control = { hold: undefined as Promise<void> | undefined, failed: false, reads: 0 };
  for (const page of [left, right]) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
    await appearanceFixtures(page, initial, 'cover:permanent', 'user');
    await page.route('**/api/appearance', async (route) => {
      const request = route.request();
      if (request.method() === 'POST') {
        const body = request.postDataJSON();
        writes.push(body.selected);
        state.selected = body.selected;
        if (body.moment) state.moment = body.moment;
        // Multiple changes in one second can share a timestamp.
        const snapshot = { ...state };
        if (page === left && control.hold) await control.hold;
        await route.fulfill({ json: snapshot });
      } else {
        control.reads++;
        if (control.failed && page === right) {
          await route.fulfill({
            status: 503,
            json: { error: { code: 'service_unavailable', message: 'Temporary outage' } },
          });
        } else await route.fulfill({ json: state });
      }
    });
    await page.goto(USER_ORIGIN + '/activities');
    await expect(root(page)).toHaveAttribute('data-appearance', initial);
  }
  return { right, writes, control };
}

test('another tab refreshes the saved appearance but preserves a local draft', async ({ page }) => {
  const { right, writes } = await setup(page);
  await open(right);
  await choose(page, 'wandering');
  await expect(option(right, 'wandering')).toBeChecked();
  await expect(root(right)).toHaveAttribute('data-appearance', 'wandering');
  await option(right, 'celestial').check();
  await choose(page, 'default');
  await expect(root(right)).toHaveAttribute('data-appearance', 'default');
  await expect(option(right, 'celestial')).toBeChecked();
  await sheet(right).locator('.nb-sheet__foot button').click();
  await expect(root(page)).toHaveAttribute('data-appearance', 'celestial');
  expect(writes).toEqual(['wandering', 'default', 'celestial']);
});

test('an older save response cannot overwrite the choice confirmed by another tab', async ({
  page,
}) => {
  const { right, writes, control } = await setup(page);
  let reply!: () => void;
  control.hold = new Promise<void>((resolve) => (reply = resolve));
  try {
    await choose(page, 'wandering');
    await expect.poll(() => writes.length).toBe(1);
    await choose(right, 'celestial');
    await expect(root(right)).toHaveAttribute('data-appearance', 'celestial');
    await expect.poll(() => control.reads).toBeGreaterThan(2);
  } finally {
    reply();
  }
  await expect(sheet(page)).toHaveCount(0);
  await expect(root(page)).toHaveAttribute('data-appearance', 'celestial');
  await expect(root(right)).toHaveAttribute('data-appearance', 'celestial');
  expect(writes).toEqual(['wandering', 'celestial']);
});

test('a peer change ends a preview once and returns to the unsaved sheet', async ({ page }) => {
  const { right, writes } = await setup(page, 'wandering');
  await right.setViewportSize({ width: 390, height: 844 });
  await open(right);
  await option(right, 'celestial').check();
  await sheet(right).getByRole('button', { name: 'View background' }).click();
  const viewer = right.getByRole('dialog', { name: 'View background' });
  await expect(viewer).toBeVisible();
  await choose(page, 'default');
  await expect(root(right)).toHaveAttribute('data-appearance', 'default');
  await expect(viewer).toHaveCount(0);
  await expect(option(right, 'celestial')).toBeChecked();
  await expect(sheet(right)).toBeVisible();
  await expect(sheet(right).locator('h2').first()).toBeFocused();
  await choose(page, 'wandering');
  await expect(root(right)).toHaveAttribute('data-appearance', 'wandering');
  await expect(viewer).toHaveCount(0);
  await expect(option(right, 'celestial')).toBeChecked();
  expect(writes).toEqual(['default', 'wandering']);
});

test('an edited moment survives a background change from a second tab', async ({ page }) => {
  const { right, writes } = await setup(page, 'heart-moment');
  await open(right);
  const other = sheet(right).locator('input[name="heart-moment"][value="cover:h"]');
  await other.check();
  await choose(page, 'wandering');
  await expect(root(right)).toHaveAttribute('data-appearance', 'wandering');
  await expect(option(right, 'heart-moment')).toBeChecked();
  await expect(other).toBeChecked();
  await sheet(right).locator('.nb-moment-picker__copy button').click();
  await expect(root(page)).toHaveAttribute('data-appearance', 'heart-moment');
  await choose(page, 'default');
  await expect(root(right)).toHaveAttribute('data-appearance', 'default');
  await expect(option(right, 'default')).toBeChecked();
  expect(writes).toEqual(['wandering', 'heart-moment', 'default']);
});

test('when peer messages are unavailable, returning to the tab checks the current appearance', async ({
  page,
}) => {
  await page
    .context()
    .addInitScript(() => Object.defineProperty(window, 'BroadcastChannel', { value: undefined }));
  const { right, writes } = await setup(page);
  await open(right);
  await choose(page, 'wandering');
  await expect(root(page)).toHaveAttribute('data-appearance', 'wandering');
  await right.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(option(right, 'wandering')).toBeChecked();
  expect(writes).toEqual(['wandering']);
});

test('a failing peer refresh is retried as a read and never applies the draft', async ({
  page,
}) => {
  const { right, writes, control } = await setup(page);
  await open(right);
  await option(right, 'celestial').check();
  control.failed = true;
  await choose(page, 'wandering');
  await expect(sheet(right).getByRole('alert')).toBeVisible();
  await expect(sheet(right).locator('.nb-sheet__foot button')).toBeDisabled();
  control.failed = false;
  await sheet(right).getByRole('alert').getByRole('button').click();
  await expect(root(right)).toHaveAttribute('data-appearance', 'wandering');
  await expect(option(right, 'celestial')).toBeChecked();
  expect(writes).toEqual(['wandering']);
});
