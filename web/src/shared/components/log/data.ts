import {
  OPTIONAL_SAMPLING_PARAMETERS,
  type OptionalSamplingParameter,
} from '@shared/requestParameters';
import { validManagementSearch, exceedsSearchLimit } from '@shared/utils/textLimits';
import {
  validDiscordID as validLogDiscordID,
  validUserID as validLogResourceID,
} from '@shared/utils/identifiers';
import { MODEL_TYPES, type ModelType } from '@shared/modelTypes';
import { NATIVE_SERVICES, type NativeService } from '@shared/nativeServices';
import { normalizeRouteDecision, type RouteDecision } from './routeDecision';
import {
  normalizeAttemptHealthImpact,
  normalizeFailureDisablement,
  normalizeFailureSummary,
  type AttemptHealthImpact,
  type FailureDisablement,
  type FailureGroup,
} from './managementFailures';
import {
  normalizeFailure,
  normalizeDelivery,
  type FailureDiagnostics,
  type DeliveryDiagnostics,
} from '@shared/observability/failure';
import { decoded, queryPath } from '@shared/operations/api';
import { logOriginFields, normalizeLogOrigin, type LogOrigin } from '@shared/operations/logOrigin';
import {
  MODEL_CALL_ROUTES,
  isCharityRoute,
  type ModelCallRoute,
} from '@shared/operations/requestKind';
import {
  amount,
  boolean,
  decimal,
  invalidResponse,
  nullableDecimalID,
  nullableInteger,
  nullableString,
  nullableUnixSecond,
  oneOf,
  opaqueID,
  page,
  record,
  string,
  unixSecond,
  type CursorPage,
  type WireRecord,
} from '@shared/operations/wire';
import { useQuery } from '@tanstack/react-query';

export type LogRole = 'user' | 'admin' | 'steward';
export type LogRouteKind = ModelCallRoute | 'model_discovery';
export type LogResultClass = 'success' | 'failed' | 'cancelled';

export const USAGE_FALLBACKS = [
  'missing_details',
  'invalid_details',
  'incomplete_details',
  'unknown_modality',
  'cache_details_missing',
  'total_mismatch',
  'reasoning_details_missing',
  'missing_price',
] as const;
export type UsageFallback = (typeof USAGE_FALLBACKS)[number];
export type ModalityCounts = Record<'text' | 'image' | 'audio' | 'video', string>;
export interface LogUsage {
  search_units?: string;
  modalities?: {
    input?: Record<'uncached_input' | 'cache_write_input' | 'cache_read_input', ModalityCounts>;
    output?: ModalityCounts;
    input_fallback?: UsageFallback;
    output_fallback?: UsageFallback;
  };
  pricing?: {
    mode: 'per_token' | 'per_request' | 'per_search_unit';
    input_mode?: 'aggregate' | 'modality';
    output_mode?: 'aggregate' | 'modality';
    input_fallback?: UsageFallback;
    output_fallback?: UsageFallback;
  };
  uncached_input_tokens: string;
  cache_write_input_tokens: string;
  cache_read_input_tokens: string;
  output_tokens: string;
  total_tokens: string;
  usage_unknown: boolean;
  charge: string;
}

export interface CallerIdentity {
  discord_nickname: string | null;
  discord_id: string | null;
}

export const AUTOMATIC_ACTIONS = [
  'short_content_deduction',
  'short_content_ban',
  'short_content_suspension',
  'rpm_ban',
  'client_rule_ban',
  'context_penalty',
] as const;
export type AutomaticAction = (typeof AUTOMATIC_ACTIONS)[number];

export interface IgnoredParameters {
  count: number;
  names: OptionalSamplingParameter[];
}

function ignoredParameters(value: unknown): IgnoredParameters | null {
  if (value == null) return null;
  const info = record(value, ['count', 'names'], 'ignored parameter summary');
  if (
    !Array.isArray(info.names) ||
    info.names.length > OPTIONAL_SAMPLING_PARAMETERS.length ||
    info.names.length !== info.count
  )
    return invalidResponse('ignored parameter count');
  const names = info.names.map((item) =>
    oneOf(item, OPTIONAL_SAMPLING_PARAMETERS, 'ignored parameter'),
  );
  if (new Set(names).size !== names.length) return invalidResponse('duplicate ignored parameter');
  return { count: names.length, names };
}

