import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@shared/query/http';
import { applyDebugEvent, initialDebugState } from './v2state';
import { openDebugStream } from './v2stream';
import { normalizeDebugSession } from './v2types';

import { observeSessionChallenge } from '@shared/query/sessionChallenge';

const NOW = 1_800_000_000;
const oid = (prefix: string, seed = 'A') => `${prefix}${seed.repeat(21)}A`;
const SESSION_ID = oid('dbs_');
const EVENT_A = oid('dbe_');
const EVENT_B = oid('dbe_', 'B');
const LIMITS = {
  session_bytes: 4_194_304,
  traces: 32,
  events: 128,
  subscribers: 2,
  event_bytes: 524_288,
  trace_bytes: 786_432,
};

function sessionWire(lastEventId: string | null = null) {
  return {
    active: true,
    id: SESSION_ID,
    generation: '5',
    revision: '9',
    mode: 'dry',
    created_at: NOW,
    expires_at: NOW + 3_600,
    idle_expires_at: NOW + 600,
    inflight_count: 0,
    connected_subscribers: 1,
    last_event_id: lastEventId,
    limits: LIMITS,
  };
}

function gapWire() {
  return {
    version: 2,
    event_id: EVENT_A,
    session_id: SESSION_ID,
    generation: '5',
    kind: 'gap',
    occurred_at: NOW + 1,
    data: { reason: 'ring_evicted', first_available_event_id: EVENT_A },
  };
}

function snapshotWire() {
  return {
    version: 2,
    event_id: EVENT_B,
    session_id: SESSION_ID,
    generation: '5',
    kind: 'snapshot',
    occurred_at: NOW + 2,
    data: {
      session: sessionWire(EVENT_B),
      traces: [],
      first_event_id: EVENT_A,
      last_event_id: EVENT_B,
    },
  };
}

const eventHeaders = { 'Content-Type': 'text/event-stream; charset=utf-8' };
const frame = (id: string, kind: string, data: unknown) =>
  `id: ${id}\nevent: ${kind}\ndata: ${JSON.stringify(data)}\n\n`;

function open(fetchMock: typeof fetch, onEvent: Parameters<typeof openDebugStream>[1] = vi.fn()) {
  vi.stubGlobal('fetch', fetchMock);
  const onStatus = vi.fn();
  const onError = vi.fn();
  const stream = openDebugStream('7', onEvent, onStatus, onError);
  return { stream, onEvent, onStatus, onError };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Debug v2 event adapter', () => {
  it.each([
    ['mismatched id', frame(EVENT_B, 'gap', gapWire())],
    ['wrong event kind', frame(EVENT_A, 'snapshot', gapWire())],
    ['incomplete envelope', frame(EVENT_A, 'snapshot', { version: 2, event_id: EVENT_A })],
    ['noncanonical id', frame('other', 'gap', { ...gapWire(), event_id: 'other' })],
    ['repeated id', 'id: ' + EVENT_B + '\n' + frame(EVENT_A, 'gap', gapWire())],
    ['oversized input', ':'.repeat(525_313)],
    ['truncated JSON', 'id: ' + EVENT_A + '\nevent: gap\ndata: {\n\n'],
    ['truncated frame', frame(EVENT_A, 'gap', gapWire()).trimEnd()],
    ['invalid UTF-8', Uint8Array.of(255)],
  ])('fails closed on %s', async (_label, body) => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(body, { headers: eventHeaders }),
    );
    const { onEvent, onStatus, onError, stream } = open(fetchMock);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onEvent).not.toHaveBeenCalled();
    expect(onStatus.mock.calls.flat()).toEqual(['connecting', 'connected', 'disconnected']);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(ApiError);
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ code: 'invalid_response', status: 200 });
    stream.close();
    expect(onStatus).toHaveBeenCalledTimes(3);
  });

  it('accepts a valid gap and snapshot and resumes from the last accepted event', async () => {
    vi.useFakeTimers();
    let state = initialDebugState(normalizeDebugSession(sessionWire()));
    const observed: (string | null)[] = [];
    const frameBytes = new TextEncoder().encode(
      ': ready\r\n\r\n' +
        frame(EVENT_A, 'gap', gapWire()) +
        frame(EVENT_B, 'snapshot', snapshotWire()),
    );
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              for (let i = 0; i < frameBytes.length; i += 23)
                controller.enqueue(frameBytes.slice(i, i + 23));
              controller.close();
            },
          }),
          { headers: eventHeaders },
        ),
      )
      .mockImplementation(() => new Promise<Response>(() => {}));
    const { stream, onStatus, onError } = open(fetchMock, (event) => {
      state = applyDebugEvent(state, event);
      observed.push(state.gap);
    });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(observed).toEqual(['ring_evicted', null]);
    expect(state.session).toEqual(normalizeDebugSession(sessionWire(EVENT_B)));
    expect(onError).not.toHaveBeenCalled();
    expect(onStatus.mock.calls.flat()).toEqual(['connecting', 'connected', 'reconnecting']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe('/api/debug/events');
      expect(init?.credentials).toBe('same-origin');
      const headers = new Headers(init?.headers);
      expect(headers.get('Accept')).toBe('text/event-stream');
      expect(headers.get('X-Expected-User-ID')).toBe('7');
    }
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).has('Last-Event-ID')).toBe(false);
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get('Last-Event-ID')).toBe(EVENT_B);
    stream.close();
    expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  });

  it.each([
    [409, 'account_changed'],
    [401, 'unauthorized'],
    [403, 'forbidden'],
  ] as const)('stops on %s without automatic retries', async (status, code) => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const release = observeSessionChallenge(() => notify);
    try {
      const fetchMock = vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify({ error: { code, message: 'denied' } }), {
            status,
            headers: { 'Content-Type': 'application/json' },
          }),
      );
      const { stream, onError, onEvent } = open(fetchMock);
      await vi.advanceTimersByTimeAsync(15_000);
      window.dispatchEvent(new Event('focus'));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(onEvent).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ status, code }));
      if (status === 409) expect(notify).toHaveBeenCalledWith('account_changed');
      stream.close();
    } finally {
      release();
    }
  });

  it('keeps a Debug denial terminal when the error detail stalls', async () => {
    vi.useFakeTimers();
    const response = new Response(null, { status: 403 });
    vi.spyOn(response, 'json').mockImplementation(() => new Promise<never>(() => undefined));
    const fetchStream = vi.fn<typeof fetch>().mockResolvedValueOnce(response);
    const { stream, onError, onEvent, onStatus } = open(fetchStream);
    try {
      await vi.advanceTimersByTimeAsync(60_000);
      window.dispatchEvent(new Event('focus'));
      expect(fetchStream).toHaveBeenCalledTimes(1);
      expect(fetchStream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(onError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ status: 403, code: 'http_error' }),
      );
      expect(onStatus.mock.calls.flat()).toEqual(['connecting', 'disconnected']);
      expect(onEvent).not.toHaveBeenCalled();
    } finally {
      stream.close();
    }
  });

  it('ignores an account change returned after unmount', async () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const release = observeSessionChallenge(() => notify);
    try {
      const { stream, onError, onEvent } = open(
        async () =>
          new Response(JSON.stringify({ error: { code: 'account_changed', message: 'denied' } }), {
            status: 409,
          }),
      );
      stream.close();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(onError).not.toHaveBeenCalled();
      expect(onEvent).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });
});
