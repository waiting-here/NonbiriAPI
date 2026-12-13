import { notifyManager, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

const keys = { admin: ['admin', 'session'], user: ['user', 'session'] } as const;

/** Observe the station's authoritative cache entry without changing how it is fetched. */
export function useStationSessionSnapshot<T = unknown>(
  station: keyof typeof keys,
  batchNotifications = false,
) {
  const client = useQueryClient();
  const subscribe = useCallback(
    (notify: () => void) => {
      const notifyLater = notifyManager.batchCalls(notify);
      return client.getQueryCache().subscribe(({ type, query }) => {
        const key = query.queryKey;
        if (key.length !== 2 || key[0] !== station || key[1] !== 'session') return;
        // The first reader can create a query during render. Adding an observer
        // does not change the session. Keep actual edits and removal synchronous.
        if (type === 'added') notifyLater();
        else if (type === 'updated' || type === 'removed') {
          if (batchNotifications) notifyLater();
          else notify();
        }
      });
    },
    [batchNotifications, client, station],
  );
  const snapshot = useCallback(() => client.getQueryState<T>(keys[station]), [client, station]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
