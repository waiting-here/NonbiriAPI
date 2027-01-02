import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeSessionChallenge } from '@shared/query/sessionChallenge';
import { connectActivityAccountEvents, parseActivityAccountEvent } from './accountEvents';

const EVENT_ID = 'sse_abcdefghijklmnopqrstuA';
const EVENT_ID_2 = 'sse_abcdefghijklmnopqrstuQ';
const EVENT_ID_3 = 'sse_abcdefghijklmnopqrstug';
const EVENT_ID_4 = 'sse_abcdefghijklmnopqrstuw';
const ACTIVITY_FIXTURE = {
  loan: {
    enabled: false,
    available: false,
    reason: 'disabled',
    tiers: ['10000', '100000', '1000000'],
  },
  master: { enabled: true, available: true, reason: 'available' },
  welfare: {
    asset_type: 'game',
    pool_asset_type: 'general',
    enabled: true,
    state: 'available',
    site_day: '2026-08-31',
    threshold: '10',
    cap: '2.5',
    pool_balance: '9.999',
    claimed_today: false,
  },
  thursday: {
    enabled: true,
    state: 'open',
    server_now: 1_788_111_000,
    current: {
      period_id: 'thu_abcdefghijklmnopqrstuA',
      revision: '7',
      opens_at: 1_788_110_000,
      closes_at: 1_788_196_400,
      literature: 'plain text',
      entry: '50',
      per_user_limit: 3,
      pool_balance: '123.456',
      my_count: '1',
      my_contributed: '50',
    },
    next: null,
    last_result: null,
  },
} as const;

function frame(
  type: 'snapshot' | 'delta' | 'gap',
  channel: 'activities' | 'rps' = 'activities',
  revision = '8',
) {
  return {
    version: 1,
    channel,
    type,
    revision: type === 'gap' ? null : revision,
    identity_epoch: null,
    occurred_at: 1_788_111_001,
    data: type === 'gap' ? { reason: 'ring_expired', last_event_id: EVENT_ID } : ACTIVITY_FIXTURE,
  };
}

function sseRecord(type: 'snapshot' | 'delta' | 'gap', id: string, value = frame(type)): string {
  return `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(value)}\n\n`;
}

function streamResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

