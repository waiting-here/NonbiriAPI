import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { elapsedClock } from '@shared/operations/elapsedClock';

// A poll can start in the same turn as the countdown reaches zero. Allow it
// to publish the next phase before an explicit refetch would cancel it.
const pendingReadGraceMs = 250;

export function useQueryCountdown(
  stateKey: QueryKey,
  identity: string,
  deadline: number | null,
  serverNow: number,
  onElapsed: () => void,
) {
  const client = useQueryClient();
  return useAuthoritativeCountdown(
    identity,
    deadline,
    serverNow,
    onElapsed,
    () => client.getQueryState(stateKey)?.fetchStatus === 'fetching',
  );
}

/**
 * Projects a server timestamp into a local display countdown. The projection
 * can trigger a re-read, but it never decides the authoritative terminal state.
 */
export function useAuthoritativeCountdown(
  identity: string,
  deadline: number | null,
  serverNow: number,
  onElapsed: () => void,
  isReading?: () => boolean,
): number | null {
  const source = useMemo(
    () =>
      deadline === null ? null : { identity, deadline, seconds: Math.max(0, deadline - serverNow) },
    [deadline, identity, serverNow],
  );
  const [tick, setTick] = useState<{ source: typeof source; seconds: number } | null>(null);
  const requested = useRef<{ identity: string; deadline: number } | null>(null);
  const readResult = useEffectEvent(onElapsed);
  const pending = useEffectEvent(() => isReading?.() ?? false);
  const deferred = useRef<number | undefined>(undefined);

  // A stale poll may advance serverNow without advancing the phase. Only a
  // different deadline or identity can retire the outstanding boundary read.
  useEffect(() => {
    return () => {
      if (deferred.current === undefined) return;
      window.clearTimeout(deferred.current);
      deferred.current = undefined;
      requested.current = null;
    };
  }, [identity, deadline]);

  useEffect(() => {
    if (!source) return;
    const elapsed = elapsedClock();
    let timer: number | undefined;
    let shown = source.seconds;
    const update = () => {
      window.clearTimeout(timer);
      const left = Math.max(0, source.seconds * 1_000 - elapsed());
      if (document.hidden) return;
      const seconds = Math.ceil(left / 1_000);
      if (shown !== seconds) {
        shown = seconds;
        setTick({ source, seconds });
      }
      if (seconds > 0) {
        // Aim for the next second boundary, even if a previous callback came late.
        timer = window.setTimeout(update, Math.ceil(left - (seconds - 1) * 1_000));
      } else if (
        requested.current?.identity !== source.identity ||
        requested.current.deadline !== source.deadline
      ) {
        requested.current = source;
        if (!pending()) {
          readResult();
          return;
        }
        deferred.current = window.setTimeout(() => {
          deferred.current = undefined;
          if (document.hidden) requested.current = null;
          else readResult();
        }, pendingReadGraceMs);
      }
    };
    if (!document.hidden) timer = window.setTimeout(update, shown ? 1_000 : 0);
    document.addEventListener('visibilitychange', update);
    window.addEventListener('pageshow', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('pageshow', update);
    };
  }, [source]);

  if (!source) return null;
  return tick?.source === source ? tick.seconds : source.seconds;
}
