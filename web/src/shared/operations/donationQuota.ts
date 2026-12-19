import type { ManagedDonationKey } from './charity';

const dimensions = ['price', 'calls', 'tokens', 'input_tokens', 'output_tokens'] as const;
export type DonationQuotaMetric = (typeof dimensions)[number];

export interface DonationQuota {
  metric: DonationQuotaMetric;
  limit: string | null;
  used: string;
  inflight: string;
}

export function managedDonationQuotas({
  limits,
  usage,
}: Pick<ManagedDonationKey, 'limits' | 'usage'>): DonationQuota[] {
  return dimensions.map((metric) => ({
    metric,
    limit: limits[metric] ?? null,
    used: usage[`${metric}_used`] ?? '0',
    inflight: usage[`${metric}_inflight`] ?? '0',
  }));
}

// The wire readers already validated these amounts. Keep the last millicredit
// and counts above Number.MAX_SAFE_INTEGER when explaining a server decision.
function millicredits(value: string): bigint {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
}

export function quotaBlock({ metric, limit, used, inflight }: DonationQuota) {
  if (limit === null) return null;
  const parse = metric === 'price' ? millicredits : BigInt;
  const cap = parse(limit);
  if (cap === 0n) return 'zero';
  const spent = parse(used);
  if (spent >= cap) return 'used';
  return spent + parse(inflight) >= cap ? 'held' : null;
}
