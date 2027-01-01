import { useTranslation } from 'react-i18next';
import { NATIVE_SERVICE_LABEL_KEYS } from '@shared/nativeServices';
import { failureReasonKey } from '@shared/observability/failure';
import {
  serviceCoverageNotice,
  serviceStateLabel,
  type BindingAvailability,
  type ServiceStatus,
} from '@shared/operations/resourceHealth';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { withWordBreaks } from './messageText';
import { StatusBadge } from './ui';
import './ResourceHealth.css';

const healthTerms = [
  '服务',
  '密钥',
  '可用',
  '部分',
  '暂无',
  '启用',
  '暂停',
  '自动',
  '连续',
  '失败',
  '正常',
];

export function HealthLabel({ children }: { children: string }) {
  return <span className="resource-health__label">{withWordBreaks(children, healthTerms)}</span>;
}

function healthTone(state: string, manualRecovery = false) {
  if (
    manualRecovery ||
    state === 'failure_disabled' ||
    state === 'suspended' ||
    state === 'exhausted'
  )
    return 'bad' as const;
  if (state === 'available') return 'ok' as const;
  if (state === 'rate_limited' || state === 'pending' || state === 'review_required')
    return 'warn' as const;
  return 'neutral' as const;
}

export function ServiceHealth({
  statuses,
  onlyIssues,
}: {
  statuses?: ServiceStatus[];
  onlyIssues?: boolean;
}) {
  const { t } = useTranslation();
  if (!statuses?.length) return null;
  const attention = statuses.filter(
    (status) =>
      status.state !== 'available' || status.failure_streak !== '0' || status.smart_backoff,
  );
  if (onlyIssues && !attention.length) return null;
  return (
    <section className="resource-health" aria-label={t('common.resourceHealth.title')}>
      <p className="resource-health__summary">
        <strong>{t('common.resourceHealth.title')}</strong>
        <span className="nb-muted">
          <HealthLabel>
            {attention.length
              ? t('common.resourceHealth.summary', {
                  ready: statuses.filter((status) => status.state === 'available').length,
                  total: statuses.length,
                })
              : t('common.resourceHealth.healthy', { count: statuses.length })}
          </HealthLabel>
        </span>
      </p>
      {attention.length ? (
        <ul className="resource-health__list">
          {attention.map((status) => (
            <ServiceHealthRow key={status.use_id} status={status} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function ServiceHealthRow({ status }: { status: ServiceStatus }) {
  const { t } = useTranslation();
  const formatDateTime = useDateTimeFormatter();
  const backoff = status.smart_backoff;
  const modelQuotaReason = failureReasonKey(status.model_quota_reason);
  const until = Math.max(
    status.retry_after_until ?? 0,
    backoff?.state === 'waiting' ? (backoff.retry_at ?? 0) : 0,
  );
  const manualRecovery = status.state === 'failure_disabled' || status.failure_disabled;
  return (
    <li className="resource-health__item">
      <div className="resource-health__heading">
        <strong>{t(NATIVE_SERVICE_LABEL_KEYS[status.native_service])}</strong>
        <StatusBadge tone={healthTone(status.state, manualRecovery)}>
          <HealthLabel>{t(serviceStateLabel(status.state))}</HealthLabel>
        </StatusBadge>
      </div>
      {status.failure_streak !== '0' ? (
        <p>{t('common.resourceHealth.failures', { count: status.failure_streak })}</p>
      ) : null}
      {manualRecovery ? <p>{t('common.resourceHealth.manualRecovery')}</p> : null}
      {status.state === 'disabled' ? <p>{t('common.resourceHealth.enableService')}</p> : null}
      {status.state === 'review_required' ? (
        <p>{t('common.resourceHealth.reviewRequired')}</p>
      ) : null}
      {status.state === 'unavailable' ? (
        <p>{t('common.resourceHealth.authorizationChanged')}</p>
      ) : null}
      {backoff ? (
        <p>
          {t('common.resourceHealth.backoff', {
            reason:
              backoff.reason === 'unknown'
                ? t('common.smartBackoff.other')
                : t(`common.smartBackoff.reasons.${backoff.reason}`),
            state:
              backoff.state === 'unknown'
                ? t('common.smartBackoff.other')
                : t(`common.smartBackoff.states.${backoff.state}`),
          })}
        </p>
      ) : null}
      {modelQuotaReason && <p>{t(modelQuotaReason)}</p>}
      {until > 0 ? (
        <p>{t('common.resourceHealth.retryAt', { time: formatDateTime(until) })}</p>
      ) : null}
      {status.state === 'rate_limited' && !manualRecovery && backoff?.state === 'probing' ? (
        <p>{t('common.resourceHealth.probing')}</p>
      ) : null}
      {status.state === 'available' && backoff?.state === 'ready' ? (
        <p>{t('common.resourceHealth.ready')}</p>
      ) : null}
    </li>
  );
}

export function BindingStatusBadge({ value }: { value: BindingAvailability }) {
  const { t } = useTranslation();
  const notice = serviceCoverageNotice(value.state, value.service_statuses);
  return (
    <StatusBadge tone={notice?.tone ?? healthTone(value.state)}>
      <HealthLabel>
        {t(
          notice?.label ??
            (value.state === 'available'
              ? 'common.resourceHealth.bindingAvailable'
              : serviceStateLabel(value.state)),
        )}
      </HealthLabel>
    </StatusBadge>
  );
}

export function BindingHealth({ value }: { value?: BindingAvailability }) {
  const { t } = useTranslation();
  if (!value) return null;
  return (
    <div className="resource-health__binding">
      <BindingStatusBadge value={value} />
      <ServiceHealth statuses={value.service_statuses} />
      {value.state === 'unavailable' &&
      (!value.service_statuses.length ||
        value.service_statuses.some((service) => service.state === 'available')) ? (
        <p className="nb-muted">{t('common.resourceHealth.checkDonation')}</p>
      ) : null}
    </div>
  );
}
