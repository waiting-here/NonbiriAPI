import { creditFund } from '../../../../test/fixtures/creditFund';
import { describe, it, expect } from 'vitest';
import type { Text } from '../economyaudit/copy';
import { decodeStatus } from './api';
import { samePool, draftFor, review, type Action, type Draft } from './plan';
import { auditPath, historyReceipt } from './receipt';
const t: Text = Object.assign((zh: string) => zh, { lakeTitle: '' });
const wire = {
  at: 100,
  revision: 3,
  retain_bp: 1250,
  platform_general_milli: '3000',
  platform_game_milli: '-200',
  cap_milli: '9007199254740993333',
  fund_milli: '6000',
  reserved_milli: '4500',
  available_milli: '1500',
  pending_count: 4,
  pending_since: 91,
  pending_milli: '2000',
  pending_penalty_milli: '400',
  next_retirement_milli: '2150',
  retired_milli: '4100',
  retained_milli: '900',
  penalty_milli: '250',
  settled_at: 70,
};
const s = decodeStatus({ ...wire, extra: 'future' });
const plan = (action: Action, quantity: string, overrides: Partial<Draft> = {}) =>
  review(s, { ...draftFor(action, s), quantity, reason: ' Trial ', ...overrides }, t);
describe('credit fund preview', () => {
  it('shows two signed balances after the old-rate batch without charging the user', () => {
    const p = plan('exchange', '1.025');
    expect(p.change).toEqual({
      revision: 3,
      action: 'exchange',
      asset: 'general',
      amount_milli: '1025',
      reason: 'Trial',
    });
    expect(p.rows).toEqual([
      { key: 'general', before: 850n, after: -175n },
      { key: 'game', before: -200n, after: 825n },
    ]);
    const back = plan('exchange', '2.05', { asset: 'game' });
    expect(back.rows.map((x) => x.after)).toEqual([-2250n, 2900n]);
    expect(auditPath(back.change!)).toContain('asset=game&channel=treasury&kind=platform_exchange');
    expect(plan('issue', '2', { asset: 'game' }).rows[0].after).toBe(1800n);
    expect(plan('retire', '2').rows[0].after).toBe(-1150n);
  });
  it('includes commitments in the cap and never uses them to cover a platform deficit', () => {
    expect(plan('return', '1.5').rows.map((x) => x.after)).toEqual([2350n, 4500n]);
    expect(plan('return', '1.501').change).toBeUndefined();
    expect(plan('deposit', '9007199254740.987').change).toMatchObject({
      amount_milli: '9007199254740987',
    });
    expect(plan('deposit', '9007199254740987.333').rows[1].after).toBe(9007199254740993333n);
    expect(plan('deposit', '9007199254740987.334').invalid).toBeTruthy();
    expect(plan('cap', '6').change).toEqual({
      action: 'settings',
      revision: 3,
      cap_milli: '6000',
      retain_bp: 1250,
    });
    expect(plan('cap', '5.999').invalid).toBeTruthy();
  });
  it('keeps a zero rate distinct from missing or unchanged settings', () => {
    expect(plan('rate', '0').change).toMatchObject({ retain_bp: 0, cap_milli: wire.cap_milli });
    expect(plan('rate', '12.5').change).toBeUndefined();
    expect(plan('rate', '99.99').change).toMatchObject({ retain_bp: 9999 });
    expect(plan('rate', '100').change).toMatchObject({ retain_bp: 10000 });
    for (const v of ['', '100.01', '0.001', '-1', '1e3'])
      expect(plan('rate', v).change).toBeUndefined();
  });
  it('preserves the preview while waiting for a valid reason and guards signed limits', () => {
    const blank = plan('retire', '1', { reason: ' ' });
    expect(blank.rows).toHaveLength(1);
    expect(blank.change).toBeUndefined();
    expect(plan('issue', '1', { reason: '⭐'.repeat(257) }).reasonError).toBeTruthy();
    expect(plan('issue', '170141183460469231731687303715884105.727').invalid).toBeTruthy();
    expect(plan('issue', '170141183460469231731687303715884104.877').change).toBeDefined();
    expect(() => decodeStatus({ ...wire, platform_game_milli: 20 })).toThrow();
  });
});

