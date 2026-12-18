import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { usePriceRefresh } from './usePriceRefresh';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function read(
  refetch: Parameters<typeof usePriceRefresh>[0]['refetch'],
  dataUpdatedAt: number,
  isEnabled = true,
) {
  return {
    data: { serverNow: 100 },
    refetch,
    dataUpdatedAt,
    isEnabled,
    isPlaceholderData: false,
  };
}

it('refreshes once at the earliest server boundary despite a skewed device clock and cached age', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2040-01-01'));
  const received = Date.now() - 2000,
    refresh = vi.fn().mockResolvedValue(undefined);
  const view = renderHook(() => usePriceRefresh(read(refresh, received), [null, 110, 105]));
  expect(view.result.current?.()).toBe(102);
  await act(() => vi.advanceTimersByTimeAsync(2999));
  expect(refresh).not.toHaveBeenCalled();
  expect(view.result.current?.()).toBe(104);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('reschedules new snapshots and stops when hidden or unmounted', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn().mockResolvedValue(undefined),
    received = Date.now();
  const view = renderHook(
    ({ next, enabled }) => usePriceRefresh(read(refresh, received, enabled), [next]),
    { initialProps: { next: 105, enabled: true } },
  );
  view.rerender({ next: 110, enabled: true });
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(refresh).not.toHaveBeenCalled();
  view.rerender({ next: 110, enabled: false });
  await act(() => vi.advanceTimersByTimeAsync(6000));
  expect(refresh).not.toHaveBeenCalled();
  view.unmount();
});

it('leaves query failure recovery to the caller without a retry loop', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn().mockRejectedValue(new Error('offline'));
  renderHook(() => usePriceRefresh(read(refresh, Date.now()), [101]));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('uses the elapsed read time if the clock changes before details are opened', async () => {
  vi.useFakeTimers();
  const refetch = vi.fn().mockResolvedValue(undefined);
  const snapshot = read(refetch, Date.now());
  const view = renderHook(() => usePriceRefresh(snapshot, [112]));
  await act(() => vi.advanceTimersByTimeAsync(8000));
  vi.setSystemTime(Date.now() + 3600000);
  expect(view.result.current?.()).toBe(108);
  expect(refetch).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(refetch).toHaveBeenCalledTimes(1);
});

it('stops on a placeholder and never loops a repeated expired quote', async () => {
  vi.useFakeTimers();
  const refetch = vi.fn().mockResolvedValue(undefined);
  const snapshot = read(refetch, Date.now());
  const view = renderHook(
    ({ isPlaceholderData, dataUpdatedAt }) =>
      usePriceRefresh({ ...snapshot, isPlaceholderData, dataUpdatedAt }, [99]),
    { initialProps: { isPlaceholderData: true, dataUpdatedAt: Date.now() } },
  );
  expect(refetch).not.toHaveBeenCalled();
  view.rerender({ isPlaceholderData: false, dataUpdatedAt: Date.now() });
  expect(refetch).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  view.rerender({ isPlaceholderData: false, dataUpdatedAt: Date.now() });
  await act(() => vi.advanceTimersByTimeAsync(60000));
  expect(refetch).toHaveBeenCalledTimes(1);
});
