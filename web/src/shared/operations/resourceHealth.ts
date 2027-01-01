import { NATIVE_SERVICES, type NativeService } from '@shared/nativeServices';
import { isGoogleModelQuotaReason } from '@shared/observability/failure';
import { normalizeSmartBackoff, smartBackoffDeadline, type SmartBackoff } from './smartBackoff';
import { array, boolean, decimal, nullableUnixSecond, oneOf, record, string } from './wire';

const stateKeys: Record<string, string> = {
  available: 'common.resourceHealth.states.available',
  failure_disabled: 'common.resourceHealth.states.failure_disabled',
  rate_limited: 'common.resourceHealth.states.rate_limited',
  disabled: 'common.resourceHealth.states.disabled',
  review_required: 'common.resourceHealth.states.review_required',
  pending: 'common.resourceHealth.states.pending',
  suspended: 'common.resourceHealth.states.suspended',
  exhausted: 'common.resourceHealth.states.exhausted',
  expired: 'common.resourceHealth.states.expired',
  ended: 'common.resourceHealth.states.ended',
  model_disabled: 'common.resourceHealth.states.model_disabled',
  feature_disabled: 'common.resourceHealth.states.feature_disabled',
};

export const serviceStateLabel = (state: string) =>
  stateKeys[state] ?? 'common.resourceHealth.states.unavailable';

export interface ServiceStatus {
  use_id: string;
  native_service: NativeService;
  state: string;
  failure_streak: string;
  failure_disabled: boolean;
  retry_after_until: number | null;
  smart_backoff: SmartBackoff | null;
  model_quota_reason?: string;
}

export interface BindingAvailability {
  state: string;
  service_statuses: ServiceStatus[];
}

// A key can serve one interface while another is paused. A binding only
// reports its own relevant services and may have an independent blocker.
export function serviceCoverageNotice(state: string, services?: readonly ServiceStatus[]) {
  if (!services?.length) return null;
  if (state === 'unavailable' && services.every((s) => s.state === 'failure_disabled'))
    return { label: 'common.resourceHealth.allPaused', tone: 'bad' } as const;
  if (state !== 'available' || services.every((s) => s.state === 'available')) return null;
  return services.some((s) => s.state === 'available')
    ? ({ label: 'common.resourceHealth.partial', tone: 'warn' } as const)
    : ({ label: 'common.resourceHealth.noneReady', tone: 'warn' } as const);
}

export function serviceHealthDeadlines(statuses: ServiceStatus[] = []): (number | null)[] {
  return statuses.flatMap((status) => [
    status.retry_after_until,
    smartBackoffDeadline(status.smart_backoff),
  ]);
}

export function keyExpiryDeadline(state: string, expires: number | null): number | null {
  return state === 'ended' || state === 'expired' ? null : expires;
}

export function keyHealthDeadlines(key: {
  charity_state: string;
  expires_at: number | null;
  rate_limited_until: number | null;
  smart_backoff: SmartBackoff | null;
  service_statuses?: ServiceStatus[];
}): (number | null)[] {
  return [
    keyExpiryDeadline(key.charity_state, key.expires_at),
    key.rate_limited_until,
    smartBackoffDeadline(key.smart_backoff),
    ...serviceHealthDeadlines(key.service_statuses),
  ];
}

const SERVICE_STATUS_FIELDS = [
  'use_id',
  'native_service',
  'state',
  'failure_streak',
  'failure_disabled',
  'retry_after_until',
  'smart_backoff',
] as const;

export function normalizeServiceStatuses(
  value: unknown,
  { includeModelQuotaReason = false } = {},
): ServiceStatus[] {
  if (value == null) return [];
  return array(value, 'service statuses').map((entry) => {
    const row = record(
      entry,
      [...SERVICE_STATUS_FIELDS, 'model_quota_reason'],
      'service status',
      SERVICE_STATUS_FIELDS,
    );
    const reason = row.model_quota_reason;
    return {
      use_id: decimal(row.use_id, 'service use id'),
      native_service: oneOf(row.native_service, NATIVE_SERVICES, 'native service'),
      state: string(row.state, 'service status'),
      failure_streak: decimal(row.failure_streak, 'service failure streak'),
      failure_disabled: boolean(row.failure_disabled, 'service paused after failures'),
      retry_after_until: nullableUnixSecond(row.retry_after_until, 'service retry time'),
      smart_backoff: normalizeSmartBackoff(row.smart_backoff ?? null),
      ...(includeModelQuotaReason && typeof reason === 'string' && isGoogleModelQuotaReason(reason)
        ? { model_quota_reason: reason }
        : {}),
    };
  });
}

export function normalizeBindingAvailability(value: unknown): BindingAvailability | undefined {
  if (value == null) return undefined;
  const row = record(value, ['state', 'service_statuses'], 'binding availability');
  return {
    state: string(row.state, 'binding availability state'),
    service_statuses: normalizeServiceStatuses(row.service_statuses, {
      includeModelQuotaReason: true,
    }),
  };
}
