import {
  connectAccountStream,
  isCanonicalSSEID,
  type AccountEventName,
  type AccountStreamOptions,
} from '@shared/query/accountStream';
import { normalizeActivitiesSnapshot } from './normalize';
import type { ActivitiesSnapshot } from './types';

export type ActivityAccountEventResult =
  | { kind: 'replace'; snapshot: ActivitiesSnapshot; revision: string }
  | { kind: 'resync'; reason: 'gap' | 'malformed' }
  | { kind: 'ignore' };

interface ConnectOptions extends AccountStreamOptions {
  requireInitialSnapshot?: boolean;
  onReplace: (snapshot: ActivitiesSnapshot, revision: string) => void;
}

const FRAME_KEYS = [
  'version',
  'channel',
  'type',
  'revision',
  'identity_epoch',
  'occurred_at',
  'data',
] as const;
const GAP_KEYS = ['reason', 'last_event_id'] as const;
const REVISION = /^[1-9][0-9]*$/;
const GAP_REASONS = new Set(['process_restart', 'ring_expired', 'ring_evicted', 'slow_consumer']);
const MAX_SNAPSHOT_FRAME_BYTES = 64 * 1024;
const MAX_DELTA_FRAME_BYTES = 16 * 1024;
const MAX_GAP_FRAME_BYTES = 2 * 1024;
const MAX_REVISION = (1n << 128n) - 1n;

function responseRecord(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(item, key)) ? item : null;
}

function malformed(): ActivityAccountEventResult {
  return { kind: 'resync', reason: 'malformed' };
}

export function parseActivityAccountEvent(
  eventName: AccountEventName,
  rawData: string,
  lastEventId: string,
): ActivityAccountEventResult {
  if (!isCanonicalSSEID(lastEventId)) return malformed();
  const maximumBytes =
    eventName === 'snapshot'
      ? MAX_SNAPSHOT_FRAME_BYTES
      : eventName === 'delta'
        ? MAX_DELTA_FRAME_BYTES
        : MAX_GAP_FRAME_BYTES;
  if (rawData.length > maximumBytes || new TextEncoder().encode(rawData).byteLength > maximumBytes)
    return malformed();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData) as unknown;
  } catch {
    return malformed();
  }
  const frame = responseRecord(parsed, FRAME_KEYS);
  if (
    !frame ||
    frame.version !== 1 ||
    frame.type !== eventName ||
    (frame.channel !== 'activities' && frame.channel !== 'rps') ||
    !Number.isSafeInteger(frame.occurred_at) ||
    (frame.occurred_at as number) < 0 ||
    (frame.occurred_at as number) > 253_402_300_799
  ) {
    return malformed();
  }

  // The shared stream also carries RPS. This consumer never interprets or
  // caches that payload; the owning game feature validates its own union.
  if (frame.channel === 'rps') return { kind: 'ignore' };

  if (eventName === 'gap') {
    if (frame.revision !== null || frame.identity_epoch !== null) return malformed();
    const gap = responseRecord(frame.data, GAP_KEYS);
    if (!gap || typeof gap.reason !== 'string' || !GAP_REASONS.has(gap.reason)) return malformed();
    if (gap.last_event_id !== null && !isCanonicalSSEID(gap.last_event_id)) return malformed();
    return { kind: 'resync', reason: 'gap' };
  }

  if (
    frame.identity_epoch !== null ||
    typeof frame.revision !== 'string' ||
    !REVISION.test(frame.revision) ||
    frame.revision.length > 39 ||
    BigInt(frame.revision) > MAX_REVISION
  ) {
    return malformed();
  }
  try {
    return {
      kind: 'replace',
      snapshot: normalizeActivitiesSnapshot(frame.data),
      revision: frame.revision,
    };
  } catch {
    return malformed();
  }
}

export function connectActivityAccountEvents(options: ConnectOptions): () => void {
  let latestActivitiesRevision: bigint | null = null;
  let waitingForSnapshot = options.requireInitialSnapshot;
  return connectAccountStream(
    {
      ...options,
      onConnectionChange: (state) => {
        if (state === 'disconnected') latestActivitiesRevision = null;
        options.onConnectionChange?.(state);
      },
    },
    (record) => {
      const result = parseActivityAccountEvent(record.eventName, record.data, record.id);
      if (result.kind === 'resync') {
        // A gap can be followed by an equal revision with new time-derived state.
        if (result.reason === 'gap') latestActivitiesRevision = null;
        return result.reason;
      }
      if (result.kind === 'replace') {
        if (waitingForSnapshot && record.eventName !== 'snapshot') return 'malformed';
        waitingForSnapshot = false;
        const revision = BigInt(result.revision);
        if (latestActivitiesRevision === null || revision > latestActivitiesRevision) {
          latestActivitiesRevision = revision;
          options.onReplace(result.snapshot, result.revision);
        }
      }
      return result.kind;
    },
  );
}
