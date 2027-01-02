import { exceedsCodePointLimit } from '@shared/utils/textLimits';
import { supportsChatStoragePolicy } from '@shared/operations/connectorPolicy';
import { normalizeCloudflareProxyMode, type CloudflareProxyMode } from '@shared/cloudflareProxy';
import { CancelledError } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ApiError, apiFetch, isMfaRequired, readMfaSession } from '@shared/query/http';
import {
  beginManagementSessionRequest,
  captureStationSession,
  stationSessionMatches,
  failManagementSessionRequest,
  noteManagementSessionSuccess,
  stationSessionWrite,
} from '@shared/charityManagement';
import {
  asArray,
  asRecord,
  booleanValue,
  dateValue,
  idValue,
  hasControlCharacters,
  integerValue,
  listResult,
  optionalText,
  opaqueID,
  text,
  type UnknownRecord,
} from '@shared/query/normalize';
import {
  normalizeEndpoint as normalizeCoreEndpoint,
  normalizeUserEnvelope as normalizeCoreUserEnvelope,
} from './features/core/normalizers';
import {
  bestForegroundClock,
  readForegroundClock,
  type ForegroundClockSample,
} from './foregroundClock';
import type {
  Endpoint as CoreEndpoint,
  UserProfile as CoreUserProfile,
} from './features/core/types';

export type UserSummary = CoreUserProfile;

export interface UserSessionResponse {
  user: UserSummary;
  foregroundClock?: ForegroundClockSample;
  mfaSession?: string;
}

export type Endpoint = CoreEndpoint;

export interface EndpointKey {
  id: string;
  /** Head/tail fragment only. The full secret is never part of this type. */
  display?: string;
  note: string;
  enabled: boolean;
  /** Experimental physical-key policy; writable only by the key owner. */
  force_store_false: StorePolicy;
  created_at: string;
  updated_at: string;
}

export interface UpstreamModel {
  upstream_model_id: string;
  provider: string;
  fetched_at: string;
  status: string;
}

export interface PlatformModel {
  cloudflare_proxy_enabled: boolean;
  cloudflare_proxy_mode: CloudflareProxyMode;
  id: string;
  provider: string;
  model: string;
  full_name: string;
  route_strategy: 'ordered' | 'random';
  silent_retry: boolean;
  /** Experimental logical-model policy. */
  flatten_tool_calls: boolean;
  auto_ignore_unsupported_parameters?: boolean;
  binding_count: number;
  created_at: string;
  updated_at: string;
}

export interface ModelBinding {
  id: string;
  endpoint_key_id: string;
  upstream_model_id: string;
  endpoint_base_url: string;
  /** Optional masked preview of the bound key's secret (head…tail). */
  endpoint_key_display?: string;
  endpoint_key_note: string;
  endpoint_note: string;
  ord: number;
}

export interface CallerKeyMetadata {
  display: string;
  created_at: string;
  updated_at: string;
}

export interface CallerKeySecret {
  secret: string;
}

export interface UserIssue {
  id: string;
  kind: string;
  message: string;
  ref: string;
  created_at: string;
  resolved: boolean;
  resolved_at?: string;
}

export interface IssuePage {
  items: UserIssue[];
  hasMore: boolean;
  nextCursor?: string;
}

/**
 * One metadata-only log row of the session principal's own requests (frozen
 * projection). key_note / endpoint_note are the current notes of the
 * caller's own resources and are empty once a resource is deleted;
 * endpoint_base_url is the durable dispatch-time snapshot. The normalizer
 * whitelists exactly these fields.
 */
export interface UserRequestLog {
  id: string;
  route_kind: string;
  model: string;
  endpoint_key_id: string;
  key_note: string;
  endpoint_note: string;
  endpoint_base_url: string;
  upstream_model_id: string;
  status_code: number;
  duration_ms: number;
  /** Unix seconds. */
  started_at: number;
  /** Unix seconds. */
  completed_at: number;
  uncached_input_tokens: number;
  cache_write_input_tokens: number;
  cache_read_input_tokens: number;
  output_tokens: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  usage_unknown: boolean;
  error_code: string;
  error_source: string;
  error_diag: string;
  attempt_id: string;
}

export interface UserLogFilter {
  model?: string;
  errorCode?: string;
  status?: string;
  fromUnix?: number;
  toUnix?: number;
}

export interface UserLogPage {
  items: UserRequestLog[];
  hasMore: boolean;
}

export interface UserLogOptions {
  models: string[];
}

/** Level-5 steward projection. It intentionally has no platform model/name,
 * note, Discord, or administrator fields. Charity resource fields are empty
 * in the server projection and remain masked by the page as a second guard. */
