import { hasOwn } from '@shared/utils/hasOwn';
import { decimalAmount, scaledAmount } from '@shared/inactivity/amounts';
import type { Change, Currency, Movement, Status, PoolKey, PoolBalance } from './api';
import type { Text } from '../economyaudit/copy';

const routes = {
  toWelfare: { pool: 'welfare', into: true },
  fromWelfare: { pool: 'welfare', into: false },
  toThursday: { pool: 'thursday', into: true },
  fromThursday: { pool: 'thursday', into: false },
} as const;
type Route = keyof typeof routes;
export type Action = Exclude<Movement, 'pool_transfer'> | 'rate' | 'cap' | Route;
function isRoute(action: Action): action is Route {
  return hasOwn(routes, action);
}
export function poolRoute(action: Action) {
  return isRoute(action) ? routes[action] : undefined;
}
export function samePool(a: PoolBalance | undefined, b: PoolBalance | undefined) {
  return a?.id === b?.id && a?.periodDate === b?.periodDate;
}
export function movementName(change: Exclude<Change, { action: 'settings' }>, t: Text) {
  const names = actionNames(t);
  if (change.action !== 'pool_transfer') return names[change.action];
  if (change.from === 'platform')
    return change.to === 'welfare' ? names.toWelfare : names.toThursday;
  return change.from === 'welfare' ? names.fromWelfare : names.fromThursday;
}
export type Draft = { action: Action; asset: Currency; quantity: string; reason: string };
export const rateText = (rate: number) => decimalAmount(String(rate), 2) + '%';
export const afterBatch = (status: Status) => status.general - status.nextRetirement;

export function draftFor(action: Action, status: Status): Draft {
  return {
    action,
    asset: 'general',
    quantity:
      action === 'rate'
        ? decimalAmount(String(status.rate), 2)
        : action === 'cap'
          ? decimalAmount(String(status.cap), 3)
          : '',
    reason: '',
  };
}

export function actionNames(t: Text) {
  return {
    issue: t('增发', 'Issue'),
    retire: t('销毁', 'Retire'),
    exchange: t('互转', 'Convert'),
    deposit: t('拨入专款', 'Allocate funds'),
    return: t('退回平台', 'Return funds'),
    toWelfare: t('拨入低保池', 'Send to welfare'),
    fromWelfare: t('低保池转回平台', 'Return from welfare'),
    toThursday: t('拨入周四池', 'Send to Thursday'),
    fromThursday: t('周四池转回平台', 'Return from Thursday'),
    rate: t('调整公益留存比例', 'Set retention rate'),
    cap: t('设置专款上限', 'Set fund limit'),
  };
}

export type BalanceRow = {
  key: Currency | PoolKey | 'fund' | 'rate' | 'cap';
  before: bigint;
  after: bigint;
};
export type Plan = { change?: Change; rows: BalanceRow[]; invalid?: string; reasonError?: string };
const max = (1n << 127n) - 1n;

