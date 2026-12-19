import { useEffect, useRef } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { onDeadline } from './elapsedClock';

type Read = Pick<
  UseQueryResult<{ serverNow?: number }>,
  'data' | 'dataUpdatedAt' | 'isEnabled' | 'isPlaceholderData' | 'refetch'
>;

/** A deadline requests another read. It never asserts that a wait has ended. */
export function useSnapshotRefresh(
  { data, dataUpdatedAt, isEnabled, isPlaceholderData, refetch }: Read,
  deadlines: readonly (number | null | undefined)[],
) {
  const now = data?.serverNow ?? dataUpdatedAt / 1000;
  const checked = useRef<number | null>(null);
  let overdue: number | null = null;
  let next: number | null = null;
  for (const time of deadlines) {
    if (time == null || !Number.isFinite(time)) continue;
    if (time <= now) overdue = Math.max(overdue ?? time, time);
    else next = Math.min(next ?? time, time);
  }
  const active = isEnabled && !isPlaceholderData && !!data;
  useEffect(() => {
    if (!active) return;
    // A slow read may already describe the past. Check it once, but don't
    // let a repeated timestamp loop or mask a later deadline in the page.
    const target = overdue !== checked.current && overdue !== null ? overdue : next;
    if (target === null) return;
    return onDeadline((target - now) * 1000, dataUpdatedAt, () => {
      checked.current = target;
      void refetch({ cancelRefetch: false }).catch(() => undefined);
    });
  }, [active, dataUpdatedAt, next, now, overdue, refetch]);
}
