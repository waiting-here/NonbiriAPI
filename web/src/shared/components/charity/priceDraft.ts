import { hasOwn } from '../../utils/hasOwn';
import {
  defaultRecurringDiscount,
  validRecurringDiscount,
  type RecurringDiscount,
} from '@shared/operations/recurringDiscount';
import {
  MODALITIES,
  type CharityPriceConfig,
  type ModalityPricing,
  type TokenPrices,
} from '@shared/operations/charity';
import { normalizeCreditInput, wholeNumberInput } from '@shared/utils/numberInput';
import {
  createTimeDraft,
  timeDraftSignature,
  timeDraftValueOrOriginal,
  type TimeDraft,
} from '@shared/time';
import { MAX_UNIX_SECOND, validAmount, validTokenReserveCredits } from './managementFields';

type Modality = (typeof MODALITIES)[number];

export interface ModalityDraft extends ModalityPricing {
  // These edits belong only to this draft and must never count as configured rates.
  inactive?: Partial<Record<Modality, TokenPrices>>;
}

export function configureModality(
  draft: ModalityDraft,
  modality: Modality,
  enabled: boolean,
): ModalityDraft {
  const current = draft[modality];
  if (enabled === !!current) return draft;
  const next = { ...draft };
  const inactive = { ...draft.inactive };
  if (current) {
    inactive[modality] = current;
    delete next[modality];
  } else {
    next[modality] = inactive[modality] ?? emptyPrices();
    delete inactive[modality];
  }
  if (Object.keys(inactive).length) next.inactive = inactive;
  else delete next.inactive;
  return next;
}

export interface PriceDraft {
  mode: 'per_request' | 'per_token' | 'per_search_unit';
  userModalities: ModalityDraft;
  donorModalities: ModalityDraft;
  longDonorOverride: boolean;
  longDonorRequest: string;
  longDonorRewards: TokenPrices;
  longUserModalities: ModalityDraft;
  longDonorModalitiesEnabled: boolean;
  longDonorModalities: ModalityDraft;
  requestUser: string;
  requestDonor: string;
  userPrices: TokenPrices;
  donorRewards: TokenPrices;
  tokenReserveCredits: string | null;
  longEnabled: boolean;
  longThreshold: string;
  longRequest: string;
  longPrices: TokenPrices;
  penaltyEnabled: boolean;
  penaltyThreshold: string;
  penaltyFine: string;
  recurringDiscount: RecurringDiscount;
  discountEnabled: boolean;
  discountPercent: string;
  discountStart: TimeDraft;
  discountEnd: TimeDraft;
}

export const emptyPrices = (): TokenPrices => ({
  uncached_input: '0',
  cache_write_input: '0',
  cache_read_input: '0',
  output: '0',
});

