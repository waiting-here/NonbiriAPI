import { ApiError, parseErrorBody, stationHeaders } from '@shared/query/http';
import { captureSessionChallenge } from '@shared/query/sessionChallenge';

export type AccountEventName = 'snapshot' | 'delta' | 'gap';
type StreamFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function supportsAccountStream() {
  return (
    typeof AbortController !== 'undefined' &&
    typeof TextEncoder !== 'undefined' &&
    typeof ReadableStream !== 'undefined' &&
    typeof ReadableStream.prototype.getReader === 'function' &&
    typeof TextDecoder !== 'undefined' &&
    typeof Response !== 'undefined' &&
    'body' in Response.prototype
  );
}

export interface AccountStreamOptions {
  account: string;
  onConnectionChange?: (state: 'connecting' | 'connected' | 'disconnected') => void;
  onResync: (reason: 'gap' | 'malformed' | 'disconnect') => void;
  fetchStream?: StreamFetch;
  random?: () => number;
}

const SSE_ID = /^sse_[A-Za-z0-9_-]{21}[AQgw]$/;
export function isCanonicalSSEID(value: unknown): value is string {
  return typeof value === 'string' && SSE_ID.test(value);
}

// Both station streams send a heartbeat every 15 seconds.
const HEARTBEAT_MS = 15_000;
const STREAM_IDLE_MS = 3 * HEARTBEAT_MS;
const MAX_SNAPSHOT_FRAME_BYTES = 64 * 1024;
const MAX_SSE_RECORD_BYTES = MAX_SNAPSHOT_FRAME_BYTES + 1024;
const RECONNECT_CEILINGS_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
const SSE_CONTENT_TYPE = /^text\/event-stream(?:\s*;\s*charset=utf-8)?$/i;

interface SSERecord {
  eventName: string;
  data: string;
  id: string;
}

class InvalidEventStreamError extends Error {}

function nextSSERecordBoundary(buffer: string): { start: number; end: number } | null {
  let earliest: { start: number; end: number } | null = null;
  for (const separator of ['\r\n\r\n', '\n\n', '\r\r']) {
    const start = buffer.indexOf(separator);
    if (start >= 0 && (earliest === null || start < earliest.start)) {
      earliest = { start, end: start + separator.length };
    }
  }
  return earliest;
}

function parseSSERecord(record: string): SSERecord | null {
  const values = new Map<string, string>();
  let hasField = false;
  for (const line of record.split(/\r\n|\n|\r/)) {
    if (line === '' || line.startsWith(':')) continue;
    hasField = true;
    const separator = line.indexOf(':');
    const field = separator < 0 ? line : line.slice(0, separator);
    let value = separator < 0 ? '' : line.slice(separator + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (!['id', 'event', 'data'].includes(field) || values.has(field)) {
      throw new InvalidEventStreamError('Invalid SSE control field.');
    }
    values.set(field, value);
  }
  if (!hasField) return null;
  if (values.size !== 3) {
    throw new InvalidEventStreamError('Incomplete SSE record.');
  }
  const id = values.get('id');
  const eventName = values.get('event');
  const data = values.get('data');
  if (!id || !eventName || data === undefined) {
    throw new InvalidEventStreamError('Invalid SSE record identity.');
  }
  return { eventName, data, id };
}

async function consumeAccountEventStream(
  response: Response,
  signal: AbortSignal,
  maxRecordBytes: number,
  onRecord: (record: SSERecord) => void,
  onHeartbeat: () => void,
): Promise<void> {
  const contentType = response.headers.get('Content-Type')?.trim() ?? '';
  if (!response.ok || !SSE_CONTENT_TYPE.test(contentType) || !response.body) {
    throw new Error('The account event stream could not be opened.');
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const encoder = new TextEncoder();
  const reader = response.body.getReader();
  const decode = (bytes?: Uint8Array) => {
    try {
      return decoder.decode(bytes, { stream: bytes !== undefined });
    } catch {
      throw new InvalidEventStreamError('Invalid event stream encoding.');
    }
  };
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  if (signal.aborted) cancel();
  else signal.addEventListener('abort', cancel, { once: true });
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done || signal.aborted) break;
      buffer += decode(value);
      let boundary = nextSSERecordBoundary(buffer);
      while (boundary && !signal.aborted) {
        const recordText = buffer.slice(0, boundary.start);
        buffer = buffer.slice(boundary.end);
        if (encoder.encode(recordText).byteLength > maxRecordBytes) {
          throw new InvalidEventStreamError('Oversized SSE record.');
        }
        const record = parseSSERecord(recordText);
        if (record) onRecord(record);
        else if (recordText.startsWith(':')) onHeartbeat();
        boundary = nextSSERecordBoundary(buffer);
      }
      if (encoder.encode(buffer).byteLength > maxRecordBytes) {
        throw new InvalidEventStreamError('Oversized incomplete SSE record.');
      }
    }
    buffer += decode();
    if (buffer.trim() !== '') {
      throw new InvalidEventStreamError('Truncated SSE record.');
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!signal.aborted) cancel();
    reader.releaseLock();
  }
}

