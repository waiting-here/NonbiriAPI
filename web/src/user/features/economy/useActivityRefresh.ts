import { useEffect, useState } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { elapsedClock } from '@shared/operations/elapsedClock';
import type { ActivitiesSnapshot } from './types';

export interface ActivityRefresh {
  pending: boolean;
  retry: () => void;
}

type ActivityRead = Pick<
  UseQueryResult<ActivitiesSnapshot>,
  'data' | 'dataUpdatedAt' | 'isFetching' | 'refetch'
>;

export function useActivityRefresh({
  data,
  dataUpdatedAt,
  isFetching,
  refetch,
}: ActivityRead): ActivityRefresh | undefined {
  const [expired, setExpired] = useState<string>();
  const target = data?.refreshAt;
  const now = data?.thursday.serverNow;
  const version = `${dataUpdatedAt}/${now}/${target}`;

  useEffect(() => {
    if (target === undefined || now === undefined || target <= now) return;
    const duration = (target - now) * 1000;
    const elapsed = elapsedClock(dataUpdatedAt);
    let timer: number | undefined;
    let requested = false;
    const check = () => {
      window.clearTimeout(timer);
      const remaining = duration - elapsed();
      if (requested || document.hidden) return;
      if (remaining > 0) {
        timer = window.setTimeout(check, Math.min(Math.ceil(remaining), 2_147_483_647));
        return;
      }
      requested = true;
      setExpired(version);
      void refetch({ cancelRefetch: false });
    };
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
  }, [dataUpdatedAt, now, refetch, target, version]);

  if (expired !== version) return;
  return { pending: isFetching, retry: () => void refetch({ cancelRefetch: false }) };
}
