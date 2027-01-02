import { Button } from '@shared/components/ui/Button';
import { useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  browserOffsetMinutes,
  fetchTimeContext,
  fixedOffsetZone,
  timeContextQueryKey,
  type TimeStation,
} from '../time';
import { browserContext, DisplayTimeContext, unavailableSiteContext } from './timeContextValue';
import { TimeZoneLabel, UtcFilterNotice } from './TimeZoneLabel';
import { useBrowserTimeZone } from './useBrowserTimeZone';

function BrowserTimeProvider({ children }: { children: ReactNode }) {
  const zone = useBrowserTimeZone();
  const value = useMemo(() => ({ ...browserContext, browserZone: zone }), [zone]);
  return <DisplayTimeContext.Provider value={value}>{children}</DisplayTimeContext.Provider>;
}

/** Provides a reactive context scoped to this station and its descendants. */
export function TimeContextProvider({
  station,
  children,
}: {
  station: TimeStation;
  children: ReactNode;
}) {
  const query = useQuery({
    queryKey: timeContextQueryKey(station),
    queryFn: ({ signal }) => fetchTimeContext(station as Exclude<TimeStation, 'user'>, signal),
    enabled: station !== 'user',
    staleTime: 30_000,
    retry: false,
  });
  if (station === 'user') return <BrowserTimeProvider>{children}</BrowserTimeProvider>;
  const value = query.isSuccess && query.data ? query.data : unavailableSiteContext;
  return <DisplayTimeContext.Provider value={value}>{children}</DisplayTimeContext.Provider>;
}

/** One context notice for a group of time inputs. */
export function TimeContextNotice({
  station,
  utcFilters = false,
}: {
  station: TimeStation;
  utcFilters?: boolean;
}) {
  const { t } = useTranslation();
  const browserZone = useBrowserTimeZone();
  const query = useQuery({
    queryKey: timeContextQueryKey(station),
    queryFn: ({ signal }) => fetchTimeContext(station as Exclude<TimeStation, 'user'>, signal),
    enabled: station !== 'user',
    staleTime: 30_000,
    retry: false,
  });
  if (station === 'user')
    return (
      <p className="field-help time-context-notice" role="status">
        {utcFilters ? (
          <UtcFilterNotice browserZone={browserZone} />
        ) : browserZone ? (
          <TimeZoneLabel local zone={browserZone} />
        ) : (
          t('common.time.fallback')
        )}
      </p>
    );
  const offset = query.isSuccess ? query.data?.offset_minutes : null;
  const browserOffset = browserOffsetMinutes(browserZone);
  return (
    <p className="field-help time-context-notice" role="status">
      {query.isError ? (
        <>
          {t('common.time.contextFailed')}{' '}
          <Button type="button" variant="link" onClick={() => void query.refetch()}>
            {t('common.retry')}
          </Button>
        </>
      ) : !query.isSuccess ? (
        t('common.time.contextLoading')
      ) : offset === null || offset === undefined ? (
        t('common.time.siteUnavailable')
      ) : (
        <>
          <TimeZoneLabel zone={fixedOffsetZone(offset)} />
          {browserOffset !== null && browserOffset !== offset && (
            <span className="time-zone-difference">
              <span aria-hidden="true"> · </span>
              {t('common.time.siteBrowserNotice')}
            </span>
          )}
        </>
      )}
    </p>
  );
}
