import { QueryFeedback } from '@shared/components/QueryFeedback';
import { keyQueueDraft, keyLimitChanges } from '@shared/operations/keyQueue';
import { EndpointKeyLimitsForm } from './EndpointKeyLimitsForm';
import { EntryScope, KeyCredentialScope } from './connections/EntryScope';
import { ServiceModelSetup } from './connections/ServiceModelSetup';
import { useTranslation } from 'react-i18next';
import { DataTable, Field, Fields, FormActions, Toggle } from '@shared/components/ui';
import { KeyRemovalDialog } from './KeyRemovalDialog';
import { useKeyRemovalReview } from './useKeyRemovalReview';
import { useEndpointRemovalReview } from './useEndpointRemovalReview';
import { CredentialGrantForm } from './connections/CredentialGrantForm';
import { connectionAPI } from './connections/api';
import { connectionKeys } from './connections/ResourceList';
import type { Connection } from './connections/types';
import { supportsChatStoragePolicy } from '@shared/operations/connectorPolicy';
import { EndpointTransportNotice } from '@shared/components/EndpointTransportNotice';
import { Fold, MoreMenu, OutcomeNote } from '@shared/components/ui';
import { ExpandablePanel } from '@shared/components/ui/ExpandablePanel';
import { useRegisteredCopy } from '@shared/i18n/useRegisteredCopy';
import { useResourceFilters, useResourceListScroll } from './useResourceFilters';
import { ResourceFilterBar, FilteredResourceEmpty } from './ResourceFilterControls';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useOperation } from '@shared/operations/useOperation';
import {
  matchesManualChange,
  readEndpointKey,
  readResourceResult,
  resourceStatus,
} from './resourceOperation';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { Navigate, Link, useLocation, useNavigate } from 'react-router';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { KeyLimitFields, KeyLimitSummary } from '@shared/components/KeyRoutingLimits';
import { PageHeader, SectionHead } from '@shared/components/States';
import { PagePagination } from '@shared/operations/PagePagination';
import { revealPageResults, usePageTurnOnMount } from '@shared/operations/usePageResults';
import { RequestAdaptationEditor } from '@shared/components/RequestAdaptationEditor';
import {
  donationReturnPath,
  endpointReturnState,
  listReturnPath,
} from '@shared/operations/listReturn';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { usePagePager, type PagePager } from '@shared/operations/usePagePager';
import {
  isForbidden,
  isNotFoundError,
  isTemporaryReadError,
  isUnauthorized,
} from '@shared/query/http';
import {
  getEndpoint,
  getEndpointDeletionReview,
  getEndpointKey,
  createEndpointKey,
  createManualEntries,
  deleteEndpoint,
  deleteEndpointKey,
  deleteManualEntry,
  patchEndpoint,
  patchEndpointKey,
  refreshDiscovery,
  updateManualEntry,
} from './api';
import {
  ConnectorLabel,
  CoreEmpty,
  CoreErrorPanel,
  CoreLoading,
  MutationNotice,
  PendingCheck,
  CoreTime,
  SafeCopyValue,
  StatusPill,
} from './components';
import {
  manualBatch,
  existingManualLines,
  catalogTextError,
  manualDraft,
  sameManualImpacts,
  type ManualDraft,
} from './catalogInput';
import { useCoreCopy } from './copy';
import {
  applyManualUpdateToCache,
  coreKeys,
  coreSessionMatchesAccount,
  storeConfirmedResource,
  invalidateResourceDependents,
  useEndpoint,
} from './queries';
import { useNumberedEndpointKeys } from './numberedQueries';
import { applyConfirmedGrantChange } from './connections/credentialProjection';
import type { NumberedCatalogView } from './pageTypes';
import { ManualEntryReview, ManualReplacements } from './ManualEntryReview';
import { exactTextIssue } from '@shared/utils/textLimits';
import { useManualImpacts, type ManualImpact } from './manualImpacts';
import { EndpointBindingPages, KeyBrowseSummary } from './ResourceBrowse';
import { useSearchState } from '@shared/operations/useSearchState';
import { createOperationIdentity, isConflict, isOutcomeUnknown } from './request';
import { endpointSecretDraftReducer, initialEndpointSecretDraftState } from './stateMachines';
import { validateEndpointSecret } from './normalizers';
import type {
  BindingReplacement,
  CatalogEntry,
  Endpoint,
  EndpointPatchInput,
  EndpointKey,
  EndpointKeyCreateInput,
  EndpointKeyPatchInput,
} from './types';

const pageCopyKeys = {
  'common.connections.credentialUnavailable': 'common.connections.credentialUnavailable',
  'common.connections.moveConnection': 'common.connections.moveConnection',
  'user.services.chooseCatalog': 'user.services.chooseCatalog',
  'user.services.catalogRequired': 'user.services.catalogRequired',
  'user.services.catalogConnectionRequired': 'user.services.catalogConnectionRequired',
  'common.keyLimits.unlimited': 'common.keyLimits.unlimited',
  'user.charity.backToDonation': 'user.charity.backToDonation',
  'user.charity.backToDonations': 'user.charity.backToDonations',
  'user.services.adaptation': 'user.services.adaptation',
  'user.services.adaptationCount': 'user.services.adaptationCount',
  'user.services.adaptationHelp': 'user.services.adaptationHelp',
  'user.services.adaptationNone': 'user.services.adaptationNone',
  'user.services.blockedAction': 'user.services.blockedAction',
  'user.services.deleteImpact': 'user.services.deleteImpact',
  'user.services.removeKeyEntries': 'user.services.removeKeyEntries',
  'user.services.removeManualEntries': 'user.services.removeManualEntries',
  'user.services.affectedPersonalModels': 'user.services.affectedPersonalModels',
  'user.services.affectedDonations': 'user.services.affectedDonations',
  'user.services.donated': 'user.services.donated',
  'user.services.editKey': 'user.services.editKey',
  'user.workflows.editService': 'user.services.endpointSettings',
  'user.services.inUse': 'user.services.inUse',
  'user.services.keyLimits': 'user.services.keyLimits',
  'user.services.modelsUsing': 'user.services.modelsUsing',
  'user.services.more': 'user.services.more',
  'user.services.viewModels': 'user.services.viewModels',
  'user.services.purgeKey': 'user.services.purgeKey',
  'user.services.donateThisKey': 'user.services.donateThisKey',
  'user.services.checkKey': 'user.services.checkKey',
} as const;

type ActionOutcome = 'conflict' | 'unknown' | 'error' | null;

function OutcomeNotice({
  outcome,
  onCheck,
  busy,
  savedRefreshFailed,
  error,
}: {
  outcome: ActionOutcome;
  error?: unknown;
  onCheck: () => void;
  busy?: boolean;
  savedRefreshFailed?: boolean;
}) {
  return savedRefreshFailed ? (
    <OutcomeNote outcome={{ kind: 'savedRefreshFailed', recheck: onCheck }} busy={busy} />
  ) : error && outcome !== 'unknown' && outcome !== 'conflict' ? (
    <CoreErrorPanel compact error={error} />
  ) : (
    <MutationNotice outcome={outcome} onCheck={onCheck} busy={busy} />
  );
}

function AddEndpointKeyForm({
  accountId,
  endpoint,
  onClose,
  onSaved,
}: {
  accountId: string;
  endpoint: Endpoint;
  onClose: () => void;
  onSaved: (key: EndpointKey) => void;
}) {
  const { t } = useCoreCopy();
  const queryClient = useQueryClient();
  const [instance] = useState(() => createOperationIdentity().actionId);
  const [draft, dispatch] = useReducer(endpointSecretDraftReducer, undefined, () =>
    initialEndpointSecretDraftState(accountId, instance),
  );
  const [note, setNote] = useState('');
  const [forceStoreFalse, setForceStoreFalse] = useState(false);
  const [maxConcurrency, setMaxConcurrency] = useState('0');
  const [maxRPM, setMaxRPM] = useState('0');
  const [queue, setQueue] = useState(() => keyQueueDraft());
  const limits = keyLimitChanges({ concurrency: maxConcurrency, rpm: maxRPM, queue });
  const [needsSecret, setNeedsSecret] = useState(false);
  const { t: text } = useTranslation();
  const savedKey = useRef<EndpointKey | null>(null);
  const operation = useOperation<Omit<EndpointKeyCreateInput, 'secret'>, string, EndpointKey>({
    authorityRoot: ['user', 'core'],
    clearSecrets: () => dispatch({ type: 'cancel', accountId, pageInstanceId: instance }),
    execute: async (input, secretValue, key, context) => {
      if (!secretValue) throw new Error(t('endpoints.secretRequired'));
      context.commit(() => dispatch({ type: 'clear-secret', accountId, pageInstanceId: instance }));
      context.commit(() => setNeedsSecret(false));
      const saved = await createEndpointKey(
        endpoint.id,
        { ...input, secret: secretValue },
        { idempotencyKey: key, actionId: key },
        context.signal,
      );
      context.commit(() => {
        savedKey.current = saved;
        dispatch({ type: 'success', accountId, pageInstanceId: instance });
      });
      return saved;
    },
    reconcile: async (input, error, context) => {
      let confirmed = false;
      let retryAllowed = false;
      if (error && context.operationKey && isOutcomeUnknown(error)) {
        const status = await resourceStatus(context.operationKey, context.signal);
        context.assertCurrent();
        retryAllowed = status.status === 'not_recorded';
        context.commit(() => setNeedsSecret(status.status === 'not_recorded'));
        const result = await readResourceResult(
          { kind: 'key', endpointId: endpoint.id, input },
          status,
          context.signal,
        );
        if (result?.kind === 'key') {
          context.commit(() => {
            savedKey.current = result.key;
            dispatch({ type: 'success', accountId, pageInstanceId: instance });
          });
          confirmed = true;
        }
      }
      context.assertCurrent();
      void invalidateResourceDependents(queryClient, accountId, {
        endpointId: endpoint.id,
        queryKeys: [coreKeys.endpoint(accountId, endpoint.id)],
      });
      if ((!error || confirmed) && savedKey.current) {
        const saved = savedKey.current;
        context.commit(() => onSaved(saved));
      }
      if (confirmed) return { operationConfirmed: true };
      return { retryAllowed };
    },
  });
  const busy = operation.isPending || operation.isChecking,
    hasAttempt = busy || operation.outcome === 'unknown';
  const outcome: ActionOutcome =
    operation.outcome === 'unknown' || operation.outcome === 'conflict'
      ? operation.outcome
      : operation.outcome === 'failed'
        ? 'error'
        : null;
  const close = () => {
    operation.cancel();
    onClose();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (operation.isSuccess) {
      await operation.refresh();
      return;
    }
    if (operation.outcome === 'unknown') {
      if (!(await operation.checkForRetry())) return;
    }
    if (!limits && !(operation.outcome === 'unknown' && operation.variables)) return;
    try {
      validateEndpointSecret(draft.secret);
      if (!draft.ownershipConfirmed) throw new Error('ownership');
    } catch {
      dispatch({
        type: 'local-error',
        accountId,
        pageInstanceId: instance,
        message: t('endpoints.secretRequired'),
      });
      return;
    }
    const input =
      operation.outcome === 'unknown' && operation.variables
        ? operation.variables
        : {
            note,
            enabled: true,
            force_store_false:
              supportsChatStoragePolicy(endpoint.connector_type) && forceStoreFalse,
            ownership_confirmed: true as const,
            ...limits,
          };
    await operation.run(input, draft.secret).catch(() => undefined);
  };

  return (
    <form className="core-card core-wizard core-form" onSubmit={(event) => void submit(event)}>
      <div className="core-card__header">
        <h2>{t('endpoints.addKey')}</h2>
        <button type="button" className="nb-btn nb-btn--secondary" onClick={close}>
          {t('common.cancel')}
        </button>
      </div>
      <Fields>
        <Field label={t('endpoints.secret')} size="long">
          {(props) => (
            <input
              {...props}
              type="password"
              autoComplete="new-password"
              maxLength={65536}
              disabled={busy}
              value={draft.secret}
              onChange={(event) =>
                dispatch({
                  type: 'change',
                  accountId,
                  pageInstanceId: instance,
                  secret: event.target.value,
                })
              }
            />
          )}
        </Field>
        <Field label={t('endpoints.keyNote')} size="long">
          {(props) => (
            <input
              {...props}
              maxLength={2048}
              disabled={hasAttempt}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          )}
        </Field>
      </Fields>
      <KeyLimitFields
        concurrency={maxConcurrency}
        rpm={maxRPM}
        queue={queue}
        onQueue={setQueue}
        onConcurrency={setMaxConcurrency}
        onRPM={setMaxRPM}
        disabled={hasAttempt}
      />
      <Field label={t('endpoints.ownership')}>
        {(props) => (
          <input
            {...props}
            type="checkbox"
            checked={draft.ownershipConfirmed}
            disabled={hasAttempt}
            onChange={(event) =>
              dispatch({
                type: 'ownership',
                accountId,
                pageInstanceId: instance,
                confirmed: event.target.checked,
              })
            }
          />
        )}
      </Field>
      {supportsChatStoragePolicy(endpoint.connector_type) ? (
        <Toggle
          label={t('endpoints.storePolicy')}
          checked={forceStoreFalse}
          disabled={hasAttempt}
          onChange={setForceStoreFalse}
        />
      ) : null}
      <p className="core-inline-warning">{t('endpoints.costWarning')}</p>
      {outcome === 'unknown' && needsSecret ? <p>{text('user.quickstart.secretAgain')}</p> : null}
      {draft.message && !outcome ? <p className="core-inline-error">{draft.message}</p> : null}
      <OutcomeNotice
        outcome={outcome}
        error={operation.error}
        savedRefreshFailed={operation.outcome === 'refresh-failed'}
        onCheck={() => void (operation.isSuccess ? operation.refresh() : operation.check())}
        busy={busy}
      />
      <FormActions>
        <button
          type="submit"
          className="nb-btn nb-btn--primary"
          disabled={busy || (!hasAttempt && !operation.isSuccess && !limits)}
        >
          {busy
            ? t('common.working')
            : hasAttempt
              ? t('common.retrySame')
              : t('endpoints.addKeyStep')}
        </button>
      </FormActions>
    </form>
  );
}