// Input is in display credits or percentage points. Only the 0–10000 basis
// points value crosses the JS number boundary.
export function review(s: Status, d: Draft, t: Text): Plan {
  const { action, asset } = d;
  const input = d.quantity.trim();
  const empty: Plan = { rows: [] };
  if (!input) return empty;
  const n = scaledAmount(input, action === 'rate' ? 2 : 3);
  if (n === null)
    return {
      ...empty,
      invalid:
        action === 'rate'
          ? t('填 0 到 100，最多两位小数。', 'Enter 0 to 100 with up to two decimals.')
          : t('请填有效积分，最多三位小数。', 'Enter credits with up to three decimals.'),
    };
  const value = BigInt(n);
  const { revision } = s;
  if (action === 'rate' || action === 'cap') {
    if (action === 'rate' && value > 10000n)
      return { ...empty, invalid: t('留存比例不能超过 100%。', 'Retention cannot exceed 100%.') };
    if (action === 'cap' && value < s.fund)
      return {
        ...empty,
        invalid: t(
          '上限要覆盖专款余额。可以先把未预留的部分退回平台。',
          'The limit must cover all funds. Return unreserved credits first.',
        ),
      };
    const before = action === 'cap' ? s.cap : BigInt(s.rate);
    return {
      rows: [{ key: action, before, after: value }],
      change:
        value === before
          ? undefined
          : {
              revision,
              action: 'settings',
              cap_milli: action === 'cap' ? n : String(s.cap),
              retain_bp: action === 'rate' ? Number(n) : s.rate,
            },
    };
  }
  if (!value) return { ...empty, invalid: t('请填大于 0 的积分。', 'Enter an amount above zero.') };
  if (action === 'deposit' && value > s.cap - s.fund)
    return {
      ...empty,
      invalid: t(
        '超过专款上限。可以调高上限或减少拨款。',
        'This would exceed the limit. Increase it or allocate less.',
      ),
    };
  if (action === 'return' && value > s.available)
    return {
      ...empty,
      invalid: t('只能退回还没预留给奖励的部分。', 'Only unreserved credits can be returned.'),
    };
  const source = action === 'deposit' || action === 'return' ? 'general' : asset;
  const wallet = (key: Currency, delta: bigint): BalanceRow => {
    const before = key === 'general' ? afterBatch(s) : s.game;
    return { key, before, after: before + delta };
  };
  const route = poolRoute(action);
  const rows = [
    wallet(
      route ? 'general' : source,
      action === 'issue' || action === 'return' || (route && !route.into) ? value : -value,
    ),
  ];
  if (route) {
    const p = s[route.pool];
    if (!p || !(route.into ? p.canIn : p.canOut))
      return {
        ...empty,
        invalid:
          p && !route.into && route.pool === 'thursday'
            ? t(
                '周四活动开放期间只能转入。',
                'The Thursday pool accepts deposits only during the event.',
              )
            : t(
                '这个奖池暂时无法划转，请刷新核对。',
                'Refresh to check whether transfers are available.',
              ),
      };
    if (!route.into && value > p.balance)
      return {
        ...empty,
        invalid: t('转回的积分不能超过奖池余额。', 'The amount exceeds the pool balance.'),
      };
    rows.push({
      key: route.pool,
      before: p.balance,
      after: p.balance + (route.into ? value : -value),
    });
    if (!route.into) rows.reverse();
  }
  if (action === 'exchange') rows.push(wallet(source === 'general' ? 'game' : 'general', value));
  if (action === 'deposit' || action === 'return')
    rows.push({
      key: 'fund',
      before: s.fund,
      after: s.fund + (action === 'deposit' ? value : -value),
    });
  if (rows.some((r) => r.after > max || r.after < -max))
    return {
      ...empty,
      invalid: t(
        '操作后的余额超出账本可记录的范围。',
        'The new balance would be outside the ledger range.',
      ),
    };
  const reason = d.reason.trim();
  if ([...reason].length > 256)
    return {
      rows,
      reasonError: t('原因最多 256 个字。', 'Keep the reason within 256 characters.'),
    };
  if (!reason) return { rows };
  if (isRoute(action)) {
    const { pool } = routes[action];
    const p = s[pool]!;
    const common = {
      revision,
      action: 'pool_transfer',
      asset: 'general',
      amount_milli: n,
      reason,
    } as const;
    const ref = { id: p.id, ...(p.periodDate ? { period_date: p.periodDate } : {}) };
    switch (action) {
      case 'toWelfare':
        return { rows, change: { ...common, welfare: ref, from: 'platform', to: 'welfare' } };
      case 'fromWelfare':
        return { rows, change: { ...common, welfare: ref, from: 'welfare', to: 'platform' } };
      case 'toThursday':
        return { rows, change: { ...common, thursday: ref, from: 'platform', to: 'thursday' } };
      case 'fromThursday':
        return { rows, change: { ...common, thursday: ref, from: 'thursday', to: 'platform' } };
    }
  }
  return { rows, change: { revision, action, asset: source, amount_milli: n, reason } };
}
