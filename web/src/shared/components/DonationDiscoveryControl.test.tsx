import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { DonationDiscoveryControl } from './DonationDiscoveryControl';
import { DonationKeyCatalogFold } from './DonationKeyCatalogFold';
import { donationKeyCatalogKeys } from '@shared/operations/donationKeyCatalog';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const checking = {
  state: 'checking',
  revision: '9',
  result: null,
  safe_class: 'none',
  count: null,
  observed_at: 1800000000,
};
const accepted = () => json({ operation_id: 'op_' + 'A'.repeat(22), evidence: checking }, 202);
const locked = () => json({ error: { code: 'resource_locked', message: 'Unavailable' } }, 423);

async function fetchOne(responses: Response[]) {
  const fetch = vi.fn(async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected extra request');
    return response;
  });
  vi.stubGlobal('fetch', fetch);
  const view = await renderWithProviders(
    <DonationDiscoveryControl
      role="admin"
      accountId="admin:fixture"
      target={{ donation_id: '7', key_id: '11' }}
    />,
    { station: 'admin', locale: 'en' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
  await view.user.click(screen.getByRole('button', { name: 'Fetch model list' }));
  return { fetch, user: view.user };
}

describe('donation model checks', () => {
  it('explains an already accepted request when a steward cannot read its result', async () => {
    const responses = [
      accepted(),
      json({ error: { code: 'steward_permission_denied', message: 'Permission denied' } }, 403),
    ];
    const request = vi.fn(async () => responses.shift()!);
    vi.stubGlobal('fetch', request);
    const view = await renderWithProviders(
      <DonationDiscoveryControl
        role="steward"
        accountId="3"
        target={{ donation_id: '7', key_id: '11' }}
      />,
      { station: 'user', locale: 'en' },
    );
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '3', username: 'fixture', effective_level: 5 },
    });
    await view.user.click(screen.getByRole('button', { name: 'Fetch model list' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh donated model catalogs');
    expect(screen.getByText(/already accepted/i)).toHaveTextContent('cannot check the result');
    expect(request).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button')).toBeDisabled();
  });
  it.each(['7', null])(
    'refreshes the selected scope once after a batch for donation %s and discards a late catalog',
    async (donationId) => {
      const account = 'admin:fixture';
      const rows = ['11', '12'].map((key_id) => ({ donation_id: '7', key_id }));
      const responses = [
        json({ items: rows, next_cursor: null }),
        ...rows.flatMap(() => [
          accepted(),
          json({ ...checking, state: 'failed', safe_class: 'auth' }),
        ]),
      ];
      const fetch = vi.fn(async () => responses.shift()!);
      vi.stubGlobal('fetch', fetch);
      const { queryClient, user } = await renderWithProviders(
        <DonationDiscoveryControl
          role="admin"
          accountId={account}
          target={{ donation_id: donationId }}
        />,
        { station: 'admin', locale: 'en' },
      );
      queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
      const keys = (who: string, id: string) => [
        donationKeyCatalogKeys.page('admin', who, id, '11', '1', 20, ''),
        ['admin', 'operations', 'donation-uses', who, id, 'admin', 'all'],
      ];
      const inside = keys(account, '7');
      const outside = keys(account, '8');
      const other = keys('admin:other', '7');
      for (const key of [...inside, ...outside, ...other]) queryClient.setQueryData(key, 'old');
      let resolve!: (value: string) => void;
      const delayed = new Promise<string>((finish) => {
        resolve = finish;
      });
      const pending = queryClient
        .fetchQuery({ queryKey: inside[0]!, queryFn: () => delayed, staleTime: 0 })
        .catch(() => undefined);
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      await user.click(screen.getByRole('button', { name: /Fetch models for all/ }));
      await user.click(screen.getByRole('button', { name: 'Start fetching' }));
      expect(await screen.findByText(/2 failed/)).toBeVisible();
      resolve('late');
      await pending;
      expect(queryClient.getQueryData(inside[0]!)).toBe('old');
      for (const key of inside) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      for (const key of outside)
        expect(queryClient.getQueryState(key)?.isInvalidated).toBe(donationId === null);
      for (const key of other) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
      expect(
        invalidate.mock.calls.filter(([filters]) =>
          filters?.queryKey?.includes('donation-key-catalog'),
        ),
      ).toHaveLength(1);
      expect(fetch).toHaveBeenCalledTimes(5);
    },
  );
  it.each(['admin', 'steward'] as const)(
    'refreshes the open %s catalog and earlier groups of the same key after a check',
    async (role) => {
      const admin = role === 'admin';
      const account = admin ? 'admin:fixture' : '3';
      const station = admin ? 'admin' : 'user';
      const root = admin ? ['admin', 'operations'] : ['user'];
      const uses = [...root, 'donation-uses', account, '7'];
      const affected = [
        [...uses, role, ['10', '11']],
        [...uses, role, 'all'],
        donationKeyCatalogKeys.page(role, account, '7', '11', '2', 10, 'previous'),
      ];
      const unrelated = [
        [...uses, role, ['12']],
        [...uses, 'owner', ['11']],
        [...root, 'donation-uses', '9', '7', role, ['11']],
        [...root, 'donation-uses', account, '8', role, ['11']],
        donationKeyCatalogKeys.page(role, account, '7', '12', '1', 10, ''),
        donationKeyCatalogKeys.page(role, '9', '7', '11', '1', 10, ''),
      ];
      let catalogs = 0;
      let starts = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const path = new URL(String(input), 'https://fixture.invalid').pathname;
          if (path.endsWith('/refresh')) {
            ++starts;
            return accepted();
          }
          if (path.endsWith('/discovery'))
            return json({ ...checking, state: 'succeeded', result: 'nonempty', count: '1' });
          if (!path.endsWith('/catalog')) throw new Error('Unexpected request');
          return json({
            sources: [],
            data: [
              {
                model_id: ++catalogs === 1 ? 'previous-model' : 'updated-model',
                display_name: '',
                in_pending_discovery: false,
                in_approved_discovery: true,
                in_donor_manual: false,
                in_charity_manual: false,
              },
            ],
            pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
          });
        }),
      );
      const { queryClient, user } = await renderWithProviders(
        <>
          <DonationDiscoveryControl
            role={role}
            accountId={account}
            target={{ donation_id: '7', key_id: '11' }}
          />
          <DonationKeyCatalogFold role={role} accountId={account} donationId="7" keyId="11" />
        </>,
        { station, locale: 'en' },
      );
      queryClient.setQueryData(
        [station, 'session'],
        admin
          ? { admin: { username: 'fixture' } }
          : { user: { id: account, username: 'fixture', effective_level: 6 } },
      );
      for (const key of [...affected, ...unrelated]) queryClient.setQueryData(key, 'old');
      await user.click(screen.getByText('View models for this key'));
      expect(await screen.findByText('previous-model')).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Fetch model list' }));
      expect(await screen.findByText(/Models fetched \(1\)/)).toBeVisible();
      expect(await screen.findByText('updated-model')).toBeVisible();
      expect(screen.queryByText('previous-model')).toBeNull();
      for (const key of affected) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      for (const key of unrelated)
        expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
      expect(catalogs).toBe(2);
      expect(starts).toBe(1);
    },
  );
  it('shows a safe failure and a way to locate the matching diagnostic without expanding a list', async () => {
    const { fetch } = await fetchOne([
      accepted(),
      json({ ...checking, state: 'failed', safe_class: 'auth', message: 'private detail' }),
    ]);
    expect(await screen.findByText(/permission to list models/i)).toBeVisible();
    expect(screen.getByText(/discovery and activity diagnostics/i)).toBeVisible();
    expect(screen.queryByText(/private detail/)).toBeNull();
    expect(screen.queryByText(/Recent results/)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('explains quota and concurrency only after a confirmed provider limit', async () => {
    const limited = json({ error: { code: 'rate_limited' } }, 429);
    const { fetch, user } = await fetchOne([
      accepted(),
      limited,
      json({ ...checking, state: 'failed', safe_class: 'rate_limit', message: 'private detail' }),
    ]);
    const check = await screen.findByRole('button', { name: 'Check result' });
    expect(screen.queryByText(/provider returned 429/i)).toBeNull();
    await user.click(check);
    expect(
      await screen.findByText(
        /gateway or provider returned 429.*Wait before retrying.*rate.*concurrency.*quota/i,
      ),
    ).toBeVisible();
    expect(screen.queryByText(/private detail/)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(
      vi.mocked(globalThis.fetch).mock.calls.map(([url]) => String(url).split('/').pop()),
    ).toEqual(['refresh', 'discovery', 'discovery']);
  });
  it('shows the confirmed provider limit in a steward batch without fetching again', async () => {
    const responses = [
      json({ items: [{ donation_id: '7', key_id: '11' }], next_cursor: null }),
      accepted(),
      json({ ...checking, state: 'failed', safe_class: 'rate_limit' }),
    ];
    const fetch = vi.fn(async () => responses.shift()!);
    vi.stubGlobal('fetch', fetch);
    const { user, queryClient } = await renderWithProviders(
      <DonationDiscoveryControl role="steward" accountId="3" target={{ donation_id: '7' }} />,
      { station: 'user', locale: 'zh' },
    );
    queryClient.setQueryData(['user', 'session'], {
      user: { id: '3', username: 'fixture', effective_level: 5 },
    });
    await user.click(screen.getByRole('button', { name: '拉取本捐赠全部有效密钥的模型列表' }));
    await user.click(screen.getByRole('button', { name: '开始拉取' }));
    const failures = await screen.findByText(/失败 1/);
    expect(failures).toBeVisible();
    expect(failures.parentElement).toHaveTextContent('成功 0 · 失败 1 · 跳过 0');
    await user.click(screen.getByText(/最近结果/));
    expect(screen.getByRole('listitem')).toHaveTextContent(
      /网关或服务商返回 429.*稍后.*频率.*并发.*额度/,
    );
    expect(screen.getByText(/模型拉取与活动诊断/)).toBeVisible();
    const action = screen.getByRole('button', { name: '拉取本捐赠全部有效密钥的模型列表' });
    await user.click(action);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('listitem')).toBeNull();
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(action).toHaveFocus();
    expect(screen.getByRole('listitem')).toHaveTextContent(/服务商返回 429/);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('keeps the pending donation and key available when a batch read is blocked', async () => {
    const responses = [
      json({ items: [{ donation_id: '7', key_id: '11' }], next_cursor: null }),
      accepted(),
      locked(),
      json({ ...checking, state: 'succeeded', result: 'nonempty', count: '8' }),
    ];
    const fetch = vi.fn(async () => responses.shift()!);
    vi.stubGlobal('fetch', fetch);
    const { user, queryClient } = await renderWithProviders(
      <DonationDiscoveryControl
        role="admin"
        accountId="admin:fixture"
        target={{ donation_id: null }}
      />,
      { station: 'admin', locale: 'en' },
    );
    queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    await user.click(screen.getByRole('button', { name: /Fetch models for all/ }));
    await user.click(screen.getByRole('button', { name: 'Start fetching' }));
    const retry = await screen.findByRole('button', { name: 'Check result and continue' });
    const skip = screen.getByRole('button', { name: 'Skip this result and continue' });
    expect(screen.getByText('Donation 7 · key 11')).toBeVisible();
    expect(retry).toHaveAccessibleDescription('Donation 7 · key 11');
    expect(skip).toHaveAccessibleDescription('Donation 7 · key 11');
    await user.click(retry);
    expect(await screen.findByText(/1 succeeded/)).toBeVisible();
    expect(screen.queryByText('Donation 7 · key 11')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it('does not let a different steward resume the previous discovery', async () => {
    const responses = [accepted(), locked()];
    const fetch = vi.fn(async () => responses.shift()!);
    vi.stubGlobal('fetch', fetch);
    const { user, queryClient } = await renderWithProviders(
      <DonationDiscoveryControl
        role="steward"
        accountId="3"
        target={{ donation_id: '7', key_id: '11' }}
      />,
      { station: 'user', locale: 'en' },
    );
    const session = (id: string) => ({
      user: { id, username: 'steward-' + id, effective_level: 6 },
    });
    queryClient.setQueryData(['user', 'session'], session('3'));
    await user.click(screen.getByRole('button', { name: 'Fetch model list' }));
    const retry = await screen.findByRole('button', { name: 'Check result' });
    expect(retry).toHaveAccessibleDescription('Donation 7 · key 11');
    queryClient.setQueryData(['user', 'session'], session('4'));
    await user.click(retry);
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByText('Donation 7 · key 11')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check result' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('reports a pending stop and refreshes the catalog when the last read completes', async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const responses = [
      json({ items: [{ donation_id: '7', key_id: '11' }], next_cursor: null }),
      accepted(),
      pending,
    ];
    const fetch = vi.fn(async () => responses.shift()!);
    vi.stubGlobal('fetch', fetch);
    const { user, queryClient } = await renderWithProviders(
      <DonationDiscoveryControl role="steward" accountId="3" target={{ donation_id: '7' }} />,
      { station: 'user', locale: 'zh' },
    );
    queryClient.setQueryData(['user', 'session'], {
      user: { id: '3', username: 'fixture', effective_level: 6 },
    });
    const catalog = donationKeyCatalogKeys.page('steward', '3', '7', '11', '1', 20, '');
    queryClient.setQueryData(catalog, 'old');
    const trigger = screen.getByRole('button', { name: '拉取本捐赠全部有效密钥的模型列表' });
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: '开始拉取' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    const stop = screen.getByRole('button', { name: '停止后续拉取' });
    await user.click(stop);
    expect(stop).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('正在等待当前操作结束');
    expect(queryClient.getQueryState(catalog)?.isInvalidated).toBe(false);
    finish(json({ ...checking, state: 'succeeded', result: 'nonempty', count: '9' }));
    expect(await screen.findByText(/批量处理结束/)).toBeVisible();
    expect(queryClient.getQueryState(catalog)?.isInvalidated).toBe(true);
    expect(trigger).toBeEnabled();
    expect(screen.queryByRole('button', { name: '继续拉取' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('explains local eligibility without blaming the provider', async () => {
    const { fetch } = await fetchOne([locked()]);
    expect(await screen.findByText(/catalog source/i)).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(/cannot start this check/i);
    expect(screen.queryByText(/discovery and activity diagnostics/i)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('only checks the accepted result after a temporary read restriction', async () => {
    const { fetch, user } = await fetchOne([
      accepted(),
      locked(),
      json({ ...checking, state: 'succeeded', result: 'nonempty', count: '54' }),
    ]);
    const retry = await screen.findByRole('button', { name: 'Check result' });
    expect(screen.getByRole('button', { name: 'Fetch model list' })).toBeDisabled();
    await user.click(retry);
    await waitFor(() => expect(screen.getByText(/Models fetched \(54\)/)).toBeVisible());
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(
      vi.mocked(globalThis.fetch).mock.calls.map(([url]) => String(url).split('/').pop()),
    ).toEqual(['refresh', 'discovery', 'discovery']);
  });
  it('can stop waiting without reporting a skipped submission or sending it again', async () => {
    const { fetch, user } = await fetchOne([accepted(), locked()]);
    await user.click(await screen.findByRole('button', { name: 'Stop waiting' }));
    expect(screen.getByRole('status')).toHaveTextContent(/outcome is unknown/i);
    expect(screen.getByRole('button', { name: 'Fetch model list' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Check result' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('does not offer result-only polling before acceptance is known', async () => {
    const { fetch } = await fetchOne([json({ error: { code: 'internal' } }, 500)]);
    expect(await screen.findByText(/same request ID/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Check result' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
