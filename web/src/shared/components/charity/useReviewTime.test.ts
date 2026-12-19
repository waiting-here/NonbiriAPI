import { renderHook, act } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { useReviewTime } from './useReviewTime';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('keeps the queue on server time when a detail is open, the tab sleeps or the device changes time', async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const now = 1_799_000_000;
  vi.setSystemTime((now + 3600) * 1000);
  const { result, rerender, unmount } = renderHook(
    ({ server, at, enabled }) => useReviewTime(server, at, enabled),
    { initialProps: { server: now, at: Date.now() - 60_000, enabled: true } },
  );
  expect(result.current).toBe(now + 60);
  vi.setSystemTime((now - 3600) * 1000);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(result.current).toBe(now + 120);
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  vi.setSystemTime(Date.now() + 120_000);
  hidden.mockReturnValue(false);
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(result.current).toBe(now + 240);
  rerender({ server: now + 300, at: Date.now(), enabled: false });
  expect(result.current).toBe(now + 300);
  expect(vi.getTimerCount()).toBe(0);
  unmount();
});
