import { describe, expect, it } from 'vitest';
import { quotaBlock } from './donationQuota';

describe('donation quota explanations', () => {
  it.each([
    [null, '99', '99', null],
    ['0', '100', '1', 'zero'],
    ['0.3', '0.1', '0.2', 'held'],
    ['0.301', '0.1', '0.2', null],
    ['0.3', '0.3', '0', 'used'],
    ['0.3', '0.301', '0.001', 'used'],
    ['9000000000000', '8999999999999.998', '0.001', null],
    ['9000000000000', '8999999999999.999', '0.001', 'held'],
  ] as const)(
    'compares a %s credit limit with %s spent and %s in flight',
    (limit, used, inflight, state) => {
      expect(quotaBlock({ metric: 'price', limit, used, inflight })).toBe(state);
    },
  );

  it.each(['calls', 'tokens', 'input_tokens', 'output_tokens'] as const)(
    'distinguishes the final unit for %s',
    (metric) => {
      const quota = { metric, limit: '9007199254740993', used: '9007199254740992', inflight: '0' };
      expect(quotaBlock(quota)).toBeNull();
      expect(quotaBlock({ ...quota, inflight: '1' })).toBe('held');
      expect(quotaBlock({ ...quota, used: quota.limit, inflight: '1' })).toBe('used');
    },
  );
});
