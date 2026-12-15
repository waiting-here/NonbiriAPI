import { quotaMetricValue, type RecurringLimitMetric } from '@shared/operations/recurringLimits';
import { formatCount } from './formatNumber';
import { normalizeCreditInput } from './numberInput';

export function quotaInput(value: string, metric: RecurringLimitMetric) {
  return metric === 'credits' ? normalizeCreditInput(value) : value;
}

export function validQuotaInput(value: string, metric: RecurringLimitMetric) {
  try {
    quotaMetricValue(quotaInput(value, metric), metric, metric);
    return true;
  } catch {
    return false;
  }
}

export function displayQuotaAmount(
  value: string | null | undefined,
  metric: RecurringLimitMetric,
): string {
  if (value == null) return '—';
  if (metric !== 'credits') return formatCount(value).display;
  const [whole, fraction] = value.split('.');
  return formatCount(whole ?? '').display + (fraction ? '.' + fraction : '');
}
