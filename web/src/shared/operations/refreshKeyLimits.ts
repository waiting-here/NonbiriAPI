import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { ApiError, isTemporaryReadError, refetchAuthoritativeQueries } from '../query/http';
import { charityKeys, type CharityRole } from './charity';

export type LimitsRefresh = 'compare' | 'reconcile';

export async function refreshKeyLimits(
  client: QueryClient,
  role: CharityRole,
  reason: LimitsRefresh,
  required: readonly QueryKey[],
): Promise<boolean> {
  if (reason === 'compare') {
    const error = await refetchAuthoritativeQueries(
      client,
      required.map((queryKey) => ({ queryKey })),
    );
    // Those views retain the editor and provide their own retry button.
    if (isTemporaryReadError(error)) return false;
    if (error) throw error;
  } else {
    // A write can affect other open views. Their individual errors should
    // not be interpreted as a failure to reread this key.
    await client.invalidateQueries({ queryKey: charityKeys.root(role) });
  }
  for (const key of required) {
    const entry = client.getQueryState(key);
    if (entry?.error) throw entry.error;
    if (!entry?.data || entry.isInvalidated || entry.fetchStatus === 'paused')
      throw new ApiError('service_unavailable', 'The latest shared limits could not be read.', 503);
  }
  return true;
}
