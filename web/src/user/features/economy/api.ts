import { exceedsCodePointLimit } from '@shared/utils/textLimits';
import { boolean, oneOf, record } from '@shared/operations/wire';
import { ApiError, apiFetch, isApiError } from '@shared/query/http';
import { throwIfAborted, withSignal } from '@shared/query/cancellation';
import { readSnapshot, type Snapshot } from '@shared/query/readSnapshot';
import { validFailureThreshold } from '@shared/operations/failurePolicy';
import {
  ActivityReadError,
  isInvalidActivityResponse,
  normalizeActivitiesSnapshot,
  normalizeWelfareReceipt,
  normalizeContributionReceipt,
  normalizeDonation,
  normalizeThursdayContributionResult,
  normalizeWelfareClaimResult,
} from './normalize';
import type {
  ActivitiesSnapshot,
  DonationIntakeState,
  Donation,
  ThursdayContributionResult,
  WelfareClaimResult,
} from './types';

const MAX_INT64 = 9_223_372_036_854_775_807n;
const DECIMAL_ID = /^[1-9][0-9]{0,18}$/;
const PERIOD_ID = /^thu_[A-Za-z0-9_-]{21}[AQgw]$/;
const MAX_UNIX_SECONDS = 253_402_300_799;

function invalidRequest(message: string): never {
  throw new ApiError('invalid_request', message, 400);
}

function requireDecimalID(value: string, field: string): void {
  if (typeof value !== 'string' || !DECIMAL_ID.test(value) || BigInt(value) > MAX_INT64) {
    invalidRequest(`Invalid ${field}.`);
  }
}

function requireRevision(value: string): void {
  requireDecimalID(value, 'revision');
}

export function validDonationDescription(value: string): boolean {
  if (typeof value !== 'string' || !value.trim() || exceedsCodePointLimit(value, 1024))
    return false;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
  }
  return true;
}

function requireDonationDescription(value: string): void {
  if (!validDonationDescription(value)) invalidRequest('Invalid donation description.');
}

function requireDonationExpiry(value: number | null): void {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0 || value > MAX_UNIX_SECONDS)) {
    invalidRequest('Invalid donation key expiry.');
  }
}

