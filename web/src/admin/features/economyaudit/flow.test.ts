import { describe, it, expect } from 'vitest';
import type { Channel, Operations } from './api';
import {
  cleanupPath,
  contributions,
  entryNets,
  impact,
  net,
  preset,
  rangeLabel,
  ranked,
  shareWidth,
  walletShare,
  zeroMetrics,
} from './flow';

function row(channel: string, kind: string, updates: Partial<Channel['metrics']>): Channel {
  return {
    channel,
    kind,
    source_type: 'operation',
    known: true,
    metrics: { ...zeroMetrics, operations: '1', ...updates },
  };
}

describe('sitewide credit flows', () => {
  it('combines holds with releases by business before ranking, without issuing the transfer twice', () => {
    const rows = [
      row('api', 'forward_reserve', { user_expense: '5000', internal_transfer: '5000' }),
      row('api', 'forward_release', { user_income: '4800', internal_transfer: '4800' }),
      row('checkin', 'checkin_award', { user_income: '1500', issued: '1500' }),
      row('welfare', 'welfare_claim', { user_income: '2300', internal_transfer: '2300' }),
    ];
    const earlier = [row('admin', 'reward_grant', { user_income: '5000', issued: '5000' })];
    const grouped = contributions(rows, earlier, 'channel');
    expect(grouped).toHaveLength(4);
    expect(net(grouped[0].current, 'wallet')).toBe(-200n);
    expect(net(grouped[0].current, 'supply')).toBe(0n);
    expect(grouped[0].current.operations).toBe('2');
    expect(ranked(grouped, 'wallet', 'impact')[0].channel).toBe('welfare');
    expect(ranked(grouped, 'supply', 'impact')[0].channel).toBe('checkin');
    const changed = ranked(grouped, 'wallet', 'change')[0];
    expect(changed.channel).toBe('admin');
    expect(impact(changed, 'wallet', true)).toBe(-5000n);
    expect(contributions(rows, null, 'kind')).toHaveLength(4);
  });
  it('keeps the chosen currency and exact signs when another asset posts to the opposite side', () => {
    const entries: Operations['data'][number]['entries'] = [
      {
        asset: 'general',
        account_kind: 'user',
        user_id: '42',
        delta: '-9007199254740993123',
        reserve: false,
      },
      {
        asset: 'general',
        account_kind: 'external',
        user_id: null,
        delta: '9007199254740993123',
        reserve: false,
      },
      { asset: 'sketch_paper', account_kind: 'user', user_id: '42', delta: '2000', reserve: false },
      {
        asset: 'sketch_paper',
        account_kind: 'external',
        user_id: null,
        delta: '-2000',
        reserve: false,
      },
    ];
    expect(entryNets(entries, 'general')).toEqual({
      wallet: -9007199254740993123n,
      supply: -9007199254740993123n,
      circulation: -9007199254740993123n,
    });
    expect(entryNets(entries, 'sketch_paper')).toEqual({
      wallet: 2000n,
      supply: 2000n,
      circulation: 2000n,
    });
  });
  it('keeps historical comparisons on full site days even in a half-hour offset', () => {
    const at = Date.UTC(2026, 11, 12, 23, 0) / 1000;
    const period = preset(30, at, 330);
    expect(rangeLabel(period.from, period.to, 330)).toBe('2026-11-13 – 2026-12-12');
    expect(period.to - period.from).toBe(30 * 86400);
    expect(preset(1, at, 330).to).toBe(at + 1);
  });
  it('keeps shares bounded without reducing ledger values to floating point', () => {
    expect(shareWidth(-123456789123456789123n, 1234567891234567891230n)).toBe(10);
    expect(walletShare('10', '0')).toBe('—');
    expect(walletShare('1', '100000')).toBe('<0.1%');
    expect(walletShare('666666666666666666666', '999999999999999999999')).toBe('66.7%');
  });
});

it('maps a whole audit period to inclusive activity dates in the site time zone', () => {
  const day = 86400;
  const from = Date.UTC(2026, 10, 1) / 1000 - 330 * 60;
  const meta = { from, to: from + 30 * day, offset_minutes: 330, snapshot_at: from + 40 * day };
  expect(cleanupPath(meta)).toBe('/activity-stats?from=2026-11-01&through=2026-11-30#cleanup');
  expect(cleanupPath({ ...meta, to: meta.snapshot_at + 1 })).toContain('through=2026-12-11');
  expect(cleanupPath({ ...meta, to: meta.snapshot_at + 2 * day })).toBe('/activity-stats#cleanup');
  expect(cleanupPath({ ...meta, from: from + 1 })).toBe('/activity-stats#cleanup');
  expect(cleanupPath({ ...meta, from: from - 400 * day })).toBe('/activity-stats#cleanup');
  expect(cleanupPath()).toBe('/activity-stats#cleanup');
});