interface LogRowCommon {
  auto_ignore_unsupported_parameters?: boolean | null;
  ignored_parameters?: IgnoredParameters | null;
  rejection_detail?: RejectionDetail | null;
  suggest_model_change?: boolean;
  requested_streaming?: boolean | null;
  automatic_actions?: AutomaticAction[] | null;
  phase: 'handler' | 'pre_handler';
  rejection_stage: 'authorization' | 'flow' | 'preflight' | null;
  rejection_reason: string | null;
  request_method: 'GET' | 'POST' | null;
  request_path:
    | '/v1/models'
    | '/v1/chat/completions'
    | '/v1/embeddings'
    | '/v1/images/generations'
    | '/v1/decisions'
    | '/v1/responses'
    | '/v1/responses/compact'
    | '/v1/responses/input_tokens'
    | '/v1/completions'
    | '/v1/images/edits'
    | '/v1/images/variations'
    | '/v1/audio/speech'
    | '/v1/audio/transcriptions'
    | '/v1/audio/translations'
    | '/v1/moderations'
    | '/v1/rerank'
    | '/v1/systemone'
    | null;
  id: string;
  route_kind: LogRouteKind;
  caller_result_class: LogResultClass | null;
  caller_status: number | null;
  caller_error_code: string | null;
  started_at: number;
  completed_at: number | null;
  usage: LogUsage;
}

export interface UserSelfLogRow extends LogRowCommon {
  role: 'user';
  kind: 'self';
  route_kind: Extract<ModelCallRoute, `openai_${string}`> | 'model_discovery';
  model: string;
  attempt_count: string;
}

export interface UserCharityLogRow extends LogRowCommon {
  role: 'user';
  kind: 'charity';
  route_kind: Extract<ModelCallRoute, `charity_${string}`>;
  model: string;
}

export type UserLogRow = UserSelfLogRow | UserCharityLogRow;

export interface RejectionDetail {
  parameter_source?: 'client' | 'personal_setting' | 'charity_setting';
  suggestion?: string | null;
  field: string;
  reason: string;
}

export interface AdminLogRow extends LogRowCommon, LogOrigin {
  charity_model?: string | null;
  charity_model_id?: string | null;
  role: 'admin';
  usage_total_mismatch: boolean;
  user_id: string | null;
  caller_identity: CallerIdentity | null;
  attempt_count: string;
}

export interface StewardLogRow extends LogRowCommon, LogOrigin {
  charity_model?: string | null;
  charity_model_id?: string | null;
  role: 'steward';
  usage_total_mismatch: boolean;
  user_id: string | null;
  caller_identity: CallerIdentity | null;
  attempt_count: string;
}

export type RoleLogRow = UserLogRow | AdminLogRow | StewardLogRow;

interface LogAttemptCommon {
  ignored_parameters?: IgnoredParameters | null;
  error_diagnostics?: FailureDiagnostics | null;
  attempt_seq: string;
  result_kind: 'response' | 'synthetic';
  endpoint_key_id: string | null;
  endpoint_base_url: string;
  connector_type:
    | 'openai-compatible'
    | 'anthropic-compatible'
    | 'ai-sdk-gateway-v3'
    | 'ai-sdk-gateway-v4'
    | 'google-gemini'
    | 'openai-responses'
    | 'openai-decisions'
    | 'cohere-rerank'
    | 'jina-rerank'
    | 'siliconflow-rerank'
    | 'voyage-rerank'
    | 'typesafe-systemone'
    | 'openai-chat-completions';
  upstream_model_id: string;
  status_code: number | null;
  upstream_code: string | null;
  diag: string | null;
  usage: LogUsage;
  started_at: number;
  completed_at: number;
}

export interface UserLogAttempt extends LogAttemptCommon {
  role: 'user';
  endpoint_note: string;
  key_note: string;
}

interface ManagementLogAttempt extends LogAttemptCommon {
  failure_disablement?: FailureDisablement;
  health_impact?: AttemptHealthImpact;
  native_service?: NativeService;
  donation_id?: string | null;
  donation_key_id?: string | null;
  usage_total_mismatch: boolean;
}
export interface AdminLogAttempt extends ManagementLogAttempt {
  role: 'admin';
}
export interface StewardLogAttempt extends ManagementLogAttempt {
  role: 'steward';
}
export type RoleLogAttempt = UserLogAttempt | AdminLogAttempt | StewardLogAttempt;

export type UserLogDetail = { delivery?: DeliveryDiagnostics | null } & (
  | { kind: 'self'; request: UserSelfLogRow; attempts: CursorPage<UserLogAttempt> }
  | { kind: 'charity'; request: UserCharityLogRow; caller_safe_result: { class: LogResultClass } }
);
export interface AdminLogDetail {
  failure_summary?: FailureGroup[];
  route_decision?: RouteDecision;
  delivery?: DeliveryDiagnostics | null;
  request: AdminLogRow;
  attempts: CursorPage<AdminLogAttempt>;
}
export interface StewardLogDetail {
  failure_summary?: FailureGroup[];
  route_decision?: RouteDecision;
  delivery?: DeliveryDiagnostics | null;
  request: StewardLogRow;
  attempts: CursorPage<StewardLogAttempt>;
}
export type RoleLogDetail = UserLogDetail | AdminLogDetail | StewardLogDetail;

export const LOG_OPERATIONS = [...MODEL_TYPES, 'model_discovery'] as const;
export type LogOperation = ModelType | 'model_discovery';
export function isLogOperation(value: unknown): value is LogOperation {
  return LOG_OPERATIONS.some((operation) => operation === value);
}

