import { describe, expect, it } from 'vitest';
import type { CharityPriceConfig } from '@shared/operations/charity';
import {
  configureModality,
  draftPriceConfig,
  priceDraft,
  priceDraftError,
  priceDraftSignature,
  priceModeWouldReset,
  snapshotPriceDraft,
  switchPriceMode,
} from './priceDraft';
import {
  editTimeDraft,
  rezoneSiteTimeDraft,
  resolveFixedLocalTime,
  timeDraftKey,
} from '@shared/time';

const token: CharityPriceConfig = {
  pricing: {
    mode: 'per_token',
    user_prices: {
      uncached_input: '20',
      cache_write_input: '24',
      cache_read_input: '2',
      output: '60',
    },
    donor_rewards: {
      uncached_input: '10',
      cache_write_input: '12',
      cache_read_input: '1',
      output: '30',
    },
    long_context: {
      input_threshold: '100000',
      user_prices: {
        uncached_input: '40',
        cache_write_input: '48',
        cache_read_input: '4',
        output: '120',
      },
    },
    context_penalty: { input_threshold: '200000', fine: '500' },
  },
  token_reserve_credits: '25.125',
  discount: { enabled: true, percent: 80, start_at: 100, end_at: 200 },
  recurring_discount: {
    enabled: true,
    time_zone: 'America/New_York',
    default_percent: 50,
    periods: [{ weekdays: [1, 7], start_time: '22:00', end_time: '02:00', percent: 0 }],
  },
};

