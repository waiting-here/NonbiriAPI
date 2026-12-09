import type { QueryClient, QueryFilters } from '@tanstack/react-query';
import { coreKeys, coreSessionMatchesAccount, storeConfirmedResource } from '../queries';
import type { NumberedPage } from '../pageTypes';
import { isOutcomeUnknown } from '../request';
import type { EndpointKey } from '../types';
import { connectionKeys } from './ResourceList';
import type { Credential, ServiceKeyMatrix } from './types';

function removeFromCachedPages<T>(
  client: QueryClient,
  filters: QueryFilters,
  removed: (row: T) => boolean,
  removal: 'single' | 'bulk' = 'single',
) {
  void client.cancelQueries(filters);
  for (const query of client.getQueryCache().findAll(filters)) {
    const page = query.state.data as NumberedPage<T> | undefined;
    if (!page || (query.state.error && !isOutcomeUnknown(query.state.error))) continue;
    const data = page.data.filter((row) => !removed(row));
    const removedCount = page.data.length - data.length;
    if (!removedCount) continue;

    const { pagination } = page;
    const observed = BigInt(pagination.total_items);
    const remaining = observed - BigInt(removedCount);
    if (!data.length && (pagination.page !== '1' || remaining > 0n)) {
      query.reset();
      continue;
    }
    // The pages may have been read at different times. A bulk removal only
    // gives an exact new count when this page held the entire list.
    let nextPagination = pagination;
    const entireList = pagination.page === '1' && BigInt(page.data.length) === observed;
    if ((removal === 'single' || entireList) && remaining >= 0n) {
      const last = remaining > 0n ? (remaining - 1n) / BigInt(pagination.page_size) + 1n : 1n;
      nextPagination = { ...pagination, total_items: String(remaining), total_pages: String(last) };
    }
    client.setQueryData(query.queryKey, { ...page, data, pagination: nextPagination });
  }
}

type GrantChange =
  | { kind: 'attach'; grant: EndpointKey }
  | { kind: 'detach'; endpointId: string; keyId: string }
  | { kind: 'purge'; credentialId: string };

export function applyConfirmedGrantChange(
  client: QueryClient,
  accountId: string,
  connectionId: string | null,
  change: GrantChange,
) {
  if (!coreSessionMatchesAccount(client, accountId)) return;
  const root = connectionKeys.root(accountId);
  if (change.kind === 'attach') {
    const grant = change.grant;
    storeConfirmedResource(
      client,
      coreKeys.focusedEndpointKey(accountId, grant.endpoint_id, grant.id),
      grant,
    );
  } else if (change.kind === 'detach') {
    const keys = coreKeys.endpointKeysRoot(accountId, change.endpointId);
    removeFromCachedPages<EndpointKey>(
      client,
      { queryKey: [...keys, 'filters'] },
      (grant) => grant.id === change.keyId,
    );
    client.removeQueries({
      queryKey: coreKeys.focusedEndpointKey(accountId, change.endpointId, change.keyId),
      exact: true,
    });
  } else {
    const keys = [...coreKeys.account(accountId), 'endpoint-keys'];
    const credentialId = change.credentialId;
    removeFromCachedPages<EndpointKey>(
      client,
      {
        queryKey: keys,
        predicate: (q) => q.queryKey[keys.length + 1] === 'filters',
      },
      (key) => key.credential_id === credentialId,
      'bulk',
    );
    const focused = {
      queryKey: keys,
      predicate: (q: { queryKey: readonly unknown[] }) => q.queryKey[keys.length + 1] === 'focused',
    };
    void client.cancelQueries(focused);
    client.removeQueries({
      queryKey: keys,
      predicate: (q) =>
        focused.predicate(q) &&
        (q.state.data as EndpointKey | undefined)?.credential_id === credentialId,
    });
    client.removeQueries({ queryKey: [...root, 'credential', credentialId], exact: true });
    removeFromCachedPages<Credential>(
      client,
      {
        queryKey: connectionId ? [...root, connectionId] : root,
        predicate: (q) =>
          q.queryKey[root.length + 1] === 'connection-credentials' ||
          q.queryKey[root.length + 1] === 'credential-picker',
      },
      (credential) => credential.id === credentialId,
    );
  }
  const matrices = {
    queryKey: connectionId ? [...root, connectionId, 'key-matrix'] : root,
    predicate: (q: { queryKey: readonly unknown[] }) => q.queryKey.at(-1) === 'key-matrix',
  };
  void client.cancelQueries(matrices);
  for (const q of client.getQueryCache().findAll(matrices)) {
    const previous = q.state.data as ServiceKeyMatrix | undefined;
    if (!previous || previous.paged || (q.state.error && !isOutcomeUnknown(q.state.error)))
      continue;
    const keep = (grant: EndpointKey) =>
      change.kind === 'purge'
        ? grant.credential_id !== change.credentialId
        : change.kind !== 'detach' || grant.id !== change.keyId;
    const credentials = previous.credentials
      .filter((row) => change.kind !== 'purge' || row.id !== change.credentialId)
      .map((row) => {
        if (change.kind === 'attach') {
          if (
            row.id !== change.grant.credential_id ||
            row.grants.some((grant) => grant.id === change.grant.id)
          )
            return row;
          return { ...row, grants: [...row.grants, change.grant] };
        }
        const grants = row.grants.filter(keep);
        return grants.length === row.grants.length ? row : { ...row, grants };
      });
    const orphans = previous.orphaned_endpoint_keys.filter(keep);
    if (
      credentials.length !== previous.credentials.length ||
      credentials.some((row, i) => row !== previous.credentials[i]) ||
      orphans.length !== previous.orphaned_endpoint_keys.length
    ) {
      client.setQueryData(q.queryKey, {
        ...previous,
        credentials,
        orphaned_endpoint_keys: orphans,
      });
    }
  }
}
