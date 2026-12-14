import { useEffect, useState } from 'react';
import { useDisplayTimeContext } from '@shared/components/timeContextValue';
import { formatDateTime } from '@shared/utils/datetime';
import type { Configuration } from '../../../user/activities/gacha/types';
import { serverNow } from './configuration';

export function usePoolDate() {
  const context = useDisplayTimeContext();
  return (value: number | null) => formatDateTime(value, undefined, context, 'second');
}

// Only wake up at a scheduled change. Count elapsed time since the response
// against the server clock, including time spent in a background tab.
export function usePoolClock(
  config: Configuration,
  received: number,
  start?: number | null,
  end?: number | null,
) {
  const [tick, setTick] = useState(() => ({ received, at: serverNow(config, received) }));
  const now = tick.received === received ? tick.at : config.server_time;
  useEffect(() => {
    const advance = () => setTick({ received, at: serverNow(config, received) });
    const boundaries = [start, end];
    for (const p of config.pools) if (p.published) boundaries.push(p.starts_at, p.ends_at);
    const at = boundaries.reduce<number>(
      (min, n) => (n != null && n > now ? Math.min(min, n) : min),
      Infinity,
    );
    if (!Number.isFinite(at)) return;
    const delay = (at - config.server_time) * 1000 - (Date.now() - received);
    const timer = window.setTimeout(advance, Math.max(0, Math.min(delay, 2147483647)));
    document.addEventListener('visibilitychange', advance);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', advance);
    };
  }, [config, received, now, start, end]);
  return now;
}