describe('complete charity price snapshots', () => {
  it('preserves unchanged discount dates without requiring a configured site time zone', () => {
    for (const config of [undefined, token]) {
      const original = priceDraft(config);
      const draft = {
        ...original,
        discountStart: rezoneSiteTimeDraft(original.discountStart, null),
        discountEnd: rezoneSiteTimeDraft(original.discountEnd, null),
      };
      expect(priceDraftError(draft)).toBeNull();
      expect(draftPriceConfig(draft)).toEqual(draftPriceConfig(original));
      draft.discountStart = editTimeDraft(draft.discountStart, '2026-10-24T09:00:00');
      expect(priceDraftError(draft)).toBe('discountDates');
      expect(draftPriceConfig(draft)).toBeNull();
    }
  });

  it('separates invalid fixed rates from deliberate zero and full price, even while disabled', () => {
    const initial = priceDraft(token);
    for (const enabled of [true, false]) {
      for (const raw of ['', ' ', '1e', '1e2', '1.25', '+', '-1', '101']) {
        const draft = { ...initial, discountPercent: raw, discountEnabled: enabled };
        expect(priceDraftError(draft)).toBe('discountPercent');
        expect(draftPriceConfig(draft)).toBeNull();
      }
      for (const [raw, expected] of [
        ['0', 0],
        [' 080 ', 80],
        ['100', 100],
      ] as const) {
        const draft = { ...initial, discountPercent: raw, discountEnabled: enabled };
        expect(priceDraftError(draft)).toBeNull();
        expect(draftPriceConfig(draft)?.discount).toEqual({
          ...token.discount,
          enabled,
          percent: expected,
        });
      }
    }
  });

  it('keeps typed decimals intact but compares and saves the exact credit value', () => {
    const stored = priceDraft();
    const typed = {
      ...stored,
      requestUser: '1.250',
      requestDonor: '0.000',
      longEnabled: true,
      longThreshold: '9223372036854775807',
      longRequest: '9000000000000.000',
      longDonorOverride: true,
      longDonorRequest: '1.00',
      penaltyEnabled: true,
      penaltyThreshold: '9007199254740993',
      penaltyFine: '0.010',
      tokenReserveCredits: '1.500',
    };
    expect(priceDraftError(typed)).toBeNull();
    const saved = draftPriceConfig(typed)!;
    expect(saved.pricing).toEqual({
      mode: 'per_request',
      user_price: '1.25',
      donor_reward: '0',
      long_context: {
        input_threshold: '9223372036854775807',
        user_price: '9000000000000',
        donor_reward: '1',
      },
      context_penalty: { input_threshold: '9007199254740993', fine: '0.01' },
    });
    expect(saved.token_reserve_credits).toBe('1.5');
    expect(priceDraftSignature(typed)).toBe(priceDraftSignature(priceDraft(saved)));
    expect(priceModeWouldReset({ ...stored, requestUser: '0.000' })).toBe(false);
    expect(typed.requestUser).toBe('1.250');
    expect(typed.longRequest).toBe('9000000000000.000');
    expect(typed.penaltyFine).toBe('0.010');
    expect(typed.tokenReserveCredits).toBe('1.500');
    const search = {
      ...stored,
      mode: 'per_search_unit' as const,
      requestUser: '1.010',
      requestDonor: '0.005',
    };
    expect(priceDraftError(search)).toBeNull();
    expect(draftPriceConfig(search)?.pricing).toEqual({
      mode: 'per_search_unit',
      user_price: '1.01',
      donor_reward: '0.005',
    });
  });

  it('normalizes every configured token rate without adding a missing modality', () => {
    const draft = priceDraft(token);
    const raw = {
      uncached_input: '2.000',
      cache_write_input: '3.10',
      cache_read_input: '1.230',
      output: '0.000',
    };
    const saved = {
      uncached_input: '2',
      cache_write_input: '3.1',
      cache_read_input: '1.23',
      output: '0',
    };
    const group = { input_enabled: true, output_enabled: true, image: raw };
    const typed = {
      ...draft,
      userPrices: raw,
      donorRewards: raw,
      longPrices: raw,
      longDonorOverride: true,
      longDonorRewards: raw,
      userModalities: group,
      donorModalities: { ...group, video: raw },
      longUserModalities: { ...group, audio: raw },
      longDonorModalitiesEnabled: true,
      longDonorModalities: { ...group, text: raw },
    };
    const expected = { ...group, image: saved };
    expect(priceDraftError(typed)).toBeNull();
    const config = draftPriceConfig(typed)!;
    expect(config.pricing).toEqual({
      mode: 'per_token',
      user_prices: saved,
      donor_rewards: saved,
      user_modalities: expected,
      donor_modalities: { ...expected, video: saved },
      long_context: {
        input_threshold: '100000',
        user_prices: saved,
        donor_rewards: saved,
        user_modalities: { ...expected, audio: saved },
        donor_modalities: { ...expected, text: saved },
      },
      context_penalty: token.pricing.context_penalty,
    });
    expect(priceDraftSignature(typed)).toBe(priceDraftSignature(priceDraft(config)));
    expect(typed.longUserModalities.image.output).toBe('0.000');
  });

  it('only accepts positive signed-64-bit thresholds and exact three-place prices', () => {
    const draft = priceDraft(token);
    for (const field of ['longThreshold', 'penaltyThreshold'] as const) {
      for (const value of [
        '',
        '0',
        '01',
        '-1',
        '+1',
        '1.0',
        '1e2',
        '9223372036854775808',
        '10000000000000000000',
        '1'.repeat(200),
      ])
        expect(priceDraftError({ ...draft, [field]: value }), value).toBe('contextThreshold');
      for (const value of ['1', '9223372036854775807'])
        expect(priceDraftError({ ...draft, [field]: value })).toBeNull();
    }
    for (const value of [
      '',
      '0.0000',
      '01.20',
      '1.',
      '-0.01',
      '1e2',
      '1.0000',
      '9000000000000.001',
    ]) {
      expect(priceDraftError({ ...draft, penaltyFine: value }), value).toBe('modelPrices');
      expect(priceDraftError({ ...draft, tokenReserveCredits: value }), value).toBe(
        'tokenReserveCredits',
      );
    }
    for (const value of ['0', '0.0', '0.000'])
      expect(priceDraftError({ ...draft, tokenReserveCredits: value })).toBe('tokenReserveCredits');
  });

  it('round trips all token prices, rewards, reserve, context settings, and discount', () => {
    expect(draftPriceConfig(priceDraft(token))).toEqual(token);
    const draft = priceDraft(token);
    draft.userPrices.output = '99';
    draft.longPrices.output = '199';
    draft.recurringDiscount.periods[0]!.weekdays.push(2);
    expect(token.recurring_discount.periods[0]!.weekdays).toEqual([1, 7]);
    const restored = snapshotPriceDraft(priceDraft(token));
    const body = draftPriceConfig(restored)!;
    body.recurring_discount.periods[0]!.percent = 99;
    expect(restored.recurringDiscount.periods[0]!.percent).toBe(0);
    expect(token.pricing.mode === 'per_token' && token.pricing.user_prices.output).toBe('60');
    expect(token.pricing.long_context?.user_prices?.output).toBe('120');
  });

  it('fills a request snapshot including false, zero, null, and removes all token-only and disabled drafts', () => {
    const request: CharityPriceConfig = {
      pricing: { mode: 'per_request', user_price: '3.5', donor_reward: '1.75' },
      token_reserve_credits: null,
      discount: { enabled: false, percent: 0, start_at: null, end_at: null },
      recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 0, periods: [] },
    };
    const filled = { ...priceDraft(token), ...priceDraft(request) };
    expect(draftPriceConfig(filled)).toEqual(request);
    expect(filled).toMatchObject({
      longEnabled: false,
      longThreshold: '',
      longRequest: '0',
      penaltyEnabled: false,
      penaltyThreshold: '',
      penaltyFine: '0',
      userPrices: {
        uncached_input: '0',
        cache_write_input: '0',
        cache_read_input: '0',
        output: '0',
      },
      donorRewards: {
        uncached_input: '0',
        cache_write_input: '0',
        cache_read_input: '0',
        output: '0',
      },
      longPrices: {
        uncached_input: '0',
        cache_write_input: '0',
        cache_read_input: '0',
        output: '0',
      },
    });
    const reverted = snapshotPriceDraft(priceDraft(token));
    expect(draftPriceConfig(reverted)).toEqual(token);
  });

  it('only warns for prices or context rules that a change of billing unit would reset', () => {
    const empty = priceDraft();
    expect(priceModeWouldReset(empty)).toBe(false);
    expect(
      priceModeWouldReset({
        ...empty,
        discountEnabled: true,
        discountPercent: '35',
        tokenReserveCredits: '9',
      }),
    ).toBe(false);
    expect(priceModeWouldReset(priceDraft(token))).toBe(true);
    for (const edit of [
      { requestDonor: '2.125' },
      { requestUser: '' },
      { longEnabled: true, longThreshold: '8000' },
      { penaltyFine: '5' },
      { penaltyEnabled: true },
      { longDonorOverride: true },
      { longDonorRequest: '18' },
      { userModalities: { input_enabled: true, output_enabled: false } },
      { longDonorModalitiesEnabled: true },
    ]) {
      const draft = { ...empty, ...edit };
      expect(priceModeWouldReset(draft)).toBe(true);
      expect(priceModeWouldReset(switchPriceMode(draft, 'per_token'))).toBe(false);
    }
  });
  it('ignores inactive context drafts for comparison, validation and saving', () => {
    const base = priceDraft(token);
    const local = {
      ...base,
      longEnabled: false,
      penaltyEnabled: false,
      longThreshold: '',
      longPrices: { ...base.longPrices, output: '1.' },
      penaltyFine: '',
      longDonorOverride: true,
      longDonorRewards: { ...base.longDonorRewards, output: '14.125' },
    };
    const serialized = draftPriceConfig(local)!;
    expect(serialized.pricing).not.toHaveProperty('long_context');
    expect(serialized.pricing).not.toHaveProperty('context_penalty');
    expect(priceDraftError(local)).toBeNull();
    expect(priceDraftSignature(local)).toEqual(priceDraftSignature(priceDraft(serialized)));
    expect(priceDraftError({ ...local, longEnabled: true })).toBe('contextThreshold');
    expect(priceDraftError({ ...local, longEnabled: true, longThreshold: '1000' })).toBe(
      'modelPrices',
    );
  });
  it('manual mode switches cannot revive hidden token or context prices', () => {
    const request = switchPriceMode(priceDraft(token), 'per_request');
    const back = switchPriceMode(request, 'per_token');
    expect(back.userPrices.output).toBe('0');
    expect(back.longEnabled).toBe(false);
    expect(back.longThreshold).toBe('');
    expect(back.penaltyFine).toBe('0');
    expect(back.tokenReserveCredits).toBe('25.125');
  });
});

