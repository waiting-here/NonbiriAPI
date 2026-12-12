import { ChoiceRow } from '../ui/ChoiceRow';
import { ModelBindingCoverage, BindingRouteGuide } from './BindingRouteGuide';
import { CharityTargets } from './CharityTargets';
import { ServiceHealth } from '../ResourceHealth';
import {
  serviceHealthDeadlines,
  serviceStateLabel,
  type BindingAvailability,
} from '@shared/operations/resourceHealth';
import { useRateLimitRefresh } from '@shared/operations/useRateLimitRefresh';
import { CopyValue } from '@shared/components/CopyValue';
import { StewardPermissionNotice } from '../StewardPermissionNotice';
import { GatewayConnectorLabel } from '@shared/components/GatewayConnectorLabel';
import { isAISDKGateway } from '@shared/operations/connectorPolicy';
import { CloudflareProxyField } from '../CloudflareProxyField';
import { SessionHeaderFields } from './SessionHeaderFields';
import { PriceTools } from './PriceTools';
import {
  priceDraftError,
  draftPriceConfig,
  priceDraft,
  priceDraftSignature,
  snapshotPriceDraft,
  type PriceDraft,
} from './priceDraft';
import { DraftLeaveGuard } from './DraftLeaveScope';
import { SectionHead } from '../States';
import {
  buildSessionHeaders,
  isUnavailableSessionHeader,
  sessionHeaderDraft,
  validSessionHeaderDraft,
  type SessionHeaderDraft,
} from '@shared/sessionHeaders';
import { PriceConfigFields } from './PriceConfigFields';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ModelTypesField, ModelTypesSummary } from '@shared/components/ModelTypesField';
import { Card, EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import { TransportRuleField } from '@shared/components/TransportRuleField';
import {
  Button,
  DataTable,
  Field,
  FilterBar,
  Fields,
  FormActions,
  StatusBadge,
  Toggle,
  Fold,
  Note,
  Panel,
  PanelBody,
  PanelFoot,
  PanelHead,
  Sheet,
  Tabs,
} from '@shared/components/ui';
import { PriceConfigBrief } from './PriceConfigSummary';
import type { ModelType } from '@shared/modelTypes';
import { responseOutcomeUnknown } from '@shared/operations/api';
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
import { excludedFields } from '@shared/operations/charityScope';
import '@shared/operations/operations.css';
import { PagePagination } from '@shared/operations/PagePagination';
import { useDetailNavigation } from '@shared/operations/useDetailNavigation';
import { usePagePager } from '@shared/operations/usePagePager';
import { useSearchState } from '@shared/operations/useSearchState';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { isForbidden, isManagementForbidden, isUnauthorized } from '@shared/query/http';
import { buildRolePolicy, draftFromRolePolicy, type RolePolicyDraft } from '@shared/rolePolicy';
import '@shared/styles/charity-management.css';
import { timeDraftValue } from '@shared/time';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { logManagementReturnPath } from '../log/managementNavigation';
import { useRetainedOperation } from '../../../admin/features/operations/useRetainedOperation';
import type { CharityPickerKeyManagerProps } from '../CharityBindingPicker';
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
  normalizePublicDescriptionInput,
  oneParam,
  samePageFamily,
  selectedID,
  snapshotPage,
  validPublicDescription,
  validText,
} from './managementFields';
import { modelOrigin, modelOriginParams, restoreModelOrigin } from './modelNavigation';

