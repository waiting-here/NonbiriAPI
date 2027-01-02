import { captureSessionChallenge } from './sessionChallenge';
import { gameAccount } from './gameAccount';
import { requestLanguage } from '@shared/query/language';
import { cleanText, optionalText, text } from './normalize';
import type { QueryClient, QueryKey } from '@tanstack/react-query';

/**
 * The single HTTP boundary used by both stations.
 *
 * Session authentication is cookie based. API responses are deliberately not
 * persisted by the browser, and one-time secrets are kept in component
 * memory only by the pages that explicitly request them.
 */

export interface ApiErrorBody {
  code: string;
  message: string;
  diag?: string;
  request_id?: string;
  operation_diagnostic?: unknown;
}

function diagnosticText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = cleanText(value);
  if (!normalized) return undefined;
  const maxBytes = 4096;
  // One UTF-16 code unit needs at most three UTF-8 bytes.
  if (normalized.length * 3 <= maxBytes) return normalized;
  const encoder = new TextEncoder();
  const buffer = new Uint8Array(maxBytes);
  if (encoder.encodeInto(normalized, buffer).read === normalized.length) return normalized;
  const { read } = encoder.encodeInto(normalized, buffer.subarray(0, maxBytes - 3));
  return normalized.slice(0, read) + '…';
}

// A login-specific precondition for the authenticator UI, including the
// challenge shown before the browser can read the user's profile.
export const mfaSessionHeader = 'X-MFA-Session';

export function readMfaSession(headers: Headers) {
  const value = headers.get(mfaSessionHeader);
  return value && /^[\w-]{43}$/.test(value) ? value : undefined;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly diag?: string;
  readonly requestId?: string;
  readonly operationDiagnostic?: unknown;
  readonly mfaSession?: string;

  constructor(
    code: string,
    message: string,
    status: number,
    options: {
      diag?: string;
      requestId?: string;
      operationDiagnostic?: unknown;
      mfaSession?: string;
    } = {},
  ) {
    super(text(message, 1000, 'The request could not be completed.'));
    this.name = 'ApiError';
    this.code = text(code, 96, 'http_error');
    this.status = Number.isFinite(status) && status >= 0 ? Math.trunc(status) : 0;
    this.diag = diagnosticText(options.diag);
    this.requestId = optionalText(options.requestId, 128);
    this.operationDiagnostic = options.operationDiagnostic;
    this.mfaSession = options.mfaSession;
  }
}

export interface ApiRequestOptions extends RequestInit {
  /** Object payload, serialized to JSON automatically. */
  json?: unknown;
  /** Require this success status when the operation uses an exact receipt. */
  expectedStatus?: number;
  readHeaders?: (headers: Headers) => void;
}

function parseEnvelope(body: unknown): ApiErrorBody | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const root = body as Record<string, unknown>;
  const rawError = root.error;
  if (rawError === null || typeof rawError !== 'object' || Array.isArray(rawError)) return null;

  const error = rawError as Record<string, unknown>;
  const code = typeof error.code === 'string' ? error.code : undefined;
  const message = typeof error.message === 'string' ? error.message : undefined;
  if (!code || !message) return null;

  const diag = typeof error.diag === 'string' ? error.diag : undefined;
  const requestId = typeof error.request_id === 'string' ? error.request_id : undefined;
  return {
    code,
    message,
    ...(diag ? { diag } : {}),
    ...(requestId ? { request_id: requestId } : {}),
    operation_diagnostic: error.operation_diagnostic,
  };
}

export async function parseErrorBody(response: Response): Promise<ApiErrorBody | null> {
  try {
    return parseEnvelope(await response.json());
  } catch {
    // HTML proxies, empty bodies and malformed JSON never reach the UI.
    return null;
  }
}

/** No usable error envelope. Keep the status for the current display language. */
export class HttpStatusError extends ApiError {
  constructor(status: number) {
    super(fallbackCode(status), fallbackMessage(status), status);
  }
}

function fallbackCode(status: number): string {
  if (status === 400) return 'invalid_request';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 405) return 'method_not_allowed';
  if (status === 413) return 'payload_too_large';
  if (status === 429) return 'rate_limited';
  if (status === 502) return 'upstream';
  if (status === 503) return 'service_unavailable';
  if (status >= 500) return 'internal';
  return 'http_error';
}

function fallbackMessage(status: number): string {
  if (status === 400) return 'The request was not valid.';
  if (status === 401) return 'Authentication is required.';
  if (status === 403) return 'This action is not allowed.';
  if (status === 404) return 'The requested resource was not found.';
  if (status === 405) return 'This operation is not supported.';
  if (status === 413) return 'The submitted data is too large.';
  if (status === 429) return 'Too many requests. Try again later.';
  if (status === 502) return 'The upstream service returned an error.';
  if (status === 503) return 'The service is temporarily unavailable.';
  return status > 0 ? `Request failed (HTTP ${status}).` : 'Request failed.';
}

