import {
  matchQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
  type Query,
  type QueryKey,
} from '@tanstack/react-query';
import { clearManagementSession } from '@shared/charityManagement';
import { ApiError } from '@shared/query/http';
import { useUserSession, userKeys } from '../../data';
import { issuePageKeys } from '../operations/issuePage';
import { donationResourceQueries, economyKeys } from '../economy/queryKeys';
import {
  getBindings,
  getBindingCandidates,
  getCallerKey,
  getCatalog,
  getEndpoint,
  getEndpointCreateOptions,
  getMe,
  getModel,
  listEndpointKeys,
  listEndpoints,
  listModels,
} from './api';
import {
  canonicalCandidateFilters,
  normalizeUserEnvelope,
  validateResourceId,
  type CanonicalCandidateFilters,
} from './normalizers';
import type {
  CallerKeyAuthority,
  BindingsResponse,
  CandidateFilters,
  ExplicitLanguage,
  ManualUpdateResponse,
  Model,
  Page,
  UserProfile,
  EndpointCreateOptions,
} from './types';

export const coreKeys = {
  all: ['user', 'core'] as const,
  session: ['user', 'session'] as const,
  account: (accountId: string) => ['user', 'core', 'account', accountId] as const,
  me: (accountId: string) => ['user', 'core', 'account', accountId, 'me'] as const,
  endpointsRoot: (accountId: string) =>
    ['user', 'core', 'account', accountId, 'endpoints'] as const,
  endpoints: (accountId: string, cursor?: string) =>
    ['user', 'core', 'account', accountId, 'endpoints', cursor ?? 'first'] as const,
  endpointCreateOptions: (accountId: string) =>
    ['user', 'core', 'account', accountId, 'endpoint-create-options'] as const,
  endpoint: (accountId: string, endpointId: string) =>
    ['user', 'core', 'account', accountId, 'endpoint', endpointId] as const,
  endpointKeysRoot: (accountId: string, endpointId: string) =>
    ['user', 'core', 'account', accountId, 'endpoint-keys', endpointId] as const,
  focusedEndpointKey: (accountId: string, endpointId: string, keyId: string) =>
    [...coreKeys.endpointKeysRoot(accountId, endpointId), 'focused', keyId] as const,
  endpointKeys: (accountId: string, endpointId: string, cursor?: string) =>
    ['user', 'core', 'account', accountId, 'endpoint-keys', endpointId, cursor ?? 'first'] as const,
  catalogRoot: (accountId: string, endpointId: string, keyId: string) =>
    ['user', 'core', 'account', accountId, 'catalog', endpointId, keyId] as const,
  catalog: (accountId: string, endpointId: string, keyId: string, cursor?: string) =>
    [
      'user',
      'core',
      'account',
      accountId,
      'catalog',
      endpointId,
      keyId,
      cursor ?? 'first',
    ] as const,
  modelsRoot: (accountId: string) => ['user', 'core', 'account', accountId, 'models'] as const,
  models: (accountId: string, cursor?: string) =>
    ['user', 'core', 'account', accountId, 'models', cursor ?? 'first'] as const,
  model: (accountId: string, modelId: string) =>
    ['user', 'core', 'account', accountId, 'model', modelId] as const,
  bindings: (accountId: string, modelId: string) =>
    ['user', 'core', 'account', accountId, 'bindings', modelId] as const,
  candidatesRoot: (accountId: string, modelId: string) =>
    ['user', 'core', 'account', accountId, 'binding-candidates', modelId] as const,
  candidates: (accountId: string, modelId: string, filters: CanonicalCandidateFilters) =>
    [
      'user',
      'core',
      'account',
      accountId,
      'binding-candidates',
      modelId,
      filters.endpointId ?? '',
      filters.keyId ?? '',
      filters.source ?? '',
      filters.query ?? '',
      filters.cursor ?? '',
      filters.limit ?? 50,
    ] as const,
  callerKey: (accountId: string) => ['user', 'core', 'account', accountId, 'caller-key'] as const,
  endpointRoutingRoot: (accountId: string, endpointId: string) =>
    ['user', 'core', 'account', accountId, 'endpoint-routing', endpointId] as const,
  endpointRoutingAll: (accountId: string) =>
    ['user', 'core', 'account', accountId, 'endpoint-routing'] as const,
  endpointRouting: (accountId: string, endpointId: string, keyIds: readonly string[]) =>
    [
      'user',
      'core',
      'account',
      accountId,
      'endpoint-routing',
      endpointId,
      ...[...keyIds].sort(),
    ] as const,
  home: (accountId: string, capability: 'checkin' | 'game-checkin' | 'games' | 'announcements') =>
    ['user', 'core', 'account', accountId, 'home', capability] as const,
};

