import { hasOwn } from '../../utils/hasOwn';
import { withWordBreaks } from '../messageText';
import { rejectionFieldLabel } from './rejectionField';
import { useTranslation } from 'react-i18next';
import type { RoleLogRow } from './data';

const limitKeys = {
  connectionRate: 'logs.platformResult.connectionRate',
  connectionConcurrency: 'logs.platformResult.connectionConcurrency',
  connectionBoth: 'logs.platformResult.connectionBoth',
  connectionQueue: 'logs.platformResult.connectionQueue',
  modelBudget: 'logs.platformResult.modelBudget',
  modelCooldown: 'logs.platformResult.modelCooldown',
  modelMixed: 'logs.platformResult.modelMixed',
  modelUnavailable: 'logs.platformResult.modelUnavailable',
  modelCapacity: 'logs.platformResult.modelCapacity',
  queueTimeout: 'logs.platformResult.queueTimeout',
  routingSpace: 'logs.platformResult.routingSpace',
  usageReservation: 'logs.platformResult.usageReservation',
  accountingBusy: 'logs.platformResult.accountingBusy',
  accountingSpace: 'logs.platformResult.accountingSpace',
  platformLimit: 'logs.platformResult.platformLimit',
} as const;

// These are exact platform reasons from requestattempt.AdmissionCause. Other
// descriptions may be absent on historical logs or belong to a different field.
function modelLimitKey(reason: string): keyof typeof limitKeys | undefined {
  switch (reason) {
    case 'the model connection has reached its per-minute request limit':
      return 'connectionRate';
    case 'the model connection has reached its concurrent request limit':
      return 'connectionConcurrency';
    case 'the model connection has reached both its per-minute and concurrent request limits':
      return 'connectionBoth';
    case 'the waiting queue for the model connection is full':
      return 'connectionQueue';
    case 'the model usage budget could not cover this request':
      return 'modelBudget';
    case 'the model connection is temporarily in cooldown':
      return 'modelCooldown';
    case 'the model connections were unavailable for different reasons':
      return 'modelMixed';
    case 'no usable model resource is available for this request':
      return 'modelUnavailable';
    case 'shared model resources are temporarily at capacity':
      return 'modelCapacity';
  }
}

// Match the platform's recorded reason, field and outcome. An upstream
// failure can have the same HTTP status, and old rows can lack a reason.
function unavailableKey(
  code: string | null,
  status: number | null,
  rejection: string | null,
  field: string,
  reason: string,
): keyof typeof limitKeys | undefined {
  // A preflight refusal can preserve unbound_model behind a generic 503.
  const binding =
    rejection === 'unbound_model'
      ? code === 'unbound_model' || code === 'service_unavailable'
      : !rejection && code === 'unbound_model';
  if (binding && status === 503 && field === 'model') {
    const key = modelLimitKey(reason);
    if (key === 'modelBudget' || key === 'modelMixed' || key === 'modelUnavailable') return key;
  }
  // requestattempt.Reason groups internal errors under service_unavailable.
  if (rejection && rejection !== 'service_unavailable') return;
  const service = code === 'service_unavailable' && status === 503;
  const internal = code === 'internal' && status === 500;
  if (!service && !internal) return;
  if (
    service &&
    field === 'model' &&
    reason === 'the request deadline expired while waiting for a model connection'
  )
    return 'queueTimeout';
  if (field !== 'request') return;
  switch (reason) {
    case 'the platform could not reserve routing space for this request':
      return service ? 'routingSpace' : undefined;
    case 'the platform could not record a new usage reservation':
      return service ? 'usageReservation' : undefined;
    case 'the accounting service was busy while processing this request':
      return 'accountingBusy';
    case 'the accounting service has no room for a new reservation':
      return 'accountingSpace';
  }
}

export function logResult(
  row: Pick<
    RoleLogRow,
    | 'route_kind'
    | 'caller_result_class'
    | 'caller_status'
    | 'caller_error_code'
    | 'phase'
    | 'rejection_reason'
    | 'rejection_detail'
  > & { attempt_count?: string },
) {
  if (row.caller_result_class === 'success') {
    if (row.route_kind === 'model_discovery' && row.caller_status === 202)
      return { key: 'discoveryAccepted', tone: 'info', hint: 'discoveryAcceptedHint' } as const;
    return { key: 'success', tone: 'ok' } as const;
  }
  if (row.caller_result_class === null) return { key: 'pending', tone: 'info' } as const;
  if (row.caller_result_class === 'cancelled') return { key: 'cancelled', tone: 'warn' } as const;
  const code = row.rejection_reason ?? row.caller_error_code;
  if (code === 'insufficient_credits')
    return { key: 'credits', tone: 'bad', hint: 'creditsHint' } as const;
  const detail = row.rejection_detail;
  // The user charity projection omits attempt_count. Its admission detail
  // already requires a platform failure before the first upstream attempt.
  const beforeAttempt =
    row.route_kind !== 'model_discovery' &&
    (row.attempt_count === undefined || row.attempt_count === '0');
  if (beforeAttempt && detail) {
    const key = unavailableKey(
      row.caller_error_code,
      row.caller_status,
      row.rejection_reason,
      detail.field,
      detail.reason,
    );
    if (key) return { key, tone: 'bad', describesModel: detail.field === 'model' } as const;
  }
  if (code === 'unbound_model') return { key: 'noUsableKey', tone: 'bad' } as const;
  if (code === 'not_found') return { key: 'missingModel', tone: 'bad' } as const;
  if (
    beforeAttempt &&
    row.caller_status === 429 &&
    row.caller_error_code === 'rate_limited' &&
    (row.phase === 'handler' || row.rejection_reason === 'resource_limit_exceeded')
  ) {
    const key = detail?.field === 'model' && modelLimitKey(detail.reason);
    if (key) return { key, tone: 'bad', describesModel: true } as const;
    if (row.phase === 'handler') return { key: 'platformLimit', tone: 'bad' } as const;
  }
  if (row.phase === 'pre_handler') return { key: 'rejected', tone: 'bad' } as const;
  if (code === 'upstream') {
    if (row.caller_status === 401 || row.caller_status === 403)
      return { key: 'keyRejected', tone: 'bad', hint: 'keyHint' } as const;
    if (row.caller_status === 429)
      return { key: 'rateLimited', tone: 'bad', hint: 'rateHint' } as const;
    if (row.caller_status === 408 || row.caller_status === 504)
      return { key: 'timeout', tone: 'bad', hint: 'retryHint' } as const;
    // A final 502 can also follow an interrupted or unreadable HTTP 200 response.
    if (row.caller_status === 502)
      return { key: 'failed', tone: 'bad', hint: 'retryHint' } as const;
    return { key: 'upstream', tone: 'bad', hint: 'retryHint' } as const;
  }
  return { key: 'failed', tone: 'bad' } as const;
}