function elevatedTokenForPath(path: string): string | undefined {
  if (
    typeof document === 'undefined' ||
    (path !== '/api/account/export' && path !== '/api/account/delete')
  ) {
    return undefined;
  }
  const matches = document.cookie
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('nb_elevated='));
  if (matches.length !== 1) return undefined;
  const token = matches[0].slice('nb_elevated='.length);
  if (token.length === 0 || token.length > 4096) return undefined;
  for (const character of token) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 32 || codePoint === 127) return undefined;
  }
  return token;
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isUnauthorized(error: unknown): boolean {
  return isApiError(error) && (error.status === 401 || error.code === 'unauthorized');
}

export function isAccountChanged(error: unknown): boolean {
  return isApiError(error) && error.status === 409 && error.code === 'account_changed';
}

export function isMfaRequired(error: unknown): boolean {
  return isApiError(error) && error.code === 'mfa_required';
}

export function isStewardPermissionDenied(error: unknown): boolean {
  return isApiError(error) && error.code === 'steward_permission_denied';
}

export function isForbidden(error: unknown): boolean {
  return isApiError(error) && (error.code === 'forbidden' || error.code === 'elevated_required');
}

export function isManagementForbidden(error: unknown): boolean {
  return isForbidden(error) || isStewardPermissionDenied(error);
}

export function isNotFoundError(error: unknown): boolean {
  return isApiError(error) && (error.status === 404 || error.code === 'not_found');
}

export function isTemporaryReadError(error: unknown): boolean {
  return (
    isApiError(error) &&
    !isUnauthorized(error) &&
    !isManagementForbidden(error) &&
    !isMfaRequired(error) &&
    !isNotFoundError(error) &&
    (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500)
  );
}

/**
 * Refresh visible queries and invalidate inactive pages affected by a mutation. A mutation can
 * commit before its response is lost or malformed, so callers must never
 * restore a local snapshot as a rollback.  The returned error is the first
 * failed authority read; callers keep the original mutation error when one
 * exists and surface this error when the write itself appeared successful.
 */
export async function refetchAuthoritativeQueries(
  client: QueryClient,
  specs: readonly {
    queryKey: QueryKey;
    exact?: boolean;
    ignoreError?: (error: unknown) => boolean;
    /** Remove a stale projection when the ignored error is authoritative. */
    removeOnIgnoredError?: boolean;
  }[],
): Promise<unknown | undefined> {
  const targets = new Map<
    string,
    { queryKey: QueryKey; refresh: boolean; spec: (typeof specs)[number] }
  >();
  for (const spec of specs) {
    const exact = spec.exact ?? true;
    for (const query of client.getQueryCache().findAll({ queryKey: spec.queryKey, exact })) {
      const { queryKey, queryHash } = query;
      // An exact target can be required by the next step even without an observer.
      const prior = targets.get(queryHash);
      if (!prior || exact)
        targets.set(queryHash, { queryKey, refresh: exact || query.isActive(), spec });
    }
  }
  const results = await Promise.all(
    [...targets.values()].map(async ({ queryKey, refresh, spec }) => {
      await client.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
      if (!refresh) return;
      try {
        await client.refetchQueries({ queryKey, exact: true, type: 'all' }, { throwOnError: true });
      } catch (error) {
        if (!spec.ignoreError?.(error)) return error;
        if (spec.removeOnIgnoredError) client.removeQueries({ queryKey, exact: true });
      }
    }),
  );
  return results.find((error) => error !== undefined);
}

// Only the user application owns this cache. Administrator and public
// requests never acquire the user site's account precondition.
let resourceClient: QueryClient | undefined;
const resourceOwners = new WeakMap<AbortSignal, string>();

export function registerResourceAccount(client: QueryClient) {
  resourceClient = client;
  return () => {
    if (resourceClient === client) resourceClient = undefined;
  };
}