export const emptyModalities = (): ModalityPricing => ({
  input_enabled: false,
  output_enabled: false,
});
export function priceDraft(config?: CharityPriceConfig): PriceDraft {
  const pricing = config?.pricing;
  return {
    mode: pricing?.mode ?? 'per_request',
    userModalities: structuredClone(pricing?.user_modalities ?? emptyModalities()),
    donorModalities: structuredClone(pricing?.donor_modalities ?? emptyModalities()),
    longUserModalities: structuredClone(
      pricing?.long_context?.user_modalities ?? emptyModalities(),
    ),
    longDonorModalitiesEnabled: !!pricing?.long_context?.donor_modalities,
    longDonorModalities: structuredClone(
      pricing?.long_context?.donor_modalities ?? emptyModalities(),
    ),
    longDonorOverride:
      pricing?.long_context?.donor_reward !== undefined ||
      pricing?.long_context?.donor_rewards !== undefined,
    longDonorRequest: pricing?.long_context?.donor_reward ?? '0',
    longDonorRewards: structuredClone(pricing?.long_context?.donor_rewards ?? emptyPrices()),
    requestUser: pricing && pricing.mode !== 'per_token' ? pricing.user_price : '0',
    requestDonor: pricing && pricing.mode !== 'per_token' ? pricing.donor_reward : '0',
    userPrices: pricing?.mode === 'per_token' ? { ...pricing.user_prices } : emptyPrices(),
    donorRewards: pricing?.mode === 'per_token' ? { ...pricing.donor_rewards } : emptyPrices(),
    tokenReserveCredits: config?.token_reserve_credits ?? null,
    longEnabled: Boolean(pricing?.long_context),
    longThreshold: pricing?.long_context?.input_threshold ?? '',
    longRequest: pricing?.mode === 'per_request' ? (pricing.long_context?.user_price ?? '0') : '0',
    longPrices:
      pricing?.mode === 'per_token' && pricing.long_context?.user_prices
        ? { ...pricing.long_context.user_prices }
        : emptyPrices(),
    penaltyEnabled: Boolean(pricing?.context_penalty),
    penaltyThreshold: pricing?.context_penalty?.input_threshold ?? '',
    penaltyFine: pricing?.context_penalty?.fine ?? '0',
    recurringDiscount: structuredClone(config?.recurring_discount ?? defaultRecurringDiscount()),
    discountEnabled: config?.discount.enabled ?? false,
    discountPercent: String(config?.discount.percent ?? 0),
    discountStart: createTimeDraft(config?.discount.start_at ?? null, 'second'),
    discountEnd: createTimeDraft(config?.discount.end_at ?? null, 'second'),
  };
}

function hasModalities(value: ModalityPricing) {
  return (
    value.input_enabled || value.output_enabled || MODALITIES.some((key) => hasOwn(value, key))
  );
}

export function fixedDiscountPercent(raw: string) {
  return wholeNumberInput(raw, 0, 100);
}

function normalizeRates(prices: TokenPrices) {
  const copy = { ...prices };
  for (const key of Object.keys(copy) as (keyof TokenPrices)[])
    copy[key] = normalizeCreditInput(copy[key]);
  return copy;
}

export function normalizeModalities(prices: ModalityPricing): ModalityPricing {
  const copy: ModalityPricing = {
    input_enabled: prices.input_enabled,
    output_enabled: prices.output_enabled,
  };
  for (const m of MODALITIES) {
    const rates = prices[m];
    if (rates) copy[m] = normalizeRates(rates);
  }
  return copy;
}

function normalizeAmounts<T extends PriceDraft>(draft: T) {
  return {
    ...draft,
    requestUser: normalizeCreditInput(draft.requestUser),
    requestDonor: normalizeCreditInput(draft.requestDonor),
    userPrices: normalizeRates(draft.userPrices),
    donorRewards: normalizeRates(draft.donorRewards),
    userModalities: normalizeModalities(draft.userModalities),
    donorModalities: normalizeModalities(draft.donorModalities),
    tokenReserveCredits:
      draft.tokenReserveCredits === null ? null : normalizeCreditInput(draft.tokenReserveCredits),
    longRequest: normalizeCreditInput(draft.longRequest),
    longDonorRequest: normalizeCreditInput(draft.longDonorRequest),
    longPrices: normalizeRates(draft.longPrices),
    longDonorRewards: normalizeRates(draft.longDonorRewards),
    longUserModalities: normalizeModalities(draft.longUserModalities),
    longDonorModalities: normalizeModalities(draft.longDonorModalities),
    penaltyFine: normalizeCreditInput(draft.penaltyFine),
  };
}

export function validPriceInput(value: string) {
  return validAmount(normalizeCreditInput(value));
}

export function validContextThreshold(value: string) {
  return /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n;
}

