import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createQueryClient } from './client';
import { publicConfigOptions } from './publicConfig';
import {
  ApiError,
  apiFetch,
  apiSignOut,
  isForbidden,
  isTemporaryReadError,
  isUnauthorized,
  refetchAuthoritativeQueries,
} from './http';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['user', '/api/auth/logout'],
  ['admin', '/admin/api/logout'],
] as const)(
  'only accepts the direct sign-out confirmation from the %s station',
  async (station, path) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(apiSignOut(station)).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith(
      path,
      expect.objectContaining({ method: 'POST', redirect: 'manual', credentials: 'same-origin' }),
    );
    for (const response of [
      new Response('{}', { headers: { 'Content-Type': 'application/json' } }),
      new Response('<html>Login</html>', { headers: { 'Content-Type': 'text/html' } }),
      new Response(null, { status: 202 }),
      Object.defineProperty(Response.error(), 'type', { value: 'opaqueredirect' }),
    ]) {
      fetch.mockResolvedValueOnce(response);
      await expect(apiSignOut(station)).rejects.toMatchObject({
        code: 'invalid_response',
        status: response.status,
      });
    }
    fetch.mockRejectedValueOnce(new TypeError('Connection lost'));
    await expect(apiSignOut(station)).rejects.toMatchObject({ code: 'network_error' });
    expect(fetch).toHaveBeenCalledTimes(6);
  },
);

it('accepts an MFA session check only from the session challenge response header', async () => {
  const check = 'x'.repeat(43);
  for (const [path, header, expected] of [
    ['/api/session', check, check],
    ['/api/session', '', undefined],
    ['/api/session', 'invalid', undefined],
    ['/api/models', check, undefined],
  ] as const) {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: { code: 'mfa_required', message: 'Verify first.', mfaSession: check },
            }),
            {
              status: 403,
              headers: { 'content-type': 'application/json', 'X-MFA-Session': header },
            },
          ),
      ),
    );
    await expect(apiFetch(path)).rejects.toMatchObject({
      code: 'mfa_required',
      mfaSession: expected,
    });
  }
});

it('keeps station reads uncached and preserves caller headers without requesting cookie renewal', async () => {
  const original = new Headers({ 'Idempotency-Key': 'same-request' });
  const sent: Headers[] = [];
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    sent.push(new Headers(init.headers));
    return Response.json({});
  });
  for (const path of ['/api/session', '/admin/api/session']) {
    await apiFetch(path, { headers: original });
  }
  expect(sent).toHaveLength(2);
  for (const headers of sent) {
    expect(headers.has('X-Session-Renewal')).toBe(false);
    expect(headers.get('Cache-Control')).toBe('no-store');
    expect(headers.get('Idempotency-Key')).toBe('same-request');
  }
  expect(original.has('X-Session-Renewal')).toBe(false);
});

it('keeps an open editor only for a temporary failure of the same read', () => {
  for (const status of [0, 408, 429, 500, 503])
    expect(isTemporaryReadError(new ApiError('request_failed', 'Read failed', status))).toBe(true);
  for (const status of [400, 401, 403, 404, 409])
    expect(isTemporaryReadError(new ApiError('request_failed', 'Read failed', status))).toBe(false);
  for (const code of [
    'unauthorized',
    'mfa_required',
    'forbidden',
    'steward_permission_denied',
    'not_found',
  ])
    expect(isTemporaryReadError(new ApiError(code, 'Read unavailable', 0))).toBe(false);
  expect(isTemporaryReadError(new Error('Unknown'))).toBe(false);
});

it('preserves a full diagnostic and truncates longer UTF-8 text at a character boundary', () => {
  const diagnostic = (diag: string) => new ApiError('upstream', 'Failed', 502, { diag }).diag;
  const ascii = 'a'.repeat(4096);
  const emoji = '🐋'.repeat(1024);
  expect(diagnostic(ascii)).toBe(ascii);
  expect(diagnostic(emoji)).toBe(emoji);
  expect(diagnostic(ascii + 'z')).toBe('a'.repeat(4093) + '…');
  expect(diagnostic(emoji + 'z')).toBe('🐋'.repeat(1023) + '…');
});

it('refreshes the artwork policy on return only when public configuration is stale', () => {
  const client = createQueryClient();
  const key = ['public-config', '/api/config?view=site'];
  const data = { artworkR18Disabled: false };
  client.setQueryData(key, data);
  const observer = new QueryObserver(client, publicConfigOptions());
  expect(observer.shouldFetchOnWindowFocus()).toBe(false);
  client.setQueryData(key, data, { updatedAt: Date.now() - 61_000 });
  expect(observer.shouldFetchOnWindowFocus()).toBe(true);
  client.clear();
});

