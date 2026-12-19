import { useQuery, type QueryClient, type QueryFilters } from '@tanstack/react-query';
import { NATIVE_SERVICES } from '@shared/nativeServices';
import { getDonationUses, type UseRole } from './donationUses';
import { collectDonationUses } from './donationUsesReview';

// Even a key with every service enabled must fit entirely in its batch.
const keysPerRead = Math.max(1, Math.floor(100 / NATIVE_SERVICES.length));

export function donationUseBatches(ids: readonly string[]) {
  const batches = new Map<string, readonly string[]>();
  for (let i = 0; i < ids.length; i += keysPerRead) {
    const batch = ids.slice(i, i + keysPerRead);
    for (const id of batch) batches.set(id, batch);
  }
  return batches;
}

export interface KeyUseScope {
  role: UseRole;
  accountId: string;
  donationId: string;
  donationKeyId: string;
  useBatch?: readonly string[] | undefined;
}

function usesPrefix(role: UseRole, accountId: string, donationId: string) {
  const root = role === 'admin' ? ['admin', 'operations'] : ['user'];
  return [...root, 'donation-uses', accountId, donationId];
}

export function refreshKeyUses(
  client: QueryClient,
  { role, accountId, donationId, donationKeyId }: KeyUseScope,
) {
  const filter: QueryFilters = {
    queryKey: usesPrefix(role, accountId, donationId),
    predicate: (query) => {
      const ids = query.queryKey.at(-1);
      return ids === 'all' || (Array.isArray(ids) && ids.includes(donationKeyId));
    },
  };
  // Include older page groupings of this key, but do not make the saved
  // result depend on unrelated groups that may be offline.
  void client.cancelQueries(filter);
  return client.invalidateQueries(filter, { throwOnError: true });
}

export function useDonationUses({
  role,
  accountId,
  donationId,
  donationKeyId,
  useBatch,
  enabled = true,
}: Omit<KeyUseScope, 'donationKeyId'> & {
  donationKeyId?: string | undefined;
  enabled?: boolean;
}) {
  const keyIds = donationKeyId
    ? useBatch?.includes(donationKeyId)
      ? useBatch
      : [donationKeyId]
    : undefined;
  const filter = keyIds?.length === 1 ? keyIds[0] : keyIds;
  return useQuery({
    queryKey: [...usesPrefix(role, accountId, donationId), role, keyIds ?? 'all'],
    queryFn: ({ signal }) =>
      collectDonationUses(
        (page) => getDonationUses(role, donationId, page, 100, '', signal, filter),
        signal,
        { donationId, keyIds },
      ),
    select: (rows) =>
      donationKeyId ? rows.filter((row) => row.donation_key_id === donationKeyId) : rows,
    enabled,
    retry: false,
  });
}
