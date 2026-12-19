import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { elapsedClock } from '@shared/operations/elapsedClock';

/**
 * Projects a server timestamp into a local display countdown. The projection
 * can trigger a re-read, but it never decides the authoritative terminal state.
 */
export function useAuthoritativeCountdown(
  identity: string,
  deadline: number | null,
  serverNow: number,
  onElapsed: () => void,
): number | null {
  const source = useMemo(
    () =>
      deadline === null ? null : { identity, deadline, seconds: Math.max(0, deadline - serverNow) },
    [deadline, identity, serverNow],
  );
  const [tick, setTick] = useState<{ source: typeof source; seconds: number } | null>(null);
  const requested = useRef<{ identity: string; deadline: number } | null>(null);
  const readResult = useEffectEvent(onElapsed);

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
        readResult();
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
