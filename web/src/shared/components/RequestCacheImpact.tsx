import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Fold, Note, StatusBadge } from './ui';
import type { CacheAssessment } from './requestCache';

const originKeys = {
  endpoint: 'requestAdaptation.cache.endpoint',
  'personal-model': 'requestAdaptation.cache.personal',
  'charity-model': 'requestAdaptation.cache.charity',
  binding: 'requestAdaptation.cache.binding',
} as const;
const defaultKeys = {
  '5m': 'requestAdaptation.cache.fiveMinutes',
  '1h': 'requestAdaptation.cache.oneHour',
  custom: 'requestAdaptation.cache.otherMarker',
  protected: 'requestAdaptation.cache.hiddenMarker',
} as const;
const statusKeys = {
  inactive: 'requestAdaptation.cache.inactive',
  unknown: 'requestAdaptation.cache.unknown',
  independent: 'requestAdaptation.cache.independent',
  supported: 'requestAdaptation.cache.supported',
  unsupported: 'requestAdaptation.cache.unsupported',
  forced: 'requestAdaptation.cache.forced',
  native: 'requestAdaptation.cache.native',
  excluded: 'requestAdaptation.cache.excluded',
} as const;

export function RequestCacheImpact({ assessment: a }: { assessment: CacheAssessment }) {
  const { t } = useTranslation();
  const enabled = a.enables || a.rows.some((r) => r.enabled);
  const warning = a.skipped > 0;
  return (
    <div className="nb-stack nb-stack--xs">
      {a.removed && <p role="status">{t('requestAdaptation.cache.pending')}</p>}
      {a.empty && (
        <p className="nb-sub">
          {t(
            a.otherDefaults
              ? 'requestAdaptation.cache.emptyOther'
              : 'requestAdaptation.cache.empty',
          )}
        </p>
      )}
      {a.allSkipped ? (
        <Note tone="warn" title={t('requestAdaptation.cache.allSkipped')}>
          {t('requestAdaptation.cache.remedy')}
        </Note>
      ) : warning ? (
        <Note tone="warn" title={t('requestAdaptation.cache.someSkipped', { count: a.skipped })}>
          {t('requestAdaptation.cache.fallback')}
        </Note>
      ) : null}
      {a.limited && <p className="nb-sub">{t('requestAdaptation.cache.limited')}</p>}
      {a.truncated && (
        <p className="nb-sub">{t('requestAdaptation.cache.truncated', { count: a.rows.length })}</p>
      )}
      {!a.available ? (
        <p className="nb-sub">{t('requestAdaptation.cache.unavailable')}</p>
      ) : a.rows.length === 0 ? (
        !a.limited && <p className="nb-sub">{t('requestAdaptation.cache.noTargets')}</p>
      ) : (
        <Fold
          key={warning ? 'warning' : enabled ? 'active' : 'off'}
          plain
          lazy
          title={t('requestAdaptation.cache.check', { count: a.rows.length })}
          defaultOpen={warning || (enabled && a.rows.length <= 5)}
        >
          <div className="nb-stack nb-stack--sm">
            <p className="nb-sub">{t('requestAdaptation.cache.localOnly')}</p>
            {a.rows.map(({ target, source, status, enabled: active, applies }, index) => (
              <div key={index} className="nb-cache-target nb-stack nb-stack--xs nb-wrap-anywhere">
                <div className="nb-inline">
                  <strong>
                    {target.model ? target.model + ' · ' : ''}
                    {t('requestAdaptation.cache.target', {
                      binding: target.binding,
                      position: target.position,
                    })}
                  </strong>
                  <StatusBadge
                    tone={
                      applies && status === 'unsupported'
                        ? 'warn'
                        : status === 'supported'
                          ? 'ok'
                          : 'neutral'
                    }
                  >
                    {t(
                      applies && status === 'unsupported'
                        ? 'requestAdaptation.cache.skipped'
                        : statusKeys[status],
                    )}
                  </StatusBadge>
                </div>
                <span>
                  {target.upstream_model} · {target.connector}
                </span>
                <span className="nb-sub">
                  {t(originKeys[source])} ·{' '}
                  {t(
                    active
                      ? 'requestAdaptation.cache.withDefault'
                      : 'requestAdaptation.cache.noDefault',
                  )}
                  {a.child && target.related.other_defaults > 0
                    ? ' · ' +
                      t('requestAdaptation.cache.parentOthers', {
                        count: target.related.other_defaults,
                      })
                    : null}
                </span>
                {target.endpoint_id ? (
                  <div className="nb-inline">
                    {target.endpoint_default ? (
                      <span className="nb-sub">
                        {t('requestAdaptation.cache.endpointMarker', {
                          kind: t(defaultKeys[target.endpoint_default]),
                        })}
                      </span>
                    ) : null}
                    <Link
                      target="_blank"
                      rel="noopener noreferrer"
                      to={'/endpoints/' + target.endpoint_id + '#request-adaptation'}
                    >
                      {t('requestAdaptation.cache.openEndpoint', { id: target.endpoint_id })}
                    </Link>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </Fold>
      )}
    </div>
  );
}
