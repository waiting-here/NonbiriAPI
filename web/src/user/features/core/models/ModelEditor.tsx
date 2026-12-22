import { SamplingPolicyField } from '@shared/components/SamplingPolicy';
import { isRouteStrategy } from '../types';
import { useTranslation } from 'react-i18next';
import { SessionHeaderFields } from '@shared/components/charity/SessionHeaderFields';
import {
  buildSessionHeaders,
  isUnavailableSessionHeader,
  sameSessionHeaders,
  sessionHeaderDraft,
  validSessionHeaderDraft,
  type SessionHeaderInput,
} from '@shared/sessionHeaders';
import { CloudflareProxyField } from '@shared/components/CloudflareProxyField';
import { Field, Fields, FormActions, Segmented } from '@shared/components/ui';
import {
  compareModelEdits,
  savedFields,
  type RevisionFields,
  type RevisionField,
} from './personalRevision';
import { sameRolePolicy } from './policy';
import { ModelTypesField, ModelTypesSummary } from '@shared/components/ModelTypesField';
import { RolePolicyEditor } from '@shared/components/RolePolicyEditor';
import { TransportRuleField, TransportRuleSummary } from '@shared/components/TransportRuleField';
import {
  Button,
  Note,
  Fold,
  Panel,
  PanelBody,
  PanelHead,
  SaveBar,
  Toggle,
} from '@shared/components/ui';
import { useRegisteredCopy } from '@shared/i18n/useRegisteredCopy';
import { sameModelTypes, type ModelType } from '@shared/modelTypes';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { buildRolePolicy, draftFromRolePolicy, type RolePolicy } from '@shared/rolePolicy';
import { isTransportRule } from '@shared/transportRule';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createModel, getModel, patchModel } from '../api';
import { CoreErrorPanel } from '../components';
import { useCoreCopy } from '../copy';
import { personalNameError } from '../catalogInput';
import {
  useModel,
  coreKeys,
  invalidateResourceDependents,
  storeConfirmedResource,
} from '../queries';
import { isOutcomeUnknown } from '../request';
import { readResourceResult, resourceStatus } from '../resourceOperation';
import type { Model, ModelCreateInput, ModelPatchInput } from '../types';
import { advancedHelpKey, useModelText } from './copy';

import { asNotice, isAccessLoss, type VisibleOutcome } from './feedback';

const roleSummaryKeys = {
  title: 'common.rolePolicy.title',
  defaultAction: 'common.rolePolicy.defaultAction',
  nativeHelp: 'common.rolePolicy.nativeHelp',
  toolsHelp: 'common.rolePolicy.toolsHelp',
  native: 'common.rolePolicy.action.native',
  passthrough: 'common.rolePolicy.action.passthrough',
  system: 'common.rolePolicy.action.system',
  user: 'common.rolePolicy.action.user',
  assistant: 'common.rolePolicy.action.assistant',
  reject: 'common.rolePolicy.action.reject',
} as const;

export function ModelRoleSummary({ policy }: { policy?: RolePolicy }) {
  const { t: text } = useRegisteredCopy(roleSummaryKeys);
  const current = policy ?? { default_action: 'native', rules: {} };
  return (
    <section className="core-card">
      <h2>{text('title')}</h2>
      <dl className="core-detail-list">
        <div>
          <dt>{text('defaultAction')}</dt>
          <dd>{text(current.default_action)}</dd>
        </div>
        {Object.entries(current.rules).map(([role, action]) => (
          <div key={role}>
            <dt>{role}</dt>
            <dd>{text(action)}</dd>
          </div>
        ))}
      </dl>
      <p className="core-muted">{text('nativeHelp')}</p>
      <p className="core-muted">{text('toolsHelp')}</p>
    </section>
  );
}