describe('charity draft leave protection', () => {
  it.each([null, 480, -240])('ignores automatic site-time hydration at offset %s', (offset) => {
    for (const draft of [priceDraft(), priceDraft(token)]) {
      expect(
        priceDraftSignature({
          ...draft,
          discountStart: rezoneSiteTimeDraft(draft.discountStart, offset),
          discountEnd: rezoneSiteTimeDraft(draft.discountEnd, offset),
        }),
      ).toBe(priceDraftSignature(draft));
    }
  });

  it('keeps unresolved, invalid and cleared date changes dirty', () => {
    const draft = priceDraft(token);
    const saved = priceDraftSignature(draft);
    const start = rezoneSiteTimeDraft(draft.discountStart, 480);
    for (const discountStart of [
      editTimeDraft(start, '2026-10-20T09:00:00'),
      editTimeDraft(start, '', true),
      editTimeDraft(start, ''),
    ]) {
      expect(priceDraftSignature({ ...draft, discountStart })).not.toBe(saved);
    }
  });

  it('compares resolved dates by instant while retaining price and model edits', () => {
    const draft = { ...priceDraft(token), provider: 'Example' };
    const edited = editTimeDraft(
      rezoneSiteTimeDraft(draft.discountStart, 480),
      '2026-10-20T09:00:00',
    );
    const resolved = {
      ...edited,
      resolved: { key: timeDraftKey(edited), value: resolveFixedLocalTime(edited.text, 480) },
    };
    const changed = { ...draft, discountStart: resolved };
    expect(priceDraftSignature(changed)).not.toBe(priceDraftSignature(draft));
    const saved = {
      ...priceDraft({
        ...token,
        discount: { ...token.discount, start_at: resolved.resolved.value.instant },
      }),
      provider: 'Example',
    };
    expect(priceDraftSignature(changed)).toBe(priceDraftSignature(saved));
    expect(priceDraftSignature({ ...saved, provider: 'Changed' })).not.toBe(
      priceDraftSignature(saved),
    );
    expect(priceDraftSignature({ ...saved, tokenReserveCredits: '30' })).not.toBe(
      priceDraftSignature(saved),
    );
  });
});