interface ModelDraft extends PriceDraft {
  cloudflareProxy: boolean;
  sessionHeaders: SessionHeaderDraft[];
  modelTypes: ModelType[];
  transportRule: string;
  rolePolicy: RolePolicyDraft;
  isMainstream: boolean;
  excluded: string;
  routeStrategy: CharityModel['route_strategy'];
  affinityTTLSeconds: number;
  provider: string;
  model: string;
  enabled: boolean;
  allowedLevels: number[];
  publicDescription: string;
  flatten: boolean;
}
function modelDraft(model?: CharityModel): ModelDraft {
  return {
    ...priceDraft(model),
    cloudflareProxy: model?.cloudflare_proxy_enabled ?? false,
    sessionHeaders: sessionHeaderDraft(model?.session_headers),
    modelTypes: model ? [...model.model_types] : ['chat_completions'],
    transportRule: model?.transport_rule ?? 'passthrough',
    rolePolicy: draftFromRolePolicy(model?.role_policy),
    isMainstream: model?.is_mainstream ?? false,
    excluded: (model?.excluded_request_fields ?? []).join(', '),
    routeStrategy: model?.route_strategy ?? 'cache_balanced',
    affinityTTLSeconds: model?.affinity_ttl_seconds ?? 300,
    provider: model?.provider ?? '',
    model: model?.model ?? '',
    enabled: model?.enabled ?? true,
    allowedLevels: model ? [...model.allowed_levels] : [...MODEL_LEVELS],
    publicDescription: model?.public_description ?? '',
    flatten: model?.flatten_tool_calls ?? false,
  };
}
function modelBody(
  draft: ModelDraft,
  includeTokenReserveCredits: boolean,
  includeAffinityTTL: boolean,
  includeHeaders: boolean,
) {
  const start = timeDraftValue(draft.discountStart);
  const end = timeDraftValue(draft.discountEnd);
  if (start === undefined || end === undefined) throw new Error('Time is not ready');
  const rolePolicy = buildRolePolicy(draft.rolePolicy);
  if (rolePolicy.error) throw new Error('Role fields are not ready');
  const body = {
    cloudflare_proxy_enabled: draft.cloudflareProxy,
    ...(includeHeaders ? { session_headers: buildSessionHeaders(draft.sessionHeaders) } : {}),
    model_types: draft.modelTypes,
    transport_rule: draft.transportRule,
    role_policy: rolePolicy.policy,
    is_mainstream: draft.isMainstream,
    excluded_request_fields: excludedFields(draft.excluded) ?? [],
    route_strategy: draft.routeStrategy,
    provider: draft.provider.trim(),
    model: draft.model.trim(),
    enabled: draft.enabled,
    allowed_levels: MODEL_LEVELS.filter((level) => draft.allowedLevels.includes(level)),
    public_description: normalizePublicDescriptionInput(draft.publicDescription),
    pricing: draftPriceConfig(draft)!.pricing,
    recurring_discount: structuredClone(draft.recurringDiscount),
    discount: {
      enabled: draft.discountEnabled,
      percent: draft.discountPercent,
      start_at: start,
      end_at: end,
    },
    flatten_tool_calls: draft.flatten,
  };
  return {
    ...body,
    ...(includeTokenReserveCredits ? { token_reserve_credits: draft.tokenReserveCredits } : {}),
    ...(includeAffinityTTL ? { affinity_ttl_seconds: draft.affinityTTLSeconds } : {}),
  };
}

type ModelValidation =
  | 'searchUnitOperations'
  | 'modelTypes'
  | 'rolePolicy'
  | 'excludedFields'
  | 'modelIdentity'
  | 'modelLevels'
  | 'publicDescription'
  | 'modelPrices'
  | 'sessionHeaders'
  | 'contextThreshold'
  | 'tokenReserveCredits'
  | 'affinityTTLSeconds'
  | 'discountPercent'
  | 'discountDates'
  | 'recurringDiscount';