const PERSONAL_RESOURCES =
  /^\/api\/(?:endpoints|models|connections|credentials|discovery-sources|donations|logs|log-searches|limited-activities)(?:[/?#]|$)/;
// Automation has separate CallerKey authentication. Browser actions
// carry the steward's account, independent of the selected resource owner.
const STEWARD_RESOURCES = /^\/api\/steward\/(?!automation(?:[/?#]|$))/;
// The session lookup must be able to discover a change of account. Bind
// subsequent summaries and filters, including separately fetched balances.
const PERSONAL_READS =
  /^\/api\/(?:me(?:\/usage)?|credits\/history|issues|charity\/(?:models|leaderboard)|home\/game-summary|inactivity-policy\/status)(?:[?#]|$)/;
const RESOURCE_OPERATIONS =
  /^\/api\/(?:endpoint-create-options|resource-operation-status|model-preflight)(?:[?#]|$)/;

export function bindResourceAccount(path: string, headers: Headers, signal?: AbortSignal | null) {
  const client = resourceClient;
  if (
    !client ||
    (!PERSONAL_RESOURCES.test(path) &&
      !PERSONAL_READS.test(path) &&
      !RESOURCE_OPERATIONS.test(path) &&
      !STEWARD_RESOURCES.test(path))
  )
    return;
  const current = () => client.getQueryData<{ user: { id: string } }>(['user', 'session'])?.user.id;
  // A multi-step operation can load a catalog and then create several
  // bindings. Do not reassign its next step after a session refresh.
  const previous = signal && resourceOwners.get(signal);
  const owner = previous ?? current() ?? '';
  const verify = () => {
    if (
      !owner ||
      client !== resourceClient ||
      current() !== owner ||
      (headers.has('X-Expected-User-ID') && headers.get('X-Expected-User-ID') !== owner)
    ) {
      throw new ApiError(
        'account_changed',
        'The account has changed. Reload the page and check the current account.',
        409,
      );
    }
  };
  verify();
  if (signal && !previous) resourceOwners.set(signal, owner);
  headers.set('X-Expected-User-ID', owner);
  return verify;
}

export function stationHeaders(initial?: HeadersInit, accept = 'application/json') {
  const headers = new Headers(initial);
  headers.set('Accept', accept);
  headers.set('Accept-Language', requestLanguage());
  headers.set('Cache-Control', 'no-store');
  return headers;
}

async function stationResponse(path: string, options: ApiRequestOptions, accept?: string) {
  const { json, headers, readHeaders, expectedStatus, ...init } = options;
  const requestHeaders = stationHeaders(headers, accept);
  // Only an explicit, account-bound profile read is a login check.
  const checking = path === '/api/me' && (init.method ?? 'GET') === 'GET';
  const challenge = captureSessionChallenge(
    path,
    checking ? (requestHeaders.get('X-Expected-User-ID') ?? undefined) : undefined,
  );
  const verify =
    gameAccount.prepare(path, requestHeaders, init.method) ??
    bindResourceAccount(path, requestHeaders, init.signal);
  if (json !== undefined) requestHeaders.set('Content-Type', 'application/json');
  const elevatedToken = elevatedTokenForPath(path);
  if (elevatedToken && !requestHeaders.has('X-Elevated-Token')) {
    requestHeaders.set('X-Elevated-Token', elevatedToken);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      body: json !== undefined ? JSON.stringify(json) : init.body,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: requestHeaders,
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ApiError('network_error', 'The network request failed.', 0);
  }

  // A manual redirect returned a response, but not from the requested
  // operation. Do not follow it or treat it as a lost connection.
  if (response.type === 'opaqueredirect') {
    throw new ApiError('invalid_response', 'The server returned a redirect.', response.status);
  }
  if (!response.ok) {
    const detail = await parseErrorBody(response);
    verify?.(response.status, detail?.code);
    challenge(response.status, detail?.code);
    if (!detail) throw new HttpStatusError(response.status);
    throw new ApiError(detail.code, detail.message, response.status, {
      diag: detail.diag,
      requestId: detail.request_id,
      operationDiagnostic: detail.operation_diagnostic,
      mfaSession:
        path === '/api/session' && response.status === 403 && detail.code === 'mfa_required'
          ? readMfaSession(response.headers)
          : undefined,
    });
  }

  verify?.(response.status);
  if (expectedStatus !== undefined && response.status !== expectedStatus) {
    throw new ApiError(
      'invalid_response',
      'The server returned an unexpected status.',
      response.status,
    );
  }
  readHeaders?.(response.headers);
  return { response, verify };
}

// Both sign-out endpoints confirm revocation with 204. A redirected login
// page or a proxy's successful response is not that confirmation.
export async function apiSignOut(station: 'user' | 'admin'): Promise<void> {
  const path = station === 'admin' ? '/admin/api/logout' : '/api/auth/logout';
  await stationResponse(path, { method: 'POST', redirect: 'manual', expectedStatus: 204 });
}

// Only save a complete attachment from the expected endpoint. An HTML
// sign-in page or a successful JSON error envelope is not a download.
export async function apiAttachment(
  path: string,
  mediaType: 'text/csv' | 'application/json',
  signal: AbortSignal,
): Promise<Blob> {
  const { response, verify } = await stationResponse(
    path,
    { signal, redirect: 'error' },
    mediaType,
  );
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const disposition = response.headers
    .get('content-disposition')
    ?.split(';')[0]
    .trim()
    .toLowerCase();
  if (response.status !== 200 || type !== mediaType || disposition !== 'attachment') {
    throw new ApiError(
      'invalid_response',
      'The server did not return the requested file.',
      response.status,
    );
  }
  let file: Blob;
  try {
    file = await response.blob();
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ApiError('network_error', 'The download was interrupted.', 0);
  }
  verify?.(response.status);
  return file;
}

export async function apiFetch<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { response, verify } = await stationResponse(path, options);
  // A 204 response is universally bodyless. Successful 202 responses in the
  // frozen API carry operation receipts and must still be decoded.
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get('content-type') ?? '';
  let value: T;
  try {
    // The contract uses JSON. A few test/proxy layers omit the content type,
    // so attempt JSON once even when the header is absent; malformed HTML is
    // discarded rather than surfaced to the page.
    value = (await response.json()) as T;
  } catch {
    if (!contentType.toLowerCase().includes('json')) return undefined as T;
    throw new ApiError(
      'invalid_response',
      'The server returned an invalid response.',
      response.status,
    );
  }
  verify?.(response.status);
  return value;
}
