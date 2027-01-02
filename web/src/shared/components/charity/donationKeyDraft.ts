import { keySharingEnded } from '@shared/operations/donationLifecycle';
import type {
  AdminDonation,
  ManagedDonationKey,
  StewardDonation,
} from '@shared/operations/charity';
import { createTimeDraft, timeDraftValueOrOriginal, type TimeDraft } from '@shared/time';
import {
  MAX_UNIX_SECOND,
  validAmount,
  validCount,
  validText,
  tokenReserveInput,
} from './managementFields';

export type ManagedDonation = AdminDonation | StewardDonation;

export interface KeySettingsDraft {
  input_tokens_limit: string | null;
  output_tokens_limit: string | null;
  input_token_reserve: string | null;
  output_token_reserve: string | null;
  price_limit: string | null;
  calls_limit: string | null;
  tokens_limit: string | null;
  token_reserve: string;
  enabled: boolean;
  safe_note: string;
  expiry: TimeDraft;
  no_expiry: boolean;
}
export interface KeyManagementDraft extends Omit<KeySettingsDraft, 'enabled'> {
  enabled: boolean | null;
}

export const keySettingsDraft = (key: ManagedDonationKey): KeySettingsDraft => ({
  input_tokens_limit: key.limits.input_tokens ?? null,
  output_tokens_limit: key.limits.output_tokens ?? null,
  input_token_reserve: key.input_token_reserve ?? null,
  output_token_reserve: key.output_token_reserve ?? null,
  price_limit: key.limits.price,
  calls_limit: key.limits.calls,
  tokens_limit: key.limits.tokens,
  token_reserve: String(key.token_reserve),
  enabled:
    key.charity_state !== 'disabled' &&
    key.charity_state !== 'ended' &&
    key.charity_state !== 'expired',
  safe_note: key.safe_note,
  expiry: createTimeDraft(key.expires_at, 'second'),
  no_expiry: key.expires_at === null,
});

export const keyManagementDraft = (key: ManagedDonationKey): KeyManagementDraft => ({
  ...keySettingsDraft(key),
  enabled: null,
});

export type KeySettingsValidation =
  | 'priceLimit'
  | 'countLimits'
  | 'tokenReserve'
  | 'splitTokenLimit'
  | 'splitTokenReserve'
  | 'safeNote'
  | 'expiry'
  | 'expiryAuthorization';

const maxSplitTokens = 9_223_372_036_854_775_807n;
const validSplitCount = (raw: string) =>
  /^(0|[1-9][0-9]{0,18})$/.test(raw) && BigInt(raw) <= maxSplitTokens;

export function splitReservations(value: Omit<KeySettingsDraft, 'enabled'>) {
  const input = value.input_token_reserve;
  const output = value.output_token_reserve;
  const required = value.input_tokens_limit !== null || value.output_tokens_limit !== null;
  const active = required || input !== null || output !== null;
  const sum =
    input !== null && output !== null && validSplitCount(input) && validSplitCount(output)
      ? BigInt(input) + BigInt(output)
      : 0n;
  const total = sum > 0n && sum <= maxSplitTokens ? sum.toString() : null;
  return { active, required, total };
}

function effectiveExpiry(value: Omit<KeySettingsDraft, 'enabled'>): number | null | undefined {
  return value.no_expiry ? null : timeDraftValueOrOriginal(value.expiry);
}

export function keySettingsError(
  value: Omit<KeySettingsDraft, 'enabled'>,
  authorizedExpiresAt: number | null,
): KeySettingsValidation | null {
  if (!validAmount(value.price_limit)) {
    return 'priceLimit';
  }
  if (!validCount(value.calls_limit) || !validCount(value.tokens_limit)) {
    return 'countLimits';
  }
  if (tokenReserveInput(value.token_reserve) === null) {
    return 'tokenReserve';
  }
  if (
    [value.input_tokens_limit, value.output_tokens_limit].some(
      (limit) => limit !== null && !validSplitCount(limit),
    )
  )
    return 'splitTokenLimit';
  const split = splitReservations(value);
  if (split.active && split.total === null) return 'splitTokenReserve';
  if (!validText(value.safe_note, 256)) {
    return 'safeNote';
  }
  const expiry = effectiveExpiry(value);
  if (
    !value.no_expiry &&
    (expiry === undefined ||
      expiry === null ||
      !Number.isSafeInteger(expiry) ||
      expiry < 0 ||
      expiry > MAX_UNIX_SECOND)
  ) {
    return 'expiry';
  }
  if (
    authorizedExpiresAt !== null &&
    (expiry === undefined || expiry === null || expiry > authorizedExpiresAt)
  ) {
    return 'expiryAuthorization';
  }
  return null;
}

export function keySettingsBody(value: KeySettingsDraft | KeyManagementDraft) {
  const reserve = tokenReserveInput(value.token_reserve);
  if (reserve === null) throw new Error('Token reserve is not ready');
  const expiresAt = effectiveExpiry(value);
  if (expiresAt === undefined) throw new Error('Time is not ready');
  return {
    price_limit: value.price_limit,
    input_tokens_limit: value.input_tokens_limit,
    output_tokens_limit: value.output_tokens_limit,
    input_token_reserve: value.input_token_reserve,
    output_token_reserve: value.output_token_reserve,
    calls_limit: value.calls_limit,
    tokens_limit: value.tokens_limit,
    token_reserve: reserve,
    enabled: value.enabled,
    safe_note: value.safe_note,
    expires_at: expiresAt,
  };
}

export function managedKeyEnded(
  key: Pick<ManagedDonationKey, 'charity_state' | 'ended_reason'>,
  status?: ManagedDonation['status'],
) {
  return keySharingEnded(key.charity_state, key.ended_reason, status);
}

export function canMaintainDonationKey(
  donation: Pick<ManagedDonation, 'status'>,
  key: Pick<ManagedDonationKey, 'can_manage' | 'charity_state' | 'ended_reason'>,
  manageKeys: boolean,
) {
  return (
    manageKeys &&
    !managedKeyEnded(key, donation.status) &&
    (key.can_manage ?? donation.status === 'approved')
  );
}
