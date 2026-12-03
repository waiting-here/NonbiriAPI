import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Amount } from '@shared/components/Amount';
import { CopyValue } from '@shared/components/CopyValue';
import { ModelTypesSummary } from '@shared/components/ModelTypesField';
import { Note, Sheet, StatusBadge } from '@shared/components/ui';
import { normalizeModelTypes, type ModelType } from '@shared/modelTypes';
import { queryPath } from '@shared/operations/api';
import { array, boolean, integer, oneOf, record, string } from '@shared/operations/wire';
import { formatLevelRanges } from '@shared/utils/levels';
import { ClientSetupPresets } from './ClientSetupPresets';
import { CoreErrorPanel, CoreLoading } from './components';
import { coreRequest } from './request';
import './api-access.css';

const PREFLIGHT_SCOPES = ['charity', 'personal'] as const;
const PREFLIGHT_AVAILABILITIES = [
  'available',
  'no_usable_key',
  'model_disabled',
  'reserve_unconfigured',
  'feature_disabled',
  'level_denied',
  'charity_suspended',
  'unbound',
  'not_found',
] as const;

type PreflightAvailability = (typeof PREFLIGHT_AVAILABILITIES)[number];

interface ModelPreflightData {
  model: string;
  scope: (typeof PREFLIGHT_SCOPES)[number];
  found: boolean;
  hasCallerKey: boolean;
  callerKeyDisplay: string | null;
  featureEnabled: boolean;
  charitySuspended: boolean;
  modelEnabled: boolean;
  userLevel: number;
  allowedLevels: number[];
  levelAllowed: boolean;
  pricingMode: string | null;
  requiredMilli: number;
  balanceSufficient: boolean;
  currentlyAvailable: boolean;
  availability: PreflightAvailability;
  modelTypes: ModelType[];
  requestedTypeSupported: boolean;
  personalModelId: string | null;
}

const PREFLIGHT_REQUIRED_KEYS = [
  'model',
  'scope',
  'found',
  'has_caller_key',
  'feature_enabled',
  'charity_suspended',
  'model_enabled',
  'user_level',
  'allowed_levels',
  'level_allowed',
  'required_milli',
  'balance_sufficient',
  'currently_available',
  'availability',
  'model_types',
  'requested_type_supported',
] as const;

const PREFLIGHT_ALLOWED_KEYS = [
  ...PREFLIGHT_REQUIRED_KEYS,
  'caller_key_display',
  'pricing_mode',
  'personal_model_id',
] as const;

function normalizeModelPreflight(raw: unknown): ModelPreflightData {
  const row = record(raw, PREFLIGHT_ALLOWED_KEYS, 'model preflight', PREFLIGHT_REQUIRED_KEYS);
  const found = boolean(row.found, 'found');
  return {
    model: string(row.model, 'model', { min: 1 }),
    scope: oneOf(row.scope, PREFLIGHT_SCOPES, 'scope'),
    found,
    hasCallerKey: boolean(row.has_caller_key, 'has_caller_key'),
    callerKeyDisplay:
      row.caller_key_display === undefined || row.caller_key_display === null
        ? null
        : string(row.caller_key_display, 'caller_key_display'),
    featureEnabled: boolean(row.feature_enabled, 'feature_enabled'),
    charitySuspended: boolean(row.charity_suspended, 'charity_suspended'),
    modelEnabled: boolean(row.model_enabled, 'model_enabled'),
    userLevel: integer(row.user_level, 'user_level', 0, 99),
    allowedLevels: array(row.allowed_levels, 'allowed_levels', 16).map((item) =>
      integer(item, 'allowed_level', 1, 6),
    ),
    levelAllowed: boolean(row.level_allowed, 'level_allowed'),
    pricingMode:
      row.pricing_mode === undefined || row.pricing_mode === null
        ? null
        : string(row.pricing_mode, 'pricing_mode'),
    requiredMilli: integer(row.required_milli, 'required_milli', 0),
    balanceSufficient: boolean(row.balance_sufficient, 'balance_sufficient'),
    currentlyAvailable: boolean(row.currently_available, 'currently_available'),
    availability: oneOf(row.availability, PREFLIGHT_AVAILABILITIES, 'availability'),
    modelTypes: found ? normalizeModelTypes(row.model_types) : [],
    requestedTypeSupported: boolean(row.requested_type_supported, 'requested_type_supported'),
    personalModelId:
      row.personal_model_id === undefined || row.personal_model_id === null
        ? null
        : string(row.personal_model_id, 'personal_model_id'),
  };
}

