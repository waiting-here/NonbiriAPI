import { describe, expect, it } from 'vitest';
import { normalizeSmartBackoffFields, smartBackoffDeadline } from './smartBackoff';

const state = {
  smart_backoff: {
    state: 'waiting',
    reason: 'month_quota',
    source: 'custom_rule',
    retry_at: 1_900_000_000,
  },
};
describe('automatic backoff response boundary', () => {
  it('accepts runtime state and historical rule sources without configuration', () => {
    expect(normalizeSmartBackoffFields({ smart_backoff: null })).toEqual({ smart_backoff: null });
    for (const status of ['waiting', 'ready', 'probing'])
      for (const source of ['builtin', 'custom_rule']) {
        const value = { smart_backoff: { ...state.smart_backoff, state: status, source } };
        expect(normalizeSmartBackoffFields(value)).toEqual(value);
      }
    const extended = normalizeSmartBackoffFields({
      smart_backoff: {
        ...state.smart_backoff,
        state: 'active',
        source: 'upstream',
        message: 'raw diagnostics',
      },
    });
    expect(extended.smart_backoff).toEqual({
      ...state.smart_backoff,
      state: 'unknown',
      source: 'unknown',
    });
    expect(smartBackoffDeadline(extended.smart_backoff)).toBeNull();
    expect(normalizeSmartBackoffFields({ smart_backoff: undefined }).smart_backoff).toMatchObject({
      state: 'unknown',
      retry_at: null,
    });
    const missingTime = normalizeSmartBackoffFields({
      smart_backoff: { ...state.smart_backoff, retry_at: '1900000000' },
    }).smart_backoff;
    expect(missingTime).toMatchObject({ state: 'waiting', retry_at: null });
    expect(smartBackoffDeadline(missingTime)).toBeNull();
    expect(
      normalizeSmartBackoffFields({ smart_backoff: { ...state.smart_backoff, state: '' } })
        .smart_backoff,
    ).toMatchObject({ state: 'unknown', retry_at: 1_900_000_000 });
  });
  it('refreshes waiting deadlines without treating ready or in-progress trials as timers', () => {
    expect(smartBackoffDeadline(null)).toBeNull();
    for (const status of ['waiting', 'ready', 'probing'] as const) {
      const value = normalizeSmartBackoffFields({
        smart_backoff: { ...state.smart_backoff, state: status },
      }).smart_backoff;
      expect(smartBackoffDeadline(value)).toBe(status === 'waiting' ? 1_900_000_000 : null);
    }
  });
});
