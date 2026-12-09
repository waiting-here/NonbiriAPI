import { MAX_UNIX_SECOND } from './wire';

export interface SmartBackoff {
  state: 'waiting' | 'ready' | 'probing' | 'unknown';
  reason: 'five_hour_quota' | 'day_quota' | 'week_quota' | 'month_quota' | 'quota' | 'unknown';
  source: 'builtin' | 'custom_rule' | 'unknown';
  retry_at: number | null;
}
export interface SmartBackoffFields {
  smart_backoff: SmartBackoff | null;
}
function displayCode<T extends string>(value: unknown, known: readonly T[]): T | 'unknown' {
  return known.find((item) => item === value) ?? 'unknown';
}
export function normalizeSmartBackoff(value: unknown): SmartBackoff | null {
  if (value === null) return null;
  const item =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const retryAt = item.retry_at;
  return {
    state: displayCode(item.state, ['waiting', 'ready', 'probing'] as const),
    reason: displayCode(item.reason, [
      'five_hour_quota',
      'day_quota',
      'week_quota',
      'month_quota',
      'quota',
    ] as const),
    source: displayCode(item.source, ['builtin', 'custom_rule'] as const),
    retry_at:
      typeof retryAt === 'number' &&
      Number.isSafeInteger(retryAt) &&
      retryAt >= 0 &&
      retryAt <= MAX_UNIX_SECOND
        ? retryAt
        : null,
  };
}
export function normalizeSmartBackoffFields(item: Record<string, unknown>): SmartBackoffFields {
  return { smart_backoff: normalizeSmartBackoff(item.smart_backoff) };
}
export function smartBackoffDeadline(value: SmartBackoff | null): number | null {
  return value?.state === 'waiting' ? value.retry_at : null;
}
