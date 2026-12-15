import { describe, expect, it } from 'vitest';
import { keyLimitChanges, keyQueueDraft, parseKeyLimit } from './keyQueue';

describe('endpoint key limit input', () => {
  it('accepts exact integers, including complete exponents supported by numeric inputs', () => {
    for (const [raw, expected] of [
      ['0', 0],
      ['00', 0],
      ['0003', 3],
      [' 31 ', 31],
      ['1e2', 100],
      ['.040e3', 40],
      ['00103.0000', 103],
      ['1000e-3', 1],
      ['2147483647', 2147483647],
      ['2147483647000e-3', 2147483647],
      ['0.000e-1000', 0],
    ] as const) {
      expect(parseKeyLimit(raw), raw).toBe(expected);
      expect(parseKeyLimit(raw, true), raw).toBe(expected);
    }
  });

  it('only permits a completely cleared input for a queue length', () => {
    expect(parseKeyLimit('')).toBeNull();
    expect(parseKeyLimit('', true)).toBe(0);
    for (const raw of [
      '-',
      '+',
      ' ',
      '.',
      '1.',
      '1e',
      'e2',
      '-1',
      '1e-',
      '0x4',
      '1e-400',
      '1e400',
      '0.05',
      '1.00000000000000001',
      '2147483647.0000001',
      '2147483648',
      '3e9',
    ]) {
      expect(parseKeyLimit(raw), raw).toBeNull();
      expect(parseKeyLimit(raw, true), raw).toBeNull();
    }
  });

  it('omits inactive values and compares each queue to its own saved settings', () => {
    const saved = {
      max_concurrency: 2,
      max_rpm: 30,
      concurrency_overflow: 'reject',
      concurrency_queue_limit: 8,
      rpm_overflow: 'queue',
      rpm_queue_limit: 9,
    } as const;
    const draft = { concurrency: '02', rpm: '3e1', queue: keyQueueDraft(saved) };
    expect(keyLimitChanges(draft, saved)).toEqual({});
    draft.queue.concurrency_queue_limit = '1e';
    draft.queue.rpm_queue_limit = '';
    expect(keyLimitChanges(draft, saved)).toEqual({ rpm_queue_limit: 0 });
    draft.queue.concurrency_overflow = 'queue';
    expect(keyLimitChanges(draft, saved)).toBeNull();
    draft.queue.concurrency_queue_limit = '08';
    expect(keyLimitChanges(draft, saved)).toEqual({
      concurrency_overflow: 'queue',
      rpm_queue_limit: 0,
    });
    expect(keyLimitChanges(draft)).toEqual({
      max_concurrency: 2,
      max_rpm: 30,
      concurrency_overflow: 'queue',
      concurrency_queue_limit: 8,
      rpm_overflow: 'queue',
    });
  });
});
