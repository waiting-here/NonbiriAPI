import { DateTimeControl } from '@shared/components/ui/DateTimeControl';
import { ReportPeriod } from '../ReportPeriod';
import { useState } from 'react';
import { Icon } from '@shared/components/Icon';
import { Button, Toggle } from '@shared/components/ui';
import { CriteriaEditor } from './CriteriaEditor';
import { criteriaTitle, options } from './criteria';
import {
  equalSet,
  periodDates,
  shift,
  siteStamp,
  utcLabel,
  type Criteria,
  type Report,
} from './report';
import { useStatsCopy } from './copy';

export function Filters({
  report,
  receivedAt,
  select,
  range,
}: {
  report: Report;
  receivedAt: number;
  select: (next: Criteria | null) => void;
  range: (start: string, end: string) => void;
}) {
  const copy = useStatsCopy();
  const { tr } = copy;
  const { period, today, filter, offset_minutes } = report;
  const stamp = offset_minutes == null ? undefined : siteStamp(report.now, offset_minutes);
  const [builder, setBuilder] = useState(false);
  const [dates, setDates] = useState(false);
  const [start, setStart] = useState(period.from);
  const [end, setEnd] = useState(period.through);
  const choices = options(report, copy);
  const active =
    filter.any.length === 1 && !filter.without.length
      ? choices.findIndex((item) => equalSet(filter.any[0], item.keys))
      : -1;
  const withLogin =
    filter.any.length === 1 &&
    !filter.without.length &&
    equalSet(
      filter.any[0],
      report.categories.map((row) => row.key),
    );
  const dateOptions = [
    { label: tr('today'), from: (day: string) => day },
    { label: tr('last7'), from: (day: string) => shift(day, -6) },
    { label: tr('last30'), from: (day: string) => shift(day, -29) },
    { label: tr('last90'), from: (day: string) => shift(day, -89) },
    { label: tr('thisMonth'), from: (day: string) => day.slice(0, 8) + '01' },
  ];
  const selected =
    period.through === today ? dateOptions.findIndex((row) => row.from(today) === period.from) : -1;
  const expanded = () => {
    setStart(period.from);
    setEnd(period.through);
    setDates(!dates);
  };
  return (
    <div className="activity-filters">
      <div className="activity-facet" role="group" aria-label={tr('window')}>
        <span>{tr('window')}</span>
        <div className="activity-actions">
          {dateOptions.map(({ label, from }, index) => (
            <Button
              key={label}
              size="sm"
              variant="ghost"
              aria-pressed={selected === index}
              onClick={() => {
                setDates(false);
                // A tab may have stayed open across midnight. Advance the
                // server's site day by elapsed time, not the PC's wall clock.
                const elapsed = receivedAt > 0 ? Math.max(0, Date.now() - receivedAt) : 0;
                const last = siteStamp(report.now + elapsed / 1000, offset_minutes ?? 0).slice(
                  0,
                  10,
                );
                range(from(last), last);
              }}
            >
              {label}
            </Button>
          ))}
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={dates}
            aria-pressed={selected < 0}
            onClick={expanded}
          >
            <Icon name="calendar" />
            {selected < 0 ? <ReportPeriod dates={periodDates(period)} /> : tr('dateRange')}
          </Button>
        </div>
        {stamp && offset_minutes != null && (
          <span className="activity-asof">
            {tr('site')} ·{' '}
            <time dateTime={stamp.replace(' ', 'T')}>
              <span>{stamp.slice(0, 10)}</span> {stamp.slice(11)}
            </time>{' '}
            <span>{utcLabel(offset_minutes)}</span>
          </span>
        )}
      </div>
      {dates && (
        <form
          className="activity-dates"
          onSubmit={(e) => {
            e.preventDefault();
            if (start && end && start <= end) {
              setDates(false);
              range(start, end);
            }
          }}
        >
          <label>
            {tr('from')}
            <DateTimeControl
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              min={report.earliest}
              max={today}
              required
            />
          </label>
          <label>
            {tr('through')}
            <DateTimeControl
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              min={report.earliest}
              max={today}
              required
            />
          </label>
          <div className="activity-actions">
            <Button type="submit" variant="primary" disabled={!start || !end || start > end}>
              {tr('apply')}
            </Button>
            <Button variant="ghost" onClick={() => setDates(false)}>
              {tr('cancel')}
            </Button>
          </div>
          {start > end && end && (
            <span role="alert" className="activity-warning">
              {tr('startTooLate')}
            </span>
          )}
        </form>
      )}
      <div className="activity-facet" role="group" aria-label={tr('whom')}>
        <span>{tr('whom')}</span>
        <div className="activity-actions">
          {choices.map(({ label, keys }, index) => (
            <Button
              key={label}
              variant="ghost"
              size="sm"
              aria-pressed={active === index || (index === 0 && withLogin)}
              onClick={() => select(index === 0 ? null : { any: [keys], without: [] })}
            >
              {label}
            </Button>
          ))}
          <Button
            size="sm"
            aria-pressed={active < 0 && !withLogin}
            onClick={() => setBuilder(true)}
          >
            <Icon name="filter" />
            {tr('custom')}
          </Button>
        </div>
        {(active === 0 || withLogin) && (
          <Toggle
            label={tr('includeLogin')}
            checked={withLogin}
            onChange={(checked) =>
              select(
                checked ? { any: [report.categories.map((row) => row.key)], without: [] } : null,
              )
            }
          />
        )}
      </div>
      {active < 0 && !withLogin && (
        <div className="activity-summary">
          <button type="button" onClick={() => setBuilder(true)}>
            {criteriaTitle(filter, report, copy)}
          </button>
          <Button variant="link" size="sm" onClick={() => select(null)}>
            {tr('reset')}
          </Button>
        </div>
      )}
      {builder && (
        <CriteriaEditor
          report={report}
          close={() => setBuilder(false)}
          apply={(next) => {
            setBuilder(false);
            select(next);
          }}
        />
      )}
    </div>
  );
}