async function flushAsyncWork(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(0);
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('activities account events', () => {
  it('accepts only a full activity snapshot to recover a failed first read', async () => {
    vi.useFakeTimers();
    const onReplace = vi.fn();
    const onResync = vi.fn();
    const stop = connectActivityAccountEvents({
      account: '7',
      requireInitialSnapshot: true,
      onReplace,
      onResync,
      fetchStream: async () =>
        streamResponse(
          sseRecord('snapshot', EVENT_ID, frame('snapshot', 'rps')) +
            sseRecord('delta', EVENT_ID_2, frame('delta', 'activities', '99')) +
            sseRecord('snapshot', EVENT_ID_3) +
            sseRecord('delta', EVENT_ID_4, frame('delta', 'activities', '9')),
        ),
    });
    try {
      await flushAsyncWork();
      expect(onResync).toHaveBeenCalledWith('malformed');
      expect(onReplace.mock.calls.map(([, revision]) => revision)).toEqual(['8', '9']);
    } finally {
      stop();
    }
  });

  it('stops the stream on an account change without retrying a stale cursor', async () => {
    vi.useFakeTimers();
    const notify = vi.fn(),
      remove = observeSessionChallenge(() => notify);
    const fetchStream = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { code: 'account_changed', message: 'Account changed.' } }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    const onResync = vi.fn();
    const stop = connectActivityAccountEvents({
      account: '7',
      onReplace: vi.fn(),
      onResync,
      fetchStream,
    });
    try {
      await flushAsyncWork();
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(30000);
      expect(fetchStream).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledExactlyOnceWith('account_changed');
      expect(onResync).not.toHaveBeenCalled();
    } finally {
      stop();
      remove();
    }
  });
  it('stops reconnecting when the account has signed out during an outage', async () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const remove = observeSessionChallenge(() => notify);
    const fetchStream = vi
      .fn()
      .mockResolvedValueOnce(streamResponse(': connected\n\n'))
      .mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              error: { code: 'unauthorized', message: 'Authentication required.' },
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } },
          ),
      );
    const onResync = vi.fn();
    const stop = connectActivityAccountEvents({
      account: '7',
      onReplace: vi.fn(),
      onResync,
      fetchStream,
      random: () => 1,
    });
    try {
      await flushAsyncWork();
      await vi.advanceTimersByTimeAsync(1000);
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(30000);
      expect(fetchStream).toHaveBeenCalledTimes(2);
      expect(notify).toHaveBeenCalledExactlyOnceWith('unauthorized');
      expect(onResync).toHaveBeenCalledExactlyOnceWith('disconnect');
    } finally {
      stop();
      remove();
    }
  });

  it('can recover from an unrelated proxy denial without signing out', async () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const remove = observeSessionChallenge(() => notify);
    const fetchStream = vi
      .fn()
      .mockResolvedValueOnce(new Response('<html>Unavailable</html>', { status: 401 }))
      .mockResolvedValueOnce(streamResponse(sseRecord('snapshot', EVENT_ID)));
    const onReplace = vi.fn();
    const stop = connectActivityAccountEvents({
      account: '7',
      onReplace,
      onResync: vi.fn(),
      fetchStream,
      random: () => 1,
    });
    try {
      await flushAsyncWork();
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchStream).toHaveBeenCalledTimes(2);
      expect(notify).not.toHaveBeenCalled();
      expect(onReplace).toHaveBeenCalledOnce();
    } finally {
      stop();
      remove();
    }
  });

  it('backs off handshake-only EOFs without treating the HTTP response as healthy', async () => {
    vi.useFakeTimers();
    const fetchStream = vi.fn(async () => streamResponse(': connected\n\n'));
    const state = vi.fn();
    const stop = connectActivityAccountEvents({
      account: '9007199254740993',
      onReplace: vi.fn(),
      onResync: vi.fn(),
      onConnectionChange: state,
      fetchStream,
      random: () => 1,
    });
    await flushAsyncWork();
    expect(fetchStream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchStream).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchStream).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchStream).toHaveBeenCalledTimes(3);
    expect(state).not.toHaveBeenCalledWith('connected');
    stop();
  });

  it('reconnects after three missed heartbeats and ignores late handshake results', async () => {
    vi.useFakeTimers();
    let answer!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const fetchStream = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(pending)
      .mockImplementation(() => new Promise<Response>(() => undefined));
    const onReplace = vi.fn();
    const onResync = vi.fn();
    const stop = connectActivityAccountEvents({
      account: '7',
      onReplace,
      onResync,
      fetchStream,
      random: () => 1,
    });
    try {
      await vi.advanceTimersByTimeAsync(44_999);
      expect(onResync).not.toHaveBeenCalled();
      expect(fetchStream.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(onResync).toHaveBeenCalledExactlyOnceWith('disconnect');
      expect(fetchStream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fetchStream).toHaveBeenCalledTimes(2);
      const late = streamResponse(sseRecord('snapshot', EVENT_ID));
      answer(late);
      await flushAsyncWork();
      expect(onReplace).not.toHaveBeenCalled();
      expect(late.bodyUsed).toBe(true);
      expect(fetchStream.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(46_999);
      expect(fetchStream).toHaveBeenCalledTimes(2);
      expect(onResync).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchStream).toHaveBeenCalledTimes(3);
      const request = new Headers(fetchStream.mock.calls[2]?.[1]?.headers);
      expect(request.get('X-Expected-User-ID')).toBe('7');
      expect(request.has('Last-Event-ID')).toBe(false);
    } finally {
      stop();
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchStream).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('renews on complete records and heartbeats but not on an unfinished frame', async () => {
    vi.useFakeTimers();
    let response!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        response = controller;
      },
      cancel,
    });
    const send = async (text: string) => {
      response.enqueue(new TextEncoder().encode(text));
      await flushAsyncWork();
    };
    const fetchStream = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
      )
      .mockImplementation(() => new Promise<Response>(() => undefined));
    const onReplace = vi.fn();
    const onResync = vi.fn();
    const stop = connectActivityAccountEvents({
      account: '7',
      onReplace,
      onResync,
      fetchStream,
      random: () => 1,
    });
    try {
      await flushAsyncWork();
      await vi.advanceTimersByTimeAsync(30_000);
      await send(sseRecord('snapshot', EVENT_ID));
      expect(onReplace).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      await send(': heartbeat\r\n\r\n');
      await vi.advanceTimersByTimeAsync(30_000);
      await send('\n\n');
      await send('id: ' + EVENT_ID_2 + '\n');
      await vi.advanceTimersByTimeAsync(14_999);
      expect(onResync).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(onResync).toHaveBeenCalledExactlyOnceWith('disconnect');
      expect(fetchStream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fetchStream).toHaveBeenCalledTimes(2);
      const request = new Headers(fetchStream.mock.calls[1]?.[1]?.headers);
      expect(request.get('X-Expected-User-ID')).toBe('7');
      expect(request.get('Last-Event-ID')).toBe(EVENT_ID);
    } finally {
      stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('marks a replay without new frames healthy only after a stable heartbeat', async () => {
    vi.useFakeTimers();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
      },
    });
    const state = vi.fn();
    const replace = vi.fn();
    const stop = connectActivityAccountEvents({
      account: '9007199254740993',
      onReplace: replace,
      onResync: vi.fn(),
      onConnectionChange: state,
      fetchStream: async () =>
        new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    });
    try {
      await flushAsyncWork();
      stream.enqueue(new TextEncoder().encode(': connected\n\n'));
      await flushAsyncWork();
      expect(state).not.toHaveBeenCalledWith('connected');
      await vi.advanceTimersByTimeAsync(15_000);
      stream.enqueue(new TextEncoder().encode(': heartbeat\n\n'));
      await flushAsyncWork();
      expect(state).toHaveBeenLastCalledWith('connected');
      expect(replace).not.toHaveBeenCalled();
    } finally {
      stop();
      await flushAsyncWork();
      expect(body.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('uses both snapshot and delta as complete authoritative replacements', () => {
    for (const type of ['snapshot', 'delta'] as const) {
      const result = parseActivityAccountEvent(type, JSON.stringify(frame(type)), EVENT_ID);
      expect(result.kind).toBe('replace');
      if (result.kind === 'replace') {
        expect(result.revision).toBe('8');
        expect(result.snapshot.thursday.current?.entry).toBe('50');
      }
    }
  });

  it('forces a GET resync for gap, malformed frames, and invalid event ids', () => {
    expect(parseActivityAccountEvent('gap', JSON.stringify(frame('gap')), EVENT_ID)).toEqual({
      kind: 'resync',
      reason: 'gap',
    });
    expect(parseActivityAccountEvent('snapshot', '{', EVENT_ID)).toEqual({
      kind: 'resync',
      reason: 'malformed',
    });
    expect(parseActivityAccountEvent('snapshot', JSON.stringify(frame('snapshot')), '8')).toEqual({
      kind: 'resync',
      reason: 'malformed',
    });
    expect(
      parseActivityAccountEvent(
        'snapshot',
        JSON.stringify({
          ...frame('snapshot'),
          data: { ...ACTIVITY_FIXTURE, pool_source_events: [] },
        }),
        EVENT_ID,
      ),
    ).toEqual(parseActivityAccountEvent('snapshot', JSON.stringify(frame('snapshot')), EVENT_ID));
    const maximumRevision = '340282366920938463463374607431768211455';
    const maximum = parseActivityAccountEvent(
      'snapshot',
      JSON.stringify({ ...frame('snapshot'), revision: maximumRevision }),
      EVENT_ID,
    );
    expect(maximum.kind).toBe('replace');
    if (maximum.kind === 'replace') expect(maximum.revision).toBe(maximumRevision);
    expect(
      parseActivityAccountEvent(
        'snapshot',
        JSON.stringify({
          ...frame('snapshot'),
          revision: '340282366920938463463374607431768211456',
        }),
        EVENT_ID,
      ),
    ).toEqual({ kind: 'resync', reason: 'malformed' });
    expect(parseActivityAccountEvent('snapshot', 'x'.repeat(64 * 1024 + 1), EVENT_ID)).toEqual({
      kind: 'resync',
      reason: 'malformed',
    });
    expect(parseActivityAccountEvent('delta', 'x'.repeat(16 * 1024 + 1), EVENT_ID)).toEqual({
      kind: 'resync',
      reason: 'malformed',
    });
  });

  it('ignores valid RPS frames without interpreting their payload', () => {
    const rps = {
      ...frame('delta', 'rps'),
      data: { participant: 'must-not-enter-activity-cache' },
    };
    expect(parseActivityAccountEvent('delta', JSON.stringify(rps), EVENT_ID)).toEqual({
      kind: 'ignore',
    });
  });

  it('replays with Last-Event-ID, replaces complete snapshots, and reconciles gaps', async () => {
    vi.useFakeTimers();
    const onResync = vi.fn();
    const onReplace = vi.fn();
    const fetchStream = vi
      .fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(
        streamResponse(
          sseRecord('delta', EVENT_ID) +
            sseRecord('snapshot', EVENT_ID_2, frame('snapshot', 'activities', '7')) +
            sseRecord('gap', EVENT_ID_3) +
            sseRecord('snapshot', EVENT_ID_4),
        ),
      )
      .mockImplementation(() => new Promise<Response>(() => undefined));
    const disconnect = connectActivityAccountEvents({
      account: '9007199254740993',
      onReplace,
      onResync,
      fetchStream,
      random: () => 1,
    });
    await flushAsyncWork();
    expect(fetchStream).toHaveBeenCalledTimes(1);
    expect(fetchStream.mock.calls[0]?.[0]).toBe('/api/events');
    expect(new Headers(fetchStream.mock.calls[0]?.[1]?.headers).get('Last-Event-ID')).toBeNull();
    expect(onResync).toHaveBeenCalledWith('gap');
    expect(onResync).toHaveBeenCalledWith('disconnect');
    expect(onResync.mock.calls.filter(([reason]) => reason === 'disconnect')).toHaveLength(1);
    expect(onReplace).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchStream).toHaveBeenCalledTimes(2);
    const replayHeaders = new Headers(fetchStream.mock.calls[1]?.[1]?.headers);
    expect(replayHeaders.get('Last-Event-ID')).toBe(EVENT_ID_4);
    expect(replayHeaders.get('X-Expected-User-ID')).toBe('9007199254740993');
    disconnect();
    expect(fetchStream.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  });

  it.each(['missing body', 'locked body', 'synchronous failure'])(
    'releases an unreadable stream before retrying after %s',
    async (failure) => {
      vi.useFakeTimers();
      const onReplace = vi.fn();
      const onResync = vi.fn();
      const response = streamResponse(': ready\n\n');
      const reader = failure === 'locked body' ? response.body!.getReader() : null;
      const fetchStream = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(() => {
          if (failure === 'synchronous failure') throw new TypeError('Unavailable.');
          return Promise.resolve(
            reader ? response : new Response(null, { headers: response.headers }),
          );
        })
        .mockResolvedValueOnce(streamResponse(sseRecord('snapshot', EVENT_ID)));
      const stop = connectActivityAccountEvents({
        account: '7',
        onReplace,
        onResync,
        fetchStream,
        random: () => 1,
      });
      try {
        await flushAsyncWork();
        expect(fetchStream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
        expect(onReplace).not.toHaveBeenCalled();
        expect(onResync).toHaveBeenCalledExactlyOnceWith('disconnect');
        await vi.advanceTimersByTimeAsync(999);
        expect(fetchStream).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        await flushAsyncWork();
        const headers = new Headers(fetchStream.mock.calls[1]?.[1]?.headers);
        expect(headers.get('X-Expected-User-ID')).toBe('7');
        expect(headers.has('Last-Event-ID')).toBe(false);
        expect(onReplace).toHaveBeenCalledTimes(1);
      } finally {
        reader?.releaseLock();
        stop();
      }
    },
  );

  it('uses jittered 1/2/4/8/15 second reconnect ceilings and deduplicates disconnect GETs', async () => {
    vi.useFakeTimers();
    const fetchStream = vi.fn(() => Promise.reject(new TypeError('offline')));
    const onResync = vi.fn();
    const disconnect = connectActivityAccountEvents({
      account: '9007199254740993',
      onReplace: vi.fn(),
      onResync,
      fetchStream,
      random: () => 1,
    });
    await flushAsyncWork();
    expect(fetchStream).toHaveBeenCalledTimes(1);
    for (const [index, ceiling] of [1_000, 2_000, 4_000, 8_000, 15_000, 15_000].entries()) {
      await vi.advanceTimersByTimeAsync(ceiling - 1);
      expect(fetchStream).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      await flushAsyncWork();
      expect(fetchStream).toHaveBeenCalledTimes(index + 2);
    }
    expect(onResync.mock.calls.filter(([reason]) => reason === 'disconnect')).toHaveLength(1);
    disconnect();

    const jitteredFetch = vi.fn(() => Promise.reject(new TypeError('offline')));
    const stopJittered = connectActivityAccountEvents({
      account: '9007199254740993',
      onReplace: vi.fn(),
      onResync: vi.fn(),
      fetchStream: jitteredFetch,
      random: () => 0,
    });
    await flushAsyncWork();
    await vi.advanceTimersByTimeAsync(799);
    expect(jitteredFetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await flushAsyncWork();
    expect(jitteredFetch).toHaveBeenCalledTimes(2);
    stopJittered();
  });

  it('lets focus perform one immediate reconnect and rejects malformed SSE control fields', async () => {
    vi.useFakeTimers();
    const fetchStream = vi
      .fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(
        streamResponse(
          `id: ${EVENT_ID}\nevent: delta\nevent: delta\ndata: ${JSON.stringify(frame('delta'))}\n\n`,
        ),
      )
      .mockImplementation(() => new Promise<Response>(() => undefined));
    const onResync = vi.fn();
    const disconnect = connectActivityAccountEvents({
      account: '9007199254740993',
      onReplace: vi.fn(),
      onResync,
      fetchStream,
      random: () => 1,
    });
    await flushAsyncWork();
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
    await flushAsyncWork();
    expect(fetchStream).toHaveBeenCalledTimes(2);
    expect(onResync).not.toHaveBeenCalledWith('reconnect');
    expect(onResync).toHaveBeenCalledWith('malformed');
    expect(onResync.mock.calls.filter(([reason]) => reason === 'disconnect')).toHaveLength(1);
    disconnect();
  });
});