export interface StewardRequestLog {
  id: string;
  user_id: string;
  route_kind: string;
  endpoint_base_url: string;
  endpoint_key_id: string;
  upstream_model_id: string;
  status_code: number;
  duration_ms: number;
  started_at: number;
  completed_at: number;
  uncached_input_tokens: number;
  cache_write_input_tokens: number;
  cache_read_input_tokens: number;
  output_tokens: number;
  usage_unknown: boolean;
  error_code: string;
  error_source: string;
  error_diag: string;
  attempt_id: string;
}

export interface StewardLogFilter {
  userId?: string;
  endpointBaseURL?: string;
  upstreamModel?: string;
  errorCode?: string;
  status?: string;
  fromUnix?: number;
  toUnix?: number;
}

export interface StewardLogPage {
  items: StewardRequestLog[];
  hasNext: boolean;
}

export const userKeys = {
  all: ['user'] as const,
  session: ['user', 'session'] as const,
  endpoints: ['user', 'endpoints'] as const,
  endpointKeysRoot: ['user', 'endpoint-keys'] as const,
  endpointKeys: (endpointId: string) => ['user', 'endpoint-keys', endpointId] as const,
  keyModelsRoot: ['user', 'key-models'] as const,
  keyModels: (endpointId: string, keyId: string) =>
    ['user', 'key-models', endpointId, keyId] as const,
  models: ['user', 'models'] as const,
  bindingsRoot: ['user', 'bindings'] as const,
  bindings: (modelId: string) => ['user', 'bindings', modelId] as const,
  callerKey: ['user', 'caller-key'] as const,
  issues: ['user', 'issues'] as const,
  issueResolve: (issueId: string) => ['user', 'issues', 'resolve', issueId] as const,
  logs: (page: number, filter: UserLogFilter, pageSize: number) =>
    [
      'user',
      'logs',
      page,
      filter.model ?? '',
      filter.errorCode ?? '',
      filter.status ?? '',
      filter.fromUnix ?? '',
      filter.toUnix ?? '',
      pageSize,
    ] as const,
  logsRoot: ['user', 'logs'] as const,
  logOptions: ['user', 'log-options'] as const,
  stewardLogs: (page: number, filter: StewardLogFilter, pageSize: number) =>
    [
      'user',
      'steward-logs',
      page,
      filter.userId ?? '',
      filter.endpointBaseURL ?? '',
      filter.upstreamModel ?? '',
      filter.errorCode ?? '',
      filter.status ?? '',
      filter.fromUnix ?? '',
      filter.toUnix ?? '',
      pageSize,
    ] as const,
  stewardLogsRoot: ['user', 'steward-logs'] as const,
};

function recordValue(record: UnknownRecord, key: string): unknown {
  return record[key];
}

function strictInteger(value: unknown, minimum: number, maximum: number, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new ApiError('invalid_response', `The server returned an invalid ${field}.`, 200);
  }
  return value as number;
}

function requiredRecord(value: unknown, field: string): UnknownRecord {
  const record = asRecord(value);
  if (!record)
    throw new ApiError('invalid_response', `The server returned an invalid ${field}.`, 200);
  return record;
}

/** Required text fields may be empty (notes are valid empty strings), but the
 * wire value itself must be a bounded, control-free string. Display-only
 * fragments use the separate displayText helper below when cleaning is part
 * of their rendering contract. */
function requiredText(value: unknown, max: number, field: string, allowEmpty = false): string {
  if (
    typeof value !== 'string' ||
    hasControlCharacters(value) ||
    exceedsCodePointLimit(value, max) ||
    (!allowEmpty && !value.trim())
  ) {
    throw new ApiError('invalid_response', `The server returned an invalid ${field}.`, 200);
  }
  return value;
}

function optionalTextStrict(value: unknown, max: number, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredText(value, max, field, true);
}

/** Display-only fragments may be safely cleaned and bounded before rendering. */
function displayText(value: unknown, max: number, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new ApiError('invalid_response', `The server returned an invalid ${field}.`, 200);
  }
  return text(value, max) || undefined;
}

