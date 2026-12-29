import {
  affinitySeconds,
  changedModelFields,
  mergeModelEdits,
  modelDraft,
  modelDraftError,
  modelSignature,
  type ModelDraft,
} from './modelDraft';
import { applySavedFields, type RevisionChange } from './priceRevision';
import { ReloadPriceDraft } from './PriceRevisionReview';
import { ModelRevisionReview } from './ModelRevisionReview';
import { ChoiceRow } from '../ui/ChoiceRow';
import { ModelBindingCoverage, BindingRouteGuide } from './BindingRouteGuide';
import { CharityTargets } from './CharityTargets';
import { ServiceHealth } from '../ResourceHealth';
import {
  serviceHealthDeadlines,
  serviceStateLabel,
  type BindingAvailability,
} from '@shared/operations/resourceHealth';
import { useSnapshotRefresh } from '@shared/operations/useSnapshotRefresh';
import { CopyValue } from '@shared/components/CopyValue';
import { StewardPermissionNotice } from '../StewardPermissionNotice';
import { GatewayConnectorLabel } from '@shared/components/GatewayConnectorLabel';
import { isAISDKGateway } from '@shared/operations/connectorPolicy';
import { CloudflareProxyField } from '../CloudflareProxyField';
import { SessionHeaderFields } from './SessionHeaderFields';
import { PriceTools } from './PriceTools';
import { isPriceInputError, priceDraft, snapshotPriceDraft, type PriceDraft } from './priceDraft';
import { DraftLeaveGuard } from './DraftLeaveScope';
import { SectionHead } from '../States';
import { PriceConfigFields } from './PriceConfigFields';
import { PriceErrorLink } from './PriceInputField';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ModelCallName } from '@shared/components/ModelCallName';
import { ModelTypesField, ModelTypesSummary } from '@shared/components/ModelTypesField';
import { Card, EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import { SamplingPolicyField, SamplingPolicySummary } from '@shared/components/SamplingPolicy';
import { TransportRuleField } from '@shared/components/TransportRuleField';
import {
  Button,
  DataTable,
  Field,
  TextFilterBar,
  Fields,
  FormActions,
  StatusBadge,
  Toggle,
  Fold,
  Note,
  OutcomeNote,
  Panel,
  PanelBody,
  PanelFoot,
  PanelHead,
  Sheet,
  Tabs,
  WrappingSelect,
} from '@shared/components/ui';
import { PriceConfigBrief } from './PriceConfigSummary';
import {
  charityKeys,
  createManagedCharityModel,
  deleteManagedBinding,
  deleteManagedCharityModel,
  getManagedBindings,
  orderManagedBindings,
  patchManagedCharityModel,
  type CharityModel,
  type CharityRole,
} from '@shared/operations/charity';
import {
  getManagedCharityModel,
  getManagedCharityModelsPage,
  validManagementSearch,
} from '@shared/operations/charityModelPages';
import '@shared/operations/operations.css';
import { PagePagination } from '@shared/operations/PagePagination';
import { focusAndReveal, useDetailNavigation } from '@shared/operations/useDetailNavigation';
import { usePagePager } from '@shared/operations/usePagePager';
import { useSearchDraft } from '@shared/operations/useSearchDraft';
import { useSearchState } from '@shared/operations/useSearchState';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { isForbidden, isManagementForbidden, isUnauthorized } from '@shared/query/http';
import '@shared/styles/charity-management.css';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { logManagementReturnPath } from '../log/managementNavigation';
import { useRetainedOperation } from '../../../admin/features/operations/useRetainedOperation';
import type { CharityPickerKeyManagerProps } from '../CharityBindingPicker';
import { useDonationActionAccess } from './donationActionAccess';
import { BindingNavigation, DonationKeyDetailRole } from './donationKeyNavigation';
import { BindingAddForm } from './BindingAddForm';
import { charityControlCopy } from '../charityControlCopy';
import { CharityModelScope } from '../CharityModelScope';
import { KeyLimitSummary } from '../KeyRoutingLimits';
import { useRequestAdaptationCopy } from '../requestAdaptationCopy';
import { RequestAdaptationEditor } from '../RequestAdaptationEditor';
import { RolePolicyEditor } from '../RolePolicyEditor';

import {
  charityCopyKey,
  MODEL_LEVELS,
  oneParam,
  samePageFamily,
  selectedID,
  snapshotPage,
} from './managementFields';
import { modelOrigin, modelOriginParams, restoreModelOrigin } from './modelNavigation';

interface ModelReadback {
  error: Error | null;
  reload: () => Promise<CharityModel | undefined>;
}

function CharityCallName({ value }: { value: string }) {
  return (
    <bdi className="charity-model-call-name">
      <ModelCallName value={value} />
    </bdi>
  );
}

function supportsChatRequests(types: readonly string[]) {
  return types.includes('chat_completions') || types.includes('responses');
}

function ModelForm({
  readback,
  canDelete = true,
  canEditSettings = true,
  canEditPricing = true,
  canManageBindings = true,
  canSetNonMainstream = true,
  role,
  canEditAffinity = role === 'admin',
  canManageTemplates = role === 'admin',
  disabled = false,
  model,
  refresh,
  onDeleted,
  onCapabilityLoss,
  onCreated,
}: {
  readback?: ModelReadback;
  canDelete?: boolean;
  canEditSettings?: boolean;
  canEditPricing?: boolean;
  canManageBindings?: boolean;
  canSetNonMainstream?: boolean;
  disabled?: boolean;
  canEditAffinity?: boolean;
  canManageTemplates?: boolean;
  role: CharityRole;
  model?: CharityModel;
  refresh: (deleted?: boolean) => Promise<unknown>;
  onDeleted?: () => void;
  onCapabilityLoss?: () => void;
  onCreated?: (model: CharityModel) => void;
}) {
  const { t, i18n } = useTranslation();
  const initialDraft = () => ({
    ...modelDraft(model),
    ...(!model && !canSetNonMainstream ? { isMainstream: true } : {}),
  });
  const [draft, updateDraft] = useState(initialDraft);
  const [base, setBase] = useState(model);
  const [changes, setChanges] = useState<RevisionChange<ModelDraft>[]>([]);
  const [latestLoaded, setLatestLoaded] = useState(false);
  const submitted = useRef<ModelDraft | null>(null);
  const [savedDraft, setSavedDraft] = useState(() => modelSignature(draft));
  const [undoPrice, setUndoPrice] = useState<PriceDraft | null>(null);
  const [priceSource, setPriceSource] = useState('');
  const [createdModel, setCreatedModel] = useState<CharityModel | null>(null);
  useEffect(() => {
    if (createdModel) onCreated?.(createdModel);
  }, [createdModel, onCreated]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const pricingModeInput = useRef<HTMLSelectElement>(null);
  const pricingRoot = useRef<HTMLDivElement>(null);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const priceEditor = useRef<HTMLDivElement>(null);
  const referenceTrigger = useRef<HTMLButtonElement>(null);
  const referencePanel = useRef<HTMLDivElement>(null);
  const wasReferenceOpen = useRef(false);
  useEffect(() => {
    if (wasReferenceOpen.current === referenceOpen) return;
    wasReferenceOpen.current = referenceOpen;
    const target = referenceOpen ? referencePanel.current : referenceTrigger.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
  }, [referenceOpen]);
  const save = useRetainedOperation<
    { body: Record<string, unknown>; revision?: string },
    CharityModel
  >(
    async (input, key, context) => {
      const result = model
        ? await patchManagedCharityModel(
            role,
            model.id,
            { expected_revision: input.revision, ...input.body },
            key,
          )
        : await createManagedCharityModel(role, input.body, key);
      if (model)
        context.commit(() => {
          const next = modelDraft(result);
          const sent = submitted.current;
          setBase(result);
          setSavedDraft(modelSignature(next));
          setChanges([]);
          setLatestLoaded(false);
          // Settings can still be edited while a save is in flight.
          if (sent) updateDraft((current) => mergeModelEdits(sent, current, next).draft);
        });
      return result;
    },
    () => refresh(),
    charityKeys.root(role),
  );
  const remove = useRetainedOperation<{ id: string; revision: string }, void>(
    (input, key) => deleteManagedCharityModel(role, input.id, input.revision, key),
    (_input, error) => refresh(!error),
    charityKeys.root(role),
  );
  const setDraft: typeof updateDraft = (next) => {
    if (save.outcome === 'confirmed') save.reset();
    updateDraft(next);
  };
  const validationError = modelDraftError(draft, base);
  const discountError =
    validationError === 'discountDates' || validationError === 'discountPercent';
  const unknownSave = save.outcome === 'unknown';
  const unknownRemove = remove.outcome === 'unknown';
  const newer = !!(model && base && BigInt(model.revision) > BigInt(base.revision));
  const needsReload = !!base && (newer || !!readback?.error);
  const conflict = save.outcome === 'conflict' || remove.outcome === 'conflict';
  // A duplicate full name can also produce HTTP 409 on a new or unchanged model.
  const rejected = conflict && !needsReload && !disabled && !save.isPending && !remove.isPending;
  const nameRejected =
    rejected &&
    save.outcome === 'conflict' &&
    (save.variables?.body.provider !== undefined || save.variables?.body.model !== undefined);
  const unresolved = changes.some((change) => change.conflict);
  const refreshFailed = save.outcome === 'refresh-failed' || remove.outcome === 'refresh-failed';
  const capabilityLost =
    isUnauthorized(save.error) ||
    isForbidden(save.error) ||
    isUnauthorized(remove.error) ||
    isForbidden(remove.error);
  useEffect(() => {
    if (capabilityLost) onCapabilityLoss?.();
  }, [capabilityLost, onCapabilityLoss]);
  if (capabilityLost) {
    return (
      <Card>
        <p className="field-error" role="alert">
          {t('common.operations.charity.accessLost')}
        </p>
      </Card>
    );
  }
  const copy = charityControlCopy(i18n.language);
  const routingOptions = [
    {
      value: 'ordered',
      label: t('common.operations.charity.routeOrdered'),
      help: t('common.operations.charity.routeOrderedHelp'),
    },
    {
      value: 'random',
      label: t('common.operations.charity.routeRandom'),
      help: t('common.operations.charity.routeRandomHelp'),
    },
    {
      value: 'expiry_weighted',
      label: t('common.operations.charity.routeExpiryWeighted'),
      help: t('common.operations.charity.routeExpiryWeightedHelp'),
    },
    {
      value: 'cache_balanced',
      label: t('common.operations.charity.routeCacheBalanced'),
      help: t('common.operations.charity.routeCacheBalancedHelp'),
    },
  ];
  const routing = routingOptions.find((item) => item.value === draft.routeStrategy);
  const fieldsDisabled =
    disabled ||
    (!model && save.isPending) ||
    remove.isPending ||
    unknownSave ||
    unknownRemove ||
    refreshFailed;
  const locked = fieldsDisabled || save.isPending;
  const blocked = locked || needsReload || unresolved;
  const dirty = modelSignature(draft) !== savedDraft;
  const hasChat = supportsChatRequests(draft.modelTypes);
  const canSave =
    !model ||
    canEditSettings ||
    canEditPricing ||
    canEditAffinity ||
    (canManageBindings && hasChat);
  const accept = (result: CharityModel) => {
    if (!model) {
      setSavedDraft(modelSignature(draft));
      setCreatedModel(result);
    }
  };
  const load = (current: CharityModel, keep: boolean) => {
    const next = modelDraft(current);
    const merged =
      keep && base
        ? mergeModelEdits(modelDraft(base), draft, next, changes)
        : { draft: next, changes: [] };
    setBase(current);
    setSavedDraft(modelSignature(next));
    setLatestLoaded(keep);
    updateDraft(merged.draft);
    setChanges(merged.changes);
    setUndoPrice(null);
    setPriceSource('');
    setConfirmDelete(false);
    save.reset();
    remove.reset();
  };
  const compare = async () => {
    if (!readback || !base || locked) return;
    const result = await readback.reload();
    if (result && result.id === base.id) load(result, true);
  };
  const previewName = `[公益]${draft.provider.trim() || t(charityCopyKey(role, 'provider'))}/${draft.model.trim() || t(charityCopyKey(role, 'model'))}`;
  const exactPreviewName =
    draft.provider.trim() && draft.model.trim()
      ? `[公益]${draft.provider.trim()}/${draft.model.trim()}`
      : '';
  const content = (
    <>
      <fieldset className="nb-unframed" disabled={fieldsDisabled}>
        <p>{t('common.operations.charity.namingHelp')}</p>
        <div className="charity-model-name-preview">
          <span className="charity-model-name-preview__label">
            {t('common.operations.charity.namePreview')}
          </span>
          <div className="charity-model-name-preview__value">
            <output>
              <CharityCallName value={previewName} />
            </output>
            {exactPreviewName ? (
              <CopyValue
                value={exactPreviewName}
                label={t('common.operations.charity.namePreview')}
                showValue={false}
                variant="secondary"
              />
            ) : null}
          </div>
        </div>
        <fieldset className="nb-unframed" disabled={!canEditSettings}>
          <Fields legend={copy.basicSettings} columns={2}>
            <Field label={t(charityCopyKey(role, 'provider'))}>
              {(field) => (
                <input
                  {...field}
                  value={draft.provider}
                  onChange={(event) => {
                    const provider = event.target.value;
                    if (nameRejected) save.reset();
                    setDraft((current) => ({ ...current, provider }));
                  }}
                />
              )}
            </Field>
            <Field label={t(charityCopyKey(role, 'model'))}>
              {(field) => (
                <input
                  {...field}
                  value={draft.model}
                  onChange={(event) => {
                    const model = event.target.value;
                    if (nameRejected) save.reset();
                    setDraft((current) => ({ ...current, model }));
                  }}
                />
              )}
            </Field>
          </Fields>
          <Toggle
            disabled={fieldsDisabled}
            label={t('common.operations.charity.enableCharityModel')}
            checked={draft.enabled}
            onChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
          />
          <ModelTypesField
            value={draft.modelTypes}
            onChange={(modelTypes) => setDraft((current) => ({ ...current, modelTypes }))}
            disabled={save.isPending || fieldsDisabled}
            showError
          />
        </fieldset>
        <p className="nb-sub">{t('common.operations.charity.operationHelp')}</p>
        {draft.modelTypes.includes('embeddings') ? (
          <p className="nb-sub">{t('common.operations.charity.embeddingBillingHelp')}</p>
        ) : null}
        {draft.modelTypes.includes('images_generations') ? (
          <p className="nb-sub">{t('common.operations.charity.imageBillingHelp')}</p>
        ) : null}
        <Fields legend={copy.accessRouting} columns={2} className="charity-model-access-routing">
          <Fields legend={t('common.operations.charity.routingSettings')} columns={1}>
            <Field label={t('common.operations.charity.routeStrategy')} help={routing?.help}>
              {(field) => (
                <WrappingSelect
                  {...field}
                  disabled={!canEditSettings}
                  value={draft.routeStrategy}
                  options={
                    routing
                      ? routingOptions
                      : [
                          {
                            value: draft.routeStrategy,
                            label: draft.routeStrategy,
                            disabled: true,
                          },
                          ...routingOptions,
                        ]
                  }
                  onChange={(event) => {
                    const routeStrategy = event.target.value as ModelDraft['routeStrategy'];
                    setDraft((current) => ({ ...current, routeStrategy }));
                  }}
                />
              )}
            </Field>
            {canEditAffinity ? (
              <Field
                label={t('common.operations.charity.routeAffinityTTL')}
                size="short"
                help={t('common.operations.charity.routeAffinityTTLHelp')}
              >
                {(field) => (
                  <input
                    {...field}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    required
                    aria-invalid={affinitySeconds(draft.affinityTTLSeconds) === null || undefined}
                    value={draft.affinityTTLSeconds}
                    onChange={(event) => {
                      const affinityTTLSeconds = event.target.value;
                      setDraft((current) => ({ ...current, affinityTTLSeconds }));
                    }}
                  />
                )}
              </Field>
            ) : null}
          </Fields>
          <fieldset disabled={!canEditSettings} className="nb-unframed">
            <Fields legend={t('common.operations.charity.accessSettings')} columns={1}>
              <Toggle
                disabled={fieldsDisabled || !canSetNonMainstream}
                label={copy.mainstream}
                checked={draft.isMainstream}
                onChange={(isMainstream) => setDraft((current) => ({ ...current, isMainstream }))}
              />
              <fieldset className="nb-fieldset charity-model-levels">
                <legend>{t('common.operations.charity.allowedLevels')}</legend>
                <div className="charity-model-level-actions">
                  <button
                    className="nb-btn nb-btn--secondary"
                    type="button"
                    onClick={() =>
                      setDraft((current) => ({ ...current, allowedLevels: [...MODEL_LEVELS] }))
                    }
                  >
                    {t('common.operations.charity.selectAllLevels')}
                  </button>
                  <button
                    className="nb-btn nb-btn--secondary"
                    type="button"
                    onClick={() => setDraft((current) => ({ ...current, allowedLevels: [] }))}
                  >
                    {t('common.operations.charity.clearAllLevels')}
                  </button>
                </div>
                <div className="charity-model-level-options">
                  {MODEL_LEVELS.map((level) => (
                    <ChoiceRow
                      key={level}
                      label={t('common.operations.charity.levelLabel', { level })}
                      checked={draft.allowedLevels.includes(level)}
                      onChange={(checked) =>
                        setDraft((current) => ({
                          ...current,
                          allowedLevels: checked
                            ? MODEL_LEVELS.filter(
                                (candidate) =>
                                  candidate === level || current.allowedLevels.includes(candidate),
                              )
                            : current.allowedLevels.filter((candidate) => candidate !== level),
                        }))
                      }
                    />
                  ))}
                </div>
                {draft.allowedLevels.length === 0 ? (
                  <small className="charity-model-level-empty">
                    {t('common.operations.charity.noAllowedLevels')}
                  </small>
                ) : null}
              </fieldset>
              <Field
                label={t('common.operations.charity.publicDescription')}
                help={t('common.operations.charity.publicDescriptionHelp')}
                size="long"
              >
                {(field) => (
                  <textarea
                    {...field}
                    rows={5}
                    value={draft.publicDescription}
                    aria-label={t('common.operations.charity.publicDescription')}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, publicDescription: event.target.value }))
                    }
                  />
                )}
              </Field>
            </Fields>
          </fieldset>
        </Fields>

        <fieldset disabled={!canEditPricing} className="nb-unframed nb-workflow-price-area">
          <div
            className={`nb-workflow-price-workspace${referenceOpen ? ' is-reference-open' : ''}`}
          >
            <div className="nb-workflow-price-editor" ref={priceEditor}>
              <PriceConfigFields
                rootRef={pricingRoot}
                disabled={fieldsDisabled || !canEditPricing}
                allowSearchUnits={draft.modelTypes.length === 1 && draft.modelTypes[0] === 'rerank'}
                value={draft}
                role={role}
                onChange={(fields) => setDraft((current) => ({ ...current, ...fields }))}
                modeRef={pricingModeInput}
                discountError={discountError}
                recurringError={validationError === 'recurringDiscount'}
                actions={
                  <>
                    <Button
                      type="button"
                      ref={referenceTrigger}
                      aria-expanded={referenceOpen}
                      onClick={() => setReferenceOpen(true)}
                    >
                      {t('common.workflow.openPriceReference')}
                    </Button>
                    {priceSource ? (
                      <p role="status">
                        {t('common.workflow.priceApplied', { source: priceSource })}
                      </p>
                    ) : null}
                    {undoPrice ? (
                      <Button
                        type="button"
                        onClick={() => {
                          setDraft((current) => ({ ...current, ...structuredClone(undoPrice) }));
                          setUndoPrice(null);
                          setPriceSource('');
                          pricingModeInput.current?.focus();
                        }}
                      >
                        {t('common.workflow.undoPrice')}
                      </Button>
                    ) : null}
                  </>
                }
              />
            </div>
            <div
              className="nb-workflow-price-reference"
              hidden={!referenceOpen}
              ref={referencePanel}
              tabIndex={-1}
            >
              <Panel aria-label={t('common.workflow.priceReferencePanel')}>
                <PanelHead
                  title={t('common.workflow.priceReferencePanel')}
                  level={3}
                  description={t('common.workflow.currentPriceTarget', {
                    name: model?.full_name ?? `[公益]${draft.provider}/${draft.model}`,
                  })}
                  actions={
                    <Button type="button" onClick={() => setReferenceOpen(false)}>
                      {t('common.workflow.returnPriceDraft')}
                    </Button>
                  }
                />
                <PanelBody>
                  <div className="nb-workflow-price-reference-body">
                    <PriceTools
                      canManageTemplates={canManageTemplates}
                      role={role}
                      onCapabilityLoss={onCapabilityLoss}
                      onApply={(config, name, revision) => {
                        setUndoPrice(snapshotPriceDraft(draft));
                        setDraft((current) => ({ ...current, ...priceDraft(config) }));
                        setPriceSource(`${name} · ${revision}`);
                        if (
                          priceEditor.current &&
                          getComputedStyle(priceEditor.current).display === 'none'
                        ) {
                          setReferenceOpen(false);
                        }
                      }}
                    />
                  </div>
                </PanelBody>
                <div className="nb-workflow-price-reference-mobile-return">
                  <PanelFoot>
                    <Button type="button" onClick={() => setReferenceOpen(false)}>
                      {t('common.workflow.returnWithoutFilling')}
                    </Button>
                  </PanelFoot>
                </div>
              </Panel>
            </div>
          </div>
        </fieldset>

        <Fold
          title={t('common.operations.charity.advancedRequests')}
          summary={hasChat ? t('common.operations.charity.advancedSampling') : undefined}
          defaultOpen={Boolean(
            base?.session_headers?.length ||
            draft.sessionHeaders.length ||
            draft.excluded ||
            draft.flatten ||
            draft.autoIgnore ||
            draft.transportRule !== 'passthrough' ||
            draft.cloudflareProxy ||
            draft.rolePolicy.defaultAction !== 'native' ||
            draft.rolePolicy.rules.length,
          )}
        >
          <fieldset className="nb-unframed" disabled={!canEditSettings}>
            <CloudflareProxyField
              enabled={draft.cloudflareProxy}
              mode={base?.cloudflare_proxy_mode}
              disabled={save.isPending || fieldsDisabled}
              onChange={(cloudflareProxy) =>
                setDraft((current) => ({ ...current, cloudflareProxy }))
              }
            />
            <SessionHeaderFields
              stored={base?.session_headers}
              value={draft.sessionHeaders}
              onChange={(sessionHeaders) => setDraft((value) => ({ ...value, sessionHeaders }))}
            />
            {hasChat ? (
              <>
                <TransportRuleField
                  disabled={fieldsDisabled}
                  value={draft.transportRule}
                  onChange={(transportRule) =>
                    setDraft((current) => ({ ...current, transportRule }))
                  }
                />
                <Toggle
                  disabled={fieldsDisabled}
                  label={t(charityCopyKey(role, 'flattenExperimental'))}
                  checked={draft.flatten}
                  onChange={(flatten) => setDraft((current) => ({ ...current, flatten }))}
                />
                <SamplingPolicyField
                  checked={draft.autoIgnore}
                  disabled={locked || !canEditSettings}
                  onChange={(autoIgnore) => setDraft((current) => ({ ...current, autoIgnore }))}
                />
              </>
            ) : null}
            <Field label={copy.excluded} help={copy.excludedHint} size="long">
              {(field) => (
                <textarea
                  {...field}
                  value={draft.excluded}
                  onChange={(event) => {
                    const excluded = event.target.value;
                    setDraft((current) => ({ ...current, excluded }));
                  }}
                />
              )}
            </Field>
          </fieldset>
          {hasChat ? (
            <RolePolicyEditor
              value={draft.rolePolicy}
              onChange={(rolePolicy) => {
                if (save.isPending || remove.isPending || unknownSave) return;
                setDraft((current) => ({ ...current, rolePolicy }));
              }}
              disabled={!canManageBindings || save.isPending || fieldsDisabled}
            />
          ) : null}
        </Fold>
      </fieldset>
      {save.outcome === 'failed' ? <ErrorState error={save.error} /> : null}
      {remove.outcome === 'failed' ? <ErrorState error={remove.error} /> : null}
      {rejected &&
        (nameRejected ? (
          <Note tone="bad">{t('common.operations.charity.modelNameConflict')}</Note>
        ) : (
          <ErrorState error={save.outcome === 'conflict' ? save.error : remove.error} />
        ))}
      {newer && (
        <Note tone={conflict ? 'warn' : 'info'}>{t('common.operations.charity.modelChanged')}</Note>
      )}
      {needsReload && !unknownSave && !unknownRemove && !refreshFailed && (
        <ReloadPriceDraft disabled={locked} conflict={conflict} load={() => void compare()} />
      )}
      {readback?.error && !refreshFailed ? <ErrorState error={readback.error} /> : null}
      {!needsReload && changes.length > 0 && (
        <div className="nb-stack">
          <ModelRevisionReview
            role={role}
            changes={changes}
            draft={draft}
            decide={(change, useSaved) => {
              if (useSaved) setDraft((current) => applySavedFields(current, change));
              setChanges((current) => current.filter((c) => c !== change));
              setLatestLoaded(false);
            }}
          />
        </div>
      )}
      {!needsReload && latestLoaded && !changes.length && (
        <Note>
          {t('common.templateManagement.latestLoaded', {
            name: base?.full_name,
            revision: base?.revision,
          })}
        </Note>
      )}
      {save.outcome === 'confirmed' && model && !dirty && !needsReload && (
        <OutcomeNote outcome={{ kind: 'saved' }} />
      )}
      {unknownSave && <OutcomeNote outcome={{ kind: 'unknown' }} />}
      {unknownRemove && <Note tone="warn">{t('common.operations.charity.deleteUnknown')}</Note>}
      {refreshFailed && (
        <OutcomeNote
          outcome={{
            kind: 'savedRefreshFailed',
            recheck: () => void (save.outcome === 'refresh-failed' ? save : remove).refresh(),
          }}
        />
      )}
      {isPriceInputError(validationError) ? (
        <PriceErrorLink root={pricingRoot} />
      ) : validationError &&
        validationError !== 'rolePolicy' &&
        validationError !== 'modelTypes' ? (
        <p className="field-error" role="alert">
          {validationError === 'searchUnitOperations'
            ? t('common.operations.charity.validation.searchUnitOperations')
            : validationError === 'excludedFields'
              ? copy.excludedInvalid
              : validationError === 'modelLevels'
                ? t('common.operations.charity.validation.modelLevels')
                : validationError === 'publicDescription'
                  ? t('common.operations.charity.validation.publicDescription')
                  : validationError === 'affinityTTLSeconds'
                    ? t('common.operations.charity.validation.affinityTTLSeconds')
                    : validationError === 'recurringDiscount'
                      ? t('common.operations.charity.validation.recurringDiscount')
                      : t(`common.operations.charity.validation.${validationError}`)}
        </p>
      ) : null}
      {(canSave || canDelete || unknownSave || unknownRemove) && (
        <FormActions>
          {canSave && (
            <button
              className="nb-btn nb-btn--primary"
              type="button"
              disabled={blocked || !!validationError || (!!model && !dirty)}
              onClick={() => {
                if (blocked || validationError) return;
                const body = changedModelFields(draft, base, canEditAffinity);
                if (!Object.keys(body).length) return;
                remove.reset();
                submitted.current = draft;
                save.mutate({ body, revision: base?.revision }, { onSuccess: accept });
              }}
            >
              {model
                ? t('common.workflow.saveTarget', { id: model.id })
                : t(charityCopyKey(role, 'newModel'))}
            </button>
          )}
          {unknownSave && save.variables ? (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={disabled || save.isPending || remove.isPending}
              onClick={() => save.mutate(save.variables!, { onSuccess: accept })}
            >
              {t('common.operations.charity.retrySavedModel')}
            </button>
          ) : null}
          {unknownRemove && remove.variables && canDelete && (
            <Button
              disabled={disabled || save.isPending || remove.isPending}
              onClick={() => remove.mutate(remove.variables!, { onSuccess: onDeleted })}
            >
              {t('common.donationReview.retrySame')}
            </Button>
          )}
          {model && base && canSave ? (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={locked || !!readback?.error}
              onClick={() => load(newer ? model : base, false)}
            >
              {t('common.operations.charity.reloadModel')}
            </button>
          ) : null}
          {model && canDelete ? (
            <button
              className="nb-btn nb-btn--danger"
              type="button"
              disabled={blocked}
              onClick={() => setConfirmDelete(true)}
            >
              {t('common.operations.charity.deleteModel')}
            </button>
          ) : null}
        </FormActions>
      )}
      {canDelete && confirmDelete && model && base ? (
        <ConfirmDialog
          open
          title={t(charityCopyKey(role, 'deleteModelTitle'))}
          description={
            <>
              <strong className="nb-wrap-anywhere">
                #{base.id} · <CharityCallName value={base.full_name} />
              </strong>
              <p>{t('common.operations.charity.deleteModelBody')}</p>
            </>
          }
          confirmDisabled={blocked}
          confirmLabel={t('common.operations.charity.deleteModelConfirm')}
          danger
          busy={remove.isPending}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            if (!blocked) {
              save.reset();
              remove.mutate({ id: base.id, revision: base.revision }, { onSuccess: onDeleted });
            }
          }}
        />
      ) : null}
    </>
  );
  return (
    <Card className="charity-model-editor">
      <DraftLeaveGuard
        dirty={dirty && !remove.isSuccess}
        allowNavigation={({ currentLocation, nextLocation }) => {
          const next = new URLSearchParams(nextLocation.search);
          const current = new URLSearchParams(currentLocation.search);
          return (
            canManageTemplates &&
            nextLocation.pathname === currentLocation.pathname &&
            ['models', 'templates'].includes(next.get('charity_section') ?? '') &&
            ['charity_model', 'model_workspace'].every((key) => next.get(key) === current.get(key))
          );
        }}
      />
      {content}
    </Card>
  );
}

