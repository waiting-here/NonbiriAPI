import type { Period } from '../operations/economy';
import { percentBP } from '../games/config';
import { activityAmount } from './configuration';

export interface PeriodDraft {
  literature: string;
  entry: string;
  per_user_limit: string;
  platform: string;
  welfare: string;
  next_pool: string;
}

export type PeriodMutation = PeriodDraft & {
  period_key: string;
  opens_at: number;
  closes_at: number;
  expected_revision: string;
  expected_period_id?: string;
};

const emptyPeriodDraft = (): PeriodDraft => ({
  literature: '',
  entry: '',
  per_user_limit: '1',
  platform: '0',
  welfare: '0',
  next_pool: '0',
});

export const draftForPeriod = (period: Period | null): PeriodDraft =>
  period
    ? {
        literature: period.literature,
        entry: period.entry,
        per_user_limit: String(period.per_user_limit),
        platform: String(period.pumps_bp.platform / 100),
        welfare: String(period.pumps_bp.welfare / 100),
        next_pool: String(period.pumps_bp.next_pool / 100),
      }
    : emptyPeriodDraft();

export type PeriodWindow = Pick<Period, 'period_key' | 'opens_at' | 'closes_at'>;
export interface PeriodEdit {
  base: Period | null;
  schedule: PeriodWindow;
  values: PeriodDraft;
}

export const periodFields = [
  'entry',
  'per_user_limit',
  'platform',
  'welfare',
  'next_pool',
  'literature',
] as const;
export type PeriodField = (typeof periodFields)[number];

function comparable(field: PeriodField, raw: string) {
  if (field === 'literature') return raw.replaceAll('\r\n', '\n');
  if (field === 'entry') return activityAmount(raw) ?? raw;
  if (field === 'per_user_limit') return /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, '') : raw;
  const bp = percentBP(raw);
  return Number.isFinite(bp) ? bp : raw;
}

export function changedPeriodFields(a: PeriodDraft, b: PeriodDraft) {
  return periodFields.filter(
    (field) => comparable(field, a[field]) !== comparable(field, b[field]),
  );
}

export function rebasePeriod(edit: PeriodEdit, current: Period | null) {
  const original = draftForPeriod(edit.base);
  const latest = draftForPeriod(current);
  const merged = { ...latest };
  for (const field of changedPeriodFields(original, edit.values))
    merged[field] = edit.values[field];
  return { original, latest, merged };
}