export interface CoreSessionBoundary {
  accountId: string;
  /** Present only when the shared cache already contains the strict beta.1 envelope. */
  profile?: UserProfile;
}

export function coreSessionAccountId(value: unknown): string | null {
  if (value === null) return null;
  if (value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError('invalid_response', 'The server returned an invalid session identity.', 200);
  }
  const user = (value as Record<string, unknown>).user;
  if (user === null || typeof user !== 'object' || Array.isArray(user)) {
    throw new ApiError('invalid_response', 'The server returned an invalid session identity.', 200);
  }
  try {
    return validateResourceId((user as Record<string, unknown>).id as string, 'user id');
  } catch {
    throw new ApiError('invalid_response', 'The server returned an invalid session identity.', 200);
  }
}

export function normalizeCoreSessionBoundary(value: unknown): CoreSessionBoundary | null {
  const accountId = coreSessionAccountId(value);
  if (accountId === null) return null;
  try {
    const profile = normalizeUserEnvelope(value).user;
    return { accountId, profile };
  } catch {
    // The existing shell still owns a narrower session projection. H1 only
    // consumes its identity and obtains the strict profile from GET /api/me.
    return { accountId };
  }
}

// Stop an older in-flight detail read before publishing the confirmed server projection.
export function storeConfirmedResource<T>(client: QueryClient, key: QueryKey, value: T): void {
  const previous = client.getQueryData<T>(key);
  // Concurrent editors can receive an older success after a newer one.
  if (previous && value && typeof previous === 'object' && typeof value === 'object') {
    for (const field of ['revision', 'binding_revision'] as const) {
      const before = (previous as Record<string, unknown>)[field];
      const after = (value as Record<string, unknown>)[field];
      if (
        typeof before === 'string' &&
        typeof after === 'string' &&
        (before.length > after.length || (before.length === after.length && before > after))
      )
        return;
    }
  }
  void client.cancelQueries({ queryKey: key, exact: true });
  client.setQueryData<T>(key, value);
}

export function coreSessionMatchesAccount(queryClient: QueryClient, accountId: string): boolean {
  try {
    return coreSessionAccountId(queryClient.getQueryData(coreKeys.session)) === accountId;
  } catch {
    return false;
  }
}

export function currentCoreSessionLanguage(queryClient: QueryClient): ExplicitLanguage | null {
  const current = queryClient.getQueryData(coreKeys.session);
  if (current === null || typeof current !== 'object') return null;
  const user = (current as Record<string, unknown>).user;
  if (user === null || typeof user !== 'object' || Array.isArray(user)) return null;
  const language = (user as Record<string, unknown>).lang;
  return language === 'zh' || language === 'en' ? language : null;
}

export function coreSessionLanguage(
  queryClient: QueryClient,
  accountId: string,
): ExplicitLanguage | null {
  return coreSessionMatchesAccount(queryClient, accountId)
    ? currentCoreSessionLanguage(queryClient)
    : null;
}

export function updateCoreSessionLanguage(
  queryClient: QueryClient,
  accountId: string,
  language: ExplicitLanguage,
): boolean {
  const current = queryClient.getQueryData(coreKeys.session);
  if (
    !coreSessionMatchesAccount(queryClient, accountId) ||
    current === null ||
    typeof current !== 'object'
  ) {
    return false;
  }
  const record = current as Record<string, unknown>;
  const user = record.user as Record<string, unknown>;
  queryClient.setQueryData(coreKeys.session, {
    ...record,
    user: { ...user, lang: language },
  });
  return true;
}