function bindingHealthTone(value: BindingAvailability) {
  if (
    value.state === 'failure_disabled' ||
    value.state === 'suspended' ||
    value.state === 'exhausted'
  )
    return 'bad' as const;
  if (value.state === 'available') return 'ok' as const;
  if (
    value.state === 'rate_limited' ||
    value.state === 'pending' ||
    value.state === 'review_required'
  )
    return 'warn' as const;
  return 'neutral' as const;
}

type BindingsPanelProps = {
  role: CharityRole;
  accountId: string;
  disabled?: boolean;
  refresh: () => Promise<unknown>;
  model: CharityModel;
  onCapabilityLoss?: () => void;
  showAdaptation: boolean;
  canManage: boolean;
  canEditAdaptation?: boolean;
  renderKeyManager: (props: CharityPickerKeyManagerProps) => ReactNode;
};

function BindingsPanel(props: BindingsPanelProps) {
  const { t } = useTranslation();
  const { hasDonationScope } = useDonationActionAccess();
  const { accountId, role, model, showAdaptation, canEditAdaptation = role === 'admin' } = props;
  const renderModelAdaptation = (gatewayCacheDefaults = false) =>
    showAdaptation ? (
      <Fold
        lazy
        title={t('requestAdaptation.model.title')}
        summary={t('requestAdaptation.model.saveHelp')}
      >
        <RequestAdaptationEditor
          key={`${accountId}:${role}:${model.id}`}
          url={`${role === 'admin' ? '/admin/api' : '/api/steward'}/charity-models/${encodeURIComponent(model.id)}/request-adaptation`}
          scope="charity-model"
          inFold
          gatewayCacheDefaults={gatewayCacheDefaults}
          editable={canEditAdaptation}
        />
      </Fold>
    ) : null;

  // A steward can still edit model-wide adaptation without access to any
  // donated keys. Even reading the binding list requires a donation scope.
  if (!hasDonationScope) {
    return (
      <>
        {renderModelAdaptation()}
        <Note>{t('common.operations.charity.noDonationScope')}</Note>
      </>
    );
  }
  return <VisibleBindings {...props} renderModelAdaptation={renderModelAdaptation} />;
}