function modelDraftError(draft: ModelDraft, stored?: CharityModel): ModelValidation | null {
  if (
    draft.mode === 'per_search_unit' &&
    (draft.modelTypes.length !== 1 || draft.modelTypes[0] !== 'rerank')
  )
    return 'searchUnitOperations';
  if (!validSessionHeaderDraft(draft.sessionHeaders)) return 'sessionHeaders';
  if (!draft.modelTypes.length) return 'modelTypes';
  if (buildRolePolicy(draft.rolePolicy).error) return 'rolePolicy';
  if (
    !Number.isInteger(draft.affinityTTLSeconds) ||
    draft.affinityTTLSeconds < 1 ||
    draft.affinityTTLSeconds > 86_400
  )
    return 'affinityTTLSeconds';
  if (excludedFields(draft.excluded) === null) return 'excludedFields';
  const provider = draft.provider.trim();
  const model = draft.model.trim();
  if (
    !validText(provider, 64, true) ||
    !validText(model, 64, true) ||
    provider.startsWith('[公益]')
  ) {
    return 'modelIdentity';
  }
  if (
    draft.allowedLevels.some(
      (level) => !MODEL_LEVELS.includes(level as (typeof MODEL_LEVELS)[number]),
    ) ||
    new Set(draft.allowedLevels).size !== draft.allowedLevels.length
  ) {
    return 'modelLevels';
  }
  if (!validPublicDescription(draft.publicDescription)) return 'publicDescription';
  return priceDraftError(draft, stored?.recurring_discount);
}

