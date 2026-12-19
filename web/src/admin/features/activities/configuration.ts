import { decimalAmount, scaledAmount } from '@shared/inactivity/amounts';
import { loanMilli, MAX_LOAN_MILLI, type LoanConfig } from '@shared/operations/loans';
import type { ActivitiesConfig } from '../operations/economy';

// The write grammar accepts e.g. 2.500, unlike a canonical API response.
export function activityAmount(raw: string): string | null {
  const milli = scaledAmount(raw, 3);
  return milli !== null && BigInt(milli) <= 9_000_000_000_000_000n ? decimalAmount(milli, 3) : null;
}

export function validPositiveAmount(raw: string) {
  const value = activityAmount(raw);
  return value !== null && value !== '0';
}

export function normalizedConfig(config: ActivitiesConfig): ActivitiesConfig {
  return {
    ...config,
    welfare: {
      ...config.welfare,
      threshold: activityAmount(config.welfare.threshold) ?? config.welfare.threshold,
      cap: activityAmount(config.welfare.cap) ?? config.welfare.cap,
    },
    loan_a: activityAmount(config.loan_a) ?? config.loan_a,
    loan_b: activityAmount(config.loan_b) ?? config.loan_b,
  };
}

export const tierFields = ['first', 'second', 'third'] as const;

// Validate the full edits before converting them or building a repayment preview.
export function checkLoanDraft(config: LoanConfig) {
  const a = activityAmount(config.loan_a);
  const b = activityAmount(config.loan_b);
  const issues: Partial<Record<ConfigKey, 'amount' | 'order' | 'limit' | 'ratio'>> = {};
  if (!a || a === '0' || loanMilli(a) >= 1000n) issues.disbursement = 'ratio';
  const repayment = b ? loanMilli(b) : 0n;
  const limit = repayment > 1000n ? MAX_LOAN_MILLI / repayment : null;
  if (limit === null) issues.repayment = 'ratio';
  else if (limit < BigInt(tierFields.length)) issues.repayment = 'limit';
  const tiers = config.loan_tiers.map((value) => {
    if (!/^[1-9][0-9]{0,12}$/.test(value)) return null;
    const amount = BigInt(value);
    return amount * 1000n <= MAX_LOAN_MILLI ? amount : null;
  });
  tiers.forEach((value, index) => {
    const key = tierFields[index];
    const previous = tiers[index - 1];
    if (value === null) issues[key] = 'amount';
    else if (previous != null && value <= previous) issues[key] = 'order';
    else if (!issues.repayment && limit !== null && value > limit) issues[key] = 'limit';
  });
  return { issues, limit, valid: Object.keys(issues).length === 0 };
}

export function validConfig(config: ActivitiesConfig) {
  return (
    checkLoanDraft(config).valid &&
    activityAmount(config.welfare.threshold) !== null &&
    activityAmount(config.welfare.cap) !== null
  );
}

// Compare editable values so changes saved in another tab survive review,
// including edits to individual tiers.
export function configValues(config: ActivitiesConfig) {
  const c = normalizedConfig(config);
  return {
    master: c.master_enabled,
    thursday: c.thursday.enabled,
    welfare: c.welfare.enabled,
    threshold: c.welfare.threshold,
    cap: c.welfare.cap,
    loan: c.loan_enabled,
    first: c.loan_tiers[0],
    second: c.loan_tiers[1],
    third: c.loan_tiers[2],
    disbursement: c.loan_a,
    repayment: c.loan_b,
  };
}
export type ConfigKey = keyof ReturnType<typeof configValues>;

export function changedSettings(before: ActivitiesConfig, draft: ActivitiesConfig) {
  const a = configValues(before);
  const b = configValues(draft);
  return (Object.keys(a) as ConfigKey[]).filter((key) => a[key] !== b[key]);
}

export function reviewConfig(
  base: ActivitiesConfig,
  draft: ActivitiesConfig,
  latest: ActivitiesConfig,
): ActivitiesConfig {
  const a = configValues(base);
  const b = configValues(draft);
  const c = configValues(latest);
  const value = <K extends ConfigKey>(key: K) => (a[key] === b[key] ? c[key] : b[key]);
  return {
    revision: latest.revision,
    master_enabled: value('master'),
    welfare: { enabled: value('welfare'), threshold: value('threshold'), cap: value('cap') },
    thursday: { enabled: value('thursday') },
    loan_enabled: value('loan'),
    loan_tiers: [value('first'), value('second'), value('third')],
    loan_a: value('disbursement'),
    loan_b: value('repayment'),
  };
}
