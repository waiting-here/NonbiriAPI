import { Suspense, use, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CopyValue } from '@shared/components/CopyValue';
import { Button, Fold, Sheet, Tabs } from '@shared/components/ui';
import { ModelTypePath } from '@shared/components/ModelTypePath';
import { MODEL_TYPE_LABEL_KEYS, type ModelType } from '@shared/modelTypes';
import { Link } from 'react-router';
import { ClientSetupPresets } from './ClientSetupPresets';
import { useModelPreflight } from './modelPreflight';
import { ModelPreflightChecks } from './ModelPreflightChecks';
import { RequestExample } from './RequestExample';
import { debugTarget, useSetupReturn } from './setupReturn';
import { CoreErrorPanel, CoreLoading } from './components';
import type { CatalogView, ClientModel, ModelBrowserProps, Source } from './ClientModelBrowser';

let browserChunk: Promise<typeof import('./ClientModelBrowser') | undefined> | undefined;
function loadModelBrowser() {
  browserChunk ??= import('./ClientModelBrowser').catch(() => {
    browserChunk = undefined;
    return undefined;
  });
  return browserChunk;
}

function ModelBrowserContent({
  module,
  retry,
  ...props
}: ModelBrowserProps & { module: ReturnType<typeof loadModelBrowser>; retry: () => void }) {
  const loaded = use(module);
  if (!loaded) return <CoreErrorPanel compact error={null} onRetry={retry} />;
  const ModelBrowser = loaded.default;
  return <ModelBrowser {...props} />;
}

const initialView: CatalogView = { page: '1', pageSize: 10, query: '', draft: '' };

function ModelUsage({
  open,
  model,
  accountId,
  remember,
}: {
  open: boolean;
  model: ClientModel;
  accountId: string;
  remember: ReturnType<typeof useSetupReturn>['remember'];
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<ModelType | undefined>(model.type);
  const preflight = useModelPreflight(accountId, open ? model.name : undefined, selected);
  const data = preflight.error ? undefined : preflight.data;
  const types = data?.modelTypes ?? model.types;
  const type = selected ?? data?.usableTypes[0] ?? types[0];
  return (
    <>
      <ul className="api-model-paths">
        {types.map((supported) => (
          <li key={supported}>
            <span>
              {t(MODEL_TYPE_LABEL_KEYS[supported])}
              {data &&
                !data.usableTypes.includes(supported) &&
                ' · ' + t('user.core.preflight.statusUnavailable')}
            </span>
            <ModelTypePath type={supported} />
          </li>
        ))}
      </ul>
      <ModelPreflightChecks inline preflight={preflight} selected={selected} currentType={type} />
      <RequestExample
        showPath={false}
        showSampling={false}
        name={model.name}
        types={types}
        type={type}
        onChange={setSelected}
        data={data}
      />
      {type && types.includes(type) && (
        <Link
          to={debugTarget(model.name, type)}
          className="nb-btn nb-btn--secondary"
          state={{ fromSetup: true }}
          onClick={() => remember({ name: model.name, types, type })}
        >
          {t('user.core.preflight.openDebug')}
        </Link>
      )}
    </>
  );
}

export function ClientModelField({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const [browserModule, setBrowserModule] = useState<ReturnType<typeof loadModelBrowser>>();
  const openBrowser = () => setBrowserModule(loadModelBrowser());
  const [source, setSource] = useState<Source>('charity');
  const [views, setViews] = useState({ charity: initialView, own: initialView });
  const { saved, remember, clear } = useSetupReturn(accountId, 'keys');
  const [selected, setSelected] = useState<ClientModel | undefined>(saved);
  const [showAPIs, setShowAPIs] = useState(Boolean(saved));
  return (
    <div className="api-client-row">
      <h3>{t('user.core.keys.modelName')}</h3>
      <div className="api-client-row__value">
        {selected ? (
          <div className="api-client-model">
            <CopyValue value={selected.name} label={selected.name} variant="secondary" />
          </div>
        ) : (
          <p className="nb-small nb-muted">{t('user.core.keys.modelHint')}</p>
        )}
        <div className="nb-actions">
          <Button type="button" aria-haspopup="dialog" onClick={openBrowser}>
            {t(selected ? 'user.core.keys.changeModel' : 'user.core.keys.showModelNames')}
          </Button>
        </div>
        {selected ? (
          <>
            <ClientSetupPresets modelName={selected.name} modelTypes={selected.types} />
            <Fold
              plain
              lazy
              key={selected.name}
              open={showAPIs}
              onOpenChange={setShowAPIs}
              title={t('user.core.keys.supportedPaths')}
              summary={t('user.core.keys.preflightSummary')}
            >
              <ModelUsage
                open={showAPIs}
                model={selected}
                accountId={accountId}
                remember={remember}
              />
            </Fold>
          </>
        ) : null}
      </div>
      <Sheet
        open={Boolean(browserModule)}
        title={t('user.core.keys.showModelNames')}
        description={t('user.core.keys.pickerHelp')}
        closeLabel={t('common.close')}
        onClose={() => setBrowserModule(undefined)}
      >
        <Tabs<Source>
          value={source}
          label={t('user.core.keys.modelSource')}
          onChange={setSource}
          tabs={[
            { value: 'charity', label: t('user.core.keys.charityModels') },
            { value: 'own', label: t('user.core.keys.ownModels') },
          ]}
        >
          <Suspense fallback={<CoreLoading compact />}>
            {browserModule ? (
              <ModelBrowserContent
                module={browserModule}
                retry={openBrowser}
                key={source}
                accountId={accountId}
                source={source}
                view={views[source]}
                selected={selected}
                updateView={(changes) =>
                  setViews((current) => ({
                    ...current,
                    [source]: { ...current[source], ...changes },
                  }))
                }
                onChoose={(model) => {
                  clear();
                  setShowAPIs(false);
                  setSelected(model);
                  setBrowserModule(undefined);
                }}
              />
            ) : null}
          </Suspense>
        </Tabs>
      </Sheet>
    </div>
  );
}