export function useCoreSession(enabled = true) {
  return useUserSession(enabled, normalizeCoreSessionBoundary);
}

export function useCoreMe(accountId: string, enabled = true) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: coreKeys.me(accountId),
    queryFn: async ({ signal }) => {
      const envelope = await getMe(signal);
      if (envelope.user.id !== accountId) {
        throw new ApiError(
          'invalid_response',
          'The server returned a different user profile.',
          200,
        );
      }
      if (envelope.user.discord_access && !signal.aborted) {
        void queryClient.refetchQueries(
          { queryKey: coreKeys.session, exact: true },
          { cancelRefetch: false },
        );
      }
      return envelope;
    },
    initialData: () => {
      const cached = queryClient.getQueryData(coreKeys.session);
      if (cached === undefined) return undefined;
      const session = normalizeCoreSessionBoundary(cached);
      return session?.accountId === accountId && session.profile
        ? { user: session.profile }
        : undefined;
    },
    initialDataUpdatedAt: () => queryClient.getQueryState(coreKeys.session)?.dataUpdatedAt,
    enabled,
    staleTime: 10_000,
    retry: false,
  });
}

export function useEndpointsPage(accountId: string, cursor?: string, enabled = true) {
  return useQuery({
    queryKey: coreKeys.endpoints(accountId, cursor),
    queryFn: ({ signal }) => listEndpoints(cursor, signal),
    enabled,
  });
}

export function useEndpointCreateOptions(accountId: string, enabled = true) {
  return useQuery<EndpointCreateOptions>({
    queryKey: coreKeys.endpointCreateOptions(accountId),
    queryFn: ({ signal }) => getEndpointCreateOptions(signal),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useEndpoint(accountId: string, endpointId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: endpointId
      ? coreKeys.endpoint(accountId, endpointId)
      : [...coreKeys.endpointsRoot(accountId), 'none'],
    queryFn: ({ signal }) => {
      if (!endpointId) throw new Error('endpoint id is required');
      return getEndpoint(endpointId, signal);
    },
    enabled: enabled && Boolean(endpointId),
  });
}

export function useEndpointKeysPage(
  accountId: string,
  endpointId: string | undefined,
  cursor?: string,
  enabled = true,
) {
  return useQuery({
    queryKey: endpointId
      ? coreKeys.endpointKeys(accountId, endpointId, cursor)
      : [...coreKeys.endpointsRoot(accountId), 'keys', 'none'],
    queryFn: ({ signal }) => {
      if (!endpointId) throw new Error('endpoint id is required');
      return listEndpointKeys(endpointId, cursor, signal);
    },
    enabled: enabled && Boolean(endpointId),
  });
}

export function useCatalog(
  accountId: string,
  endpointId: string | undefined,
  keyId: string | undefined,
  cursor?: string,
  enabled = true,
) {
  return useQuery({
    queryKey:
      endpointId && keyId
        ? coreKeys.catalog(accountId, endpointId, keyId, cursor)
        : [...coreKeys.endpointsRoot(accountId), 'catalog', 'none'],
    queryFn: ({ signal }) => {
      if (!endpointId || !keyId) throw new Error('endpoint and key ids are required');
      return getCatalog(endpointId, keyId, cursor, signal);
    },
    enabled: enabled && Boolean(endpointId && keyId),
    staleTime: 5_000,
    refetchInterval: (query) =>
      !query.state.error && query.state.data?.evidence.state === 'checking' ? 1_000 : false,
  });
}

export function useModelsPage(accountId: string, cursor?: string, enabled = true) {
  return useQuery({
    queryKey: coreKeys.models(accountId, cursor),
    queryFn: ({ signal }) => listModels(cursor, signal),
    enabled,
  });
}

export function useModel(accountId: string, modelId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: modelId
      ? coreKeys.model(accountId, modelId)
      : [...coreKeys.modelsRoot(accountId), 'none'],
    queryFn: ({ signal }) => {
      if (!modelId) throw new Error('model id is required');
      return getModel(modelId, signal);
    },
    enabled: enabled && Boolean(modelId),
  });
}