function ManualEntryRow({
  accountId,
  endpointId,
  keyId,
  entry,
  onChanged,
}: {
  accountId: string;
  endpointId: string;
  keyId: string;
  entry: CatalogEntry;
  onChanged: () => Promise<CatalogEntry[]>;
}) {
  const { t } = useCoreCopy();
  const { t: text } = useTranslation();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [removal, setRemoval] = useState<{
    entry: CatalogEntry;
    impacts: ManualImpact[];
    replacements: ManualDraft['replacements'];
  }>();
  const impactQuery = useManualImpacts(
    accountId,
    endpointId,
    keyId,
    entry.upstream_model_id,
    entry.pair_revision,
    editing,
  );
  const impacts =
    !impactQuery.error && impactQuery.data?.state === 'complete' ? impactQuery.data.impacts : [];
  const impactsKnown =
    !impactQuery.error && !impactQuery.isFetching && impactQuery.data?.state === 'complete';
  const impactPager = usePagePager({
    station: 'user',
    listType: 'manual-impact',
    scopeKey: `${accountId}:${endpointId}:${keyId}:${entry.id}`,
    resetKey: entry.pair_revision,
  });
  const impactPages = Math.max(1, Math.ceil(impacts.length / impactPager.pageSize));
  const impactPage = Math.min(Number(impactPager.page), impactPages);
  const visibleImpacts = impacts.slice(
    (impactPage - 1) * impactPager.pageSize,
    impactPage * impactPager.pageSize,
  );
  const [pendingDraft, setDraft] = useState<ManualDraft>();
  const draft = pendingDraft ?? manualDraft(entry);
  const { original, values, replacements } = draft;
  const { upstream_model_id: model, provider } = values;
  const changed = model !== original.upstream_model_id || provider !== original.provider;
  const nameError = catalogTextError(text, model);
  const noteError = catalogTextError(text, provider, 128);
  const closeEditor = () => {
    setEditing(false);
    setRemoval(undefined);
    setDraft(undefined);
  };
  const replacementPayload = (): BindingReplacement[] =>
    impacts.map((impact) => ({
      binding_id: impact.bindingId,
      replacement_upstream_model_id: replacements[impact.bindingId] ?? '',
    }));
  const incomplete = impacts.findIndex(({ bindingId }) => {
    const value = replacements[bindingId];
    return !value || Boolean(exactTextIssue(value, 512));
  });
  const replacementsReady = incomplete < 0;
  const incompletePage = Math.floor(incomplete / impactPager.pageSize) + 1;
  const updateNeedsReplacements = impacts.length > 0 && model !== entry.upstream_model_id;
  const updateImpactUnknown = !impactsKnown && model !== entry.upstream_model_id;

  type Intent =
    | {
        kind: 'update';
        input: {
          upstream_model_id: string;
          provider: string;
          expected_pair_revision: string;
          replacements: BindingReplacement[];
          response?: 'receipt';
        };
      }
    | { kind: 'delete'; expectedPairRevision: string; replacements: BindingReplacement[] };
  const operation = useRetainedOperation<Intent, void>(
    async (intent, key, context) => {
      const identity = { idempotencyKey: key, actionId: key };
      if (intent.kind === 'update') {
        const response = await updateManualEntry(
          endpointId,
          keyId,
          entry.id,
          intent.input,
          identity,
          context.signal,
        );
        if ('affected_models' in response)
          context.commit(() => applyManualUpdateToCache(queryClient, accountId, response));
      } else
        await deleteManualEntry(
          endpointId,
          keyId,
          entry.id,
          intent.expectedPairRevision,
          intent.replacements,
          identity,
          context.signal,
        );
      context.commit(closeEditor);
    },
    async (intent, error, context) => {
      let confirmed = false;
      let retryAllowed = false;
      if (error && isOutcomeUnknown(error) && context.operationKey) {
        const status = await resourceStatus(context.operationKey, context.signal);
        context.assertCurrent();
        confirmed = matchesManualChange(
          status,
          endpointId,
          keyId,
          entry.id,
          intent.kind === 'update' ? intent.input.replacements : intent.replacements,
        );
        retryAllowed = status.status === 'not_recorded';
      }
      context.assertCurrent();
      const fresh = await onChanged();
      context.assertCurrent();
      if (confirmed) {
        context.commit(closeEditor);
        return { operationConfirmed: true };
      }
      if (!retryAllowed) return;
      const current = fresh.find((item) => item.id === entry.id);
      const revision =
        intent.kind === 'delete'
          ? intent.expectedPairRevision
          : intent.input.expected_pair_revision;
      if (!current || current.pair_revision !== revision) return;
      if (
        intent.kind === 'delete' ||
        intent.input.upstream_model_id !== original.upstream_model_id
      ) {
        const check = await impactQuery.refetch({ cancelRefetch: false });
        context.assertCurrent();
        if (check.error) throw check.error;
        if (
          check.data?.state !== 'complete' ||
          !sameManualImpacts(draft.previousImpacts ?? [], check.data.impacts)
        )
          return;
      }
      return { retryAllowed: true };
    },
    ['user', 'core'],
    {
      clearSecrets: closeEditor,
    },
  );
  const busy = operation.isPending || operation.isChecking;
  const outcome: ActionOutcome =
    operation.outcome === 'unknown' || operation.outcome === 'conflict'
      ? operation.outcome
      : operation.outcome === 'failed'
        ? 'error'
        : null;
  const retained = operation.outcome === 'unknown' ? operation.variables : undefined;
  const attemptKind = retained?.kind ?? null;
  const needsTargets =
    retained?.kind === 'delete' ||
    (retained?.kind === 'update' &&
      retained.input.upstream_model_id !== original.upstream_model_id);
  const targetsChanged = Boolean(
    impactsKnown &&
    (needsTargets || draft.previousImpacts) &&
    !sameManualImpacts(draft.previousImpacts ?? [], impacts),
  );
  const review =
    targetsChanged ||
    original.pair_revision !== entry.pair_revision ||
    original.upstream_model_id !== entry.upstream_model_id ||
    original.provider !== entry.provider;
  const applying = useRef(false);
  const savedName = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!review && applying.current) {
      applying.current = false;
      savedName.current?.focus({ preventScroll: true });
      savedName.current?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
    }
  }, [review]);
  const readFailed = outcome === 'conflict' && Boolean(operation.refreshError);
  const locked = busy || Boolean(retained) || review;
  const canUpdate =
    !busy &&
    !review &&
    (retained
      ? attemptKind === 'update'
      : !readFailed &&
        changed &&
        model !== '' &&
        !nameError &&
        !noteError &&
        !updateImpactUnknown &&
        (!updateNeedsReplacements || replacementsReady));
  const canDelete =
    !busy &&
    !review &&
    (retained ? attemptKind === 'delete' : !readFailed && impactsKnown && replacementsReady);
  const change = (next: ManualDraft) => {
    if (operation.outcome !== 'idle' && !readFailed) operation.reset();
    setDraft(next);
  };
  const toggle = () => {
    if (editing) {
      if (!changed && !Object.values(replacements).some(Boolean) && !review) closeEditor();
      else setEditing(false);
    } else {
      if (!pendingDraft) {
        operation.reset();
        setDraft(manualDraft(entry));
      }
      setEditing(true);
    }
  };
  const run = async (intent: Intent) => {
    if (operation.outcome === 'refresh-failed') {
      await operation.refresh();
      return;
    }
    if (retained) {
      if (await operation.checkForRetry())
        await operation.mutateAsync(retained).catch(() => undefined);
      return;
    }
    await operation.mutateAsync(intent).catch(() => undefined);
  };
  const update = async () => {
    if (!canUpdate) return;
    await run({
      kind: 'update',
      input: {
        upstream_model_id: model,
        provider,
        expected_pair_revision: original.pair_revision,
        replacements: updateNeedsReplacements ? replacementPayload() : [],
        ...(updateNeedsReplacements ? { response: 'receipt' as const } : {}),
      },
    });
  };
  const removalChanged = Boolean(
    removal &&
    (removal.entry.pair_revision !== entry.pair_revision ||
      removal.entry.upstream_model_id !== entry.upstream_model_id ||
      removal.entry.provider !== entry.provider ||
      (impactsKnown && !sameManualImpacts(removal.impacts, impacts))),
  );
  const remove = async () => {
    if (!canDelete || !removal || !impactsKnown || removalChanged) return;
    setRemoval(undefined);
    await run({
      kind: 'delete',
      expectedPairRevision: removal.entry.pair_revision,
      replacements: removal.impacts.map(({ bindingId }) => ({
        binding_id: bindingId,
        replacement_upstream_model_id: removal.replacements[bindingId]!,
      })),
    });
  };

  if (isForbidden(impactQuery.error) || isUnauthorized(impactQuery.error))
    return (
      <li>
        <CoreErrorPanel
          compact
          error={impactQuery.error}
          onRetry={() => void impactQuery.refetch()}
        />
      </li>
    );

  return (
    <li className="core-manual-row">
      <div className="core-binding-row__top">
        <div>
          <strong className="core-mono" tabIndex={-1} ref={savedName}>
            {entry.upstream_model_id}
          </strong>
          <div className="core-muted">{entry.provider || t('common.notSet')}</div>
        </div>
        <button
          type="button"
          className="nb-btn nb-btn--secondary"
          disabled={busy || Boolean(attemptKind)}
          onClick={toggle}
        >
          {editing ? t('common.close') : t('common.edit')}
        </button>
      </div>
      {editing && impacts.length > 0 ? (
        <div className="core-inline-warning">
          <p>{t('endpoints.manualImpact', { count: impacts.length })}</p>
        </div>
      ) : null}
      {editing && impactQuery.data?.state === 'too_many' ? (
        <p className="core-inline-warning" role="alert">
          {t('endpoints.manualImpactTooMany', { count: impactQuery.data.count })}
        </p>
      ) : null}
      {editing && impactQuery.isFetching ? <CoreLoading compact /> : null}
      {editing &&
      !impactsKnown &&
      !impactQuery.isFetching &&
      impactQuery.data?.state !== 'too_many' ? (
        <div className="core-inline-warning" role="alert">
          <p>{t('endpoints.manualImpactUnknown')}</p>
          <button
            className="nb-btn nb-btn--secondary"
            type="button"
            onClick={() => void impactQuery.refetch()}
          >
            {t('common.retry')}
          </button>
        </div>
      ) : null}
      {editing ? (
        <div className="core-form">
          {review && !busy && (
            <ManualEntryReview
              key={entry.pair_revision}
              draft={draft}
              targetsChanged={targetsChanged}
              entry={entry}
              disabled={readFailed}
              reveal={outcome === 'conflict' || outcome === 'unknown'}
              onApply={(next) => {
                applying.current = true;
                change(next);
              }}
            />
          )}
          <Fields>
            <Field label={t('endpoints.manualModel')} error={nameError}>
              {(props) => (
                <input
                  {...props}
                  value={model}
                  disabled={locked}
                  onChange={(event) =>
                    change({
                      ...draft,
                      values: { ...values, upstream_model_id: event.target.value },
                    })
                  }
                />
              )}
            </Field>
            <Field label={t('endpoints.manualProvider')} error={noteError}>
              {(props) => (
                <input
                  {...props}
                  value={provider}
                  disabled={locked}
                  onChange={(event) =>
                    change({ ...draft, values: { ...values, provider: event.target.value } })
                  }
                />
              )}
            </Field>
          </Fields>
          {visibleImpacts.length > 0 && (
            <div {...impactPager.results(t('endpoints.manualImpact', { count: impacts.length }))}>
              <Fields>
                {visibleImpacts.map((impact) => (
                  <Field
                    key={impact.bindingId}
                    error={catalogTextError(text, replacements[impact.bindingId] ?? '')}
                    label={t('endpoints.replacement', {
                      id: impact.bindingId,
                      model: impact.modelName,
                    })}
                  >
                    {(props) => (
                      <input
                        {...props}
                        className="core-mono"
                        disabled={locked}
                        value={replacements[impact.bindingId] ?? ''}
                        onChange={(event) =>
                          change({
                            ...draft,
                            previousImpacts: impacts,
                            replacements: {
                              ...replacements,
                              [impact.bindingId]: event.target.value,
                            },
                          })
                        }
                      />
                    )}
                  </Field>
                ))}
              </Fields>
            </div>
          )}
          {impactsKnown && impacts.length > 0 ? (
            <PagePagination
              metadata={{
                page: String(impactPage),
                page_size: impactPager.pageSize,
                total_items: String(impacts.length),
                total_pages: String(impactPages),
              }}
              {...impactPager.controls}
              busy={busy}
            />
          ) : null}
          {!locked && !replacementsReady && incompletePage !== impactPage && (
            <button
              type="button"
              className="nb-btn nb-btn--link"
              onClick={() => {
                revealPageResults(impactPager.controls.resultsId);
                impactPager.setPage(String(incompletePage));
              }}
            >
              {text('user.services.manualCheckPage', { page: incompletePage })}
            </button>
          )}
          {retained ? (
            <PendingCheck operation={operation} />
          ) : (
            (!review || readFailed) && (
              <OutcomeNotice
                outcome={outcome}
                error={operation.error}
                savedRefreshFailed={operation.outcome === 'refresh-failed'}
                onCheck={() => void (operation.isSuccess ? operation.refresh() : operation.check())}
                busy={busy}
              />
            )
          )}
          {!(review && retained) && (
            <FormActions>
              <button
                type="button"
                className="nb-btn nb-btn--danger-outline"
                disabled={!canDelete}
                onClick={() => {
                  if (canDelete) setRemoval({ entry, impacts, replacements });
                }}
              >
                {t('endpoints.deleteManual')}
              </button>
              <button
                type="button"
                className="nb-btn nb-btn--primary"
                disabled={!canUpdate}
                onClick={() => void update()}
              >
                {busy
                  ? t('common.working')
                  : attemptKind === 'update'
                    ? t('common.retrySame')
                    : t('endpoints.updateManual')}
              </button>
            </FormActions>
          )}
        </div>
      ) : null}
      {removal && (
        <ConfirmDialog
          open
          title={text('user.services.manualDeleteTitle')}
          description={
            <div className="nb-stack nb-stack--sm">
              <strong className="core-mono">
                <bdi>{removal.entry.upstream_model_id}</bdi>
              </strong>
              {removal.entry.provider && <span>{removal.entry.provider}</span>}
              <span>{text('user.services.manualDeleteHelp')}</span>
              <ManualReplacements impacts={removal.impacts} replacements={removal.replacements} />
            </div>
          }
          danger
          busy={busy}
          confirmLabel={
            attemptKind === 'delete' ? t('common.retrySame') : t('endpoints.deleteManual')
          }
          confirmDisabled={!canDelete || !impactsKnown || removalChanged}
          onConfirm={() => void remove()}
          onCancel={() => setRemoval(undefined)}
        >
          {removalChanged && (
            <p className="core-inline-warning" role="alert">
              {t('common.removeChanged')}
            </p>
          )}
          {!impactsKnown && !impactQuery.isFetching && (
            <p className="core-inline-warning" role="alert">
              {t('endpoints.manualImpactUnknown')}
            </p>
          )}
        </ConfirmDialog>
      )}
    </li>
  );
}

