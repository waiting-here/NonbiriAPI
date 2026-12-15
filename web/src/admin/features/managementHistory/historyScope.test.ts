import { describe, expect, it } from 'vitest';
import { readHistoryScope, textProblem } from './historyScope';

const account = 'reader';
const saved = { account, value: '查找词' };
const read = (q: string) => readHistoryScope(new URLSearchParams(q), account);
describe('management record links', () => {
  it.each([
    ['mh_actor_id=7&mh_actor_id=8', 'actor_id'],
    ['mh_time_from=1e3', 'time_from'],
    ['mh_time_from=broken', 'time_from'],
    ['mh_time_to=0', 'time_to'],
    ['mh_time_to=253402300800000', 'time_to'],
    ['mh_time_from=999&mh_time_to=998', 'time_to'],
    ['mh_group_key=g&mh_group_key=g', 'group_key'],
    ['mh_target_id=7', 'target_id'],
    ['mh_source=another', 'source'],
    ['mh_outcome=other', 'outcome'],
    ['mh_action=a%2Bb', 'action'],
    ['mh_search=other', 'search'],
    ['mh_local=1', 'search'],
    ['mh_local=1&mh_local=1', 'search'],
  ] as const)('identifies a missing or invalid condition in %s', (link, field) => {
    const { filter, invalid } = read('mh_domain=legacy%2Fname&' + link);
    expect(filter.domain).toBe('legacy/name');
    expect(invalid).toEqual([field]);
  });
  it('handles old and new history entries for the same account', () => {
    for (const q of ['', 'mh_local=1']) {
      const params = new URLSearchParams(q);
      expect(readHistoryScope(params, account, saved)).toEqual({
        filter: { search: saved.value },
        invalid: [],
      });
      expect(readHistoryScope(params, 'other', saved)).toEqual({ filter: {}, invalid: ['search'] });
    }
    expect(read('')).toEqual({ filter: {}, invalid: [] });
    expect(read('mh_source=&mh_time_from=&mh_action=')).toEqual({ filter: {}, invalid: [] });
  });
  it('preserves precise times, opaque IDs and supported tokens', () => {
    expect(
      read(
        'mh_time_from=1&mh_time_to=253402300799999&mh_actor_id=002&mh_target_kind=donations&mh_target_id=abc%2F3&mh_action=m.{id}%3Aupdate-type',
      ),
    ).toEqual({
      filter: {
        time_from: 1,
        time_to: 253402300799999,
        actor_id: '002',
        target_kind: 'donations',
        target_id: 'abc/3',
        action: 'm.{id}:update-type',
      },
      invalid: [],
    });
  });
  it('counts UTF-8 bytes for names and identifiers separately', () => {
    for (const [key, word, limit] of [
      ['search', '🐳'.repeat(64), 256],
      ['actor_id', '海'.repeat(64), 192],
      ['target_id', '🐟'.repeat(48), 192],
    ] as const) {
      expect(textProblem(key, word)).toBeUndefined();
      expect(textProblem(key, word + 'a')).toBe(limit);
    }
    expect(textProblem('target_kind', 'a'.repeat(160))).toBeUndefined();
    expect(textProblem('target_kind', 'a'.repeat(161))).toBe('token');
    expect(textProblem('event_id', 'é')).toBe('token');
  });
});