function createMutationIdentity(): string {
  const cryptoValue = globalThis.crypto;
  if (typeof cryptoValue?.randomUUID === 'function')
    return cryptoValue.randomUUID().replaceAll('-', '');
  if (typeof cryptoValue?.getRandomValues !== 'function') {
    throw new ApiError(
      'service_unavailable',
      'A secure mutation identity could not be created.',
      503,
    );
  }
  const bytes = new Uint8Array(24);
  cryptoValue.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

export async function hasUsableCharityModel(signal?: AbortSignal): Promise<boolean> {
  const result = record(
    await apiFetch<unknown>('/api/charity/models?view=has_usable_model', { signal }),
    ['has_usable_model'],
    'model availability',
  );
  return boolean(result.has_usable_model, 'model availability');
}

export async function getDonationIntake(signal?: AbortSignal): Promise<DonationIntakeState> {
  const value = record(
    await apiFetch<unknown>('/api/charity/models?view=donation_intake', { signal }),
    ['donation_intake'],
    'donation intake',
  );
  return oneOf(value.donation_intake, ['open', 'closed'] as const, 'donation intake');
}

export async function getDonation(id: string, signal?: AbortSignal): Promise<Snapshot<Donation>> {
  requireDecimalID(id, 'donation id');
  const donation = await readSnapshot(
    `/api/donations/${encodeURIComponent(id)}`,
    normalizeDonation,
    { signal },
  );
  if (donation.id !== id) throw new ApiError('invalid_response', 'Invalid donation identity.', 200);
  return donation;
}

export interface CreateDonationInput {
  discordPublicThanks: boolean;
  description: string;
  keys: {
    endpointKeyId: string;
    nativeServices?: import('@shared/nativeServices').NativeService[];
    credentialId?: string;
    credentialVersion?: string;
    grantRevision?: string;
    discoverySourceId?: string;
    discoverySourceRevision?: string;
    expiresAt: number | null;
    failureDisableThreshold?: string;
  }[];
  ownershipAuthorized: true;
}

export async function createDonation(
  input: CreateDonationInput,
  operationKey = createMutationIdentity(),
  signal?: AbortSignal,
): Promise<Donation> {
  requireDonationDescription(input.description);
  if (
    input.ownershipAuthorized !== true ||
    typeof input.discordPublicThanks !== 'boolean' ||
    !Array.isArray(input.keys) ||
    input.keys.length < 1 ||
    input.keys.length > 100 ||
    new Set(input.keys.map((key) => key?.endpointKeyId)).size !== input.keys.length
  ) {
    invalidRequest('Invalid donation submission.');
  }
  input.keys.forEach((key) => {
    if (key === null || typeof key !== 'object') invalidRequest('Invalid donation key.');
    requireDecimalID(key.endpointKeyId, 'endpoint key id');
    requireDonationExpiry(key.expiresAt);
    if (
      key.failureDisableThreshold !== undefined &&
      !validFailureThreshold(key.failureDisableThreshold)
    )
      invalidRequest('Invalid failure threshold.');
  });
  return normalizeDonation(
    await apiFetch<unknown>('/api/donations', {
      method: 'POST',
      headers: { 'Idempotency-Key': operationKey },
      signal,
      json: {
        description: input.description,
        keys: input.keys.map((key) => ({
          endpoint_key_id: key.endpointKeyId,
          ...(key.nativeServices ? { native_services: key.nativeServices } : {}),
          ...(key.credentialId
            ? {
                credential_id: key.credentialId,
                credential_version: key.credentialVersion,
                grant_revision: key.grantRevision,
              }
            : {}),
          ...(key.discoverySourceId
            ? {
                discovery_source_id: key.discoverySourceId,
                discovery_source_revision: key.discoverySourceRevision,
              }
            : {}),
          expires_at: key.expiresAt,
          ...(key.failureDisableThreshold === undefined
            ? {}
            : { failure_disable_threshold: key.failureDisableThreshold }),
        })),
        ownership_authorized: input.ownershipAuthorized,
        discord_public_thanks: input.discordPublicThanks,
      },
    }),
  );
}

export async function editDonation(
  id: string,
  description: string,
  expectedRevision: string,
  operationKey = createMutationIdentity(),
  signal?: AbortSignal,
): Promise<Donation> {
  requireDecimalID(id, 'donation id');
  requireRevision(expectedRevision);
  requireDonationDescription(description);
  return normalizeDonation(
    await apiFetch<unknown>(`/api/donations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Idempotency-Key': operationKey },
      signal,
      json: { description, expected_revision: expectedRevision },
    }),
  );
}

export async function withdrawDonation(
  id: string,
  expectedRevision: string,
  operationKey = createMutationIdentity(),
  signal?: AbortSignal,
): Promise<Donation> {
  requireDecimalID(id, 'donation id');
  requireRevision(expectedRevision);
  return normalizeDonation(
    await apiFetch<unknown>(`/api/donations/${encodeURIComponent(id)}/withdraw`, {
      method: 'POST',
      headers: { 'Idempotency-Key': operationKey },
      signal,
      json: { expected_revision: expectedRevision },
    }),
  );
}

export async function terminateDonation(
  id: string,
  expectedRevision: string,
  operationKey = createMutationIdentity(),
  signal?: AbortSignal,
): Promise<Donation> {
  requireDecimalID(id, 'donation id');
  requireRevision(expectedRevision);
  return normalizeDonation(
    await apiFetch<unknown>(`/api/donations/${encodeURIComponent(id)}/terminate`, {
      method: 'POST',
      headers: { 'Idempotency-Key': operationKey },
      signal,
      json: { expected_revision: expectedRevision, confirmation: 'terminate' },
    }),
  );
}

export function getActivities(account: string, signal?: AbortSignal): Promise<ActivitiesSnapshot> {
  // Bound this GET through the last body byte. The query owns retries and
  // the caller owns cancellation, including a new stream snapshot arriving.
  return withSignal(
    signal ? [signal] : [],
    async (readSignal) => {
      let markedAsPage = false;
      let body: unknown;
      try {
        body = await apiFetch<unknown>('/api/activities', {
          headers: { 'X-Expected-User-ID': account },
          signal: readSignal,
          readHeaders(headers) {
            const type = headers.get('content-type')?.split(';')[0].trim().toLowerCase();
            markedAsPage = type === 'text/html' || type === 'application/xhtml+xml';
          },
        });
      } catch (error) {
        throwIfAborted(signal);
        if (isInvalidActivityResponse(error)) {
          throw new ActivityReadError(readSignal.aborted ? 'timeout' : 'body', error);
        }
        // Without a successful HTTP response the initial stream recovery
        // does not apply. Preserve refusals even when their body stalls.
        if (readSignal.aborted && !isApiError(error)) {
          throw new ActivityReadError(
            'timeout',
            new ApiError('network_error', 'Activity read timed out.', 0),
          );
        }
        throw error;
      }
      throwIfAborted(signal);
      if (readSignal.aborted) throw new ActivityReadError('timeout');
      // Proxies can mislabel valid JSON. Only consult the media type if reading failed.
      if (body === undefined) throw new ActivityReadError(markedAsPage ? 'document' : 'body');
      return normalizeActivitiesSnapshot(body);
    },
    15_000,
  );
}

function postActivity(
  account: string,
  path: string,
  json: Record<string, string>,
  key: string,
  signal?: AbortSignal,
) {
  return apiFetch<unknown>('/api/activities/' + path, {
    method: 'POST',
    headers: { 'Idempotency-Key': key, 'X-Expected-User-ID': account },
    json,
    signal,
  });
}

export async function claimWelfare(
  account: string,
  siteDay: string,
  key = createMutationIdentity(),
  signal?: AbortSignal,
): Promise<WelfareClaimResult> {
  const response = normalizeWelfareClaimResult(
    await postActivity(account, 'welfare/claims', { expected_site_day: siteDay }, key, signal),
  );
  if (response.siteDay !== siteDay)
    throw new ApiError('invalid_response', 'Unexpected site day.', 200);
  return response;
}

export async function checkWelfareClaim(
  account: string,
  siteDay: string,
  key: string,
  signal?: AbortSignal,
) {
  const value = await postActivity(
    account,
    'welfare/claims/status',
    { expected_site_day: siteDay },
    key,
    signal,
  );
  return normalizeWelfareReceipt(value, siteDay);
}

function contributionBody(periodId: string, expectedRevision: string) {
  if (!PERIOD_ID.test(periodId)) invalidRequest('Invalid Thursday period id.');
  requireRevision(expectedRevision);
  return { period_id: periodId, expected_revision: expectedRevision };
}

export async function contributeThursday(
  account: string,
  periodId: string,
  expectedRevision: string,
  key = createMutationIdentity(),
  signal?: AbortSignal,
): Promise<ThursdayContributionResult> {
  return normalizeThursdayContributionResult(
    await postActivity(
      account,
      'thursday/contributions',
      contributionBody(periodId, expectedRevision),
      key,
      signal,
    ),
  );
}

export async function checkThursdayContribution(
  account: string,
  periodId: string,
  expectedRevision: string,
  key: string,
  signal?: AbortSignal,
) {
  const value = await postActivity(
    account,
    'thursday/contributions/status',
    contributionBody(periodId, expectedRevision),
    key,
    signal,
  );
  return normalizeContributionReceipt(value);
}

export function isConflictError(error: unknown): boolean {
  return isApiError(error) && (error.status === 409 || error.code === 'conflict');
}

export function isResponseUnknown(error: unknown): boolean {
  return (
    isApiError(error) &&
    (error.status === 0 || error.code === 'invalid_response' || error.code === 'network_error')
  );
}
