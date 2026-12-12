import { apiFetch } from '@shared/query/http';

export type Grain = 'day' | 'week' | 'month';

export interface Criteria {
  any: string[][];
  without: string[];
}
export interface Period {
  from: string;
  through: string;
  days: number;
  observed: number;
  active: number;
  current: number;
}
export interface Breakdown {
  key: string;
  group: string;
  day: number;
  week: number;
  month: number;
  period: number;
  matching: number;
}
export interface CleanupCount {
  decay: number;
  no_charge: number;
  protection: number;
}
export interface Cleanup extends CleanupCount {
  people: number | null;
  general_milli: string;
  game_milli: string;
  protected_now: number;
  trend: CleanupCount[];
}

export interface Report {
  now: number;
  offset_minutes: number | null;
  started_at: number | null;
  earliest: string;
  today: string;
  grain: Grain;
  registered: number;
  filter: Criteria;
  day: Period;
  week: Period;
  month: Period;
  period: Period;
  previous: Period;
  trend: Period[];
  categories: Breakdown[];
  groups: Breakdown[];
  cleanup: Cleanup | null;
}

export function fetchReport(search: string, signal?: AbortSignal) {
  return apiFetch<Report>('/admin/api/activity-stats' + (search ? '?' + search : ''), { signal });
}

export function reportParams(params: URLSearchParams) {
  const allowed = new Set(['from', 'through', 'grain', 'any', 'without']);
  const value = new URLSearchParams();
  for (const [key, field] of params) if (allowed.has(key)) value.append(key, field);
  return value;
}

export function filtered(params: URLSearchParams, next: Criteria | null) {
  const result = new URLSearchParams(params);
  result.delete('any');
  result.delete('without');
  for (const list of next?.any ?? []) result.append('any', list.join(','));
  if (next?.without.length) result.set('without', next.without.join(','));
  return result;
}

export function forGroup(report: Report, group: string): string[] {
  return report.categories.filter((item) => item.group === group).map((item) => item.key);
}

export function equalSet(a: string[], b: string[]) {
  return a.length === b.length && a.every((key) => b.includes(key));
}

export function actual(report: Report) {
  return report.categories.filter((item) => item.key !== 'login').map((item) => item.key);
}

export function shift(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
}

export function siteStamp(at: number, minutes: number) {
  return new Date((at + minutes * 60) * 1000).toISOString().slice(0, 16).replace('T', ' ');
}

export function utcLabel(minutes: number) {
  const n = Math.abs(minutes);
  return (
    'UTC' +
    (minutes < 0 ? '−' : '+') +
    String(Math.floor(n / 60)).padStart(2, '0') +
    ':' +
    String(n % 60).padStart(2, '0')
  );
}

export function periodTitle(p: Period) {
  return p.days === 1 ? p.from : p.from + ' – ' + p.through;
}

export function points(milli: string) {
  const amount = BigInt(milli);
  const rest = String(amount % 1000n)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return (amount / 1000n).toLocaleString() + (rest ? '.' + rest : '');
}

// Detailed transactions roll off after 30 days even for a one-day query.
export function auditView(report: Report) {
  const start = Date.parse(report.period.from) / 1000 - (report.offset_minutes ?? 0) * 60;
  return report.period.days > 30 || start < report.now - 30 * 86400 ? 'series' : 'operations';
}

export function auditLink(report: Report, asset: 'general' | 'game') {
  const { period, offset_minutes: minutes } = report;
  if (minutes == null || period.days > 366) return null;
  const from = Date.parse(period.from) / 1000 - minutes * 60;
  const to = Math.min(from + period.days * 86400, report.now + 1);
  const params = new URLSearchParams({
    asset,
    view: auditView(report),
    bucket: 'day',
    from: String(from),
    to: String(to),
    kind: 'inactivity_decay',
    channel: 'inactivity',
  });
  return '/economy-audit?' + params.toString();
}
