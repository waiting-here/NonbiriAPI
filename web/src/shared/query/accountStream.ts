import { parseErrorBody, stationHeaders } from '@shared/query/http';
import { captureSessionChallenge } from '@shared/query/sessionChallenge';

export type AccountEventName = 'snapshot' | 'delta' | 'gap';
type StreamFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function supportsAccountStream() {
  return (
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

const MAX_SNAPSHOT_FRAME_BYTES = 64 * 1024;
const MAX_SSE_RECORD_BYTES = MAX_SNAPSHOT_FRAME_BYTES + 1024;
const RECONNECT_CEILINGS_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
const SSE_CONTENT_TYPE = /^text\/event-stream(?:\s*;\s*charset=utf-8)?$/i;

interface SSERecord {
  eventName: AccountEventName;
  data: string;
  id: string;
}

class MalformedAccountEventStreamError extends Error {}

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
      throw new MalformedAccountEventStreamError('Invalid SSE control field.');
    }
    values.set(field, value);
  }
  if (!hasField) return null;
  if (values.size !== 3) {
    throw new MalformedAccountEventStreamError('Incomplete SSE record.');
  }
  const id = values.get('id');
  const eventName = values.get('event');
  const data = values.get('data');
  if (
    !isCanonicalSSEID(id) ||
    (eventName !== 'snapshot' && eventName !== 'delta' && eventName !== 'gap') ||
    data === undefined
  ) {
    throw new MalformedAccountEventStreamError('Invalid SSE record identity.');
  }
  return { eventName, data, id };
}

async function consumeAccountEventStream(
  response: Response,
  signal: AbortSignal,
  onRecord: (record: SSERecord) => void,
  onHeartbeat: () => void,
): Promise<void> {
  const contentType = response.headers.get('Content-Type')?.trim() ?? '';
  if (!response.ok || !SSE_CONTENT_TYPE.test(contentType) || !response.body) {
    throw new Error('The account event stream could not be opened.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done || signal.aborted) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = nextSSERecordBoundary(buffer);
      while (boundary && !signal.aborted) {
        const recordText = buffer.slice(0, boundary.start);
        buffer = buffer.slice(boundary.end);
        if (new TextEncoder().encode(recordText).byteLength > MAX_SSE_RECORD_BYTES) {
          throw new MalformedAccountEventStreamError('Oversized SSE record.');
        }
        const record = parseSSERecord(recordText);
        if (record) onRecord(record);
        else onHeartbeat();
        boundary = nextSSERecordBoundary(buffer);
      }
      if (new TextEncoder().encode(buffer).byteLength > MAX_SSE_RECORD_BYTES) {
        throw new MalformedAccountEventStreamError('Oversized incomplete SSE record.');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() !== '') {
      throw new MalformedAccountEventStreamError('Truncated SSE record.');
    }
  } finally {
    await reader.cancel().catch(() => undefined);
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

export function connectAccountStream(
  options: AccountStreamOptions,
  receive: (record: SSERecord) => 'replace' | 'ignore' | 'gap' | 'malformed',
): () => void {
  const fetchStream = options.fetchStream ?? fetch;
  const random = options.random ?? Math.random;
  let closed = false;
  let disconnected = false;
  let reconnectAttempt = 0;
  let reconnectTimer: number | null = null;
  let activeController: AbortController | null = null;
  let lastEventId: string | null = null;
  const healthy = () => {
    reconnectAttempt = 0;
    disconnected = false;
    options.onConnectionChange?.('connected');
  };

  const handle = (record: SSERecord) => {
    // Advancing a structurally valid cursor before payload reconciliation
    // prevents one malformed payload from replaying forever. The required GET
    // supplies authority for the skipped record.
    lastEventId = record.id;
    const result = receive(record);
    if (result === 'replace') healthy();
    else if (result !== 'ignore') options.onResync(result);
  };

  const markDisconnected = () => {
    options.onConnectionChange?.('disconnected');
    if (!disconnected) {
      disconnected = true;
      options.onResync('disconnect');
    }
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
    options.onConnectionChange?.('connecting');
    const controller = new AbortController();
    activeController = controller;
    const challenge = captureSessionChallenge('/api/events');
    const headers = stationHeaders({ 'X-Expected-User-ID': options.account }, 'text/event-stream');
    if (lastEventId) headers.set('Last-Event-ID', lastEventId);
    void fetchStream('/api/events', {
      method: 'GET',
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (closed || controller.signal.aborted) return;
        if (response.status === 409) {
          const detail = await parseErrorBody(response);
          if (closed || controller.signal.aborted) return;
          if (detail?.code === 'account_changed') {
            closed = true;
            challenge(response.status, detail.code);
            return;
          }
        }
        if (
          !response.ok ||
          !SSE_CONTENT_TYPE.test(response.headers.get('Content-Type')?.trim() ?? '')
        ) {
          throw new Error('The account event stream could not be opened.');
        }
        const openedAt = Date.now();
        await consumeAccountEventStream(response, controller.signal, handle, () => {
          if (Date.now() - openedAt >= 15_000) healthy();
        });
      })
      .catch((error: unknown) => {
        if (closed || controller.signal.aborted) return;
        if (error instanceof MalformedAccountEventStreamError) options.onResync('malformed');
      })
      .finally(() => {
        if (activeController === controller) activeController = null;
        if (closed || controller.signal.aborted) return;
        markDisconnected();
        scheduleReconnect();
      });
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

  return () => {
    closed = true;
    window.removeEventListener('online', reconnectNow);
    window.removeEventListener('focus', reconnectNow);
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    activeController?.abort();
    activeController = null;
  };
}