function requiredTimestamp(value: unknown, field: string): string {
  // Alpha.2 wire timestamps are Unix seconds, never ISO strings.  Keeping
  // this boundary numeric prevents an invalid string from becoming a blank
  // datetime-local value that a later edit could accidentally clear.
  if (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 253402300799
  ) {
    const date = new Date(value * 1000);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  throw new ApiError('invalid_response', `The server returned an invalid ${field}.`, 200);
}

function requiredCount(value: unknown, field: string, maximum = Number.MAX_SAFE_INTEGER): number {
  return strictInteger(value, 0, maximum, field);
}

function requiredID(value: unknown, field = 'id'): string {
  const id = opaqueID(value);
  if (!id) throw new ApiError('invalid_response', `The server returned an invalid ${field}.`, 200);
  return id;
}

function connectorType(value: unknown): Endpoint['connector_type'] {
  if (
    value === 'openai-compatible' ||
    value === 'anthropic-compatible' ||
    value === 'ai-sdk-gateway-v3' ||
    value === 'ai-sdk-gateway-v4' ||
    value === 'google-gemini' ||
    value === 'openai-responses' ||
    value === 'openai-decisions' ||
    value === 'cohere-rerank' ||
    value === 'jina-rerank' ||
    value === 'siliconflow-rerank' ||
    value === 'voyage-rerank' ||
    value === 'typesafe-systemone' ||
    value === 'openai-chat-completions'
  )
    return value;
  throw new ApiError('invalid_response', 'The server returned an invalid connector type.', 200);
}

function routeStrategy(value: unknown): PlatformModel['route_strategy'] {
  if (value === 'ordered' || value === 'random') return value;
  throw new ApiError('invalid_response', 'The server returned an invalid route strategy.', 200);
}

function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new ApiError('invalid_response', `The server returned an invalid ${field}.`, 200);
  }
  return value;
}

export type StorePolicy = boolean | 'not_applicable';

function normalizeSession(value: unknown): UserSessionResponse {
  return normalizeCoreUserEnvelope(value);
}

function listPayload(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.slice(0, 1000);
  const record = requiredRecord(value, 'list');
  if (
    !Array.isArray(record.data) ||
    typeof record.has_more !== 'boolean' ||
    !Number.isSafeInteger(record.total) ||
    (record.total as number) < 0
  ) {
    throw new ApiError('invalid_response', 'The server returned an invalid list.', 200);
  }
  return record.data.slice(0, 1000);
}

export function normalizeEndpoint(value: unknown): Endpoint {
  return normalizeCoreEndpoint(value);
}

function safeDisplayFragment(value: unknown, max = 64): string | undefined {
  const candidate = displayText(value, max, 'key display');
  return candidate && (candidate.includes('…') || candidate.includes('...'))
    ? candidate
    : undefined;
}

// Build the masked key preview (head…tail) from persisted first/last fragments.
// Returns undefined when neither fragment is present (e.g. very short secrets
// where both fragments are suppressed to avoid re-covering the whole secret).
function formatFragment(head: string | undefined, tail: string | undefined): string | undefined {
  if (head && tail) return `${head}…${tail}`;
  if (head) return `${head}…`;
  if (tail) return `…${tail}`;
  return undefined;
}

function fragmentFromRecord(record: UnknownRecord): string | undefined {
  const directDisplay = safeDisplayFragment(recordValue(record, 'display'));
  if (directDisplay) return directDisplay;
  const head =
    displayText(recordValue(record, 'display_head'), 8, 'key display head') ??
    displayText(recordValue(record, 'secret_head'), 8, 'key display head');
  const tail =
    displayText(recordValue(record, 'display_tail'), 8, 'key display tail') ??
    displayText(recordValue(record, 'secret_tail'), 8, 'key display tail');
  return formatFragment(head, tail);
}

export function normalizeEndpointKey(value: unknown, connectorTypeValue: string): EndpointKey {
  const record = requiredRecord(value, 'endpoint key');
  const fragment = fragmentFromRecord(record);
  const connector = connectorType(connectorTypeValue);
  const hasStorePolicy = Object.prototype.hasOwnProperty.call(record, 'force_store_false');
  const rawStorePolicy = recordValue(record, 'force_store_false');
  let storePolicyValue: StorePolicy;
  if (supportsChatStoragePolicy(connector)) {
    if (!hasStorePolicy || typeof rawStorePolicy !== 'boolean') {
      throw new ApiError('invalid_response', 'The server returned an invalid store policy.', 200);
    }
    storePolicyValue = rawStorePolicy;
  } else {
    if (hasStorePolicy) {
      throw new ApiError(
        'invalid_response',
        'The server returned an unexpected store policy.',
        200,
      );
    }
    storePolicyValue = 'not_applicable';
  }
  return {
    id: requiredID(recordValue(record, 'id'), 'endpoint key id'),
    ...(fragment ? { display: fragment } : {}),
    note: requiredText(recordValue(record, 'note'), 512, 'endpoint key note', true),
    enabled: requiredBoolean(recordValue(record, 'enabled'), 'endpoint key enabled'),
    force_store_false: storePolicyValue,
    created_at: requiredTimestamp(
      recordValue(record, 'created_at'),
      'endpoint key created timestamp',
    ),
    updated_at: requiredTimestamp(
      recordValue(record, 'updated_at'),
      'endpoint key updated timestamp',
    ),
  };
}

