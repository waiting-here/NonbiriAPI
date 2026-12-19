import { describe, expect, it } from 'vitest';
import { keyLimitChanges } from './keyQueue';
import {
  compareLimits,
  editLimits,
  hasLimitEdits,
  needsReview,
  resolveLimits,
} from './keyLimitReview';

function snapshot(c = 2, rpm = 30, note = 'original') {
  return {
    limits: {
      max_concurrency: c,
      max_rpm: rpm,
      concurrency_overflow: 'queue' as const,
      concurrency_queue_limit: 7,
    },
    note,
  };
}

describe('comparing shared limit drafts', () => {
  it('uses other changes and preserves unfinished local text across unrelated updates', () => {
    const a = editLimits(snapshot());
    a.rpm = '1e';
    a.note = 'mine';
    const b = compareLimits(a, snapshot(4));
    expect(b).toMatchObject({ concurrency: '4', rpm: '1e', note: 'mine', conflicts: {} });
    expect(keyLimitChanges(b, b.baseline.limits)).toBeNull();
    expect(hasLimitEdits(b)).toBe(true);
    expect(a.concurrency).toBe('2');
    const c = compareLimits(b, snapshot(5, 60, 'theirs'));
    expect(Object.keys(c.conflicts).sort()).toEqual(['note', 'rpm']);
    const d = resolveLimits(c, 'note', 'mine');
    expect(needsReview(d)).toBe(true);
    const e = resolveLimits(d, 'rpm', 'latest');
    expect(e).toMatchObject({ note: 'mine', rpm: '60', concurrency: '5', conflicts: {} });
    expect(keyLimitChanges(e, e.baseline.limits)).toEqual({});
    expect(hasLimitEdits(e)).toBe(true);
  });
  it('compares exact values and leaves an identical result clean', () => {
    const a = editLimits(snapshot());
    a.rpm = '3e1';
    a.concurrency = '04';
    const b = compareLimits(a, snapshot(4, 60));
    expect(b.rpm).toBe('60');
    expect(needsReview(b)).toBe(false);
    expect(hasLimitEdits(b)).toBe(false);
  });
  it('keeps a retry from accepting an overlap even if the saved value changes again', () => {
    const a = editLimits(snapshot());
    a.concurrency = '4';
    a.queue.concurrency_overflow = 'reject';
    a.queue.concurrency_queue_limit = '-';
    const b = compareLimits(a, snapshot(3));
    const c = compareLimits(b, snapshot(3, 50));
    const d = compareLimits(c, snapshot(8, 52));
    expect(d.conflicts.concurrency?.concurrency).toBe('2');
    expect(d.rpm).toBe('52');
    expect(d.queue.concurrency_queue_limit).toBe('-');
    const mine = resolveLimits(d, 'concurrency', 'mine');
    expect(keyLimitChanges(mine, mine.baseline.limits)).toEqual({
      max_concurrency: 4,
      concurrency_overflow: 'reject',
    });
    const latest = resolveLimits(d, 'concurrency', 'latest');
    expect(latest.queue.concurrency_queue_limit).toBe('7');
    expect(hasLimitEdits(latest)).toBe(false);
    expect(d.queue.concurrency_queue_limit).toBe('-');
    expect(needsReview(compareLimits(mine, snapshot(15, 52)))).toBe(true);
  });
  it('resolves identical edits independently across all three groups', () => {
    for (const concurrency of ['2', '4', '5'])
      for (const rpm of ['30', '45', '60'])
        for (const note of ['original', 'other', 'mine']) {
          const result = compareLimits(
            { ...editLimits(snapshot()), concurrency, rpm, note },
            snapshot(4, 45, 'other'),
          );
          expect(Boolean(result.conflicts.concurrency)).toBe(concurrency === '5');
          expect(Boolean(result.conflicts.rpm)).toBe(rpm === '60');
          expect(Boolean(result.conflicts.note)).toBe(note === 'mine');
          expect(result.concurrency).toBe(concurrency === '5' ? '5' : '4');
          expect(result.rpm).toBe(rpm === '60' ? '60' : '45');
          expect(result.note).toBe(note === 'mine' ? 'mine' : 'other');
        }
  });
});