it('follows the original currency across a delayed conversion without sharing the receipt ID', () => {
  const game = {
    field: 'platform_game_milli',
    operation: 'updated',
    before: '-9007199254740992',
    after: '-9007199254740993',
  };
  const item = {
    ordinal: '1',
    action: 'exchange',
    target_kind: 'credit_fund',
    outcome: 'succeeded',
    target_id: 'op_AAAAAAAAAAAAAAAAAAAAAA',
    target_name: '',
    code: '',
    changes: [game],
  };
  const timestamp = Date.UTC(2026, 11, 2, 23, 59, 59, 800);
  const receipt = historyReceipt(item, timestamp, 'owner')!;
  expect(receipt.state.audit).toEqual({ account: 'owner', operation: item.target_id });
  expect(receipt.to).not.toContain(item.target_id);
  const params = new URL(receipt.to, 'https://example.test').searchParams;
  expect(params.get('asset')).toBe('game');
  expect(Number(params.get('from'))).toBeLessThan(timestamp / 1000);
  expect(Number(params.get('to'))).toBeGreaterThan(timestamp / 1000 + 1);
  expect(
    historyReceipt(
      { ...item, changes: [{ ...game, before: game.after, after: game.before }] },
      timestamp,
      'owner',
    )?.to,
  ).toContain('asset=general');
  expect(historyReceipt({ ...item, outcome: 'failed' }, timestamp, 'owner')).toBeUndefined();
  expect(
    historyReceipt({ ...item, action: 'settings', target_id: '1' }, timestamp, 'owner'),
  ).toBeUndefined();
});

describe('activity transfers', () => {
  const balances = decodeStatus({ ...creditFund, ...wire });
  const check = (action: Action, quantity: string, base = balances) =>
    review(base, { ...draftFor(action, base), quantity, reason: '  weekly  ', asset: 'game' }, t);
  it('pays a pool from the platform, including in deficit, without touching the other pool', () => {
    const result = check('toWelfare', '3.001');
    expect(result.rows).toEqual([
      { key: 'general', before: 850n, after: -2151n },
      { key: 'welfare', before: 50000n, after: 53001n },
    ]);
    expect(result.change).toEqual({
      revision: 3,
      action: 'pool_transfer',
      asset: 'general',
      amount_milli: '3001',
      reason: 'weekly',
      from: 'platform',
      to: 'welfare',
      welfare: { id: creditFund.welfare.id },
    });
    expect(auditPath(result.change!)).toContain('kind=pool_transfer');
    expect(check('fromWelfare', '50.001').change).toBeUndefined();
    const back = check('fromWelfare', '50');
    expect(back.rows[0]).toMatchObject({ key: 'welfare', after: 0n });
    expect(back.rows[1]).toMatchObject({ key: 'general', after: 50850n });
    expect(back.change).toMatchObject({ from: 'welfare', to: 'platform' });
  });
  it('binds the current Thursday period, accepts only deposits while open and isolates unavailable pools', () => {
    expect(check('fromThursday', '0.1').invalid).toContain('开放');
    expect(check('toThursday', '2').change).toMatchObject({
      from: 'platform',
      to: 'thursday',
      thursday: { id: creditFund.thursday.id, period_date: creditFund.thursday.period_date },
    });
    const next = decodeStatus({
      ...creditFund,
      thursday: { ...creditFund.thursday, period_date: undefined, can_out: true },
      welfare: { ...creditFund.welfare, balance_milli: null },
    });
    expect(next.welfare).toBeUndefined();
    expect(check('toWelfare', '1', next).change).toBeUndefined();
    expect(check('fromThursday', '1', next).change).toEqual({
      revision: 3,
      action: 'pool_transfer',
      asset: 'general',
      amount_milli: '1000',
      reason: 'weekly',
      from: 'thursday',
      to: 'platform',
      thursday: { id: creditFund.thursday.id },
    });
    expect(samePool(next.thursday, balances.thursday)).toBe(false);
    expect(samePool(next.thursday, { ...next.thursday!, balance: 3000n })).toBe(true);
  });
});