export function normalizeUpstreamModel(value: unknown): UpstreamModel {
  const record = requiredRecord(value, 'upstream model');
  const status = recordValue(record, 'status');
  if (status !== 'ok') {
    throw new ApiError(
      'invalid_response',
      'The server returned an invalid upstream model status.',
      200,
    );
  }
  return {
    upstream_model_id: requiredText(
      recordValue(record, 'upstream_model_id'),
      512,
      'upstream model id',
    ),
    provider: requiredText(
      recordValue(record, 'provider'),
      1 << 20,
      'upstream model provider',
      true,
    ),
    fetched_at: requiredTimestamp(
      recordValue(record, 'fetched_at'),
      'upstream model fetched timestamp',
    ),
    status,
  };
}

export function normalizePlatformModel(value: unknown): PlatformModel {
  const record = requiredRecord(value, 'model');
  return {
    cloudflare_proxy_enabled: requiredBoolean(
      recordValue(record, 'cloudflare_proxy_enabled'),
      'Cloudflare proxy setting',
    ),
    cloudflare_proxy_mode: normalizeCloudflareProxyMode(
      recordValue(record, 'cloudflare_proxy_mode'),
    ),
    id: requiredID(recordValue(record, 'id'), 'model id'),
    provider: requiredText(recordValue(record, 'provider'), 64, 'model provider'),
    model: requiredText(recordValue(record, 'model'), 64, 'model name'),
    full_name: requiredText(recordValue(record, 'full_name'), 160, 'model full name'),
    route_strategy: routeStrategy(recordValue(record, 'route_strategy')),
    silent_retry: requiredBoolean(recordValue(record, 'silent_retry'), 'silent-retry policy'),
    ...(record.auto_ignore_unsupported_parameters === undefined
      ? {}
      : {
          auto_ignore_unsupported_parameters: requiredBoolean(
            record.auto_ignore_unsupported_parameters,
            'optional sampling policy',
          ),
        }),
    flatten_tool_calls: requiredBoolean(
      recordValue(record, 'flatten_tool_calls'),
      'tool-call policy',
    ),
    binding_count: requiredCount(recordValue(record, 'binding_count'), 'binding count'),
    created_at: requiredTimestamp(recordValue(record, 'created_at'), 'model created timestamp'),
    updated_at: requiredTimestamp(recordValue(record, 'updated_at'), 'model updated timestamp'),
  };
}

export function normalizeBinding(value: unknown): ModelBinding {
  const record = requiredRecord(value, 'model binding');
  const keyHead = optionalTextStrict(
    recordValue(record, 'endpoint_key_display_head'),
    8,
    'endpoint key display head',
  );
  const keyTail = optionalTextStrict(
    recordValue(record, 'endpoint_key_display_tail'),
    8,
    'endpoint key display tail',
  );
  const keyDisplay = formatFragment(keyHead, keyTail);
  return {
    id: requiredID(recordValue(record, 'id'), 'binding id'),
    endpoint_key_id: requiredID(recordValue(record, 'endpoint_key_id'), 'endpoint key id'),
    upstream_model_id: requiredText(
      recordValue(record, 'upstream_model_id'),
      256,
      'upstream model id',
    ),
    endpoint_base_url: requiredText(
      recordValue(record, 'endpoint_base_url'),
      2048,
      'endpoint base URL',
    ),
    ...(keyDisplay ? { endpoint_key_display: keyDisplay } : {}),
    endpoint_key_note:
      optionalTextStrict(recordValue(record, 'endpoint_key_note'), 512, 'endpoint key note') ?? '',
    endpoint_note:
      optionalTextStrict(recordValue(record, 'endpoint_note'), 512, 'endpoint note') ?? '',
    ord: strictInteger(recordValue(record, 'ord'), 0, 1_000_000, 'binding order'),
  };
}

/**
 * Normalize a binding list payload. The reorder endpoint returns the same
 * array shape as the list endpoint, so both paths share this normalizer.
 */
export function normalizeBindingList(value: unknown): ModelBinding[] {
  return listPayload(value).map(normalizeBinding);
}

function normalizeCallerKey(value: unknown): CallerKeyMetadata {
  const record = asRecord(value) ?? {};
  return {
    display: fragmentFromRecord(record) ?? '—',
    created_at: dateValue(recordValue(record, 'created_at')),
    updated_at: dateValue(recordValue(record, 'updated_at')),
  };
}

function normalizeUserIssue(value: unknown): UserIssue {
  const record = asRecord(value) ?? {};
  return {
    id: idValue(recordValue(record, 'id')),
    kind: text(recordValue(record, 'kind'), 128, '—'),
    message: text(recordValue(record, 'message'), 1024),
    ref: text(recordValue(record, 'ref'), 256),
    created_at: dateValue(recordValue(record, 'created_at')),
    resolved: booleanValue(recordValue(record, 'resolved')),
    ...(optionalText(recordValue(record, 'resolved_at'), 64)
      ? { resolved_at: dateValue(recordValue(record, 'resolved_at')) }
      : {}),
  };
}