const userResultKeys = {
  ...limitKeys,
  discoveryAccepted: 'common.operations.logs.discoveryAccepted',
  success: 'user.logs.result.success',
  pending: 'user.logs.result.pending',
  cancelled: 'user.logs.result.cancelled',
  credits: 'user.logs.result.credits',
  missingModel: 'user.logs.result.missingModel',
  noUsableKey: 'common.operations.logs.presentation.result.noUsableKey',
  rejected: 'user.logs.result.rejected',
  keyRejected: 'user.logs.result.keyRejected',
  rateLimited: 'user.logs.result.rateLimited',
  timeout: 'user.logs.result.timeout',
  upstream: 'user.logs.result.upstream',
  failed: 'user.logs.result.failed',
} as const;

const resultKeys = {
  ...limitKeys,
  discoveryAccepted: 'common.operations.logs.discoveryAccepted',
  success: 'common.operations.logs.presentation.result.success',
  pending: 'common.operations.logs.presentation.result.pending',
  cancelled: 'common.operations.logs.presentation.result.cancelled',
  credits: 'common.operations.logs.presentation.result.credits',
  missingModel: 'common.operations.logs.presentation.result.missingModel',
  noUsableKey: 'common.operations.logs.presentation.result.noUsableKey',
  rejected: 'common.operations.logs.presentation.result.rejected',
  keyRejected: 'common.operations.logs.presentation.result.keyRejected',
  rateLimited: 'common.operations.logs.presentation.result.rateLimited',
  timeout: 'common.operations.logs.presentation.result.timeout',
  upstream: 'common.operations.logs.presentation.result.upstream',
  failed: 'common.operations.logs.presentation.result.failed',
} as const;

export function logResultCopyKey(
  role: RoleLogRow['role'],
  key: ReturnType<typeof logResult>['key'],
  reason?: string | null,
) {
  if ((key === 'rejected' || key === 'failed') && reason && hasOwn(platformResults, reason))
    return platformResults[reason];
  return (role === 'user' ? userResultKeys : resultKeys)[key];
}

const platformResults: Record<string, string> = {
  unauthorized: 'logs.platformResult.unauthorized',
  forbidden: 'logs.platformResult.forbidden',
  charity_suspended: 'logs.platformResult.charitySuspended',
  feature_disabled: 'logs.platformResult.featureDisabled',
  maintenance: 'logs.platformResult.maintenance',
  invalid_request: 'logs.platformResult.invalidRequest',
  user_rpm: 'logs.platformResult.userRate',
  global_rpm: 'logs.platformResult.siteRate',
  shared_rpm: 'logs.platformResult.sharedRate',
  concurrency: 'logs.platformResult.concurrency',
  content_too_short: 'logs.platformResult.contentTooShort',
  payload_too_large: 'logs.platformResult.payloadTooLarge',
  resource_limit_exceeded: 'logs.platformResult.resourceLimit',
  service_unavailable: 'logs.platformResult.serviceUnavailable',
};

const resultTerms = [
  '每分钟',
  '并发',
  '已满',
  '额度',
  '冷却中',
  '不可用',
  '路由',
  '用量',
  '超时',
  '记账',
  '繁忙',
] as const;

export function LogResultBadge({ row }: { row: RoleLogRow }) {
  const { t } = useTranslation();
  const result = logResult(row);
  const field = result.describesModel ? undefined : row.rejection_detail?.field;
  const label = t(
    logResultCopyKey(row.role, result.key, row.rejection_reason ?? row.caller_error_code),
    {
      status: row.caller_status ?? '—',
    },
  );
  const words = withWordBreaks(label, resultTerms);
  return (
    <span className="log-result">
      <span className={`nb-badge nb-badge--${result.tone}`}>
        {typeof words === 'string' ? words : <span>{words}</span>}
      </span>
      {field && field !== 'request' && (
        <small className="log-result__field">{rejectionFieldLabel(field, t)}</small>
      )}
    </span>
  );
}
