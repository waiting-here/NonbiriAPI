import { fetchUserSession } from '../../data';
import { CancelledError, QueryClient, QueryObserver } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { userKeys } from '../../data';
import { issuePageKeys } from '../operations/issuePage';
import { economyKeys } from '../economy/queryKeys';
import { charityCatalogKeys, DEFAULT_CHARITY_CATALOG_FILTERS } from '../economy/catalog';
import { canonicalCandidateFilters } from './normalizers';
import {
  applyBindingsResponse,
  applyManualUpdateToCache,
  clearCoreAccountQueries,
  clearCoreUserSession,
  coreKeys,
  coreSessionAccountId,
  invalidateConnectionResources,
  invalidateResourceDependents,
  normalizeCoreSessionBoundary,
  storeConfirmedResource,
  updateCoreSessionLanguage,
} from './queries';
import type { Binding, Model, Page } from './types';

const model = (id: string, revision = '0'): Model => ({
  model_types: ['chat_completions', 'embeddings'],
  id,
  provider: 'provider',
  model: `model-${id}`,
  full_name: `provider/model-${id}`,
  route_strategy: 'ordered',
  silent_retry: false,
  transport_rule: 'passthrough',
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'direct',
  flatten_tool_calls: false,
  revision: '1',
  binding_revision: revision,
  binding_count: '0',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_000,
});

const binding = (id: string): Binding => ({
  targets: [],
  id,
  endpoint_key_id: '21',
  endpoint_base_url: 'https://example.com/v1',
  connector_type: 'openai-compatible',
  endpoint_note: '',
  endpoint_key_display_head: 'head',
  endpoint_key_display_tail: 'tail',
  endpoint_key_note: '',
  upstream_model_id: 'Vendor/Exact',
  ord: 0,
});

function deferred<T>() {
  let resolvePromise!: (value: T) => void;
  const promise = new Promise<T>((resolveValue) => {
    resolvePromise = resolveValue;
  });
  return { promise, resolve: resolvePromise };
}

