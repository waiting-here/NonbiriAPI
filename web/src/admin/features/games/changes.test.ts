import { describe, expect, it } from 'vitest';
import { applyEdits, editsFor, matches } from './changes';

describe('reviewing a game settings draft', () => {
  it('merges at the leaf and keeps authoritative read-only fields', () => {
    const before = {
      revision: '6',
      fishing: { price: '1', chance: 10 },
      queue_capacity: 100,
      quick: ['1'],
    };
    const next = { ...before, fishing: { price: '1.001', chance: 50 }, quick: [] };
    const latest = {
      ...before,
      revision: '8',
      fishing: { price: '2', chance: 10 },
      queue_capacity: 200,
    };
    const edits = editsFor(before, next, latest);
    expect(edits.map((e) => [e.path, e.conflict])).toEqual([
      ['fishing.price', true],
      ['fishing.chance', false],
      ['quick', false],
    ]);
    expect(applyEdits(latest, edits)).toEqual({ ...latest, fishing: next.fishing, quick: [] });
    expect(
      applyEdits(
        latest,
        edits.filter((e) => !e.conflict),
      ),
    ).toEqual({ ...latest, fishing: { price: '2', chance: 50 }, quick: [] });
    expect(latest.quick).toEqual(['1']);
  });
  it('does not turn blanks or invalid input into zero or hide an invalid draft', () => {
    const before = { empty: '', rate: 0, limit: '0' };
    const next = { empty: '0', rate: NaN, limit: '' };
    expect(editsFor(before, next)).toHaveLength(3);
    expect(editsFor(next, structuredClone(next))).toEqual([]);
    expect(editsFor(before, next, next).some((e) => e.conflict)).toBe(false);
  });
  it('finds settings by a combination of translated name and game', () => {
    expect(matches(' AI  陪玩 ', ['ai', '官方陪玩程序'])).toBe(true);
    expect(matches('兑换  串门', ['兑换', '小鲸币'])).toBe(false);
  });
});
