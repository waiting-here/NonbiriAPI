import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { apiFetch } from '@shared/query/http';
import { useForegroundLanguage } from './useForegroundLanguage';

vi.mock('@shared/query/http', () => ({ apiFetch: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(apiFetch).mockReset();
});

it('records each foreground display once, ignoring hidden refreshes, retries and late replies after switching accounts', async () => {
  let focused = false;
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  const clock = { serverMS: 5000, receivedMS: performance.now() };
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