export function ModelEditor({
  accountId,
  initial: opened,
  inSheet = false,
  onCancel,
  onSaved,
  onCapabilityLoss,
}: {
  accountId: string;
  initial?: Model;
  inSheet?: boolean;
  onCancel: () => void;
  onSaved: (model: Model) => void;
  onCapabilityLoss?: (error: unknown) => void;
}) {
  const { t } = useCoreCopy();
  const { t: sharedText } = useTranslation();
  const queryClient = useQueryClient();
  const [initial, setInitial] = useState(opened);
  const [provider, setProvider] = useState(initial?.provider ?? '');
  const [modelName, setModelName] = useState(initial?.model ?? '');
  const [strategy, setStrategy] = useState(initial?.route_strategy ?? 'cache_balanced');
  const [modelTypes, setModelTypes] = useState<ModelType[]>(
    initial?.model_types ?? ['chat_completions'],
  );
  const [showTypeError, setShowTypeError] = useState(false);
  const [cloudflareProxy, setCloudflareProxy] = useState(initial?.cloudflare_proxy_enabled ?? true);
  const [sessionHeaders, setSessionHeaders] = useState(() =>
    sessionHeaderDraft(initial?.session_headers),
  );
  const headersReadOnly = initial?.session_headers?.some(isUnavailableSessionHeader);
  const headersChanged =
    !headersReadOnly && !sameSessionHeaders(sessionHeaders, initial?.session_headers);
  const headersInvalid = !validSessionHeaderDraft(sessionHeaders);
  const [silentRetry, setSilentRetry] = useState(initial?.silent_retry ?? false);
  const [transportRule, setTransportRule] = useState(initial?.transport_rule ?? 'passthrough');
  const [flattenTools, setFlattenTools] = useState(initial?.flatten_tool_calls ?? false);
  const [autoIgnore, setAutoIgnore] = useState(
    initial?.auto_ignore_unsupported_parameters ?? false,
  );
  const [roleDraft, setRoleDraft] = useState(() => draftFromRolePolicy(initial?.role_policy));
  const roleResult = buildRolePolicy(roleDraft);
  const textModel = useModelText();
  const formRef = useRef<HTMLFormElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const [checkingRevision, setCheckingRevision] = useState(false);
  const [revisionFailed, setRevisionFailed] = useState(false);
  const [conflicts, setConflicts] = useState<RevisionField[]>([]);
  const [loadedRevision, setLoadedRevision] = useState(false);
  const modelRead = useModel(accountId, initial?.id, false);
  const version: RevisionFields = {
    name: provider + '/' + modelName,
    strategy,
    types: modelTypes,
    headers: sessionHeaders,
    transport: transportRule,
    roles: roleResult.policy ?? null,
  };
  const applyField = (key: RevisionField, next: Model) => {
    switch (key) {
      case 'name':
        setProvider(next.provider);
        setModelName(next.model);
        break;
      case 'strategy':
        setStrategy(next.route_strategy);
        break;
      case 'types':
        setModelTypes(next.model_types);
        setShowTypeError(false);
        break;
      case 'headers':
        setSessionHeaders(sessionHeaderDraft(next.session_headers));
        break;
      case 'transport':
        setTransportRule(next.transport_rule);
        break;
      case 'roles':
        setRoleDraft(draftFromRolePolicy(next.role_policy));
        break;
    }
  };

  const providerError = personalNameError(sharedText, provider, true);
  const modelError = personalNameError(sharedText, modelName);
  const nameInvalid = Boolean(!provider || !modelName || providerError || modelError);
  const [permissionLost, setPermissionLost] = useState<unknown>(null);
  const savedResult = useRef<Model | null>(null);
  const operation = useRetainedOperation<ModelCreateInput | ModelPatchInput, Model>(
    async (input, key, context) => {
      try {
        const identity = { idempotencyKey: key, actionId: key };
        const saved = initial
          ? await patchModel(initial.id, input as ModelPatchInput, identity, context.signal)
          : await createModel(input as ModelCreateInput, identity, context.signal);
        context.commit(() => {
          savedResult.current = saved;
          storeConfirmedResource(queryClient, coreKeys.model(accountId, saved.id), saved);
        });
        return saved;
      } catch (error) {
        if (isAccessLoss(error))
          context.commit(() => {
            setPermissionLost(error);
            onCapabilityLoss?.(error);
          });
        throw error;
      }
    },
    async (input, error, context) => {
      let confirmed = false;
      let retryAllowed = false;
      if (error && !initial && isOutcomeUnknown(error) && context.operationKey) {
        const status = await resourceStatus(context.operationKey, context.signal);
        context.assertCurrent();
        retryAllowed = status.status === 'not_recorded';
        const result = await readResourceResult(
          { kind: 'model', row: '', input: input as ModelCreateInput },
          status,
          context.signal,
        );
        if (result?.kind === 'model') {
          context.commit(() => {
            savedResult.current = result.model;
            storeConfirmedResource(
              queryClient,
              coreKeys.model(accountId, result.model.id),
              result.model,
            );
          });
          confirmed = true;
        }
      } else if (error && initial && isOutcomeUnknown(error)) {
        const current = await getModel(initial.id, context.signal);
        context.assertCurrent();
        const patch = input as ModelPatchInput;
        retryAllowed = current.revision === patch.expected_revision;
        confirmed =
          BigInt(current.revision) > BigInt(patch.expected_revision) &&
          Object.entries(patch).every(
            ([field, value]) =>
              field === 'expected_revision' ||
              (field === 'session_headers'
                ? sameSessionHeaders(current.session_headers, value as SessionHeaderInput[])
                : field === 'model_types'
                  ? sameModelTypes(current.model_types, value as ModelType[])
                  : field === 'role_policy'
                    ? sameRolePolicy(current.role_policy, value as RolePolicy)
                    : current[field as keyof Model] === value),
          );
        if (confirmed)
          context.commit(() => {
            savedResult.current = current;
          });
      }
      context.assertCurrent();
      void invalidateResourceDependents(queryClient, accountId, {
        queryKeys: initial ? [coreKeys.model(accountId, initial.id)] : [],
      });
      if (!error || confirmed) {
        const saved = savedResult.current;
        if (saved) context.commit(() => onSaved(saved));
      }
      if (confirmed) return { operationConfirmed: true };
      return { retryAllowed };
    },
    ['user', 'core'],
    {
      clearSecrets: () => {
        savedResult.current = null;
      },
    },
  );
  const busy = operation.isPending || operation.isChecking || checkingRevision,
    hasAttempt = busy || operation.outcome === 'unknown';
  const outcome: VisibleOutcome =
    operation.outcome === 'unknown' || operation.outcome === 'conflict'
      ? operation.outcome
      : operation.outcome === 'failed'
        ? 'error'
        : null;
  const stale = !!initial && outcome === 'conflict';
  const reviewRequired = stale || conflicts.length !== 0;
  useEffect(() => {
    if (busy || (!reviewRequired && !loadedRevision && !revisionFailed)) return;
    const node = noticeRef.current;
    node?.focus({ preventScroll: true });
    node?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  }, [busy, reviewRequired, loadedRevision, revisionFailed, conflicts.length]);

  const loadLatest = async () => {
    if (!initial || busy || !stale) return;
    setCheckingRevision(true);
    setRevisionFailed(false);
    try {
      const result = await modelRead.refetch();
      const next = result.data;
      if (
        result.isError ||
        !next ||
        next.id !== initial.id ||
        BigInt(next.revision) < BigInt(initial.revision)
      ) {
        setRevisionFailed(true);
        return;
      }
      const edits = compareModelEdits(initial, version, next);
      for (const key of edits.incoming) applyField(key, next);
      // There are only two boolean states. When both editors changed one
      // they agreed on the new value, so there is nothing to choose.
      if (cloudflareProxy === initial.cloudflare_proxy_enabled)
        setCloudflareProxy(next.cloudflare_proxy_enabled);
      if (silentRetry === initial.silent_retry) setSilentRetry(next.silent_retry);
      if (flattenTools === initial.flatten_tool_calls) setFlattenTools(next.flatten_tool_calls);
      if (autoIgnore === (initial.auto_ignore_unsupported_parameters ?? false))
        setAutoIgnore(next.auto_ignore_unsupported_parameters ?? false);
      setInitial(next);
      setConflicts(edits.conflicts);
      setLoadedRevision(true);
      operation.reset();
    } catch {
      setRevisionFailed(true);
    } finally {
      setCheckingRevision(false);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || reviewRequired) return;
    if (operation.isSuccess) {
      await operation.refresh();
      return;
    }
    if (operation.outcome === 'unknown' && operation.variables) {
      if (await operation.checkForRetry())
        await operation.mutateAsync(operation.variables).catch(() => undefined);
      return;
    }
    if (initial && dirtyCount === 0) return;
    let input = operation.outcome === 'unknown' ? operation.variables : undefined;
    if (!input) {
      if (modelTypes.length === 0) {
        setShowTypeError(true);
        return;
      }
      if (!roleResult.policy || headersInvalid) return;
      if (nameInvalid) return;
      input = {
        provider,
        model: modelName,
        ...(isRouteStrategy(strategy) && (!initial || strategy !== initial.route_strategy)
          ? { route_strategy: strategy }
          : {}),
        model_types: modelTypes,
        ...(!initial || headersChanged
          ? { session_headers: buildSessionHeaders(sessionHeaders) }
          : {}),
        cloudflare_proxy_enabled: cloudflareProxy,
        silent_retry: silentRetry,
        ...(isTransportRule(transportRule) && (!initial || transportRule !== initial.transport_rule)
          ? { transport_rule: transportRule }
          : {}),
        flatten_tool_calls: flattenTools,
        ...(autoIgnore !== (initial?.auto_ignore_unsupported_parameters ?? false)
          ? { auto_ignore_unsupported_parameters: autoIgnore }
          : {}),
        role_policy: roleResult.policy,
        ...(initial ? { expected_revision: initial.revision } : {}),
      };
    }
    setLoadedRevision(false);
    setLoadedRevision(false);
    await operation.mutateAsync(input).catch(() => undefined);
  };

  if (permissionLost) {
    return (
      <section className="core-card">
        <CoreErrorPanel compact error={permissionLost} />
      </section>
    );
  }

  const dirtyCount = initial
    ? [
        provider !== initial.provider,
        modelName !== initial.model,
        strategy !== initial.route_strategy,
        !sameModelTypes(modelTypes, initial.model_types),
        headersChanged,
        cloudflareProxy !== initial.cloudflare_proxy_enabled,
        silentRetry !== initial.silent_retry,
        transportRule !== initial.transport_rule,
        flattenTools !== initial.flatten_tool_calls,
        autoIgnore !== (initial.auto_ignore_unsupported_parameters ?? false),
        !roleResult.policy || !sameRolePolicy(initial.role_policy, roleResult.policy),
      ].filter(Boolean).length
    : 0;
  const isDefault =
    cloudflareProxy &&
    !headersReadOnly &&
    sessionHeaders.length === 0 &&
    !silentRetry &&
    !flattenTools &&
    !autoIgnore &&
    transportRule === 'passthrough' &&
    roleResult.policy &&
    sameRolePolicy(undefined, roleResult.policy);
  const revisionLabels: Record<RevisionField, string> = {
    name: textModel('callName'),
    strategy: t('models.strategy'),
    types: sharedText('common.modelTypes.title'),
    headers: sharedText('common.operations.charity.sessionHeaders.title'),
    transport: sharedText('common.transportRule.label'),
    roles: sharedText('common.rolePolicy.title'),
  };
  const resolveField = (key: RevisionField) =>
    setConflicts((current) => current.filter((value) => value !== key));
  const printField = (key: RevisionField, value: RevisionFields) => {
    const incomplete = <p>{sharedText('common.priceReview.invalid')}</p>;
    switch (key) {
      case 'name':
        return (
          <p>
            <bdi>{value.name}</bdi>
          </p>
        );
      case 'strategy':
        return (
          <p>
            {value.strategy === 'ordered'
              ? t('models.ordered')
              : value.strategy === 'random'
                ? t('models.random')
                : value.strategy === 'cache_balanced'
                  ? textModel('balancedSummary')
                  : value.strategy}
          </p>
        );
      case 'types':
        return value.types.length ? <ModelTypesSummary value={value.types} /> : incomplete;
      case 'headers':
        return value.headers.length ? (
          <ul>
            {value.headers.map((h, i) => (
              <li key={i}>
                {'unavailable' in h ? (
                  sharedText('common.operations.charity.sessionHeaders.readOnly')
                ) : (
                  <>
                    <bdi>{h.name}</bdi> · {h.format} ·{' '}
                    {sharedText('common.operations.charity.sessionHeaders.idle')} {h.idle_seconds}
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p>{sharedText('common.priceReview.empty')}</p>
        );
      case 'transport':
        return (
          <dl>
            <TransportRuleSummary value={value.transport} />
          </dl>
        );
      case 'roles':
        return value.roles ? <ModelRoleSummary policy={value.roles} /> : incomplete;
    }
  };
  const discard = () => {
    if (!initial || hasAttempt) return;
    setConflicts([]);
    setLoadedRevision(false);
    setProvider(initial.provider);
    setModelName(initial.model);
    setStrategy(initial.route_strategy);
    setModelTypes(initial.model_types);
    setShowTypeError(false);
    setCloudflareProxy(initial.cloudflare_proxy_enabled);
    setSessionHeaders(sessionHeaderDraft(initial.session_headers));
    setSilentRetry(initial.silent_retry);
    setTransportRule(initial.transport_rule);
    setFlattenTools(initial.flatten_tool_calls);
    setAutoIgnore(initial.auto_ignore_unsupported_parameters ?? false);
    setRoleDraft(draftFromRolePolicy(initial.role_policy));
  };
  const basicFields = (
    <>
      <Fields columns={2}>
        <Field label={t('models.provider')} help={textModel('prefixHelp')} error={providerError}>
          {(props) => (
            <input
              {...props}
              className="core-mono"
              value={provider}
              required
              disabled={hasAttempt}
              onChange={(event) => setProvider(event.target.value)}
            />
          )}
        </Field>
        <Field label={t('models.model')} error={modelError}>
          {(props) => (
            <input
              {...props}
              className="core-mono"
              value={modelName}
              required
              disabled={hasAttempt}
              onChange={(event) => setModelName(event.target.value)}
            />
          )}
        </Field>
      </Fields>
      <ModelTypesField
        value={modelTypes}
        onChange={setModelTypes}
        disabled={hasAttempt}
        showError={showTypeError}
      />
      {provider.trim() && modelName.trim() ? (
        <div className="core-model-preview">
          <span>{textModel('clientValue')}</span>
          <code>
            {provider}/{modelName}
          </code>
        </div>
      ) : null}
    </>
  );
  return (
    <form ref={formRef} className="model-editor core-form" onSubmit={(event) => void submit(event)}>
      {inSheet || initial ? (
        <div className="nb-stack">
          <p className="nb-small nb-muted model-create-intro">{textModel('createHelp')}</p>
          {basicFields}
        </div>
      ) : (
        <Panel>
          <PanelHead
            title={initial ? textModel('callName') : t('models.create')}
            actions={
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={hasAttempt}
                onClick={onCancel}
              >
                {t('common.cancel')}
              </button>
            }
          />
          <PanelBody>{basicFields}</PanelBody>
        </Panel>
      )}
      <Segmented
        label={t('models.strategy')}
        value={strategy}
        onChange={setStrategy}
        disabled={hasAttempt}
        options={[
          ...(!isRouteStrategy(strategy) ? [{ value: strategy, label: strategy }] : []),
          { value: 'ordered', label: t('models.ordered') },
          { value: 'random', label: t('models.random') },
          { value: 'cache_balanced', label: textModel('balancedSummary') },
        ]}
      />
      <Fold
        plain={inSheet}
        title={textModel('advanced')}
        summary={textModel(advancedHelpKey(modelTypes))}
        defaultOpen={Boolean(
          autoIgnore || initial?.session_headers?.length || sessionHeaders.length || headersInvalid,
        )}
        meta={textModel(isDefault ? 'default' : 'customized')}
      >
        <CloudflareProxyField
          enabled={cloudflareProxy}
          mode={initial?.cloudflare_proxy_mode}
          disabled={hasAttempt}
          onChange={setCloudflareProxy}
        />
        <SessionHeaderFields
          stored={initial?.session_headers}
          value={sessionHeaders}
          onChange={setSessionHeaders}
          disabled={hasAttempt}
        />
        {headersInvalid ? (
          <p className="core-inline-error" role="alert">
            {sharedText('common.operations.charity.validation.sessionHeaders')}
          </p>
        ) : null}
        <Toggle
          label={t('models.silentRetry')}
          description={textModel('retryHelp')}
          checked={silentRetry}
          disabled={hasAttempt}
          onChange={setSilentRetry}
        />
        {modelTypes.includes('chat_completions') || modelTypes.includes('responses') ? (
          <>
            <TransportRuleField
              value={transportRule}
              onChange={setTransportRule}
              disabled={hasAttempt}
            />
            <Toggle
              label={t('models.flattenTools')}
              description={textModel('toolsHelp')}
              checked={flattenTools}
              disabled={hasAttempt}
              onChange={setFlattenTools}
            />
            <SamplingPolicyField
              checked={autoIgnore}
              disabled={hasAttempt}
              onChange={setAutoIgnore}
            />
            <RolePolicyEditor value={roleDraft} onChange={setRoleDraft} disabled={hasAttempt} />
          </>
        ) : null}
      </Fold>
      {reviewRequired || loadedRevision ? (
        <div className="nb-stack nb-stack--sm nb-wrap-anywhere" ref={noticeRef} tabIndex={-1}>
          {stale ? (
            <Note
              tone="warn"
              title={sharedText('common.outcome.conflictTitle')}
              action={
                <Button type="button" onClick={() => void loadLatest()} disabled={busy}>
                  {sharedText('common.outcome.reload')}
                </Button>
              }
            >
              {sharedText(revisionFailed ? 'modelRevision.failed' : 'common.outcome.conflictBody')}
            </Note>
          ) : initial && conflicts.length ? (
            <>
              <Note tone="warn" title={sharedText('common.priceReview.title')}>
                {sharedText('common.priceReview.help')}
              </Note>
              {conflicts.map((key) => {
                const saved = savedFields(initial);
                const unreadable = key === 'headers' && !!headersReadOnly;
                return (
                  <fieldset key={key} className="core-form">
                    <legend>{revisionLabels[key]}</legend>
                    <div>
                      <strong>{sharedText('common.priceReview.saved')}</strong>
                      {printField(key, saved)}
                    </div>
                    <div>
                      <strong>{sharedText('common.priceReview.local')}</strong>
                      {printField(key, version)}
                    </div>
                    <div className="nb-actions">
                      <Button
                        type="button"
                        onClick={() => {
                          applyField(key, initial);
                          resolveField(key);
                        }}
                      >
                        {sharedText('common.priceReview.replace')}
                      </Button>
                      {!unreadable && (
                        <Button type="button" onClick={() => resolveField(key)}>
                          {sharedText('common.priceReview.keep')}
                        </Button>
                      )}
                    </div>
                  </fieldset>
                );
              })}
            </>
          ) : (
            <Note tone="info">
              {sharedText(dirtyCount ? 'modelRevision.review' : 'modelRevision.same')}
            </Note>
          )}
        </div>
      ) : (
        asNotice(
          outcome,
          () => void (operation.isSuccess ? operation.refresh() : operation.check()),
          busy,
          operation.outcome === 'refresh-failed',
        )
      )}
      {initial && dirtyCount > 0 && !hasAttempt ? (
        <>
          <button type="button" className="nb-btn nb-btn--secondary" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <SaveBar
            dirtyCount={dirtyCount}
            busy={busy}
            saveDisabled={reviewRequired || nameInvalid || !!roleResult.error || headersInvalid}
            onSave={() => formRef.current?.requestSubmit()}
            onDiscard={discard}
            saveLabel={t('common.save')}
            discardLabel={textModel('discard')}
            dirtyLabel={(count) => textModel('dirtyCount', { count })}
          />
        </>
      ) : (
        <FormActions>
          {inSheet || initial ? (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={hasAttempt}
              onClick={onCancel}
            >
              {t('common.cancel')}
            </button>
          ) : null}
          <button
            type="submit"
            className="nb-btn nb-btn--primary"
            disabled={
              busy ||
              reviewRequired ||
              (!hasAttempt &&
                (nameInvalid ||
                  !!roleResult.error ||
                  headersInvalid ||
                  (Boolean(initial) && dirtyCount === 0)))
            }
          >
            {busy ? t('common.working') : hasAttempt ? t('common.retrySame') : t('common.save')}
          </button>
        </FormActions>
      )}
    </form>
  );
}
