import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAuthoritativeCountdown } from './countdown';

describe('authoritative countdown projection', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('counts from the server projection, requests one re-read at zero, and resets by identity', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-31T12:00:00Z'));
    const elapsed = vi.fn();
    const { result, rerender } = renderHook(
      ({ identity, deadline, serverNow }) =>
        useAuthoritativeCountdown(identity, deadline, serverNow, elapsed),
      { initialProps: { identity: 'session:1', deadline: 102, serverNow: 100 } },
    );

    expect(result.current).toBe(2);
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current).toBe(1);
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current).toBe(0);
    expect(elapsed).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(2_000));
    expect(elapsed).toHaveBeenCalledTimes(1);

    rerender({ identity: 'session:1', deadline: 102, serverNow: 102 });
    act(() => vi.advanceTimersByTime(250));
    expect(elapsed).toHaveBeenCalledTimes(1);

    rerender({ identity: 'session:2', deadline: 205, serverNow: 200 });
    expect(result.current).toBe(5);
  });

  it.each([-3_600_000, 3_600_000])(
    'keeps counting across a device clock change of %i ms',
    (shift) => {
      vi.useFakeTimers();
      const elapsed = vi.fn();
      const { result } = renderHook(() => useAuthoritativeCountdown('match', 103, 100, elapsed));
      act(() => vi.advanceTimersByTime(1_000));
      expect(result.current).toBe(2);
      vi.setSystemTime(Date.now() + shift);
      act(() => vi.advanceTimersByTime(1_000));
      expect(result.current).toBe(1);
      expect(elapsed).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1_000));
      expect(result.current).toBe(0);
      expect(elapsed).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('uses the latest reader without starting the same clock again', () => {
    vi.useFakeTimers();
    const reads = vi.fn();
    const { result, rerender } = renderHook(
      (tag: string) => useAuthoritativeCountdown('session', 102, 100, () => reads(tag)),
      { initialProps: 'old' },
    );
    act(() => vi.advanceTimersByTime(750));
    rerender('new');
    act(() => vi.advanceTimersByTime(250));
    expect(result.current).toBe(1);
    act(() => vi.advanceTimersByTime(1_250));
    expect(result.current).toBe(0);
    expect(reads.mock.calls).toEqual([['new']]);
  });

  it('uses each new server time, extension and terminal state before another timer tick', () => {
    vi.useFakeTimers();
    const read = vi.fn();
    const initialProps: { deadline: number | null; now: number } = { deadline: 105, now: 100 };
    const { result, rerender } = renderHook(
      ({ deadline, now }) => useAuthoritativeCountdown('same', deadline, now, read),
      { initialProps },
    );
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current).toBe(4);
    rerender({ deadline: 105, now: 104 });
    expect(result.current).toBe(1);
    act(() => vi.advanceTimersByTime(1_000));
    expect(read).toHaveBeenCalledTimes(1);
    rerender({ deadline: 107, now: 105 });
    expect(result.current).toBe(2);
    act(() => vi.advanceTimersByTime(2_000));
    expect(read).toHaveBeenCalledTimes(2);
    rerender({ deadline: null, now: 107 });
    expect(result.current).toBeNull();
    act(() => vi.advanceTimersByTime(5_000));
    expect(read).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for the foreground after suspension and ignores a second resume event', () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const read = vi.fn();
    const { result, unmount } = renderHook(() =>
      useAuthoritativeCountdown('queue', 120, 100, read),
    );
    hidden.mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    vi.setSystemTime(Date.now() + 25_000);
    act(() => vi.advanceTimersByTime(1_000));
    expect(read).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current).toBe(0);
    expect(read).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(read).toHaveBeenCalledTimes(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['next phase', 'same phase', 'still waiting', 'unmount'] as const)(
    'gives an ongoing state read one short chance to settle at zero (%s)',
    (reply) => {
      vi.useFakeTimers();
      const read = vi.fn();
      let fetching = true;
      const { result, rerender, unmount } = renderHook(
        ({ phase, deadline }) =>
          useAuthoritativeCountdown(phase, deadline, 100, read, () => fetching),
        { initialProps: { phase: 'seat', deadline: 101 } },
      );
      act(() => vi.advanceTimersByTime(1000));
      expect(result.current).toBe(0);
      expect(read).not.toHaveBeenCalled();
      if (reply === 'next phase') {
        fetching = false;
        rerender({ phase: 'deal', deadline: 120 });
        act(() => vi.advanceTimersByTime(500));
        expect(result.current).toBe(20);
        expect(read).not.toHaveBeenCalled();
      } else if (reply === 'unmount') {
        unmount();
        act(() => vi.advanceTimersByTime(500));
        expect(read).not.toHaveBeenCalled();
      } else {
        fetching = reply === 'still waiting';
        act(() => {
          vi.advanceTimersByTime(150);
          window.dispatchEvent(new Event('pageshow'));
          vi.advanceTimersByTime(99);
        });
        expect(read).not.toHaveBeenCalled();
        act(() => vi.advanceTimersByTime(1));
        expect(read).toHaveBeenCalledTimes(1);
        act(() => vi.advanceTimersByTime(1000));
        expect(read).toHaveBeenCalledTimes(1);
      }
    },
  );

  it('keeps the original refresh bound if an older poll advances only the server clock', () => {
    vi.useFakeTimers();
    const read = vi.fn();
    const { rerender } = renderHook(
      (now: number) => useAuthoritativeCountdown('deal', 102, now, read, () => true),
      { initialProps: 100 },
    );
    act(() => vi.advanceTimersByTime(2080));
    rerender(101);
    act(() => vi.advanceTimersByTime(169));
    expect(read).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(read).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(2000));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('keeps the fallback in the foreground and releases it on the next visible tick', () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const read = vi.fn();
    renderHook(() => useAuthoritativeCountdown('deal', 101, 100, read, () => true));
    act(() => vi.advanceTimersByTime(1100));
    hidden.mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(5000);
    });
    expect(read).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(250);
    });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('does not invent a deadline for a terminal projection', () => {
    vi.useFakeTimers();
    const elapsed = vi.fn();
    const { result } = renderHook(() => useAuthoritativeCountdown('terminal', null, 100, elapsed));
    act(() => vi.advanceTimersByTime(10_000));
    expect(result.current).toBeNull();
    expect(elapsed).not.toHaveBeenCalled();
  });
});
