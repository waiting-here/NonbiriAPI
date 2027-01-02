import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { logResultCopyKey } from '@shared/components/log/LogResult';
import { FAILURE_CATEGORIES, failureCategoryKey } from '@shared/observability/failure';
import { Link, useLocation } from 'react-router';
import { Card } from '@shared/components/States';
import { Fold } from '@shared/components/ui';
import { queryPath } from '@shared/operations/api';
import { sourceFlagLabel, sourceQualityLabel } from '@shared/observability/sourceLabels';
import { sourceFields, type Request, type Source } from './api';
import { fieldLabel, type RiskCopy } from './copy';
import { kindLabel, useStamp, type Scope } from './reviewScope';
import type { Inspect, ReviewWindow } from './auditWindow';

function callResult(result: string, t: TFunction) {
  switch (result) {
    case 'success':
    case 'failed':
    case 'cancelled':
      return t(`common.operations.logs.resultValue.${result}`);
    case 'running':
      return t('common.operations.logs.resultValue.pending');
    default:
      return result;
  }
}

function reasonLabel(role: Scope['role'], code: string, t: TFunction) {
  const key = logResultCopyKey(role, 'failed', code);
  if (key !== logResultCopyKey(role, 'failed')) return t(key);
  if (FAILURE_CATEGORIES.some((value) => value === code)) return t(failureCategoryKey(code));
  return code;
}

function matchQuality(match: Request['matches'][number], source: Source, t: TFunction) {
  if (match.quality === 'multiple_values') return t('common.auditReview.multipleValues');
  if (match.quality !== 'self_reported') return match.quality;
  if (match.fields.length && match.fields.every((field) => field === 'effective_ip'))
    return sourceQualityLabel(source.ip_quality, t);
  return t('common.auditReview.clientClaims');
}

export function SourceView({
  source,
  c,
  request,
}: {
  source: Source;
  c: RiskCopy;
  request?: Request;
}) {
  const { t } = useTranslation();
  return (
    <Fold plain title={c.source}>
      <dl className="nb-kv">
        <dt>{c.quality}</dt>
        <dd>{source.ip_quality ? sourceQualityLabel(source.ip_quality, t) : c.unknown}</dd>
        {request?.error_code && (
          <>
            <dt>{t('common.auditReview.errorCode')}</dt>
            <dd className="mono nb-wrap-anywhere">{request.error_code}</dd>
          </>
        )}
        {request?.rejection_reason && (
          <>
            <dt>{t('common.auditReview.rejectionCode')}</dt>
            <dd className="mono nb-wrap-anywhere">{request.rejection_reason}</dd>
          </>
        )}
        {request && request.response_started == null && (
          <>
            <dt>{c.response}</dt>
            <dd>{c.unknown}</dd>
          </>
        )}
        {sourceFields.map((field) => (
          <div key={field}>
            <dt>{fieldLabel(field, c)}</dt>
            <dd className="nb-wrap-anywhere">
              {source[field] || c.unknown}
              {source.quality[field] && Object.values(source.quality[field]!).some(Boolean)
                ? ` (${Object.entries(source.quality[field]!)
                    .filter(([, v]) => v)
                    .map(([k]) => sourceFlagLabel(k, t))
                    .join(', ')})`
                : ''}
            </dd>
          </div>
        ))}
      </dl>
    </Fold>
  );
}
export function RequestView({
  item,
  scope,
  inspect,
  period,
}: {
  item: Request;
  scope: Scope;
  inspect?: Inspect;
  period?: ReviewWindow;
}) {
  const { role, c, canReadLogs } = scope;
  const { t } = useTranslation();
  const stamp = useStamp();
  const location = useLocation();
  const reason = item.rejection_reason || item.error_code;
  return (
    <Card className="review-request">
      <div className="review-section-line">
        <div className="review-request-label">
          <strong>{item.model || c.unknown}</strong>
          <span>
            {stamp(item.occurred_at)} · {kindLabel(item.call_kind, c)} ·{' '}
            {callResult(item.outcome, t)}
          </span>
        </div>
        <div className="nb-actions">
          {inspect && (
            <button
              type="button"
              data-review-id={item.user_id}
              className="nb-btn nb-btn--secondary nb-btn--sm"
              onClick={(event) => inspect(item.user_id, event.currentTarget, period)}
            >
              {c.inspect} {item.user_id}
            </button>
          )}
          {canReadLogs && (
            <Link
              state={{ returnTo: location.pathname + location.search }}
              to={queryPath(role === 'admin' ? '/logs' : '/steward', {
                tab: role === 'steward' ? 'logs' : undefined,
                request_id: item.request_id,
                from: Math.max(0, item.occurred_at - 60),
                to: item.occurred_at + 60,
              })}
            >
              {t('common.audit.openRequest')}
            </Link>
          )}
        </div>
      </div>
      <span className="mono review-request-id">{item.request_id}</span>
      {item.matches.map((m) => (
        <div className="review-rule-match" key={m.rule_id}>
          <span className="review-mark" data-active="true">
            {m.status === 'confirmed' ? c.confirmed : c.suspected}
          </span>
          <strong>
            <Link
              state={{ returnTo: location.pathname + location.search }}
              to={queryPath(role === 'admin' ? '/abuse-audit' : '/steward', {
                tab: role === 'steward' ? 'risk' : undefined,
                audit_tab: 'rules',
                audit_rule_q: m.rule_id,
              })}
            >
              {m.name}
            </Link>
          </strong>
          <span>{m.fields.map((f) => fieldLabel(f, c)).join(' + ')}</span>
          <small>
            {c.revision} {m.revision} · {matchQuality(m, item.source, t)}
          </small>
          {m.evidence_note && <p>{m.evidence_note}</p>}
          {m.evidence_url && <p>{m.evidence_url}</p>}
        </div>
      ))}
      {item.matches_truncated && (
        <p>
          {c.matches}: {item.match_count} · {c.matchLimit}
        </p>
      )}
      <p className="review-outcome">
        <span>{item.dispatched ? c.dispatched : t('common.auditReview.noDispatch')}</span>
        {reason && <span>{reasonLabel(role, reason, t)}</span>}
        {item.duration_millis != null && (
          <span>{t('common.auditReview.milliseconds', { ms: item.duration_millis })}</span>
        )}
        {item.response_started != null && (
          <span>
            {c.response} {item.response_started ? c.yes : c.no}
          </span>
        )}
      </p>
      <SourceView source={item.source} c={c} request={item} />
    </Card>
  );
}