export interface LogFiltersValue {
  operation?: LogOperation;
  error_category?: string;
  error_phase?: string;
  outcome?: LogResultClass | 'before_dispatch' | 'actual_backoff';
  phase?: 'handler' | 'pre_handler';
  model?: string;
  user_id?: string;
  discord_id?: string;
  endpoint_key_id?: string;
  endpoint_base_url?: string;
  upstream_model?: string;
  charity_model?: string;
  error_code?: string;
  status?: string;
  from?: number;
  to?: number;
  usage_total_mismatch?: boolean;
}

const ROUTE_KINDS = [...MODEL_CALL_ROUTES, 'model_discovery'] as const;
const RESULT_CLASSES = ['success', 'failed', 'cancelled'] as const;
const REQUIRED_ROW_FIELDS = [
  'phase',
  'rejection_stage',
  'rejection_reason',
  'request_method',
  'request_path',
  'id',
  'route_kind',
  'caller_result_class',
  'caller_status',
  'caller_error_code',
  'started_at',
  'completed_at',
  'usage',
] as const;
const COMMON_ROW_FIELDS = [
  ...REQUIRED_ROW_FIELDS,
  'requested_streaming',
  'automatic_actions',
  'auto_ignore_unsupported_parameters',
  'ignored_parameters',
  'rejection_detail',
  'suggest_model_change',
] as const;
const ATTEMPT_FIELDS = [
  'attempt_seq',
  'result_kind',
  'endpoint_key_id',
  'endpoint_base_url',
  'connector_type',
  'upstream_model_id',
  'status_code',
  'upstream_code',
  'diag',
  'usage',
  'started_at',
  'completed_at',
] as const;
const REQUIRED_MANAGEMENT_ATTEMPT_FIELDS = [...ATTEMPT_FIELDS, 'usage_total_mismatch'] as const;
const MANAGEMENT_ATTEMPT_FIELDS = [
  ...REQUIRED_MANAGEMENT_ATTEMPT_FIELDS,
  'ignored_parameters',
  'donation_id',
  'donation_key_id',
  'error_diagnostics',
  'failure_disablement',
  'health_impact',
  'native_service',
] as const;

export function normalizeLogUsage(value: unknown): LogUsage {
  const root = record(
    value,
    [
      'uncached_input_tokens',
      'cache_write_input_tokens',
      'cache_read_input_tokens',
      'output_tokens',
      'total_tokens',
      'usage_unknown',
      'charge',
      'search_units',
      'modalities',
      'pricing',
    ],
    'log usage',
    [
      'uncached_input_tokens',
      'cache_write_input_tokens',
      'cache_read_input_tokens',
      'output_tokens',
      'total_tokens',
      'usage_unknown',
      'charge',
    ],
  );
  const result: LogUsage = {
    uncached_input_tokens: decimal(root.uncached_input_tokens, 'uncached input tokens'),
    cache_write_input_tokens: decimal(root.cache_write_input_tokens, 'cache-write input tokens'),
    cache_read_input_tokens: decimal(root.cache_read_input_tokens, 'cache-read input tokens'),
    output_tokens: decimal(root.output_tokens, 'output tokens'),
    total_tokens: decimal(root.total_tokens, 'total tokens'),
    usage_unknown: boolean(root.usage_unknown, 'usage unknown marker'),
    charge: amount(root.charge, 'log charge', false),
  };
  if (root.search_units != null) {
    const units = string(root.search_units, 'search units');
    if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(units)) invalidResponse('search units');
    result.search_units = units;
  }
  const counts = (raw: unknown): ModalityCounts => {
    const v = record(raw, ['text', 'image', 'audio', 'video'], 'modality counts');
    return {
      text: decimal(v.text, 'text tokens'),
      image: decimal(v.image, 'image tokens'),
      audio: decimal(v.audio, 'audio tokens'),
      video: decimal(v.video, 'video tokens'),
    };
  };
  if (root.modalities != null) {
    const v = record(
      root.modalities,
      ['input', 'output', 'input_fallback', 'output_fallback'],
      'usage modalities',
      [],
    );
    const m: NonNullable<LogUsage['modalities']> = {};
    if (v.input != null) {
      const input = record(
        v.input,
        ['uncached_input', 'cache_write_input', 'cache_read_input'],
        'input modalities',
      );
      m.input = {
        uncached_input: counts(input.uncached_input),
        cache_write_input: counts(input.cache_write_input),
        cache_read_input: counts(input.cache_read_input),
      };
    }
    if (v.output != null) m.output = counts(v.output);
    for (const side of ['input_fallback', 'output_fallback'] as const)
      if (v[side] != null) m[side] = oneOf(v[side], USAGE_FALLBACKS, 'usage fallback');
    result.modalities = m;
  }
  if (root.pricing != null) {
    const v = record(
      root.pricing,
      ['mode', 'input_mode', 'output_mode', 'input_fallback', 'output_fallback'],
      'usage pricing',
      ['mode'],
    );
    const p: NonNullable<LogUsage['pricing']> = {
      mode: oneOf(
        v.mode,
        ['per_token', 'per_request', 'per_search_unit'] as const,
        'usage pricing mode',
      ),
    };
    for (const side of ['input_mode', 'output_mode'] as const)
      if (v[side] != null)
        p[side] = oneOf(v[side], ['aggregate', 'modality'] as const, 'pricing side');
    for (const side of ['input_fallback', 'output_fallback'] as const)
      if (v[side] != null) p[side] = oneOf(v[side], USAGE_FALLBACKS, 'pricing fallback');
    result.pricing = p;
  }
  const sum =
    BigInt(result.uncached_input_tokens) +
    BigInt(result.cache_write_input_tokens) +
    BigInt(result.cache_read_input_tokens) +
    BigInt(result.output_tokens);
  if (sum !== BigInt(result.total_tokens)) invalidResponse('log token total');
  return result;
}