export function draftPriceConfig(raw: PriceDraft): CharityPriceConfig | null {
  const draft = normalizeAmounts(raw);
  const percent = fixedDiscountPercent(draft.discountPercent);
  const start = timeDraftValueOrOriginal(draft.discountStart);
  const end = timeDraftValueOrOriginal(draft.discountEnd);
  if (percent === null || start === undefined || end === undefined) return null;
  return {
    pricing: {
      ...(draft.mode !== 'per_token'
        ? {
            mode: draft.mode,
            user_price: draft.requestUser,
            donor_reward: draft.requestDonor,
          }
        : {
            mode: 'per_token' as const,
            user_prices: { ...draft.userPrices },
            donor_rewards: { ...draft.donorRewards },
          }),
      ...(draft.mode === 'per_token'
        ? {
            ...(hasModalities(draft.userModalities)
              ? { user_modalities: draft.userModalities }
              : {}),
            ...(hasModalities(draft.donorModalities)
              ? { donor_modalities: draft.donorModalities }
              : {}),
          }
        : {}),
      ...(draft.longEnabled && draft.mode !== 'per_search_unit'
        ? {
            long_context: {
              input_threshold: draft.longThreshold,
              ...(draft.mode === 'per_token'
                ? {
                    ...(hasModalities(draft.longUserModalities)
                      ? { user_modalities: draft.longUserModalities }
                      : {}),
                    ...(draft.longDonorModalitiesEnabled
                      ? { donor_modalities: draft.longDonorModalities }
                      : {}),
                  }
                : {}),
              ...(draft.longDonorOverride
                ? draft.mode === 'per_request'
                  ? { donor_reward: draft.longDonorRequest }
                  : { donor_rewards: draft.longDonorRewards }
                : {}),
              ...(draft.mode !== 'per_token'
                ? { user_price: draft.longRequest }
                : { user_prices: { ...draft.longPrices } }),
            },
          }
        : {}),
      ...(draft.penaltyEnabled
        ? { context_penalty: { input_threshold: draft.penaltyThreshold, fine: draft.penaltyFine } }
        : {}),
    },
    token_reserve_credits: draft.tokenReserveCredits,
    recurring_discount: structuredClone(draft.recurringDiscount),
    discount: {
      enabled: draft.discountEnabled,
      percent,
      start_at: start,
      end_at: end,
    },
  };
}

function emptyLongRewards() {
  return { longDonorOverride: false, longDonorRequest: '0', longDonorRewards: emptyPrices() };
}

function emptyLongPrices() {
  return {
    longEnabled: false,
    longThreshold: '',
    longRequest: '0',
    longPrices: emptyPrices(),
    ...emptyLongRewards(),
    longUserModalities: emptyModalities(),
    longDonorModalitiesEnabled: false,
    longDonorModalities: emptyModalities(),
  };
}

function emptyPenalty() {
  return { penaltyEnabled: false, penaltyThreshold: '', penaltyFine: '0' };
}

function emptyModePrices() {
  return {
    userModalities: emptyModalities(),
    donorModalities: emptyModalities(),
    requestUser: '0',
    requestDonor: '0',
    userPrices: emptyPrices(),
    donorRewards: emptyPrices(),
    ...emptyLongPrices(),
    ...emptyPenalty(),
  };
}

export function priceModeWouldReset(raw: PriceDraft) {
  if (
    [raw.userModalities, raw.donorModalities, raw.longUserModalities, raw.longDonorModalities].some(
      (group) => group.inactive,
    )
  )
    return true;
  const draft = normalizeAmounts(raw);
  const empty = emptyModePrices();
  return (Object.keys(empty) as (keyof typeof empty)[]).some(
    (field) => JSON.stringify(draft[field]) !== JSON.stringify(empty[field]),
  );
}

export function switchPriceMode<T extends PriceDraft>(draft: T, mode: PriceDraft['mode']): T {
  return { ...draft, mode, ...emptyModePrices() };
}

export function snapshotPriceDraft(draft: PriceDraft): PriceDraft {
  const keys = Object.keys(priceDraft()) as (keyof PriceDraft)[];
  return structuredClone(
    Object.fromEntries(keys.map((key) => [key, draft[key]])) as unknown as PriceDraft,
  );
}

/** Only active prices and explicit changes to times belong in the comparison.
 * A rule switched off can still be reopened while editing this draft. */