function reconnectDelay(attempt: number, random: () => number): number {
  const ceiling = RECONNECT_CEILINGS_MS[Math.min(attempt, RECONNECT_CEILINGS_MS.length - 1)];
  const sample = random();
  const bounded = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
  // Keep every jittered attempt below its frozen ceiling while avoiding a
  // near-zero reconnect herd after a shared network failure.
  return Math.floor(ceiling * (0.8 + bounded * 0.2));
}

interface BoundEventStreamOptions {
  path: '/api/events' | '/api/debug/events';
  account: string;
  maxRecordBytes: number;
  fetchStream?: StreamFetch;
  random?: () => number;
  onConnecting?: () => void;
  onOpen?: () => void;
  onHealthy?: () => void;
  onDisconnect: () => void;
  // Validate the identity and payload before accepting a replay cursor.
  onRecord: (record: SSERecord) => 'healthy' | 'skip' | 'invalid' | 'end';
  onMalformed: () => 'stop' | 'retry';
  onDenied?: (error: ApiError) => void;
}

export function connectBoundEventStream(options: BoundEventStreamOptions): () => void {
  const fetchStream = options.fetchStream ?? fetch;
  const random = options.random ?? Math.random;
  let closed = false;
  let reconnectAttempt = 0;
  let reconnectTimer: number | null = null;
  let activeController: AbortController | null = null;
  let lastEventId: string | null = null;
  const healthy = () => {
    reconnectAttempt = 0;
    options.onHealthy?.();
  };

  const handle = (record: SSERecord) => {
    const result = options.onRecord(record);
    if (result === 'invalid') throw new InvalidEventStreamError('Invalid event.');
    if (result === 'end') {
      close();
      return;
    }
    lastEventId = record.id;
    if (result === 'healthy') healthy();
  };

  let openStream = () => undefined;
  const scheduleReconnect = () => {
    if (closed || reconnectTimer !== null || activeController !== null) return;
    const delay = reconnectDelay(reconnectAttempt, random);
    reconnectAttempt = Math.min(reconnectAttempt + 1, RECONNECT_CEILINGS_MS.length - 1);
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      openStream();
    }, delay);
  };

  openStream = () => {
    if (closed || activeController !== null) return;
    options.onConnecting?.();
    const controller = new AbortController();
    activeController = controller;
    const challenge = captureSessionChallenge(
      options.path,
      options.path === '/api/events' ? options.account : undefined,
    );
    const headers = stationHeaders({ 'X-Expected-User-ID': options.account }, 'text/event-stream');
    if (lastEventId) headers.set('Last-Event-ID', lastEventId);
    let idleTimer: number;
    let deniedStatus: number | undefined;
    const deny = (status: number, code?: string) => {
      close();
      challenge(status, code);
      options.onDenied?.(
        new ApiError(code ?? 'http_error', 'The event stream is unavailable.', status),
      );
    };
    const disconnect = () => {
      if (closed || controller !== activeController) return;
      // A stalled error body must not turn a terminal Debug denial into a retry.
      if (deniedStatus !== undefined) return deny(deniedStatus);
      activeController = null;
      controller.abort();
      options.onDisconnect();
      scheduleReconnect();
    };
    // Include the handshake. Partial records cannot keep a stalled stream alive.
    const renew = () => {
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(disconnect, STREAM_IDLE_MS);
    };
    controller.signal.addEventListener('abort', () => window.clearTimeout(idleTimer), {
      once: true,
    });
    renew();
    // A fetch wrapper can throw before it returns a promise.
    const request = async () =>
      fetchStream(options.path, {
        method: 'GET',
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
    void request()
      .then(async (response) => {
        if (closed || controller.signal.aborted) {
          void response.body?.cancel().catch(() => undefined);
          return;
        }
        if (
          response.status === 409 ||
          (options.path === '/api/events' && response.status === 401) ||
          (options.onDenied && [401, 403, 404].includes(response.status))
        ) {
          if (options.onDenied) deniedStatus = response.status;
          const detail = await parseErrorBody(response);
          if (closed || controller.signal.aborted) return;
          // A proxy error page does not establish that the station login expired.
          if (
            (response.status === 409 && detail?.code === 'account_changed') ||
            (response.status === 401 && detail?.code === 'unauthorized') ||
            options.onDenied
          ) {
            deny(response.status, detail?.code);
            return;
          }
        }
        if (
          !response.ok ||
          !SSE_CONTENT_TYPE.test(response.headers.get('Content-Type')?.trim() ?? '')
        ) {
          void response.body?.cancel().catch(() => undefined);
          throw new Error('The account event stream could not be opened.');
        }
        const openedAt = Date.now();
        options.onOpen?.();
        await consumeAccountEventStream(
          response,
          controller.signal,
          options.maxRecordBytes,
          (record) => {
            renew();
            handle(record);
          },
          () => {
            renew();
            if (Date.now() - openedAt >= HEARTBEAT_MS) healthy();
          },
        );
      })
      .catch((error: unknown) => {
        if (closed || controller.signal.aborted) return;
        if (error instanceof InvalidEventStreamError && options.onMalformed() === 'stop') close();
      })
      .finally(disconnect);
  };

  const reconnectNow = () => {
    if (closed || activeController !== null) return;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    openStream();
  };
  window.addEventListener('online', reconnectNow);
  window.addEventListener('focus', reconnectNow);
  openStream();

  return close;

  function close() {
    closed = true;
    window.removeEventListener('online', reconnectNow);
    window.removeEventListener('focus', reconnectNow);
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    activeController?.abort();
    activeController = null;
  }
}

export function connectAccountStream(
  options: AccountStreamOptions,
  receive: (
    record: SSERecord & { eventName: AccountEventName },
  ) => 'replace' | 'ignore' | 'gap' | 'malformed',
): () => void {
  let disconnected = false;
  return connectBoundEventStream({
    path: '/api/events',
    account: options.account,
    maxRecordBytes: MAX_SSE_RECORD_BYTES,
    fetchStream: options.fetchStream,
    random: options.random,
    onConnecting: () => options.onConnectionChange?.('connecting'),
    onHealthy: () => {
      disconnected = false;
      options.onConnectionChange?.('connected');
    },
    onRecord: ({ id, eventName, data }) => {
      if (
        !isCanonicalSSEID(id) ||
        (eventName !== 'snapshot' && eventName !== 'delta' && eventName !== 'gap')
      )
        return 'invalid';
      const result = receive({ id, eventName, data });
      if (result === 'replace') return 'healthy';
      // With a structurally valid ID, reconcile the skipped payload by GET
      // instead of replaying the same invalid payload on every connection.
      if (result !== 'ignore') options.onResync(result);
      return 'skip';
    },
    onMalformed: () => {
      options.onResync('malformed');
      return 'retry';
    },
    onDisconnect: () => {
      options.onConnectionChange?.('disconnected');
      if (!disconnected) {
        disconnected = true;
        options.onResync('disconnect');
      }
    },
  });
}