it('preserves modality absence, explicit free rates and optional long reward overrides', () => {
  const config = structuredClone(token);
  config.pricing.user_modalities = {
    input_enabled: true,
    output_enabled: false,
    audio: { uncached_input: '0', cache_write_input: '0', cache_read_input: '0', output: '0' },
  };
  config.pricing.donor_modalities = {
    input_enabled: false,
    output_enabled: true,
    text: { uncached_input: '1', cache_write_input: '1', cache_read_input: '1', output: '1' },
  };
  config.pricing.long_context!.donor_rewards = {
    uncached_input: '1',
    cache_write_input: '2',
    cache_read_input: '3',
    output: '4',
  };
  config.pricing.long_context!.donor_modalities = { input_enabled: false, output_enabled: false };
  const draft = priceDraft(config);
  expect(draftPriceConfig(draft)).toEqual(config);
  expect(draftPriceConfig(snapshotPriceDraft(draft))).toEqual(config);
  const inherited = { ...draft, longDonorModalitiesEnabled: false };
  expect(draftPriceConfig(inherited)?.pricing.long_context).not.toHaveProperty('donor_modalities');
  expect(priceDraftSignature(inherited)).toBe(
    priceDraftSignature(priceDraft(draftPriceConfig(inherited)!)),
  );
  expect(draftPriceConfig({ ...inherited, longDonorModalitiesEnabled: true })).toEqual(config);
  expect(switchPriceMode(draft, 'per_search_unit')).toMatchObject({
    longEnabled: false,
    longDonorOverride: false,
    longDonorModalitiesEnabled: false,
    longDonorModalities: { input_enabled: false, output_enabled: false },
  });
});

it('keeps unconfigured rates local to the editor without changing the comparison or reward fallback', () => {
  const base = priceDraft(token);
  const draft = {
    ...base,
    userModalities: { input_enabled: true, output_enabled: true },
    longDonorModalitiesEnabled: true,
  };
  for (const place of [
    'userModalities',
    'donorModalities',
    'longUserModalities',
    'longDonorModalities',
  ] as const) {
    for (const category of ['text', 'image', 'audio', 'video'] as const) {
      const raw = {
        uncached_input: '3.',
        cache_write_input: '2',
        cache_read_input: '0',
        output: '1.00',
      };
      const changed = { ...draft[place], [category]: raw };
      const next = configureModality(changed, category, false);
      const off = { ...draft, [place]: next };
      expect(priceDraftError({ ...draft, [place]: changed })).toBe('modelPrices');
      expect(priceDraftError(off)).toBeNull();
      expect(priceDraftSignature(off)).toBe(priceDraftSignature(draft));
      expect(draftPriceConfig(off)).toEqual(draftPriceConfig(draft));
      const again = configureModality(snapshotPriceDraft(off)[place], category, true);
      expect(again[category]).toEqual(raw);
      expect(again).toEqual(changed);
      const fresh = priceDraft(draftPriceConfig(off)!);
      expect(configureModality(fresh[place], category, true)[category]?.uncached_input).toBe('0');
      const reset = switchPriceMode(off, 'per_request');
      expect(configureModality(reset[place], category, true)[category]?.output).toBe('0');
    }
  }
});

it('round trips a search-unit template without token prices', () => {
  const config: CharityPriceConfig = {
    ...token,
    pricing: { mode: 'per_search_unit', user_price: '0.125', donor_reward: '0.05' },
  };
  expect(draftPriceConfig(priceDraft(config))).toEqual(config);
});