/**
 * Normalize one paginated issue page `{data, has_more}`. The browser never
 * invents issues: an invalid envelope throws so a broken server cannot fake
 * a local issue list.
 */
function normalizeIssuePage(value: unknown, pageSize = 20): IssuePage {
  const result = listResult(value, pageSize);
  if (!result) {
    throw new ApiError('invalid_response', 'The server returned an invalid issue list.', 200);
  }
  const hasMore = result.hasNext;
  const items = result.items.map(normalizeUserIssue);
  const last = items[items.length - 1];
  return {
    items,
    hasMore,
    ...(hasMore && last && last.id !== '—' ? { nextCursor: last.id } : {}),
  };
}

function unixSecondsValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  return 0;
}

function normalizeUserLog(payload: unknown): UserRequestLog {
  const record = asRecord(payload) ?? {};
  const bucket = (key: string): number => {
    const raw = recordValue(record, key);
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
  };
  return {
    id: idValue(recordValue(record, 'id')),
    route_kind: text(recordValue(record, 'route_kind'), 64, '—'),
    model: text(recordValue(record, 'model'), 256, '—'),
    endpoint_key_id: idValue(recordValue(record, 'endpoint_key_id')),
    key_note: text(recordValue(record, 'key_note'), 512),
    endpoint_note: text(recordValue(record, 'endpoint_note'), 512),
    endpoint_base_url: text(recordValue(record, 'endpoint_base_url'), 2048, '—'),
    upstream_model_id: text(recordValue(record, 'upstream_model_id'), 256, '—'),
    status_code: Math.max(0, integerValue(recordValue(record, 'status_code'))),
    duration_ms: Math.max(0, integerValue(recordValue(record, 'duration_ms'))),
    started_at: unixSecondsValue(recordValue(record, 'started_at')),
    completed_at: unixSecondsValue(recordValue(record, 'completed_at')),
    uncached_input_tokens: bucket('uncached_input_tokens'),
    cache_write_input_tokens: bucket('cache_write_input_tokens'),
    cache_read_input_tokens: bucket('cache_read_input_tokens'),
    output_tokens: bucket('output_tokens'),
    prompt_tokens: bucket('prompt_tokens'),
    completion_tokens: bucket('completion_tokens'),
    total_tokens: bucket('total_tokens'),
    usage_unknown: booleanValue(recordValue(record, 'usage_unknown')),
    error_code: text(recordValue(record, 'error_code'), 96),
    error_source: text(recordValue(record, 'error_source'), 32),
    error_diag: text(recordValue(record, 'error_diag'), 4096),
    attempt_id: text(recordValue(record, 'attempt_id'), 128),
  };
}

/**
 * Normalize one paginated log page `{data, has_more}`. Ownership is enforced
 * server-side; the browser only renders what the session principal owns.
 */
function normalizeUserLogPage(value: unknown): UserLogPage {
  const result = listResult(value, Infinity);
  if (!result) {
    throw new ApiError('invalid_response', 'The server returned an invalid log list.', 200);
  }
  return { items: result.items.map(normalizeUserLog), hasMore: result.hasNext };
}

function normalizeStewardLog(payload: unknown): StewardRequestLog {
  const record = asRecord(payload) ?? {};
  const bucket = (key: string): number => {
    const raw = recordValue(record, key);
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
  };
  return {
    id: idValue(recordValue(record, 'id')),
    user_id: idValue(recordValue(record, 'user_id')),
    route_kind: text(recordValue(record, 'route_kind'), 64, '—'),
    endpoint_base_url: text(recordValue(record, 'endpoint_base_url'), 2048),
    endpoint_key_id: idValue(recordValue(record, 'endpoint_key_id')),
    upstream_model_id: text(recordValue(record, 'upstream_model_id'), 256),
    status_code: Math.max(0, integerValue(recordValue(record, 'status_code'))),
    duration_ms: Math.max(0, integerValue(recordValue(record, 'duration_ms'))),
    started_at: unixSecondsValue(recordValue(record, 'started_at')),
    completed_at: unixSecondsValue(recordValue(record, 'completed_at')),
    uncached_input_tokens: bucket('uncached_input_tokens'),
    cache_write_input_tokens: bucket('cache_write_input_tokens'),
    cache_read_input_tokens: bucket('cache_read_input_tokens'),
    output_tokens: bucket('output_tokens'),
    usage_unknown: booleanValue(recordValue(record, 'usage_unknown')),
    error_code: text(recordValue(record, 'error_code'), 96),
    error_source: text(recordValue(record, 'error_source'), 32),
    error_diag: text(recordValue(record, 'error_diag'), 4096),
    attempt_id: text(recordValue(record, 'attempt_id'), 128),
  };
}

