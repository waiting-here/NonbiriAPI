import { ReportPeriod } from '../ReportPeriod';
import { useId, useState } from 'react';
import { Segmented } from '@shared/components/ui';
import { partialHistory, periodTitle, periodDates, type Grain, type Report } from './report';
import { useStatsCopy } from './copy';

function scale(max: number) {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, max / 4)));
  const step =
    ([1, 2, 2.5, 5, 10].find((n) => n * magnitude >= max / 4 && Number.isInteger(n * magnitude)) ??
      10) * magnitude;
  return { step, top: step * 4 };
}

export function Trend({
  report,
  changeGrain,
}: {
  report: Report;
  changeGrain: (grain: Grain) => void;
}) {
  const { tr, language } = useStatsCopy();
  const [metric, setMetric] = useState<'active' | 'cleanup'>('active');
  const [focus, setFocus] = useState<number | null>(null);
  const gradient = useId();
  const { trend, cleanup } = report;
  const data = trend.map((period, index) => {
    const run = cleanup?.trend[index];
    if (metric === 'cleanup' && run) return run.decay + run.protection;
    return period.observed ? period.active : null;
  });
  const format = (n: number | null) => (n == null ? tr('unavailable') : n.toLocaleString(language));
  const active = focus == null || focus >= trend.length ? trend.length - 1 : focus;
  const target = trend[active];
  const values = data.map((n) => n ?? 0);
  const { top, step } = scale(Math.max(...values));
  const x = (i: number) => (100 * (i + 0.5)) / data.length;
  const y = (v: number) => 100 - (100 * v) / top;
  const first = data.findIndex((n) => n != null);
  const line =
    first < 0
      ? ''
      : values
          .slice(first)
          .map((v, i) => (i === 0 ? 'M' : 'L') + x(first + i) + ' ' + y(v))
          .join(' ');
  const tickCount = Math.min(5, data.length);
  const ticks = Array.from({ length: tickCount }, (_, i) =>
    Math.round((i * (data.length - 1)) / Math.max(1, tickCount - 1)),
  );
  const caption = metric === 'active' ? tr('people') : tr('execution');
  const note = (period: Report['period']) => {
    if (period.observed > 0 && partialHistory(report, period)) return tr('partial');
    return period.through === report.today ? tr('ongoing') : '';
  };
  const hint =
    metric === 'active' ? note(target) : target.through === report.today ? tr('ongoing') : '';
  const selection = [periodTitle(target), caption + ' ' + format(data[active]), hint]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="activity-trend" data-metric={metric}>
      <div className="activity-heading">
        <h2>{tr('trend')}</h2>
        <div className="activity-actions">
          {cleanup && (
            <Segmented
              label={tr('switchMetric')}
              value={metric}
              options={[
                { label: tr('people'), value: 'active' },
                { label: tr('execution'), value: 'cleanup' },
              ]}
              onChange={setMetric}
            />
          )}
          <Segmented
            label={tr('frequency')}
            value={report.grain}
            options={[
              { label: tr('dayGrain'), value: 'day' },
              { label: tr('weekGrain'), value: 'week' },
              { label: tr('monthGrain'), value: 'month' },
            ]}
            onChange={(next) => {
              setFocus(null);
              changeGrain(next);
            }}
          />
        </div>
      </div>
      <div className="activity-cursor">
        <ReportPeriod dates={periodDates(target)} />
        <b>
          {caption} {format(data[active])}
        </b>
        {hint && <span>{hint}</span>}
        {metric === 'cleanup' && (
          <span>
            {tr('entire')} · {tr('totalRuns')}
          </span>
        )}
      </div>
      <div className="activity-graph">
        <div className="activity-axis" aria-hidden="true">
          {[4, 3, 2, 1, 0].map((i) => (
            <span key={i}>{format(step * i)}</span>
          ))}
        </div>
        <div className="activity-plot">
          <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
            <defs>
              <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="currentColor" stopOpacity=".24" />
                <stop offset="100%" stopColor="currentColor" stopOpacity=".02" />
              </linearGradient>
            </defs>
            {first !== 0 && (
              <rect
                x="0"
                y="0"
                width={first < 0 ? 100 : (100 * first) / data.length}
                height={100}
                className="activity-unknown"
              />
            )}
            {[0, 25, 50, 75, 100].map((v) => (
              <line
                key={v}
                x1="0"
                y1={v}
                x2="100"
                y2={v}
                vectorEffect="non-scaling-stroke"
                className="activity-gridline"
              />
            ))}
            {line && first < data.length - 1 && (
              <>
                <path
                  d={line + ' L' + x(data.length - 1) + ' 100 L' + x(first) + ' 100 Z'}
                  fill={'url(#' + gradient + ')'}
                />
                <path
                  d={line}
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
              </>
            )}
            <line
              x1={x(active)}
              x2={x(active)}
              y1="0"
              y2="100"
              stroke="currentColor"
              strokeDasharray="4 4"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {data.map(
            (n, i) =>
              n != null &&
              (i === active || data.length <= 32 || i === first) && (
                <i
                  key={i}
                  aria-hidden="true"
                  data-selected={i === active}
                  style={{ left: x(i) + '%', top: y(n) + '%' }}
                />
              ),
          )}
          {data.length > 1 && (
            <input
              type="range"
              min={0}
              max={data.length - 1}
              value={active}
              aria-label={caption}
              aria-valuetext={selection}
              onChange={(e) => setFocus(e.target.valueAsNumber)}
              onPointerMove={(e) => {
                if (e.pointerType !== 'mouse') return;
                const rect = e.currentTarget.getBoundingClientRect();
                setFocus(
                  Math.min(
                    data.length - 1,
                    Math.max(0, Math.floor(((e.clientX - rect.left) * data.length) / rect.width)),
                  ),
                );
              }}
            />
          )}
        </div>
        <div className="activity-ticks" aria-hidden="true">
          {ticks.map((i) => (
            <span key={i}>
              {trend[i].from.slice(data.length > 365 && report.grain === 'day' ? 2 : 5)}
            </span>
          ))}
        </div>
      </div>
      <details className="activity-intervals">
        <summary>
          {tr('showTable')} · {trend.length}
        </summary>
        <div role="region" aria-label={tr('showTable')} tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">{tr('time')}</th>
                <th scope="col">{tr('people')}</th>
                {cleanup && (
                  <>
                    <th scope="col">{tr('decayed')}</th>
                    <th scope="col">{tr('protected')}</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {trend.map((w, i) => (
                <tr key={w.from}>
                  <th scope="row">
                    <ReportPeriod dates={periodDates(w)} />
                  </th>
                  <IntervalValue
                    label={tr('people')}
                    value={format(dataForPeriod(w))}
                    note={note(w)}
                  />
                  {cleanup && (
                    <>
                      <IntervalValue label={tr('decayed')} value={format(cleanup.trend[i].decay)} />
                      <IntervalValue
                        label={tr('protected')}
                        value={format(cleanup.trend[i].protection)}
                      />
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function IntervalValue({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <td>
      <span className="activity-interval-label" aria-hidden="true">
        {label}
      </span>
      <span>
        {value}
        {note && <small>{note}</small>}
      </span>
    </td>
  );
}

function dataForPeriod(w: Report['period']) {
  return w.observed ? w.active : null;
}
