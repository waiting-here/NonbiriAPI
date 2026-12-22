import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Amount } from '@shared/components/Amount';
import { CopyValue } from '@shared/components/CopyValue';
import { SamplingPolicyNotice } from '@shared/components/SamplingPolicy';
import { ModelTypesSummary } from '@shared/components/ModelTypesField';
import { Note, Sheet, StatusBadge } from '@shared/components/ui';
import { MODEL_TYPE_LABEL_KEYS, type ModelType } from '@shared/modelTypes';
import { formatLevelRanges } from '@shared/utils/levels';
import { ClientSetupPresets } from './ClientSetupPresets';
import { CoreErrorPanel, CoreLoading } from './components';
import { useModelPreflight } from './modelPreflight';
import { RequestExample } from './RequestExample';
import { debugTarget, useSetupReturn } from './setupReturn';
import './api-access.css';

interface SheetProps {
  open: boolean;
  onClose: () => void;
  accountId?: string;
  modelName: string | null;
  modelTypes?: readonly ModelType[];
  initialType?: ModelType;
}

export function ModelPreflightSheet(props: SheetProps) {
  const { saved, remember, clear } = useSetupReturn(props.accountId, 'preflight');
  const resume = props.open ? undefined : saved;
  const name = resume?.name ?? props.modelName;
  const open = Boolean((resume || props.open) && name);
  const type = resume?.type ?? props.initialType;
  return (
    <Preflight
      key={JSON.stringify([props.accountId, open, name, type])}
      {...props}
      open={open}
      modelName={name}
      modelTypes={resume?.types ?? props.modelTypes}
      initialType={type}
      resumeCurl={Boolean(resume)}
      remember={remember}
      onClose={() => {
        clear();
        props.onClose();
      }}
    />
  );
}

function Preflight({
  open,
  onClose,
  accountId,
  modelName,
  modelTypes,
  initialType,
  resumeCurl,
  remember,
}: SheetProps & { resumeCurl: boolean; remember: ReturnType<typeof useSetupReturn>['remember'] }) {
  const { t, i18n } = useTranslation();
  const [selected, setSelected] = useState(initialType);
  const active = open && Boolean(modelName);
  const preflight = useModelPreflight(
    accountId,
    active ? (modelName ?? undefined) : undefined,
    selected,
  );
  const data = preflight.error ? undefined : preflight.data;
  const missingReserve =
    (data?.pricingMode === 'per_token' || data?.pricingMode === 'per_search_unit') &&
    data.requiredMilli === 0;
  const effectiveTypes = data?.modelTypes ?? modelTypes ?? [];
  const currentType = selected ?? data?.usableTypes[0] ?? effectiveTypes[0];
  const mismatch = selected && data?.found && !data.requestedTypeSupported;
  const partial =
    !selected && data?.currentlyAvailable && data.usableTypes.length < data.modelTypes.length;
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
            {effectiveTypes.length > 0 && <ModelTypesSummary value={effectiveTypes} />}
          </div>

          <section
            className="api-preflight-section"
            aria-label={t('user.core.preflight.checksTitle')}
          >
            <h3 className="api-preflight-heading">{t('user.core.preflight.checksTitle')}</h3>
            {preflight.isPending ? (
              <CoreLoading compact />
            ) : preflight.error ? (
              <CoreErrorPanel
                compact
                error={preflight.error}
                onRetry={() => void preflight.refetch()}
              />
            ) : data && !data.found ? (
              <Note tone="warn">{t('user.core.preflight.supplyNotFound')}</Note>
            ) : data ? (
              <ul className="api-preflight-list">
                <li className="api-preflight-item">
                  <div className="api-preflight-item__main">
                    <strong>{t('user.core.preflight.callerKeyLabel')}</strong>
                    <span className="nb-small nb-muted">
                      {data.hasCallerKey && data.callerKeyDisplay
                        ? t('user.core.preflight.callerKeyReady', {
                            display: data.callerKeyDisplay,
                          })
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
                      <Link
                        className="nb-btn nb-btn--secondary nb-btn--sm"
                        to="/keys"
                        onClick={onClose}
                      >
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
                      <Link
                        className="nb-btn nb-btn--secondary nb-btn--sm"
                        to="/"
                        onClick={onClose}
                      >
                        {t('user.core.preflight.goCheckin')}
                      </Link>
                    ) : null}
                  </div>
                </li>

                <li className="api-preflight-item">
                  <div className="api-preflight-item__main">
                    <strong>
                      {t('user.core.preflight.supplyLabel')}
                      {selected && ' · ' + t(MODEL_TYPE_LABEL_KEYS[selected])}
                    </strong>
                    {data.usableTypes.length > 0 && (
                      <span className="nb-small">
                        {t('user.charity.catalog.canUse')} ·{' '}
                        {data.usableTypes
                          .map((item) => t(MODEL_TYPE_LABEL_KEYS[item]))
                          .join(levelSeparator)}
                      </span>
                    )}
                    <span className="nb-small nb-muted">
                      {mismatch
                        ? t('user.core.keys.unsupportedExample')
                        : data.availability === 'available'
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
                        partial
                          ? 'warn'
                          : data.currentlyAvailable
                            ? 'ok'
                            : data.availability === 'not_found' ||
                                data.availability === 'model_disabled'
                              ? 'bad'
                              : 'warn'
                      }
                    >
                      {partial
                        ? t('user.charity.catalog.partial')
                        : data.currentlyAvailable
                          ? t('user.core.common.available')
                          : t('user.core.preflight.statusUnavailable')}
                    </StatusBadge>
                    {data.scope === 'personal' &&
                    !data.currentlyAvailable &&
                    data.personalModelId ? (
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
            {data?.found &&
              !mismatch &&
              (currentType === 'chat_completions' || currentType === 'responses') && (
                <SamplingPolicyNotice enabled={data.autoIgnore} />
              )}
            <Note tone="info">{t('user.core.preflight.readOnlyNote')}</Note>
          </section>

          <section
            className="api-preflight-section"
            aria-label={t('user.core.clientPresets.groupLabel')}
          >
            <h3 className="api-preflight-heading">{t('user.core.clientPresets.groupLabel')}</h3>
            <ClientSetupPresets
              modelName={modelName}
              modelTypes={effectiveTypes}
              resumeCurl={resumeCurl}
              example={
                <RequestExample
                  showSampling={false}
                  name={modelName}
                  types={effectiveTypes}
                  type={currentType}
                  onChange={setSelected}
                  data={data}
                />
              }
            />
          </section>

          <div className="nb-actions">
            {currentType && effectiveTypes.includes(currentType) && (
              <Link
                className="nb-btn nb-btn--primary"
                to={debugTarget(modelName, currentType)}
                state={{ fromSetup: true }}
                onClick={() =>
                  remember({ name: modelName, types: effectiveTypes, type: currentType })
                }
              >
                {t('user.core.preflight.openDebug')}
              </Link>
            )}
            <Link className="nb-btn nb-btn--secondary" to="/keys#client" onClick={onClose}>
              {t('user.core.preflight.openKeys')}
            </Link>
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
