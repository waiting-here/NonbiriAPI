import { connectAccountStream, type AccountEventName } from '@shared/query/accountStream';
import { decimalValue, responseRecord, opaqueID, unixTime } from '../common/strict';
import { normalizeRPSHome, rpsStateEpoch, rpsStateRevision } from './normalize';
import type { RPSHomeState } from './types';

export type RPSStreamResult =
  | { readonly kind: 'replace'; readonly home: RPSHomeState; readonly occurredAt: number }
  | { readonly kind: 'resync'; readonly reason: 'gap' | 'malformed' }
  | { readonly kind: 'ignore' };
const GAP_REASONS = ['process_restart', 'ring_expired', 'ring_evicted', 'slow_consumer'] as const;

export function parseRPSStreamEvent(
  eventName: AccountEventName,
  raw: string,
  lastEventID: string,
): RPSStreamResult {
  try {
    opaqueID(lastEventID, 'sse_', 'SSE event id');
    if (
      new TextEncoder().encode(raw).byteLength >
      (eventName === 'snapshot' ? 65_536 : eventName === 'delta' ? 16_384 : 2_048)
    )
      return { kind: 'resync', reason: 'malformed' };
    const frame = responseRecord(
      JSON.parse(raw) as unknown,
      ['version', 'channel', 'type', 'revision', 'identity_epoch', 'occurred_at', 'data'],
      [],
      'account event frame',
    );
    if (
      frame.version !== 1 ||
      frame.type !== eventName ||
      (frame.channel !== 'activities' && frame.channel !== 'rps')
    )
      return { kind: 'resync', reason: 'malformed' };
    const occurredAt = unixTime(frame.occurred_at, 'account event time');
    if (frame.channel === 'activities') return { kind: 'ignore' };
    if (eventName === 'gap') {
      if (frame.revision !== null || frame.identity_epoch !== null)
        return { kind: 'resync', reason: 'malformed' };
      const gap = responseRecord(frame.data, ['reason', 'last_event_id'], [], 'RPS stream gap');
      if (
        typeof gap.reason !== 'string' ||
        !GAP_REASONS.includes(gap.reason as (typeof GAP_REASONS)[number])
      )
        return { kind: 'resync', reason: 'malformed' };
      if (gap.last_event_id !== null) opaqueID(gap.last_event_id, 'sse_', 'RPS gap event id');
      return { kind: 'resync', reason: 'gap' };
    }
    const home = normalizeRPSHome(frame.data);
    const revision =
      frame.revision === null
        ? null
        : decimalValue(frame.revision, { bits: 128, positive: true }, 'RPS stream revision');
    const epoch =
      frame.identity_epoch === null
        ? null
        : decimalValue(frame.identity_epoch, { bits: 128, positive: true }, 'RPS stream epoch');
    if (revision !== rpsStateRevision(home) || epoch !== rpsStateEpoch(home))
      return { kind: 'resync', reason: 'malformed' };
    return { kind: 'replace', home, occurredAt };
  } catch {
    return { kind: 'resync', reason: 'malformed' };
  }
}

export function connectRPSStream(options: {
  readonly account: string;
  readonly onReplace: (home: RPSHomeState, isDelta: boolean, occurredAt: number) => void;
  readonly onResync: (reason: 'gap' | 'malformed' | 'disconnect') => void;
  readonly onConnection: (state: 'connecting' | 'connected' | 'disconnected') => void;
}): () => void {
  return connectAccountStream(
    {
      account: options.account,
      onConnectionChange: options.onConnection,
      onResync: options.onResync,
    },
    ({ eventName, data, id }) => {
      const result = parseRPSStreamEvent(eventName, data, id);
      if (result.kind === 'replace')
        options.onReplace(result.home, eventName === 'delta', result.occurredAt);
      return result.kind === 'resync' ? result.reason : result.kind;
    },
  );
}
