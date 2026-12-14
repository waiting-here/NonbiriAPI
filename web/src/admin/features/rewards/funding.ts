import { adminCreditRequest } from '@shared/rewards/adminSession';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { scaledAmount } from '@shared/inactivity/amounts';
import { decimal } from '@shared/operations/wire';
import { apiFetch, isApiError } from '@shared/query/http';
import type { Campaign, Input, Preview } from '@shared/rewards/api';

export const creditFundKey = (account: string) => ['admin', 'credit-fund', account] as const;

// Wake at the next state transition in the server's clock. An idle list does
// not need a recurring timer, and a workstation clock may be ahead or behind.
export function nextRewardCheck(at: number | undefined, deadlines: (number | null | undefined)[]) {
  if (at == null) return false;
  const next = deadlines.reduce<number>(
    (n, v) => (v != null && v > at ? Math.min(n, v) : n),
    Infinity,
  );
  if (!Number.isFinite(next)) return false;
  return Math.min(2_147_483_647, (next - at) * 1000);
}

export function useRewardFund(
  account: string,
  enabled: boolean,
  deadlines: (number | null | undefined)[] = [],
) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: [...creditFundKey(account), 'available'],
    enabled,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
    queryFn: ({ signal }) =>
      adminCreditRequest(client, async () => {
        const balance = await apiFetch<{
          available_milli: string;
          at: number;
          next_release_at?: number;
        }>('/admin/api/credit-fund', { signal });
        return {
          available: decimal(balance?.available_milli, 'available credits'),
          at: balance.at,
          nextReleaseAt: balance.next_release_at,
        };
      }),
    refetchInterval: (q) =>
      q.state.error
        ? false
        : nextRewardCheck(q.state.data?.at, [q.state.data?.nextReleaseAt, ...deadlines]),
  });
  return {
    available: query.data && !query.error ? BigInt(query.data.available) : undefined,
    at: query.data?.at,
    failed: !!query.error,
    fetching: query.isFetching,
    refresh: () => void query.refetch(),
  };
}
export type RewardFund = ReturnType<typeof useRewardFund>;

export function insufficient(error: unknown) {
  return isApiError(error) && error.code === 'insufficient_credits';
}

type Terms = Pick<Input, 'funding' | 'rewards' | 'enabled' | 'kind' | 'quota' | 'ends_at'>;
type Balance = Pick<RewardFund, 'available' | 'at'> & { fetching?: boolean };

// The fund is charged only for general credits. A future start still locks the
// full quota now; a disabled or expired code holds nothing until it reopens.
export function quoteFund(input: Terms, fund: Balance, current?: Campaign, preview?: Preview) {
  if (input.funding !== 'fund') return undefined;
  const amount = scaledAmount(input.rewards.find((r) => r.asset === 'general')?.quantity ?? '', 3);
  const each = amount !== null && amount !== '0' ? BigInt(amount) : undefined;
  const code = input.kind === 'code';
  const claimed = current?.claimed ?? 0;
  const quota = input.quota ?? 0;
  const invalidQuota = code && (!Number.isSafeInteger(quota) || quota <= 0 || quota < claimed);
  const copies = code ? (invalidQuota ? undefined : quota - claimed) : preview?.matched;
  const at = Math.max(preview?.at ?? 0, fund.at ?? 0);
  const expired = code && input.ends_at != null && input.ends_at <= at;
  const inactive = code && (expired || !input.enabled);
  const expected =
    each !== undefined && copies !== undefined && Number.isSafeInteger(copies) && copies >= 0
      ? each * BigInt(copies)
      : undefined;
  const total = inactive ? 0n : expected;
  const stale =
    !!preview &&
    (total === undefined ||
      preview.required_milli !== total.toString() ||
      (!code && !preview.preview_token));
  const held =
    !current || (current.ends_at != null && current.ends_at <= at)
      ? 0n
      : current.reserved_milli && /^[0-9]+$/.test(current.reserved_milli)
        ? BigInt(current.reserved_milli)
        : undefined;
  const delta = total !== undefined && held !== undefined ? total - held : undefined;
  const missing =
    delta !== undefined && fund.available !== undefined && delta > fund.available
      ? delta - fund.available
      : 0n;
  return {
    each,
    copies,
    code,
    invalidQuota,
    expired,
    inactive,
    expected,
    total,
    delta,
    missing,
    stale,
    updating: !!current,
    blocked:
      missing > 0n ||
      (delta !== undefined && delta > 0n && fund.available === undefined && !!fund.fetching),
    ready: each !== undefined && !invalidQuota,
  };
}

export type FundQuote = NonNullable<ReturnType<typeof quoteFund>>;