function rejection(root: WireRecord) {
  const phase = oneOf(root.phase, ['handler', 'pre_handler'] as const, 'request phase');
  if (phase === 'handler') {
    if (
      ['rejection_stage', 'rejection_reason', 'request_method', 'request_path'].some(
        (k) => root[k] !== null,
      )
    )
      invalidResponse('handler rejection');
    return {
      phase,
      rejection_stage: null,
      rejection_reason: null,
      request_method: null,
      request_path: null,
    };
  }
  const stage = oneOf(
    root.rejection_stage,
    ['authorization', 'flow', 'preflight'] as const,
    'rejection stage',
  );
  const reason = oneOf(
    root.rejection_reason,
    [
      'unauthorized',
      'forbidden',
      'charity_suspended',
      'feature_disabled',
      'maintenance',
      'invalid_request',
      'not_found',
      'unbound_model',
      'insufficient_credits',
      'user_rpm',
      'global_rpm',
      'shared_rpm',
      'concurrency',
      'content_too_short',
      'payload_too_large',
      'resource_limit_exceeded',
      'service_unavailable',
    ] as const,
    'rejection reason',
  );
  const method = oneOf(root.request_method, ['GET', 'POST'] as const, 'request method');
  const path = oneOf(
    root.request_path,
    [
      '/v1/models',
      '/v1/chat/completions',
      '/v1/embeddings',
      '/v1/images/generations',
      '/v1/decisions',
      '/v1/responses',
      '/v1/responses/compact',
      '/v1/responses/input_tokens',
      '/v1/completions',
      '/v1/images/edits',
      '/v1/images/variations',
      '/v1/audio/speech',
      '/v1/audio/transcriptions',
      '/v1/audio/translations',
      '/v1/moderations',
      '/v1/rerank',
      '/v1/systemone',
    ] as const,
    'request path',
  );
  if ((method === 'GET') !== (path === '/v1/models') || root.caller_result_class !== 'failed')
    invalidResponse('rejected request');
  const usage = normalizeLogUsage(root.usage);
  if (
    usage.charge !== '0' ||
    usage.total_tokens !== '0' ||
    usage.usage_unknown ||
    ('attempt_count' in root && root.attempt_count !== '0')
  )
    invalidResponse('rejected request usage');
  return {
    phase,
    rejection_stage: stage,
    rejection_reason: reason,
    request_method: method,
    request_path: path,
  };
}

function commonRow(root: WireRecord, redactedDisplay = false): LogRowCommon {
  const resultClass =
    root.caller_result_class === null
      ? null
      : oneOf(root.caller_result_class, RESULT_CLASSES, 'caller result class');
  const callerStatus = nullableInteger(root.caller_status, 'caller status', 100, 599);
  const callerErrorCode = nullableString(root.caller_error_code, 'caller error code', {
    min: 1,
    ascii: true,
  });
  const codeForValidation = redactedDisplay
    ? callerErrorCode?.replaceAll('[redacted]', 'redacted')
    : callerErrorCode;
  if (codeForValidation != null && !/^[a-z0-9_]+$/.test(codeForValidation))
    invalidResponse('caller error code');
  const startedAt = unixSecond(root.started_at, 'log start time');
  const completedAt = nullableUnixSecond(root.completed_at, 'log completion time');
  if (completedAt !== null && completedAt < startedAt) invalidResponse('log completion time');
  if (resultClass === null) {
    if (callerStatus !== null || callerErrorCode !== null || completedAt !== null)
      invalidResponse('nonterminal log result');
  } else if (resultClass === 'success') {
    if (
      completedAt === null ||
      callerStatus === null ||
      callerStatus < 200 ||
      callerStatus > 399 ||
      callerErrorCode !== null
    )
      invalidResponse('successful log result');
  } else if (resultClass === 'failed') {
    if (
      completedAt === null ||
      callerStatus === null ||
      callerStatus < 400 ||
      callerErrorCode === null
    )
      invalidResponse('failed log result');
  } else if (completedAt === null || callerStatus !== null || callerErrorCode !== null) {
    invalidResponse('cancelled log result');
  }
  return {
    ...rejection(root),
    rejection_detail: rejectionDetail(root),
    ...(root.suggest_model_change === true ? { suggest_model_change: true } : {}),
    requested_streaming:
      root.requested_streaming == null
        ? null
        : boolean(root.requested_streaming, 'requested streaming'),
    automatic_actions: normalizeAutomaticActions(root.automatic_actions),
    auto_ignore_unsupported_parameters:
      root.auto_ignore_unsupported_parameters == null
        ? null
        : boolean(root.auto_ignore_unsupported_parameters, 'automatic sampling policy'),
    ignored_parameters: ignoredParameters(root.ignored_parameters),
    id: opaqueID(root.id, 'req_', 'request log id'),
    route_kind: oneOf(root.route_kind, ROUTE_KINDS, 'log route kind'),
    caller_result_class: resultClass,
    caller_status: callerStatus,
    caller_error_code: callerErrorCode,
    started_at: startedAt,
    completed_at: completedAt,
    usage: normalizeLogUsage(root.usage),
  };
}

