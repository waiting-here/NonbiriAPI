import { useEffect, useState } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { onDeadline } from '@shared/operations/elapsedClock';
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
    return onDeadline(duration, dataUpdatedAt, () => {
      setExpired(version);
      void refetch({ cancelRefetch: false });
    });
  }, [dataUpdatedAt, now, refetch, target, version]);

  if (expired !== version) return;
  return { pending: isFetching, retry: () => void refetch({ cancelRefetch: false }) };
}