export function useBindings(accountId: string, modelId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: modelId
      ? coreKeys.bindings(accountId, modelId)
      : [...coreKeys.modelsRoot(accountId), 'bindings', 'none'],
    queryFn: ({ signal }) => {
      if (!modelId) throw new Error('model id is required');
      return getBindings(modelId, signal);
    },
    enabled: enabled && Boolean(modelId),
  });
}

export function useBindingCandidates(
  accountId: string,
  modelId: string | undefined,
  filters: CandidateFilters,
  enabled = true,
) {
  const canonical = canonicalCandidateFilters(filters);
  return useQuery({
    queryKey: modelId
      ? coreKeys.candidates(accountId, modelId, canonical)
      : [...coreKeys.modelsRoot(accountId), 'candidates', 'none'],
    queryFn: ({ signal }) => {
      if (!modelId) throw new Error('model id is required');
      return getBindingCandidates(
        modelId,
        {
          endpointId: canonical.endpointId || undefined,
          keyId: canonical.keyId || undefined,
          source: canonical.source || undefined,
          query: canonical.query || undefined,
          cursor: canonical.cursor || undefined,
          limit: canonical.limit,
        },
        signal,
      );
    },
    enabled: enabled && Boolean(modelId),
    staleTime: 5_000,
  });
}

export function useCallerKey(accountId: string, enabled = true) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: coreKeys.callerKey(accountId),
    queryFn: async ({ signal }) => {
      const received = await getCallerKey(accountId, signal);
      const current = queryClient.getQueryData<CallerKeyAuthority>(coreKeys.callerKey(accountId));
      return current && BigInt(current.generation) > BigInt(received.generation)
        ? current
        : received;
    },
    enabled: enabled && Boolean(accountId),
    staleTime: 5_000,
    retry: false,
  });
}

function replaceModelInPage(page: Page<Model> | undefined, model: Model): Page<Model> | undefined {
  if (!page) return page;
  let found = false;
  const data = page.data.map((candidate) => {
    if (candidate.id !== model.id) return candidate;
    found = true;
    return model;
  });
  return found ? { ...page, data } : page;
}

export function applyBindingsResponse(
  queryClient: QueryClient,
  accountId: string,
  modelId: string,
  response: BindingsResponse,
): boolean {
  if (!coreSessionMatchesAccount(queryClient, accountId)) return false;
  const bindingKey = coreKeys.bindings(accountId, modelId);
  const modelKey = coreKeys.model(accountId, modelId);
  const olderThan = (current?: { binding_revision: string }) =>
    current && BigInt(current.binding_revision) > BigInt(response.binding_revision);
  if (
    olderThan(queryClient.getQueryData<BindingsResponse>(bindingKey)) ||
    olderThan(queryClient.getQueryData<Model>(modelKey))
  )
    return false;
  storeConfirmedResource(queryClient, bindingKey, response);
  queryClient.setQueryData<Model>(modelKey, (current) =>
    current
      ? {
          ...current,
          binding_revision: response.binding_revision,
          binding_count: String(response.bindings.length),
        }
      : current,
  );
  for (const query of queryClient.getQueryCache().findAll({
    queryKey: coreKeys.modelsRoot(accountId),
    exact: false,
  })) {
    const current = query.state.data as Page<Model> | undefined;
    const existing = current?.data.find((model) => model.id === modelId);
    if (!existing || olderThan(existing)) continue;
    queryClient.setQueryData(
      query.queryKey,
      replaceModelInPage(current, {
        ...existing,
        binding_revision: response.binding_revision,
        binding_count: String(response.bindings.length),
      }),
    );
  }
  return true;
}

export function applyManualUpdateToCache(
  queryClient: QueryClient,
  accountId: string,
  response: ManualUpdateResponse,
): boolean {
  if (!coreSessionMatchesAccount(queryClient, accountId)) return false;
  for (const affected of response.affected_models) {
    queryClient.setQueryData(coreKeys.model(accountId, affected.model.id), affected.model);
    queryClient.setQueryData(coreKeys.bindings(accountId, affected.model.id), {
      bindings: affected.bindings,
      binding_revision: affected.model.binding_revision,
    } satisfies BindingsResponse);
    for (const query of queryClient.getQueryCache().findAll({
      queryKey: coreKeys.modelsRoot(accountId),
      exact: false,
    })) {
      queryClient.setQueryData(
        query.queryKey,
        replaceModelInPage(query.state.data as Page<Model> | undefined, affected.model),
      );
    }
  }
  void invalidateResourceDependents(queryClient, accountId);
  return true;
}

