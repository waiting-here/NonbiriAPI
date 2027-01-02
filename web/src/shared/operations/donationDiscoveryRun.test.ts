import { describe, expect, it, vi } from 'vitest';
import { apiFetch, ApiError } from '@shared/query/http';
import {
  normalizeManagedDiscovery,
  type DiscoveryEvidence,
  type DiscoveryRef,
  type DiscoverySelection,
} from './donationDiscovery';
import { DonationDiscoveryRun } from './donationDiscoveryRun';

const item = { donation_id: '2', key_id: '3' };
const checking: DiscoveryEvidence = {
  state: 'checking',
  revision: '2',
  result: null,
  safe_class: 'none',
  observed_at: 1800000000,
  count: null,
};
const empty: DiscoveryEvidence = { ...checking, state: 'succeeded', result: 'empty', count: '0' };
const transport = () => ({
  select: vi
    .fn<(donation: string | null, cursor: string | null) => Promise<DiscoverySelection>>()
    .mockResolvedValue({ items: [item], next_cursor: null }),
  start: vi
    .fn<(item: DiscoveryRef, key: string) => Promise<DiscoveryEvidence>>()
    .mockResolvedValue(checking),
  read: vi.fn<(item: DiscoveryRef) => Promise<DiscoveryEvidence>>().mockResolvedValue(empty),
  guard: vi.fn(),
  progress: vi.fn(),
  wait: vi.fn(async () => {}),
});

