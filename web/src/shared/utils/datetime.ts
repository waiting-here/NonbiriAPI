// Bounded, locale-aware formatting for untrusted ISO/epoch timestamps coming
// from the API. A value that cannot be parsed falls back to '—' so a malformed
// server field never crashes the UI. Output follows the active station context
// and shows minutes by default.

import { useCallback } from 'react';
import { useDisplayTimeContext } from '../components/timeContextValue';
import { browserTimeContext, type TimeContext, type TimePrecision } from '../time';

type Locale = 'zh' | 'en';

const DATETIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
};

const formatters = new Map<string, Intl.DateTimeFormat>();
let browserZone: string | undefined;

// Re-resolve after returning to the app so an OS timezone change is picked up.
function refreshBrowserZone() {
  browserZone = undefined;
  formatters.clear();
}
if (typeof window !== 'undefined') window.addEventListener('focus', refreshBrowserZone);
if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', refreshBrowserZone);

function formatter(
  locale: Locale,
  context: TimeContext,
  precision: TimePrecision,
): Intl.DateTimeFormat {
  const zone =
    context.mode === 'site'
      ? 'UTC'
      : (browserZone ??= Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const key = `${locale}:${zone}:${precision}`;
  let fmt = formatters.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      ...DATETIME_OPTIONS,
      second: precision === 'second' ? '2-digit' : undefined,
      timeZone: zone,
    });
    if (formatters.size >= 8) formatters.clear();
    formatters.set(key, fmt);
  }
  return fmt;
}

function currentLocale(): Locale {
  if (typeof document === 'undefined') return 'zh';
  return document.documentElement.lang === 'en' ? 'en' : 'zh';
}

function toDate(value: unknown): Date | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    const ms = value < 1_000_000_000_000 ? value * 1000 : value;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value.trim())
  ) {
    const date = new Date(value.trim());
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

export function formatDateTime(
  value: unknown,
  locale: Locale = currentLocale(),
  context: TimeContext = browserTimeContext(),
  precision: TimePrecision = 'minute',
): string {
  const date = toDate(value);
  if (!date) return '—';
  try {
    if (context.mode === 'site' && context.offset_minutes === null) return '—';
    if (context.mode === 'site' && context.offset_minutes !== null) {
      return formatter(locale, context, precision).format(
        new Date(date.getTime() + context.offset_minutes * 60_000),
      );
    }
    return formatter(locale, context, precision).format(date);
  } catch {
    return context.mode === 'site'
      ? '—'
      : date
          .toISOString()
          .replace('T', ' ')
          .slice(0, precision === 'second' ? 19 : 16) + ' UTC';
  }
}

/** Bind formatting to the nearest station; context changes rerender consumers. */
export function useDateTimeFormatter(precision: TimePrecision = 'minute') {
  const context = useDisplayTimeContext();
  return useCallback(
    (value: unknown, locale: Locale = currentLocale()) =>
      formatDateTime(value, locale, context, precision),
    [context, precision],
  );
}