export async function getModelPreflight(
  modelName: string,
  signal?: AbortSignal,
): Promise<ModelPreflightData> {
  const { payload } = await coreRequest(queryPath('/api/model-preflight', { model: modelName }), {
    method: 'GET',
    signal,
  });
  return normalizeModelPreflight(payload);
}

export function ModelPreflightSheet({
  open,
  onClose,
  accountId,
  modelName,
  modelTypes,
}: {
  open: boolean;
  onClose: () => void;
  accountId?: string;
  modelName: string | null;
  modelTypes?: readonly ModelType[];
}) {
  const { t, i18n } = useTranslation();
  const active = open && Boolean(modelName);

  const preflight = useQuery({
    queryKey: ['user', 'model-preflight', accountId ?? 'current', modelName ?? ''],
    queryFn: ({ signal }) => getModelPreflight(modelName ?? '', signal),
    enabled: active,
    retry: false,
    staleTime: 15_000,
  });

  const data = preflight.data;
  const missingReserve =
    (data?.pricingMode === 'per_token' || data?.pricingMode === 'per_search_unit') &&
    data.requiredMilli === 0;
  const effectiveTypes =
    data && data.modelTypes.length > 0
      ? data.modelTypes
      : modelTypes && modelTypes.length > 0
        ? modelTypes
        : undefined;
  const levelSeparator = i18n.language.startsWith('zh') ? '、' : ', ';
  const allowedRange =
    data && data.allowedLevels.length > 0
      ? formatLevelRanges(data.allowedLevels, levelSeparator)
      : t('user.charity.catalog.noAllowedLevels');

  return (
    <Sheet
      open={active}
      size="lg"
      title={t('user.core.preflight.title')}
      description={modelName ?? undefined}
      closeLabel={t('common.close')}
      onClose={onClose}
    >
      {modelName ? (
        <div className="nb-stack">
          <div className="api-preflight-model-bar">
            <CopyValue value={modelName} label={modelName} variant="secondary" />
            {effectiveTypes ? <ModelTypesSummary value={effectiveTypes} /> : null}
          </div>

          <section className="api-preflight-section" aria-label={t('user.core.preflight.checksTitle')}>
            <h3 className="api-preflight-heading">{t('user.core.preflight.checksTitle')}</h3>
            {preflight.isPending ? (
              <CoreLoading compact />
            ) : preflight.error ? (
              <CoreErrorPanel compact error={preflight.error} onRetry={() => void preflight.refetch()} />
            ) : data && !data.found ? (
              <Note tone="warn">{t('user.core.preflight.supplyNotFound')}</Note>
            ) : data ? (
              <ul className="api-preflight-list">
                <li className="api-preflight-item">
                  <div className="api-preflight-item__main">
                    <strong>{t('user.core.preflight.callerKeyLabel')}</strong>
                    <span className="nb-small nb-muted">
                      {data.hasCallerKey && data.callerKeyDisplay
                        ? t('user.core.preflight.callerKeyReady', { display: data.callerKeyDisplay })
                        : t('user.core.preflight.callerKeyMissing')}
                    </span>
                  </div>
                  <div className="nb-actions">
                    <StatusBadge tone={data.hasCallerKey ? 'ok' : 'warn'}>
                      {data.hasCallerKey
                        ? t('user.core.preflight.statusReady')
                        : t('user.core.preflight.statusActionNeeded')}
                    </StatusBadge>
                    {!data.hasCallerKey ? (
                      <Link className="nb-btn nb-btn--secondary nb-btn--sm" to="/keys" onClick={onClose}>
                        {t('user.core.preflight.goCreateKey')}
                      </Link>
                    ) : null}
                  </div>
                </li>

                <li className="api-preflight-item">
                  <div className="api-preflight-item__main">
                    <strong>{t('user.core.preflight.accessLabel')}</strong>
                    <span className="nb-small nb-muted">
                      {data.scope === 'personal'
                        ? t('user.core.preflight.accessPersonal')
                        : !data.featureEnabled
                          ? t('user.core.preflight.accessFeatureDisabled')
                          : data.charitySuspended
                            ? t('user.core.preflight.accessSuspended')
                            : data.levelAllowed
                              ? t('user.core.preflight.accessLevelOk', {
                                  level: data.userLevel,
                                  allowed: allowedRange,
                                })
                              : t('user.core.preflight.accessLevelDenied', {
                                  level: data.userLevel,
                                  allowed: allowedRange,
                                })}
                    </span>
                  </div>
                  <StatusBadge
                    tone={
                      data.scope === 'personal' ||
                      (data.featureEnabled && !data.charitySuspended && data.levelAllowed)
                        ? 'ok'
                        : 'bad'
                    }
                  >
                    {data.scope === 'personal' ||
                    (data.featureEnabled && !data.charitySuspended && data.levelAllowed)
                      ? t('user.core.preflight.statusAllowed')
                      : t('user.core.preflight.statusRestricted')}
                  </StatusBadge>
                </li>

                <li className="api-preflight-item">
                  <div className="api-preflight-item__main">
                    <strong>{t('user.core.preflight.balanceLabel')}</strong>
                    <span className="nb-small nb-muted">
                      {data.scope === 'personal' ? (
                        t('user.core.preflight.balancePersonal')
                      ) : missingReserve ? (
                        t('user.core.preflight.balanceUnconfigured')
                      ) : data.requiredMilli <= 0 ? (
                        t('user.core.preflight.balanceFree')
                      ) : (
                        <>
                          {t('user.core.preflight.balanceReservePrefix')}{' '}
                          <Amount value={String(data.requiredMilli)} />
                        </>
                      )}
                    </span>
                  </div>
                  <div className="nb-actions">
                    {missingReserve ? null : (
                      <StatusBadge tone={data.balanceSufficient ? 'ok' : 'warn'}>
                        {data.balanceSufficient
                          ? t('user.core.preflight.statusSufficient')
                          : t('user.core.preflight.statusInsufficient')}
                      </StatusBadge>
                    )}
                    {!missingReserve && !data.balanceSufficient ? (
                      <Link className="nb-btn nb-btn--secondary nb-btn--sm" to="/" onClick={onClose}>
                        {t('user.core.preflight.goCheckin')}
                      </Link>
                    ) : null}
                  </div>
                </li>

                <li className="api-preflight-item">
                  <div className="api-preflight-item__main">
                    <strong>{t('user.core.preflight.supplyLabel')}</strong>
                    <span className="nb-small nb-muted">
                      {data.availability === 'available'
                        ? t('user.core.preflight.supplyAvailable')
                        : data.availability === 'unbound'
                          ? t('user.core.preflight.supplyUnbound')
                          : data.availability === 'model_disabled'
                            ? t('user.core.preflight.supplyDisabled')
                            : data.availability === 'reserve_unconfigured'
                              ? t('user.core.preflight.supplyAwaitingReserve')
                              : data.availability === 'no_usable_key'
                                ? t('user.core.preflight.supplyNoUsableKey')
                                : t('user.core.preflight.accessRestrictedSupply')}
                    </span>
                  </div>
                  <div className="nb-actions">
                    <StatusBadge
                      tone={
                        data.currentlyAvailable
                          ? 'ok'
                          : data.availability === 'not_found' || data.availability === 'model_disabled'
                            ? 'bad'
                            : 'warn'
                      }
                    >
                      {data.currentlyAvailable
                        ? t('user.core.common.available')
                        : t('user.core.preflight.statusUnavailable')}
                    </StatusBadge>
                    {data.scope === 'personal' && !data.currentlyAvailable && data.personalModelId ? (
                      <Link
                        className="nb-btn nb-btn--secondary nb-btn--sm"
                        to={`/models?model_id=${encodeURIComponent(data.personalModelId)}`}
                        onClick={onClose}
                      >
                        {t('user.core.preflight.goBindSource')}
                      </Link>
                    ) : null}
                  </div>
                </li>
              </ul>
            ) : null}
            <Note tone="info">{t('user.core.preflight.readOnlyNote')}</Note>
          </section>

          <section className="api-preflight-section" aria-label={t('user.core.clientPresets.groupLabel')}>
            <h3 className="api-preflight-heading">{t('user.core.clientPresets.groupLabel')}</h3>
            <ClientSetupPresets modelName={modelName} modelTypes={effectiveTypes} />
          </section>

          <div className="nb-actions">
            <Link
              className="nb-btn nb-btn--primary"
              to={`/debug?model=${encodeURIComponent(modelName)}`}
              onClick={onClose}
            >
              {t('user.core.preflight.openDebug')}
            </Link>
            <Link className="nb-btn nb-btn--secondary" to="/keys#client" onClick={onClose}>
              {t('user.core.preflight.openKeys')}
            </Link>
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
