import { SamplingPolicySummary } from '@shared/components/SamplingPolicy';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { isAISDKGateway } from '@shared/operations/connectorPolicy';
import { CloudflareProxySummary } from '@shared/components/CloudflareProxyField';
import { RequestAdaptationEditor } from '@shared/components/RequestAdaptationEditor';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { CopyValue } from '@shared/components/CopyValue';
import { ModelCallName } from '@shared/components/ModelCallName';
import { ModelTypesSummary } from '@shared/components/ModelTypesField';
import { PageHeader } from '@shared/components/States';
import { TransportRuleSummary } from '@shared/components/TransportRuleField';
import { SectionTabs } from '../../components/SectionTabs';
import {
  DataTable,
  Fold,
  MoreMenu,
  Segmented,
  Sheet,
  Tabs,
  type DataColumn,
} from '@shared/components/ui';
import { PagePagination } from '@shared/operations/PagePagination';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useSearchState } from '@shared/operations/useSearchState';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { isNotFoundError } from '@shared/query/http';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { modelListReturnPath } from '@shared/operations/listReturn';
import { useTranslation } from 'react-i18next';
import { deleteModel, getModel } from './api';
import { CoreEmpty, CoreErrorPanel, CoreLoading, PendingCheck } from './components';
import { useRemovalReview } from './useRemovalReview';
import { useCoreCopy } from './copy';
import { useNumberedModels } from './modelNumberedQueries';
import { advancedHelpKey, useModelText } from './models/copy';
import { validateResourceId } from './normalizers';
import {
  coreKeys,
  storeConfirmedResource,
  invalidateResourceDependents,
  useBindings,
  useCoreSession,
  useModel,
} from './queries';
import { FilteredResourceEmpty, ResourceFilterBar } from './ResourceFilterControls';
import { ManualCatalog } from './connections/ManualCatalog';
import { ServiceModelSetup } from './connections/ServiceModelSetup';
import { ModelPreflightSheet } from './ModelPreflightSheet';
import type { Endpoint, EndpointKey, Model, UserProfile } from './types';
import { useResourceFilters, useResourceListScroll } from './useResourceFilters';

import {
  asNotice,
  isAccessLoss,
  type PermissionLoss,
  type VisibleOutcome,
} from './models/feedback';
import { ModelEditor, ModelRoleSummary } from './models/ModelEditor';
import { PreviewSources } from './models/RoutePreview';
import { ModelSources } from './models/ModelSources';

function selectedModelID(searchParams: URLSearchParams): string | null {
  const values = searchParams.getAll('model_id');
  if (values.length !== 1 || !values[0]) return null;
  try {
    return validateResourceId(values[0], 'model id');
  } catch {
    return null;
  }
}

