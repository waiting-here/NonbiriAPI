import { describe, expect, it } from 'vitest';
import {
  auditLink,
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
      offset_minutes: 345,
      now: Date.parse('2026-11-30T18:15:00Z') / 1000,
      period: { from: '2026-11-01', through: '2026-11-30', days: 30 },
    } as Report;
    const url = new URL(auditLink(r, 'game')!, 'http://localhost');
    expect(url.pathname).toBe('/economy-audit');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      view: 'operations',
      asset: 'game',
      from: String(Date.parse('2026-10-31T18:15:00Z') / 1000),
      to: String(Date.parse('2026-11-30T18:15:00Z') / 1000),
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
    expect(siteStamp(r.now, 345)).toBe('2026-12-01 00:00');
    expect(shift('2028-03-01', -1)).toBe('2028-02-29');
    expect(auditLink({ ...r, offset_minutes: null }, 'general')).toBeNull();
    expect(auditLink({ ...r, period: { ...r.period, days: 367 } }, 'general')).toBeNull();
    expect(auditLink({ ...r, period: { ...r.period, days: 32 } }, 'general')).toContain(
      'view=series',
    );
  });
  it('formats wide debits without losing single milli-units', () => {
    expect(points('0')).toBe('0');
    expect(points('9007199254740993001').replaceAll(',', '')).toBe('9007199254740993.001');
    expect(points('1570')).toBe('1.57');
  });
});
