import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { useSearchState } from '@shared/operations/useSearchState';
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
  const [params, setParams] = useSearchState();
  const location = useLocation();
  const query = reportParams(params);
  const search = query.toString();
  const result = useQuery({
    queryKey: ['admin', user, 'activity-stats', search],
    queryFn: async ({ signal }) => {
      const report = await fetchReport(search, signal);
      // A placeholder has no dataUpdatedAt. Keep the receipt with its own site clock.
      return { report, receivedAt: Date.now() };
    },
    enabled: !!user,
    staleTime: 60_000,
    placeholderData: (previous, entry) => (entry?.queryKey[1] === user ? previous : undefined),
  });
  const snapshot = useRetainedQueryData(result, ['admin', user, 'activity-stats'], !!user);
  const report = snapshot?.report;
  const retained = !result.data || result.isPlaceholderData || !!result.error;
  const edit = (change: (base: URLSearchParams) => URLSearchParams) =>
    setParams(
      (current) => {
        // After a failed replacement, start with the visible report. Later
        // changes in the same render must build on the first edit.
        if (result.error && report && current.toString() === params.toString()) {
          const visible = new URLSearchParams({
            from: report.period.from,
            through: report.period.through,
            grain: report.grain,
          });
          return change(filtered(visible, report.filter));
        }
        return change(reportParams(current));
      },
      { preventScrollReset: true },
    );
  const select = (next: Criteria | null) => edit((base) => filtered(base, next));
  const update = (fields: Record<string, string>) =>
    edit((base) => {
      for (const [key, value] of Object.entries(fields)) base.set(key, value);
      return base;
    });
  const ready = !!report?.cleanup && !retained;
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
      <QueryFeedback query={{ ...result, data: snapshot, retained: !!report && retained }} />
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
                receivedAt={snapshot?.receivedAt ?? 0}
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
