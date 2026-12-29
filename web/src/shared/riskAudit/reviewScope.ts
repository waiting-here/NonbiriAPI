import { useDateTimeFormatter } from '@shared/utils/datetime';
import type { RiskRole, Filters } from './api';
import type { RiskCopy } from './copy';

export interface Scope {
  role: RiskRole;
  scopeKey: string;
  c: RiskCopy;
  filters: Filters;
  canManage: boolean;
  canReadUsers: boolean;
  canReadLogs: boolean;
  canReadAccess: boolean;
  canRead: boolean;
}

export function kindLabel(kind: string, c: RiskCopy) {
  return (
    (
      { total: c.total, self: c.self, charity: c.charity, unclassified: c.unclassified } as Record<
        string,
        string
      >
    )[kind] ?? kind
  );
}

export const queryOptions = {
  retry: false,
  gcTime: 0,
  staleTime: 0,
  refetchOnWindowFocus: false,
} as const;

export function useReviewTime() {
  const format = useDateTimeFormatter();
  // When a range wraps, AM or PM belongs with the preceding time.
  return (seconds: number) => format(seconds).replace(/ (?=[AP]M$)/, '\u00a0');
}

export function useStamp() {
  const format = useReviewTime();
  return (n: number | null) => (n !== null && n > 0 ? format(n) : '—');
}
