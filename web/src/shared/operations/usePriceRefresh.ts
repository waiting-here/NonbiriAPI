import { useMemo } from 'react';
import { elapsedClock } from './elapsedClock';
import { useSnapshotRefresh } from './useSnapshotRefresh';

export function priceClock(serverNow: number, receivedAt?: number) {
  const elapsed = elapsedClock(receivedAt);
  return () => serverNow + Math.floor(elapsed() / 1000);
}

/** The list and details opened later share the time of the original read. */
export function usePriceRefresh(
  query: Parameters<typeof useSnapshotRefresh>[0],
  changes: readonly (number | null)[],
) {
  useSnapshotRefresh(query, changes);
  const now = query.data?.serverNow;
  const receivedAt = query.dataUpdatedAt;
  return useMemo(
    () => (now === undefined ? undefined : priceClock(now, receivedAt)),
    [now, receivedAt],
  );
}
