export interface ForegroundClockSample {
  serverMS: number;
  receivedMS: number;
  roundTripMS: number;
}

// The header is stamped between sending the request and receiving its headers.
// With unknown path asymmetry, their midpoint has at most half an RTT of error.
export function readForegroundClock(
  headers: Headers,
  sentMS: number,
): ForegroundClockSample | undefined {
  const serverMS = Number(headers.get('X-Server-Time-Ms'));
  if (!Number.isSafeInteger(serverMS) || serverMS <= 0) return undefined;
  const receivedMS = performance.now();
  return { serverMS, receivedMS, roundTripMS: receivedMS - sentMS };
}

export const foregroundClockLifetime = 15 * 60_000;

export function bestForegroundClock(
  a: ForegroundClockSample | undefined,
  b: ForegroundClockSample,
) {
  if (!a) return b;
  const [older, newer] = a.receivedMS < b.receivedMS ? [a, b] : [b, a];
  if (newer.receivedMS - older.receivedMS > foregroundClockLifetime) return newer;
  return older.roundTripMS < newer.roundTripMS ? older : newer;
}
