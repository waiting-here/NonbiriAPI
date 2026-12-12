import { useState } from 'react';
import { Button, Panel, Segmented } from '@shared/components/ui';
import { useStatsCopy } from './copy';
import { forGroup, type Criteria, type Report } from './report';

type Field = 'day' | 'week' | 'month' | 'period' | 'matching';
export function Breakdown({
  report,
  select,
}: {
  report: Report;
  select: (next: Criteria) => void;
}) {
  const { tr, label, language } = useStatsCopy();
  const [grouped, setGrouped] = useState(true);
  const [sort, setSort] = useState<{ key: Field; desc: boolean }>({ key: 'period', desc: true });
  const rows = [...(grouped ? report.groups : report.categories)].sort(
    (a, b) => (a[sort.key] - b[sort.key]) * (sort.desc ? -1 : 1),
  );
  const max = Math.max(1, ...rows.map((item) => item.period));
  const fields = [
    ['day', tr('day'), report.day],
    ['week', tr('week'), report.week],
    ['month', tr('month'), report.month],
    ['period', tr('full'), report.period],
    ['matching', tr('overlap'), report.period],
  ] as const;
  const order = (key: Field) => setSort({ key, desc: key !== sort.key || !sort.desc });
  return (
    <Panel className="activity-breakdown">
      <div className="activity-heading">
        <h2>{tr('business')}</h2>
        <Segmented
          label={tr('details')}
          value={grouped ? 'groups' : 'items'}
          options={[
            { value: 'groups', label: tr('grouped') },
            { value: 'items', label: tr('ungrouped') },
          ]}
          onChange={(next) => setGrouped(next === 'groups')}
        />
      </div>
      <p className="activity-hint">
        {tr('businessHelp')} {tr('overlapHelp')}
      </p>
      <table aria-label={tr('business')}>
        <thead>
          <tr>
            <th scope="col">{tr('category')}</th>
            {fields.map(([key, title]) => (
              <th
                key={key}
                scope="col"
                aria-sort={key === sort.key ? (sort.desc ? 'descending' : 'ascending') : 'none'}
              >
                <button type="button" onClick={() => order(key)}>
                  {title}{' '}
                  <span aria-hidden="true">{key === sort.key ? (sort.desc ? '↓' : '↑') : '↕'}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const name = label(row.key, grouped);
            const keys = grouped ? forGroup(report, row.key) : [row.key];
            return (
              <tr key={row.key}>
                <th scope="row">
                  <button
                    type="button"
                    onClick={() => select({ any: [keys], without: [] })}
                    aria-label={tr('selectItem', { name })}
                  >
                    {name}
                  </button>
                  {report.period.observed > 0 && (
                    <span aria-hidden="true" className="activity-bar">
                      <i style={{ width: (row.period / max) * 100 + '%' }} />
                    </span>
                  )}
                </th>
                {fields.map(([key, title, w]) => (
                  <td key={key} data-field={key}>
                    <span aria-hidden="true">{title}</span>
                    {w.observed > 0 ? row[key].toLocaleString(language) : '—'}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="activity-actions">
        <Button
          variant="link"
          size="sm"
          onClick={() => document.getElementById('activity-filters')?.focus()}
        >
          {tr('backToTop')}
        </Button>
      </div>
    </Panel>
  );
}
