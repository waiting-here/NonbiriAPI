import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { ApiError } from '../query/http';
import { charityKeys } from './charity';
import { refreshKeyLimits } from './refreshKeyLimits';

it.each(['admin', 'steward'] as const)(
  'separates the %s key and its parent donation from unrelated read errors',
  async (role) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    const root = charityKeys.root(role);
    const detail = [...charityKeys.donation(role, '1'), 'owner'];
    const page = [...root, 'key-pages', 'owner', '1', '1', 20];
    const required = [detail, page];
    const list = [...root, 'donation-pages', 'owner'];
    const offPage = [...root, 'key-pages', 'owner', '1', '2', 20];
    const read = () => vi.fn(async () => ({ revision: '1' }));
    const record = read(),
      keys = read(),
      other = read(),
      earlier = read();
    const stop: Array<() => void> = [];
    try {
      for (const [queryKey, queryFn] of [
        [detail, record],
        [page, keys],
        [list, other],
        [offPage, earlier],
      ] as const) {
        const options = { queryKey, queryFn };
        await client.fetchQuery(options);
        if (queryKey !== offPage) stop.push(new QueryObserver(client, options).subscribe(() => {}));
        queryFn.mockClear();
      }
      const failure = new ApiError('service_unavailable', 'Read failed.', 503);
      other.mockRejectedValue(failure);
      expect(await refreshKeyLimits(client, role, 'compare', required)).toBe(true);
      expect(record).toHaveBeenCalledTimes(1);
      expect(keys).toHaveBeenCalledTimes(1);
      expect(other).not.toHaveBeenCalled();
      expect(earlier).not.toHaveBeenCalled();
      keys.mockResolvedValue({ revision: '2' });
      expect(await refreshKeyLimits(client, role, 'reconcile', required)).toBe(true);
      expect(client.getQueryData(page)).toEqual({ revision: '2' });
      expect(client.getQueryState(list)?.error).toBe(failure);
      expect(other).toHaveBeenCalledTimes(1);
      expect(client.getQueryState(offPage)?.isInvalidated).toBe(true);
      expect(earlier).not.toHaveBeenCalled();
      keys.mockRejectedValue(failure);
      await expect(refreshKeyLimits(client, role, 'reconcile', required)).rejects.toBe(failure);
      expect(await refreshKeyLimits(client, role, 'compare', required)).toBe(false);
      expect(client.getQueryData(page)).toEqual({ revision: '2' });
      const gone = new ApiError('not_found', 'Removed.', 404);
      keys.mockRejectedValue(gone);
      await expect(refreshKeyLimits(client, role, 'compare', required)).rejects.toBe(gone);
    } finally {
      for (const unsubscribe of stop) unsubscribe();
      client.clear();
    }
  },
);