export function normalizeUserLogRow(value: unknown): UserLogRow {
  const probe = record(value, [...COMMON_ROW_FIELDS, 'model', 'attempt_count'], 'user log row', [
    ...REQUIRED_ROW_FIELDS,
    'model',
  ]);
  const common = commonRow(probe, true);
  const model = string(probe.model, 'logical model');
  if (isCharityRoute(common.route_kind)) {
    if (Object.prototype.hasOwnProperty.call(probe, 'attempt_count'))
      invalidResponse('charity log row');
    return {
      ...common,
      role: 'user',
      kind: 'charity',
      route_kind: common.route_kind,
      model,
    };
  }
  if (!Object.prototype.hasOwnProperty.call(probe, 'attempt_count'))
    invalidResponse('self log row');
  return {
    ...common,
    role: 'user',
    kind: 'self',
    route_kind: common.route_kind,
    model,
    attempt_count: decimal(probe.attempt_count, 'attempt count'),
  };
}

export function normalizeAdminLogRow(value: unknown): AdminLogRow {
  const root = record(
    value,
    [
      ...COMMON_ROW_FIELDS,
      ...logOriginFields,
      'user_id',
      'caller_identity',
      'attempt_count',
      'charity_model',
      'charity_model_id',
      'usage_total_mismatch',
    ],
    'administrator log row',
    [...REQUIRED_ROW_FIELDS, 'user_id', 'caller_identity', 'attempt_count', 'usage_total_mismatch'],
  );
  const common = commonRow(root);
  const callerIdentity = normalizeCallerIdentity(root.caller_identity);
  if (!isCharityRoute(common.route_kind) && callerIdentity !== null) {
    invalidResponse('administrator caller identity');
  }
  return {
    ...common,
    role: 'admin',
    ...normalizeLogOrigin(root),
    usage_total_mismatch: boolean(root.usage_total_mismatch, 'usage total mismatch marker'),
    user_id: nullableDecimalID(root.user_id, 'log user id'),
    caller_identity: callerIdentity,
    charity_model: managementCharityModel(root, common.route_kind),
    charity_model_id: managementCharityModelID(root, common.route_kind),
    attempt_count: decimal(root.attempt_count, 'attempt count'),
  };
}

function rejectionDetail(root: WireRecord): RejectionDetail | null {
  if (root.rejection_detail === undefined || root.rejection_detail === null) return null;
  const detail = record(
    root.rejection_detail,
    ['field', 'reason', 'suggestion', 'parameter_source'],
    'rejection detail',
    ['field', 'reason'],
  );
  return {
    ...(detail.parameter_source == null
      ? {}
      : {
          parameter_source: oneOf(
            detail.parameter_source,
            ['client', 'personal_setting', 'charity_setting'] as const,
            'parameter source',
          ),
        }),
    field: string(detail.field, 'rejection field', { min: 1 }),
    reason: string(detail.reason, 'rejection description', { min: 1 }),
    suggestion: nullableString(detail.suggestion ?? null, 'rejection suggestion', { min: 1 }),
  };
}

function managementCharityModel(root: WireRecord, route: LogRouteKind): string | null {
  const model = nullableString(root.charity_model ?? null, 'requested charity model', { min: 1 });
  if (!isCharityRoute(route) && model !== null) invalidResponse('non-charity model projection');
  return model;
}

function managementCharityModelID(root: WireRecord, route: LogRouteKind): string | null {
  const id = nullableDecimalID(root.charity_model_id ?? null, 'charity model id');
  if (!isCharityRoute(route) && id !== null) invalidResponse('non-charity model identity');
  return id;
}

function normalizeCallerIdentity(value: unknown): CallerIdentity | null {
  if (value === null) return null;
  const root = record(value, ['discord_nickname', 'discord_id'], 'caller identity');
  return {
    discord_nickname: nullableString(root.discord_nickname, 'caller Discord nickname', { min: 1 }),
    discord_id: nullableString(root.discord_id, 'caller Discord ID', { min: 1 }),
  };
}

