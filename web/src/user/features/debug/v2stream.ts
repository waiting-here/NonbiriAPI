import { connectBoundEventStream, supportsAccountStream } from '@shared/query/accountStream';
import { ApiError } from '@shared/query/http';
import { normalizeDebugEvent, type DebugEvent } from './v2types';

export type DebugObserverStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface DebugStream {
  close: () => void;
}

export function openDebugStream(
  accountId: string,
  onEvent: (event: DebugEvent) => void,
  onStatus: (status: DebugObserverStatus) => void,
  onError: (error: unknown) => void,
): DebugStream {
  let closed = false;
  const disconnected = () => {
    if (closed) return;
    closed = true;
    onStatus('disconnected');
  };
  function fail(error: ApiError) {
    disconnected();
    onError(error);
  }

  onStatus('connecting');
  if (!supportsAccountStream()) {
    fail(new ApiError('stream_unavailable', 'Streaming responses are unavailable.', 0));
    return { close: disconnected };
  }

  const maxEventBytes = 512 * 1024;
  const stop = connectBoundEventStream({
    path: '/api/debug/events',
    account: accountId,
    maxRecordBytes: maxEventBytes + 1024,
    onOpen: () => onStatus('connected'),
    onDisconnect: () => onStatus('reconnecting'),
    onDenied: fail,
    onRecord: ({ eventName, id, data }) => {
      let event: DebugEvent;
      try {
        if (new TextEncoder().encode(data).byteLength > maxEventBytes) return 'invalid';
        event = normalizeDebugEvent(JSON.parse(data) as unknown);
      } catch {
        return 'invalid';
      }
      if (event.event_id !== id || event.kind !== eventName) return 'invalid';
      onEvent(event);
      if (event.kind === 'session_end') {
        disconnected();
        return 'end';
      }
      return 'healthy';
    },
    onMalformed: () => {
      fail(new ApiError('invalid_response', 'Invalid Debug event.', 200));
      return 'stop';
    },
  });
  return {
    close: () => {
      stop();
      disconnected();
    },
  };
}
