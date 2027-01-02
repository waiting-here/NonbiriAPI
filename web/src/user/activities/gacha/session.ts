import type { QueryClient } from '@tanstack/react-query';
import { stationSessionWrite, StationSessionChangedError } from '@shared/charityManagement';
import { ApiError } from '@shared/query/http';

export function isGachaAccountChange(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.code === 'refresh_required';
}

export async function withGachaAccount<T>(
  client: QueryClient,
  account: string | undefined,
  request: (headers: Record<string, string>) => Promise<T>,
): Promise<T> {
  const key = ['user', 'session'] as const;
  const owner = () => client.getQueryData<{ user: { id: string } }>(key)?.user.id;
  if (!account || owner() !== account) throw new StationSessionChangedError();
  try {
    return await stationSessionWrite(client, 'steward', () =>
      request({ 'X-Expected-User-ID': account }),
    );
  } catch (error) {
    // Another tab can replace the cookie without updating this tab's query cache.
    if (isGachaAccountChange(error) && owner() === account) {
      void client.invalidateQueries({ queryKey: key, exact: true });
    }
    throw error;
  }
}