export function PairManualCatalog({
  accountId,
  endpointId,
  keyId,
  catalog,
  pager,
}: {
  accountId: string;
  endpointId: string;
  keyId: string;
  catalog: UseQueryResult<NumberedCatalogView, Error>;
  pager: PagePager;
}) {
  const { t } = useCoreCopy();
  const { t: text, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [upstreamModel, setUpstreamModel] = useState('');
  const [beforeFilter, setBeforeFilter] = useState<string>();
  const [provider, setProvider] = useState('');
  const batch = useMemo(
    () => manualBatch(text, upstreamModel, provider),
    [text, upstreamModel, provider],
  );
  const noteError = catalogTextError(text, provider, 128);
  type Intent = { entries: { upstream_model_id: string; provider: string }[] };
  const operation = useRetainedOperation<Intent, void>(
    async (input, key, context) => {
      await createManualEntries(
        endpointId,
        keyId,
        input.entries,
        { idempotencyKey: key, actionId: key },
        context.signal,
      );
      context.commit(() => {
        setUpstreamModel('');
        setBeforeFilter(undefined);
        setProvider('');
      });
    },
    async (input, error, context) => {
      let confirmed = false;
      let retryAllowed = false;
      if (error && isOutcomeUnknown(error) && context.operationKey) {
        const status = await resourceStatus(context.operationKey, context.signal);
        context.assertCurrent();
        retryAllowed = status.status === 'not_recorded';
        confirmed = Boolean(
          await readResourceResult(
            { kind: 'manual', endpointId, keyId, entries: input.entries },
            status,
            context.signal,
          ),
        );
      }
      await invalidateResourceDependents(queryClient, accountId, {
        endpointId,
        queryKeys: [coreKeys.catalogRoot(accountId, endpointId, keyId)],
      });
      context.assertCurrent();
      const failed = queryClient
        .getQueryCache()
        .findAll({ queryKey: coreKeys.catalogRoot(accountId, endpointId, keyId) })
        .find((query) => query.state.status === 'error');
      if (failed) throw failed.state.error;
      if (confirmed) {
        context.commit(() => {
          setUpstreamModel('');
          setBeforeFilter(undefined);
          setProvider('');
        });
        return { operationConfirmed: true };
      }
      return { retryAllowed };
    },
    ['user', 'core'],
    {
      clearSecrets: () => {
        setUpstreamModel('');
        setBeforeFilter(undefined);
        setProvider('');
      },
    },
  );
  const duplicates = existingManualLines(batch, operation.error);
  const busy = operation.isPending || operation.isChecking;
  const outcome: ActionOutcome =
    operation.outcome === 'unknown' || operation.outcome === 'conflict'
      ? operation.outcome
      : operation.outcome === 'failed'
        ? 'error'
        : null;
  const hasAttempt = busy || operation.outcome === 'unknown';
  const refresh = async () => {
    void invalidateResourceDependents(queryClient, accountId, { endpointId, modelIds: 'all' });
    const current = catalog.refetch();
    await queryClient.invalidateQueries(
      {
        queryKey: coreKeys.catalogRoot(accountId, endpointId, keyId),
      },
      { cancelRefetch: false },
    );
    const page = await current;
    if (page.error || !page.data) throw page.error ?? new Error(t('common.errorBody'));
    return page.data.manual_entries;
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (operation.outcome === 'refresh-failed') {
      await operation.refresh();
      return;
    }
    if (operation.outcome === 'unknown' && operation.variables) {
      if (await operation.checkForRetry())
        await operation.mutateAsync(operation.variables).catch(() => undefined);
      return;
    }
    if (busy || !batch.entries.length) return;
    setBeforeFilter(undefined);
    await operation.mutateAsync({ entries: batch.entries }).catch(() => undefined);
  };

  if (isForbidden(catalog.error) || isUnauthorized(catalog.error) || isNotFoundError(catalog.error))
    return <CoreErrorPanel compact error={catalog.error} onRetry={() => void catalog.refetch()} />;

  return (
    <section className="core-card" aria-busy={busy || catalog.isFetching}>
      <QueryFeedback query={catalog} />
      <div className="core-card__header">
        <div>
          <h3>{t('endpoints.manualTitle')}</h3>
        </div>
      </div>
      <p className="nb-small nb-muted">{text('user.services.manualBulkHelp')}</p>
      <form className="core-form" onSubmit={(event) => void create(event)}>
        <Fields>
          <Field
            size="long"
            label={t('endpoints.manualModel')}
            error={batch.error}
            help={duplicates ? undefined : batch.help}
          >
            {(props) => (
              <textarea
                {...props}
                className="core-mono"
                value={upstreamModel}
                rows={4}
                disabled={hasAttempt}
                onChange={(event) => {
                  if (operation.outcome !== 'idle') operation.reset();
                  setBeforeFilter(undefined);
                  setUpstreamModel(event.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('endpoints.manualProvider')} error={noteError}>
            {(props) => (
              <input
                {...props}
                value={provider}
                disabled={hasAttempt}
                onChange={(event) => {
                  if (operation.outcome !== 'idle') operation.reset();
                  setProvider(event.target.value);
                }}
              />
            )}
          </Field>
        </Fields>
        {operation.outcome === 'confirmed' && operation.variables ? (
          <p className="core-muted" role="status">
            {operation.variables.entries.length === 1
              ? text('user.services.manualAdded')
              : text('user.services.manualBulkAdded', {
                  total: operation.variables.entries.length,
                })}
          </p>
        ) : outcome === 'conflict' ? (
          <div className="core-inline-warning nb-stack nb-stack--sm" role="alert">
            <p>
              {duplicates
                ? duplicates.lines.length === 1
                  ? text('user.services.manualExistingLine', { line: duplicates.lines[0] })
                  : text('user.services.manualExistingLines', {
                      lines: duplicates.lines.join(i18n.language.startsWith('zh') ? '、' : ', '),
                    })
                : text('user.services.manualBulkConflict')}
            </p>
            {duplicates?.remove && (
              <div>
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary"
                  disabled={busy}
                  onClick={() => {
                    if (!duplicates.remove || busy) return;
                    setBeforeFilter(upstreamModel);
                    setUpstreamModel(duplicates.remove(upstreamModel));
                    operation.reset();
                  }}
                >
                  {text('user.services.manualKeepNew')}
                </button>
              </div>
            )}
          </div>
        ) : (
          <OutcomeNotice
            outcome={outcome}
            error={operation.error}
            savedRefreshFailed={operation.outcome === 'refresh-failed'}
            onCheck={() => void (operation.isSuccess ? operation.refresh() : operation.check())}
            busy={busy}
          />
        )}
        <FormActions>
          {beforeFilter !== undefined && (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={hasAttempt}
              onClick={() => {
                setUpstreamModel(beforeFilter);
                setBeforeFilter(undefined);
                operation.reset();
              }}
            >
              {text('user.services.manualUndoFilter')}
            </button>
          )}
          <button
            type="submit"
            className="nb-btn nb-btn--primary"
            disabled={busy || (!hasAttempt && !batch.entries.length)}
          >
            {busy
              ? t('common.working')
              : hasAttempt
                ? t('common.retrySame')
                : t('endpoints.manualAdd')}
          </button>
        </FormActions>
      </form>
      <div {...pager.results(t('endpoints.manualTitle'))} className="nb-stack">
        {catalog.isPending && !catalog.data ? (
          <CoreLoading compact />
        ) : !catalog.data ? (
          <CoreErrorPanel
            compact
            error={catalog.error ?? new Error('The manually added model list is unavailable.')}
            onRetry={() => void catalog.refetch()}
          />
        ) : (
          <>
            {catalog.error ? (
              <CoreErrorPanel
                compact
                error={catalog.error}
                onRetry={() => void catalog.refetch()}
              />
            ) : null}
            {catalog.data.manual_entries.length === 0 ? (
              <p className="core-muted">{t('endpoints.manualEmpty')}</p>
            ) : (
              <ul className="core-manual-list">
                {catalog.data.manual_entries.map((entry) => (
                  <ManualEntryRow
                    key={entry.id}
                    accountId={accountId}
                    endpointId={endpointId}
                    keyId={keyId}
                    entry={entry}
                    onChanged={refresh}
                  />
                ))}
              </ul>
            )}
            <PagePagination
              metadata={catalog.data.pagination}
              {...pager.controls}
              busy={busy || catalog.isFetching}
            />
          </>
        )}
      </div>
    </section>
  );
}

function EndpointKeyCard({
  accountId,
  endpoint,
  keyData,
  onRefresh,
  readFailed,
  onChooseConnection,
  initialModelsOpen = false,
  summaryOnly = false,
  focusOnEdit = false,
  initialEditing = false,
  autoRefresh = false,
  onAutoRefreshStarted,
  onDeleted,
  onModelsLockChange,
}: {
  autoRefresh?: boolean;
  onAutoRefreshStarted?: () => void;
  onDeleted?: () => void;
  initialModelsOpen?: boolean;
  summaryOnly?: boolean;
  focusOnEdit?: boolean;
  initialEditing?: boolean;
  onModelsLockChange?: (locked: boolean) => void;
  accountId: string;
  onChooseConnection: () => void;
  endpoint: Endpoint;
  keyData: EndpointKey;
  onRefresh: () => Promise<EndpointKey | undefined>;
  readFailed: boolean;
}) {
  const [modelsLocked, setModelsLocked] = useState(false);
  useEffect(() => {
    onModelsLockChange?.(modelsLocked);
    return () => onModelsLockChange?.(false);
  }, [modelsLocked, onModelsLockChange]);
  const { t } = useCoreCopy();
  const { t: ui } = useRegisteredCopy(pageCopyKeys);
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const evidence = keyData.browse?.discovery;
  const discoveredCount = evidence?.state === 'succeeded' ? evidence.count : null;
  const removal = useKeyRemovalReview(endpoint, keyData);
  const [editing, setEditing] = useState(initialEditing && keyData.suspension_state === 'none');
  const [editorVisited, setEditorVisited] = useState(false);
  if (editing && !editorVisited) setEditorVisited(true);
  const [reading, setReading] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(initialModelsOpen);
  const [modelsVisited, setModelsVisited] = useState(initialModelsOpen);
  const [catalogReveal, setCatalogReveal] = useState(0);
  const keyParams = new URLSearchParams(location.search);
  const routesOpen = keyParams.has(`routes_${keyData.id}_page`);
  const manualActive = keyParams.get('manual_key') === keyData.id;
  const [manualRequest, setManualRequest] = useState(
    initialModelsOpen && !autoRefresh && !routesOpen && manualActive ? 1 : 0,
  );
  const showModels = modelsOpen || routesOpen;
  const focusKey = (target: 'models' | 'manual' | 'edit' | 'routes') => {
    const next = new URLSearchParams(location.search);
    next.set('focus_key_id', keyData.id);
    next.delete('edit_key');
    next.delete('manual_key');
    if (target === 'edit') next.set('edit_key', '1');
    if (target === 'manual') next.set('manual_key', keyData.id);
    if (target === 'routes') next.set('routes_' + keyData.id + '_page', '1');
    navigate(location.pathname + '?' + next.toString(), { state: location.state });
  };
  const modelsHeading = useRef<HTMLHeadingElement>(null);
  const openModels = () => {
    if (summaryOnly) {
      focusKey('models');
      return;
    }
    setModelsVisited(true);
    setModelsOpen(true);
  };
  const rememberManual = (active: boolean) => {
    // Each key keeps its own manual page. Only the active key should reopen
    // that catalog on reload, even when the list has just one result.
    if (active === manualActive) return;
    const next = new URLSearchParams(keyParams);
    if (active) next.set('manual_key', keyData.id);
    else next.delete('manual_key');
    navigate({ search: next.toString() }, { replace: true, state: location.state });
  };
  const openManualModels = () => {
    if (summaryOnly) {
      focusKey('manual');
      return;
    }
    rememberManual(true);
    setManualRequest((current) => current + 1);
    openModels();
  };
  const showModelPanel = () => {
    if (!summaryOnly && showModels) {
      modelsHeading.current?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
      modelsHeading.current?.focus({ preventScroll: true });
    }
    openModels();
  };
  const routeStart = useRef<HTMLDivElement>(null);
  const { request, reveal } = usePageTurnOnMount();
  const bindRoutes = useCallback(
    (node: HTMLDivElement | null) => {
      routeStart.current = node;
      reveal(node);
    },
    [reveal],
  );
  const openRoutes = () => {
    if (summaryOnly) {
      focusKey('routes');
      return;
    }
    // The panel handles its own first focus. If already open, jump to
    // the current page or its loading state without adding a second entry.
    if (showModels) {
      request();
      reveal(routeStart.current);
    }
    if (routesOpen) return;
    setModelsVisited(true);
    const params = new URLSearchParams(location.search);
    params.set(`routes_${keyData.id}_page`, '1');
    navigate(`${location.pathname}?${params.toString()}`, { state: location.state });
  };
  const closeModels = () => {
    setModelsOpen(false);
    if (routesOpen) {
      const params = new URLSearchParams(location.search);
      params.delete(`routes_${keyData.id}_page`);
      params.delete(`routes_${keyData.id}_page_size`);
      navigate(`${location.pathname}?${params.toString()}`, { state: location.state });
    }
  };
  type Intent =
    | { kind: 'refresh'; evidenceRevision: string }
    | { kind: 'patch'; input: EndpointKeyPatchInput; fromEditor?: true }
    | { kind: 'delete'; expectedRevision: string }
    | { kind: 'purge'; credentialId: string; expectedRevision: string };
  const operation = useRetainedOperation<Intent, void>(
    async (intent, key, context) => {
      const identity = { idempotencyKey: key, actionId: key };
      if (intent.kind === 'refresh')
        await refreshDiscovery(endpoint.id, keyData.id, identity, context.signal);
      else if (intent.kind === 'patch') {
        const saved = await patchEndpointKey(
          endpoint.id,
          keyData.id,
          intent.input,
          identity,
          context.signal,
        );
        context.commit(() =>
          storeConfirmedResource(
            queryClient,
            coreKeys.focusedEndpointKey(accountId, endpoint.id, keyData.id),
            saved,
          ),
        );
      } else if (intent.kind === 'purge') {
        await connectionAPI.purgeCredential(
          intent.credentialId,
          intent.expectedRevision,
          key,
          context.signal,
        );
      } else
        await deleteEndpointKey(
          endpoint.id,
          keyData.id,
          intent.expectedRevision,
          identity,
          context.signal,
        );
      context.commit(() => {
        if (intent.kind === 'refresh') openModels();
        if (intent.kind === 'patch' && intent.fromEditor) setEditing(false);
        if (intent.kind === 'delete' || intent.kind === 'purge') removal.close();
      });
    },
    async (intent, error, context) => {
      let confirmed = false;
      let retryAllowed = false;
      // Only an explicit reread can rebase a locally edited key.
      if (intent.kind === 'patch' && intent.fromEditor && isConflict(error)) return;
      if (error && isOutcomeUnknown(error)) {
        if (intent.kind === 'refresh' && context.operationKey) {
          const status = await resourceStatus(context.operationKey, context.signal);
          context.assertCurrent();
          retryAllowed = status.status === 'not_recorded';
          confirmed = Boolean(
            await readResourceResult(
              { kind: 'refresh', endpointId: endpoint.id, keyId: keyData.id },
              status,
              context.signal,
            ),
          );
        } else if (intent.kind === 'purge') {
          try {
            const current = await connectionAPI.credential(intent.credentialId, context.signal);
            context.assertCurrent();
            retryAllowed =
              current.id === intent.credentialId && current.revision === intent.expectedRevision;
            if (!retryAllowed) removal.markChanged();
          } catch (caught) {
            if (isNotFoundError(caught)) confirmed = true;
            else throw caught;
          }
        } else {
          try {
            const current = await readEndpointKey(endpoint.id, keyData.id, context.signal);
            context.assertCurrent();
            retryAllowed =
              current.revision ===
              (intent.kind === 'patch'
                ? intent.input.expected_revision
                : intent.kind === 'delete'
                  ? intent.expectedRevision
                  : '');
            if (intent.kind === 'delete' && !retryAllowed) removal.markChanged();
            if (intent.kind === 'patch')
              confirmed =
                BigInt(current.revision) > BigInt(intent.input.expected_revision) &&
                Object.entries(intent.input).every(
                  ([field, value]) =>
                    field === 'expected_revision' || current[field as keyof EndpointKey] === value,
                );
          } catch (caught) {
            if (intent.kind === 'delete' && isNotFoundError(caught)) confirmed = true;
            else throw caught;
          }
        }
      }
      const removed =
        (intent.kind === 'delete' || intent.kind === 'purge') && (!error || confirmed);
      context.assertCurrent();
      if (removed) {
        applyConfirmedGrantChange(
          queryClient,
          accountId,
          endpoint.connection_id ?? null,
          intent.kind === 'purge'
            ? { kind: 'purge', credentialId: intent.credentialId }
            : { kind: 'detach', endpointId: endpoint.id, keyId: keyData.id },
        );
      }
      void invalidateResourceDependents(queryClient, accountId, {
        ...(intent.kind === 'purge' ? {} : { endpointId: endpoint.id }),
        queryKeys: [
          coreKeys.endpoint(accountId, endpoint.id),
          coreKeys.catalogRoot(accountId, endpoint.id, keyData.id),
          ...(intent.kind === 'purge' ? [connectionKeys.root(accountId)] : []),
        ],
        charity: intent.kind !== 'refresh',
        ...(intent.kind === 'delete' || intent.kind === 'purge'
          ? { modelIds: 'all' as const }
          : {}),
      });
      if (removed) context.commit(() => onDeleted?.());
      if (confirmed) {
        context.commit(() => {
          if (intent.kind === 'patch' && intent.fromEditor) setEditing(false);
          if (intent.kind === 'delete' || intent.kind === 'purge') removal.close();
        });
        return { operationConfirmed: true };
      }
      return { retryAllowed };
    },
    ['user', 'core'],
    {
      clearSecrets: (reason) => {
        removal.close();
        // A development remount should still honor the link to this non-secret form.
        if (reason !== 'cleanup') setEditing(false);
      },
    },
  );
  const busy = operation.isPending || operation.isChecking || reading;
  const outcome: ActionOutcome =
    operation.outcome === 'unknown' || operation.outcome === 'conflict'
      ? operation.outcome
      : operation.outcome === 'failed'
        ? 'error'
        : null;
  const reconciliationRequired = operation.outcome === 'refresh-failed';
  const replayAttempt = operation.outcome === 'unknown' ? (operation.variables ?? null) : null;
  const editOperation = operation.variables?.kind === 'patch' && operation.variables.fromEditor;
  const editConflict = Boolean(editOperation && outcome === 'conflict');
  const closeEditor = () => {
    if (busy || replayAttempt) return;
    if (editOperation && !reconciliationRequired) operation.reset();
    setEditing(false);
  };
  const readLatest = async () => {
    if (busy || replayAttempt || reconciliationRequired) return;
    setReading(true);
    try {
      const latest = await onRefresh();
      if (!latest || !coreSessionMatchesAccount(queryClient, accountId)) return;
      if (editOperation) operation.reset();
      return latest;
    } finally {
      setReading(false);
    }
  };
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

  const physicalAvailable =
    keyData.credential_available !== false &&
    endpoint.enabled &&
    keyData.enabled &&
    keyData.suspension_state === 'none';
  const keyName = keyData.credential_note || keyData.note;
  const display =
    `${keyData.display_head}${keyData.display_head && keyData.display_tail ? '…' : ''}${keyData.display_tail}` ||
    t('common.notSet');

  const actionBlocked =
    modelsLocked ||
    busy ||
    reconciliationRequired ||
    Boolean(replayAttempt) ||
    keyData.suspension_state !== 'none';
  const removalChanged =
    removal.changed || operation.outcome === 'conflict' || keyData.suspension_state !== 'none';
  const beginRemoval = (kind: 'delete' | 'purge') => {
    if (actionBlocked) return;
    operation.reset();
    removal.begin(kind, keyName || t('endpoints.key'), display);
  };
  const retryRemoval = replayAttempt?.kind === 'delete' || replayAttempt?.kind === 'purge';
  const confirmRemoval = () => {
    const target = removal.target;
    if (!target || !removal.open || busy || removalChanged || reconciliationRequired) return;
    if (replayAttempt) {
      if (replayAttempt.kind === target.kind) void run(replayAttempt);
      return;
    }
    if (target.kind === 'delete')
      void run({ kind: 'delete', expectedRevision: target.keyRevision });
    else if (removal.credential)
      void run({
        kind: 'purge',
        credentialId: target.credentialId,
        expectedRevision: removal.credential.revision,
      });
  };
  const feedback = replayAttempt ? (
    <PendingCheck operation={operation} />
  ) : (
    <OutcomeNotice
      outcome={outcome}
      error={operation.error}
      savedRefreshFailed={reconciliationRequired}
      onCheck={() => void (operation.isSuccess ? operation.refresh() : operation.check())}
      busy={busy}
    />
  );
  const blockTitle =
    keyData.suspension_state !== 'none' ? ui('user.services.blockedAction') : undefined;
  const hasCatalog = Boolean(keyData.discovery_source_id);
  const panelHasCatalogAction =
    !summaryOnly && showModels && (hasCatalog || Boolean(endpoint.connection_id));
  const chooseCatalog = () => {
    if (!endpoint.connection_id) {
      onChooseConnection();
      return;
    }
    if (summaryOnly || focusOnEdit) {
      focusKey('edit');
      return;
    }
    closeModels();
    setCatalogReveal((current) => current + 1);
    setEditing(true);
  };
  const catalogAction = endpoint.connection_id
    ? ui('user.services.chooseCatalog')
    : ui('common.connections.moveConnection');
  return (
    <>
      <tr className="core-key-card">
        <td data-cell="title">
          <strong>{keyName || t('endpoints.key')}</strong>
          <span className="nb-sub nb-mono">{display}</span>
        </td>
        <td data-cell="status">
          <span
            className={`nb-badge nb-badge--${keyData.suspension_state !== 'none' ? 'bad' : physicalAvailable ? 'ok' : 'warn'}`}
          >
            {keyData.credential_available === false
              ? ui('common.connections.credentialUnavailable')
              : !endpoint.enabled
                ? t('browse.state.endpoint_disabled')
                : keyData.suspension_state !== 'none'
                  ? t('endpoints.securityProcessing')
                  : keyData.enabled
                    ? t('common.enabled')
                    : t('common.disabled')}
          </span>
          {keyData.browse?.donation_eligibility === 'already_donated' ? (
            <span className="nb-sub">
              <span className="nb-badge">{ui('user.services.donated')}</span>
            </span>
          ) : null}
        </td>
        <td
          className="services-key-discovery"
          data-cell="meta"
          data-label={t('endpoints.discovery')}
        >
          {discoveredCount !== null ? (
            <span className="nb-num">{discoveredCount}</span>
          ) : evidence?.state === 'failed' ? (
            <button
              type="button"
              className="nb-btn nb-btn--ghost nb-btn--sm"
              onClick={showModelPanel}
            >
              {t('endpoints.discoveryFailedTitle')}
            </button>
          ) : (
            <span>{evidence?.state === 'checking' ? t('common.working') : t('common.notSet')}</span>
          )}
          {!panelHasCatalogAction && (
            <button
              type="button"
              className="nb-btn nb-btn--ghost nb-btn--sm"
              aria-label={hasCatalog ? t('endpoints.refreshDiscovery') : catalogAction}
              title={hasCatalog ? t('endpoints.refreshDiscovery') : catalogAction}
              disabled={
                actionBlocked ||
                (hasCatalog && (!evidence || evidence.state === 'checking' || !physicalAvailable))
              }
              onClick={() =>
                hasCatalog
                  ? void run({ kind: 'refresh', evidenceRevision: evidence?.revision ?? '0' })
                  : chooseCatalog()
              }
            >
              {!hasCatalog
                ? catalogAction
                : discoveredCount !== null
                  ? '↻'
                  : t('endpoints.refreshDiscovery')}
            </button>
          )}
        </td>
        <td data-cell="meta" data-label={ui('user.services.keyLimits')}>
          {keyData.max_concurrency === 0 &&
          keyData.max_rpm === 0 &&
          keyData.concurrency_overflow !== 'queue' &&
          keyData.rpm_overflow !== 'queue' ? (
            ui('common.keyLimits.unlimited')
          ) : (
            <KeyLimitSummary
              concurrency={keyData.max_concurrency}
              rpm={keyData.max_rpm}
              queue={keyData}
            />
          )}
        </td>
        <td data-cell="meta" data-label={ui('user.services.inUse')}>
          <button
            type="button"
            className="nb-btn nb-btn--ghost nb-btn--sm"
            id={summaryOnly ? 'key-routes-' + keyData.id : undefined}
            onClick={openRoutes}
            aria-label={t('browse.modelCount', { count: keyData.browse?.model_count ?? '—' })}
          >
            {keyData.browse?.model_count ?? '—'}
          </button>
        </td>
        <td data-cell="action" className="is-action">
          <div className="nb-inline services-key-actions">
            {keyData.credential_available === false ? (
              <button
                type="button"
                className="nb-btn nb-btn--secondary nb-btn--sm"
                disabled={actionBlocked}
                onClick={() => beginRemoval('delete')}
              >
                {ui('user.services.checkKey')}
              </button>
            ) : (
              <button
                type="button"
                className="nb-btn nb-btn--secondary nb-btn--sm"
                id={summaryOnly ? 'key-models-' + keyData.id : undefined}
                onClick={showModelPanel}
              >
                {ui('user.services.viewModels')}
              </button>
            )}
            <MoreMenu
              label={`${ui('user.services.more')} · ${keyName || display}`}
              items={[
                {
                  label: <span title={blockTitle}>{ui('user.services.editKey')}</span>,
                  disabled: actionBlocked,
                  onSelect: () => {
                    if (summaryOnly || focusOnEdit) {
                      focusKey('edit');
                      return;
                    }
                    setEditing(true);
                  },
                },
                {
                  label: <span title={blockTitle}>{t('endpoints.manualTitle')}</span>,
                  disabled: actionBlocked,
                  onSelect: openManualModels,
                },
                {
                  label: <span title={blockTitle}>{ui('user.services.donateThisKey')}</span>,
                  disabled:
                    actionBlocked || !keyData.enabled || keyData.credential_available === false,
                  onSelect: () =>
                    navigate(
                      `/charity?tab=donate&preselect_endpoint_id=${encodeURIComponent(endpoint.id)}&preselect_key_id=${encodeURIComponent(keyData.id)}`,
                    ),
                },
                ...(supportsChatStoragePolicy(endpoint.connector_type)
                  ? [
                      {
                        label: (
                          <span title={blockTitle}>
                            {keyData.force_store_false
                              ? t('endpoints.storePolicyOff')
                              : t('endpoints.storePolicyOn')}
                          </span>
                        ),
                        disabled: actionBlocked,
                        onSelect: () =>
                          void run({
                            kind: 'patch',
                            input: {
                              force_store_false: !keyData.force_store_false,
                              expected_revision: keyData.revision,
                            },
                          }),
                      },
                    ]
                  : []),
                {
                  label: (
                    <span title={blockTitle}>
                      {keyData.enabled ? t('endpoints.keyToggleOff') : t('endpoints.keyToggleOn')}
                    </span>
                  ),
                  disabled: actionBlocked,
                  onSelect: () =>
                    void run({
                      kind: 'patch',
                      input: { enabled: !keyData.enabled, expected_revision: keyData.revision },
                    }),
                },
                'separator',
                {
                  label: <span title={blockTitle}>{t('endpoints.deleteKey')}…</span>,
                  disabled: actionBlocked,
                  danger: true,
                  onSelect: () => beginRemoval('delete'),
                },
                ...(keyData.credential_id && keyData.credential_available !== false
                  ? [
                      {
                        label: <span title={blockTitle}>{ui('user.services.purgeKey')}…</span>,
                        disabled: actionBlocked,
                        danger: true,
                        onSelect: () => beginRemoval('purge'),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
          <KeyRemovalDialog
            review={removal}
            changed={removalChanged}
            retrying={retryRemoval}
            busy={busy}
            begin={beginRemoval}
            onCancel={() => {
              if (busy) return;
              const keep = Boolean(retryRemoval && !removalChanged);
              if (!keep) operation.reset();
              removal.close(keep);
              if (removalChanged) void readLatest();
            }}
            onConfirm={confirmRemoval}
          >
            {feedback}
          </KeyRemovalDialog>
        </td>
      </tr>
      {!removal.open &&
      !editConflict &&
      (outcome || operation.error || reconciliationRequired || replayAttempt) ? (
        <tr className="core-key-panels core-key-feedback">
          <td colSpan={6}>
            <div className="nb-stack nb-stack--sm">
              {feedback}
              {replayAttempt && (
                <button
                  type="button"
                  className={
                    retryRemoval ? 'nb-btn nb-btn--danger-outline' : 'nb-btn nb-btn--secondary'
                  }
                  disabled={busy || reconciliationRequired}
                  onClick={() => (retryRemoval ? removal.reopen() : void run(replayAttempt))}
                >
                  {replayAttempt.kind === 'purge'
                    ? ui('user.services.purgeKey')
                    : replayAttempt.kind === 'delete'
                      ? t('endpoints.deleteKey')
                      : t('common.retrySame')}
                </button>
              )}
            </div>
          </td>
        </tr>
      ) : null}
      {!summaryOnly || editing ? (
        <tr className="core-key-panels" hidden={!showModels && !editing}>
          <td colSpan={6}>
            <ExpandablePanel
              open={showModels}
              headingRef={modelsHeading}
              preserveFocusOnMount
              initialFocus={routesOpen ? () => routeStart.current : undefined}
              initialFocusBlock="start"
              onClose={() => {
                if (!modelsLocked) closeModels();
              }}
              busy={modelsLocked}
              title={`${ui('user.services.viewModels')} · ${keyName || display}`}
              closeLabel={t('common.close')}
            >
              {modelsVisited || routesOpen ? (
                <>
                  <ServiceModelSetup
                    autoRefresh={autoRefresh}
                    onAutoRefreshStarted={onAutoRefreshStarted}
                    onLockChange={setModelsLocked}
                    accountId={accountId}
                    entry={endpoint}
                    entryKey={keyData}
                    manualActive={manualActive}
                    manualRequest={manualRequest}
                    onManualChange={rememberManual}
                  />
                  <KeyBrowseSummary
                    ref={bindRoutes}
                    accountId={accountId}
                    endpointId={endpoint.id}
                    keyData={keyData}
                    onRefresh={() => void onRefresh()}
                  />
                </>
              ) : null}
            </ExpandablePanel>
            <ExpandablePanel
              open={editing}
              onClose={closeEditor}
              title={ui('user.services.editKey')}
              closeLabel={t('common.close')}
              busy={busy || Boolean(replayAttempt)}
            >
              {editorVisited ? (
                <KeyCredentialScope
                  onBack={closeEditor}
                  onDeleted={() => {
                    setEditing(false);
                    onDeleted?.();
                  }}
                  accountId={accountId}
                  endpoint={endpoint}
                  entryKey={keyData}
                  defaultOpen={!hasCatalog}
                  revealCatalog={catalogReveal}
                />
              ) : null}
              <p className="nb-muted">{t('browse.personalLimits')}</p>
              <dl className="nb-facts">
                <div>
                  <dt>{t('endpoints.storePolicy')}</dt>
                  <dd>{keyData.force_store_false ? t('common.yes') : t('common.no')}</dd>
                </div>
                <div>
                  <dt>{t('common.updated')}</dt>
                  <dd>
                    <CoreTime value={keyData.updated_at} />
                  </dd>
                </div>
              </dl>
              {editing && (
                <EndpointKeyLimitsForm
                  keyData={keyData}
                  busy={busy || reconciliationRequired || Boolean(replayAttempt)}
                  readFailed={readFailed}
                  conflict={editConflict}
                  onCancel={closeEditor}
                  onRefresh={readLatest}
                  onSave={(input) => void run({ kind: 'patch', fromEditor: true, input })}
                />
              )}
            </ExpandablePanel>
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function EndpointDetail({
  accountId,
  endpointId,
  embedded = false,
  followService = false,
  onModelsLockChange,
}: {
  accountId: string;
  endpointId: string;
  embedded?: boolean;
  followService?: boolean;
  onModelsLockChange?: (locked: boolean) => void;
}) {
  const [modelsLocked, setModelsLocked] = useState(false);
  useEffect(() => {
    onModelsLockChange?.(modelsLocked);
    return () => onModelsLockChange?.(false);
  }, [modelsLocked, onModelsLockChange]);
  const { t } = useCoreCopy();
  const { t: text } = useTranslation();
  const { t: ui } = useRegisteredCopy(pageCopyKeys);
  const [adaptationCount, setAdaptationCount] = useState<number | null>(null);
  const [params, setParams] = useSearchState();
  const usingModels = params.has('routes_endpoint_page');
  const setUsingModels = (open: boolean) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (open) next.set('routes_endpoint_page', '1');
      else {
        next.delete('routes_endpoint_page');
        next.delete('routes_endpoint_page_size');
      }
      return next;
    });
  const [entryScopeOpen, setEntryScopeOpen] = useState(false);
  const entryScopeRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const showAdaptation = location.hash === '#request-adaptation';
  const focusAdaptation = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !showAdaptation) return;
      const summary = node.querySelector('summary');
      summary?.focus({ preventScroll: true });
      summary?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
    },
    [showAdaptation],
  );
  const focusKeyId =
    new URLSearchParams(location.search).get('key_id') ||
    new URLSearchParams(location.search).get('focus_key_id');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const filters = useResourceFilters('keys', accountId, 'keys_', 'keys_page');
  const keyPager = useUrlPagePager({
    station: 'user',
    listType: 'endpoint-keys',
    scopeKey: `${accountId}:${endpointId}`,
    scopeReady: true,
    resetKey: filters.identity,
    pageParam: 'keys_page',
    pageSizeParam: 'keys_page_size',
  });
  const { page, pageSize } = keyPager;
  const endpoint = useEndpoint(accountId, endpointId, Boolean(accountId && endpointId));
  const keys = useNumberedEndpointKeys(
    accountId,
    endpointId,
    {
      page,
      pageSize,
    },
    Boolean(
      accountId &&
      endpointId &&
      !focusKeyId &&
      !filters.blocked &&
      (!followService || (endpoint.data && !endpoint.data.connection_id)),
    ),
    filters.filters,
  );
  useResourceListScroll(
    accountId,
    !filters.blocked && Boolean(keys.data) && !keys.isPlaceholderData,
    !focusKeyId,
  );
  const previousFocus = useRef<string | null>(null);
  useEffect(() => {
    if (focusKeyId) {
      const routes = params.has(`routes_${focusKeyId}_page`);
      previousFocus.current = (routes ? 'key-routes-' : 'key-models-') + focusKeyId;
    } else if (previousFocus.current && !filters.blocked && keys.data && !keys.isFetching) {
      if (document.activeElement === document.body)
        document.getElementById(previousFocus.current)?.focus();
      previousFocus.current = null;
    }
  }, [focusKeyId, params, filters.blocked, keys.data, keys.isFetching]);
  const [addingKey, setAddingKey] = useState(false);
  const [discoverKey, setDiscoverKey] = useState<string | null>(null);
  const [lastAddedKey, setLastAddedKey] = useState<string | null>(null);
  const removal = useEndpointRemovalReview(endpoint.data);
  const donationReturnTo = donationReturnPath(location.state);
  const returnTo =
    donationReturnTo ?? listReturnPath(location.state, '/endpoints', '/issues', '/models');
  type Intent =
    | { kind: 'patch'; input: EndpointPatchInput }
    | { kind: 'delete'; expectedRevision: string; expectedScope: string };
  const operation = useRetainedOperation<Intent, void>(
    async (intent, key, context) => {
      const identity = { idempotencyKey: key, actionId: key };
      if (intent.kind === 'patch') {
        const saved = await patchEndpoint(endpointId, intent.input, identity, context.signal);
        context.commit(() =>
          storeConfirmedResource(queryClient, coreKeys.endpoint(accountId, endpointId), saved),
        );
      } else
        await deleteEndpoint(
          endpointId,
          intent.expectedRevision,
          intent.expectedScope,
          identity,
          context.signal,
        );
      context.commit(() => {
        if (intent.kind === 'patch') setEntryScopeOpen(false);
        else removal.close();
      });
    },
    async (intent, error, context) => {
      let confirmed = false;
      let retryAllowed = false;
      if (error && isOutcomeUnknown(error)) {
        try {
          if (intent.kind === 'delete') {
            const current = await getEndpointDeletionReview(endpointId, context.signal);
            context.assertCurrent();
            retryAllowed =
              current.revision === intent.expectedRevision &&
              current.scope === intent.expectedScope;
            if (!retryAllowed) removal.markChanged();
          } else {
            const current = await getEndpoint(endpointId, context.signal);
            context.assertCurrent();
            retryAllowed = current.revision === intent.input.expected_revision;
            confirmed =
              BigInt(current.revision) > BigInt(intent.input.expected_revision) &&
              Object.entries(intent.input).every(
                ([field, value]) =>
                  field === 'expected_revision' || current[field as keyof Endpoint] === value,
              );
          }
        } catch (caught) {
          if (intent.kind === 'delete' && isNotFoundError(caught)) confirmed = true;
          else throw caught;
        }
      }
      const deleted = intent.kind === 'delete' && (!error || confirmed);
      context.assertCurrent();
      void invalidateResourceDependents(queryClient, accountId, {
        endpointId,
        queryKeys: deleted ? [] : [coreKeys.endpoint(accountId, endpointId)],
        charity: true,
        ...(intent.kind === 'delete' ? { modelIds: 'all' as const } : {}),
      });
      if (deleted) {
        context.commit(() => {
          queryClient.removeQueries({ queryKey: coreKeys.endpoint(accountId, endpointId) });
          navigate(returnTo, { state: endpointReturnState(location.state, returnTo) });
        });
      } else {
        if (!error || confirmed) context.commit(() => setEntryScopeOpen(false));
      }
      if (confirmed) return { operationConfirmed: true };
      return { retryAllowed };
    },
    ['user', 'core'],
    {
      clearSecrets: () => {
        removal.close();
        setEntryScopeOpen(false);
        setAddingKey(false);
      },
    },
  );
  const busy = operation.isPending || operation.isChecking;
  const outcome: ActionOutcome =
    operation.outcome === 'unknown' || operation.outcome === 'conflict'
      ? operation.outcome
      : operation.outcome === 'failed'
        ? 'error'
        : null;
  const reconciliationRequired = operation.outcome === 'refresh-failed';
  const replayAttempt = operation.outcome === 'unknown' ? (operation.variables ?? null) : null;
  const runEndpointAction = async (intent: Intent) => {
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

  if (endpoint.isPending && !endpoint.data)
    return (
      <div className="page page--detail core-page">
        <CoreLoading />
      </div>
    );
  const recoveringSettings =
    entryScopeOpen && !replayAttempt && isTemporaryReadError(endpoint.error);
  if (
    !endpoint.data ||
    isForbidden(endpoint.error) ||
    isUnauthorized(endpoint.error) ||
    (endpoint.error && !replayAttempt && !recoveringSettings) ||
    isForbidden(keys.error) ||
    isUnauthorized(keys.error) ||
    (isNotFoundError(keys.error) && replayAttempt?.kind !== 'delete')
  )
    return (
      <div className="page page--detail core-page">
        <CoreErrorPanel
          error={endpoint.error ?? keys.error ?? new Error('The endpoint details are unavailable.')}
          onRetry={() => void endpoint.refetch()}
        />
      </div>
    );

  if (followService && endpoint.data.connection_id) {
    const params = new URLSearchParams(location.search);
    params.set('connection_id', endpoint.data.connection_id);
    params.set('endpoint_id', endpointId);
    params.set('connection_view', 'entries');
    return (
      <Navigate
        replace
        to={'/endpoints?' + params.toString() + location.hash}
        state={location.state}
      />
    );
  }

  const retryRemoval = replayAttempt?.kind === 'delete';
  const removalChanged = removal.changed || operation.outcome === 'conflict';
  const removeEndpoint = async () => {
    if (
      !removal.open ||
      !removal.data ||
      !removal.target ||
      removalChanged ||
      busy ||
      reconciliationRequired ||
      replayAttempt?.kind === 'patch'
    )
      return;
    await runEndpointAction(
      retryRemoval
        ? replayAttempt
        : {
            kind: 'delete',
            expectedRevision: removal.target.revision,
            expectedScope: removal.data.scope,
          },
    );
  };
  const feedback = retryRemoval ? (
    <PendingCheck operation={operation} />
  ) : (
    <OutcomeNotice
      outcome={outcome}
      error={operation.error}
      savedRefreshFailed={operation.outcome === 'refresh-failed'}
      onCheck={() => void (operation.isSuccess ? operation.refresh() : operation.check())}
      busy={busy}
    />
  );

  const chooseConnection = () => {
    setEntryScopeOpen(true);
    entryScopeRef.current?.scrollIntoView?.({ block: 'start' });
    entryScopeRef.current?.querySelector('summary')?.focus();
  };

  const showAddedKey = (key: EndpointKey) => {
    queryClient.setQueryData(coreKeys.focusedEndpointKey(accountId, endpointId, key.id), key);
    setAddingKey(false);
    setDiscoverKey(key.id);
    setLastAddedKey(key.id);
    const next = new URLSearchParams(location.search);
    next.delete('edit_key');
    if (key.discovery_source_id) next.delete('manual_key');
    else next.set('manual_key', key.id);
    next.delete('key_id');
    next.set('focus_key_id', key.id);
    navigate(location.pathname + '?' + next.toString(), { state: location.state });
  };
  const keysTitle = text('user.services.keysForEndpoint', {
    endpoint: endpoint.data.note || endpoint.data.base_url,
  });
  const keyActions = (
    <>
      <button
        type="button"
        className="nb-btn nb-btn--primary"
        disabled={addingKey || reconciliationRequired || Boolean(replayAttempt)}
        onClick={() => setAddingKey(true)}
      >
        ＋ {t('endpoints.addKey')}
      </button>
      <MoreMenu
        label={ui('user.services.more')}
        items={[
          {
            label: endpoint.data.enabled ? t('endpoints.toggleOff') : t('endpoints.toggleOn'),
            disabled: busy || reconciliationRequired || Boolean(replayAttempt),
            onSelect: () =>
              void runEndpointAction({
                kind: 'patch',
                input: {
                  enabled: !endpoint.data.enabled,
                  expected_revision: endpoint.data.revision,
                },
              }),
          },
        ]}
      />
    </>
  );

  const settings = (
    <div key="settings" ref={entryScopeRef}>
      <EntryScope
        accountId={accountId}
        endpoint={endpoint.data}
        readback={endpoint}
        open={entryScopeOpen}
        onOpenChange={setEntryScopeOpen}
      />
    </div>
  );
  const pageClass = `${embedded ? '' : 'page page--detail core-page'} core-stack services-page services-detail services-detail--${endpoint.data.enabled ? 'enabled' : 'disabled'}`;
  if (recoveringSettings)
    return (
      <div className={pageClass}>
        <section className="nb-panel" key="summary">
          <div className="nb-panel__body">{settings}</div>
        </section>
      </div>
    );

  return (
    <div className={pageClass}>
      {embedded ? (
        <SectionHead
          title={endpoint.data.note || endpoint.data.base_url}
          description={endpoint.data.enabled ? t('common.enabled') : t('common.disabled')}
          actions={keyActions}
        />
      ) : (
        <PageHeader
          title={
            endpoint.data.note ||
            (endpoint.data.origin.kind === 'mainstream'
              ? endpoint.data.origin.name
              : t('endpoints.detailsTitle'))
          }
          description={endpoint.data.enabled ? t('common.enabled') : t('common.disabled')}
          back={
            <Link to={returnTo} state={endpointReturnState(location.state, returnTo)}>
              {donationReturnTo
                ? ui(
                    donationReturnTo.startsWith('/charity/donations/')
                      ? 'user.charity.backToDonation'
                      : 'user.charity.backToDonations',
                  )
                : returnTo.split('?')[0] === '/models'
                  ? text('user.services.backToModelSources')
                  : returnTo.split('?')[0] === '/issues'
                    ? text('user.records.issues')
                    : t('endpoints.title')}
            </Link>
          }
          actions={
            <div className="nb-inline">
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={busy || reconciliationRequired || Boolean(replayAttempt)}
                onClick={chooseConnection}
              >
                {ui('user.workflows.editService')}
              </button>
              {keyActions}
            </div>
          }
        />
      )}
      <section className="nb-panel" key="summary">
        <div className="nb-panel__body">
          <dl className="nb-facts services-summary-facts">
            <div>
              <dt>{t('endpoints.baseUrl')}</dt>
              <dd>
                <SafeCopyValue value={endpoint.data.base_url} label={t('endpoints.baseUrl')} />
                <EndpointTransportNotice url={endpoint.data.base_url} />
              </dd>
            </div>
            <div>
              <dt>{t('endpoints.connector')}</dt>
              <dd>
                <ConnectorLabel
                  value={endpoint.data.configuration_type ?? endpoint.data.connector_type}
                />
              </dd>
            </div>
            <div>
              <dt>{t('endpoints.origin')}</dt>
              <dd>
                {endpoint.data.origin.kind === 'mainstream'
                  ? t('endpoints.originMainstream', { name: endpoint.data.origin.name })
                  : t('endpoints.originCustom')}
                {endpoint.data.browse?.mainstream_categories?.length ? (
                  <div className="core-resource-summary">
                    {endpoint.data.browse.mainstream_categories.map((category) => (
                      <StatusPill key={category} tone="success">
                        {t(`endpoints.category.${category}`)}
                      </StatusPill>
                    ))}
                  </div>
                ) : null}
              </dd>
            </div>
            <div>
              <dt>{ui('user.services.modelsUsing')}</dt>
              <dd>
                <button
                  type="button"
                  className="nb-btn nb-btn--ghost nb-btn--sm"
                  aria-label={text('user.services.showEndpointModels', {
                    total: endpoint.data.browse?.model_count ?? '—',
                  })}
                  aria-expanded={usingModels}
                  onClick={() => setUsingModels(!usingModels)}
                >
                  {endpoint.data.browse?.model_count ?? '—'}
                </button>
              </dd>
            </div>
          </dl>
          <p className="nb-small nb-muted">{t('endpoints.detailsDescription')}</p>
          {settings}
          {!removal.open && !retryRemoval && feedback}
          {replayAttempt && !retryRemoval ? (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={busy || reconciliationRequired}
              onClick={() => void runEndpointAction(replayAttempt)}
            >
              {t('common.retrySame')}
            </button>
          ) : null}
        </div>
      </section>
      <ExpandablePanel
        open={usingModels}
        onClose={() => setUsingModels(false)}
        dismissOnEscape
        title={ui('user.services.modelsUsing')}
        closeLabel={t('common.close')}
      >
        {usingModels ? (
          <EndpointBindingPages accountId={accountId} endpointId={endpointId} />
        ) : null}
        <Link className="nb-btn nb-btn--secondary" to="/models">
          {t('models.title')}
        </Link>
      </ExpandablePanel>

      {addingKey ? (
        endpoint.data.connection_id ? (
          <ExpandablePanel
            open
            title={t('endpoints.addKey')}
            closeLabel={t('common.close')}
            onClose={() => setAddingKey(false)}
          >
            <CredentialGrantForm
              accountId={accountId}
              connectionId={endpoint.data.connection_id}
              endpoint={endpoint.data}
              allowExisting={(() => {
                const cached = queryClient.getQueryData<Connection>([
                  ...connectionKeys.root(accountId),
                  'connection',
                  endpoint.data.connection_id,
                ]);
                return !(
                  cached &&
                  cached.entry_count === '1' &&
                  cached.credential_count === endpoint.data.key_count
                );
              })()}
              onSaved={showAddedKey}
            />
          </ExpandablePanel>
        ) : (
          <AddEndpointKeyForm
            onSaved={showAddedKey}
            accountId={accountId}
            endpoint={endpoint.data}
            onClose={() => setAddingKey(false)}
          />
        )
      ) : null}
      {focusKeyId && lastAddedKey === focusKeyId ? (
        <p role="status">{text('user.services.keyAdded')}</p>
      ) : null}
      {focusKeyId ? (
        <FocusedEndpointKey
          key={focusKeyId}
          autoRefresh={discoverKey === focusKeyId}
          onAutoRefreshStarted={() => setDiscoverKey(null)}
          accountId={accountId}
          endpoint={endpoint.data}
          keyId={focusKeyId}
          onChooseConnection={chooseConnection}
          onModelsLockChange={setModelsLocked}
        />
      ) : null}
      {!focusKeyId ? (
        <section className="core-card" aria-busy={keys.isFetching}>
          {!filters.blocked ? <QueryFeedback query={keys} /> : null}
          <div className="core-card__header">
            <h2>{t('endpoints.key')}</h2>
          </div>
          {BigInt(endpoint.data.key_count) > 10n || filters.active ? (
            <ResourceFilterBar control={filters} />
          ) : null}
          <div {...keyPager.results(keysTitle)}>
            {!filters.blocked && keys.error && keys.data ? (
              <CoreErrorPanel compact error={keys.error} onRetry={() => void keys.refetch()} />
            ) : null}
            {filters.blocked ? null : keys.isPending && !keys.data ? (
              <CoreLoading />
            ) : !keys.data ? (
              <CoreErrorPanel
                error={keys.error ?? new Error('The key details are unavailable.')}
                onRetry={() => void keys.refetch()}
              />
            ) : keys.data.data.length === 0 && filters.active ? (
              <FilteredResourceEmpty control={filters} />
            ) : keys.data.data.length === 0 ? (
              <CoreEmpty title={t('endpoints.noKeysTitle')} body={t('endpoints.noKeysBody')} />
            ) : (
              <DataTable<EndpointKey>
                wrapClassName="services-key-table"
                caption={keysTitle}
                columns={[
                  { key: 'key', header: t('endpoints.key'), cell: 'title', render: () => null },
                  {
                    key: 'state',
                    header: t('endpoints.keyState'),
                    cell: 'status',
                    render: () => null,
                  },
                  {
                    key: 'discovery',
                    header: t('endpoints.discovery'),
                    cell: 'meta',
                    render: () => null,
                  },
                  {
                    key: 'limits',
                    header: ui('user.services.keyLimits'),
                    cell: 'meta',
                    render: () => null,
                  },
                  {
                    key: 'inUse',
                    header: ui('user.services.inUse'),
                    cell: 'meta',
                    render: () => null,
                  },
                  {
                    key: 'actions',
                    header: <span className="nb-sr">{ui('user.services.more')}</span>,
                    cell: 'action',
                    render: () => null,
                  },
                ]}
                rows={keys.data.data}
                rowKey={(keyData) => keyData.id}
                renderRow={(keyData) => (
                  <EndpointKeyCard
                    summaryOnly={keys.data!.pagination.total_items !== '1'}
                    initialModelsOpen={keys.data!.pagination.total_items === '1'}
                    // A revised note might no longer match the current filter.
                    focusOnEdit={filters.active}
                    onModelsLockChange={setModelsLocked}
                    accountId={accountId}
                    endpoint={endpoint.data}
                    keyData={keyData}
                    readFailed={Boolean(keys.error)}
                    onRefresh={async () => {
                      const result = await keys.refetch();
                      if (!result.error)
                        return result.data?.data.find((row) => row.id === keyData.id);
                    }}
                    onChooseConnection={chooseConnection}
                  />
                )}
              />
            )}
          </div>
          {!filters.blocked && keys.data ? (
            <PagePagination
              metadata={keys.data.pagination}
              {...keyPager.controls}
              busy={filters.changing || modelsLocked || keys.isPlaceholderData || addingKey || busy}
            />
          ) : null}
        </section>
      ) : null}
      <div id="request-adaptation" ref={focusAdaptation}>
        <Fold
          defaultOpen={showAdaptation}
          lazy
          title={ui('user.services.adaptation')}
          meta={
            adaptationCount === null
              ? undefined
              : adaptationCount
                ? ui('user.services.adaptationCount', { count: adaptationCount })
                : ui('user.services.adaptationNone')
          }
        >
          <p className="nb-small nb-muted">{ui('user.services.adaptationHelp')}</p>
          <RequestAdaptationEditor
            key={`${accountId}:${endpoint.data.id}`}
            url={`/api/endpoints/${encodeURIComponent(endpoint.data.id)}/request-adaptation`}
            scope="endpoint"
            inFold
            connectorType={endpoint.data.connector_type}
            editable
            onConfiguredCount={setAdaptationCount}
          />
        </Fold>
      </div>
      <section className="nb-panel nb-panel--danger">
        <div className="core-card__header">
          <h2>{t('endpoints.deleteEndpoint')}</h2>
        </div>
        <p>
          {ui('user.services.deleteImpact', {
            keys: endpoint.data.key_count,
            models: endpoint.data.browse?.model_count ?? '—',
          })}
        </p>
        {retryRemoval && !removal.open && feedback}
        <div className="core-row-actions">
          <span />
          <button
            type="button"
            className="nb-btn nb-btn--danger-outline"
            disabled={busy || reconciliationRequired || replayAttempt?.kind === 'patch'}
            onClick={() => {
              if (retryRemoval) {
                removal.reopen();
                return;
              }
              operation.reset();
              removal.begin();
            }}
          >
            {t('endpoints.deleteEndpoint')}
          </button>
        </div>
      </section>
      <ConfirmDialog
        open={removal.open}
        title={t('endpoints.deleteEndpointTitle')}
        description={
          removal.target && (
            <div className="nb-stack nb-stack--sm">
              {removal.target.note && (
                <strong>
                  <bdi>{removal.target.note}</bdi>
                </strong>
              )}
              <bdi>{removal.target.base_url}</bdi>
              {removal.data && removal.data.key_count !== '0' && (
                <dl className="nb-facts nb-facts--inline">
                  {(
                    [
                      ['user.services.removeKeyEntries', removal.data.key_count],
                      ['user.services.removeManualEntries', removal.data.manual_count],
                      ['user.services.affectedPersonalModels', removal.data.model_count],
                      ['user.services.affectedDonations', removal.data.donation_count],
                    ] as const
                  ).map(([key, count]) =>
                    count === '0' ? null : (
                      <div key={key}>
                        <dt>{ui(key)}</dt>
                        <dd>{count}</dd>
                      </div>
                    ),
                  )}
                </dl>
              )}
              <span>{t('endpoints.deleteEndpointBody')}</span>
            </div>
          )
        }
        confirmLabel={retryRemoval ? t('common.retrySame') : t('endpoints.deleteEndpoint')}
        danger
        busy={busy}
        confirmDisabled={!removal.data || removalChanged}
        onCancel={() => {
          if (busy) return;
          const keep = retryRemoval && !removalChanged;
          if (!keep) operation.reset();
          if (removal.data && removal.data.revision !== endpoint.data.revision)
            void endpoint.refetch();
          removal.close(keep);
        }}
        onConfirm={() => void removeEndpoint()}
      >
        {removalChanged ? (
          <p className="core-inline-warning" role="alert">
            {t('common.removeChanged')}
          </p>
        ) : removal.error ? (
          <CoreErrorPanel compact error={removal.error} onRetry={removal.begin} />
        ) : !removal.data ? (
          <CoreLoading />
        ) : (
          feedback
        )}
      </ConfirmDialog>
    </div>
  );
}

function FocusedEndpointKey({
  accountId,
  endpoint,
  keyId,
  autoRefresh,
  onAutoRefreshStarted,
  onChooseConnection,
  onModelsLockChange,
}: {
  autoRefresh?: boolean;
  onAutoRefreshStarted?: () => void;
  onModelsLockChange?: (locked: boolean) => void;
  accountId: string;
  endpoint: Endpoint;
  keyId: string;
  onChooseConnection: () => void;
}) {
  const { t } = useCoreCopy();
  const { t: text } = useTranslation();
  const { t: ui } = useRegisteredCopy(pageCopyKeys);
  const navigate = useNavigate();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const editKey = params.get('edit_key') === '1';
  params.delete('focus_key_id');
  params.delete('key_id');
  params.delete('edit_key');
  params.delete('manual_key');
  params.delete('routes_' + keyId + '_page');
  params.delete('routes_' + keyId + '_page_size');
  const listPath = location.pathname + (params.size ? '?' + params.toString() : '');
  const current = useQuery({
    queryKey: coreKeys.focusedEndpointKey(accountId, endpoint.id, keyId),
    queryFn: ({ signal }) => getEndpointKey(endpoint.id, keyId, signal),
    // The creation flow just seeded this exact key before opening discovery.
    refetchOnMount: autoRefresh ? true : 'always',
    refetchInterval: (query) =>
      !query.state.error && query.state.data?.browse?.discovery.state === 'checking'
        ? 1_000
        : false,
  });
  return (
    <section className="core-card">
      <Link className="nb-btn nb-btn--secondary" to={listPath} state={location.state}>
        {text('user.services.backToAllKeys')}
      </Link>
      {current.error && current.data && isTemporaryReadError(current.error) ? (
        <CoreErrorPanel compact error={current.error} onRetry={() => void current.refetch()} />
      ) : null}
      {current.isPending ? (
        <CoreLoading />
      ) : !current.data || (current.error && !isTemporaryReadError(current.error)) ? (
        <CoreErrorPanel error={current.error} onRetry={() => void current.refetch()} />
      ) : (
        <DataTable<EndpointKey>
          wrapClassName="services-key-table"
          caption={t('endpoints.key')}
          columns={[
            { key: 'key', header: t('endpoints.key'), cell: 'title', render: () => null },
            { key: 'state', header: t('endpoints.keyState'), cell: 'status', render: () => null },
            {
              key: 'discovery',
              header: t('endpoints.discovery'),
              cell: 'meta',
              render: () => null,
            },
            {
              key: 'limits',
              header: ui('user.services.keyLimits'),
              cell: 'meta',
              render: () => null,
            },
            {
              key: 'inUse',
              header: ui('user.services.inUse'),
              cell: 'meta',
              render: () => null,
            },
            {
              key: 'actions',
              header: <span className="nb-sr">{ui('user.services.more')}</span>,
              cell: 'action',
              render: () => null,
            },
          ]}
          rows={[current.data]}
          rowKey={(row) => row.id}
          renderRow={(row) => (
            <EndpointKeyCard
              accountId={accountId}
              endpoint={endpoint}
              keyData={row}
              readFailed={Boolean(current.error)}
              onRefresh={async () => {
                const result = await current.refetch();
                if (!result.error) return result.data;
              }}
              onChooseConnection={onChooseConnection}
              autoRefresh={autoRefresh}
              onAutoRefreshStarted={onAutoRefreshStarted}
              onDeleted={() => navigate(listPath, { replace: true, state: location.state })}
              initialModelsOpen={!editKey}
              initialEditing={editKey}
              onModelsLockChange={onModelsLockChange}
            />
          )}
        />
      )}
    </section>
  );
}
