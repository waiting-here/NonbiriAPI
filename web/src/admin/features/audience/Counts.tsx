import { ReportPeriod } from '../ReportPeriod';
import { EmptyState } from '@shared/components/States';
import { useStatsCopy } from './copy';
import {
  coverageStart,
  partialHistory,
  periodTitle,
  periodDates,
  siteStamp,
  type Period,
  type Report,
} from './report';

export function Counts({ report }: { report: Report }) {
  const { tr, language } = useStatsCopy();
  const { period, day, week, month, previous, registered } = report;
  const number = new Intl.NumberFormat(language);
  const data = [
    [tr('total'), period],
    [tr('day'), day],
    [tr('week'), week],
    [tr('month'), month],
  ] as const;
  const count = (w: Period) => (w.observed ? number.format(w.active) : '—');
  const previousComplete = !partialHistory(report, previous);
  const ongoing = report.today === period.through;
  const difference = period.active - previous.active;
  const start = coverageStart(report);
  const showCoverage =
    partialHistory(report, period) ||
    partialHistory(report, month) ||
    (previous.observed > 0 && !previousComplete);
  const proportion = registered > 0 ? period.current / registered : 0;
  if (start == null || report.offset_minutes == null)
    return <EmptyState title={tr('noObservations')} body={tr('waiting')} />;
  return (
    <div className="activity-counts" aria-label={tr('matchTitle')} role="group">
      <dl className="activity-topline">
        {data.map(([label, w]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <strong>{count(w)}</strong>
              {!w.observed ? (
                <small>{tr('unavailable')}</small>
              ) : (
                <>
                  <ReportPeriod dates={periodDates(w)} />
                  {w.observed < w.days ? (
                    <small>{tr('observed', { days: w.observed })}</small>
                  ) : (
                    partialHistory(report, w) && <small>{tr('partial')}</small>
                  )}
                </>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {period.observed > 0 && (
        <div className="activity-share">
          <div>
            <strong>
              {tr('current')} {number.format(period.current)}
            </strong>
            <span>
              {' '}
              / {tr('population')} {number.format(registered)}
            </span>
            {registered > 0 && (
              <b>
                {proportion.toLocaleString(language, {
                  style: 'percent',
                  maximumFractionDigits: 2,
                })}
              </b>
            )}
          </div>
          {registered > 0 && (
            <meter min={0} max={registered} value={period.current} aria-label={tr('current')} />
          )}
          <div>
            {previousComplete ? (
              <span title={periodTitle(previous)}>
                {tr('comparing')} {count(previous)}{' '}
                {!ongoing && (
                  <b>
                    {difference > 0 ? '+' : ''}
                    {number.format(difference)}
                  </b>
                )}
              </span>
            ) : (
              <span>{tr('noCompare')}</span>
            )}
          </div>
        </div>
      )}
      <div className="activity-notes">
        <span>{tr('until', { date: period.through })}</span>
        {ongoing && <span className="activity-live">{tr('ongoing')}</span>}
      </div>
      {showCoverage && (
        <p className="activity-hint">
          {start === report.started_at
            ? tr('coverage', { date: siteStamp(start, report.offset_minutes) })
            : tr('retained', { date: report.earliest })}
        </p>
      )}
    </div>
  );
}
