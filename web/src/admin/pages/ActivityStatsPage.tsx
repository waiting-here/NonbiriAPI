import { useEffect } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { PageHeader, ErrorState, LoadingState, EmptyState } from '@shared/components/States';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { Button, Panel } from '@shared/components/ui';
import { useRetainedQueryData } from '@shared/query/useRetainedQueryData';
import { useAdminSession } from '../data';
import { useStatsCopy } from '../features/audience/copy';
import { Filters } from '../features/audience/Filters';
import { Counts } from '../features/audience/Counts';
import { Trend } from '../features/audience/Trend';
import { Breakdown } from '../features/audience/Breakdown';
import { Cleanup } from '../features/audience/Cleanup';
import { fetchReport, filtered, reportParams, type Criteria } from '../features/audience/report';
import '../features/audience/activity.css';

export function ActivityStatsPage() {
  const { tr } = useStatsCopy();
  const session = useAdminSession();
  const user = session.data?.admin.username;
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const query = reportParams(params);
  const search = query.toString();
  const result = useQuery({
    queryKey: ['admin', user, 'activity-stats', search],
    queryFn: ({ signal }) => fetchReport(search, signal),
    enabled: !!user,
    staleTime: 60_000,
    placeholderData: (previous, entry) => (entry?.queryKey[1] === user ? previous : undefined),
  });
  const report = useRetainedQueryData(result, ['admin', user, 'activity-stats'], !!user);
  const retained = !result.data || result.isPlaceholderData || !!result.error;
  // Once a replacement has failed, future edits apply to the filters that
  // are actually on screen. Retry still uses the original failed request.
  const applied =
    retained && result.error && report
      ? filtered(
          new URLSearchParams({
            from: report.period.from,
            through: report.period.through,
            grain: report.grain,
          }),
          report.filter,
        )
      : query;
  const select = (next: Criteria | null) =>
    setParams(filtered(applied, next), { preventScrollReset: true });
  const update = (fields: Record<string, string>) => {
    const next = new URLSearchParams(applied);
    for (const [key, value] of Object.entries(fields)) next.set(key, value);
    setParams(next, { preventScrollReset: true });
  };
  const ready = !!result.data?.cleanup && !result.isPlaceholderData && !result.error;
  useEffect(() => {
    if (!ready || location.hash !== '#cleanup') return;
    const frame = requestAnimationFrame(() => {
      const panel = document.getElementById('cleanup');
      panel?.focus({ preventScroll: true });
      panel?.scrollIntoView?.({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, location.hash, location.key]);
  return (
    <div className="page nb-page-stack activity-stats">
      <PageHeader
        title={tr('title')}
        description={tr('intro')}
        icon="audience"
        actions={
          <Button onClick={() => void result.refetch()} disabled={result.isFetching}>
            {tr('refresh')}
          </Button>
        }
      />
      <QueryFeedback query={{ ...result, data: report, retained: !!report && retained }} />
      {result.error && (
        <div>
          <ErrorState error={result.error} onRetry={() => void result.refetch()} />
          {search && <Button onClick={() => setParams({})}>{tr('reset')}</Button>}
        </div>
      )}
      {!report && !result.error && <LoadingState />}
      {report && report.offset_minutes == null && (
        <EmptyState
          title={tr('settings')}
          body={tr('setTime')}
          action={<Link to="/settings">{tr('settings')}</Link>}
        />
      )}
      {report && report.offset_minutes != null && (
        <>
          <Panel className="activity-overview" aria-busy={result.isFetching}>
            <div id="activity-filters" tabIndex={-1}>
              <Filters
                report={report}
                receivedAt={result.dataUpdatedAt}
                select={select}
                range={(from, through) => update({ from, through })}
              />
            </div>
            <Counts report={report} />
            <Trend report={report} changeGrain={(grain) => update({ grain })} />
            <details className="activity-method">
              <summary>{tr('measured')}</summary>
              <p>{tr('how')}</p>
              <p>{tr('history')}</p>
            </details>
          </Panel>
          {report.started_at != null && (
            <Breakdown
              report={report}
              select={(next) => {
                select(next);
                document.getElementById('activity-filters')?.focus();
                document.getElementById('activity-filters')?.scrollIntoView({ block: 'start' });
              }}
            />
          )}
          <Cleanup report={report} retained={retained} />
        </>
      )}
    </div>
  );
}
