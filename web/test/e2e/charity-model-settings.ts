import { expect, type Page } from './test';

export async function expectCharityModelSettings(page: Page, modelName: string) {
  await expect(page.getByRole('heading', { name: modelName, exact: true })).toBeVisible();
  const panel = page.getByRole('tabpanel', { name: /^(Model settings & pricing|模型设置与定价)$/ });
  await expect(panel).toBeVisible();
  return panel;
}
