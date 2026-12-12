import { EmptyState } from '@shared/components/States';
import { useStatsCopy } from './copy';
import { periodTitle, siteStamp, type Period, type Report } from './report';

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
  const previousComplete = previous.observed === previous.days;
  const difference = period.active - previous.active;
  const coverage =
    report.started_at != null && report.offset_minutes != null
      ? siteStamp(report.started_at, report.offset_minutes)
      : null;
  const proportion = registered > 0 ? period.current / registered : 0;
  if (!coverage) return <EmptyState title={tr('noObservations')} body={tr('waiting')} />;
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
                  <span>{periodTitle(w)}</span>
                  {w.observed < w.days && <small>{tr('observed', { days: w.observed })}</small>}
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
                <b>
                  {difference > 0 ? '+' : ''}
                  {number.format(difference)}
                </b>
              </span>
            ) : (
              <span>{tr('noCompare')}</span>
            )}
          </div>
        </div>
      )}
      <div className="activity-notes">
        <span>{tr('until', { date: period.through })}</span>
        {report.today === period.through && <span className="activity-live">{tr('ongoing')}</span>}
      </div>
      {(period.observed < period.days || month.observed < month.days) && (
        <p className="activity-hint">{tr('coverage', { date: coverage })}</p>
      )}
    </div>
  );
}