export function comparablePriceDraft<T extends PriceDraft>(draft: T) {
  return {
    ...normalizeAmounts(draft),
    ...(!draft.longEnabled
      ? emptyLongPrices()
      : {
          ...(!draft.longDonorOverride ? emptyLongRewards() : {}),
          ...(!draft.longDonorModalitiesEnabled ? { longDonorModalities: emptyModalities() } : {}),
        }),
    ...(!draft.penaltyEnabled ? emptyPenalty() : {}),
    discountPercent: fixedDiscountPercent(draft.discountPercent) ?? draft.discountPercent,
    discountStart: timeDraftSignature(draft.discountStart),
    discountEnd: timeDraftSignature(draft.discountEnd),
  };
}

export function priceDraftSignature<T extends PriceDraft>(draft: T): string {
  return JSON.stringify(comparablePriceDraft(draft));
}

function invalidRates(prices: TokenPrices) {
  return Object.values(prices).some((rate) => !validPriceInput(rate));
}

export function invalidModalities(prices: ModalityPricing) {
  return MODALITIES.some((m) => {
    const rates = prices[m];
    return rates !== undefined && invalidRates(rates);
  });
}

export function isPriceInputError(error: string | null) {
  return error === 'contextThreshold' || error === 'modelPrices' || error === 'tokenReserveCredits';
}

export function contextPriceError(draft: PriceDraft): 'contextThreshold' | 'modelPrices' | null {
  if (
    (draft.longEnabled && !validContextThreshold(draft.longThreshold)) ||
    (draft.penaltyEnabled && !validContextThreshold(draft.penaltyThreshold))
  )
    return 'contextThreshold';
  if (draft.penaltyEnabled && !validPriceInput(draft.penaltyFine)) return 'modelPrices';
  if (!draft.longEnabled) return null;
  const invalid =
    draft.mode === 'per_token'
      ? invalidRates(draft.longPrices) ||
        invalidModalities(draft.longUserModalities) ||
        (draft.longDonorOverride && invalidRates(draft.longDonorRewards)) ||
        (draft.longDonorModalitiesEnabled && invalidModalities(draft.longDonorModalities))
      : !validPriceInput(draft.longRequest) ||
        (draft.longDonorOverride && !validPriceInput(draft.longDonorRequest));
  return invalid ? 'modelPrices' : null;
}

export function priceDraftError(
  draft: PriceDraft,
  storedRecurring?: RecurringDiscount,
):
  | 'contextThreshold'
  | 'modelPrices'
  | 'tokenReserveCredits'
  | 'discountPercent'
  | 'discountDates'
  | 'recurringDiscount'
  | null {
  const contextError = contextPriceError(draft);
  if (contextError) return contextError;
  if (
    draft.mode === 'per_token'
      ? invalidRates(draft.userPrices) ||
        invalidRates(draft.donorRewards) ||
        invalidModalities(draft.userModalities) ||
        invalidModalities(draft.donorModalities)
      : !validPriceInput(draft.requestUser) || !validPriceInput(draft.requestDonor)
  )
    return 'modelPrices';
  if (!validTokenReserveCredits(draft.tokenReserveCredits)) return 'tokenReserveCredits';
  if (fixedDiscountPercent(draft.discountPercent) === null) return 'discountPercent';
  const start = timeDraftValueOrOriginal(draft.discountStart);
  const end = timeDraftValueOrOriginal(draft.discountEnd);
  if (
    start === undefined ||
    end === undefined ||
    (start !== null && (!Number.isSafeInteger(start) || start < 0 || start > MAX_UNIX_SECOND)) ||
    (end !== null && (!Number.isSafeInteger(end) || end < 0 || end > MAX_UNIX_SECOND)) ||
    (start !== null && end !== null && end < start)
  )
    return 'discountDates';
  if (
    JSON.stringify(draft.recurringDiscount) !== JSON.stringify(storedRecurring) &&
    !validRecurringDiscount(draft.recurringDiscount)
  )
    return 'recurringDiscount';
  return null;
}
