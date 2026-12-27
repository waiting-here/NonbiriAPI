import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { ApiError, apiFetch } from '@shared/query/http';
import { createGachaPort } from './api';
import { getGachaEntry } from './entry';
import { creditHistoryKeys } from '../../features/credits/queries';
import { gachaSnapshot } from '../../../../test/fixtures/gacha';

vi.mock('@shared/query/http', async (original) => ({
  ...(await original<typeof import('@shared/query/http')>()),
  apiFetch: vi.fn(),
}));
vi.mock('@shared/charityManagement', async (original) => ({
  ...(await original<typeof import('@shared/charityManagement')>()),
  stationSessionWrite: async (
    _client: QueryClient,
    _scope: string,
    request: () => Promise<unknown>,
  ) => request(),
}));

it('sends the displayed account on the entry, activity, history and every action', async () => {
  const client = new QueryClient();
  client.setQueryData(['user', 'session'], { user: { id: '11' } });
  const port = createGachaPort(client, '11');
  const fetch = vi.mocked(apiFetch).mockReset().mockResolvedValue({ snapshot: gachaSnapshot() });
  await getGachaEntry(client, '11', new AbortController().signal);
  await port.load();
  const history = new AbortController();
  await port.history('next', history.signal);
  await port.act({ action: 'enter' }, 'enter-0123456789abcdef');
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    '/api/gacha/entry',
    '/api/gacha/state',
    '/api/gacha/history?cursor=next',
    '/api/gacha/actions',
  ]);
  for (const [, options] of fetch.mock.calls) {
    expect(new Headers(options?.headers).get('X-Expected-User-ID')).toBe('11');
  }
  expect(fetch.mock.calls[2][1]?.signal).toBe(history.signal);
  expect(new Headers(fetch.mock.lastCall?.[1]?.headers).get('Idempotency-Key')).toBe(
    'enter-0123456789abcdef',
  );
  client.setQueryData(['user', 'session'], { user: { id: '22' } });
  await expect(port.load()).rejects.toMatchObject({ stationSessionChanged: true });
  expect(fetch).toHaveBeenCalledTimes(4);
  client.clear();
});

it.each(['refresh_required', 'conflict'])(
  'handles %s without resubmitting the action',
  async (code) => {
    const client = new QueryClient();
    const session = ['user', 'session'];
    client.setQueryData(session, { user: { id: '11' } });
    const error = new ApiError(code, 'Conflict', 409);
    vi.mocked(apiFetch).mockReset().mockRejectedValue(error);
    await expect(
      createGachaPort(client, '11').act({ action: 'check-in' }, 'checkin-0123456789abcdef'),
    ).rejects.toBe(error);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(session)?.isInvalidated).toBe(code === 'refresh_required');
    client.clear();
  },
);

it.each(['bulk-permanent', 'bulk-limited', 'ticket-n', 'ticket-ssr-unlimited'])(
  'refreshes site wallets only for credit-funded redemption: %s',
  async (product) => {
    const client = new QueryClient();
    client.setQueryData(['user', 'session'], { user: { id: 'player' } });
    const historyKey = [...creditHistoryKeys.account('player'), { page: '2' }];
    const otherHistoryKey = [...creditHistoryKeys.account('other-player'), { page: '2' }];
    client.setQueryData(historyKey, { current_balance: '10000' });
    client.setQueryData(otherHistoryKey, { current_balance: '200' });
    vi.mocked(apiFetch).mockResolvedValue({ snapshot: gachaSnapshot() });
    await createGachaPort(client, 'player').act(
      { action: 'redeem', product, revision: 1 },
      'purchase-0123456789abcdef',
    );
    const creditPurchase = product.startsWith('bulk-');
    expect(client.getQueryState(['user', 'session'])?.isInvalidated).toBe(creditPurchase);
    expect(client.getQueryState(historyKey)?.isInvalidated).toBe(creditPurchase);
    expect(client.getQueryState(otherHistoryKey)?.isInvalidated).toBe(false);
    client.clear();
  },
);

it('expires the credit history after a lost response without repeating the purchase', async () => {
  const client = new QueryClient();
  client.setQueryData(['user', 'session'], { user: { id: 'player' } });
  const historyKey = [...creditHistoryKeys.account('player'), { page: '1' }];
  client.setQueryData(historyKey, {});
  const failure = new ApiError('network_error', 'Response lost', 0);
  vi.mocked(apiFetch).mockClear().mockRejectedValue(failure);
  await expect(
    createGachaPort(client, 'player').act(
      { action: 'redeem', product: 'bulk-permanent', revision: 1 },
      'purchase-0123456789abcdef',
    ),
  ).rejects.toBe(failure);
  expect(apiFetch).toHaveBeenCalledTimes(1);
  expect(client.getQueryState(historyKey)?.isInvalidated).toBe(true);
  client.clear();
});