function normalizeStewardLogPage(value: unknown): StewardLogPage {
  const result = listResult(value);
  if (!result) {
    throw new ApiError('invalid_response', 'The server returned an invalid steward log list.', 200);
  }
  return {
    items: result.items.map(normalizeStewardLog),
    hasNext: result.hasNext,
  };
}

/** Validate the one-time response without ever normalizing it into a query. */
export function normalizeSecret(value: unknown): CallerKeySecret {
  const record = asRecord(value);
  const rawSecret = record?.secret;
  if (typeof rawSecret !== 'string') {
    throw new ApiError('invalid_response', 'The server returned an invalid caller key.', 200);
  }
  const secret = rawSecret;
  if (
    secret !== secret.trim() ||
    !secret.startsWith('nbk_') ||
    secret.length < 8 ||
    secret.length > 512
  ) {
    throw new ApiError('invalid_response', 'The server returned an invalid caller key.', 200);
  }
  if (hasControlCharacters(secret)) {
    throw new ApiError('invalid_response', 'The server returned an invalid caller key.', 200);
  }
  return { secret };
}

export async function fetchUserSession(
  queryClient: QueryClient,
  signal?: AbortSignal,
): Promise<UserSessionResponse> {
  const previous = queryClient.getQueryData<UserSessionResponse>(userKeys.session);
  let snapshot: ReturnType<typeof captureStationSession> | undefined;
  if (previous) {
    try {
      snapshot = captureStationSession(queryClient, 'steward');
    } catch {
      // A partial bootstrap cache still needs an authoritative read.
    }
  }
  const generation = beginManagementSessionRequest(queryClient, 'steward');
  try {
    const sentMS = performance.now();
    let clock: ForegroundClockSample | undefined;
    let mfaSession: string | undefined;
    const value = normalizeSession(
      await apiFetch<unknown>('/api/session', {
        signal,
        readHeaders(headers) {
          clock = readForegroundClock(headers, sentMS);
          mfaSession = readMfaSession(headers);
        },
      }),
    );
    if (mfaSession) value.mfaSession = mfaSession;
    if (clock) value.foregroundClock = bestForegroundClock(previous?.foregroundClock, clock);
    if (!noteManagementSessionSuccess(queryClient, 'steward', value, generation)) {
      // An older response must not replace the current session projection
      // after a logout/login or same-level account switch.
      throw new CancelledError();
    }
    return value;
  } catch (error) {
    // An MFA challenge pauses this account without replacing its mounted forms.
    if (
      isMfaRequired(error) &&
      previous &&
      snapshot &&
      stationSessionMatches(queryClient, 'steward', snapshot)
    )
      return previous;
    failManagementSessionRequest(queryClient, 'steward', generation, error);
    throw error;
  }
}

export function useUserSession<T = UserSessionResponse>(
  enabled = true,
  select?: (session: UserSessionResponse) => T,
) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: userKeys.session,
    queryFn: ({ signal }) => fetchUserSession(queryClient, signal),
    staleTime: 15_000,
    retry: false,
    enabled,
    select,
  });
}

export function useEndpoints(enabled = true) {
  return useQuery({
    queryKey: userKeys.endpoints,
    queryFn: async () =>
      listPayload(await apiFetch<unknown>('/api/endpoints')).map(normalizeEndpoint),
    enabled,
  });
}

export function useEndpointKeys(
  endpointId: string | undefined,
  enabled = true,
  connectorTypeValue: string | undefined,
) {
  return useQuery({
    queryKey: endpointId
      ? [...userKeys.endpointKeys(endpointId), connectorTypeValue ?? 'connector-unresolved']
      : ['user', 'endpoint-keys', 'none'],
    queryFn: async () => {
      if (!endpointId || !connectorTypeValue) {
        throw new ApiError('invalid_response', 'The endpoint connector type is unavailable.', 200);
      }
      const endpointID = requiredID(endpointId, 'endpoint id');
      return listPayload(
        await apiFetch<unknown>(`/api/endpoints/${encodeURIComponent(endpointID)}/keys`),
      ).map((value) => normalizeEndpointKey(value, connectorTypeValue));
    },
    enabled: enabled && Boolean(endpointId && connectorTypeValue),
  });
}

export function useKeyModels(
  endpointId: string | undefined,
  keyId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey:
      endpointId && keyId
        ? userKeys.keyModels(endpointId, keyId)
        : ['user', 'key-models', 'none', 'none'],
    queryFn: async () => {
      if (!endpointId || !keyId) return [];
      const endpointID = requiredID(endpointId, 'endpoint id');
      const keyID = requiredID(keyId, 'endpoint key id');
      return listPayload(
        await apiFetch<unknown>(
          `/api/endpoints/${encodeURIComponent(endpointID)}/keys/${encodeURIComponent(keyID)}/models`,
        ),
      ).map(normalizeUpstreamModel);
    },
    enabled: enabled && Boolean(endpointId && keyId),
  });
}

