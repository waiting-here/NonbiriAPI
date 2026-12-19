import { expect, type Locator, type Page } from '@playwright/test';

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
