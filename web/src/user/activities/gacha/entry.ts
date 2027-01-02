import { useQuery, type QueryClient } from '@tanstack/react-query';
import { withGachaAccount } from './session';
import { apiFetch } from '@shared/query/http';
import { useUserSession } from '../../data';

export interface GachaPoolEntry {
  id: string;
  name: string;
  name_en?: string;
  cover: string;
  featured: string[];
  starts_at: number;
  ends_at: number;
}
export interface GachaEntryState {
  enabled: boolean;
  entered: boolean;
  can_checkin?: boolean;
  can_checkin_limited?: boolean;
  pools: GachaPoolEntry[];
}
export const gachaEntryKey = (account?: string) => ['user', 'gacha-entry', account] as const;

export function getGachaEntry(
  client: QueryClient,
  account: string | undefined,
  signal: AbortSignal,
) {
  return withGachaAccount(client, account, (headers) =>
    apiFetch<GachaEntryState>('/api/gacha/entry', { signal, headers }),
  );
}

export function useGachaEntry() {
  const session = useUserSession();
  return useQuery({
    queryKey: gachaEntryKey(session.data?.user.id),
    queryFn: ({ client, signal, queryKey }) => getGachaEntry(client, queryKey[2], signal),
    enabled: !!session.data?.user.id && !session.error,
    refetchInterval: 30_000,
  });
}
