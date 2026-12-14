import { describe, expect, it } from 'vitest';
import type { Input, Campaign } from '@shared/rewards/api';
import { quoteFund, nextRewardCheck } from './funding';

const terms: Input = {
  title: 'Code',
  kind: 'code',
  funding: 'fund',
  enabled: true,
  quota: 3,
  rewards: [{ asset: 'general', quantity: '1.001' }],
  conditions: { op: 'all' },
};
const balance = { at: 1800000000, available: 3003n };

describe('reward funding estimates', () => {
  it('schedules one check at a live boundary and stops after the last one', () => {
    expect(nextRewardCheck(20, [18, 25, 22, undefined])).toBe(2000);
    expect(nextRewardCheck(25, [18, 25, 22])).toBe(false);
  });
  it('does not count a released reservation twice when extending an expired code', () => {
    const current = {
      ...terms,
      quota: 1,
      ends_at: balance.at,
      reserved_milli: '1001',
      claimed: 0,
    } as Campaign;
    expect(
      quoteFund(
        { ...terms, quota: 2, ends_at: balance.at + 10 },
        { at: balance.at, available: 1001n },
        current,
      ),
    ).toMatchObject({ delta: 2002n, missing: 1001n, blocked: true });
  });
  it('holds future openings immediately, and releases at the exclusive end time', () => {
    const future = { ...terms, starts_at: balance.at + 1 };
    expect(quoteFund(future, balance)).toMatchObject({ total: 3003n, missing: 0n, expired: false });
    expect(quoteFund({ ...terms, ends_at: balance.at }, balance)).toMatchObject({
      total: 0n,
      expected: 3003n,
      expired: true,
    });
    expect(quoteFund({ ...terms, ends_at: balance.at + 1 }, balance)).toMatchObject({
      total: 3003n,
    });
    expect(quoteFund({ ...terms, funding: 'standard' }, balance)).toBeUndefined();
  });
  it('preserves a one-milli shortfall above safe Number precision', () => {
    const many = { ...terms, quota: 9007199254740991 };
    const total = 9016206453995731991n;
    expect(quoteFund(many, { ...balance, available: total - 1n })).toMatchObject({
      total,
      missing: 1n,
    });
  });
  it('uses the newest server time when an offer ends during confirmation', () => {
    const ending = { ...terms, ends_at: balance.at };
    const earlier = { at: balance.at - 1, matched: 1, banned: 0, required_milli: '3003' };
    expect(quoteFund(ending, balance, undefined, earlier)).toMatchObject({
      expired: true,
      total: 0n,
      stale: true,
    });
    expect(
      quoteFund(ending, { ...balance, at: balance.at - 1 }, undefined, {
        ...earlier,
        at: balance.at,
        required_milli: '0',
      }),
    ).toMatchObject({ expired: true, stale: false });
  });
  it('requires a matching preview without treating eligible accounts as the code quota', () => {
    const preview = { matched: 46, banned: 10, at: balance.at };
    expect(
      quoteFund(terms, balance, undefined, { ...preview, required_milli: '3003' }),
    ).toMatchObject({ stale: false, copies: 3 });
    expect(
      quoteFund({ ...terms, kind: 'broadcast' }, balance, undefined, {
        ...preview,
        required_milli: '3003',
        preview_token: 'p',
      }),
    ).toMatchObject({ stale: true });
  });
});
