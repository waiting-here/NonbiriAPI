import { describe, expect, it } from 'vitest';
import { cleanupPath } from '../economyaudit/flow';
import {
  auditLink,
  coverageStart,
  partialHistory,
  siteStart,
  equalSet,
  filtered,
  points,
  reportParams,
  shift,
  siteStamp,
  utcLabel,
  type Report,
} from './report';

describe('participation filters and site dates', () => {
  it('round trips multiple OR clauses without sending unrelated page state', () => {
    const input = new URLSearchParams(
      'from=2026-10-01&through=2026-11-01&grain=week&user_id=7&any=gaming&without=lost',
    );
    const next = filtered(reportParams(input), {
      any: [
        ['bluewhale', 'fishing'],
        ['charity', 'personal'],
      ],
      without: ['login'],
    });
    expect(next.getAll('any')).toEqual(['bluewhale,fishing', 'charity,personal']);
    expect(next.get('without')).toBe('login');
    expect(next.has('user_id')).toBe(false);
    expect(filtered(next, null).toString()).toBe('from=2026-10-01&through=2026-11-01&grain=week');
    expect(input.get('any')).toBe('gaming');
    expect(equalSet(['charity', 'personal'], ['personal', 'charity'])).toBe(true);
  });
  it('maps inclusive site dates to exact seconds even in a fractional time zone', () => {
    const r = {
      offset_minutes: 330,
      now: Date.parse('2026-11-30T18:29:59Z') / 1000,
      period: { from: '2026-11-01', through: '2026-11-30', days: 30 },
    } as Report;
    const url = new URL(auditLink(r, 'game')!, 'http://localhost');
    expect(url.pathname).toBe('/economy-audit');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      view: 'operations',
      asset: 'game',
      from: String(Date.parse('2026-10-31T18:30:00Z') / 1000),
      to: String(Date.parse('2026-11-30T18:30:00Z') / 1000),
      kind: 'inactivity_decay',
      channel: 'inactivity',
    });
    expect(
      auditLink(
        { ...r, now: r.now + 86400 * 90, period: { ...r.period, days: 1, through: r.period.from } },
        'game',
      ),
    ).toContain('view=series');
    expect(utcLabel(-210)).toBe('UTC−03:30');
    expect(siteStamp(r.now + 1, 330)).toBe('2026-12-01 00:00');
    expect(auditLink({ ...r, now: r.now + 1 }, 'game')).toContain('view=series');
    expect(shift('2028-03-01', -1)).toBe('2028-02-29');
    expect(auditLink({ ...r, offset_minutes: null }, 'general')).toBeNull();
    expect(auditLink({ ...r, period: { ...r.period, days: 367 } }, 'general')).toBeNull();
    expect(auditLink({ ...r, period: { ...r.period, days: 32 } }, 'general')).toContain(
      'view=series',
    );
  });
  it.each([-210, 0, 330, 840])(
    'keeps today across new audit snapshots at UTC offset %i',
    (offset) => {
      const r = {
        offset_minutes: offset,
        now: siteStart('2026-12-12', offset) + 67890,
        period: { from: '2026-12-06', through: '2026-12-12', days: 7 },
      } as Report;
      const query = new URL(auditLink(r, 'general')!, 'http://localhost').searchParams;
      const from = Number(query.get('from'));
      const to = Number(query.get('to'));
      expect(to - from).toBe(7 * 86400);
      for (const snapshot_at of [r.now + 5, to + 120]) {
        expect(cleanupPath({ from, to, offset_minutes: offset, snapshot_at })).toBe(
          '/activity-stats?from=2026-12-06&through=2026-12-12#cleanup',
        );
      }
    },
  );
  it('keeps a partial opening day distinct from full days and the rolling retention cutoff', () => {
    const midnight = siteStart('2026-11-01', -210);
    const first = { from: '2026-11-01', days: 1, observed: 1 } as Report['period'];
    const report = {
      started_at: midnight + 86100,
      offset_minutes: -210,
      earliest: '2025-11-01',
    } as Report;
    expect(partialHistory(report, first)).toBe(true);
    expect(partialHistory({ ...report, started_at: midnight }, first)).toBe(false);
    expect(partialHistory(report, { ...first, from: '2026-11-02' })).toBe(false);
    const retained = { ...report, earliest: '2026-11-02' };
    expect(coverageStart(retained)).toBe(midnight + 86400);
    expect(partialHistory(retained, first)).toBe(true);
  });
  it('formats wide debits without losing single milli-units', () => {
    expect(points('0')).toBe('0');
    expect(points('9007199254740993001').replaceAll(',', '')).toBe('9007199254740993.001');
    expect(points('1570')).toBe('1.57');
    expect(points('12345001', 'de-DE')).toBe('12.345,001');
  });
});
