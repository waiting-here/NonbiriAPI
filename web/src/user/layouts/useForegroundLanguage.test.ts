import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { apiFetch, ApiError } from '@shared/query/http';
import { useForegroundLanguage } from './useForegroundLanguage';

vi.mock('@shared/query/http', async (original) => ({
  ...(await original<typeof import('@shared/query/http')>()),
  apiFetch: vi.fn(),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(apiFetch).mockReset();
});

it('records each foreground display once, ignoring hidden refreshes, retries and late replies after switching accounts', async () => {
  let focused = false;
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  const clock = { serverMS: 5000, receivedMS: performance.now(), roundTripMS: 0 };
  let finish: (() => void) | undefined;
  vi.mocked(apiFetch).mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        finish = done;
      }),
  );
  const { rerender } = renderHook(
    ({ user, language, serverMS }) =>
      useForegroundLanguage(user, language, { ...clock, serverMS }, '/privacy'),
    { initialProps: { user: '1', language: 'zh', serverMS: 5000 } },
  );
  rerender({ user: '1', language: 'zh', serverMS: 6000 });
  expect(apiFetch).not.toHaveBeenCalled();
  focused = true;
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
  const first = vi.mocked(apiFetch).mock.calls[0][1]!;
  expect(first.json).toMatchObject({ user_id: '1', lang: 'zh' });
  rerender({ user: '1', language: 'zh', serverMS: 7000 });
  focused = false;
  act(() => {
    window.dispatchEvent(new Event('blur'));
  });
  expect(first.signal?.aborted).toBe(true);
  rerender({ user: '2', language: 'en', serverMS: 8000 });
  await act(async () => finish?.());
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  expect(apiFetch).toHaveBeenCalledTimes(1);
  focused = true;
  vi.mocked(apiFetch).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(3));
  const latest = vi
    .mocked(apiFetch)
    .mock.calls.slice(1)
    .map(([, options]) => options?.json);
  expect(latest[0]).toMatchObject({ user_id: '2', lang: 'en' });
  expect(latest[1]).toEqual(latest[0]);
});

it('orders displays on two devices when the newer device receives its first session header thirty seconds late', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const tenAM = Date.UTC(2026, 11, 10, 10);
  let mono = 3000;
  vi.spyOn(performance, 'now').mockImplementation(() => mono);
  let probes = 0;
  const writes: unknown[] = [];
  vi.mocked(apiFetch).mockImplementation(async (_path, options) => {
    if (options?.method === 'HEAD') {
      probes++;
      if (probes === 1) throw new Error('offline');
      // The successful retry starts at 10:01:00.000 and takes 20 ms.
      mono += 20;
      options.readHeaders?.(new Headers({ 'X-Server-Time-Ms': String(tenAM + 60_010) }));
    } else writes.push(options?.json);
    return undefined;
  });

  const first = renderHook(() =>
    useForegroundLanguage(
      '1',
      'zh',
      {
        serverMS: tenAM + 14_995,
        receivedMS: 3000,
        roundTripMS: 10,
      },
      '/',
    ),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ user_id: '1', lang: 'zh', observed_at_ms: tenAM + 15_000 });
  expect(probes).toBe(0);
  first.unmount();

  // Its independent monotonic clock reads 230 s when B actually displays English at 10:00:30.
  mono = 230_000;
  const slow = { serverMS: tenAM, receivedMS: mono, roundTripMS: 30_000 };
  const second = renderHook(({ path }) => useForegroundLanguage('1', 'en', slow, path), {
    initialProps: { path: '/privacy' },
  });
  await waitFor(() => expect(probes).toBe(1));
  expect(writes).toHaveLength(1);
  mono = 260_000;
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await waitFor(() => expect(writes).toHaveLength(2));
  // The late calibration points back to B's original display, even if another device
  // has displayed Chinese again at 10:00:45 while B was offline.
  expect(writes[1]).toEqual({ user_id: '1', lang: 'en', observed_at_ms: tenAM + 30_000 });

  mono = 265_000;
  second.rerender({ path: '/logs' });
  await waitFor(() => expect(writes).toHaveLength(3));
  expect(writes[2]).toEqual({ user_id: '1', lang: 'en', observed_at_ms: tenAM + 65_000 });
  expect(probes).toBe(2);
});

it('discards late calibration after a foreground tab switches accounts', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  let finish!: () => void;
  vi.mocked(apiFetch)
    .mockImplementationOnce(
      (_path, options) =>
        new Promise<void>((resolve) => {
          finish = () => {
            options?.readHeaders?.(new Headers({ 'X-Server-Time-Ms': '30000' }));
            resolve();
          };
        }),
    )
    .mockResolvedValue(undefined);
  const receivedMS = performance.now();
  const { rerender } = renderHook(
    ({ account, roundTripMS }) =>
      useForegroundLanguage(account, 'en', { receivedMS, serverMS: 20_000, roundTripMS }, '/'),
    { initialProps: { account: '1', roundTripMS: 30_000 } },
  );
  await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
  const probe = vi.mocked(apiFetch).mock.calls[0][1];
  expect(probe?.method).toBe('HEAD');
  rerender({ account: '2', roundTripMS: 10 });
  expect(probe?.signal?.aborted).toBe(true);
  await act(async () => finish());
  await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
  expect(vi.mocked(apiFetch).mock.calls[1][1]?.json).toMatchObject({ user_id: '2', lang: 'en' });
});