function VisibleBindings({
  canManage,
  disabled = false,
  role,
  accountId,
  refresh,
  model,
  onCapabilityLoss,
  showAdaptation,
  canEditAdaptation = role === 'admin',
  renderKeyManager,
  renderModelAdaptation,
}: BindingsPanelProps & { renderModelAdaptation: (gatewayCacheDefaults: boolean) => ReactNode }) {
  const { t } = useTranslation();
  const adaptationCopy = useRequestAdaptationCopy();
  const [adaptationBinding, setAdaptationBinding] = useState('');
  const [removal, setRemoval] = useState<{ id: string; revision: string; label: string } | null>(
    null,
  );
  const [editingBinding, setEditingBinding] = useState('');
  const [visitedBindings, setVisitedBindings] = useState<string[]>([]);
  const { manageKeys, quotas, discover } = useDonationActionAccess();
  const canOpenDonation = useContext(DonationKeyDetailRole) === role;
  const navigation = useContext(BindingNavigation);
  const location = useLocation();
  const [returnTo] = useState(() => (navigation?.model === model.id ? navigation : undefined));
  const returnPanel = useRef<HTMLDivElement>(null);
  const returnButton = useRef<HTMLButtonElement>(null);
  const restored = useRef(false);
  const keyAction =
    manageKeys || quotas || discover
      ? 'common.operations.charity.sourceBrowser.manageKey'
      : 'common.operations.charity.sourceBrowser.viewKey';
  const [addMode, setAddMode] = useState<'single' | 'group'>('single');
  const [groupVisited, setGroupVisited] = useState(false);
  const [, setParams] = useSearchState();
  const pager = usePagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'charity-binding-order',
    initialPage: returnTo?.page,
    scopeKey: `${accountId}:${model.id}`,
  });
  const [orderDraft, setOrderDraft] = useState<{ revision: string; ids: string[] } | null>(null);
  const bindings = useQuery({
    queryKey: [...charityKeys.bindings(role, model.id), accountId],
    queryFn: ({ signal }) => getManagedBindings(role, model.id, signal),
    retry: false,
  });
  const targetConnectors = bindings.data?.bindings.flatMap((entry) =>
    entry.targets.map((target) => target.connector_type),
  );
  useSnapshotRefresh(
    bindings,
    bindings.data?.bindings.flatMap((binding) =>
      binding.targets.flatMap((target) =>
        serviceHealthDeadlines(target.availability?.service_statuses),
      ),
    ) ?? [],
  );

  const capabilityLost = isUnauthorized(bindings.error) || isManagementForbidden(bindings.error);
  useEffect(() => {
    if (capabilityLost) onCapabilityLoss?.();
  }, [capabilityLost, onCapabilityLoss]);
  const reconcile = async () => {
    await refresh();
  };
  const order = useRetainedOperation(
    (input: { ids: string[]; revision: string }, key) =>
      orderManagedBindings(role, model.id, input.revision, input.ids, key),
    reconcile,
    charityKeys.root(role),
  );
  const remove = useRetainedOperation(
    (input: { id: string; revision: string }, key) =>
      deleteManagedBinding(role, model.id, input.id, input.revision, key),
    reconcile,
    charityKeys.root(role),
  );
  const mutationCapabilityLost =
    isUnauthorized(order.error) ||
    isForbidden(order.error) ||
    isUnauthorized(remove.error) ||
    isForbidden(remove.error);
  useEffect(() => {
    if (mutationCapabilityLost) onCapabilityLoss?.();
  }, [mutationCapabilityLost, onCapabilityLoss]);
  const move = (index: number, offset: number) => {
    if (!bindings.data) return;
    const ids = orderedBindings.map((entry) => entry.id);
    const position = index + offset;
    if (!Number.isInteger(position) || position < 0 || position >= ids.length || position === index)
      return;
    ids.splice(position, 0, ...ids.splice(index, 1));
    setOrderDraft({ ids, revision: bindings.data.binding_revision });
  };
  const orderedBindings =
    bindings.data?.can_reorder !== false &&
    orderDraft &&
    orderDraft.revision === bindings.data?.binding_revision
      ? orderDraft.ids.flatMap(
          (id) => bindings.data?.bindings.filter((entry) => entry.id === id) ?? [],
        )
      : (bindings.data?.bindings ?? []);
  const orderChanged = Boolean(
    bindings.data &&
    orderedBindings.some((entry, index) => entry.id !== bindings.data.bindings[index]?.id),
  );
  const { page, pageSize, setPage } = pager;
  const bindingPage = snapshotPage(orderedBindings, page, pageSize);
  const busy =
    disabled ||
    bindings.isFetching ||
    Boolean(bindings.error) ||
    order.isPending ||
    remove.isPending;
  useEffect(() => {
    if (!returnTo || restored.current) return;
    if (bindings.error || !canOpenDonation || mutationCapabilityLost) {
      restored.current = true;
      return;
    }
    if (busy || !bindings.data) return;
    const items = bindings.data.bindings;
    const frame = requestAnimationFrame(() => {
      const panel = returnPanel.current;
      const active = panel?.ownerDocument.activeElement;
      restored.current = true;
      if (!panel?.isConnected || panel.closest('[hidden], [inert]')) return;
      if (
        active &&
        active !== panel.ownerDocument.body &&
        active !== panel.closest('.nb-detail-target')
      )
        return;
      const trigger = returnButton.current;
      if (trigger) {
        if (!trigger.matches(':disabled')) focusAndReveal(trigger, 'center');
        return;
      }
      // A newer binding order or a changed page size can move the row.
      const index = items.findIndex(
        (item) =>
          item.id === returnTo.binding &&
          (item.targets.length ? item.targets : [item]).some(
            (source) =>
              source.donation_id === returnTo.donation && source.donation_key_id === returnTo.key,
          ),
      );
      const next = String(1 + Math.floor(index / pageSize));
      if (index >= 0 && next !== page) {
        restored.current = false;
        setPage(next);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [
    bindings.data,
    bindings.error,
    busy,
    canOpenDonation,
    mutationCapabilityLost,
    page,
    pageSize,
    returnTo,
    setPage,
  ]);
  if (capabilityLost || mutationCapabilityLost) {
    return (
      <Card>
        <p className="field-error" role="alert">
          {t('common.operations.charity.accessLost')}
        </p>
      </Card>
    );
  }
  return (
    <>
      {renderModelAdaptation(
        Boolean(targetConnectors?.length && targetConnectors.every(isAISDKGateway)),
      )}
      <Card className="charity-model-bindings">
        <ConfirmDialog
          open={removal !== null}
          danger
          title={t('common.operations.charity.remove')}
          description={t('common.governance.unbind', {
            model: model.full_name,
            target: removal?.label ?? '',
          })}
          confirmLabel={t('common.operations.charity.remove')}
          onCancel={() => setRemoval(null)}
          onConfirm={() => {
            if (removal && canManage)
              remove.mutate(
                { id: removal.id, revision: removal.revision },
                { onSuccess: () => setRemoval(null) },
              );
          }}
          busy={remove.isPending}
        />
        <h3 id={`charity-model-connections-${model.id}`}>
          {t('common.operations.charity.orderedBindings')}
        </h3>
        {bindings.data?.coverage && !bindings.error ? (
          <ModelBindingCoverage coverage={bindings.data.coverage} />
        ) : null}
        <div ref={returnPanel} {...pager.results(t('common.operations.charity.orderedBindings'))}>
          {bindings.isPending ? (
            <LoadingState />
          ) : bindings.error ? (
            <ErrorState error={bindings.error} onRetry={() => void bindings.refetch()} />
          ) : bindings.data.bindings.length === 0 ? (
            <EmptyState
              title={
                bindings.data.can_reorder === false
                  ? t('common.operations.charity.noVisibleSources')
                  : t(charityCopyKey(role, 'noBindings'))
              }
              body={
                bindings.data.can_reorder === false
                  ? t('common.operations.charity.sourceVisibility')
                  : !canManage
                    ? t('common.operations.charity.noConnectedSources')
                    : manageKeys
                      ? t('common.operations.charity.noBindingsBody')
                      : t('common.operations.charity.addGroupSource', {
                          mode: t('common.connections.combineSources'),
                        })
              }
            />
          ) : (
            <div className="nb-wide-table-region charity-bindings-table">
              <DataTable<(typeof bindingPage.data)[number]>
                caption={t('common.operations.charity.orderedBindings')}
                columns={[
                  {
                    key: 'order',
                    header: t(charityCopyKey(role, 'order')),
                    mobileLabel: t(charityCopyKey(role, 'order')),
                    cell: 'meta',
                    render: (entry) => {
                      const pageIndex = bindingPage.data.indexOf(entry);
                      const index = bindingPage.offset + pageIndex;
                      return bindings.data.can_reorder === false ? entry.ord + 1 : index + 1;
                    },
                  },
                  {
                    key: 'upstreamModel',
                    header: t(charityCopyKey(role, 'upstreamModel')),
                    cell: 'title',
                    render: (entry) => (
                      <div className="charity-binding-main">
                        {entry.targets.length ? (
                          entry.targets.map((target) => (
                            <div key={target.id} className="charity-binding-target">
                              <div className="charity-binding-target__head">
                                <strong>{target.upstream_model_id}</strong>
                                <span className="nb-small nb-muted">
                                  {t('common.bindingBatch.keyNumber', {
                                    id: target.donation_key_id,
                                  })}
                                </span>
                                {target.availability ? (
                                  <StatusBadge tone={bindingHealthTone(target.availability)}>
                                    {t(
                                      target.availability.state === 'available'
                                        ? 'common.resourceHealth.bindingAvailable'
                                        : serviceStateLabel(target.availability.state),
                                    )}
                                  </StatusBadge>
                                ) : null}
                              </div>
                              {target.binding_guide ? (
                                <Fold plain lazy title={t('common.bindingGuide.preview')}>
                                  <BindingRouteGuide
                                    guide={target.binding_guide}
                                    selected={target.native_services}
                                  />
                                </Fold>
                              ) : null}
                            </div>
                          ))
                        ) : (
                          <strong>{entry.upstream_model_id}</strong>
                        )}
                        <p className="nb-sub charity-binding-source">
                          <GatewayConnectorLabel value={entry.source.connector_type} /> ·{' '}
                          {entry.source.canonical_base_url} · {entry.source.display_head}…
                          {entry.source.display_tail}
                        </p>
                        {entry.source_types.length === 0 ? (
                          <div>
                            <StatusBadge tone="neutral">
                              {t('common.operations.charity.sourceBrowser.sourceMissing')}
                            </StatusBadge>
                          </div>
                        ) : null}
                        <Fold plain lazy title={t('common.operations.management.details')}>
                          {entry.targets.map((target) =>
                            target.availability ? (
                              <div key={target.id} className="nb-stack nb-stack--sm">
                                <ServiceHealth statuses={target.availability.service_statuses} />
                                {target.availability.state === 'unavailable' &&
                                (!target.availability.service_statuses.length ||
                                  target.availability.service_statuses.some(
                                    (service) => service.state === 'available',
                                  )) ? (
                                  <p className="nb-muted">
                                    {t('common.resourceHealth.checkDonation')}
                                  </p>
                                ) : null}
                              </div>
                            ) : null,
                          )}
                          <KeyLimitSummary
                            concurrency={entry.source.max_concurrency}
                            rpm={entry.source.max_rpm}
                            queue={entry.source}
                            readOnly
                          />
                        </Fold>
                      </div>
                    ),
                  },
                  ...(canManage && bindings.data.can_reorder !== false && orderedBindings.length > 1
                    ? [
                        {
                          key: 'reorder',
                          header: t('common.governance.position'),
                          mobileLabel: t('common.governance.position'),
                          cell: 'meta' as const,
                          render: (entry: (typeof bindingPage.data)[number]) => {
                            const pageIndex = bindingPage.data.indexOf(entry);
                            const index = bindingPage.offset + pageIndex;
                            return (
                              <div className="charity-binding-reorder">
                                <div className="charity-binding-reorder__steps">
                                  <button
                                    className="nb-btn nb-btn--secondary nb-btn--sm"
                                    type="button"
                                    disabled={index === 0 || busy}
                                    onClick={() => move(index, -1)}
                                  >
                                    {t('common.operations.charity.moveUp')}
                                  </button>
                                  <button
                                    className="nb-btn nb-btn--secondary nb-btn--sm"
                                    type="button"
                                    disabled={index === orderedBindings.length - 1 || busy}
                                    onClick={() => move(index, 1)}
                                  >
                                    {t('common.operations.charity.moveDown')}
                                  </button>
                                </div>
                                <form
                                  className="charity-binding-move-form"
                                  onSubmit={(event) => {
                                    event.preventDefault();
                                    const next = Number(
                                      new FormData(event.currentTarget).get('position'),
                                    );
                                    move(index, next - index - 1);
                                  }}
                                >
                                  <label className="charity-binding-move-label">
                                    <span>{t('common.governance.position')}</span>
                                    <input
                                      name="position"
                                      type="number"
                                      min={1}
                                      max={orderedBindings.length}
                                      defaultValue={index + 1}
                                      required
                                      disabled={busy}
                                    />
                                  </label>
                                  <Button type="submit" size="sm" disabled={busy}>
                                    {t('common.governance.move')}
                                  </Button>
                                </form>
                              </div>
                            );
                          },
                        },
                      ]
                    : []),
                  {
                    key: 'actions',
                    header:
                      canOpenDonation || canManage || showAdaptation
                        ? t(charityCopyKey(role, 'actions'))
                        : t('common.operations.charity.sourceBrowser.keyId'),
                    cell: 'action',
                    render: (entry) => {
                      const sourceKeys = entry.targets.length
                        ? [
                            ...new Map(
                              entry.targets.map((target) => [target.donation_key_id, target]),
                            ).values(),
                          ]
                        : [entry];
                      return (
                        <div className="charity-binding-actions">
                          <div className="nb-actions">
                            {canManage && (
                              <button
                                className="nb-btn nb-btn--secondary nb-btn--sm"
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setEditingBinding(entry.id);
                                  setVisitedBindings((previous) =>
                                    previous.includes(entry.id)
                                      ? previous
                                      : [...previous, entry.id],
                                  );
                                }}
                              >
                                {t('common.connections.editBindingSources')}
                              </button>
                            )}
                            {canManage && (
                              <button
                                className="nb-btn nb-btn--danger nb-btn--sm"
                                type="button"
                                disabled={busy || orderChanged}
                                onClick={() =>
                                  setRemoval({
                                    id: entry.id,
                                    revision: bindings.data.binding_revision,
                                    label: entry.upstream_model_id + ' · #' + entry.id,
                                  })
                                }
                              >
                                {t('common.operations.charity.remove')}
                              </button>
                            )}
                          </div>
                          <div className="nb-actions">
                            {sourceKeys.map((sourceKey) =>
                              canOpenDonation ? (
                                <button
                                  key={sourceKey.donation_key_id}
                                  ref={
                                    returnTo?.binding === entry.id &&
                                    returnTo.donation === sourceKey.donation_id &&
                                    returnTo.key === sourceKey.donation_key_id
                                      ? returnButton
                                      : undefined
                                  }
                                  className="nb-btn nb-btn--secondary nb-btn--sm"
                                  type="button"
                                  disabled={busy || orderChanged}
                                  onClick={() => {
                                    const bindingOrigin = {
                                      model: model.id,
                                      binding: entry.id,
                                      donation: sourceKey.donation_id,
                                      key: sourceKey.donation_key_id,
                                      page: bindingPage.pagination.page,
                                    };
                                    setParams(
                                      (current) => {
                                        const next = new URLSearchParams(current);
                                        next.set('charity_section', 'donations');
                                        next.set('donation_id', sourceKey.donation_id);
                                        next.set('donation_key', sourceKey.donation_key_id);
                                        next.set('donation_from', 'models');
                                        next.delete('donation_keys_page');
                                        next.delete('donation_keys_page_size');
                                        return next;
                                      },
                                      { state: { ...location.state, bindingOrigin } },
                                    );
                                  }}
                                >
                                  {t(keyAction, { id: sourceKey.donation_key_id })}
                                </button>
                              ) : (
                                <span className="nb-small" key={sourceKey.donation_key_id}>
                                  {t('common.bindingBatch.keyNumber', {
                                    id: sourceKey.donation_key_id,
                                  })}
                                </span>
                              ),
                            )}
                            {showAdaptation ? (
                              <button
                                className="nb-btn nb-btn--secondary nb-btn--sm"
                                type="button"
                                disabled={busy}
                                onClick={() => setAdaptationBinding(entry.id)}
                              >
                                {adaptationCopy('title')}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    },
                  },
                ]}
                rows={bindingPage.data}
                rowKey={(entry) => entry.id}
              />
            </div>
          )}
        </div>
        {bindings.data && !bindings.error ? (
          <PagePagination metadata={bindingPage.pagination} {...pager.controls} busy={busy} />
        ) : null}
        {showAdaptation &&
        adaptationBinding &&
        bindings.data?.bindings.some((entry) => entry.id === adaptationBinding) ? (
          <Sheet
            open
            size="lg"
            title={t('common.operations.charity.adaptationSettings')}
            closeLabel={t('common.connections.returnToBindings')}
            onClose={() => setAdaptationBinding('')}
          >
            <RequestAdaptationEditor
              key={`${accountId}:${model.id}:${adaptationBinding}`}
              url={`${role === 'admin' ? '/admin/api' : '/api/steward'}/charity-models/${encodeURIComponent(model.id)}/bindings/${encodeURIComponent(adaptationBinding)}/request-adaptation`}
              scope="binding"
              connectorType={(() => {
                const entry = bindings.data.bindings.find(
                  (entry) => entry.id === adaptationBinding,
                );
                if (!entry) return undefined;
                const connectors = entry.targets.map((target) => target.connector_type);
                return connectors.every((connector) => connector === connectors[0])
                  ? connectors[0]
                  : undefined;
              })()}
              editable={canEditAdaptation}
            />
          </Sheet>
        ) : null}
        {orderChanged ? (
          <FormActions note={t('common.operations.charity.saveOrderHelp')}>
            <button
              type="button"
              className="nb-btn nb-btn--primary"
              disabled={busy}
              onClick={() => {
                if (orderDraft) order.mutate(orderDraft, { onSuccess: () => setOrderDraft(null) });
              }}
            >
              {t('common.operations.charity.saveOrder')}
            </button>
            <button
              type="button"
              className="nb-btn nb-btn--ghost"
              disabled={busy}
              onClick={() => setOrderDraft(null)}
            >
              {t('common.cancel')}
            </button>
          </FormActions>
        ) : null}
        {visitedBindings
          .filter((id) => bindings.data?.bindings.some((row) => row.id === id))
          .map((id) => (
            <Sheet
              key={id}
              open={editingBinding === id}
              keepMounted
              size="lg"
              title={
                <>
                  {t('common.connections.editBindingSources')} ·{' '}
                  <CharityCallName value={model.full_name} />
                </>
              }
              description={t('common.connections.bindingEditScope')}
              closeLabel={t('common.connections.returnToBindings')}
              onClose={() => setEditingBinding('')}
            >
              <CharityTargets
                role={role}
                accountId={accountId}
                model={model}
                bindingId={id}
                inline
              />
            </Sheet>
          ))}
        {canManage && (
          <section hidden={Boolean(editingBinding)} className="nb-stack">
            <Field
              label={t('common.connections.addBindingMode')}
              help={manageKeys ? t('common.connections.addBindingModeHelp') : undefined}
            >
              {(props) => (
                <WrappingSelect
                  {...props}
                  disabled={disabled}
                  value={addMode}
                  onChange={(event) => {
                    const mode = event.target.value as 'single' | 'group';
                    setAddMode(mode);
                    if (mode === 'group') setGroupVisited(true);
                  }}
                  options={[
                    { value: 'single', label: t('common.connections.addSeparateSources') },
                    { value: 'group', label: t('common.connections.combineSources') },
                  ]}
                />
              )}
            </Field>
            <div hidden={addMode !== 'single'}>
              {manageKeys ? (
                <BindingAddForm
                  role={role}
                  accountId={accountId}
                  model={model}
                  disabled={disabled}
                  refresh={refresh}
                  onCapabilityLoss={onCapabilityLoss}
                  renderKeyManager={renderKeyManager}
                />
              ) : (
                <Note>
                  {t('common.connections.sourceAccess', {
                    permission: t('management.permissions.labels.donations_manage_keys'),
                  })}
                </Note>
              )}
            </div>
            {groupVisited ? (
              <div hidden={addMode !== 'group'}>
                <CharityTargets role={role} accountId={accountId} model={model} inline />
              </div>
            ) : null}
          </section>
        )}
        {order.error ? (
          <ErrorState error={order.error} />
        ) : remove.error ? (
          <ErrorState error={remove.error} />
        ) : null}
      </Card>
    </>
  );
}

function modelListParams(params: URLSearchParams) {
  const raw = oneParam(params, 'model_enabled');
  return {
    model_q: oneParam(params, 'model_q').trim(),
    model_enabled: raw === 'true' || raw === 'false' ? raw : '',
    charity_model: selectedID(params, 'charity_model'),
  };
}

export function ModelsPanel({
  renderScopedKeys,
  renderKeyManager,
  role,
  accountId,
  canRead = true,
  canCreate = true,
  canDelete = true,
  canEditSettings = true,
  canEditPricing = true,
  canManageBindings = true,
  canSetNonMainstream = true,
  canEditAffinity = role === 'admin',
  canEditAdaptation = role === 'admin',
  canManageTemplates = role === 'admin',
  canReadAdaptation = true,
  onCapabilityLoss,
}: {
  renderScopedKeys: (props: {
    disabled?: boolean;
    modelID: string;
    accountId: string;
    onCapabilityLoss?: () => void;
  }) => import('react').ReactNode;
  renderKeyManager: (props: CharityPickerKeyManagerProps) => ReactNode;
  role: CharityRole;
  accountId: string;
  canRead?: boolean;
  canCreate?: boolean;
  canDelete?: boolean;
  canEditSettings?: boolean;
  canEditPricing?: boolean;
  canManageBindings?: boolean;
  canSetNonMainstream?: boolean;
  canEditAffinity?: boolean;
  canEditAdaptation?: boolean;
  canManageTemplates?: boolean;
  canReadAdaptation?: boolean;
  onCapabilityLoss?: () => void;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const logReturnTo = logManagementReturnPath(location.state, role, location.search);
  const manageTriggerId = useId();
  const client = useQueryClient();
  const [params, setParams] = useSearchState();
  const {
    model_q: query,
    model_enabled: enabled,
    charity_model: selectedId,
  } = modelListParams(params);
  const queryValid = validManagementSearch(query);
  const filtered = Boolean(query || enabled);
  const { hasDonationScope } = useDonationActionAccess();
  const canAddBindings = canManageBindings && hasDonationScope;
  const canEditModel = (model: CharityModel | undefined) =>
    canEditSettings ||
    canEditPricing ||
    canEditAffinity ||
    canEditAdaptation ||
    canAddBindings ||
    (canManageBindings && model && supportsChatRequests(model.model_types));
  const managedDonation = selectedID(params, 'managed_donation');
  const managedKey = selectedID(params, 'managed_key');
  const origin = modelOrigin(params);
  const managingKey = Boolean(selectedId && managedDonation && managedKey && !origin);
  const creating = oneParam(params, 'model_workspace') === 'new' && !selectedId;
  const [createdNotice, setCreatedNotice] = useState('');
  const [queryDraft, setQueryDraft] = useSearchDraft(query, 'model_q');
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'managed-charity-models',
    scopeKey: accountId,
    pageParam: 'models_page',
    pageSizeParam: 'models_page_size',
  });
  const updateFilters = (changes: Partial<Record<'model_q' | 'model_enabled', string>>) => {
    setParams((next) => {
      // The other control may have submitted a newer value before this render.
      for (const [name, value] of Object.entries(changes)) {
        if (value) next.set(name, value);
        else next.delete(name);
      }
      next.set('models_page', '1');
      return next;
    });
  };
  const setSelected = (id: string, trigger?: HTMLButtonElement) => {
    if (id) remember(trigger);
    const returnTo = id ? undefined : origin;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set('charity_model', id);
        else next.delete('charity_model');
        next.delete('managed_donation');
        next.delete('managed_key');
        next.delete('model_workspace');
        next.delete('model_tab');
        const bindingDonation = selectedID(current, 'binding_donation');
        const bindingKey = selectedID(current, 'binding_key');
        if (bindingDonation && bindingKey) {
          next.set('charity_section', 'donations');
          next.set('donation_id', bindingDonation);
          next.set('donation_key', bindingKey);
          if (id) next.set('binding_target', id);
          next.delete('charity_model');
          next.delete('binding_donation');
        }
        if (returnTo) restoreModelOrigin(next, returnTo);
        for (const name of modelOriginParams) next.delete(name);
        return next;
      },
      { state: { ...location.state, restoreDonationKey: returnTo?.key } },
    );
  };
  useEffect(() => {
    const desired = { model_q: query, model_enabled: enabled, charity_model: selectedId };
    if (
      Object.entries(desired).every(
        ([name, value]) => params.getAll(name).length <= 1 && (params.get(name) ?? '') === value,
      )
    )
      return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [name, value] of Object.entries(modelListParams(current))) {
          next.delete(name);
          if (value) next.set(name, value);
        }
        return next;
      },
      { replace: true },
    );
  }, [query, enabled, selectedId, params, setParams]);
  const listKey = [
    ...charityKeys.root(role),
    'model-pages',
    accountId,
    query,
    enabled,
    pager.page,
    pager.pageSize,
  ] as const;
  const models = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) =>
      getManagedCharityModelsPage(role, query, enabled, pager.page, pager.pageSize, signal),
    retry: false,
    enabled: canRead && !selectedId && !creating && queryValid,
    placeholderData: (previous, previousQuery) =>
      samePageFamily(previousQuery?.queryKey, listKey) ? previous : undefined,
  });
  const detailKey = [...charityKeys.root(role), 'model-detail', accountId, selectedId];
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: ({ signal }) => getManagedCharityModel(role, selectedId, signal),
    retry: false,
    enabled: canRead && Boolean(selectedId),
  });
  const selected = detail.data;
  const navigationReady = selectedId
    ? !detail.isPending && !detail.isFetching
    : !queryValid || (!models.isPending && !models.isFetching);
  const viewID = managingKey
    ? [selectedId, 'key', managedDonation, managedKey].join(':')
    : selectedId && origin
      ? [selectedId, 'from', origin.donation, origin.key].join(':')
      : selectedId;
  const { listRef, detailRef, remember } = useDetailNavigation(
    creating ? 'new' : viewID,
    creating ? 'after-layout' : !canRead || navigationReady,
  );
  const capabilityLost = [models.error, detail.error].some(
    (error) => isUnauthorized(error) || isManagementForbidden(error),
  );
  const resourceDenied = Boolean(
    (logReturnTo || origin) &&
    isManagementForbidden(detail.error) &&
    !isUnauthorized(models.error) &&
    !isManagementForbidden(models.error),
  );
  useEffect(() => {
    if (capabilityLost && !resourceDenied) onCapabilityLoss?.();
  }, [capabilityLost, resourceDenied, onCapabilityLoss]);
  const refresh = () =>
    client.invalidateQueries({ queryKey: charityKeys.root(role) }, { throwOnError: true });
  const refreshModel = async (deleted = false) => {
    const root = charityKeys.root(role);
    // Each secondary view reports its own read errors. Only the selected
    // model can establish the new revision for the next edit.
    void client.invalidateQueries({
      queryKey: root,
      predicate: (query) => query.queryKey[root.length] !== 'model-detail',
    });
    if (selectedId)
      await client.invalidateQueries(
        { queryKey: detailKey, exact: true, refetchType: deleted ? 'none' : 'active' },
        { throwOnError: true },
      );
  };
  if (capabilityLost && !resourceDenied) {
    return (
      <Card>
        <p className="field-error" role="alert">
          {t('common.operations.charity.accessLost')}
        </p>
      </Card>
    );
  }
  return (
    <div
      className={creating || selectedId ? 'nb-stack nb-detail-target' : 'nb-stack'}
      ref={creating || selectedId ? detailRef : listRef}
      tabIndex={-1}
    >
      <SectionHead
        title={
          creating
            ? t('common.workflow.newModel')
            : selectedId && !managingKey
              ? `${t(canEditModel(selected) ? 'common.workflow.editModel' : 'common.workflow.viewModel')} #${selectedId}`
              : t('common.workflow.models')
        }
        description={
          managingKey && selected && !detail.error ? (
            <>
              <CharityCallName value={selected.full_name} /> · #{selected.id}
            </>
          ) : undefined
        }
        back={
          logReturnTo && !origin && (!managingKey || !selected || detail.error) ? (
            <Link
              className="nb-btn nb-btn--ghost"
              to={logReturnTo}
              state={{ logPrivate: location.state?.logPrivate }}
            >
              {t('common.operations.logs.returnToLogs')}
            </Link>
          ) : !managingKey && (creating || selectedId) ? (
            <button className="nb-btn nb-btn--ghost" type="button" onClick={() => setSelected('')}>
              {t(
                selectedID(params, 'binding_donation')
                  ? 'common.workflow.returnDonation'
                  : origin
                    ? 'common.keyModels.returnToKey'
                    : 'common.operations.charity.returnToList',
              )}
            </button>
          ) : undefined
        }
        actions={
          canCreate && !creating && !selectedId ? (
            <button
              id={manageTriggerId + '-new'}
              type="button"
              className="nb-btn nb-btn--primary"
              onClick={(event) => {
                remember(event.currentTarget);
                setParams((current) => {
                  const next = new URLSearchParams(current);
                  next.set('model_workspace', 'new');
                  next.delete('charity_model');
                  return next;
                });
              }}
            >
              {t('common.workflow.newModel')}
            </button>
          ) : undefined
        }
      />
      {createdNotice ? (
        <Note tone="ok">
          {t('common.outcome.saved')} · {createdNotice}
        </Note>
      ) : null}
      {creating && !canCreate && <StewardPermissionNotice />}
      {creating && canCreate ? (
        <ModelForm
          key={`new:${role}:${accountId}`}
          canSetNonMainstream={canSetNonMainstream}
          role={role}
          canEditAffinity={canEditAffinity}
          canManageTemplates={canManageTemplates}
          refresh={refreshModel}
          onCapabilityLoss={onCapabilityLoss}
          onCreated={(model) => {
            if (!canRead) setCreatedNotice(model.full_name);
            setSelected(canRead ? model.id : '');
          }}
        />
      ) : null}
      {!canRead && !creating && (selectedId || !canCreate) ? <StewardPermissionNotice /> : null}
      {canRead && !selectedId && !creating ? (
        <Card className="nb-wide-table-region">
          <TextFilterBar
            appliedValue={query}
            query={models}
            activeCount={[query, enabled].filter(Boolean).length}
            onReset={() => {
              setQueryDraft('');
              updateFilters({ model_q: '', model_enabled: '' });
            }}
            onSubmit={(term) => updateFilters({ model_q: term })}
            label={t('common.operations.charity.searchModels')}
            searchHelp={t('common.workflow.modelSearch')}
            value={queryDraft}
            onChange={setQueryDraft}
            trim
          >
            <Field label={t('common.status')} size="short">
              {(props) => (
                <WrappingSelect
                  {...props}
                  value={enabled}
                  onChange={(event) => updateFilters({ model_enabled: event.target.value })}
                  options={[
                    { value: '', label: t('common.all') },
                    { value: 'true', label: t(charityCopyKey(role, 'enabled')) },
                    { value: 'false', label: t(charityCopyKey(role, 'disabled')) },
                  ]}
                />
              )}
            </Field>
          </TextFilterBar>
          <div {...pager.results(t('common.workflow.models'))}>
            {!queryValid ? null : models.isPending ? (
              <LoadingState />
            ) : models.error ? (
              <ErrorState error={models.error} onRetry={() => void models.refetch()} />
            ) : models.data.data.length === 0 ? (
              <EmptyState
                title={
                  filtered ? t('common.workflow.noModels') : t(charityCopyKey(role, 'noModels'))
                }
                body={
                  filtered
                    ? t('common.workflow.trySearch')
                    : !canCreate
                      ? t('common.operations.charity.noModelsInScope')
                      : canAddBindings
                        ? t(charityCopyKey(role, 'noModelsBody'))
                        : t('common.operations.charity.createModelHelp')
                }
              />
            ) : (
              <DataTable
                caption={t('common.workflow.models')}
                rowKey={(model) => model.id}
                rows={models.data.data}
                columns={[
                  {
                    key: 'model',
                    header: t(charityCopyKey(role, 'model')),
                    cell: 'title',
                    render: (model) => (
                      <>
                        <span
                          className="charity-model-call-name nb-workflow-id"
                          title={model.full_name}
                        >
                          <ModelCallName value={model.full_name} />
                        </span>
                        <ModelTypesSummary value={model.model_types} />
                        <SamplingPolicySummary
                          enabled={model.auto_ignore_unsupported_parameters}
                          types={model.model_types}
                        />
                      </>
                    ),
                  },
                  {
                    key: 'state',
                    header: t('common.operations.charity.state'),
                    cell: 'status',
                    render: (model) => (
                      <StatusBadge tone={model.enabled ? 'ok' : 'neutral'}>
                        {t(charityCopyKey(role, model.enabled ? 'enabled' : 'disabled'))}
                      </StatusBadge>
                    ),
                  },
                  {
                    key: 'description',
                    header: t('common.operations.charity.publicDescription'),
                    cell: 'meta',
                    cellClassName: 'charity-model-description-cell',
                    mobileLabel: t('common.operations.charity.publicDescription'),
                    render: (model) => model.public_description,
                  },
                  {
                    key: 'levels',
                    header: t('common.operations.charity.allowedLevels'),
                    cell: 'meta',
                    mobileLabel: t('common.operations.charity.allowedLevels'),
                    render: (model) =>
                      model.allowed_levels.length
                        ? model.allowed_levels
                            .map((level) => t('common.operations.charity.levelLabel', { level }))
                            .join(', ')
                        : t('common.operations.charity.noAllowedLevels'),
                  },
                  {
                    key: 'pricing',
                    header: t('common.operations.charity.pricing'),
                    cell: 'meta',
                    mobileLabel: t('common.operations.charity.pricing'),
                    render: (model) => <PriceConfigBrief config={model} role={role} />,
                  },
                  {
                    key: 'bindings',
                    header: t(charityCopyKey(role, 'bindings')),
                    cell: 'meta',
                    mobileLabel: t(charityCopyKey(role, 'bindings')),
                    align: 'num',
                    render: (model) => model.binding_count,
                  },
                  {
                    key: 'open',
                    header: t('common.workflow.actions'),
                    cell: 'action',
                    align: 'action',
                    render: (model) => (
                      <Button
                        id={manageTriggerId + '-' + model.id}
                        type="button"
                        disabled={models.isFetching}
                        onClick={(event) => setSelected(model.id, event.currentTarget)}
                      >
                        {t(
                          canEditModel(model)
                            ? 'common.operations.charity.manage'
                            : 'common.operations.charity.view',
                        )}
                      </Button>
                    ),
                  },
                ]}
              />
            )}
          </div>
          {models.data && !models.error ? (
            <PagePagination
              metadata={models.data.pagination}
              {...pager.controls}
              busy={models.isFetching}
            />
          ) : null}
        </Card>
      ) : null}
      {canRead && selectedId ? (
        <div className="nb-stack">
          {detail.isPending ? (
            <LoadingState />
          ) : detail.error && (!selected || managingKey || resourceDenied) ? (
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          ) : selected && managingKey ? (
            <CharityModelScope modelID={role === 'steward' ? selected.id : undefined}>
              {renderKeyManager({
                modelID: selected.id,
                donationID: managedDonation,
                keyID: managedKey,
                backLabel: logReturnTo
                  ? t('common.operations.logs.returnToLogs')
                  : t('common.operations.charity.returnToModel'),
                onBack: () => {
                  if (logReturnTo)
                    navigate(logReturnTo, { state: { logPrivate: location.state?.logPrivate } });
                  else
                    setParams((current) => {
                      const next = new URLSearchParams(current);
                      next.delete('managed_donation');
                      next.delete('managed_key');
                      return next;
                    });
                },
              })}
            </CharityModelScope>
          ) : selected ? (
            <CharityModelDetailTabs
              key={`detail-tabs:${role}:${accountId}:${viewID}`}
              readback={{
                error: detail.error,
                reload: async () => {
                  const next = await detail.refetch();
                  return next.isSuccess ? next.data : undefined;
                },
              }}
              selected={selected}
              role={role}
              accountId={accountId}
              disabled={detail.isFetching}
              canEditSettings={canEditSettings}
              canEditPricing={canEditPricing}
              canDelete={canDelete}
              canManageBindings={canManageBindings}
              canSetNonMainstream={canSetNonMainstream}
              canEditAffinity={canEditAffinity}
              canManageTemplates={canManageTemplates}
              canReadAdaptation={canReadAdaptation}
              canEditAdaptation={canEditAdaptation}
              refresh={refresh}
              refreshModel={refreshModel}
              onDeleted={() => setSelected('')}
              onCapabilityLoss={onCapabilityLoss}
              renderKeyManager={(props) =>
                renderKeyManager({ ...props, disabled: detail.isFetching || detail.isError })
              }
              renderScopedKeys={renderScopedKeys}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function CharityModelDetailTabs({
  selected,
  readback,
  role,
  accountId,
  disabled,
  canEditSettings,
  canEditPricing,
  canDelete,
  canManageBindings,
  canSetNonMainstream,
  canEditAffinity,
  canManageTemplates,
  canReadAdaptation,
  canEditAdaptation,
  refresh,
  refreshModel,
  onDeleted,
  onCapabilityLoss,
  renderKeyManager,
  renderScopedKeys,
}: {
  selected: CharityModel;
  readback: ModelReadback;
  role: CharityRole;
  accountId: string;
  disabled: boolean;
  canEditSettings: boolean;
  canEditPricing: boolean;
  canDelete: boolean;
  canManageBindings: boolean;
  canSetNonMainstream: boolean;
  canEditAffinity: boolean;
  canManageTemplates: boolean;
  canReadAdaptation: boolean;
  canEditAdaptation: boolean;
  refresh: () => Promise<unknown>;
  refreshModel: (deleted?: boolean) => Promise<unknown>;
  onDeleted: () => void;
  onCapabilityLoss?: () => void;
  renderKeyManager: (props: CharityPickerKeyManagerProps) => ReactNode;
  renderScopedKeys: (props: {
    modelID: string;
    accountId: string;
    disabled?: boolean;
    onCapabilityLoss?: () => void;
  }) => ReactNode;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchState();
  const defaultTab: 'connections' | 'settings' =
    !canManageBindings &&
    (canEditSettings || canEditPricing || (canEditAffinity && !canEditAdaptation))
      ? 'settings'
      : 'connections';
  const paramTab = params.get('model_tab');
  const activeTab: 'connections' | 'settings' =
    paramTab === 'settings' || paramTab === 'connections' ? paramTab : defaultTab;
  const setActiveTab = (nextTab: 'connections' | 'settings') => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('model_tab');
        if (nextTab !== defaultTab) next.set('model_tab', nextTab);
        return next;
      },
      { replace: true },
    );
  };
  return (
    <div className="nb-stack">
      <div className="nb-card nb-between charity-model-summary-bar">
        <div className="nb-inline">
          <h3 className="nb-m0" id={`charity-model-settings-${selected.id}`}>
            <CharityCallName value={selected.full_name} />
          </h3>
          <StatusBadge tone={selected.enabled ? 'ok' : 'neutral'}>
            {t(charityCopyKey(role, selected.enabled ? 'enabled' : 'disabled'))}
          </StatusBadge>
          <PriceConfigBrief config={selected} role={role} />
          <span className="nb-small nb-muted">
            {t('common.operations.charity.modelSummary', {
              bindings: selected.binding_count,
              success:
                selected.rolling_success.percent === null
                  ? t('common.operations.charity.noSample')
                  : t(charityCopyKey(role, 'successRate'), {
                      rate: selected.rolling_success.percent,
                      count: selected.rolling_success.sample_count,
                    }),
            })}
          </span>
        </div>
        <ModelTypesSummary value={selected.model_types} />
      </div>
      <Tabs<'connections' | 'settings'>
        label={t('common.operations.charity.modelSections')}
        value={activeTab}
        onChange={setActiveTab}
        tabs={[
          { value: 'connections', label: t('common.operations.charity.tabConnections') },
          { value: 'settings', label: t('common.operations.charity.modelSettings') },
        ]}
      >
        <div hidden={activeTab !== 'connections'} className="nb-stack">
          {readback.error && (
            <ErrorState error={readback.error} onRetry={() => void readback.reload()} />
          )}

          <BindingsPanel
            canManage={canManageBindings}
            disabled={disabled || !!readback.error}
            key={`bindings:${selected.id}`}
            role={role}
            accountId={accountId}
            model={selected}
            refresh={refresh}
            onCapabilityLoss={onCapabilityLoss}
            showAdaptation={canReadAdaptation}
            canEditAdaptation={canEditAdaptation}
            renderKeyManager={renderKeyManager}
          />
          {role === 'steward' ? (
            <CharityModelScope modelID={selected.id}>
              {renderScopedKeys({
                modelID: selected.id,
                accountId,
                onCapabilityLoss,
                disabled: disabled || !!readback.error,
              })}
            </CharityModelScope>
          ) : null}
        </div>
        <div hidden={activeTab !== 'settings'} className="nb-stack">
          <ModelForm
            readback={readback}
            canEditSettings={canEditSettings}
            canEditPricing={canEditPricing}
            canDelete={canDelete}
            canManageBindings={canManageBindings}
            canSetNonMainstream={canSetNonMainstream}
            disabled={disabled}
            role={role}
            canEditAffinity={canEditAffinity}
            canManageTemplates={canManageTemplates}
            model={selected}
            refresh={refreshModel}
            onDeleted={onDeleted}
            onCapabilityLoss={onCapabilityLoss}
          />
        </div>
      </Tabs>
    </div>
  );
}
