import { apiFetch } from '@shared/query/http';
import { idempotentOptions } from '@shared/operations/api';
import { decimal, integer, record, signedDecimal } from '@shared/operations/wire';
import type { OperationContext } from '@shared/operations/useRetainedOperation';

export type Currency = 'general' | 'game';
export type Movement = 'issue' | 'retire' | 'exchange' | 'deposit' | 'return';
export type Change = { revision: number } & (
  | { action: Movement; asset: Currency; amount_milli: string; reason: string }
  | { action: 'settings'; cap_milli: string; retain_bp: number }
);

const path = '/admin/api/credit-fund';

export type Status = ReturnType<typeof decodeStatus>;
export function decodeStatus(value: unknown) {
  const required = [
    'at',
    'revision',
    'platform_general_milli',
    'platform_game_milli',
    'cap_milli',
    'fund_milli',
    'reserved_milli',
    'available_milli',
    'retain_bp',
    'pending_count',
    'pending_since',
    'pending_milli',
    'pending_penalty_milli',
    'next_retirement_milli',
    'retired_milli',
    'penalty_milli',
    'retained_milli',
    'settled_at',
  ] as const;
  const s = record(value, [...required, 'next_release_at'], 'platform credits', required);
  const amount = (k: string) => BigInt(decimal(s[k], k));
  return {
    at: integer(s.at, 'at'),
    revision: integer(s.revision, 'revision', 1),
    general: BigInt(signedDecimal(s.platform_general_milli, 'platform general')),
    game: BigInt(signedDecimal(s.platform_game_milli, 'platform game')),
    cap: amount('cap_milli'),
    fund: amount('fund_milli'),
    reserved: amount('reserved_milli'),
    nextReleaseAt:
      s.next_release_at == null ? undefined : integer(s.next_release_at, 'next_release_at'),
    available: amount('available_milli'),
    rate: integer(s.retain_bp, 'retain_bp', 0, 10000),
    pendingCount: integer(s.pending_count, 'pending_count'),
    since: integer(s.pending_since, 'pending_since'),
    fees: amount('pending_milli'),
    penalty: amount('pending_penalty_milli'),
    nextRetirement: amount('next_retirement_milli'),
    retired: amount('retired_milli'),
    penalties: amount('penalty_milli'),
    retained: amount('retained_milli'),
    settledAt: integer(s.settled_at, 'settled_at'),
  };
}

export const readFund = async (signal: AbortSignal) =>
  decodeStatus(await apiFetch<unknown>(path, { signal }));

export async function changeFund(change: Change, key: string, context: OperationContext) {
  // A replay is a receipt for a previous state. Refresh the live balances separately.
  const result = await apiFetch<unknown>(
    path,
    idempotentOptions(key, { method: 'POST', json: change, signal: context.signal }),
  );
  const { status, operation_id: id } = record(result, ['status', 'operation_id'], 'fund receipt', [
    'status',
  ]);
  const receipt = record(status, ['revision', 'at'], 'fund receipt');
  const revision = integer(receipt.revision, 'revision', 1);
  const at = integer(receipt.at, 'at', 0, 253402300799);
  return {
    revision,
    at,
    operation: typeof id === 'string' && /^op_[A-Za-z0-9_-]{21}[AQgw]$/.test(id) ? id : undefined,
  };
}