describe('core query identity and cache projections', () => {
  it('includes the account boundary and canonical filter identity in every private key', () => {
    expect(coreKeys.session).toEqual(['user', 'session']);
    expect(coreKeys.endpoint('account-a', '11')).not.toEqual(coreKeys.endpoint('account-b', '11'));
    expect(coreKeys.callerKey('account-a')).not.toEqual(coreKeys.callerKey('account-b'));
    expect(coreKeys.home('account-a', 'checkin')).not.toEqual(
      coreKeys.home('account-b', 'checkin'),
    );
    expect(coreKeys.home('account-a', 'games')).not.toEqual(
      coreKeys.home('account-a', 'announcements'),
    );
    expect(
      coreKeys.candidates('account-a', '31', canonicalCandidateFilters({ keyId: '21' })),
    ).toEqual(
      coreKeys.candidates('account-a', '31', canonicalCandidateFilters({ keyId: '21', limit: 50 })),
    );
  });

  it('reads only a canonical exact identity from either shared session projection', () => {
    const largestId = '9223372036854775807';
    expect(coreSessionAccountId({ user: { id: largestId } })).toBe(largestId);
    expect(normalizeCoreSessionBoundary({ user: { id: largestId, legacy_marker: true } })).toEqual({
      accountId: largestId,
    });
    expect(normalizeCoreSessionBoundary(null)).toBeNull();
    expect(() => coreSessionAccountId({ user: { id: '01' } })).toThrow(/invalid session identity/i);
    expect(() => coreSessionAccountId({ user: { id: 7 } })).toThrow(/invalid session identity/i);
  });

  it('patches language without replacing the shell-owned session shape or a newer identity', () => {
    const client = new QueryClient();
    const shared = {
      user: {
        id: '9223372036854775807',
        username: 'legacy-shell-user',
        effective_level: 2,
        lang: 'en',
        legacy_marker: 'preserve-me',
      },
    };
    client.setQueryData(coreKeys.session, shared);

    expect(updateCoreSessionLanguage(client, shared.user.id, 'zh')).toBe(true);
    expect(client.getQueryData(coreKeys.session)).toEqual({
      user: { ...shared.user, lang: 'zh' },
    });

    const next = { user: { id: '8', lang: 'en', marker: 'new-account' } };
    client.setQueryData(coreKeys.session, next);
    expect(updateCoreSessionLanguage(client, shared.user.id, 'zh')).toBe(false);
    expect(client.getQueryData(coreKeys.session)).toEqual(next);
  });

  it('closes the shared session with a null sentinel and evicts all user cache and mutations', () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.session, { user: { id: '7' } });
    client.setQueryData(coreKeys.me('7'), { private: 'profile' });
    client.setQueryData(['user', 'legacy-private'], { private: 'legacy' });
    client.setQueryData(['admin', 'session'], { admin: { username: 'root' } });
    client.getMutationCache().build(client, {
      mutationKey: ['user', 'sensitive-mutation'],
      mutationFn: async () => undefined,
    });

    clearCoreUserSession(client);

    expect(client.getQueryData(coreKeys.session)).toBeNull();
    expect(client.getQueryData(coreKeys.me('7'))).toBeUndefined();
    expect(client.getQueryData(['user', 'legacy-private'])).toBeUndefined();
    expect(client.getQueryData(['admin', 'session'])).toEqual({ admin: { username: 'root' } });
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  });

  it('retains the shortest recent session round trip for cross-device display ordering', async () => {
    const client = new QueryClient();
    const body = readFileSync(
      resolve(process.cwd(), '..', 'internal/auth/testdata/user_envelope.json'),
      'utf8',
    );
    const response = () => new Response(body, { headers: { 'X-Server-Time-Ms': '100000' } });
    let monotonic = 0,
      responseDelay = 30_000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => monotonic);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        monotonic += responseDelay;
        return Promise.resolve(response());
      }),
    );
    try {
      const slow = await fetchUserSession(client);
      expect(slow.foregroundClock).toEqual({
        serverMS: 100000,
        roundTripMS: 30000,
        receivedMS: 30000,
      });
      client.setQueryData(coreKeys.session, slow);
      responseDelay = 18;
      const fast = await fetchUserSession(client);
      expect(fast.foregroundClock?.roundTripMS).toBe(18);
      client.setQueryData(coreKeys.session, fast);
      responseDelay = 2000;
      expect((await fetchUserSession(client)).foregroundClock).toEqual(fast.foregroundClock);
    } finally {
      clock.mockRestore();
    }
  });

  it('retains the known account projection during an MFA challenge', async () => {
    const client = new QueryClient();
    const previous = JSON.parse(
      readFileSync(
        resolve(process.cwd(), '..', 'internal/auth/testdata/user_envelope.json'),
        'utf8',
      ),
    );
    client.setQueryData(coreKeys.session, previous);
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { code: 'mfa_required', message: 'Verify authenticator.' } }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );
    expect(await fetchUserSession(client)).toEqual(previous);
    expect(client.getQueryData(coreKeys.session)).toEqual(previous);
  });

  it('does not let a late session response replace the logout null sentinel', async () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.session, { user: { id: '7' } });
    const response = deferred<Response>();
    const fetchMock = vi.fn(() => response.promise);
    vi.stubGlobal('fetch', fetchMock);
    const pending = fetchUserSession(client);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    clearCoreUserSession(client);
    response.resolve(
      new Response(
        readFileSync(
          resolve(process.cwd(), '..', 'internal/auth/testdata/user_envelope.json'),
          'utf8',
        ),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(pending).rejects.toBeInstanceOf(CancelledError);
    expect(client.getQueryData(coreKeys.session)).toBeNull();
  });

  it('updates binding detail and every model page atomically within one account only', () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.session, { user: { id: '1' } });
    const originalA = model('31');
    const originalB = model('31');
    const pageA: Page<Model> = { data: [originalA], next_cursor: null };
    const pageB: Page<Model> = { data: [originalB], next_cursor: null };
    client.setQueryData(coreKeys.model('1', '31'), originalA);
    client.setQueryData(coreKeys.models('1'), pageA);
    client.setQueryData(coreKeys.model('2', '31'), originalB);
    client.setQueryData(coreKeys.models('2'), pageB);

    applyBindingsResponse(client, '1', '31', {
      bindings: [binding('51')],
      binding_revision: '1',
    });

    expect(client.getQueryData<Model>(coreKeys.model('1', '31'))).toMatchObject({
      binding_revision: '1',
      binding_count: '1',
    });
    expect(client.getQueryData<Page<Model>>(coreKeys.models('1'))?.data[0]).toMatchObject({
      binding_revision: '1',
      binding_count: '1',
    });
    expect(client.getQueryData<Model>(coreKeys.model('2', '31'))).toEqual(originalB);
  });

  it('applies affected manual-entry models as one complete projection', () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.session, { user: { id: '1' } });
    client.setQueryData(coreKeys.models('1'), { data: [model('31')], next_cursor: null });
    const updated = { ...model('31', '2'), binding_count: '1' };
    applyManualUpdateToCache(client, '1', {
      entries: [],
      affected_models: [{ model: updated, bindings: [binding('51')] }],
    });
    expect(client.getQueryData(coreKeys.model('1', '31'))).toEqual(updated);
    expect(client.getQueryData(coreKeys.bindings('1', '31'))).toEqual({
      bindings: [binding('51')],
      binding_revision: '2',
    });
  });

  it('invalidates model, routing, and charity dependents after a physical key deletion', async () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.session, { user: { id: '1' } });
    const affectedKeys = [
      issuePageKeys.page('1', 'current', '1', 20),
      issuePageKeys.page('1', 'closed', '2', 100),
      coreKeys.models('1'),
      coreKeys.model('1', '31'),
      coreKeys.bindings('1', '31'),
      coreKeys.candidatesRoot('1', '31'),
      coreKeys.endpointRouting('1', '11', ['21']),
      userKeys.endpoints,
      userKeys.endpointKeys('11'),
      userKeys.keyModels('11', '21'),
      userKeys.models,
      userKeys.bindings('31'),
      economyKeys.donation('1', '61'),
      [...economyKeys.owner('1'), 'pages', 'current', '', '', '1', 20],
      [...economyKeys.owner('1'), 'keys-page', '61', 'current', '2', 20],
      charityCatalogKeys.page('1', { ...DEFAULT_CHARITY_CATALOG_FILTERS, page: '1', pageSize: 20 }),
      ['user', 'donation-use-grant', '1', '11', '21'],
      ['user', 'donation-use-options', '1', '61', '71'],
      ['user', 'donation-uses', '1', '61', '71', 'materials'],
      ['user', 'economy', 'endpoint-choices', '1', 'keys', '11'],
    ] as const;
    for (const key of affectedKeys) client.setQueryData(key, { marker: 'stale' });
    client.setQueryData(coreKeys.model('2', '31'), { marker: 'other-account' });
    const others = [
      issuePageKeys.page('2', 'current', '1', 20),
      economyKeys.donation('2', '61'),
      [...economyKeys.owner('2'), 'pages', 'history', '', '', '2', 20],
      charityCatalogKeys.page('2', { ...DEFAULT_CHARITY_CATALOG_FILTERS, page: '1', pageSize: 20 }),
      ['user', 'donation-uses', '2', '61', '71', 'materials'],
      economyKeys.activities,
    ];
    for (const key of others) client.setQueryData(key, { marker: 'unrelated page' });

    expect(
      await invalidateResourceDependents(client, '1', {
        endpointId: '11',
        modelIds: ['31'],
        charity: true,
      }),
    ).toBe(true);

    for (const key of affectedKeys) {
      expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
    }
    for (const key of others)
      expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(false);
    expect(client.getQueryState(coreKeys.model('2', '31'))?.isInvalidated).toBe(false);
  });

  it('refreshes each active resource once when dependency and detail prefixes overlap', async () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.session, { user: { id: '1' } });
    const keys = [
      issuePageKeys.page('1', 'current', '1', 20),
      coreKeys.models('1'),
      coreKeys.endpointKeys('1', '11'),
      coreKeys.candidatesRoot('1', '31'),
      coreKeys.endpointRouting('1', '11', ['21']),
      coreKeys.endpoint('1', '11'),
      coreKeys.catalog('1', '11', '21'),
    ];
    const pending: ReturnType<typeof deferred<{ version: number }>>[] = [];
    const aborted = vi.fn();
    const readers = keys.map(() =>
      vi.fn(({ signal }: { signal: AbortSignal }) => {
        signal.addEventListener('abort', aborted);
        const read = deferred<{ version: number }>();
        pending.push(read);
        return read.promise;
      }),
    );
    const unsubscribe = keys.map((key, index) => {
      client.setQueryData(key, { version: 1 });
      return new QueryObserver(client, {
        queryKey: key,
        queryFn: readers[index]!,
        staleTime: Infinity,
      }).subscribe(() => undefined);
    });
    client.setQueryData(coreKeys.models('2'), { version: 1 });
    try {
      const refresh = invalidateResourceDependents(client, '1', {
        endpointId: '11',
        modelIds: ['31', '31'],
        queryKeys: [
          coreKeys.modelsRoot('1'),
          coreKeys.endpointKeysRoot('1', '11'),
          coreKeys.endpoint('1', '11'),
          coreKeys.catalogRoot('1', '11', '21'),
        ],
      });
      for (const read of readers) expect(read).toHaveBeenCalledTimes(1);
      expect(aborted).not.toHaveBeenCalled();
      for (const read of pending) read.resolve({ version: 2 });
      expect(await refresh).toBe(true);
      for (const key of keys) expect(client.getQueryData(key)).toEqual({ version: 2 });
      expect(client.getQueryState(coreKeys.models('2'))?.isInvalidated).toBe(false);
    } finally {
      for (const read of pending) read.resolve({ version: 2 });
      for (const off of unsubscribe) off();
      client.clear();
    }
  });

  it('defers issue reads during a batch and keeps a confirmed detail without refetching it', async () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.session, { user: { id: '1' } });
    const key = issuePageKeys.page('1', 'current', '1', 20);
    const detail = coreKeys.endpoint('1', '11');
    client.setQueryData(key, 1);
    client.setQueryData(detail, {});
    const read = vi.fn(async () => 0);
    const unsubscribe = new QueryObserver(client, {
      queryKey: key,
      queryFn: read,
      staleTime: Infinity,
    }).subscribe(() => undefined);
    try {
      const confirmedDetail = client.getQueryCache().find({ queryKey: detail, exact: true });
      await invalidateConnectionResources(client, '1', { defer: true, confirmedDetail });
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      expect(read).not.toHaveBeenCalled();
      expect(client.getQueryState(detail)?.isInvalidated).toBe(false);
      await invalidateConnectionResources(client, '2');
      expect(read).not.toHaveBeenCalled();
      await invalidateConnectionResources(client, '1');
      expect(read).toHaveBeenCalledTimes(1);
      expect(client.getQueryData(key)).toBe(0);
      expect(client.getQueryState(detail)?.isInvalidated).toBe(true);
    } finally {
      unsubscribe();
      client.clear();
    }
  });

  it.each([
    { name: 'issues', key: issuePageKeys.page('1', 'current', '1', 20) },
    { name: 'donation detail', key: economyKeys.donation('1', '61') },
    { name: 'service options', key: ['user', 'donation-use-options', '1', '61', '71'] },
  ])(
    'replaces an unfinished first $name read so an old result cannot appear after a save',
    async ({ key }) => {
      const client = new QueryClient();
      client.setQueryData(coreKeys.session, { user: { id: '1' } });
      const before = deferred<number>();
      const after = deferred<number>();
      const aborted = vi.fn();
      let first = true;
      const read = vi.fn(({ signal }: { signal: AbortSignal }) => {
        signal.addEventListener('abort', aborted);
        if (!first) return after.promise;
        first = false;
        return before.promise;
      });
      const unsubscribe = new QueryObserver(client, { queryKey: key, queryFn: read }).subscribe(
        () => undefined,
      );
      try {
        expect(read).toHaveBeenCalledTimes(1);
        const refresh = invalidateResourceDependents(client, '1', { charity: true });
        await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
        expect(aborted).toHaveBeenCalledTimes(1);
        after.resolve(0);
        await refresh;
        before.resolve(1);
        await before.promise;
        expect(client.getQueryData(key)).toBe(0);
      } finally {
        before.resolve(1);
        after.resolve(0);
        unsubscribe();
        client.clear();
      }
    },
  );

  it('does not let a late background read clear a donation refresh while away', async () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.session, { user: { id: '1' } });
    const key = economyKeys.donation('1', '61');
    client.setQueryData(key, { value: 5 });
    const slow = deferred<{ value: number }>();
    const pending = client.prefetchQuery({ queryKey: key, queryFn: () => slow.promise });
    expect(client.getQueryState(key)?.fetchStatus).toBe('fetching');
    await invalidateResourceDependents(client, '1', { charity: true });
    slow.resolve({ value: 6 });
    await pending;
    // The stale read cannot mark this unobserved page as fresh again.
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(client.getQueryData(key)).toEqual({ value: 5 });
    const latest = vi.fn(async () => ({ value: 7 }));
    expect(await client.fetchQuery({ queryKey: key, queryFn: latest, staleTime: 30000 })).toEqual({
      value: 7,
    });
    expect(latest).toHaveBeenCalledTimes(1);
    client.clear();
  });

  it('does not replace the current source list with an older write response', () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.session, { user: { id: '1' } });
    client.setQueryData(coreKeys.model('1', '31'), model('31', '11'));
    client.setQueryData(coreKeys.models('1'), { data: [model('31', '11')], next_cursor: null });
    const newest = { bindings: [], binding_revision: '11' };
    client.setQueryData(coreKeys.bindings('1', '31'), newest);
    applyBindingsResponse(client, '1', '31', { bindings: [binding('51')], binding_revision: '9' });
    expect(client.getQueryData(coreKeys.bindings('1', '31'))).toEqual(newest);
    expect(client.getQueryData(coreKeys.model('1', '31'))).toMatchObject({
      binding_revision: '11',
      binding_count: '0',
    });
    expect(client.getQueryData<Page<Model>>(coreKeys.models('1'))?.data[0]?.binding_revision).toBe(
      '11',
    );
  });

  it('replaces a pre-write read once and rejects a changed session after the refresh', async () => {
    const client = new QueryClient();
    const key = coreKeys.models('1');
    client.setQueryData(coreKeys.session, { user: { id: '1' } });
    client.setQueryData(key, { version: 1 });
    const pending: ReturnType<typeof deferred<{ version: number }>>[] = [];
    const aborted = vi.fn();
    const observer = new QueryObserver(client, {
      queryKey: key,
      staleTime: Infinity,
      queryFn: ({ signal }) => {
        signal.addEventListener('abort', aborted);
        const read = deferred<{ version: number }>();
        pending.push(read);
        return read.promise;
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      const beforeWrite = observer.refetch();
      const refresh = invalidateResourceDependents(client, '1', { modelIds: 'all' });
      expect(pending).toHaveLength(2);
      expect(aborted).toHaveBeenCalledTimes(1);
      client.setQueryData(coreKeys.session, { user: { id: '2' } });
      pending[1]!.resolve({ version: 2 });
      expect(await refresh).toBe(false);
      pending[0]!.resolve({ version: 1 });
      await beforeWrite;
      expect(client.getQueryData(key)).toEqual({ version: 2 });
      expect(await invalidateResourceDependents(client, '1')).toBe(false);
      expect(pending).toHaveLength(2);
    } finally {
      for (const read of pending) read.resolve({ version: 2 });
      unsubscribe();
      client.clear();
    }
  });

  it('rejects mutation cache projections after the shared session changes account', () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.session, { user: { id: '2' } });

    expect(
      applyBindingsResponse(client, '1', '31', {
        bindings: [binding('51')],
        binding_revision: '1',
      }),
    ).toBe(false);
    expect(
      applyManualUpdateToCache(client, '1', {
        entries: [],
        affected_models: [{ model: model('31'), bindings: [binding('51')] }],
      }),
    ).toBe(false);
    expect(client.getQueryData(coreKeys.model('1', '31'))).toBeUndefined();
    expect(client.getQueryData(coreKeys.bindings('1', '31'))).toBeUndefined();
  });

  it('removes only the selected account namespace', () => {
    const client = new QueryClient();
    client.setQueryData(coreKeys.me('account-a'), { marker: 'a' });
    client.setQueryData(coreKeys.me('account-b'), { marker: 'b' });
    client.setQueryData(coreKeys.home('account-a', 'checkin'), { enabled: false });
    client.setQueryData(coreKeys.home('account-b', 'checkin'), { enabled: false });
    clearCoreAccountQueries(client, 'account-a');
    expect(client.getQueryData(coreKeys.me('account-a'))).toBeUndefined();
    expect(client.getQueryData(coreKeys.me('account-b'))).toEqual({ marker: 'b' });
    expect(client.getQueryData(coreKeys.home('account-a', 'checkin'))).toBeUndefined();
    expect(client.getQueryData(coreKeys.home('account-b', 'checkin'))).toEqual({
      enabled: false,
    });
  });
});

it('keeps a newer confirmed revision when an earlier save completes late', () => {
  const client = new QueryClient();
  const key = coreKeys.model('1', '5');
  client.setQueryData(key, { ...model('5'), revision: '10' });
  storeConfirmedResource(client, key, { ...model('5'), revision: '9' });
  expect(client.getQueryData<Model>(key)?.revision).toBe('10');
});