export function usePlatformModels(enabled = true) {
  return useQuery({
    queryKey: userKeys.models,
    queryFn: async () =>
      listPayload(await apiFetch<unknown>('/api/models')).map(normalizePlatformModel),
    enabled,
  });
}

export function useModelBindings(modelId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: modelId ? userKeys.bindings(modelId) : ['user', 'bindings', 'none'],
    queryFn: async () => {
      if (!modelId) return [];
      const modelID = requiredID(modelId, 'model id');
      return normalizeBindingList(
        await apiFetch<unknown>(`/api/models/${encodeURIComponent(modelID)}/bindings`),
      );
    },
    enabled: enabled && Boolean(modelId),
  });
}

export interface UpdateModelInput {
  cloudflare_proxy_enabled?: boolean;
  modelId: string;
  provider?: string;
  model?: string;
  route_strategy?: 'ordered' | 'random';
  silent_retry?: boolean;
  /** Experimental logical-model policy; the server validates connector support. */
  flatten_tool_calls?: boolean;
  auto_ignore_unsupported_parameters?: boolean;
}

/**
 * Patch one of the caller's platform models. Only supplied fields change;
 * changing provider/model recomputes full_name server-side and a colliding
 * name comes back as conflict. The response is normalized so callers can
 * read the authoritative updated row.
 */
export function useUpdateModel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ modelId, ...patch }: UpdateModelInput) => {
      const modelID = requiredID(modelId, 'model id');
      const payload = await stationSessionWrite(queryClient, 'steward', () =>
        apiFetch<unknown>(`/api/models/${encodeURIComponent(modelID)}`, {
          method: 'PATCH',
          json: patch,
        }),
      );
      if (!asRecord(payload)) {
        throw new ApiError('invalid_response', 'The server returned an invalid model.', 200);
      }
      return normalizePlatformModel(payload);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: userKeys.models });
    },
  });
}

export interface UpdateBindingInput {
  modelId: string;
  bindingId: string;
  ord?: number;
  upstream_model_id?: string;
}

/**
 * Patch one existing binding. Only ord/upstream_model_id are mutable through
 * this path (the bound endpoint key never changes); the server validates the
 * resulting upstream id against the key's fetched cache and returns the
 * enriched binding row.
 */
export function useUpdateBinding() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ modelId, bindingId, ...patch }: UpdateBindingInput) => {
      const modelID = requiredID(modelId, 'model id');
      const bindingID = requiredID(bindingId, 'binding id');
      if (patch.ord !== undefined) strictInteger(patch.ord, 0, 1_000_000, 'binding order');
      const payload = await stationSessionWrite(queryClient, 'steward', () =>
        apiFetch<unknown>(
          `/api/models/${encodeURIComponent(modelID)}/bindings/${encodeURIComponent(bindingID)}`,
          { method: 'PATCH', json: patch },
        ),
      );
      if (!asRecord(payload)) {
        throw new ApiError('invalid_response', 'The server returned an invalid binding.', 200);
      }
      return normalizeBinding(payload);
    },
    onSuccess: (_updated, variables) => {
      // The ordered list view is authoritative; models refresh updated_at.
      void queryClient.invalidateQueries({ queryKey: userKeys.bindings(variables.modelId) });
      void queryClient.invalidateQueries({ queryKey: userKeys.models });
    },
  });
}

/**
 * Fetched upstream-model options for one existing binding. A binding row
 * carries its key id and the endpoint base_url but not the endpoint id, so
 * the owning endpoint is resolved by matching base_url candidates and then
 * key membership (key ids are globally unique). Both lists are server-capped,
 * keeping the sequential probe bounded. When no enabled owner resolves — for
 * example the endpoint or key was disabled after the binding was created —
 * the query yields an empty option list instead of a fabricated one.
 */
export function useBindingUpstreamModels(
  binding: Pick<ModelBinding, 'endpoint_key_id' | 'endpoint_base_url'> | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: binding
      ? [...userKeys.keyModelsRoot, 'binding', binding.endpoint_key_id]
      : [...userKeys.keyModelsRoot, 'binding', 'none'],
    queryFn: async () => {
      if (!binding) return [];
      const endpoints = listPayload(await apiFetch<unknown>('/api/endpoints')).map(
        normalizeEndpoint,
      );
      const candidates = endpoints.filter(
        (endpoint) => endpoint.enabled && endpoint.base_url === binding.endpoint_base_url,
      );
      for (const endpoint of candidates) {
        const endpointID = requiredID(endpoint.id, 'endpoint id');
        const keys = listPayload(
          await apiFetch<unknown>(`/api/endpoints/${encodeURIComponent(endpointID)}/keys`),
        ).map((value) => normalizeEndpointKey(value, endpoint.connector_type));
        if (!keys.some((key) => key.id === binding.endpoint_key_id)) continue;
        return listPayload(
          await apiFetch<unknown>(
            `/api/endpoints/${encodeURIComponent(endpointID)}/keys/${encodeURIComponent(binding.endpoint_key_id)}/models`,
          ),
        ).map(normalizeUpstreamModel);
      }
      return [];
    },
    enabled: enabled && Boolean(binding),
    staleTime: 15_000,
  });
}