function ModelForm({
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
  refresh: () => Promise<unknown>;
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
  const [baseRevision, setBaseRevision] = useState(model?.revision);
  const [savedDraft, setSavedDraft] = useState(() => priceDraftSignature(draft));
  const [undoPrice, setUndoPrice] = useState<PriceDraft | null>(null);
  const [priceSource, setPriceSource] = useState('');
  const [createdModel, setCreatedModel] = useState<CharityModel | null>(null);
  useEffect(() => {
    if (createdModel) onCreated?.(createdModel);
  }, [createdModel, onCreated]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const pricingModeInput = useRef<HTMLSelectElement>(null);
  const [referenceOpen, setReferenceOpen] = useState(false);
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
      if (model) context.commit(() => setBaseRevision(result.revision));
      return result;
    },
    refresh,
    charityKeys.root(role),
  );
  const remove = useRetainedOperation<{ id: string; revision: string }, void>(
    (input, key) => deleteManagedCharityModel(role, input.id, input.revision, key),
    refresh,
    charityKeys.root(role),
  );
  const setDraft: typeof updateDraft = (next) => {
    if (save.isSuccess) save.reset();
    updateDraft(next);
  };
  const validationError = modelDraftError(draft, model);
  const discountError =
    validationError === 'discountDates' || validationError === 'discountPercent';
  const unknownSave = save.error && responseOutcomeUnknown(save.error);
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
  const fieldsDisabled =
    disabled ||
    (!model && save.isPending) ||
    remove.isPending ||
    Boolean(unknownSave) ||
    save.outcome === 'refresh-failed';
  const previewName = `[公益]${draft.provider.trim() || t(charityCopyKey(role, 'provider'))}/${draft.model.trim() || t(charityCopyKey(role, 'model'))}`;
  const exactPreviewName =
    draft.provider.trim() && draft.model.trim()
      ? `[公益]${draft.provider.trim()}/${draft.model.trim()}`
      : '';
  const content = (
    <>
      <fieldset className="nb-unframed" disabled={fieldsDisabled}>
        {model ? <h3 id={`charity-model-settings-${model.id}`}>{model.full_name}</h3> : null}
        <p>{t('common.operations.charity.namingHelp')}</p>
        <div className="charity-model-name-preview">
          <span className="charity-model-name-preview__label">
            {t('common.operations.charity.namePreview')}
          </span>
          <div className="charity-model-name-preview__value">
            <output>{previewName}</output>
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
        {model ? (
          <p>
            {t('common.operations.charity.modelSummary', {
              revision: model.revision,
              bindings: model.binding_count,
              success:
                model.rolling_success.percent === null
                  ? t('common.operations.charity.noSample')
                  : t(charityCopyKey(role, 'successRate'), {
                      rate: model.rolling_success.percent,
                      count: model.rolling_success.sample_count,
                    }),
            })}
          </p>
        ) : null}
        <fieldset className="nb-unframed" disabled={!canEditSettings}>
          <Fields legend={copy.basicSettings} columns={2}>
            <Field label={t(charityCopyKey(role, 'provider'))}>
              {(field) => (
                <input
                  {...field}
                  value={draft.provider}
                  onChange={(event) => {
                    const provider = event.target.value;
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
            <Field
              label={t('common.operations.charity.routeStrategy')}
              help={
                ['ordered', 'random', 'cache_balanced', 'expiry_weighted'].includes(
                  draft.routeStrategy,
                ) &&
                t(
                  draft.routeStrategy === 'ordered'
                    ? 'common.operations.charity.routeOrderedHelp'
                    : draft.routeStrategy === 'random'
                      ? 'common.operations.charity.routeRandomHelp'
                      : draft.routeStrategy === 'cache_balanced'
                        ? 'common.operations.charity.routeCacheBalancedHelp'
                        : 'common.operations.charity.routeExpiryWeightedHelp',
                )
              }
            >
              {(field) => (
                <select
                  {...field}
                  disabled={!canEditSettings}
                  value={draft.routeStrategy}
                  onChange={(event) => {
                    const routeStrategy = event.target.value as ModelDraft['routeStrategy'];
                    setDraft((current) => ({ ...current, routeStrategy }));
                  }}
                >
                  {!['ordered', 'random', 'cache_balanced', 'expiry_weighted'].includes(
                    draft.routeStrategy,
                  ) ? (
                    <option disabled value={draft.routeStrategy}>
                      {draft.routeStrategy}
                    </option>
                  ) : null}
                  <option value="ordered">{t('common.operations.charity.routeOrdered')}</option>
                  <option value="random">{t('common.operations.charity.routeRandom')}</option>
                  <option value="expiry_weighted">
                    {t('common.operations.charity.routeExpiryWeighted')}
                  </option>
                  <option value="cache_balanced">
                    {t('common.operations.charity.routeCacheBalanced')}
                  </option>
                </select>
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
                    type="number"
                    min={1}
                    max={86_400}
                    step={1}
                    value={draft.affinityTTLSeconds}
                    onChange={(event) => {
                      const affinityTTLSeconds = Number(event.target.value);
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

        <fieldset disabled={!canEditPricing} className="nb-unframed">
          <div
            className={`nb-workflow-price-workspace${referenceOpen ? ' is-reference-open' : ''}`}
          >
            <div className="nb-workflow-price-editor">
              <PriceConfigFields
                disabled={fieldsDisabled}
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
                        if (window.matchMedia?.('(width < 64rem)').matches) setReferenceOpen(false);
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
          defaultOpen={Boolean(
            model?.session_headers?.length ||
            draft.sessionHeaders.length ||
            draft.excluded ||
            draft.flatten ||
            draft.transportRule !== 'passthrough' ||
            draft.cloudflareProxy ||
            draft.rolePolicy.defaultAction !== 'native' ||
            draft.rolePolicy.rules.length,
          )}
        >
          <fieldset className="nb-unframed" disabled={!canEditSettings}>
            <CloudflareProxyField
              enabled={draft.cloudflareProxy}
              mode={model?.cloudflare_proxy_mode}
              disabled={save.isPending || fieldsDisabled}
              onChange={(cloudflareProxy) =>
                setDraft((current) => ({ ...current, cloudflareProxy }))
              }
            />
            <SessionHeaderFields
              stored={model?.session_headers}
              value={draft.sessionHeaders}
              onChange={(sessionHeaders) => setDraft((value) => ({ ...value, sessionHeaders }))}
            />
            {draft.modelTypes.includes('chat_completions') ||
            draft.modelTypes.includes('responses') ? (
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
          {draft.modelTypes.includes('chat_completions') ||
          draft.modelTypes.includes('responses') ? (
            <RolePolicyEditor
              value={draft.rolePolicy}
              onChange={(rolePolicy) => {
                if (save.isPending || remove.isPending || unknownSave) return;
                setDraft((current) => ({ ...current, rolePolicy }));
                save.reset();
              }}
              disabled={!canManageBindings || save.isPending || fieldsDisabled}
            />
          ) : null}
        </Fold>
      </fieldset>
      {save.error ? (
        <ErrorState error={save.error} />
      ) : remove.error ? (
        <ErrorState error={remove.error} />
      ) : null}
      {model && model.revision !== baseRevision ? (
        <p role="status">{t('common.operations.charity.modelChanged')}</p>
      ) : null}
      {validationError && validationError !== 'rolePolicy' && validationError !== 'modelTypes' ? (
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
      <FormActions>
        <button
          className="nb-btn nb-btn--primary"
          type="button"
          disabled={
            Boolean(validationError) ||
            save.isPending ||
            remove.isPending ||
            Boolean(unknownSave) ||
            save.outcome === 'refresh-failed'
          }
          onClick={() => {
            if (!validationError) {
              const includeHeaders = !model?.session_headers?.some(isUnavailableSessionHeader);
              const candidate = modelBody(
                draft,
                !model || draft.tokenReserveCredits !== (model.token_reserve_credits ?? null),
                canEditAffinity,
                includeHeaders,
              );
              const baseline = model
                ? modelBody(modelDraft(model), true, canEditAffinity, includeHeaders)
                : undefined;
              const body = baseline
                ? Object.fromEntries(
                    Object.entries(candidate).filter(
                      ([key, value]) =>
                        JSON.stringify(value) !==
                        JSON.stringify(baseline[key as keyof typeof baseline]),
                    ),
                  )
                : candidate;
              if (Object.keys(body).length === 0) return;
              save.mutate(
                {
                  body,
                  revision: baseRevision,
                },
                {
                  onSuccess: (result) => {
                    setSavedDraft(priceDraftSignature(draft));
                    if (!model) setCreatedModel(result);
                  },
                },
              );
            }
          }}
        >
          {model
            ? t('common.workflow.saveTarget', { id: model.id })
            : t(charityCopyKey(role, 'newModel'))}
        </button>
        {unknownSave && save.variables ? (
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={save.isPending || remove.isPending}
            onClick={() =>
              save.mutate(save.variables!, {
                onSuccess: (result) => {
                  setSavedDraft(priceDraftSignature(draft));
                  if (!model) setCreatedModel(result);
                },
              })
            }
          >
            {t('common.operations.charity.retrySavedModel')}
          </button>
        ) : null}
        {model ? (
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={
              save.isPending ||
              remove.isPending ||
              Boolean(unknownSave) ||
              save.outcome === 'refresh-failed'
            }
            onClick={() => {
              const latest = modelDraft(model);
              setDraft(latest);
              setSavedDraft(priceDraftSignature(latest));
              setBaseRevision(model.revision);
              save.reset();
            }}
          >
            {t('common.operations.charity.reloadModel')}
          </button>
        ) : null}
        {model && canDelete ? (
          <button
            className="nb-btn nb-btn--danger"
            type="button"
            disabled={
              save.isPending ||
              remove.isPending ||
              Boolean(unknownSave) ||
              save.outcome === 'refresh-failed'
            }
            onClick={() => setConfirmDelete(true)}
          >
            {t('common.operations.charity.deleteModel')}
          </button>
        ) : null}
      </FormActions>
      {canDelete && confirmDelete && model ? (
        <ConfirmDialog
          open
          title={t(charityCopyKey(role, 'deleteModelTitle'))}
          description={t('common.operations.charity.deleteModelBody')}
          confirmLabel={t('common.operations.charity.deleteModelConfirm')}
          danger
          busy={remove.isPending}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            remove.mutate({ id: model.id, revision: baseRevision! }, { onSuccess: onDeleted });
          }}
        />
      ) : null}
    </>
  );
  return (
    <Card className="charity-model-editor">
      <DraftLeaveGuard
        dirty={priceDraftSignature(draft) !== savedDraft}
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
      {save.refreshError ? (
        <ErrorState error={save.refreshError} onRetry={() => void save.refresh()} />
      ) : null}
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

function BindingsPanel({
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
}: {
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
}) {
  const { t } = useTranslation();
  const adaptationCopy = useRequestAdaptationCopy();
  const [adaptationBinding, setAdaptationBinding] = useState('');
  const [removal, setRemoval] = useState<{ id: string; revision: string; label: string } | null>(
    null,
  );
  const [editingBinding, setEditingBinding] = useState('');
  const [visitedBindings, setVisitedBindings] = useState<string[]>([]);
  const [addMode, setAddMode] = useState<'single' | 'group'>('single');
  const [groupVisited, setGroupVisited] = useState(false);
  const [, setParams] = useSearchState();
  const pager = usePagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'charity-binding-order',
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
  useRateLimitRefresh(
    bindings.data?.bindings.flatMap((binding) =>
      binding.targets.flatMap((target) =>
        serviceHealthDeadlines(target.availability?.service_statuses),
      ),
    ) ?? [],
    () => bindings.refetch({ throwOnError: true }),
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
  const bindingPage = snapshotPage(orderedBindings, pager.page, pager.pageSize);
  const busy =
    disabled ||
    bindings.isFetching ||
    Boolean(bindings.error) ||
    order.isPending ||
    remove.isPending;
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
      {showAdaptation ? (
        <Fold
          lazy
          title={t('requestAdaptation.model.title')}
          summary={t('requestAdaptation.model.saveHelp')}
        >
          <RequestAdaptationEditor
            key={`${accountId}:${role}:${model.id}`}
            url={`${role === 'admin' ? '/admin/api' : '/api/steward'}/charity-models/${encodeURIComponent(model.id)}/request-adaptation`}
            scope="charity-model"
            gatewayCacheDefaults={Boolean(
              targetConnectors?.length && targetConnectors.every(isAISDKGateway),
            )}
            editable={canEditAdaptation}
          />
        </Fold>
      ) : null}
      <Card>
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
        {bindings.isPending ? (
          <LoadingState />
        ) : bindings.error ? (
          <ErrorState error={bindings.error} onRetry={() => void bindings.refetch()} />
        ) : bindings.data.bindings.length === 0 ? (
          <EmptyState
            title={t(charityCopyKey(role, 'noBindings'))}
            body={t('common.operations.charity.noBindingsBody')}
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
                  header: t(charityCopyKey(role, 'actions')),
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
                                  previous.includes(entry.id) ? previous : [...previous, entry.id],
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
                          {sourceKeys.map((sourceKey) => (
                            <button
                              key={sourceKey.donation_key_id}
                              className="nb-btn nb-btn--secondary nb-btn--sm"
                              type="button"
                              disabled={busy || orderChanged}
                              onClick={() =>
                                setParams((current) => {
                                  const next = new URLSearchParams(current);
                                  next.set('charity_section', 'donations');
                                  next.set('donation_id', sourceKey.donation_id);
                                  next.set('donation_key', sourceKey.donation_key_id);
                                  next.set('donation_from', 'models');
                                  next.delete('donation_keys_page');
                                  next.delete('donation_keys_page_size');
                                  return next;
                                })
                              }
                            >
                              {t('common.operations.charity.sourceBrowser.manageKey', {
                                id: sourceKey.donation_key_id,
                              })}
                            </button>
                          ))}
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
        {bindings.data && !bindings.error ? (
          <PagePagination
            metadata={bindingPage.pagination}
            requestedPage={pager.page}
            onPageChange={pager.setPage}
            onPageSizeChange={pager.setPageSize}
            busy={busy}
          />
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
              title={t('common.connections.editBindingSources') + ' · ' + model.full_name}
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
              help={t('common.connections.addBindingModeHelp')}
            >
              {(props) => (
                <select
                  {...props}
                  disabled={disabled}
                  value={addMode}
                  onChange={(event) => {
                    const mode = event.target.value as 'single' | 'group';
                    setAddMode(mode);
                    if (mode === 'group') setGroupVisited(true);
                  }}
                >
                  <option value="single">{t('common.connections.addSeparateSources')}</option>
                  <option value="group">{t('common.connections.combineSources')}</option>
                </select>
              )}
            </Field>
            <div hidden={addMode !== 'single'}>
              <BindingAddForm
                role={role}
                accountId={accountId}
                model={model}
                disabled={disabled}
                refresh={refresh}
                onCapabilityLoss={onCapabilityLoss}
                renderKeyManager={renderKeyManager}
              />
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
  const rawQuery = oneParam(params, 'model_q');
  const query = validManagementSearch(rawQuery) ? rawQuery : '';
  const rawEnabled = oneParam(params, 'model_enabled');
  const enabled = ['true', 'false'].includes(rawEnabled) ? rawEnabled : '';
  const selectedId = selectedID(params, 'charity_model');
  const managedDonation = selectedID(params, 'managed_donation');
  const managedKey = selectedID(params, 'managed_key');
  const origin = modelOrigin(params);
  const managingKey = Boolean(selectedId && managedDonation && managedKey && !origin);
  const creating = oneParam(params, 'model_workspace') === 'new' && !selectedId;
  const [createdNotice, setCreatedNotice] = useState('');
  const [draft, setDraft] = useState({ query, text: query });
  const queryDraft = draft.query === query ? draft.text : query;
  const setQueryDraft = (text: string) => setDraft({ query, text });
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'managed-charity-models',
    scopeKey: accountId,
    pageParam: 'models_page',
    pageSizeParam: 'models_page_size',
  });
  const updateFilters = (nextQuery: string, nextEnabled = enabled) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [name, value] of [
        ['model_q', nextQuery],
        ['model_enabled', nextEnabled],
      ]) {
        next.delete(name);
        if (value) next.set(name, value);
      }
      next.set('models_page', '1');
      return next;
    });
  };
  const setSelected = (id: string) => {
    if (id) remember();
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
        for (const [name, value] of Object.entries(desired)) {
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
    enabled: canRead && !selectedId && !creating,
    placeholderData: (previous, previousQuery) =>
      samePageFamily(previousQuery?.queryKey, listKey) ? previous : undefined,
  });
  const detail = useQuery({
    queryKey: [...charityKeys.root(role), 'model-detail', accountId, selectedId],
    queryFn: ({ signal }) => getManagedCharityModel(role, selectedId, signal),
    retry: false,
    enabled: canRead && Boolean(selectedId),
  });
  const selected = detail.data;
  const navigationReady = selectedId
    ? !detail.isPending && !detail.isFetching
    : !models.isPending && !models.isFetching;
  const viewID = managingKey
    ? [selectedId, 'key', managedDonation, managedKey].join(':')
    : selectedId && origin
      ? [selectedId, 'from', origin.donation, origin.key].join(':')
      : selectedId;
  const { listRef, detailRef, remember } = useDetailNavigation(viewID, navigationReady);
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
      className={selectedId ? 'nb-stack nb-detail-target' : 'nb-stack'}
      ref={selectedId ? detailRef : listRef}
      tabIndex={-1}
    >
      <SectionHead
        title={
          creating
            ? t('common.workflow.newModel')
            : selectedId && !managingKey
              ? `${t('common.workflow.editModel')} #${selectedId}`
              : t('common.workflow.models')
        }
        description={
          managingKey && selected && !detail.error
            ? `${selected.full_name} · #${selected.id}`
            : undefined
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
              type="button"
              className="nb-btn nb-btn--primary"
              onClick={() =>
                setParams((current) => {
                  const next = new URLSearchParams(current);
                  next.set('model_workspace', 'new');
                  next.delete('charity_model');
                  return next;
                })
              }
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
          canSetNonMainstream={canSetNonMainstream}
          role={role}
          canEditAffinity={canEditAffinity}
          canManageTemplates={canManageTemplates}
          refresh={refresh}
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
          <FilterBar
            query={models}
            activeCount={[query, enabled].filter(Boolean).length}
            onReset={() => {
              setQueryDraft('');
              updateFilters('', '');
            }}
            onSubmit={() => {
              if (validManagementSearch(queryDraft)) updateFilters(queryDraft.trim());
            }}
            search={
              <>
                <Field label={t('common.operations.charity.searchModels')}>
                  {(props) => (
                    <input
                      {...props}
                      value={queryDraft}
                      maxLength={256}
                      placeholder={t('common.workflow.modelSearch')}
                      aria-invalid={!validManagementSearch(queryDraft)}
                      onChange={(event) => setQueryDraft(event.target.value)}
                    />
                  )}
                </Field>
                <Field label={t(charityCopyKey(role, 'enabled'))} size="short">
                  {(props) => (
                    <select
                      {...props}
                      value={enabled}
                      onChange={(event) => updateFilters(query, event.target.value)}
                    >
                      <option value="">{t('common.all')}</option>
                      <option value="true">{t(charityCopyKey(role, 'enabled'))}</option>
                      <option value="false">{t(charityCopyKey(role, 'disabled'))}</option>
                    </select>
                  )}
                </Field>
              </>
            }
          />
          {models.isPending ? (
            <LoadingState />
          ) : models.error ? (
            <ErrorState error={models.error} onRetry={() => void models.refetch()} />
          ) : models.data.data.length === 0 ? (
            <EmptyState
              title={t(charityCopyKey(role, 'noModels'))}
              body={t(charityCopyKey(role, 'noModelsBody'))}
            />
          ) : (
            <>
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
                          {model.full_name}
                        </span>
                        <ModelTypesSummary value={model.model_types} />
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
                        onClick={() => setSelected(model.id)}
                      >
                        {t('common.operations.charity.manage')}
                      </Button>
                    ),
                  },
                ]}
              />
            </>
          )}
          {models.data && !models.error ? (
            <PagePagination
              metadata={models.data.pagination}
              requestedPage={pager.page}
              onPageChange={pager.setPage}
              onPageSizeChange={pager.setPageSize}
              busy={models.isFetching}
            />
          ) : null}
        </Card>
      ) : null}
      {canRead && selectedId ? (
        <div className="nb-stack">
          {detail.isPending ? (
            <LoadingState />
          ) : detail.error ? (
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
              key={`detail-tabs:${viewID}`}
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
              onDeleted={() => setSelected('')}
              onCapabilityLoss={onCapabilityLoss}
              renderKeyManager={(props) =>
                renderKeyManager({ ...props, disabled: detail.isFetching })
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
  onDeleted,
  onCapabilityLoss,
  renderKeyManager,
  renderScopedKeys,
}: {
  selected: CharityModel;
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
    !canManageBindings && (canEditSettings || canEditPricing) ? 'settings' : 'connections';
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
          {activeTab === 'connections' ? (
            <h3 className="nb-m0">{selected.full_name}</h3>
          ) : (
            <strong>{selected.full_name}</strong>
          )}
          <StatusBadge tone={selected.enabled ? 'ok' : 'neutral'}>
            {t(charityCopyKey(role, selected.enabled ? 'enabled' : 'disabled'))}
          </StatusBadge>
          <PriceConfigBrief config={selected} role={role} />
          <span className="nb-small nb-muted">
            {t(charityCopyKey(role, 'bindings'))}: {selected.binding_count}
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
          <BindingsPanel
            canManage={canManageBindings}
            disabled={disabled}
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
                disabled,
              })}
            </CharityModelScope>
          ) : null}
        </div>
        <div hidden={activeTab !== 'settings'} className="nb-stack">
          <ModelForm
            canEditSettings={canEditSettings}
            canEditPricing={canEditPricing}
            canDelete={canDelete}
            canManageBindings={canManageBindings}
            canSetNonMainstream={canSetNonMainstream}
            disabled={disabled}
            key={`model:${selected.id}`}
            role={role}
            canEditAffinity={canEditAffinity}
            canManageTemplates={canManageTemplates}
            model={selected}
            refresh={refresh}
            onDeleted={onDeleted}
            onCapabilityLoss={onCapabilityLoss}
          />
        </div>
      </Tabs>
    </div>
  );
}