describe('managed donation discovery', () => {
  it('continues through sparse pages and includes keys beyond the visible donation page', async () => {
    const io = transport();
    io.select.mockResolvedValueOnce({ items: [], next_cursor: 'next' });
    const run = new DonationDiscoveryRun({ donation_id: null }, io);
    await run.resume();
    expect(io.select.mock.calls).toEqual([
      [null, null],
      [null, 'next'],
    ]);
    expect(run.phase).toBe('done');
    expect(run.counts).toEqual({ selected: 1, processed: 1, succeeded: 1, failed: 0, skipped: 0 });
    expect(run.results[0]).toMatchObject({ ...item, status: 'succeeded', count: '0' });
  });
  it('reuses the same request key after an uncertain POST and prevents overlapping resumes', async () => {
    const io = transport();
    io.start.mockRejectedValueOnce(new TypeError('connection lost'));
    const run = new DonationDiscoveryRun(item, io);
    await Promise.all([run.resume(), run.resume()]);
    expect(run.phase).toBe('paused');
    expect(io.start).toHaveBeenCalledTimes(1);
    await run.resume();
    expect(io.start.mock.calls[0]).toEqual(io.start.mock.calls[1]);
    expect(run.phase).toBe('done');
  });
  it('resumes an accepted operation by reading it without resending', async () => {
    const io = transport();
    io.read.mockRejectedValueOnce(new TypeError('connection lost'));
    const run = new DonationDiscoveryRun(item, io);
    await run.resume();
    await run.resume();
    expect(io.start).toHaveBeenCalledTimes(1);
    expect(io.read).toHaveBeenCalledTimes(2);
    expect(run.phase).toBe('done');
  });
  it.each([
    ['resource_locked', 423],
    ['conflict', 409],
    ['invalid_request', 400],
  ] as const)(
    'distinguishes %s after acceptance from a rejected submission',
    async (code, status) => {
      const io = transport();
      io.read.mockRejectedValueOnce(new ApiError(code, 'Read unavailable', status));
      const run = new DonationDiscoveryRun(item, io);
      await run.resume();
      expect(run.phase).toBe('paused');
      expect(run.counts.processed).toBe(0);
      expect(run.results).toEqual([]);
      await run.resume();
      expect(io.start).toHaveBeenCalledTimes(1);
      expect(io.read).toHaveBeenCalledTimes(2);
      expect(run.results[0]).toMatchObject({ ...item, status: 'succeeded', count: '0' });
    },
  );
  it('can leave a blocked result unconfirmed and continue a batch without sending it again', async () => {
    const io = transport();
    const next = { donation_id: '2', key_id: '4' };
    io.select.mockResolvedValue({ items: [item, next], next_cursor: null });
    io.read.mockRejectedValueOnce(new ApiError('resource_locked', 'Unavailable', 423));
    const run = new DonationDiscoveryRun({ donation_id: '2' }, io);
    await run.resume();
    expect(run.awaitingResult).toBe(true);
    await run.skipResult();
    expect(run.results.map((row) => row.status)).toEqual(['unconfirmed', 'succeeded']);
    expect(io.start.mock.calls.map(([ref]) => ref)).toEqual([item, next]);
    expect(run.phase).toBe('done');
    expect(run.awaitingResult).toBe(false);
    expect(run.counts.skipped).toBe(1);
  });
  it('stops before the next key, then resumes without skipping or repeating the first', async () => {
    const io = transport();
    const next = { donation_id: '8', key_id: '9' };
    io.select.mockResolvedValue({ items: [item, next], next_cursor: null });
    const run = new DonationDiscoveryRun({ donation_id: null }, io);
    io.read.mockImplementationOnce(async () => {
      run.stop();
      return empty;
    });
    await run.resume();
    expect(run.phase).toBe('paused');
    expect(io.start).toHaveBeenCalledTimes(1);
    await run.resume();
    expect(io.start.mock.calls.map((call) => call[0])).toEqual([item, next]);
    expect(run.counts.succeeded).toBe(2);
  });
  it('finishes after a stop if the last result arrived and selection ended', async () => {
    const io = transport();
    const run = new DonationDiscoveryRun({ donation_id: '2' }, io);
    io.read.mockImplementationOnce(async () => {
      run.stop();
      return empty;
    });
    await run.resume();
    expect(run.counts).toMatchObject({ processed: 1, succeeded: 1 });
    expect(run.phase).toBe('done');
    await run.resume();
    expect(io.start).toHaveBeenCalledTimes(1);
    expect(io.read).toHaveBeenCalledTimes(1);
  });
  it('does not complete a stopped batch with an unread page or an accepted result', async () => {
    const io = transport();
    io.select
      .mockResolvedValueOnce({ items: [item], next_cursor: 'more' })
      .mockResolvedValueOnce({ items: [], next_cursor: null });
    const run = new DonationDiscoveryRun({ donation_id: '2' }, io);
    io.start.mockImplementationOnce(async () => {
      run.stop();
      return checking;
    });
    await run.resume();
    expect(run.phase).toBe('paused');
    expect(run.awaitingResult).toBe(true);
    expect(io.read).not.toHaveBeenCalled();
    io.read.mockImplementationOnce(async () => {
      run.stop();
      return empty;
    });
    await run.resume();
    expect(run.phase).toBe('paused');
    expect(run.counts.processed).toBe(1);
    expect(io.select).toHaveBeenCalledTimes(1);
    await run.resume();
    expect(run.phase).toBe('done');
    expect(io.select).toHaveBeenLastCalledWith('2', 'more');
    expect(io.start).toHaveBeenCalledTimes(1);
    expect(io.read).toHaveBeenCalledTimes(1);
  });
  it('pauses an unfinished read without polling again after a stop', async () => {
    const io = transport();
    const run = new DonationDiscoveryRun({ donation_id: '2' }, io);
    io.read.mockImplementationOnce(async () => {
      run.stop();
      return checking;
    });
    await run.resume();
    expect(run.phase).toBe('paused');
    expect(run.awaitingResult).toBe(true);
    expect(io.wait).not.toHaveBeenCalled();
    await run.resume();
    expect(io.start).toHaveBeenCalledTimes(1);
    expect(io.read).toHaveBeenCalledTimes(2);
    expect(run.phase).toBe('done');
  });
  it('keeps the first key queued when creating its request ID fails', async () => {
    const io = transport();
    const next = { donation_id: '2', key_id: '4' };
    io.select.mockResolvedValue({ items: [item, next], next_cursor: null });
    const run = new DonationDiscoveryRun({ donation_id: '2' }, io);
    const random = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementationOnce(() => {
      throw new Error('Random bytes unavailable');
    });
    try {
      await run.resume();
    } finally {
      random.mockRestore();
    }
    expect(run.phase).toBe('paused');
    expect(run.counts).toMatchObject({ selected: 2, processed: 0 });
    expect(run.current).toEqual(item);
    expect(run.needsRequestKey).toBe(true);
    expect(io.start).not.toHaveBeenCalled();
    await run.resume();
    expect(io.start.mock.calls.map(([ref]) => ref)).toEqual([item, next]);
    expect(run.phase).toBe('done');
    expect(run.counts.processed).toBe(2);
    expect(run.needsRequestKey).toBe(false);
  });
  it.each(
    (['account_changed', 'steward_permission_denied'] as const).flatMap((reason) =>
      (['select', 'start', 'read'] as const).map((step) => [reason, step] as const),
    ),
  )('stops the batch on %s during %s without counting a conflict', async (reason, step) => {
    const io = transport();
    io.select.mockResolvedValue({ items: [item, { ...item, key_id: '4' }], next_cursor: null });
    const changed = new ApiError(
      reason,
      'Access changed',
      reason === 'account_changed' ? 409 : 403,
    );
    io[step].mockRejectedValueOnce(changed);
    const run = new DonationDiscoveryRun({ donation_id: null }, io);
    await run.resume();
    await run.skipResult();
    await run.resume();
    expect(run.error).toBe(changed);
    expect(run.counts.processed).toBe(0);
    expect(run.results).toEqual([]);
    expect(io.select).toHaveBeenCalledOnce();
    expect(io.start).toHaveBeenCalledTimes(step === 'select' ? 0 : 1);
    expect(io.read).toHaveBeenCalledTimes(step === 'read' ? 1 : 0);
  });
  it('distinguishes unavailable, concurrent, superseded, and failed results', async () => {
    const io = transport();
    io.select.mockResolvedValue({
      items: [1, 2, 3, 4].map((id) => ({ donation_id: '2', key_id: String(id) })),
      next_cursor: null,
    });
    io.start
      .mockRejectedValueOnce(new ApiError('resource_locked', 'Unavailable', 423))
      .mockRejectedValueOnce(new ApiError('conflict', 'Checking', 409));
    io.read
      .mockResolvedValueOnce({ ...empty, revision: '3' })
      .mockResolvedValueOnce({ ...checking, state: 'failed', safe_class: 'auth' });
    const run = new DonationDiscoveryRun({ donation_id: '2' }, io);
    await run.resume();
    expect(run.results.map((row) => row.status)).toEqual([
      'ineligible',
      'conflict',
      'superseded',
      'failed',
    ]);
    expect(run.counts).toEqual({ selected: 4, processed: 4, succeeded: 0, failed: 1, skipped: 3 });
  });
  it.each(['', JSON.stringify({ error: { code: 'not_found', message: 'Not found' } })])(
    'pauses on a missing resource or proxy route without treating a 404 as an invalid key (%s)',
    async (body) => {
      const io = transport();
      const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(body, { status: 404 }));
      try {
        io.start.mockImplementation(() =>
          apiFetch('/admin/api/donations/2/keys/3/models/refresh', { method: 'POST' }),
        );
        const run = new DonationDiscoveryRun(item, io);
        await run.resume();
        expect(run.phase).toBe('paused');
        expect(run.error).toMatchObject({ code: 'not_found', status: 404 });
        expect(run.counts.skipped).toBe(0);
        expect(io.read).not.toHaveBeenCalled();
      } finally {
        fetch.mockRestore();
      }
    },
  );
  it('stops on capability loss, validates discovery state and strips unused fields', async () => {
    const io = transport();
    io.start.mockRejectedValue(new ApiError('forbidden', 'Forbidden', 403));
    const run = new DonationDiscoveryRun(item, io);
    await run.resume();
    expect(run.phase).toBe('paused');
    expect(io.read).not.toHaveBeenCalled();
    expect(normalizeManagedDiscovery(empty)).toEqual(empty);
    expect(normalizeManagedDiscovery({ ...empty, secret: 'unexpected' })).toEqual(empty);
    for (const safe_class of ['region', 'unavailable']) {
      const failed = { ...checking, state: 'failed', safe_class };
      expect(normalizeManagedDiscovery(failed)).toEqual(failed);
    }
    for (const malformed of [
      { ...empty, count: '1001' },
      { ...empty, result: 'nonempty' },
      { ...checking, count: '1' },
    ]) {
      expect(() => normalizeManagedDiscovery(malformed)).toThrow();
    }
  });
});