export function normalizeStewardLogRow(value: unknown): StewardLogRow {
  const root = record(
    value,
    [
      ...COMMON_ROW_FIELDS,
      ...logOriginFields,
      'user_id',
      'caller_identity',
      'attempt_count',
      'charity_model',
      'charity_model_id',
      'usage_total_mismatch',
    ],
    'steward log row',
    [...REQUIRED_ROW_FIELDS, 'user_id', 'caller_identity', 'attempt_count', 'usage_total_mismatch'],
  );
  const common = commonRow(root);
  const callerIdentity = normalizeCallerIdentity(root.caller_identity);
  if (!isCharityRoute(common.route_kind) && callerIdentity !== null) {
    invalidResponse('steward caller identity');
  }
  return {
    ...common,
    role: 'steward',
    ...normalizeLogOrigin(root),
    usage_total_mismatch: boolean(root.usage_total_mismatch, 'usage total mismatch marker'),
    user_id: nullableDecimalID(root.user_id, 'log user id'),
    caller_identity: callerIdentity,
    charity_model: managementCharityModel(root, common.route_kind),
    charity_model_id: managementCharityModelID(root, common.route_kind),
    attempt_count: decimal(root.attempt_count, 'attempt count'),
  };
}

function commonAttempt(root: WireRecord, redactedDisplay = false): LogAttemptCommon {
  const endpointBaseURL = string(root.endpoint_base_url, 'endpoint base URL', { min: 1 });
  // Personal log addresses are display text and can contain privacy placeholders.
  if (!redactedDisplay) {
    let parsed: URL;
    try {
      parsed = new URL(endpointBaseURL);
    } catch {
      return invalidResponse('endpoint base URL');
    }
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      invalidResponse('endpoint base URL');
    }
  }
  const resultKind = oneOf(
    root.result_kind,
    ['response', 'synthetic'] as const,
    'attempt result kind',
  );
  const statusCode = nullableInteger(root.status_code, 'upstream status', 100, 599);
  if (resultKind === 'response' && statusCode === null) invalidResponse('response attempt status');
  const startedAt = unixSecond(root.started_at, 'attempt start time');
  const completedAt = unixSecond(root.completed_at, 'attempt completion time');
  if (completedAt < startedAt) invalidResponse('attempt completion time');
  return {
    error_diagnostics: normalizeFailure(root.error_diagnostics, {
      includeProviderReason: !redactedDisplay,
    }),
    ignored_parameters: ignoredParameters(root.ignored_parameters),
    attempt_seq: decimal(root.attempt_seq, 'attempt sequence', { positive: true }),
    result_kind: resultKind,
    endpoint_key_id: nullableDecimalID(root.endpoint_key_id, 'endpoint key id'),
    endpoint_base_url: endpointBaseURL,
    connector_type: oneOf(
      root.connector_type,
      [
        'openai-compatible',
        'anthropic-compatible',
        'ai-sdk-gateway-v3',
        'ai-sdk-gateway-v4',
        'google-gemini',
        'openai-responses',
        'openai-decisions',
        'cohere-rerank',
        'jina-rerank',
        'siliconflow-rerank',
        'voyage-rerank',
        'typesafe-systemone',
        'openai-chat-completions',
      ] as const,
      'connector type',
    ),
    upstream_model_id: string(root.upstream_model_id, 'upstream model id'),
    status_code: statusCode,
    upstream_code: nullableString(root.upstream_code, 'upstream code', { min: 1, ascii: true }),
    diag: nullableString(root.diag, 'safe diagnostic'),
    usage: normalizeLogUsage(root.usage),
    started_at: startedAt,
    completed_at: completedAt,
  };
}

export function normalizeUserLogAttempt(value: unknown): UserLogAttempt {
  const root = record(
    value,
    [...ATTEMPT_FIELDS, 'endpoint_note', 'key_note', 'error_diagnostics', 'ignored_parameters'],
    'user log attempt',
    [...ATTEMPT_FIELDS, 'endpoint_note', 'key_note'],
  );
  return {
    ...commonAttempt(root, true),
    role: 'user',
    endpoint_note: string(root.endpoint_note, 'endpoint note', { multiline: true }),
    key_note: string(root.key_note, 'key note', { multiline: true }),
  };
}

function normalizeManagementLogAttempt(value: unknown, label: string): ManagementLogAttempt {
  const root = record(value, MANAGEMENT_ATTEMPT_FIELDS, label, REQUIRED_MANAGEMENT_ATTEMPT_FIELDS);
  const donation_id = nullableDecimalID(root.donation_id ?? null, 'donation id');
  const donation_key_id = nullableDecimalID(root.donation_key_id ?? null, 'donation key id');
  if (Boolean(donation_id) !== Boolean(donation_key_id)) invalidResponse('donation key identity');
  return {
    ...commonAttempt(root),
    donation_id,
    donation_key_id,
    failure_disablement: normalizeFailureDisablement(root.failure_disablement),
    health_impact: normalizeAttemptHealthImpact(root.health_impact),
    native_service: NATIVE_SERVICES.find((item) => item === root.native_service),
    usage_total_mismatch: boolean(root.usage_total_mismatch, 'usage total mismatch marker'),
  };
}

