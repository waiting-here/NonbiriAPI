import { useQuery } from '@tanstack/react-query';
import { gameRequest } from './request';

export const WHALE_HOME_STATUSES = [
  'unadopted',
  'foraging',
  'visiting',
  'hungry',
  'needs_keeper_meal',
  'guest_visiting',
  'home_ok',
] as const;

export type WhaleHomeStatus = (typeof WHALE_HOME_STATUSES)[number];

function parseWhaleHomeStatus(value: unknown): WhaleHomeStatus | undefined {
  return typeof value === 'string' && (WHALE_HOME_STATUSES as readonly string[]).includes(value)
    ? (value as WhaleHomeStatus)
    : undefined;
}

export function useWhaleHavenAvailability(enabled: boolean): {
  open: boolean;
  pending: boolean;
  exchangeEnabled: boolean;
  homeStatus?: WhaleHomeStatus;
} {
  const availability = useQuery({
    queryKey: ['user', 'games', 'whale-haven', 'availability'],
    queryFn: async ({ signal }) => {
      const { data } = await gameRequest<{
        enabled: boolean;
        exchange_enabled?: boolean;
        home_status?: unknown;
      }>('/api/games/whale-haven/availability', { signal });
      return {
        open: data?.enabled === true,
        exchangeEnabled: data?.exchange_enabled === true,
        homeStatus: parseWhaleHomeStatus(data?.home_status),
      };
    },
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });
  if (!enabled || !availability.isFetchedAfterMount || !availability.isSuccess) {
    return {
      open: false,
      pending: enabled && !availability.isFetchedAfterMount,
      exchangeEnabled: false,
    };
  }
  return { ...availability.data, pending: false };
}
