import { randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import common from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import { submitPendingReview } from '../controls';
import {
  approve,
  baseURL,
  connection,
  credential,
  donate,
  endDonation,
  entry,
  fixture,
  openFold,
  qualifyForSteward,
  screenshot,
  session,
  uses,
} from './donation-use-fixture';

test.skip(
  process.env.NONBIRI_MANAGEMENT_BROWSER !== '1',
  'Requires the isolated management fixture.',
);
const c = common.common.connections;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function donatedServices(owner: BrowserContext, rerank = false) {
  const tag = 'Service results ' + randomUUID().slice(0, 8);
  const group = await connection(owner, tag);
  const saved = await credential(owner, group, tag, 'synthetic-result-' + randomUUID());
  const services = rerank
    ? (['chat_completions', 'rerank'] as const)
    : (['chat_completions', 'responses', 'embeddings'] as const);
  const value = await entry(owner, group, saved, await baseURL(owner), tag, [...services]);
  return donate(owner, value.key, [...services], tag);
}

// Lose exactly one reply, either before the change reaches the local service
// or after it commits. The browser and server perform every receipt lookup.
async function interrupt(page: Page, path: string, method: string, afterCommit: boolean) {
  const writes: { key: string; body: string | null }[] = [];
  const checks: typeof writes = [];
  const statuses: string[] = [];
  await page.route(
    (url) => url.pathname === path || url.pathname === path + '/status',
    async (route) => {
      const request = route.request();
      const isCheck = new URL(request.url()).pathname === path + '/status';
      if (!isCheck && request.method() !== method) return route.continue();
      const input = { key: request.headers()['idempotency-key'] ?? '', body: request.postData() };
      if (isCheck) {
        expect(request.method()).toBe('POST');
        checks.push(input);
        const result = await route.fetch();
        expect(result.status()).toBe(200);
        statuses.push((await result.json()).status);
        return route.fulfill({ response: result });
      }
      writes.push(input);
      if (writes.length > 1) return route.continue();
      if (afterCommit) expect((await route.fetch()).ok()).toBe(true);
      return route.abort('failed');
    },
  );
  return (count: number, ...expected: string[]) => {
    expect(statuses).toEqual(expected);
    expect(writes).toHaveLength(count);
    expect(writes[0]!.key).toBeTruthy();
    for (const attempt of [...checks, ...writes.slice(1)]) {
      expect(attempt.key === writes[0]!.key).toBe(true);
      expect(attempt.body === writes[0]!.body).toBe(true);
    }
  };
}

test('a paused service recovered from its receipt never starts the next service in another tab', async ({
  browser,
}, info) => {
  const owner = await session(browser, 'owner');
  let id: string | undefined;
  try {
    const donation = await donatedServices(owner);
    id = donation.id;
    const [first, second] = await Promise.all([owner.newPage(), owner.newPage()]);
    await first.setViewportSize({ width: 390, height: 844 });
    const url = fixture().user_url + '/charity/donations/' + id;
    const initial = await uses(owner, id);
    expect(initial).toHaveLength(3);
    const path = '/api/donations/' + id + '/uses/';
    const calls = await interrupt(first, path + initial[1]!.id, 'PATCH', true);
    const written: string[] = [];
    first.on('request', (request) => {
      const route = new URL(request.url()).pathname;
      if (request.method() === 'PATCH' && route.startsWith(path))
        written.push(route.slice(path.length));
    });
    await Promise.all([first.goto(url), second.goto(url)]);
    await button(first, c.pauseSharedKey).click();
    await expect(button(first, c.reviewContinue)).toBeEnabled();
    calls(1, 'applied');
    expect((await uses(owner, id)).map((row) => row.enabled)).toEqual([false, false, true]);
    expect(written).toEqual(initial.slice(0, 2).map((row) => row.id));
    await screenshot(
      first,
      info,
      'service-action-progress',
      390,
      'light',
      first.locator('.donation-key-use-controls').first(),
      { done: 2, remaining: 1 },
    );
    await button(first, c.reviewContinue).click();
    const continueButton = first
      .getByRole('alertdialog')
      .getByRole('button', { name: c.continueServices, exact: true });
    await expect(continueButton).toBeEnabled();
    // The second tab reads the real changes and independently pauses the last use.
    await second.reload();
    await button(second, c.pauseSharedKey).click();
    await expect(button(second, c.pauseSharedKey)).toHaveCount(0);
    await expect(button(second, c.resumeSharedKey)).toBeEnabled();
    await continueButton.click();
    await expect(first.getByText(c.resultChanged, { exact: true })).toBeVisible();
    expect(written).toEqual(initial.slice(0, 2).map((row) => row.id));
    const final = await uses(owner, id);
    expect(final.map((row) => row.enabled)).toEqual([false, false, false]);
    expect(final.map((row) => Number(row.revision))).toEqual(
      initial.map((row) => Number(row.revision) + 1),
    );
  } finally {
    try {
      if (id) await endDonation(owner, id);
    } finally {
      await owner.close();
    }
  }
});

test('an owner explicitly retries a change that never arrived and checks an update that did', async ({
  browser,
}) => {
  const owner = await session(browser, 'owner');
  const admin = await session(browser, 'admin');
  const junior = await session(browser, 5);
  let id: string | undefined;
  try {
    const donation = await donatedServices(owner);
    id = donation.id;
    await approve(admin, owner, donation);
    await qualifyForSteward(admin, donation, donation.keys[0]!.id, randomUUID().slice(0, 8));
    const first = (await uses(owner, id))[0]!;
    const path = '/api/donations/' + id + '/uses';
    const page = await owner.newPage();
    const retries = await interrupt(page, path + '/' + first.id, 'PATCH', false);
    await page.goto(fixture().user_url + '/charity/donations/' + id);
    await button(page, c.pauseSharedKey).click();
    await expect(button(page, c.reviewRetry)).toBeEnabled();
    retries(1, 'not_recorded');
    expect((await uses(owner, id)).every((row) => row.enabled)).toBe(true);
    await button(page, c.checkResult).click();
    await expect(button(page, c.reviewRetry)).toBeEnabled();
    retries(1, 'not_recorded', 'not_recorded');
    await button(page, c.reviewRetry).click();
    await button(page, c.retryOriginal).click();
    await expect(button(page, c.pauseSharedKey)).toHaveCount(0);
    await expect(button(page, c.resumeSharedKey)).toBeEnabled();
    retries(2, 'not_recorded', 'not_recorded', 'not_recorded');
    expect((await uses(owner, id)).every((row) => !row.enabled)).toBe(true);
    const addition = await openFold(page, c.addServices);
    const updates = await interrupt(page, path, 'POST', true);
    await addition.getByRole('button', { name: c.submitServices, exact: true }).click();
    await expect(addition.getByText(c.useAdditionSaved, { exact: true })).toBeVisible();
    updates(1, 'applied');
    const reviewer = await junior.newPage();
    const approval = await interrupt(
      reviewer,
      '/api/steward/donations/' + id + '/pending-review',
      'POST',
      true,
    );
    await reviewer.goto(
      fixture().user_url + '/steward?tab=charity&charity_section=donations&donation_id=' + id,
    );
    await reviewer
      .getByLabel(c.reviewReason, { exact: true })
      .fill('Approved after checking the full update');
    await submitPendingReview(reviewer, c.approveAllUses);
    await expect(button(reviewer, c.approveAllUses)).toHaveCount(0);
    await expect
      .poll(async () => (await uses(owner, donation.id)).every((row) => row.pending === null))
      .toBe(true);
    await expect(reviewer.getByText(c.reviewSaved, { exact: true }).first()).toBeVisible();
    approval(1, 'applied');
  } finally {
    try {
      if (id) await endDonation(owner, id);
    } finally {
      await Promise.all([owner, admin, junior].map((context) => context.close()));
    }
  }
});

test('an administrator can verify a rerank change after losing just the reply', async ({
  browser,
}) => {
  const owner = await session(browser, 'owner');
  const admin = await session(browser, 'admin');
  const r = common.common.nativeServices;
  let id: string | undefined;
  try {
    const donation = await donatedServices(owner, true);
    id = donation.id;
    const target = (await uses(owner, id)).find((use) => use.native_service === 'rerank')!;
    const page = await admin.newPage();
    const saved = await interrupt(
      page,
      '/admin/api/donations/' + id + '/uses/' + target.id,
      'PATCH',
      true,
    );
    await page.goto(fixture().admin_url + '/charity?charity_section=donations&donation_id=' + id);
    const materials = await openFold(page, c.donationMaterials);
    const form = materials
      .locator('form')
      .filter({ has: page.getByRole('group', { name: r.charityRerankSettings, exact: true }) });
    await form
      .getByRole('combobox', { name: r.charityRerankSource, exact: true })
      .selectOption('custom');
    await form.getByLabel(r.rerankPath, { exact: false }).fill('/charity/reranks');
    const submit = form.getByRole('button', { name: r.saveCharityRerank, exact: true });
    await submit.click();
    await expect(form.getByText(common.common.outcome.saved, { exact: true })).toBeVisible();
    await expect(submit).toBeDisabled();
    expect((await uses(owner, id)).find((use) => use.id === target.id)).toMatchObject({
      revision: String(Number(target.revision) + 1),
      rerank_path_override: '/charity/reranks',
    });
    saved(1, 'applied');
  } finally {
    try {
      if (id) await endDonation(owner, id);
    } finally {
      await Promise.all([owner, admin].map((context) => context.close()));
    }
  }
});
