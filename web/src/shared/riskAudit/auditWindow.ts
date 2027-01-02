import { validResourceID } from '@shared/utils/identifiers';
import { exceedsSearchLimit } from '@shared/utils/textLimits';
import type { Filters, TaskKind, TaskScan } from './api';

export type UsageSignal = '' | 'any' | 'rpm' | 'concurrency';
export type ReviewWindow = {
  from: number;
  to: number;
  kind?: string;
  model?: string;
  saved?: { kind: TaskKind; id: string };
};
export type Inspect = (id: string, trigger: HTMLButtonElement, period?: ReviewWindow) => void;
export type ReviewSearch = {
  from?: number;
  to?: number;
  lookback_hours?: number;
  kind: string;
  model?: string;
  signal?: UsageSignal;
};

export const taskPrefix = {
  users: 'audit_users_',
  user_ips: 'audit_user_ips_',
  shared_ips: 'audit_ips_',
  client_hits: 'audit_',
} as const;

export function usageSignal(value: string | null): UsageSignal {
  if (value === 'rpm' || value === 'concurrency') return value;
  return value === 'all' || value === '' ? '' : 'any';
}

export const auditModelBytes = 512;
export function modelTooLong(model = '') {
  return exceedsSearchLimit(model, { bytes: auditModelBytes });
}

const filterFields = ['from', 'to', 'lookback_hours', 'kind', 'model'] as const;
export function initialWindow(params?: URLSearchParams): Filters {
  const result: Filters = { kind: 'total', limit: 100 };
  if (!params) return result;
  for (const key of ['from', 'to', 'lookback_hours'] as const) {
    const raw = params.get('audit_' + key);
    if (raw && /^[1-9][0-9]{0,11}$/.test(raw) && Number.isSafeInteger(Number(raw)))
      result[key] = Number(raw);
  }
  const kind = params.get('audit_kind');
  if (kind && ['total', 'self', 'charity', 'unclassified'].includes(kind)) result.kind = kind;
  const model = params.get('audit_model');
  // An invalid model is still a filter. Let the reviewer correct it before reading any matches.
  if (model && params.get('audit_tab') === 'clients') result.model = model;
  return result;
}

export function setWindow(p: URLSearchParams, value: ReviewSearch) {
  const previous = initialWindow(p);
  if (
    previous.from !== value.from ||
    previous.to !== value.to ||
    previous.lookback_hours !== value.lookback_hours ||
    previous.kind !== value.kind ||
    previous.model !== value.model
  ) {
    for (const kind of Object.keys(taskPrefix) as TaskKind[]) clearSelection(p, kind);
    for (const k of ['from', 'to', 'watermark', 'total', 'page']) p.delete('audit_access_' + k);
  }
  for (const key of filterFields) {
    const v = value[key];
    if (v === undefined || v === '') p.delete('audit_' + key);
    else p.set('audit_' + key, String(v));
  }
  if (value.signal !== undefined) p.set('audit_signal', value.signal || 'all');
}

export function selectTask(p: URLSearchParams, scan: TaskScan, search?: ReviewSearch) {
  const prefix = taskPrefix[scan.kind];
  // A saved result always has a fixed window. A new relative query can be
  // repeated later without silently searching yesterday's interval.
  setWindow(
    p,
    search ?? {
      from: scan.from,
      to: scan.to,
      kind: scan.call_kind,
      model: scan.model,
      signal: scan.kind === 'users' ? usageSignal(scan.signal) : undefined,
    },
  );
  if (scan.kind === 'user_ips') {
    if (scan.user_id) p.set('audit_ip_user', scan.user_id);
    else p.delete('audit_ip_user');
  }
  p.set(prefix + 'scan', scan.id);
  p.set(prefix + 'page', '1');
}

export function clearSelection(p: URLSearchParams, kind: TaskKind) {
  const prefix = taskPrefix[kind];
  p.delete(prefix + 'scan');
  p.delete(prefix + 'page');
  p.delete(prefix + 'after');
}
export function clearAccount(p: URLSearchParams) {
  for (const key of [
    'user',
    'user_from',
    'user_to',
    'user_watermark',
    'user_total',
    'user_page',
    'user_model',
    'user_kind',
    'user_hours',
  ])
    p.delete('audit_' + key);
}

export { validUserID as validAccount } from '@shared/utils/identifiers';

export function browserMinimum(
  raw: string,
):
  | { value: string; error?: undefined }
  | { value: null; error: 'minimumError' | 'minimumTooLarge' } {
  const value = raw.trim();
  if (!value) return { value: '2' };
  const count = /^([0-9]+)(?:\.0+)?$/.exec(value)?.[1].replace(/^0+/, '');
  if (!count || count === '1') return { value: null, error: 'minimumError' };
  // Preserve all digits through the signed 64-bit wire limit.
  return validResourceID(count) ? { value: count } : { value: null, error: 'minimumTooLarge' };
}
