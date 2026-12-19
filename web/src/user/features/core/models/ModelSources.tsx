import { SourcePath } from './RoutePreview';
import { defaultModelBindingServices } from '@shared/connections';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { NativeServicesField } from '@shared/components/NativeServicesField';
import type { NativeService } from '@shared/nativeServices';
import { BindingTargets } from '../connections/BindingTargets';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { FormActions, Fold, MoreMenu, Panel, PanelBody, PanelHead } from '@shared/components/ui';
import type { PageMetadata, PageSize } from '@shared/operations/pageNumbers';
import { PagePagination } from '@shared/operations/PagePagination';
import { usePagePager } from '@shared/operations/usePagePager';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useReducer, useState, type DragEvent } from 'react';
import { addBindings, deleteBinding, getBindings, orderBindings } from '../api';
import { CoreErrorPanel, CoreLoading, MutationNotice, PendingCheck } from '../components';
import { useCoreCopy } from '../copy';
import { getBindingCandidatesPage } from '../pageApi';
import {
  applyBindingsResponse,
  coreKeys,
  invalidateResourceDependents,
  useBindings,
} from '../queries';
import { isConflict, isOutcomeUnknown } from '../request';
import { resourceStatus, type ResourceStatus } from '../resourceOperation';
import { bindingDraftReducer, initialBindingDraftState } from '../stateMachines';
import type {
  Binding,
  BindingCandidate,
  BindingSelection,
  BindingsResponse,
  Model,
} from '../types';
import { useModelText } from './copy';
import { PersonalBindingPicker } from './PersonalBindingPicker';
import { useModelSourceVisit } from './modelSourceVisit';
import { boundIdentities, candidateIdentity, matchesBindingReceipt } from './bindingIdentity';
import { useBindingCopy } from './bindingCopy';

import { asNotice, isAccessLoss, type VisibleOutcome } from './feedback';

