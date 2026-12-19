import { describe, expect, it } from 'vitest';
import { amount, cursor, decimal, page, signedDecimal } from './wire';

describe('canonical decimal bounds', () => {
  it('accepts the full unsigned range, exact signed magnitudes and explicit larger IDs', () => {
    const max = '340282366920938463463374607431768211455';
    const signed = '170141183460469231731687303715884105727';
    expect(decimal('0', 'quantity')).toBe('0');
    expect(decimal(max, 'quantity', { positive: true })).toBe(max);
    expect(() => decimal('0', 'quantity', { positive: true })).toThrow();
    expect(() => decimal((BigInt(max) + 1n).toString(), 'quantity')).toThrow();
    expect(signedDecimal(signed, 'change')).toBe(signed);
    expect(signedDecimal('-' + signed, 'change')).toBe('-' + signed);
    expect(() => signedDecimal('-' + (BigInt(signed) + 1n), 'change')).toThrow();
    const extension = '7'.repeat(80);
    expect(decimal(extension, 'extension', { u128: false })).toBe(extension);
    expect(amount(extension, 'custom', false, BigInt(extension) * 1000n)).toBe(extension);
  });

  it('rejects extra digits and noncanonical input without turning the prefix into a number', () => {
    for (const value of ['1'.repeat(40), '9'.repeat(20000), '01', '2.0', '-0', '2e9', '9\n']) {
      expect(() => decimal(value, 'quantity')).toThrow();
      expect(() => signedDecimal(value, 'change')).toThrow();
      expect(() => amount(value, 'credits')).toThrow();
    }
  });
});

describe('bounded credit amounts', () => {
  const limit = 9_000_000_000_000_000n;

  it('preserves exact values at both the custom and default boundaries', () => {
    expect(amount('0.001', 'credits', false, limit)).toBe('0.001');
    expect(amount('9000000000000', 'credits', false, limit)).toBe('9000000000000');
    expect(amount('9000000000000.001', 'credits')).toBe('9000000000000.001');
    expect(amount('-1.001', 'credits')).toBe('-1.001');
    const unsignedLimit = (1n << 128n) - 1n;
    const maximumCredits = '340282366920938463463374607431768211.455';
    expect(amount(maximumCredits, 'credits', false, unsignedLimit)).toBe(maximumCredits);
    expect(() => amount(maximumCredits, 'credits')).toThrow();
    expect(() =>
      amount('340282366920938463463374607431768211.456', 'credits', false, unsignedLimit),
    ).toThrow();
  });

  it.each([
    '9000000000000.001',
    '-0.001',
    '-0',
    '-0.0',
    '1.000',
    '0.0001',
    '1e3',
    '0\n',
    '1\r',
    '1\u2028',
    '1\u2029',
  ])('rejects %s for a bounded unsigned amount', (value) => {
    expect(() => amount(value, 'credits', false, limit)).toThrow();
  });
});

describe('operations pagination cursor wire', () => {
  it('accepts null and canonical unpadded raw-base64url within 512 bytes', () => {
    expect(cursor(null)).toBeNull();
    expect(cursor('YWJj')).toBe('YWJj');
    expect(page({ data: [], next_cursor: '_w' }, 'fixture page', () => null).next_cursor).toBe(
      '_w',
    );
  });

  it.each(['abc=', 'A', 'AB', '界', 'A'.repeat(513)])(
    'rejects a malformed page cursor',
    (value) => {
      expect(() => page({ data: [], next_cursor: value }, 'fixture page', () => null)).toThrow(
        /cursor/i,
      );
    },
  );
});
