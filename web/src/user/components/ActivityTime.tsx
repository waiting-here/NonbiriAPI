import { useMemo } from 'react';
import { useDisplayTimeContext } from '@shared/components/timeContextValue';
import { observedBrowserTimeZone } from '@shared/components/useBrowserTimeZone';
import { browserOffsetMinutes, formatOffset } from '@shared/time';
import { formatDateTime } from '@shared/utils/datetime';

// The same activity page also shows sign-in dates in the site's time zone.
// Resolve each endpoint separately. A schedule can span a DST transition.
export function ActivityTime({ at }: { at: number }) {
  const context = useDisplayTimeContext();
  const offset = useMemo(() => {
    if (context.mode === 'site') return context.offset_minutes;
    const zone =
      context.browserZone === undefined ? observedBrowserTimeZone() : context.browserZone;
    return browserOffsetMinutes(zone, at * 1000);
  }, [at, context]);
  // If the browser can print a local date but cannot resolve its offset,
  // keep the existing explicit UTC fallback for an unambiguous deadline.
  const label = formatDateTime(
    at,
    undefined,
    context.mode === 'browser' && offset === null ? { ...context, browserZone: null } : context,
  );
  const instant = new Date(at * 1000);
  if (label === '—' || !Number.isFinite(instant.getTime())) return <>—</>;
  return (
    <time dateTime={instant.toISOString()}>
      {label}
      {!label.endsWith(' UTC') && offset !== null && (
        <>
          {' '}
          <bdi className="time-zone-offset">UTC{formatOffset(offset * 60)}</bdi>
        </>
      )}
    </time>
  );
}