export function normalizeAdminLogAttempt(value: unknown): AdminLogAttempt {
  return { ...normalizeManagementLogAttempt(value, 'administrator log attempt'), role: 'admin' };
}

export function normalizeStewardLogAttempt(value: unknown): StewardLogAttempt {
  return { ...normalizeManagementLogAttempt(value, 'steward log attempt'), role: 'steward' };
}

export function normalizeUserLogDetail(value: unknown): UserLogDetail {
  const probe = record(
    value,
    ['request', 'attempts', 'caller_safe_result', 'delivery'],
    'user log detail',
    ['request'],
  );
  const request = normalizeUserLogRow(probe.request);
  if (request.kind === 'charity') {
    const root = record(
      value,
      ['request', 'caller_safe_result', 'delivery'],
      'charity log detail',
      ['request', 'caller_safe_result'],
    );
    const safe = record(root.caller_safe_result, ['class'], 'charity caller-safe result');
    return {
      delivery: normalizeDelivery(root.delivery),
      kind: 'charity',
      request,
      caller_safe_result: { class: oneOf(safe.class, RESULT_CLASSES, 'caller-safe class') },
    };
  }
  const root = record(value, ['request', 'attempts', 'delivery'], 'self log detail', [
    'request',
    'attempts',
  ]);
  return {
    delivery: normalizeDelivery(root.delivery),
    kind: 'self',
    request,
    attempts: page(root.attempts, 'self log attempts', normalizeUserLogAttempt),
  };
}

export function normalizeAdminLogDetail(value: unknown): AdminLogDetail {
  const root = record(
    value,
    ['request', 'attempts', 'delivery', 'route_decision', 'failure_summary'],
    'administrator log detail',
    ['request', 'attempts'],
  );
  return {
    route_decision: normalizeRouteDecision(root.route_decision),
    failure_summary: normalizeFailureSummary(root.failure_summary),
    delivery: normalizeDelivery(root.delivery),
    request: normalizeAdminLogRow(root.request),
    attempts: page(root.attempts, 'administrator log attempts', normalizeAdminLogAttempt),
  };
}

export function normalizeStewardLogDetail(value: unknown): StewardLogDetail {
  const root = record(
    value,
    ['request', 'attempts', 'delivery', 'route_decision', 'failure_summary'],
    'steward log detail',
    ['request', 'attempts'],
  );
  return {
    route_decision: normalizeRouteDecision(root.route_decision),
    failure_summary: normalizeFailureSummary(root.failure_summary),
    delivery: normalizeDelivery(root.delivery),
    request: normalizeStewardLogRow(root.request),
    attempts: page(root.attempts, 'steward log attempts', normalizeStewardLogAttempt),
  };
}

function rolePath(role: LogRole): string {
  if (role === 'admin') return '/admin/api/logs';
  if (role === 'steward') return '/api/steward/logs';
  return '/api/logs';
}

function roleDecoder(role: LogRole): (value: unknown) => RoleLogRow {
  if (role === 'admin') return normalizeAdminLogRow;
  if (role === 'steward') return normalizeStewardLogRow;
  return normalizeUserLogRow;
}

function logStationRoot(role: LogRole) {
  if (role === 'admin') return ['admin', 'operations', 'logs'] as const;
  if (role === 'steward') return ['user', 'operations', 'steward', 'logs'] as const;
  return ['user', 'operations', 'logs'] as const;
}

export const roleLogKeys = {
  root: (role: LogRole) => logStationRoot(role),
  list: (role: LogRole, cursor: string | null, limit: number, filter: LogFiltersValue) =>
    [...logStationRoot(role), 'list', cursor, limit, filter] as const,
  detail: (role: LogRole, id: string, cursor: string | null, limit: number) =>
    [...logStationRoot(role), 'detail', id, cursor, limit] as const,
};

export function useRoleLogs(
  role: LogRole,
  cursor: string | null,
  filter: LogFiltersValue,
  limit = 20,
  enabled = true,
) {
  return useQuery({
    queryKey: roleLogKeys.list(role, cursor, limit, filter),
    queryFn: () =>
      decoded(queryPath(rolePath(role), { ...filter, cursor, limit }), (value) =>
        page(value, `${role} logs`, roleDecoder(role)),
      ),
    enabled,
  });
}