function ModelDetail({
  accountId,
  modelId,
  onBack,
  onDeleted,
  focusSources = false,
}: {
  accountId: string;
  modelId: string;
  focusSources?: boolean;
  onBack: () => void;
  onDeleted: () => void;
}) {
  const { t } = useCoreCopy();
  const { t: sharedText } = useTranslation();
  const textModel = useModelText();
  const [detailParams, setDetailParams] = useSearchState();
  const activeTab: 'sources' | 'adaptation' =
    detailParams.get('model_tab') === 'adaptation' ? 'adaptation' : 'sources';
  const [adaptationVisited, setAdaptationVisited] = useState(activeTab === 'adaptation');
  const setActiveTab = (nextTab: 'sources' | 'adaptation') => {
    if (nextTab === 'adaptation') setAdaptationVisited(true);
    setDetailParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('model_tab');
        if (nextTab !== 'sources') next.set('model_tab', nextTab);
        return next;
      },
      { replace: true },
    );
  };
  const [sourceFocusPending, setSourceFocusPending] = useState(focusSources);
  const queryClient = useQueryClient();
  const model = useModel(accountId, modelId);
  // ModelSources owns this complete query; observe its cache without another read.
  const bindings = useBindings(accountId, modelId, false);
  const targetConnectors = bindings.data?.bindings.flatMap((binding) =>
    binding.targets.map((target) => target.connector_type),
  );
  const connectorType = targetConnectors?.[0];
  const adaptationConnectorType =
    connectorType && targetConnectors?.every((value) => value === connectorType)
      ? connectorType
      : undefined;
  const gatewayCacheDefaults = Boolean(
    targetConnectors?.length && targetConnectors.every(isAISDKGateway),
  );
  const [editing, setEditing] = useState<Model | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const removal =
    useRemovalReview<
      Pick<Model, 'full_name' | 'revision' | 'binding_revision' | 'binding_count'>
    >();
  // A fresh source list can arrive independently of the model settings.
  const newerSources =
    model.data &&
    bindings.data &&
    BigInt(bindings.data.binding_revision) > BigInt(model.data.binding_revision)
      ? bindings.data
      : undefined;
  const bindingRevision = newerSources?.binding_revision ?? model.data?.binding_revision;
  const permissionScope = `${accountId}\u0000${modelId}`;
  const [permissionLost, setPermissionLost] = useState<PermissionLoss | null>(null);
  const operation = useRetainedOperation<
    { expectedRevision: string; expectedBindingRevision: string },
    void
  >(
    async (intent, key, context) => {
      await deleteModel(
        modelId,
        intent.expectedRevision,
        intent.expectedBindingRevision,
        { idempotencyKey: key, actionId: key },
        context.signal,
      );
    },
    async (intent, error, context) => {
      let retryAllowed = false;
      let deleted = !error;
      if (error) {
        try {
          const current = await getModel(modelId, context.signal);
          context.assertCurrent();
          retryAllowed =
            current.revision === intent.expectedRevision &&
            current.binding_revision === intent.expectedBindingRevision;
          if (!retryAllowed) {
            removal.markChanged();
            storeConfirmedResource(queryClient, coreKeys.model(accountId, modelId), current);
          }
        } catch (caught) {
          if (isNotFoundError(caught)) deleted = true;
          else throw caught;
        }
      }
      context.assertCurrent();
      void invalidateResourceDependents(
        queryClient,
        accountId,
        !deleted && !retryAllowed ? { queryKeys: [coreKeys.bindings(accountId, modelId)] } : {},
      );
      if (deleted) {
        context.commit(onDeleted);
        if (error) return { operationConfirmed: true };
      }
      return { retryAllowed };
    },
    ['user', 'core'],
    {
      clearSecrets: () => {
        removal.close();
        setEditing(null);
      },
    },
  );
  const busy = operation.isPending || operation.isChecking;
  const outcome: VisibleOutcome =
    operation.outcome === 'unknown' || operation.outcome === 'conflict'
      ? operation.outcome
      : operation.outcome === 'failed'
        ? 'error'
        : null;
  const reconciliationRequired = operation.outcome === 'refresh-failed';
  const replayAttempt = operation.outcome === 'unknown' ? (operation.variables ?? null) : null;
  const removalChanged = Boolean(
    removal.changed ||
    operation.outcome === 'conflict' ||
    (removal.target &&
      (removal.target.revision !== model.data?.revision ||
        removal.target.binding_revision !== bindingRevision)),
  );
  const remove = async () => {
    if (!removal.open || !removal.target || busy || removalChanged) return;
    if (reconciliationRequired) {
      await operation.refresh();
      return;
    }
    if (replayAttempt) {
      if (await operation.checkForRetry())
        await operation.mutateAsync(replayAttempt).catch(() => undefined);
      return;
    }
    await operation
      .mutateAsync({
        expectedRevision: removal.target.revision,
        expectedBindingRevision: removal.target.binding_revision,
      })
      .catch(() => undefined);
  };

  const accessLossError =
    (permissionLost?.scope === permissionScope ? permissionLost.error : null) ??
    (isAccessLoss(model.error) ? model.error : null);
  const back = (
    <button type="button" className="nb-btn nb-btn--ghost" onClick={onBack}>
      {t('common.back')}
    </button>
  );

  if (accessLossError)
    return (
      <div className="page page--detail core-page core-stack models-workspace">
        <PageHeader title={t('models.detailTitle')} back={back} />
        <CoreErrorPanel error={accessLossError} />
      </div>
    );
  if (model.isPending && !model.data)
    return (
      <div className="page page--detail core-page core-stack models-workspace">
        <PageHeader title={t('models.detailTitle')} back={back} />
        <CoreLoading />
      </div>
    );
  if (!model.data)
    return (
      <div className="page page--detail core-page core-stack models-workspace">
        <PageHeader title={t('models.detailTitle')} back={back} />
        <CoreErrorPanel
          error={model.error ?? new Error('The model details are unavailable.')}
          onRetry={() => void model.refetch()}
        />
      </div>
    );

  return (
    <div className="page page--detail core-page core-stack models-workspace">
      <PageHeader
        className="model-detail-heading"
        title={<ModelCallName value={model.data.full_name} />}
        back={back}
        actions={
          <div className="nb-actions model-detail-actions">
            <CopyValue
              value={model.data.full_name}
              label={textModel('callName')}
              showValue={false}
              variant="secondary"
            />
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              onClick={() => setPreflightOpen(true)}
            >
              {sharedText('user.core.preflight.openAction')}
            </button>
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={reconciliationRequired || Boolean(replayAttempt)}
              onClick={() => setEditing(model.data ?? null)}
            >
              {t('models.editModel')}
            </button>
            <MoreMenu
              label={sharedText('user.modelDetail.moreActions')}
              triggerClassName=""
              items={[
                {
                  label: t('models.deleteModel'),
                  danger: true,
                  disabled: busy || reconciliationRequired || Boolean(replayAttempt),
                  onSelect: () => {
                    if (!model.data || replayAttempt || busy) return;
                    operation.reset();
                    removal.begin({
                      full_name: model.data.full_name,
                      revision: model.data.revision,
                      binding_revision: bindingRevision ?? model.data.binding_revision,
                      binding_count: newerSources
                        ? String(newerSources.bindings.length)
                        : model.data.binding_count,
                    });
                  },
                },
              ]}
            />
          </div>
        }
      />
      <ModelPreflightSheet
        open={preflightOpen}
        onClose={() => setPreflightOpen(false)}
        accountId={accountId}
        modelName={model.data.full_name}
        modelTypes={model.data.model_types}
      />
      <Sheet
        open={editing !== null}
        size="lg"
        title={t('models.editModel')}
        closeLabel={sharedText('common.close')}
        onClose={() => setEditing(null)}
      >
        {editing ? (
          <ModelEditor
            accountId={accountId}
            key={editing.revision}
            initial={editing}
            inSheet
            onCancel={() => setEditing(null)}
            onSaved={() => setEditing(null)}
            onCapabilityLoss={(error) => setPermissionLost({ scope: permissionScope, error })}
          />
        ) : null}
      </Sheet>
      {!removal.open && (outcome || reconciliationRequired) ? (
        <div className="nb-stack nb-stack--sm">
          {replayAttempt ? (
            <>
              <PendingCheck operation={operation} />
              <div>
                <button
                  type="button"
                  className="nb-btn nb-btn--danger-outline"
                  disabled={busy}
                  onClick={removal.reopen}
                >
                  {t('models.deleteModel')}
                </button>
              </div>
            </>
          ) : (
            asNotice(
              outcome,
              () => void (operation.isSuccess ? operation.refresh() : operation.check()),
              busy,
              reconciliationRequired,
            )
          )}
        </div>
      ) : null}
      <div className="core-card personal-model-summary-bar">
        <div className="nb-inline">
          <dl className="nb-facts nb-facts--inline" aria-label={textModel('settingsSummary')}>
            <div>
              <dt>{t('models.strategy')}</dt>
              <dd>
                {model.data.route_strategy === 'ordered'
                  ? textModel('orderedSummary')
                  : model.data.route_strategy === 'cache_balanced'
                    ? textModel('balancedSummary')
                    : model.data.route_strategy === 'random'
                      ? textModel('randomSummary')
                      : model.data.route_strategy}
                {model.data.silent_retry ? ` · ${textModel('retrySummary')}` : ''}
              </dd>
            </div>
            <CloudflareProxySummary
              enabled={model.data.cloudflare_proxy_enabled}
              mode={model.data.cloudflare_proxy_mode}
            />
          </dl>
          <Link className="nb-btn nb-btn--ghost nb-btn--sm" to="/keys#client">
            {textModel('clientValue')}
          </Link>
        </div>
        <ModelTypesSummary value={model.data.model_types} />
      </div>
      <Tabs<'sources' | 'adaptation'>
        label={sharedText('user.modelDetail.sectionsLabel')}
        value={activeTab}
        onChange={setActiveTab}
        tabs={[
          { value: 'sources', label: sharedText('user.modelDetail.tabSources') },
          { value: 'adaptation', label: sharedText('user.modelDetail.tabAdaptation') },
        ]}
      >
        <div hidden={activeTab !== 'sources'} className="nb-stack">
          <ModelSources
            accountId={accountId}
            model={model.data}
            focusSearch={sourceFocusPending}
            onSearchFocused={() => setSourceFocusPending(false)}
            strategy={model.data.route_strategy}
          />
        </div>
        <div hidden={activeTab !== 'adaptation'} className="nb-stack">
          {adaptationVisited || activeTab === 'adaptation' ? (
            <RequestAdaptationEditor
              key={`${accountId}:${model.data.id}`}
              url={'/api/models/' + model.data.id + '/request-adaptation'}
              scope="personal-model"
              connectorType={adaptationConnectorType}
              gatewayCacheDefaults={gatewayCacheDefaults}
              editable={!reconciliationRequired && !replayAttempt}
            />
          ) : null}
          {activeTab === 'adaptation' && editing === null ? (
            <Fold
              defaultOpen
              title={textModel('advanced')}
              summary={textModel(advancedHelpKey(model.data.model_types))}
            >
              <dl className="core-detail-list">
                <div>
                  <dt>{t('models.silentRetry')}</dt>
                  <dd>{model.data.silent_retry ? t('common.yes') : t('common.no')}</dd>
                </div>
                {model.data.model_types.includes('chat_completions') ||
                model.data.model_types.includes('responses') ? (
                  <>
                    <TransportRuleSummary value={model.data.transport_rule} />
                    {model.data.auto_ignore_unsupported_parameters !== undefined && (
                      <div>
                        <dt>{sharedText('samplingPolicy.label')}</dt>
                        <dd>
                          {model.data.auto_ignore_unsupported_parameters
                            ? t('common.yes')
                            : t('common.no')}
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>{t('models.flattenTools')}</dt>
                      <dd>{model.data.flatten_tool_calls ? t('common.yes') : t('common.no')}</dd>
                    </div>
                  </>
                ) : null}
              </dl>
              {model.data.model_types.includes('chat_completions') ||
              model.data.model_types.includes('responses') ? (
                <ModelRoleSummary policy={model.data.role_policy} />
              ) : null}
            </Fold>
          ) : null}
        </div>
      </Tabs>
      <ConfirmDialog
        open={removal.open}
        title={t('models.deleteModelTitle')}
        description={
          <div className="nb-stack nb-stack--sm">
            <strong>{textModel('deleteHelp', { name: removal.target?.full_name ?? '' })}</strong>
            {removal.target && removal.target.binding_count !== '0' && (
              <span>{t('models.deleteModelBody', { total: removal.target.binding_count })}</span>
            )}
          </div>
        }
        confirmLabel={replayAttempt ? t('common.retrySame') : t('models.deleteModel')}
        danger
        busy={busy}
        confirmDisabled={removalChanged}
        onCancel={() => {
          if (busy) return;
          const keep = Boolean(replayAttempt && !removalChanged);
          if (!keep) operation.reset();
          removal.close(keep);
        }}
        onConfirm={() => void remove()}
      >
        {removalChanged ? (
          <p className="core-inline-warning" role="alert">
            {t('common.removeChanged')}
          </p>
        ) : replayAttempt ? (
          <PendingCheck operation={operation} />
        ) : (
          asNotice(outcome, () => void operation.refresh(), busy, reconciliationRequired)
        )}
      </ConfirmDialog>
    </div>
  );
}

export function ModelsWorkspace({ user }: { user: UserProfile }) {
  const location = useLocation();
  const navigate = useNavigate();
  const returnTo = modelListReturnPath(location.state);
  const { t } = useCoreCopy();
  const { t: sharedText } = useTranslation();
  const textModel = useModelText();
  const [sourceFocusId, setSourceFocusId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const session = useCoreSession(false);
  const [searchParams, setSearchParams] = useSearchState();
  const [creating, setCreating] = useState(false);
  const [createMode, setCreateMode] = useState<'batch' | 'custom'>('batch');
  const [batchPickerOpen, setBatchPickerOpen] = useState(false);
  const [batchSource, setBatchSource] = useState<{ entry: Endpoint; key: EndpointKey } | null>(
    null,
  );
  const [preflightModel, setPreflightModel] = useState<Model | null>(null);
  const [creationVersion, setCreationVersion] = useState(0);
  const [permissionLost, setPermissionLost] = useState<PermissionLoss | null>(null);
  const deletedModelRef = useRef<{ accountId: string; id: string } | null>(null);
  const selectedModelId = selectedModelID(searchParams);
  useEffect(() => {
    const deletedModel = deletedModelRef.current;
    if (
      !deletedModel ||
      (deletedModel.accountId === user.id && deletedModel.id === selectedModelId)
    )
      return;
    // The detail has unmounted before eviction, so its observer cannot start
    // another request for a model whose deletion has already been confirmed.
    for (const queryKey of [
      coreKeys.model(deletedModel.accountId, deletedModel.id),
      coreKeys.bindings(deletedModel.accountId, deletedModel.id),
      coreKeys.candidatesRoot(deletedModel.accountId, deletedModel.id),
    ])
      queryClient.removeQueries({ queryKey, type: 'inactive' });
    deletedModelRef.current = null;
  }, [queryClient, selectedModelId, user.id]);
  const scopeReady = !session.error && session.data?.accountId === user.id;
  const filters = useResourceFilters('models', user.id);
  const pager = useUrlPagePager({
    station: 'user',
    listType: 'models',
    scopeKey: user.id,
    scopeReady,
    resetKey: filters.identity,
    pageParam: 'page',
    pageSizeParam: 'page_size',
  });
  const models = useNumberedModels(
    user.id,
    { page: pager.page, pageSize: pager.pageSize },
    scopeReady && !selectedModelId && !filters.blocked,
    filters.filters,
  );
  useResourceListScroll(
    user.id,
    !filters.blocked && Boolean(models.data) && !models.isPlaceholderData,
    !selectedModelId,
  );
  const accessLossError =
    (permissionLost?.scope === user.id ? permissionLost.error : null) ??
    (!filters.blocked && isAccessLoss(models.error) ? models.error : null);

  const setSelectedModelID = (modelId: string | null) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('model_id');
      next.delete('model_tab');
      if (modelId) next.set('model_id', modelId);
      return next;
    });
  };

  const columns: DataColumn<Model>[] = [
    {
      key: 'name',
      header: textModel('callName'),
      cell: 'title',
      render: (model) => (
        <>
          <button
            type="button"
            className="model-name-link core-mono"
            title={model.full_name}
            disabled={models.isFetching || Boolean(models.error)}
            onClick={() => setSelectedModelID(model.id)}
          >
            <ModelCallName value={model.full_name} />
          </button>
          <CopyValue value={model.full_name} label={model.full_name} showValue="on-failure" />
          <ModelTypesSummary value={model.model_types} />
          <SamplingPolicySummary
            enabled={model.auto_ignore_unsupported_parameters}
            types={model.model_types}
          />
          <span className="nb-sub">
            {model.route_strategy === 'ordered'
              ? textModel('orderedSummary')
              : model.route_strategy === 'cache_balanced'
                ? textModel('balancedSummary')
                : model.route_strategy === 'random'
                  ? textModel('randomSummary')
                  : model.route_strategy}
            {model.silent_retry ? ` · ${textModel('retrySummary')}` : ''}
          </span>
        </>
      ),
    },
    {
      key: 'sources',
      header: sharedText('user.models.sourcePath'),
      mobileLabel: textModel('sources'),
      cell: 'meta',
      render: (model) =>
        model.binding_count === '0' ? null : (
          <span className="model-source-preview">
            {model.browse?.preview.length ? (
              <PreviewSources preview={model.browse.preview} />
            ) : null}
            <span className="nb-sub">
              {model.browse
                ? textModel('sourceCount', {
                    total: model.binding_count,
                    available: model.browse.available_binding_count,
                  })
                : textModel('sourceTotal', { total: model.binding_count })}
            </span>
          </span>
        ),
    },
    {
      key: 'status',
      header: textModel('status'),
      cell: 'status',
      render: (model) => {
        const state =
          model.binding_count === '0'
            ? 'unconfigured'
            : !model.browse
              ? 'unknown'
              : model.browse.available_binding_count === '0'
                ? 'unavailable'
                : 'available';
        return (
          <span
            className={`nb-badge nb-badge--${state === 'available' ? 'ok' : state === 'unavailable' ? 'bad' : 'plain'}`}
          >
            {state === 'available'
              ? t('common.available')
              : state === 'unknown'
                ? t('common.unknown')
                : t(`filters.${state}`)}
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: textModel('actions'),
      cell: 'action',
      align: 'action',
      render: (model) => (
        <div className="nb-actions">
          <button
            type="button"
            className="nb-btn nb-btn--secondary nb-btn--sm"
            disabled={models.isFetching || Boolean(models.error)}
            onClick={() => setPreflightModel(model)}
          >
            {sharedText('user.core.preflight.openAction')}
          </button>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={models.isFetching || Boolean(models.error)}
            onClick={() => setSelectedModelID(model.id)}
          >
            {textModel('open')}
          </button>
        </div>
      ),
    },
  ];
  if (!scopeReady) {
    return (
      <div className="page page--workspace core-page models-workspace">
        {session.error ? <CoreErrorPanel error={session.error} /> : <CoreLoading />}
      </div>
    );
  }

  if (selectedModelId) {
    return (
      <ModelDetail
        key={`${user.id}:${selectedModelId}`}
        accountId={user.id}
        modelId={selectedModelId}
        focusSources={sourceFocusId === selectedModelId}
        onBack={() =>
          returnTo === '/models'
            ? setSelectedModelID(null)
            : navigate(returnTo, { state: { resourceSession: location.state?.resourceSession } })
        }
        onDeleted={() => {
          deletedModelRef.current = { accountId: user.id, id: selectedModelId };
          setSearchParams((previous) => {
            if (selectedModelID(previous) !== selectedModelId) return previous;
            const next = new URLSearchParams(previous);
            next.delete('model_id');
            next.delete('model_tab');
            return next;
          });
        }}
      />
    );
  }

  if (accessLossError) {
    return (
      <div className="page page--workspace core-page core-stack models-workspace">
        <PageHeader
          icon="models"
          title={t('models.title')}
          description={textModel('description')}
        />
        <CoreErrorPanel error={accessLossError} />
      </div>
    );
  }

  return (
    <div className="page page--workspace core-page core-stack models-workspace">
      <PageHeader
        icon="models"
        title={t('models.title')}
        description={textModel('description')}
        actions={
          <button
            type="button"
            className="nb-btn nb-btn--primary"
            onClick={() => setCreating(true)}
          >
            {t('models.create')}
          </button>
        }
      />
      <SectionTabs group="own" />
      <Sheet
        open={creating}
        keepMounted
        size="lg"
        title={t('models.create')}
        closeLabel={t('common.cancel')}
        onClose={() => setCreating(false)}
      >
        <div className="nb-stack">
          <Segmented<'batch' | 'custom'>
            label={sharedText('user.core.modelsCreate.modeLabel')}
            value={createMode}
            onChange={setCreateMode}
            options={[
              { value: 'batch', label: sharedText('user.core.modelsCreate.batchTab') },
              { value: 'custom', label: sharedText('user.core.modelsCreate.customTab') },
            ]}
          />
          <div hidden={createMode !== 'batch'}>
            {!batchPickerOpen ? (
              <div className="nb-card nb-stack nb-stack--sm">
                <p className="nb-small nb-muted">
                  {sharedText('user.core.modelsCreate.batchIntro')}
                </p>
                <div className="nb-actions">
                  <button
                    type="button"
                    className="nb-btn nb-btn--primary"
                    onClick={() => setBatchPickerOpen(true)}
                  >
                    {sharedText('user.core.modelsCreate.chooseServiceKey')}
                  </button>
                  <Link
                    className="nb-btn nb-btn--secondary"
                    to="/endpoints"
                    onClick={() => setCreating(false)}
                  >
                    {sharedText('user.core.modelsCreate.goServices')}
                  </Link>
                  <button
                    type="button"
                    className="nb-btn nb-btn--ghost"
                    onClick={() => setCreating(false)}
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            ) : !batchSource ? (
              <div className="nb-stack">
                <ManualCatalog
                  accountId={user.id}
                  onPick={(entry, key) => setBatchSource({ entry, key })}
                />
              </div>
            ) : (
              <div className="nb-stack">
                <div className="nb-actions">
                  <button
                    type="button"
                    className="nb-btn nb-btn--secondary nb-btn--sm"
                    onClick={() => setBatchSource(null)}
                  >
                    {sharedText('common.connections.changeEntry')}
                  </button>
                </div>
                <ServiceModelSetup
                  accountId={user.id}
                  entry={batchSource.entry}
                  entryKey={batchSource.key}
                />
              </div>
            )}
          </div>
          <div hidden={createMode !== 'custom'}>
            <ModelEditor
              key={`${user.id}:${creationVersion}`}
              accountId={user.id}
              inSheet
              onCancel={() => setCreating(false)}
              onCapabilityLoss={(error) => setPermissionLost({ scope: user.id, error })}
              onSaved={(saved) => {
                setCreating(false);
                setCreateMode('batch');
                setBatchPickerOpen(false);
                setBatchSource(null);
                setCreationVersion((version) => version + 1);
                setSourceFocusId(saved.id);
                setSelectedModelID(saved.id);
              }}
            />
          </div>
        </div>
      </Sheet>
      <ModelPreflightSheet
        open={Boolean(preflightModel)}
        onClose={() => setPreflightModel(null)}
        accountId={user.id}
        modelName={preflightModel?.full_name ?? null}
        modelTypes={preflightModel?.model_types}
      />
      {!filters.blocked ? <QueryFeedback query={models} /> : null}
      {/* Filters are hidden until there is something to filter. */}
      {filters.active || (models.data && models.data.pagination.total_items !== '0') ? (
        <ResourceFilterBar control={filters} />
      ) : null}
      <div {...pager.results(t('models.title'))}>
        {filters.blocked ? null : models.isPending && !models.data ? (
          <CoreLoading />
        ) : models.error && !models.data ? (
          <CoreErrorPanel error={models.error} onRetry={() => void models.refetch()} />
        ) : models.data ? (
          <section className="core-card">
            {models.error ? (
              <CoreErrorPanel compact error={models.error} onRetry={() => void models.refetch()} />
            ) : null}
            {models.data.data.length === 0 && filters.active ? (
              <FilteredResourceEmpty control={filters} />
            ) : models.data.data.length === 0 ? (
              <CoreEmpty
                title={t('models.emptyTitle')}
                body={textModel('emptyBody')}
                action={
                  <Link className="nb-btn nb-btn--secondary" to="/endpoints?quickstart=1">
                    {textModel('addService')}
                  </Link>
                }
              />
            ) : (
              <DataTable
                caption={t('models.title')}
                columns={
                  models.data.data.some((row) => row.binding_count !== '0')
                    ? columns
                    : columns.filter((column) => column.key !== 'sources')
                }
                rows={models.data.data}
                rowKey={(model) => model.id}
                onRowClick={(model, event) => {
                  if (
                    !models.isFetching &&
                    !models.error &&
                    !(event.target as HTMLElement).closest('button,a,input,select,textarea,summary')
                  )
                    setSelectedModelID(model.id);
                }}
              />
            )}
            {models.data.data.length ? (
              <PagePagination
                metadata={models.data.pagination}
                {...pager.controls}
                busy={filters.changing || models.isFetching}
              />
            ) : null}
          </section>
        ) : (
          <CoreLoading />
        )}
      </div>
    </div>
  );
}
