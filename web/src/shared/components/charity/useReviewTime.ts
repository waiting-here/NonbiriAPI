import { useEffect, useState } from 'react';
import { elapsedClock } from '@shared/operations/elapsedClock';

/** Age the visible review queue without issuing another list request. */
export function useReviewTime(serverNow: number | undefined, receivedAt: number, enabled: boolean) {
  const origin = serverNow ?? receivedAt / 1000;
  const [sample, setSample] = useState({ origin, now: origin });
  useEffect(() => {
    if (!enabled) return;
    const elapsed = elapsedClock(receivedAt);
    const update = () => {
      const age = elapsed();
      if (!document.hidden) setSample({ origin, now: origin + age / 1000 });
    };
    update();
    const timer = window.setInterval(update, 60_000);
    document.addEventListener('visibilitychange', update);
    window.addEventListener('pageshow', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('pageshow', update);
    };
  }, [enabled, origin, receivedAt]);
  return sample.origin === origin ? sample.now : origin;
}