export function useCallerKey(enabled = true) {
  const accountId = useUserSession(false).data?.user.id;
  return useQuery({
    queryKey: [...userKeys.callerKey, accountId],
    queryFn: async ({ signal }) => {
      if (!accountId) throw new Error('The account is unavailable.');
      return normalizeCallerKey(
        await apiFetch<unknown>('/api/caller-key', {
          headers: { 'X-Expected-User-ID': accountId },
          signal,
        }),
      );
    },
    enabled: enabled && Boolean(accountId),
    retry: false,
    staleTime: 5_000,
  });
}

/**
 * The user issue center page. resolved is a tri-state: undefined shows every
 * issue, true only acknowledged ones, false only open ones. Pagination is
 * server-side offset paging (page + page_size) inside a `{data, has_more}`
 * envelope, so any page can be sought directly.
 */
export function useUserIssues(page: number, resolved?: boolean, pageSize = 20, enabled = true) {
  const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (resolved !== undefined) query.set('resolved', resolved ? 'true' : 'false');
  const filterKey = resolved === undefined ? 'all' : String(resolved);
  return useQuery({
    queryKey: [...userKeys.issues, filterKey, page, pageSize],
    queryFn: async () =>
      normalizeIssuePage(await apiFetch<unknown>(`/api/issues?${query}`), pageSize),
    enabled,
  });
}

/** Acknowledge one issue; the server treats repeats as a success. */
export function useResolveUserIssue() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (issueId: string) => {
      const issueID = requiredID(issueId, 'issue id');
      return stationSessionWrite(queryClient, 'steward', () =>
        apiFetch<void>(`/api/issues/${encodeURIComponent(issueID)}/resolve`, { method: 'POST' }),
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: userKeys.issues });
    },
  });
}

/**
 * Server-paginated list of the session principal's own request logs. The
 * frozen filter set is exact equality on the server; only non-empty single
 * values are sent, and there is no user-side export.
 */
export function useUserLogs(
  page: number,
  filter: UserLogFilter = {},
  pageSize = 20,
  enabled = true,
) {
  const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (filter.model) params.set('model', filter.model);
  if (filter.errorCode) params.set('error_code', filter.errorCode);
  if (filter.status) params.set('status', filter.status);
  if (filter.fromUnix !== undefined) params.set('from', String(filter.fromUnix));
  if (filter.toUnix !== undefined) params.set('to', String(filter.toUnix));
  return useQuery({
    queryKey: userKeys.logs(page, filter, pageSize),
    queryFn: async () => normalizeUserLogPage(await apiFetch<unknown>(`/api/logs?${params}`)),
    enabled,
  });
}

/** Server-paginated level-5 projection. This is the only request made by the
 * steward log view; it has no options or export endpoint. */
export function useStewardLogs(
  page: number,
  filter: StewardLogFilter = {},
  pageSize = 20,
  enabled = true,
) {
  const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (filter.userId) params.set('user_id', filter.userId);
  if (filter.endpointBaseURL) params.set('endpoint_base_url', filter.endpointBaseURL);
  if (filter.upstreamModel) params.set('upstream_model', filter.upstreamModel);
  if (filter.errorCode) params.set('error_code', filter.errorCode);
  if (filter.status) params.set('status', filter.status);
  if (filter.fromUnix !== undefined) params.set('from', String(filter.fromUnix));
  if (filter.toUnix !== undefined) params.set('to', String(filter.toUnix));
  return useQuery({
    queryKey: userKeys.stewardLogs(page, filter, pageSize),
    queryFn: async () =>
      normalizeStewardLogPage(await apiFetch<unknown>(`/api/steward/logs?${params}`)),
    enabled,
  });
}

/**
 * Bounded candidate list of the caller's own platform model names for the
 * model filter dropdown. The server never substring-searches logs; any
 * narrowing happens locally against this capped list.
 */
export function useUserLogOptions(enabled = true) {
  return useQuery({
    queryKey: userKeys.logOptions,
    queryFn: async (): Promise<UserLogOptions> => {
      const record = asRecord(await apiFetch<unknown>('/api/logs/options'));
      if (!record) {
        throw new ApiError('invalid_response', 'The server returned an invalid option list.', 200);
      }
      const models = asArray(record.models)
        .map((value) => text(value, 256))
        .filter((value) => value.length > 0);
      return { models };
    },
    enabled,
    staleTime: 30_000,
  });
}