it.each([
  ['calibration', 401, 'unauthorized', true],
  ['observation', 401, 'unauthorized', true],
  ['observation', 409, 'conflict', true],
  ['observation', 409, 'refresh_required', false],
  ['observation', 400, 'invalid_request', false],
  ['observation', 503, 'service_unavailable', false],
] as const)(
  'checks the displayed account after %s returns %i %s',
  async (stage, status, code, check) => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const clock = {
      serverMS: 5000,
      receivedMS: performance.now(),
      roundTripMS: stage === 'calibration' ? 1200 : 0,
    };
    const calls = vi.mocked(apiFetch);
    calls.mockImplementation(async (path) => {
      if (path === '/api/me') throw new ApiError('network_error', 'Offline', 0);
      throw new ApiError(code, 'Failed', status);
    });
    const { rerender } = renderHook(
      ({ account }) => useForegroundLanguage(account, 'en', clock, '/activities'),
      { initialProps: { account: '1' } },
    );
    await waitFor(() => expect(calls).toHaveBeenCalledTimes(check ? 2 : 1));
    expect(calls.mock.calls[0][1]?.method).toBe(stage === 'calibration' ? 'HEAD' : 'PUT');
    const checks = () => calls.mock.calls.filter(([path]) => path === '/api/me');
    if (check) {
      expect(checks()[0][1]?.headers).toEqual({ 'X-Expected-User-ID': '1' });
      expect(checks()[0][1]?.signal).toBe(calls.mock.calls[0][1]?.signal);
    }
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(calls).toHaveBeenCalledTimes(check ? 3 : 2));
    expect(calls.mock.calls.at(-1)?.[1]?.json).toEqual(calls.mock.calls[0][1]?.json);
    rerender({ account: '2' });
    await waitFor(() => expect(calls).toHaveBeenCalledTimes(check ? 5 : 3));
    expect(checks()).toHaveLength(check ? 2 : 0);
    if (check) expect(checks()[1][1]?.headers).toEqual({ 'X-Expected-User-ID': '2' });
  },
);

it('bounds repeated checks across pages but allows a new check after the session cache expires', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const calls = vi.mocked(apiFetch);
  calls.mockImplementation(async (path) => {
    if (path === '/api/me') throw new ApiError('network_error', 'Offline', 0);
    throw new ApiError('unauthorized', 'Denied', 401);
  });
  const clock = { serverMS: 5000, receivedMS: 0, roundTripMS: 0 };
  const { rerender } = renderHook(
    ({ path, login }) => useForegroundLanguage('1', 'zh', clock, path, login),
    { initialProps: { path: '/activities', login: 'first' } },
  );
  const checks = () => calls.mock.calls.filter(([path]) => path === '/api/me');
  await waitFor(() => expect(checks()).toHaveLength(1));
  now = 14_999;
  rerender({ path: '/account', login: 'first' });
  await waitFor(() => expect(calls).toHaveBeenCalledTimes(3));
  expect(checks()).toHaveLength(1);
  now = 15_000;
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await waitFor(() => expect(checks()).toHaveLength(2));
  expect(calls.mock.calls[3][1]?.json).toEqual(calls.mock.calls[2][1]?.json);
  rerender({ path: '/account', login: 'second' });
  await waitFor(() => expect(checks()).toHaveLength(3));
});

it.each(['1', '2'])('ignores a late denial after a new login as %s', async (next) => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  let deny!: () => void;
  const calls = vi.mocked(apiFetch);
  calls
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          deny = () => reject(new ApiError('conflict', 'Profile changed', 409));
        }),
    )
    .mockResolvedValue(undefined);
  const clock = { serverMS: 5000, receivedMS: performance.now(), roundTripMS: 0 };
  const { rerender } = renderHook(
    ({ account, login }) => useForegroundLanguage(account, 'zh', clock, '/', login),
    { initialProps: { account: '1', login: 'first' } },
  );
  await waitFor(() => expect(calls).toHaveBeenCalledTimes(1));
  rerender({ account: next, login: 'second' });
  await waitFor(() => expect(calls).toHaveBeenCalledTimes(2));
  await act(async () => deny());
  expect(calls.mock.calls.map(([path]) => path)).toEqual([
    '/api/me/foreground-language',
    '/api/me/foreground-language',
  ]);
});
