import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@shared/query/http';
import { keepGameLease } from './lease';

afterEach(() => vi.useRealTimers());

it('keeps one renewal in flight and ignores a late conflict after leaving the game', async () => {
  vi.useFakeTimers();
  let reject!: (reason: unknown) => void;
  const request = vi.fn(
    (_session: string, _lease: string, _signal: AbortSignal) =>
      new Promise<number>((_resolve, fail) => {
        reject = fail;
      }),
  );
  const state = vi.fn();
  const conflict = vi.fn();
  const close = keepGameLease('session-one', request, state, conflict);
  await vi.advanceTimersByTimeAsync(6000);
  expect(request).toHaveBeenCalledTimes(1);
  reject(new ApiError('conflict', 'Lease held elsewhere', 409));
  await vi.advanceTimersByTimeAsync(4000);
  expect(conflict).toHaveBeenCalledOnce();
  expect(state.mock.calls.map(([lease]) => lease.value)).toEqual(['renewing', 'lost', 'renewing']);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]![1]).toBe(request.mock.calls[0]![1]);
  close();
  expect(request.mock.calls[1]![2].aborted).toBe(true);
  reject(new ApiError('conflict', 'Late response', 409));
  await vi.advanceTimersByTimeAsync(15000);
  expect(conflict).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledTimes(2);
  expect(state).toHaveBeenCalledTimes(3);
});
