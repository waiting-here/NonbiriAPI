import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { assertReadableSelection } from '../e2e/support';
import { expectControlsInFrame, expectSingleLineActions, withEnlargedView } from '../controls';

type Cookie = { Name: string; Value: string };
type Fixture = {
  admin_url: string;
  admin_cookie: Cookie;
  user_url: string;
  users: { level: number; cookie: Cookie }[];
};
type Status = {
  welfare: { id: string; balance_milli: string; can_in: boolean; can_out: boolean };
  thursday: { id: string; balance_milli: string; can_in: boolean; can_out: boolean };
  platform_general_milli: string;
  platform_game_milli: string;
  fund_milli: string;
  reserved_milli: string;
  available_milli: string;
  cap_milli: string;
  retain_bp: number;
  revision: number;
};

test('platform credit changes, response loss and real award reservations agree across both sites', async ({
  page,
  context,
  browser,
}) => {
  const fixture: Fixture = JSON.parse(
    readFileSync(process.env.NONBIRI_AUDIT_BROWSER_STATE!, 'utf8'),
  );
  const origin = fixture.admin_url;
  const path = origin + '/admin/api/credit-fund';
  const cookie = (origin: string, path: string, c: Cookie) => ({
    name: c.Name,
    value: c.Value,
    domain: new URL(origin).hostname,
    path,
    httpOnly: true,
    sameSite: 'Lax' as const,
  });
  await context.addCookies([cookie(origin, '/admin', fixture.admin_cookie)]);
  await page.addInitScript(() => {
    localStorage.setItem('nb.lang', 'zh');
    localStorage.setItem('nb.theme', 'light');
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const read = async (): Promise<Status> => {
    const res = await context.request.get(path, { headers: { Origin: origin } });
    expect(res.status()).toBe(200);
    return res.json();
  };
  const shot = async (name: string, fullPage = false) => {
    const dir = process.env.NONBIRI_VISUAL_DIR;
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1);
    if (dir) {
      if (fullPage) await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      mkdirSync(dir, { recursive: true });
      await page.screenshot({
        path: join(dir, 'fund-' + name + '.png'),
        fullPage,
        animations: 'disabled',
      });
    }
  };
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const sheet = page.getByRole('dialog');
  const dialog = page.getByRole('alertdialog');
  const phase = async (name: string, amount: string, reason?: string) => {
    await button(name).click();
    await sheet.locator('input[inputmode=decimal]').fill(amount);
    if (reason) await sheet.getByLabel('操作原因').fill(reason);
  };
  const submit = async (name: string) => {
    await sheet.getByRole('button', { name: '确认' + name, exact: true }).click();
    await expect(sheet).toBeHidden();
  };
  const overview = page.locator('.fund-holdings');
  const initial = await read();
  expect(initial).toMatchObject({ fund_milli: '0', cap_milli: '0', retain_bp: 0 });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(origin + '/credit-fund');
  await expect(overview).toBeVisible();
  await withEnlargedView(page, 320, 'text', async () => {
    await expect(button('调整公益留存比例')).toBeVisible();
    await expectControlsInFrame(
      page.locator('.credit-fund .nb-panel__head button'),
      '.nb-panel__head',
    );
    await expectSingleLineActions(button('互转'));
    await expectSingleLineActions(button('设置专款上限'));
  });
  await phase('设置专款上限', '200.125');
  // A successful POST can be followed by a failed balance read. Retrying
  // the read must clear the warning without submitting the action again.
  await page.route(path, (route) =>
    route.request().method() === 'GET' ? route.abort('failed') : route.continue(),
  );
  await submit('设置专款上限');
  await expect(page.getByText(/还没刷新/)).toBeVisible();
  await page.unroute(path);
  await button('重试').click();
  await expect(page.getByText(/还没刷新/)).toHaveCount(0);
  await expect(button('调整公益留存比例')).toBeEnabled();
  await phase('调整公益留存比例', '12.75');
  await submit('调整公益留存比例');
  expect(await read()).toMatchObject({ cap_milli: '200125', retain_bp: 1275 });
  // Another tab saves during this draft. If reloading after the conflict
  // also fails, preserve the draft but do not submit against stale balances.
  const opened = await read();
  await page.setViewportSize({ width: 390, height: 640 });
  await phase('增发', '42.125', '冬日活动，补充预算');
  const other = await context.request.post(path, {
    headers: { Origin: origin, 'Idempotency-Key': randomUUID() },
    data: { revision: opened.revision, action: 'settings', cap_milli: '201125', retain_bp: 1275 },
  });
  expect(other.status()).toBe(200);
  await page.route(path, async (route) =>
    route.request().method() === 'GET' ? route.abort('failed') : route.continue(),
  );
  const issue = sheet.getByRole('button', { name: '确认增发', exact: true });
  const stale = page.waitForResponse((r) => r.url() === path && r.request().method() === 'POST');
  await issue.click();
  expect((await stale).status()).toBe(409);
  const refresh = sheet.getByRole('button', { name: '刷新余额' });
  await expect(refresh).toBeInViewport({ ratio: 1 });
  await expect(issue).toBeDisabled();
  await expect(sheet.getByLabel('操作原因')).toHaveValue('冬日活动，补充预算');
  await page.unroute(path);
  await refresh.click();
  const review = sheet.getByRole('button', { name: '已核对，保留输入' });
  await expect(review).toBeInViewport({ ratio: 1 });
  await expect(issue).toBeDisabled();
  await review.click();
  await expect(issue).toBeEnabled();
  await expect(sheet.locator('input[inputmode=decimal]')).toHaveValue('42.125');
  expect(await read()).toMatchObject({
    cap_milli: '201125',
    platform_general_milli: opened.platform_general_milli,
  });

  // Lose the POST reply after the real commit. Checking it again must send the same identity.
  const keys: string[] = [];
  await page.route(path, async (route) => {
    const r = route.request();
    if (r.method() !== 'POST') return route.continue();
    keys.push(r.headers()['idempotency-key']);
    if (keys.length === 1) {
      const done = await route.fetch();
      expect(done.ok()).toBeTruthy();
      return route.abort('failed');
    }
    return route.continue();
  });
  await sheet.getByRole('radio').nth(1).focus();
  await page.keyboard.press('Space');
  await sheet.getByRole('button', { name: '确认增发', exact: true }).click();
  await expect(sheet.getByText(/没收到回执/)).toBeInViewport({ ratio: 1 });
  await sheet.getByRole('button', { name: '核实这笔操作' }).click();
  await expect(sheet).toBeHidden();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  await page.unroute(path);
  const issued = await read();
  expect(BigInt(issued.platform_game_milli)).toBe(BigInt(initial.platform_game_milli) + 42125n);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await phase('互转', '25.005', '统一兑换活动预算');
  await expect(sheet.locator('.fund-before-after')).toHaveCount(2);
  await shot('conversion');
  await submit('互转');
  const exchanged = await read();
  expect(BigInt(exchanged.platform_general_milli)).toBe(
    BigInt(issued.platform_general_milli) - 25005n,
  );
  expect(BigInt(exchanged.platform_game_milli)).toBe(BigInt(issued.platform_game_milli) + 25005n);
  await phase('拨入专款', '100.125', '给新春兑换码留出名额');
  await submit('拨入专款');
  expect(await read()).toMatchObject({
    fund_milli: '100125',
    reserved_milli: '0',
    available_milli: '100125',
  });
  await page.getByRole('link', { name: /去派发奖励/ }).click();
  await page.getByRole('tab', { name: '兑换码', exact: true }).click();
  const code = 'WINTER-' + randomUUID().slice(0, 8).toUpperCase();
  await page.getByLabel('奖励名称', { exact: true }).fill('新春团圆礼');
  await page.getByRole('textbox', { name: '兑换码', exact: true }).fill(code);
  await page.getByLabel('可兑总人数', { exact: true }).fill('2');
  await page.getByLabel('数量', { exact: true }).fill('10');
  await expect(page.getByRole('radio', { name: '普通发放' })).toBeChecked();
  await page.getByRole('radio', { name: '普通发放' }).focus();
  await page.keyboard.press('ArrowRight');
  await button('预览奖励').click();
  await expect(dialog).toContainText('20');
  await shot('code');
  const creating = page.waitForResponse((r) => r.url() === origin + '/admin/api/rewards/create');
  await dialog.getByRole('button', { name: '创建兑换码', exact: true }).click();
  const campaign = await (await creating).json();
  expect(campaign.id).toBeTruthy();
  await expect(dialog).toBeHidden();
  expect(await read()).toMatchObject({
    fund_milli: '100125',
    reserved_milli: '20000',
    available_milli: '80125',
  });
  const toggle = async (label: string) => {
    await button(label).first().click();
    await dialog.getByRole('button', { name: label, exact: true }).click();
    await expect(dialog).toBeHidden();
  };
  await toggle('停用');
  expect(await read()).toMatchObject({ reserved_milli: '0', available_milli: '100125' });
  await toggle('启用');
  expect(await read()).toMatchObject({ reserved_milli: '20000', available_milli: '80125' });
  const member = await browser.newContext();
  try {
    const home = fixture.user_url;
    await member.addCookies([
      cookie(home, '/api', fixture.users.find((u) => u.level === 1)!.cookie),
    ]);
    const grant = await member.request.post(home + '/api/rewards/redeem', {
      headers: { Origin: home, 'Idempotency-Key': randomUUID() },
      data: { code },
    });
    expect(grant.status()).toBe(200);
    expect(await grant.json()).not.toHaveProperty('rejection');
    expect(await read()).toMatchObject({
      fund_milli: '90125',
      reserved_milli: '10000',
      available_milli: '80125',
    });
    const history = await member.newPage();
    await history.goto(home + '/credits');
    await expect(
      history.getByText(/兑换码奖励（专款）|Code redemption \(funded\)/).first(),
    ).toBeVisible();
  } finally {
    await member.close();
  }
  await page.goto(origin + '/credit-fund');
  await expect(page.locator('.fund-lead').first()).toContainText('80.125');
  await shot('holdings', true);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('mobile', true);
  await withEnlargedView(page, 320, 'text', async () => {
    await expectControlsInFrame(page.locator('.fund-options button'), '.fund-options');
    await expectControlsInFrame(page.getByRole('link', { name: /查看预留明细/ }), '.fund-details');
  });
  await page.getByRole('link', { name: /查看预留明细/ }).click();
  await expect(page).toHaveURL(/rewards\?reserved=1/);
  const reserved = page.getByRole('switch', { name: '只看仍占用专款的奖励' });
  const history = page.locator('#reward-history');
  await expect(reserved).toBeChecked();
  await expect(history).toBeFocused();
  await expect(history.getByText('新春团圆礼', { exact: true })).toBeVisible();
  await expect(history.locator('.reward-hold')).toContainText('10');
  const filter = history.getByText('只看仍占用专款的奖励', { exact: true });
  await expect(filter).toBeInViewport({ ratio: 1 });
  await expect(history.getByText('新春团圆礼', { exact: true })).toBeInViewport();
  await shot('reserved');
  await page.getByRole('textbox', { name: '奖励名称', exact: true }).fill('保留的派发草稿');
  await filter.click();
  await expect(reserved).not.toBeChecked();
  await expect(page.getByRole('textbox', { name: '奖励名称', exact: true })).toHaveValue(
    '保留的派发草稿',
  );
  await page.getByRole('textbox', { name: '奖励名称', exact: true }).clear();
  await filter.click();
  await history.getByRole('link', { name: '查看专款余额' }).click();
  await expect(overview).toBeVisible();
  await phase('退回平台', '90', '退回未承诺的经费');
  const confirm = sheet.getByRole('button', { name: '确认退回平台', exact: true });
  await expect(confirm).toBeDisabled();
  await sheet.getByRole('button', { name: '全部退回' }).click();
  await expect(confirm).toBeEnabled();
  await shot('return');
  await confirm.click();
  await expect(sheet).toBeHidden();
  expect(await read()).toMatchObject({
    fund_milli: '10000',
    reserved_milli: '10000',
    available_milli: '0',
  });
  await page.getByRole('link', { name: /查看这笔流水/ }).click();
  await expect(page).toHaveURL(/kind=fund_return/);
  await expect(page.getByText(/退回未承诺的经费/).first()).toBeVisible({ timeout: 25000 });
  await expect(page.locator('.audit-operation[open] > summary')).toBeFocused();
  await shot('ledger', true);
  await page.goto(origin + '/credit-fund');
  // Both the preview and the persisted balance must tolerate a platform deficit.
  const final = await read();
  const amount = BigInt(final.platform_game_milli) + 1000000n;
  await phase(
    '销毁',
    String(amount / 1000n) + '.' + String(amount % 1000n).padStart(3, '0'),
    '收回未用游戏积分',
  );
  await sheet.getByRole('radio').nth(1).focus();
  await page.keyboard.press('Space');
  await expect(sheet.locator('.fund-preview')).toContainText('赤字');
  await shot('deficit');
  await submit('销毁');
  await expect(overview).toContainText('赤字');
  expect((await read()).platform_game_milli).toBe('-1000000');
  await page.getByRole('link', { name: /查看积分审计/ }).click();
  await page.getByRole('tab', { name: '按业务查' }).click();
  const pair = page.locator('.audit-pair');
  const general = pair.getByRole('button', { name: /平台积分与专款 · 通用积分/ });
  const game = pair.getByRole('button', { name: /平台积分与专款 · 游戏积分/ });
  await expect(general).toBeVisible();
  await expect(game).toBeVisible();
  await withEnlargedView(page, 320, 'text', async () => {
    await assertReadableSelection(page.getByRole('combobox', { name: '资产', exact: true }));
    await expectControlsInFrame(pair.locator('button'), '.credit-comparison');
    const all = page.locator('.credit-comparison').getByRole('button', { name: /查看全部操作/ });
    await expectSingleLineActions(all.getByText('查看全部操作', { exact: true }));
    await expectControlsInFrame(
      page.locator('.credit-comparison .nb-seg label'),
      '.credit-comparison',
    );
    const sort = pair.getByRole('button', { name: '游戏积分', exact: true });
    await sort.click();
    await expect(sort.locator('..')).toHaveAttribute('aria-sort', 'descending');
    await pair.getByRole('button', { name: '通用积分', exact: true }).click();
  });
  await general.scrollIntoViewIfNeeded();
  await shot('comparison-mobile', true);
  await general.click();
  await expect(
    page.getByRole('button', { name: /平台积分与专款 · 退回平台/ }).first(),
  ).toBeVisible();
  await page.getByRole('button', { name: /返回两种积分对照/ }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(game).toBeVisible();
  await shot('comparison', true);
  await game.click();
  await page
    .getByRole('button', { name: /平台积分与专款 · 销毁平台持有/ })
    .first()
    .click();
  await expect(page).toHaveURL(/asset=game/);
  await expect(page).toHaveURL(/kind=platform_retire/);
  const line = page.locator('.audit-operation').first();
  const credits = (amount / 1000n).toLocaleString('en-US');
  const fraction = String(amount % 1000n)
    .padStart(3, '0')
    .replace(/0+$/, '');
  await expect(line).toContainText('-' + credits + (fraction ? '.' + fraction : '') + ' 游戏积分');
  await expect(line).toContainText('流通0 游戏积分');
  await line.locator('summary').click();
  await expect(line).toContainText('收回未用游戏积分');
  await withEnlargedView(page, 320, 'text', async () => {
    const receipt = line.locator(':scope > summary');
    await expectSingleLineActions(receipt.locator('.credit-number'), 2);
    await expectSingleLineActions(receipt.locator('.audit-entry-user'));
    await expectControlsInFrame(line.locator('td .credit-number'), '.audit-operation');
    await receipt.press('Space');
    await expect(line.locator('table')).toHaveCount(0);
    await receipt.press('Enter');
    await expect(line.locator('table')).toBeVisible();
  });

  // A replay can leave a request trace but only one successful credit change.
  const log = origin + '/admin/api/management-operations';
  const headers = { Origin: origin };
  const list = await context.request.get(
    log + '?domain=credit-fund&view=operations&page=1&page_size=20',
    { headers },
  );
  expect(list.status()).toBe(200);
  type Operation = { id: string; action: string; outcome: string };
  const ops: Operation[] = (await list.json()).operations;
  const succeeded = ops.filter((o) => o.outcome === 'succeeded');
  for (const action of ['issue', 'exchange', 'deposit', 'return', 'retire']) {
    expect(
      succeeded.filter((o) => o.action === action),
      action,
    ).toHaveLength(1);
  }
  const details = async (action: string) => {
    const op = succeeded.find((o) => o.action === action)!;
    const res = await context.request.get(log + '/' + op.id + '/items?page=1&page_size=20', {
      headers,
    });
    expect(res.status()).toBe(200);
    const result = await res.json();
    expect(result.items).toHaveLength(1);
    expect(result.items[0].details?.related ?? []).toHaveLength(0);
    expect(result.items[0]).toMatchObject({
      action,
      target_kind: 'credit_fund',
      outcome: 'succeeded',
    });
    return result.items[0].changes;
  };
  const exchange = await details('exchange');
  expect(exchange).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'platform_general_milli',
        before: issued.platform_general_milli,
        after: exchanged.platform_general_milli,
      }),
      expect.objectContaining({
        field: 'platform_game_milli',
        before: issued.platform_game_milli,
        after: exchanged.platform_game_milli,
      }),
    ]),
  );
  expect(JSON.stringify(exchange)).not.toContain('统一兑换活动预算');
  const rewards = await context.request.get(
    log + '?domain=rewards&view=operations&page=1&page_size=20',
    { headers },
  );
  expect(rewards.status()).toBe(200);
  const created = (await rewards.json()).operations.find(
    (o: { correlation_id?: string }) => o.correlation_id === campaign.id,
  );
  expect(created).toBeDefined();
  const result = await context.request.get(log + '/' + created.id + '/items?page=1&page_size=20', {
    headers,
  });
  expect(result.status()).toBe(200);
  expect((await result.json()).items[0].changes).toContainEqual(
    expect.objectContaining({ field: 'funding', after: 'fund' }),
  );
  expect(await details('settings')).toEqual([
    expect.objectContaining({ field: 'cap_milli', before: '200125', after: '201125' }),
  ]);
  const rejected = ops.find((o) => o.action === 'issue' && o.outcome === 'rejected');
  expect(rejected).toBeDefined();
  await page.goto(origin + '/management-operations?mh_view=operations');
  const scope = page.getByRole('combobox', { name: '管理范围', exact: true });
  await scope.selectOption({ label: '平台积分与专款' });
  await expect(page).toHaveURL(/mh_domain=credit-fund/);
  await expect(
    page.locator('.management-history [title="credit-fund · issue"]:visible'),
  ).toHaveCount(2);
  const filters = page.getByRole('form', { name: '查找记录' });
  const input = filters.getByRole('searchbox');
  const submitSearch = filters.getByRole('button', { name: '搜索', exact: true });
  const bottom = async (locator: typeof input) =>
    locator.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(Math.abs((await bottom(input)) - (await bottom(submitSearch)))).toBeLessThanOrEqual(1);
  await shot('history');
  const more = filters.locator('summary').filter({ hasText: '更多筛选' });
  await more.click();
  await expect(filters.getByLabel('操作人 ID')).toBeVisible();
  await shot('history-filters');
  await more.click();
  const logTable = page.getByRole('table', { name: '逐次操作' });
  const firstLog = logTable.getByRole('button', { name: /^详情 · / }).first();
  const oldWidth = await logTable.evaluate((el) => el.clientWidth);
  await firstLog.click();
  await expect(sheet.getByRole('link', { name: '平台积分与专款' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: '上一条记录' })).toBeDisabled();
  const link = page.url();
  expect(
    await page
      .locator('.management-history .nb-table:visible')
      .first()
      .evaluate((el) => el.clientWidth),
  ).toBe(oldWidth);
  const receiptLink = sheet.getByRole('link', { name: /查看这笔流水/ });
  await expect(receiptLink).toBeVisible();
  await shot('history-detail');
  await receiptLink.click();
  await expect(page).toHaveURL(/asset=game&channel=treasury&kind=platform_retire/);
  await expect(page).not.toHaveURL(/op_/);
  const retired = page.locator('.audit-operation[open]');
  await expect(retired).toContainText('收回未用游戏积分');
  await expect(retired.locator('summary').first()).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(link);
  await expect(receiptLink).toBeVisible();
  await sheet.getByText('事件 ID 与操作标识').click();
  await expect(sheet.getByText('credit-fund', { exact: true })).toBeVisible();
  await sheet.getByRole('button', { name: '下一条记录' }).click();
  await expect(page).not.toHaveURL(link);
  await expect(sheet.getByRole('link', { name: '平台积分与专款' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sheet).toBeInViewport();
  await expect(receiptLink).toBeVisible();
  await shot('history-mobile');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(scope).toHaveValue('credit-fund');
  await expect(page).not.toHaveURL(/mh_detail/);
  await firstLog.click();
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(firstLog).toBeFocused();

  // Default values follow refreshes, edited amounts do not. Re-focusing
  // the page cannot turn an untouched setting into a write.
  await page.goto(origin + '/credit-fund');
  await button('设置专款上限').click();
  const cap = sheet.locator('input[inputmode=decimal]');
  const saveCap = sheet.getByRole('button', { name: '确认设置专款上限' });
  const otherTab = async (amount: string) => {
    const response = await context.request.post(path, {
      headers: { Origin: origin, 'Idempotency-Key': randomUUID() },
      data: {
        revision: (await read()).revision,
        action: 'settings',
        cap_milli: amount,
        retain_bp: 1275,
      },
    });
    expect(response.status()).toBe(200);
    const updated = page.waitForResponse((r) => r.url() === path && r.request().method() === 'GET');
    await page.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
    );
    await updated;
  };
  await otherTab('300000');
  await expect(cap).toHaveValue('300');
  await expect(saveCap).toBeDisabled();
  await cap.fill('400');
  await otherTab('301000');
  await expect(review).toBeVisible();
  await expect(cap).toHaveValue('400');
  await expect(saveCap).toBeDisabled();
  await sheet.getByRole('button', { name: '取消' }).click();
  expect(await read()).toMatchObject({ cap_milli: '301000' });

  // The campaign vanishes from the reservations list after another tab
  // pauses it. A title edit must not silently re-enable the code.
  await page.goto(origin + '/rewards?reserved=1#reward-history');
  await button('调整设置').first().click();
  const title = dialog.getByRole('textbox', { name: '奖励名称', exact: true });
  const saveCode = dialog.getByRole('button', { name: '保存', exact: true });
  await title.fill('新春团圆礼 · 已核对');
  await expect(saveCode).toBeEnabled();
  const rewardURL = origin + '/admin/api/rewards';
  const findCode = async () => {
    const res = await context.request.get(rewardURL + '?campaign_id=' + campaign.id, { headers });
    expect(res.status()).toBe(200);
    return (await res.json()).items[0];
  };
  const second = await context.newPage();
  try {
    await second.emulateMedia({ reducedMotion: 'reduce' });
    await second.goto(origin + '/rewards?reserved=1#reward-history');
    const reservations = second.locator('#reward-history');
    const listed = reservations.getByText('新春团圆礼', { exact: true });
    await expect(listed).toBeVisible();
    await reservations.getByRole('button', { name: '停用', exact: true }).click();
    const confirmOff = second.getByRole('alertdialog');
    await confirmOff.getByRole('button', { name: '停用', exact: true }).click();
    await expect(confirmOff).toBeHidden();
    await expect(listed).toHaveCount(0);
    expect(await findCode()).toMatchObject({ enabled: false, reserved_milli: '0' });
    expect(await read()).toMatchObject({ reserved_milli: '0', available_milli: '10000' });
  } finally {
    await second.close();
  }
  await expect(title).toHaveValue('新春团圆礼 · 已核对');
  await saveCode.click();
  await dialog.getByRole('button', { name: '保留改动并核对' }).click();
  await expect(title).toHaveValue('新春团圆礼 · 已核对');
  await expect(dialog).toContainText('停用');
  await saveCode.click();
  await expect(dialog).toBeHidden();
  await expect(history.getByRole('status').filter({ hasText: '已保存' })).toBeInViewport();
  expect(await findCode()).toMatchObject({
    title: '新春团圆礼 · 已核对',
    enabled: false,
    reserved_milli: '0',
  });
  expect(await read()).toMatchObject({ reserved_milli: '0', available_milli: '10000' });

  // Activity accounts remain independent. Start from the actual Activities
  // page and follow the receipt to the original transfer in the ledger.
  await page.goto(origin + '/activities#pools');
  await page.getByRole('link', { name: '调配低保池', exact: true }).click();
  await expect(page).toHaveURL(/credit-fund#welfare/);
  await expect(page.locator('#welfare')).toBeInViewport();
  const prior = await read();
  const beforeWelfare = BigInt(prior.welfare.balance_milli);
  const beforeGeneral = BigInt(prior.platform_general_milli);
  await page.setViewportSize({ width: 1280, height: 720 });
  await phase('拨入低保池', '23.456', '月初补充低保');
  await expect(sheet.locator('.fund-preview')).toContainText('低保池');
  await expect(sheet.locator('.fund-preview')).toContainText('平台通用积分');
  await expect(sheet.getByText(/平台赤字将增加/)).toBeInViewport({ ratio: 1 });
  await shot('pool-preview');
  await submit('拨入低保池');
  await page.setViewportSize({ width: 1440, height: 1000 });
  expect(await read()).toMatchObject({
    platform_general_milli: String(beforeGeneral - 23456n),
    platform_game_milli: prior.platform_game_milli,
    welfare: { balance_milli: String(beforeWelfare + 23456n) },
    thursday: { balance_milli: prior.thursday.balance_milli },
    fund_milli: prior.fund_milli,
  });
  await page.getByRole('link', { name: /查看这笔流水/ }).click();
  await expect(page).toHaveURL(/kind=pool_transfer/);
  const transfer = page.locator('.audit-operation[open]');
  await expect(transfer).toContainText('月初补充低保', { timeout: 25000 });
  await expect(transfer.locator('summary')).toContainText('平台 → 低保池');
  await shot('pool-ledger', true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      transfer
        .locator('.audit-source code')
        .nth(1)
        .evaluate((id) => {
          const range = document.createRange();
          range.selectNodeContents(id);
          return new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size;
        }),
    )
    .toBe(1);
  await page.goto(origin + '/credit-fund#welfare');
  await expect(button('低保池转回平台')).toBeEnabled();
  await shot('activity-pools-mobile', true);
  // The same administrator has the entire balance filled in on a second tab.
  const pendingReturn = await context.newPage();
  try {
    await pendingReturn.emulateMedia({ reducedMotion: 'reduce' });
    await pendingReturn.goto(origin + '/credit-fund#welfare');
    await pendingReturn.getByRole('button', { name: '低保池转回平台' }).click();
    const openForm = pendingReturn.getByRole('dialog');
    await openForm.getByRole('button', { name: '填入当前余额' }).click();
    await openForm.getByLabel('操作原因').fill('本期低保结余');
    const drafted = openForm.locator('input[inputmode=decimal]');
    const oldAmount = await drafted.inputValue();
    const confirmReturn = openForm.getByRole('button', { name: '确认低保池转回平台' });
    await expect(confirmReturn).toBeEnabled();
    await phase('低保池转回平台', '23.456', '复原本次试拨');
    await submit('低保池转回平台');
    const fresh = pendingReturn.waitForResponse(
      (r) => r.url() === path && r.request().method() === 'GET',
    );
    await pendingReturn.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
    );
    expect((await fresh).ok()).toBe(true);
    await expect(openForm.getByText('转回的积分不能超过奖池余额。')).toBeVisible();
    await expect(drafted).toHaveValue(oldAmount);
    await expect(confirmReturn).toBeDisabled();
    await expect(openForm.getByLabel('操作原因')).toHaveValue('本期低保结余');
    expect(await read()).toMatchObject({
      platform_general_milli: prior.platform_general_milli,
      welfare: { balance_milli: prior.welfare.balance_milli },
    });
  } finally {
    await pendingReturn.close();
  }
  await expect(button('拨入周四池')).toBeEnabled();
  await phase('拨入周四池', '1', '周四开场');
  await submit('拨入周四池');
  const thursday = await read();
  expect(thursday).toMatchObject({
    platform_general_milli: String(beforeGeneral - 1000n),
    welfare: { balance_milli: String(beforeWelfare) },
    thursday: { balance_milli: String(BigInt(prior.thursday.balance_milli) + 1000n) },
    fund_milli: prior.fund_milli,
  });
  if (thursday.thursday.can_out) {
    await phase('周四池转回平台', '1', '复原周四开场');
    await submit('周四池转回平台');
    expect((await read()).platform_general_milli).toBe(prior.platform_general_milli);
  } else await expect(button('周四池转回平台')).toBeDisabled();
  await page.setViewportSize({ width: 1440, height: 1000 });

  // Revoked access is different from an ordinary refresh failure.
  await page.goto(origin + '/credit-fund');
  await expect(overview).toBeVisible();
  await page.route(path, (route) =>
    route.fulfill({
      status: 401,
      json: { error: { code: 'unauthorized', message: 'Session closed' } },
    }),
  );
  await page.locator('.fund-toolbar').getByRole('button', { name: '刷新' }).click();
  await expect(page.locator('input[type=password]')).toBeVisible();
  await expect(overview).toHaveCount(0);
});
