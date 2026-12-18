import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSnapshotRefresh } from './useSnapshotRefresh';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
type Read = Parameters<typeof useSnapshotRefresh>[0];
function read(refetch: Read['refetch'], serverNow?: number, receivedAt = Date.now()): Read {
  return {
    data: { serverNow },
    dataUpdatedAt: receivedAt,
    isEnabled: true,
    isPlaceholderData: false,
    refetch,
  };
}
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('rate-limit deadline refresh', () => {
  it('reads the server at the earliest deadline and schedules the next remaining cooldown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { rerender, unmount } = renderHook(
      ({ deadlines }) => useSnapshotRefresh(read(refresh), deadlines),
      { initialProps: { deadlines: [1002, 1005] } },
    );
    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(refresh).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender({ deadlines: [1005] });
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(refresh).toHaveBeenCalledTimes(2);
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does not overflow a long timeout or loop a failed expired-state read', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const refresh = vi.fn().mockRejectedValue(new Error('Unavailable'));
    const { rerender } = renderHook(
      ({ deadlines }) => useSnapshotRefresh(read(refresh), deadlines),
      {
        initialProps: { deadlines: [3_000_000] },
      },
    );
    await act(() => vi.advanceTimersByTimeAsync(2_147_483_647));
    expect(refresh).not.toHaveBeenCalled();
    rerender({ deadlines: [1000] });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender({ deadlines: [1000] });
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it.each([3600, -3600])('uses the response clock with a %i second device offset', async (skew) => {
    vi.useFakeTimers();
    const now = 1_793_000_000;
    vi.setSystemTime((now + skew) * 1000);
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(
      ({ query }) => useSnapshotRefresh(query, [null, now + 12, now + 6]),
      { initialProps: { query: read(refresh, now, Date.now() - 2000) } },
    );
    await tick(3999);
    expect(refresh).not.toHaveBeenCalled();
    await tick(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith({ cancelRefetch: false });
    // The read confirmed there was still a second remaining at the same deadline.
    rerender({ query: read(refresh, now + 5) });
    await tick(1000);
    expect(refresh).toHaveBeenCalledTimes(2);
    rerender({ query: read(refresh, now + 6) });
    await tick(6000);
    expect(refresh).toHaveBeenCalledTimes(3);
    rerender({ query: read(refresh, now + 12) });
    await tick(60000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('waits for a visible real page and rechecks at most once on resume', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { rerender, unmount } = renderHook((query: Read) => useSnapshotRefresh(query, [105]), {
      initialProps: read(refresh, 100),
    });
    await tick(10000);
    expect(refresh).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pageshow'));
    await tick(10);
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender({ ...read(refresh, 101), isPlaceholderData: true });
    await tick(6000);
    rerender({ ...read(refresh, 101), isEnabled: false });
    await tick(6000);
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(read(refresh, 103));
    unmount();
    await tick(6000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not spin on an overdue reply or lose a separate later wait', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook((query: Read) => useSnapshotRefresh(query, [99, 103]), {
      initialProps: read(refresh, 100),
    });
    await tick(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(read(refresh, 101));
    await tick(1999);
    expect(refresh).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