function BindingSelector({
  accountId,
  model,
  focusSearch = false,
  onSearchFocused,
}: {
  accountId: string;
  model: Model;
  focusSearch?: boolean;
  onSearchFocused?: () => void;
}) {
  const { t } = useCoreCopy();
  const copy = useBindingCopy();
  const queryClient = useQueryClient();
  const bindings = useBindings(accountId, model.id);
  const visit = useModelSourceVisit(accountId, model.id);
  const [selectionDetails, setSelectionDetails] = useState<Record<string, BindingCandidate>>(
    visit.restored?.details ?? {},
  );
  const [invalidSelection, setInvalidSelection] = useState(false);
  const [readAccessError, setReadAccessError] = useState<Error | null>(null);
  const [nativeSelections, setNativeSelections] = useState<Record<string, NativeService[]>>(
    visit.restored?.nativeServices ?? {},
  );
  const servicesFor = (id: string) => {
    const candidate = selectionDetails[id];
    return (
      nativeSelections[id] ??
      (candidate ? defaultModelBindingServices(candidate, model.model_types) : [])
    );
  };
  const [draft, dispatch] = useReducer(bindingDraftReducer, undefined, () => ({
    ...initialBindingDraftState(accountId, model.id, model.binding_revision),
    selections: visit.restored?.selections ?? [],
  }));
  const bindingsKnown = Boolean(bindings.data);
  useEffect(() => {
    const revision = bindings.data?.binding_revision;
    if (revision && revision !== draft.bindingRevision)
      dispatch({ type: 'authoritative', accountId, modelId: model.id, bindingRevision: revision });
  }, [accountId, bindings.data?.binding_revision, draft.bindingRevision, model.id]);
  const selected = useMemo(
    () => new Set(draft.selections.map(candidateIdentity)),
    [draft.selections],
  );
  const bound = useMemo(
    () => boundIdentities(bindings.data?.bindings ?? []),
    [bindings.data?.bindings],
  );
  const toggleCandidate = (candidate: BindingCandidate) => {
    if (!candidate.capabilities.can_bind) return;
    setSelectionDetails((current) => ({ ...current, [candidateIdentity(candidate)]: candidate }));
    dispatch({ type: 'toggle', accountId, modelId: model.id, candidate });
  };

  type Intent = { revision: string; selections: BindingSelection[] };
  const [bindingChanged, setBindingChanged] = useState(false);
  const publish = (response: BindingsResponse, intent: Intent) => {
    const bound = boundIdentities(response.bindings);
    for (const candidate of intent.selections)
      if (bound.has(candidateIdentity(candidate)))
        dispatch({ type: 'candidate-invalid', accountId, modelId: model.id, candidate });
    dispatch({
      type: 'authoritative',
      accountId,
      modelId: model.id,
      bindingRevision: response.binding_revision,
    });
  };
  const operation = useRetainedOperation<Intent, BindingsResponse>(
    async (intent, key, context) => {
      try {
        const response = await addBindings(
          model.id,
          intent.revision,
          intent.selections,
          { idempotencyKey: key, actionId: key },
          context.signal,
        );
        context.commit(() => {
          applyBindingsResponse(queryClient, accountId, model.id, response);
          publish(response, intent);
        });
        return response;
      } catch (error) {
        if (!isConflict(error) && !isOutcomeUnknown(error) && !isAccessLoss(error)) {
          let removed = false;
          for (const candidate of intent.selections) {
            const page = await getBindingCandidatesPage(
              model.id,
              { keyId: candidate.endpoint_key_id, query: candidate.upstream_model_id },
              { page: '1', pageSize: 100 },
              context.signal,
            );
            context.assertCurrent();
            if (
              page.pagination.total_pages === '1' &&
              !page.data.some((item) => candidateIdentity(item) === candidateIdentity(candidate))
            ) {
              removed = true;
              context.commit(() =>
                dispatch({ type: 'candidate-invalid', accountId, modelId: model.id, candidate }),
              );
            }
          }
          context.commit(() => setInvalidSelection(removed));
        }
        throw error;
      }
    },
    async (intent, error, context) => {
      let retryAllowed = false;
      let status: ResourceStatus | undefined;
      if (error && isOutcomeUnknown(error) && context.operationKey) {
        status = await resourceStatus(context.operationKey, context.signal);
        context.assertCurrent();
        retryAllowed = status.status === 'not_recorded';
      }
      // Successful writes already returned a complete snapshot, including
      // the follow-up GET for compact receipts. Re-read only on an error.
      const response = error ? await getBindings(model.id, context.signal) : undefined;
      if (response)
        context.commit(() => applyBindingsResponse(queryClient, accountId, model.id, response));
      await invalidateResourceDependents(queryClient, accountId, {
        queryKeys: [coreKeys.model(accountId, model.id)],
      });
      context.assertCurrent();
      if (
        response &&
        matchesBindingReceipt(status, model.id, intent.selections, response.bindings)
      ) {
        context.commit(() => publish(response, intent));
        return { operationConfirmed: true };
      } else if (status?.status === 'recorded') {
        // This write finished but was edited or removed. Let the user resolve
        // the conflict without replaying an already committed operation.
        context.commit(() => setBindingChanged(true));
      }
      return { retryAllowed };
    },
    ['user', 'core'],
    {
      clearSecrets: () => {
        setSelectionDetails({});
        dispatch({
          type: 'boundary',
          accountId,
          modelId: model.id,
          bindingRevision: model.binding_revision,
        });
      },
    },
  );
  const busy = operation.isPending || operation.isChecking;
  const operationStatus = bindingChanged
    ? 'conflict'
    : operation.outcome === 'failed'
      ? 'error'
      : operation.outcome;
  const replayAttempt = operationStatus === 'unknown' ? (operation.variables ?? null) : null;
  const reconcileAuthority = async () => {
    if (operationStatus === 'unknown') await operation.check();
    else if (operation.isSuccess) await operation.refresh();
    else await bindings.refetch();
  };
  const submit = async () => {
    setInvalidSelection(false);
    if (operation.outcome === 'refresh-failed') {
      await operation.refresh();
      return;
    }
    if (replayAttempt) {
      if (await operation.checkForRetry())
        await operation.mutateAsync(replayAttempt).catch(() => undefined);
      return;
    }
    if (!draft.selections.length) return;
    setBindingChanged(false);
    await operation
      .mutateAsync({
        revision: draft.bindingRevision,
        selections: draft.selections.map((candidate) => ({
          ...candidate,
          ...(!selectionDetails[candidateIdentity(candidate)]
            ? {}
            : { native_services: servicesFor(candidateIdentity(candidate)) }),
        })),
      })
      .catch(() => undefined);
  };

  const accessLossError =
    (isAccessLoss(operation.error) ? operation.error : null) ??
    (isAccessLoss(bindings.error) ? bindings.error : null) ??
    readAccessError;
  if (accessLossError) {
    return (
      <section className="core-card">
        <div className="core-card__header">
          <h2>{copy.addSources}</h2>
        </div>
        <CoreErrorPanel compact error={accessLossError} />
      </section>
    );
  }

  return (
    <section className="core-card">
      <div className="core-card__header">
        <h2>{copy.addSources}</h2>
      </div>
      <QueryFeedback query={bindings} />
      {bindings.isPending && !bindings.data ? <CoreLoading compact /> : null}
      {!bindings.data && bindings.error ? (
        <CoreErrorPanel compact error={bindings.error} onRetry={() => void bindings.refetch()} />
      ) : null}
      <PersonalBindingPicker
        key={`${accountId}:${model.id}`}
        accountId={accountId}
        modelId={model.id}
        selected={selected}
        bound={bound}
        onToggle={toggleCandidate}
        locked={!bindingsKnown || busy || Boolean(replayAttempt)}
        focusSearch={focusSearch}
        onSearchFocused={onSearchFocused}
        onAccessLoss={setReadAccessError}
        restoredView={visit.restored?.view}
        endpointState={visit.endpointState}
        onManage={(view) =>
          visit.remember(view, {
            selections: draft.selections,
            details: selectionDetails,
            nativeServices: nativeSelections,
          })
        }
      />
      <p className="nb-small nb-muted">{copy.selectedHelp}</p>
      <p className="core-muted">{t('models.selectedCount', { count: draft.selections.length })}</p>
      {draft.selections.length ? (
        <ul className="core-selection-list">
          {draft.selections.map((candidate) => {
            const detail = selectionDetails[candidateIdentity(candidate)];
            return (
              <li key={candidateIdentity(candidate)}>
                <div>
                  <strong>{candidate.upstream_model_id}</strong>
                  {detail ? (
                    <span>
                      {detail.endpoint_note || detail.endpoint_base_url} ·{' '}
                      {detail.endpoint_key_note} · {detail.endpoint_key_display_head}…
                      {detail.endpoint_key_display_tail}
                    </span>
                  ) : null}
                </div>
                {detail ? (
                  <Fold title={copy.calls}>
                    <NativeServicesField
                      options={detail.native_services}
                      value={servicesFor(candidateIdentity(candidate))}
                      onChange={(value) =>
                        setNativeSelections((previous) => ({
                          ...previous,
                          [candidateIdentity(candidate)]: value,
                        }))
                      }
                      disabled={busy || Boolean(replayAttempt)}
                    />
                  </Fold>
                ) : null}
                <button
                  type="button"
                  className="nb-btn nb-btn--ghost"
                  disabled={busy || Boolean(replayAttempt)}
                  onClick={() =>
                    dispatch({ type: 'candidate-invalid', accountId, modelId: model.id, candidate })
                  }
                >
                  {t('common.remove')}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {draft.selections.length ? (
        <button
          type="button"
          className="nb-btn nb-btn--ghost"
          disabled={busy || Boolean(replayAttempt)}
          onClick={() => {
            for (const candidate of draft.selections)
              dispatch({ type: 'candidate-invalid', accountId, modelId: model.id, candidate });
          }}
        >
          {copy.clear}
        </button>
      ) : null}
      {invalidSelection ? (
        <p className="core-inline-warning">{t('models.selectionInvalid')}</p>
      ) : null}
      {operationStatus === 'unknown' ? (
        <PendingCheck operation={operation} />
      ) : (
        <MutationNotice
          onCheck={() => void reconcileAuthority()}
          busy={busy}
          outcome={
            operationStatus === 'conflict' || operationStatus === 'error' ? operationStatus : null
          }
        />
      )}
      <FormActions>
        <span />
        <button
          type="button"
          className="nb-btn nb-btn--primary"
          disabled={
            !bindingsKnown ||
            busy ||
            (!replayAttempt &&
              (draft.selections.length === 0 ||
                draft.selections.some(
                  (candidate) =>
                    selectionDetails[candidateIdentity(candidate)] &&
                    !servicesFor(candidateIdentity(candidate)).length,
                )))
          }
          onClick={() => void submit()}
        >
          {busy
            ? t('common.working')
            : replayAttempt
              ? t('common.retrySame')
              : t('models.addSelected', { count: draft.selections.length })}
        </button>
      </FormActions>
    </section>
  );
}

function moveBinding(order: string[], from: number, to: number): string[] {
  if (from < 0 || to < 0 || from >= order.length || to >= order.length || from === to) return order;
  const next = [...order];
  const [item] = next.splice(from, 1);
  if (!item) return order;
  next.splice(to, 0, item);
  return next;
}

function localBindingPagination(
  totalItems: number,
  requestedPage: string,
  pageSize: PageSize,
): PageMetadata {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const requested = BigInt(requestedPage);
  const page = requested > BigInt(totalPages) ? BigInt(totalPages) : requested;
  return {
    page: page.toString(),
    page_size: pageSize,
    total_items: String(totalItems),
    total_pages: String(totalPages),
  };
}

function BindingPath({ binding }: { binding: Binding }) {
  const copy = useBindingCopy();
  return (
    <span className="model-source-main">
      {binding.targets.length > 1 ? (
        <strong>
          {copy.combination} · {binding.targets.length} {copy.combinationCount}
        </strong>
      ) : null}
      {!binding.targets.length ? (
        <SourcePath
          source={{
            service: binding.endpoint_note || binding.endpoint_base_url,
            label: binding.endpoint_key_note,
            head: binding.endpoint_key_display_head,
            tail: binding.endpoint_key_display_tail,
            upstream: binding.upstream_model_id,
          }}
        />
      ) : null}
      {binding.targets.map((target, index) => (
        <SourcePath
          key={target.id}
          source={{
            service:
              target.connection_name ||
              target.endpoint_note ||
              (index === 0 ? binding.endpoint_note : '') ||
              target.base_url,
            label:
              target.credential_note ||
              target.key_note ||
              (index === 0 ? binding.endpoint_key_note : undefined),
            head:
              target.display_head ?? (index === 0 ? binding.endpoint_key_display_head : undefined),
            tail:
              target.display_tail ?? (index === 0 ? binding.endpoint_key_display_tail : undefined),
            upstream: target.upstream_model_id,
          }}
        />
      ))}
    </span>
  );
}

function BindingOrder({ accountId, model }: { accountId: string; model: Model }) {
  const { t } = useCoreCopy();
  const textModel = useModelText();
  const queryClient = useQueryClient();
  const bindings = useBindings(accountId, model.id);
  const pager = usePagePager({
    station: 'user',
    listType: 'models-binding-order',
    scopeKey: `${accountId}\u0000${model.id}`,
    resetKey: model.binding_revision,
  });
  const [draftOrder, setDraftOrder] = useState<{ revision: string; ids: string[] } | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{
    binding: Binding;
    revision: string;
    open: boolean;
  } | null>(null);
  type Intent =
    | { kind: 'order'; expectedRevision: string; order: string[] }
    | { kind: 'delete'; expectedRevision: string; bindingId: string };
  const operation = useRetainedOperation<Intent, BindingsResponse>(
    async (intent, key, context) => {
      const identity = { idempotencyKey: key, actionId: key };
      const response =
        intent.kind === 'order'
          ? await orderBindings(
              model.id,
              intent.expectedRevision,
              intent.order,
              identity,
              context.signal,
            )
          : await deleteBinding(
              model.id,
              intent.bindingId,
              intent.expectedRevision,
              identity,
              context.signal,
            );
      context.commit(() => {
        applyBindingsResponse(queryClient, accountId, model.id, response);
        if (intent.kind === 'delete') setRemoving(null);
        else setDraftOrder(null);
      });
      return response;
    },
    async (intent, error, context) => {
      const current = error ? await getBindings(model.id, context.signal) : undefined;
      if (current)
        context.commit(() => {
          applyBindingsResponse(queryClient, accountId, model.id, current);
        });
      await invalidateResourceDependents(queryClient, accountId, {
        queryKeys: [coreKeys.model(accountId, model.id)],
      });
      context.assertCurrent();
      if (!current) return;
      const confirmed =
        intent.kind === 'delete'
          ? !current.bindings.some((binding) => binding.id === intent.bindingId)
          : current.bindings.length === intent.order.length &&
            current.bindings.every((binding, index) => binding.id === intent.order[index]);
      if (confirmed)
        context.commit(() => {
          if (intent.kind === 'delete') setRemoving(null);
          else setDraftOrder(null);
        });
      if (error && confirmed) return { operationConfirmed: true };
      return { retryAllowed: current.binding_revision === intent.expectedRevision };
    },
    ['user', 'core'],
    {
      clearSecrets: () => {
        setRemoving(null);
        setDragged(null);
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
    removing && bindings.data && removing.revision !== bindings.data.binding_revision,
  );

  const byId = useMemo(
    () => new Map((bindings.data?.bindings ?? []).map((binding) => [binding.id, binding])),
    [bindings.data?.bindings],
  );
  const authoritativeOrder = bindings.data?.bindings.map((binding) => binding.id) ?? [];
  const order = draftOrder?.ids ?? authoritativeOrder;
  const staleOrder = draftOrder !== null && draftOrder.revision !== bindings.data?.binding_revision;
  const editOrder = (update: (current: string[]) => string[]) => {
    if (!bindings.data || staleOrder) return;
    const revision = bindings.data.binding_revision;
    setDraftOrder((previous) => ({
      revision: previous?.revision ?? revision,
      ids: update(previous?.ids ?? authoritativeOrder),
    }));
  };
  const pagination = localBindingPagination(order.length, pager.page, pager.pageSize);
  const visiblePage = Number(BigInt(pagination.page));
  const visibleStart = (visiblePage - 1) * pager.pageSize;
  const visibleOrder = order.slice(visibleStart, visibleStart + pager.pageSize);
  const dirty =
    order.length === authoritativeOrder.length &&
    order.some((id, index) => id !== authoritativeOrder[index]);

  useEffect(() => {
    if (BigInt(pager.page) > BigInt(pagination.total_pages)) pager.setPage(pagination.page);
  }, [pager, pagination.page, pagination.total_pages]);

  const run = async (intent: Intent) => {
    if (reconciliationRequired) {
      await operation.refresh();
      return;
    }
    if (replayAttempt) {
      if (await operation.checkForRetry())
        await operation.mutateAsync(replayAttempt).catch(() => undefined);
      return;
    }
    await operation.mutateAsync(intent).catch(() => undefined);
  };
  const saveOrder = async () => {
    if (!bindings.data || busy || replayAttempt?.kind === 'delete' || (!replayAttempt && !dirty))
      return;
    await run({
      kind: 'order',
      expectedRevision: draftOrder?.revision ?? bindings.data.binding_revision,
      order: [...order],
    });
  };
  const remove = async () => {
    if (
      !bindings.data ||
      !removing?.open ||
      removalChanged ||
      busy ||
      replayAttempt?.kind === 'order'
    )
      return;
    await run({
      kind: 'delete',
      expectedRevision: removing.revision,
      bindingId: removing.binding.id,
    });
  };

  const drop = (event: DragEvent, targetId: string) => {
    event.preventDefault();
    if (!dragged) return;
    editOrder((current) =>
      moveBinding(current, current.indexOf(dragged), current.indexOf(targetId)),
    );
    setDragged(null);
  };

  const accessLossError =
    (isAccessLoss(operation.error) ? operation.error : null) ??
    (isAccessLoss(bindings.error) ? bindings.error : null);
  if (accessLossError) {
    return (
      <section className="core-card">
        <div className="core-card__header">
          <h2>{t('models.bindingsTitle')}</h2>
        </div>
        <CoreErrorPanel compact error={accessLossError} />
      </section>
    );
  }

  return (
    <section className="core-card">
      <div className="core-card__header">
        <h2>{t('models.bindingsTitle')}</h2>
      </div>
      <QueryFeedback query={bindings} />
      <div {...pager.results(t('models.bindingsTitle'))} className="nb-stack">
        {bindings.isPending && !bindings.data ? (
          <CoreLoading />
        ) : !bindings.data ? (
          <CoreErrorPanel
            error={bindings.error ?? new Error('The model connections are unavailable.')}
            onRetry={() => void bindings.refetch()}
          />
        ) : (
          <>
            {visibleOrder.length === 0 ? (
              <p className="core-muted">{t('models.noBindings')}</p>
            ) : (
              <ul className="core-binding-list">
                {visibleOrder.map((bindingId, index) => {
                  const absoluteIndex = visibleStart + index;
                  const binding = byId.get(bindingId);
                  if (!binding) return null;
                  return (
                    <li
                      key={binding.id}
                      className={`core-binding-row${dragged === binding.id ? ' is-dragging' : ''}`}
                      draggable={!busy && !staleOrder && !reconciliationRequired && !replayAttempt}
                      onDragStart={() => setDragged(binding.id)}
                      onDragEnd={() => setDragged(null)}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => drop(event, binding.id)}
                    >
                      <span className="model-source-number">{absoluteIndex + 1}</span>
                      <BindingPath binding={binding} />
                      {model.browse?.preview.find((entry) => entry.id === binding.id)?.state ? (
                        <span className="nb-badge">
                          {t(
                            `browse.state.${model.browse.preview.find((entry) => entry.id === binding.id)!.state}`,
                          )}
                        </span>
                      ) : null}
                      <div className="nb-actions">
                        {([-1, 1] as const).map((step) => (
                          <button
                            key={step}
                            type="button"
                            className="nb-btn nb-btn--ghost nb-btn--sm"
                            disabled={
                              busy ||
                              reconciliationRequired ||
                              staleOrder ||
                              Boolean(replayAttempt) ||
                              absoluteIndex + step < 0 ||
                              absoluteIndex + step >= order.length
                            }
                            onClick={() =>
                              editOrder((current) =>
                                moveBinding(current, absoluteIndex, absoluteIndex + step),
                              )
                            }
                          >
                            {t(step === -1 ? 'models.moveUp' : 'models.moveDown')}
                          </button>
                        ))}
                      </div>
                      <MoreMenu
                        label={textModel('moreSource', { name: binding.upstream_model_id })}
                        items={[
                          {
                            label: t('models.removeBinding'),
                            danger: true,
                            disabled: busy || reconciliationRequired || Boolean(replayAttempt),
                            onSelect: () => {
                              if (bindings.data)
                                setRemoving({
                                  binding,
                                  revision: bindings.data.binding_revision,
                                  open: true,
                                });
                            },
                          },
                        ]}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
            <PagePagination
              metadata={pagination}
              {...pager.controls}
              busy={bindings.isFetching || busy || reconciliationRequired || Boolean(replayAttempt)}
            />
          </>
        )}
      </div>
      {replayAttempt
        ? !removing?.open && <PendingCheck operation={operation} />
        : asNotice(
            outcome,
            () => void (operation.isSuccess ? operation.refresh() : operation.check()),
            busy,
            operation.outcome === 'refresh-failed',
          )}
      {staleOrder ? (
        <p role="status" className="core-inline-warning">
          {textModel('orderChanged')}
        </p>
      ) : null}
      <FormActions>
        {draftOrder && !busy && !replayAttempt ? (
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            onClick={() => {
              setDraftOrder(null);
              operation.reset();
            }}
          >
            {textModel('discard')}
          </button>
        ) : null}
        {replayAttempt?.kind === 'delete' && removing && !removing.open ? (
          <button
            type="button"
            className="nb-btn nb-btn--danger-outline"
            disabled={busy}
            onClick={() => setRemoving({ ...removing, open: true })}
          >
            {t('models.removeBinding')}
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          className="nb-btn nb-btn--primary"
          disabled={
            busy ||
            reconciliationRequired ||
            replayAttempt?.kind === 'delete' ||
            staleOrder ||
            (!replayAttempt && !dirty)
          }
          onClick={() => void saveOrder()}
        >
          {busy
            ? t('common.working')
            : replayAttempt?.kind === 'order'
              ? t('common.retrySame')
              : t('models.saveOrder')}
        </button>
      </FormActions>
      <ConfirmDialog
        open={Boolean(removing?.open)}
        title={t('models.removeBindingTitle')}
        description={
          <div className="nb-stack nb-stack--sm">
            <strong>{t('models.removeFrom', { name: model.full_name })}</strong>
            {removing && <BindingPath binding={removing.binding} />}
            <span>{t('models.removeBindingBody')}</span>
          </div>
        }
        confirmLabel={
          replayAttempt?.kind === 'delete' ? t('common.retrySame') : t('models.removeBinding')
        }
        danger
        busy={busy}
        confirmDisabled={removalChanged || !bindings.data}
        onCancel={() => {
          if (busy) return;
          if (removalChanged) operation.reset();
          setRemoving(
            removing && replayAttempt && !removalChanged ? { ...removing, open: false } : null,
          );
        }}
        onConfirm={() => void remove()}
      >
        {removalChanged && (
          <p className="core-inline-warning" role="alert">
            {t('common.removeChanged')}
          </p>
        )}
        {replayAttempt && <PendingCheck operation={operation} />}
      </ConfirmDialog>
    </section>
  );
}

export function ModelSources({
  accountId,
  model,
  strategy,
  focusSearch = false,
  onSearchFocused,
}: {
  accountId: string;
  model: Model;
  strategy: string;
  focusSearch?: boolean;
  onSearchFocused?: () => void;
}) {
  const { t } = useCoreCopy();
  const text = useModelText();
  return (
    <Panel className="model-sources">
      <PanelHead
        title={text('sources')}
        actions={
          <span className="nb-small">
            {t('models.strategy')} ·{' '}
            {strategy === 'cache_balanced'
              ? text('balancedSummary')
              : strategy === 'ordered'
                ? t('models.ordered')
                : strategy === 'random'
                  ? t('models.random')
                  : strategy}
          </span>
        }
      />
      <PanelBody>
        {strategy === 'cache_balanced' ? <p className="nb-sub">{text('balancedHelp')}</p> : null}
        <BindingSelector
          key={`${accountId}:${model.id}`}
          accountId={accountId}
          model={model}
          focusSearch={focusSearch}
          onSearchFocused={onSearchFocused}
        />
        <BindingOrder accountId={accountId} model={model} />
        <BindingTargets accountId={accountId} model={model} />
      </PanelBody>
    </Panel>
  );
}
