import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { CopyValue } from '@shared/components/CopyValue';
import { ModelTypesSummary } from '@shared/components/ModelTypesField';
import { Sheet } from '@shared/components/ui';
import type { ModelType } from '@shared/modelTypes';
import { ModelPreflightChecks } from './ModelPreflightChecks';
import { ClientSetupPresets } from './ClientSetupPresets';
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
  const { t } = useTranslation();
  const [selected, setSelected] = useState(initialType);
  const active = open && Boolean(modelName);
  const preflight = useModelPreflight(
    accountId,
    active ? (modelName ?? undefined) : undefined,
    selected,
  );
  const data = preflight.error ? undefined : preflight.data;
  const effectiveTypes = data?.modelTypes ?? modelTypes ?? [];
  const currentType = selected ?? data?.usableTypes[0] ?? effectiveTypes[0];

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

          <ModelPreflightChecks
            preflight={preflight}
            selected={selected}
            currentType={currentType}
            onClose={onClose}
          />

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
