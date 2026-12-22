import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { fetchAdminClock } from '@shared/time';
import { nextThursdaySchedule } from '../operations/thursdaySchedule';

export function useScheduleClock(
  account: string,
  enabled: boolean,
  opensAt?: number,
  closesAt?: number,
) {
  const clock = useQuery({
    queryKey: ['admin', 'thursday-clock', account],
    enabled,
    queryFn: ({ signal }) => fetchAdminClock(signal),
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
  const { refetch, error } = clock;
  const now = clock.data?.nowMs;
  const next = now === undefined ? null : nextThursdaySchedule(now);
  const nearest = next?.opens_at;
  const active = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    active.current = true;
    const wake = () => {
      if (document.visibilityState !== 'hidden') void refetch({ cancelRefetch: false });
    };
    window.addEventListener('focus', wake);
    window.addEventListener('pageshow', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      active.current = false;
      window.removeEventListener('focus', wake);
      window.removeEventListener('pageshow', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [enabled, refetch]);
  useEffect(() => {
    if (!enabled || now === undefined || !nearest || error) return;
    const boundary = Math.min(
      nearest * 1000,
      ...[opensAt, closesAt].flatMap((t) => (t !== undefined && t * 1000 > now ? [t * 1000] : [])),
    );
    const timer = window.setTimeout(
      () => void refetch({ cancelRefetch: false }),
      Math.max(1, boundary - now),
    );
    return () => window.clearTimeout(timer);
  }, [enabled, now, nearest, opensAt, closesAt, refetch, error]);

  // A background tab can miss all timers. Sample again before submitting,
  // even when the displayed period is still in the future.
  const verify = async () => {
    const result = await refetch({ throwOnError: true });
    if (!active.current || result.isFetching || !result.data)
      throw new Error('Schedule clock unavailable');
    return result.data.nowMs;
  };
  return { now, next, error, verify, refetch, isFetching: clock.isFetching };
}
