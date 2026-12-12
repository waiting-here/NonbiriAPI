import { describe, expect, it } from 'vitest';
import { createTimeDraft, editTimeDraft, rezoneSiteTimeDraft } from '@shared/time';
import { defaultRules, poolOpen } from '../../../user/activities/gacha/rules';
import {
  cardSearchTerms,
  continueSettings,
  matchesSearch,
  newPool,
  poolLocked,
  sameRules,
  statusOf,
  tierCount,
  validName,
  validPrice,
  validSettings,
  type Settings,
} from './configuration';
import { scheduleIssues, scheduleValue } from './scheduleTime';
import { poolChanges } from './review';

const t = (_: string, en: string) => en;
const at = 1_803_234_567;

describe('gacha period and template editing', () => {
  it('follows the inclusive opening instant and exclusive closing instant even for paused or expired pools', () => {
    const pool = { ...newPool(at), published: true, ends_at: at + 20 };
    expect([at - 1, at, at + 19, at + 20].map((n) => statusOf(pool, n))).toEqual([
      'scheduled',
      'open',
      'open',
      'ended',
    ]);
    for (const now of [at - 1, at, at + 19, at + 20]) {
      expect(statusOf(pool, now) === 'open').toBe(poolOpen(pool, now));
      expect(poolLocked(pool, now)).toBe(now >= at);
    }
    expect(statusOf({ ...pool, paused: true }, at)).toBe('paused');
    expect(statusOf({ ...pool, paused: true }, at + 20)).toBe('ended');
    expect(statusOf({ ...pool, published: false }, at + 20)).toBe('draft');
    expect(poolLocked({ ...pool, paused: true }, at)).toBe(true);
  });

  it('retains exact seconds through a non-hour site offset and rejects a shorter locked period', () => {
    const time = (epoch: number | null) =>
      rezoneSiteTimeDraft(createTimeDraft(epoch, 'second'), 330);
    const pool = { ...newPool(at), published: true, ends_at: at + 27 };
    const issue = (end: number | null) => scheduleIssues(pool, true, true, time(at), time(end), t);
    expect(scheduleValue(time(at))).toBe(at);
    expect(issue(at + 26).valid).toBe(false);
    expect(issue(at + 27).valid).toBe(true);
    expect(issue(at + 28).valid).toBe(true);
    expect(issue(null).valid).toBe(false);
    expect(scheduleIssues(pool, false, false, time(null), time(null), t).valid).toBe(true);
    expect(scheduleIssues(pool, false, false, time(at), time(at), t).valid).toBe(false);
    const invalid = editTimeDraft(time(null), '', true);
    expect(scheduleIssues(pool, false, false, time(at), invalid, t).valid).toBe(false);
    const unavailable = rezoneSiteTimeDraft(time(at), null);
    expect(scheduleValue(unavailable)).toBeUndefined();
  });

  it('copies artwork and rules without publishing, reviving the source id, or changing the pity group', () => {
    const source = {
      ...newPool(at),
      revision: 2,
      paused: true,
      published: true,
      cover: 'ab',
      featured: ['ab-claude', 'i-claude', 'h-glm'],
    };
    const copy = newPool(at + 10, source);
    expect(copy.id).not.toBe(source.id);
    expect(copy).toMatchObject({
      revision: 0,
      published: false,
      paused: false,
      featured: source.featured,
      cover: 'ab',
      starts_at: at + 10,
    });
    expect(tierCount(copy, 'SSR')).toBe(2);
    expect(tierCount(copy, 'SR')).toBe(1);
    expect(sameRules(defaultRules, { ...defaultRules, ssr_guarantee_misses: 1 })).toBe(true);
    expect(sameRules(defaultRules, { ...defaultRules, ssr_guarantee_misses: 2 })).toBe(false);
    expect(matchesSearch('2027 Claude SP', cardSearchTerms('ab-claude'))).toBe(true);
    expect(matchesSearch('2027 Claude SP', cardSearchTerms('i-claude'))).toBe(false);
  });

  it('reviews added and removed cards of equal count without treating reorder or wire defaults as edits', () => {
    const pool = { ...newPool(at), featured: ['i-claude', 'h-glm'] };
    const edits = (featured: string[]) =>
      poolChanges(
        { pool },
        { ...pool, featured, rules: { ...pool.rules, ssr_guarantee_misses: 1 } },
        '',
        String,
        t,
      );
    expect(edits(['h-glm', 'i-claude'])).toEqual([]);
    expect(edits(['h-glm', 'i-gemini'])).toEqual([
      {
        label: 'Featured cards',
        before: expect.stringContaining('Claude'),
        after: expect.stringContaining('Gemini'),
      },
    ]);
    expect(validName('🌙'.repeat(80))).toBe(true);
    expect(validName('🌙'.repeat(81))).toBe(false);
  });
});

describe('prices and conflicting saves', () => {
  const base: Settings = {
    entry_enabled: true,
    rules: defaultRules,
    shop: {
      permanent_price: '10000',
      limited_price: '10000',
      n_ticket: 20,
      r_ticket: 10,
      sr_ticket: 5,
      ssr_tickets: 1,
      permanent_cap: 20,
      limited_cap: 10,
      sr_card: 10,
      ssr_card: 3,
      sp_card: 9,
      chibi_n: 30,
      chibi_r: 15,
      revision: 1,
    },
  };
  it('distinguishes a disabled monthly offer from an invalid free item and preserves exact milli-credits', () => {
    expect(validPrice('0.001')).toBe(true);
    expect(validPrice('0.0001')).toBe(false);
    expect(validPrice('9000000000000')).toBe(true);
    expect(validPrice('9000000000000.001')).toBe(false);
    expect(validSettings({ ...base, shop: { ...base.shop, permanent_cap: 0 } })).toBe(true);
    expect(validSettings({ ...base, shop: { ...base.shop, sp_card: 0 } })).toBe(false);
    expect(validSettings({ ...base, shop: { ...base.shop, permanent_cap: NaN } })).toBe(false);
  });
  it('only reapplies visibly edited fields to the current shop and exposes rate conflicts', () => {
    const ours: Settings = {
      ...base,
      rules: { ...defaultRules, weights: [5400, 3600, 900, 100] },
      shop: { ...base.shop, limited_cap: 0 },
    };
    const latest: Settings = {
      entry_enabled: false,
      rules: { ...defaultRules, weights: [5300, 3500, 1100, 100], sr_pity: 13 },
      shop: { ...base.shop, revision: 2, chibi_r: 40 },
    };
    const merged = continueSettings(base, ours, latest);
    expect(merged).toMatchObject({
      shop: { revision: 2, chibi_r: 40, limited_cap: 0 },
      entry_enabled: false,
      rules: { weights: [5400, 3600, 1100, 100], sr_pity: 13 },
    });
    expect(validSettings(merged)).toBe(false);
    expect(latest.shop.limited_cap).toBe(10);
  });
});
