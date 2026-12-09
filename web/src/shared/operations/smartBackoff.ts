import { record, string, unixSecond } from './wire';

export interface SmartBackoff {
  state: 'waiting' | 'ready' | 'probing' | 'unknown';
  reason: 'five_hour_quota' | 'day_quota' | 'week_quota' | 'month_quota' | 'quota' | 'unknown';
  source: 'builtin' | 'custom_rule' | 'unknown';
  retry_at: number;
}
export interface SmartBackoffFields {
  smart_backoff: SmartBackoff | null;
}
function displayCode<T extends string>(
  value: unknown,
  known: readonly T[],
  label: string,
): T | 'unknown' {
  const code = string(value, label, { min: 1 });
  return known.find((item) => item === code) ?? 'unknown';
}
export function normalizeSmartBackoff(value: unknown): SmartBackoff | null {
  if (value === null) return null;
  const item = record(value, ['state', 'reason', 'source', 'retry_at'], 'smart backoff');
  return {
    state: displayCode(item.state, ['waiting', 'ready', 'probing'] as const, 'smart backoff state'),
    reason: displayCode(
      item.reason,
      ['five_hour_quota', 'day_quota', 'week_quota', 'month_quota', 'quota'] as const,
      'smart backoff reason',
    ),
    source: displayCode(item.source, ['builtin', 'custom_rule'] as const, 'smart backoff source'),
    retry_at: unixSecond(item.retry_at, 'smart backoff retry time'),
  };
}
export function normalizeSmartBackoffFields(item: Record<string, unknown>): SmartBackoffFields {
  return { smart_backoff: normalizeSmartBackoff(item.smart_backoff) };
}
export function smartBackoffDeadline(value: SmartBackoff | null): number | null {
  return value?.state === 'waiting' ? value.retry_at : null;
}