export function useRoleLogDetail(
  role: LogRole,
  id: string | null,
  attemptCursor: string | null = null,
  attemptLimit = 20,
  enabled = true,
) {
  return useQuery({
    queryKey: roleLogKeys.detail(role, id ?? 'none', attemptCursor, attemptLimit),
    queryFn: async () => {
      if (!id) invalidResponse('log id');
      const detailPath = queryPath(`${rolePath(role)}/${encodeURIComponent(id)}`, {
        attempt_cursor: attemptCursor,
        attempt_limit: attemptLimit,
      });
      if (role === 'admin') return decoded(detailPath, normalizeAdminLogDetail);
      if (role === 'steward') return decoded(detailPath, normalizeStewardLogDetail);
      return decoded(detailPath, normalizeUserLogDetail);
    },
    enabled: enabled && Boolean(id),
  });
}

export function roleLogExportPath(
  role: LogRole,
  filter: LogFiltersValue,
  format: 'csv' | 'json',
): string {
  const managementFilter = { ...filter };
  if (role === 'user') {
    delete managementFilter.error_category;
    delete managementFilter.error_phase;
    return queryPath(`/api/logs/export.${format}`, managementFilter);
  }
  delete managementFilter.model;
  const root = role === 'admin' ? '/admin/api/logs' : '/api/steward/logs';
  return queryPath(`${root}/export.${format}`, managementFilter);
}

export function adminLogExportPath(filter: LogFiltersValue, format: 'csv' | 'json'): string {
  return roleLogExportPath('admin', filter, format);
}

export function logRequestID(value: unknown): string | null {
  return typeof value === 'string' && /^req_[A-Za-z0-9_-]{21}[AQgw]$/.test(value) ? value : null;
}

export { validLogDiscordID, validLogResourceID };

export function isLogOutcome(
  role: LogRole,
  value: unknown,
): value is NonNullable<LogFiltersValue['outcome']> {
  return (
    value === 'success' ||
    value === 'failed' ||
    value === 'cancelled' ||
    (role !== 'user' && (value === 'before_dispatch' || value === 'actual_backoff'))
  );
}

const managementLogKeys = [
  'operation',
  'user_id',
  'discord_id',
  'endpoint_key_id',
  'endpoint_base_url',
  'upstream_model',
  'charity_model',
  'error_code',
  'status',
  'from',
  'to',
  'phase',
  'usage_total_mismatch',
  'outcome',
  'error_category',
  'error_phase',
] as const;
export const LOG_FILTER_KEYS: Record<LogRole, readonly (keyof LogFiltersValue)[]> = {
  user: ['outcome', 'operation', 'model', 'error_code', 'status', 'from', 'to', 'phase'],
  admin: managementLogKeys,
  steward: managementLogKeys,
};

export function logFilterText(name: string, raw: string) {
  return name === 'operation' ||
    name === 'outcome' ||
    name === 'phase' ||
    name === 'usage_total_mismatch'
    ? raw
    : raw.trim();
}

// Resolve a filter before it becomes an active chip, URL state, request or export.
// Text limits in the log API count UTF-8 bytes. A prefix is a different exact match.
export function logFilterIssue(name: string, value: string, role: LogRole) {
  switch (name) {
    case 'outcome':
      return isLogOutcome(role, value) ? undefined : 'choice';
    case 'operation':
      return isLogOperation(value) ? undefined : 'choice';
    case 'phase':
      return value === 'handler' || value === 'pre_handler' ? undefined : 'choice';
    case 'usage_total_mismatch':
      return value === 'true' || value === 'false' ? undefined : 'choice';
    case 'discord_id':
      return validLogDiscordID(value) ? undefined : 'discord';
    case 'endpoint_key_id':
    case 'user_id':
      return validLogResourceID(value) ? undefined : 'id';
    case 'status':
      return /^[1-5][0-9]{2}$/.test(value) ? undefined : 'status';
    case 'error_code':
    case 'error_category':
    case 'error_phase':
      return /^[a-z0-9_]{1,64}$/.test(value) ? undefined : 'code';
    case 'model':
    case 'upstream_model':
    case 'charity_model':
    case 'endpoint_base_url': {
      const bytes = name === 'endpoint_base_url' ? 4096 : name === 'upstream_model' ? 2048 : 512;
      if (validManagementSearch(value, { bytes })) return undefined;
      return exceedsSearchLimit(value, { bytes }) ? bytes : 'characters';
    }
  }
}

export function validateLogFilter(role: LogRole, raw: Record<string, string>): LogFiltersValue {
  const result: LogFiltersValue = {};
  for (const key of LOG_FILTER_KEYS[role]) {
    if (key === 'from' || key === 'to' || raw[key] === undefined) continue;
    const text = logFilterText(key, raw[key]);
    if (!text || logFilterIssue(key, text, role)) continue;
    if (key === 'usage_total_mismatch') result[key] = text === 'true';
    else result[key] = text as never;
  }
  return result;
}

function normalizeAutomaticActions(value: unknown): AutomaticAction[] | null {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length > AUTOMATIC_ACTIONS.length)
    return invalidResponse('automatic actions');
  return value.map((item) => oneOf(item, AUTOMATIC_ACTIONS, 'automatic action'));
}
