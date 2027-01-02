import { hasOwn } from '@shared/utils/hasOwn';
import type { Change, Movement } from './api';
import type { Item } from '../managementHistory/api';

const kinds: Record<Movement, string> = {
  pool_transfer: 'pool_transfer',
  deposit: 'fund_deposit',
  return: 'fund_return',
  issue: 'platform_issue',
  exchange: 'platform_exchange',
  retire: 'platform_retire',
};

export function fundOperation(value: unknown) {
  return typeof value === 'string' && /^op_[A-Za-z0-9_-]{21}[AQgw]$/.test(value)
    ? value
    : undefined;
}

export function auditPath(change: Change) {
  if (change.action === 'settings') return '/economy-audit';
  return entries(change.action, change.asset);
}

function entries(action: Movement, asset: string) {
  return `/economy-audit?view=operations&asset=${asset}&channel=treasury&kind=${kinds[action]}`;
}

// Management history starts the clock at request time (ms), the ledger at
// settlement (s). Leave room on either side, even across an hour boundary.
export function historyReceipt(item: Item, createdAt: number | undefined, account: string) {
  const operation = fundOperation(item.target_id);
  if (
    item.target_kind !== 'credit_fund' ||
    item.outcome !== 'succeeded' ||
    !operation ||
    !hasOwn(kinds, item.action) ||
    createdAt === undefined
  )
    return;
  const game = item.changes.find((c) => c.field === 'platform_game_milli');
  const fromGame =
    game &&
    (item.action !== 'exchange' ||
      (game.before &&
        game.after &&
        /^-?\d+$/.test(game.before) &&
        /^-?\d+$/.test(game.after) &&
        BigInt(game.before) > BigInt(game.after)));
  const path = entries(item.action as Movement, fromGame ? 'game' : 'general');
  const at = Math.floor(createdAt / 60000) * 60;
  // Keep the exact ID in account-scoped navigation state, off the URL.
  return {
    to: `${path}&from=${Math.max(0, at - 3600)}&to=${at + 3600}`,
    state: { audit: { account, operation } },
  };
}
