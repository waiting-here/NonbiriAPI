import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { Card } from '@shared/components/States';
import { Fold } from '@shared/components/ui';
import { queryPath } from '@shared/operations/api';
import { sourceFlagLabel, sourceQualityLabel } from '@shared/observability/sourceLabels';
import { sourceFields, type Request, type Source } from './api';
import { fieldLabel, type RiskCopy } from './copy';
import { kindLabel, useStamp, type Scope } from './reviewScope';
import type { Inspect, ReviewWindow } from './auditWindow';

export function SourceView({ source, c }: { source: Source; c: RiskCopy }) {
  const { t } = useTranslation();
  return (
    <Fold plain title={c.source}>
      <dl className="nb-kv">
        <dt>{c.quality}</dt>
        <dd>{source.ip_quality ? sourceQualityLabel(source.ip_quality, t) : c.unknown}</dd>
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
  return (
    <Card className="review-request">
      <div className="review-section-line">
        <div className="review-request-label">
          <strong>{item.model || c.unknown}</strong>
          <span>
            {stamp(item.occurred_at)} · {kindLabel(item.call_kind, c)} · {item.outcome}
          </span>
        </div>
        <div className="nb-actions">
          {inspect && (
            <button
              type="button"
              data-review-id={item.user_id}
              className="nb-btn nb-btn--secondary nb-btn--sm"
              onClick={() => inspect(item.user_id, period)}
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
            {c.revision} {m.revision} · {m.quality}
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
        {item.dispatched ? c.dispatched : item.outcome === 'failed' ? c.rejected : c.unknown}
        {item.rejection_reason || item.error_code
          ? ' · ' + (item.rejection_reason || item.error_code)
          : ''}
        {' · '}
        {c.duration} {item.duration_millis ?? c.unknown} · {c.response}{' '}
        {item.response_started === null ? c.unknown : item.response_started ? c.yes : c.no}
      </p>
      <SourceView source={item.source} c={c} />
    </Card>
  );
}