// Invalidation alone can reuse a first read. An inactive page's pending
// refresh can also mark stale data fresh after the write.
function invalidateResources(
  client: QueryClient,
  keys: readonly QueryKey[],
  options: { defer?: boolean | undefined; confirmedDetail?: Query | undefined } = {},
) {
  const matches = (query: Query) =>
    query !== options.confirmedDetail && keys.some((queryKey) => matchQuery({ queryKey }, query));
  void client.cancelQueries({ fetchStatus: 'fetching', predicate: matches });
  return client.invalidateQueries({
    predicate: matches,
    refetchType: options.defer ? 'none' : 'active',
  });
}

export function invalidateConnectionResources(
  client: QueryClient,
  accountId: string,
  options: { defer?: boolean | undefined; confirmedDetail?: Query | undefined } = {},
) {
  if (!coreSessionMatchesAccount(client, accountId)) return;
  return invalidateResources(
    client,
    [
      coreKeys.account(accountId),
      [...issuePageKeys.root, accountId],
      economyKeys.choices(accountId),
      ...donationResourceQueries(accountId),
    ],
    options,
  );
}

export interface ResourceDependentInvalidation {
  endpointId?: string;
  modelIds?: readonly string[] | 'all';
  charity?: boolean;
  queryKeys?: readonly QueryKey[];
}

/**
 * Keep resource consumers outside the H1 pages from retaining an authority
 * snapshot after endpoint, key, catalog, or binding topology changes.
 */
export async function invalidateResourceDependents(
  queryClient: QueryClient,
  accountId: string,
  options: ResourceDependentInvalidation = {},
): Promise<boolean> {
  if (!coreSessionMatchesAccount(queryClient, accountId)) return false;

  const queryKeys: QueryKey[] = [
    [...issuePageKeys.root, accountId],
    [...coreKeys.account(accountId), 'connections'],
    coreKeys.endpointsRoot(accountId),
    coreKeys.modelsRoot(accountId),
    options.endpointId
      ? coreKeys.endpointKeysRoot(accountId, options.endpointId)
      : [...coreKeys.account(accountId), 'endpoint-keys'],
    userKeys.endpoints,
    options.endpointId ? userKeys.endpointKeys(options.endpointId) : userKeys.endpointKeysRoot,
    userKeys.keyModelsRoot,
    [...coreKeys.account(accountId), 'binding-candidates'],
    coreKeys.endpointRoutingAll(accountId),
    economyKeys.choices(accountId),
    ...(options.queryKeys ?? []),
  ];

  if (options.modelIds) {
    queryKeys.push(userKeys.models, userKeys.bindingsRoot);
    if (options.modelIds === 'all') {
      queryKeys.push(
        [...coreKeys.account(accountId), 'model'],
        [...coreKeys.account(accountId), 'bindings'],
      );
    } else {
      for (const modelId of new Set(options.modelIds)) {
        queryKeys.push(coreKeys.model(accountId, modelId), coreKeys.bindings(accountId, modelId));
      }
    }
  }

  if (options.charity) {
    queryKeys.push(...donationResourceQueries(accountId));
  }

  // A query can match several resource prefixes. Refetch it once so a second
  // invalidation cannot cancel and restart the same post-write request.
  await invalidateResources(queryClient, queryKeys);
  return coreSessionMatchesAccount(queryClient, accountId);
}

export function clearCoreAccountQueries(queryClient: QueryClient, accountId: string): void {
  queryClient.removeQueries({ queryKey: coreKeys.account(accountId), exact: false });
}

export function clearCoreUserSession(queryClient: QueryClient): void {
  clearManagementSession(queryClient, 'steward');
}
