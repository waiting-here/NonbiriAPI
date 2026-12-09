import {
  array,
  boolean,
  record,
  integer,
  invalidResponse,
  nullableUnixSecond,
  string,
} from './wire';

export interface DiscountPeriod {
  weekdays: number[];
  start_time: string;
  end_time: string;
  percent: number;
}
export interface RecurringDiscount {
  enabled: boolean;
  time_zone: string;
  default_percent: number;
  periods: DiscountPeriod[];
}
export interface EffectiveDiscount {
  source: string;
  percent: number;
  next_change_at: number | null;
}
export const defaultRecurringDiscount = (): RecurringDiscount => ({
  enabled: false,
  time_zone: 'UTC',
  default_percent: 100,
  periods: [],
});
export function validPeriodTime(value: string, end = false): boolean {
  return /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value) || (end && value === '24:00');
}
function discountPercent(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100)
    return invalidResponse(label);
  return value;
}
export function normalizeRecurringDiscount(value: unknown): RecurringDiscount {
  const item = record(
    value,
    ['enabled', 'time_zone', 'default_percent', 'periods'],
    'recurring discount',
  );
  const timeZone = string(item.time_zone, 'discount time zone', { min: 1, ascii: true });
  if (timeZone.length > 64) invalidResponse('discount time zone');
  return {
    enabled: boolean(item.enabled, 'recurring discount enabled'),
    time_zone: timeZone,
    default_percent: discountPercent(item.default_percent, 'default discount percent'),
    periods: array(item.periods, 'discount periods', 16).map((value) => {
      const period = record(
        value,
        ['weekdays', 'start_time', 'end_time', 'percent'],
        'discount period',
      );
      const weekdays = array(period.weekdays, 'discount weekdays', 7).map((day) =>
        integer(day, 'discount weekday', 1, 7),
      );
      const start = string(period.start_time, 'discount start time', { ascii: true });
      const end = string(period.end_time, 'discount end time', { ascii: true });
      if (
        !weekdays.length ||
        new Set(weekdays).size !== weekdays.length ||
        !validPeriodTime(start) ||
        !validPeriodTime(end, true) ||
        start === end
      )
        invalidResponse('discount period');
      return {
        weekdays,
        start_time: start,
        end_time: end,
        percent: discountPercent(period.percent, 'period discount percent'),
      };
    }),
  };
}
export function normalizeEffectiveDiscount(value: unknown): EffectiveDiscount {
  const item = record(value, ['source', 'percent', 'next_change_at'], 'effective discount');
  return {
    source: string(item.source, 'discount source', { min: 1 }),
    percent: discountPercent(item.percent, 'effective discount percent'),
    next_change_at: nullableUnixSecond(item.next_change_at, 'next price change'),
  };
}
export function validRecurringDiscount(value: RecurringDiscount): boolean {
  try {
    const config = normalizeRecurringDiscount(value);
    const writablePercent = (percent: number) =>
      Math.abs(percent * 100 - Math.round(percent * 100)) < 1e-8;
    return (
      writablePercent(config.default_percent) &&
      config.periods.every((period) => writablePercent(period.percent))
    );
  } catch {
    return false;
  }
}

export const weekdayKeys = [
  'common.recurringDiscount.monday',
  'common.recurringDiscount.tuesday',
  'common.recurringDiscount.wednesday',
  'common.recurringDiscount.thursday',
  'common.recurringDiscount.friday',
  'common.recurringDiscount.saturday',
  'common.recurringDiscount.sunday',
] as const;
