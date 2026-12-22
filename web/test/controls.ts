import { expect, type Locator, type Page } from '@playwright/test';

/** Check the rendered label and its containing column, including side panes. */
export async function expectSingleLineActions(actions: Locator, count = 1) {
  await expect(actions).toHaveCount(count);
  await actions.page().evaluate(() => document.fonts.ready);
  await expect
    .poll(() =>
      actions.evaluateAll((buttons) =>
        buttons.map((button) => {
          const label = document.createRange();
          label.selectNodeContents(button);
          const frame = button.closest('.nb-table-wrap') ?? button.parentElement!;
          const bounds = frame.getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return {
            lines: new Set(Array.from(label.getClientRects(), (rect) => Math.round(rect.top))).size,
            clipped:
              button.scrollWidth > button.clientWidth + 1 ||
              frame.scrollWidth > frame.clientWidth + 1,
            outside:
              box.left < Math.max(0, bounds.left) - 1 ||
              box.right > Math.min(document.documentElement.clientWidth, bounds.right) + 1,
          };
        }),
      ),
    )
    .toEqual(Array(count).fill({ lines: 1, clipped: false, outside: false }));
}

export async function setControlChecked(control: Locator, checked: boolean) {
  if ((await control.isChecked()) !== checked) {
    await expect(control).toBeEnabled();
    await control.focus();
    await control.press('Space');
  }
  await expect(control).toBeChecked({ checked });
}

export async function expectStableDisclosure(summary: Locator) {
  const body = summary.locator('..').locator(':scope > .nb-fold__body');
  await expect(summary).toBeVisible();
  await expect(body).toBeHidden();
  await summary.page().evaluate(() => document.fonts.ready);
  await summary.scrollIntoViewIfNeeded();
  const rect = await summary.boundingBox();
  if (!rect) throw new Error('Missing disclosure control');
  const click = () => summary.page().mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await click();
  await expect(body).toBeVisible();
  await expect(summary).toBeFocused();
  expect(await summary.boundingBox()).toEqual(rect);
  await click();
  await expect(body).toBeHidden();
  await expect(summary).toBeFocused();
  await summary.press('Enter');
  await expect(body).toBeVisible();
  await summary.press('Space');
  await expect(body).toBeHidden();
  await expect(summary).toBeFocused();
}

export async function submitPendingReview(
  page: Page,
  label: string,
  trigger = page.getByRole('button', { name: label, exact: true }),
) {
  await trigger.click();
  const confirmation = page.getByRole('alertdialog', { name: label, exact: true });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: label, exact: true }).click();
}
