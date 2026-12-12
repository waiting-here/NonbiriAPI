import { actual, equalSet, forGroup, type Criteria, type Report } from './report';
import type { StatsCopy } from './copy';
export function options(report: Report, copy: StatsCopy) {
  const { tr } = copy;
  return [
    { label: tr('actual'), keys: actual(report) },
    { label: tr('apiAll'), keys: forGroup(report, 'api') },
    { label: tr('gamesAll'), keys: forGroup(report, 'games') },
    { label: tr('eventsAll'), keys: forGroup(report, 'activities') },
    { label: tr('loginOnly'), keys: ['login'] },
  ].filter((option) => option.keys.length > 0);
}

export function groupText(keys: string[], report: Report, copy: StatsCopy) {
  const { tr, label } = copy;
  if (!keys.length) return tr('choose');
  if (
    equalSet(
      keys,
      report.categories.map((item) => item.key),
    )
  )
    return tr('allWithLogin');
  const known = options(report, copy).find((choice) => equalSet(choice.keys, keys));
  if (known) return known.label;
  const pending = new Set(keys);
  const names: string[] = [];
  for (const { key } of report.groups) {
    const all = forGroup(report, key);
    if (all.length > 1 && all.every((item) => pending.has(item))) {
      names.push(label(key, true));
      for (const id of all) pending.delete(id);
    }
  }
  return [...names, ...Array.from(pending, (id) => label(id))].join(' ' + tr('or') + ' ');
}

export function criteriaTitle(filter: Criteria, report: Report, copy: StatsCopy) {
  const { tr } = copy;
  const rows = filter.any.map((keys) => groupText(keys, report, copy));
  if (filter.without.length)
    rows.push(tr('excluded') + ' ' + groupText(filter.without, report, copy));
  return rows.map((row) => (rows.length === 1 ? row : '(' + row + ')')).join(' ' + tr('and') + ' ');
}