it('refreshes visible pages together and leaves old pages stale until revisited', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const reads = [vi.fn(async () => 1), vi.fn(async () => 2), vi.fn(async () => 3)];
  const observers: Array<() => void> = [];
  for (let i = 0; i < 3; i++) {
    const options = { queryKey: ['rows', i], queryFn: reads[i] };
    await client.fetchQuery(options);
    if (i < 2) observers.push(new QueryObserver(client, options).subscribe(() => {}));
  }
  const release: Array<() => void> = [];
  for (const read of reads.slice(0, 2))
    read.mockImplementation(() => new Promise((resolve) => release.push(() => resolve(4))));
  const refresh = refetchAuthoritativeQueries(client, [{ queryKey: ['rows'], exact: false }]);
  await vi.waitFor(() => expect(release).toHaveLength(2));
  release.forEach((done) => done());
  expect(await refresh).toBeUndefined();
  expect(reads[2]).toHaveBeenCalledTimes(1);
  expect(client.getQueryState(['rows', 2])?.isInvalidated).toBe(true);
  await refetchAuthoritativeQueries(client, [{ queryKey: ['rows', 2] }]);
  expect(reads[2]).toHaveBeenCalledTimes(2);
  observers.forEach((stop) => stop());
  client.clear();
});

it('deduplicates overlapping targets and removes an authoritative missing detail', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const gone = new Error('gone');
  const queryFn = vi.fn(async () => 1);
  await client.fetchQuery({ queryKey: ['rows', 'detail'], queryFn });
  queryFn.mockRejectedValue(gone);
  expect(
    await refetchAuthoritativeQueries(client, [
      { queryKey: ['rows'], exact: false },
      {
        queryKey: ['rows', 'detail'],
        ignoreError: (error) => error === gone,
        removeOnIgnoredError: true,
      },
    ]),
  ).toBeUndefined();
  expect(queryFn).toHaveBeenCalledTimes(2);
  expect(client.getQueryState(['rows', 'detail'])).toBeUndefined();
  client.clear();
});

it.each([
  'insufficient_credits',
  'insufficient_balance',
  'feature_disabled',
  'charity_suspended',
  'checkin_cap_reached',
  'mfa_invalid_code',
])('keeps business refusal %s separate from lost authority', (code) => {
  const error = new ApiError(code, 'Definite rejection', 403);
  expect(isForbidden(error)).toBe(false);
  expect(isUnauthorized(error)).toBe(false);
});

it('preserves permission, elevation, MFA and session classifications', () => {
  expect(isForbidden(new ApiError('forbidden', 'Permission lost', 403))).toBe(true);
  expect(isForbidden(new ApiError('elevated_required', 'Verify again', 403))).toBe(true);
  expect(isForbidden(new ApiError('mfa_required', 'Verify MFA', 403))).toBe(false);
  expect(isForbidden(new ApiError('steward_permission_denied', 'Permission lost', 403))).toBe(
    false,
  );
  expect(isUnauthorized(new ApiError('unauthorized', 'Sign in', 401))).toBe(true);
});

it.each([
  [403, 'insufficient_credits'],
  [403, 'forbidden'],
  [401, 'unauthorized'],
  [429, 'rate_limited'],
  [503, 'service_unavailable'],
])('preserves HTTP %s and stable code %s', async (status, code) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: { code, message: 'Bounded server message' },
          }),
          { status, headers: { 'Content-Type': 'application/json' } },
        ),
    ),
  );
  await expect(apiFetch('/api/example')).rejects.toMatchObject({ status, code });
});

it('keeps malformed 403 responses forbidden and network failures retryable', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('<html>proxy</html>', { status: 403 })),
  );
  await expect(apiFetch('/api/example')).rejects.toMatchObject({ code: 'forbidden', status: 403 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('connection lost');
    }),
  );
  await expect(apiFetch('/api/example')).rejects.toMatchObject({
    code: 'network_error',
    status: 0,
  });
});

it('preserves explicit cancellation instead of reporting a network failure', async () => {
  const controller = new AbortController();
  const cancelled = new DOMException('Cancelled', 'AbortError');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      controller.abort();
      throw cancelled;
    }),
  );
  await expect(apiFetch('/api/example', { signal: controller.signal })).rejects.toBe(cancelled);
});
