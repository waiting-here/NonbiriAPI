import { keySharingEnded, keyEndReasonLabel } from '@shared/operations/donationLifecycle';
import { DonationDecisionDialog, DonationEditor, type DonationDecision } from './DonationEditor';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { OwnerDonationKeySummary, OwnerDonationPage } from './donationPages';
import { KeyLimitSummary } from '@shared/components/KeyRoutingLimits';
import { DonationStatusBadge } from '@shared/components/UseSummary';
import { DonationUsesPanel } from '@shared/components/DonationUsesPanel';
import { ServiceHealth } from '@shared/components/ResourceHealth';
import { OwnerUseAddition } from './OwnerUseAddition';
import { DonationShareFields } from './DonationShareFields';
import { contextPriceProps, contextRows } from './contextPrices';
import { ModelTypesSummary } from '@shared/components/ModelTypesField';
import { useEndpointCreateOptions } from '../core/queries';
import {
  useCallback,
  useEffect,
  useId,
  useState,
  type FormEvent,
  type ReactNode,
  useRef,
} from 'react';
import { Link, useLocation } from 'react-router';
import { useSearchState } from '@shared/operations/useSearchState';
import { useTranslation } from 'react-i18next';
import {
  Field,
  FilterBar,
  FormActions,
  Fold,
  Note,
  OutcomeNote,
  Segmented,
  StatusBadge,
  Stepper,
} from '@shared/components/ui';
import type { StatusTone } from '@shared/components/ui/StatusBadge';
import { ExpandablePanel } from '@shared/components/ui/ExpandablePanel';
import { DonationConnectorLabel } from './DonationConnectorLabel';
import { CopyValue } from '@shared/components/CopyValue';
import { MarkdownText } from '@shared/components/MarkdownText';
import { CharityPriceTable, type CharityPriceRow } from '@shared/components/CharityPriceTable';
import { Card, EmptyState, ErrorState } from '@shared/components/States';
import { formatDateTime } from '@shared/utils/datetime';
import { TimeInput } from '@shared/components/TimeInput';
import { RecurringLimitsDisclosure } from '@shared/components/RecurringLimitsDisclosure';
import { createTimeDraft, timeDraftValue, type TimeDraft } from '@shared/time';
import {
  isConflictError,
  isResponseUnknown,
  validDonationDescription,
  type CreateDonationInput,
} from './api';
import { charityControlCopy } from '@shared/components/charityControlCopy';
import { DonationThanks } from '@shared/components/DonationControlFacts';
import { CreditAmount, ExactCount } from './ExactValue';
import { maskedKey } from './format';
import { type DonationQuota } from '@shared/operations/donationQuota';
import { DonationQuotaNotice } from '@shared/components/DonationQuota';
import { KeyRateLimitTime } from '@shared/components/KeyRateLimitTime';
import { DonationResourcePicker, resolvePreselectedDonationChoice } from './DonationResourcePicker';
import { OwnerFailureReset } from './OwnerFailureReset';
import {
  FailurePolicyControl,
  FailureThresholdInput,
} from '@shared/components/FailurePolicyControl';
import { validFailureThreshold } from '@shared/operations/failurePolicy';
import {
  useCreateDonation,
  economyKeys,
  useEditDonation,
  useTerminateDonation,
  useWithdrawDonation,
} from './queries';
import type {
  CharityCapability,
  Donation,
  DonationIntakeState,
  DonationKey,
  EndpointKeyChoice,
  EndpointOriginMainstream,
} from './types';

const DRAFT_STORAGE_PREFIX = 'nonbiri:charity-donation-draft:v1';
const capabilityTones: Record<CharityCapability['state'], StatusTone> = {
  feature_disabled: 'bad',
  no_models: 'neutral',
  no_candidates: 'warn',
  available: 'ok',
};
const keyStateTones: Record<DonationKey['charityState'], StatusTone> = {
  pending: 'warn',
  disabled: 'neutral',
  suspended: 'warn',
  exhausted: 'warn',
  expired: 'bad',
  ended: 'bad',
  available: 'ok',
  rate_limited: 'warn',
};

export type DonationOverviewFilter = 'all' | 'available' | 'blocked' | 'ended';

type DonationSelectionMode =
  | { kind: 'custom' }
  | { kind: 'mainstream'; channelId: string; channelName: string }
  | { kind: 'mixed' | 'cross_channel' };

function classifyDonationSelection(choices: readonly EndpointKeyChoice[]): DonationSelectionMode {
  if (choices.length === 0) return { kind: 'custom' };
  const mainstream = choices
    .map((choice) => choice.endpoint.origin)
    .filter((origin): origin is EndpointOriginMainstream => origin.kind === 'mainstream');
  if (mainstream.length === 0) return { kind: 'custom' };
  if (mainstream.length !== choices.length) return { kind: 'mixed' };
  const first = mainstream[0];
  if (mainstream.some((origin) => origin.channelId !== first.channelId)) {
    return { kind: 'cross_channel' };
  }
  return { kind: 'mainstream', channelId: first.channelId, channelName: first.name };
}

function MutationNotice({ error, successKey }: { error: unknown; successKey?: string }) {
  const { t } = useTranslation();
  if (error) {
    if (isResponseUnknown(error)) {
      return (
        <p className="inline-notice economy-notice economy-notice--warning" role="alert">
          {t('user.charity.mutationResponseUnknown')}
        </p>
      );
    }
    if (isConflictError(error)) {
      return (
        <p className="inline-notice economy-notice economy-notice--warning" role="alert">
          {t('user.charity.mutationConflictRefreshed')}
        </p>
      );
    }
    return <ErrorState error={error} />;
  }
  return successKey ? (
    <p className="inline-notice economy-notice" role="status">
      {t(successKey)}
    </p>
  ) : null;
}

export function CharityCapabilityPanel({ capability }: { capability: CharityCapability }) {
  const { t } = useTranslation();
  const [modelQuery, setModelQuery] = useState('');
  const [modelQueryDraft, setModelQueryDraft] = useState('');
  const [pricingMode, setPricingMode] = useState('');
  const available = capability.state === 'available';
  const models = capability.models.filter(
    (model) =>
      (!pricingMode || model.pricing.mode === pricingMode) &&
      model.fullName.toLocaleLowerCase().includes(modelQuery.trim().toLocaleLowerCase()),
  );
  return (
    <Card className="economy-capability-card">
      <div className="card-title-row">
        <div>
          <h2>{t('user.charity.callCapabilityTitle')}</h2>
        </div>
        <StatusBadge tone={capabilityTones[capability.state]}>
          {t(`user.charity.capabilityState.${capability.state}`)}
        </StatusBadge>
      </div>
      <p>{t(`user.charity.capabilityBody.${capability.state}`)}</p>
      {available &&
      (capability.models.length > 1 || modelQuery || modelQueryDraft || pricingMode) ? (
        <FilterBar
          activeCount={[modelQuery, pricingMode].filter(Boolean).length}
          onSubmit={() => setModelQuery(modelQueryDraft)}
          onReset={() => {
            setModelQueryDraft('');
            setModelQuery('');
            setPricingMode('');
          }}
          search={
            <Field label={t('user.charity.searchModels')}>
              {(field) => (
                <input
                  {...field}
                  type="search"
                  placeholder={t('user.charity.modelSearchPlaceholder')}
                  value={modelQueryDraft}
                  maxLength={133}
                  onChange={(event) => setModelQueryDraft(event.target.value)}
                />
              )}
            </Field>
          }
          secondaryAlwaysVisible
          secondary={
            <Field label={t('user.charity.pricingFilter')}>
              {(field) => (
                <select
                  {...field}
                  aria-label={t('user.charity.pricingFilter')}
                  value={pricingMode}
                  onChange={(event) => setPricingMode(event.target.value)}
                >
                  <option value="">{t('user.charity.allPricing')}</option>
                  <option value="per_request">{t('user.charity.requestPrice')}</option>
                  <option value="per_token">{t('user.charity.tokenPricing')}</option>
                  <option value="per_search_unit">
                    {t('common.modalityPricing.perSearchUnit')}
                  </option>
                </select>
              )}
            </Field>
          }
        />
      ) : null}
      {available && models.length === 0 ? <p>{t('common.noResultsBody')}</p> : null}
      {available ? (
        <ul className="economy-model-list" aria-label={t('user.charity.availableModels')}>
          {models.map((model) => {
            const rows: CharityPriceRow[] = contextRows(model.pricing, t);
            return (
              <li key={model.id}>
                <div className="economy-model-heading">
                  <CopyValue value={model.fullName} label={t('user.charity.modelName')} />
                  <ModelTypesSummary value={model.modelTypes} />
                </div>
                <CharityPriceTable
                  {...contextPriceProps(model.pricing, t)}
                  mode={model.pricing.mode}
                  rows={rows}
                  serverNow={capability.serverNow}
                  effectiveDiscount={model.effectiveDiscount}
                  recurringDiscount={model.recurringDiscount}
                  discount={{
                    enabled: model.discount.enabled,
                    percent: model.discount.percent,
                    ...(model.discount.startAt !== null ? { startAt: model.discount.startAt } : {}),
                    ...(model.discount.endAt !== null ? { endAt: model.discount.endAt } : {}),
                  }}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
    </Card>
  );
}

export function DonationIntakePanel({ state }: { state: DonationIntakeState }) {
  const { t } = useTranslation();
  return (
    <Note title={t(`user.charity.intakeState.${state}`)}>
      {t(`user.charity.intakeBody.${state}`)}
    </Note>
  );
}

function draftStorageKey(namespace: string): string {
  return `${DRAFT_STORAGE_PREFIX}:${namespace}`;
}

function parseDraft(namespace: string): string {
  try {
    const raw = sessionStorage.getItem(draftStorageKey(namespace));
    if (!raw) return '';
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    const description = (parsed as Record<string, unknown>).description;
    return typeof description === 'string' && validDonationDescription(description)
      ? description
      : '';
  } catch {
    return '';
  }
}

function storeDraft(namespace: string, description: string): void {
  try {
    const key = draftStorageKey(namespace);
    if (description) sessionStorage.setItem(key, JSON.stringify({ description }));
    else sessionStorage.removeItem(key);
  } catch {
    // Draft persistence is an optional convenience; the form remains usable.
  }
}

export function DonationComposer({
  draftNamespace,
  notice,
  enabled = true,
}: {
  draftNamespace: string;
  notice?: string;
  enabled?: boolean;
}) {
  const { t } = useTranslation();
  const donationNotice = notice?.trim() ? notice : t('user.charity.donationNoticeDefault');
  const formID = useId();
  const protocolOptions = useEndpointCreateOptions(draftNamespace, enabled);
  const sharedServices = (choice: EndpointKeyChoice) =>
    protocolOptions.data?.native_service_options?.find(
      (row) => row.connector_type === choice.endpoint.connectorType,
    )?.native_services ?? [];
  const mutation = useCreateDonation();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchState();
  const [description, setDescription] = useState(() => parseDraft(draftNamespace));
  const [publicThanks, setPublicThanks] = useState<'' | 'yes' | 'no'>('');
  const [pickerOpen, setPickerOpen] = useState(() =>
    Boolean(new URLSearchParams(location.search).get('endpoint_id')),
  );
  const controlCopy = charityControlCopy(useTranslation().i18n.language);
  const [selectedChoices, setSelectedChoices] = useState<readonly EndpointKeyChoice[]>([]);
  const [preselectAttempt, setPreselectAttempt] = useState(0);
  const [preselectError, setPreselectError] = useState<unknown>();
  const preselectEndpointId = searchParams.get('preselect_endpoint_id') ?? '';
  const preselectKeyId = searchParams.get('preselect_key_id') ?? '';
  const preselecting = Boolean(preselectEndpointId && preselectKeyId);
  const finishPreselection = useCallback(
    (pickManually: boolean) => {
      setPreselectError(undefined);
      setSearchParams(
        (next) => {
          next.delete('preselect_endpoint_id');
          next.delete('preselect_key_id');
          if (pickManually) next.set('endpoint_id', preselectEndpointId);
          return next;
        },
        { replace: true },
      );
      if (pickManually) setPickerOpen(true);
    },
    [preselectEndpointId, setSearchParams],
  );

  useEffect(() => {
    if (!enabled || !preselectEndpointId || !preselectKeyId) return;
    const controller = new AbortController();
    void resolvePreselectedDonationChoice(preselectEndpointId, preselectKeyId, controller.signal)
      .then((choice) => {
        if (controller.signal.aborted) return;
        finishPreselection(!choice);
        if (choice) {
          setSelectedChoices((previous) =>
            previous.some((item) => item.key.id === choice.key.id)
              ? previous
              : [...previous, choice],
          );
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setPreselectError(error);
      });
    return () => controller.abort();
  }, [
    draftNamespace,
    enabled,
    preselectEndpointId,
    preselectKeyId,
    finishPreselection,
    preselectAttempt,
  ]);
  const [expiryByKey, setExpiryByKey] = useState<Record<string, TimeDraft>>({});
  const [thresholdByKey, setThresholdByKey] = useState<Record<string, string>>({});
  const [bulkExpiry, setBulkExpiry] = useState(createTimeDraft);
  const [bulkThreshold, setBulkThreshold] = useState('10');
  const manualExpiry = useRef(new Set<string>());
  const manualThreshold = useRef(new Set<string>());
  const [authorized, setAuthorized] = useState(false);
  const [validation, setValidation] = useState('');
  const [receipt, setReceipt] = useState<Donation>();
  const selectionMode = classifyDonationSelection(selectedChoices);
  const locked =
    !enabled ||
    mutation.isPending ||
    mutation.outcome === 'unknown' ||
    mutation.outcome === 'refresh-failed';
  const missingOptions = selectedChoices.some((choice) => !sharedServices(choice).length);
  const waitingForKeys = preselecting || missingOptions;
  const invalidSelection =
    waitingForKeys ||
    selectedChoices.length === 0 ||
    selectedChoices.length > 100 ||
    selectedChoices.some(
      (choice) =>
        choice.eligibility !== 'eligible' ||
        choice.snapshotStale ||
        !choice.key.credentialId ||
        !choice.key.credentialVersion ||
        !choice.key.grantRevision,
    ) ||
    new Set(selectedChoices.map((choice) => choice.key.id)).size !== selectedChoices.length;
  const keyExpiry = (id: string) => (expiryByKey[id] ? timeDraftValue(expiryByKey[id]) : null);
  const unresolvedExpiry = selectedChoices.find((choice) => keyExpiry(choice.key.id) === undefined);
  const expiryLabel = (id: string) => {
    const expiry = keyExpiry(id);
    return expiry === undefined
      ? t('user.charity.expiryInvalid')
      : expiry === null
        ? t('user.charity.never')
        : formatDateTime(expiry);
  };
  const invalid = (message: string, control: string, selector?: string) => {
    setValidation(message);
    const container = document.getElementById(formID + '-' + control);
    const focused = selector ? container?.querySelector<HTMLElement>(selector) : container;
    const details = focused?.closest('details');
    if (details) details.open = true;
    focused?.focus();
  };

  useEffect(() => {
    storeDraft(draftNamespace, description);
  }, [description, draftNamespace]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locked || waitingForKeys) return;
    setValidation('');
    setReceipt(undefined);
    mutation.reset();
    if (invalidSelection) return invalid(t('user.charity.chooseExistingKeys'), 'pick');
    if (selectionMode.kind === 'mixed' || selectionMode.kind === 'cross_channel')
      return invalid(t('user.charity.splitDonationSources'), 'pick');
    for (const choice of selectedChoices) {
      if (keyExpiry(choice.key.id) === undefined)
        return invalid(
          t('user.charity.expiryInvalid') +
            ' · ' +
            (choice.key.note || maskedKey(choice.key.displayHead, choice.key.displayTail)),
          'options-' + choice.key.id,
          'input[type="datetime-local"]',
        );
      if (!validFailureThreshold(thresholdByKey[choice.key.id] ?? '10'))
        return invalid(
          t('common.failurePolicy.invalid'),
          'options-' + choice.key.id,
          '.failure-policy-input input',
        );
    }
    if (!validDonationDescription(description))
      return invalid(t('user.charity.descriptionInvalid'), 'description', 'textarea');
    if (publicThanks === '')
      return invalid(controlCopy.thanks, 'thanks-options', 'input[type="radio"]');
    if (!authorized) return invalid(t('user.charity.authorizationRequired'), 'legal', 'input');
    const keys = selectedChoices.map((choice) => {
      const failureDisableThreshold = thresholdByKey[choice.key.id] ?? '10';
      const expiresAt = expiryByKey[choice.key.id]
        ? timeDraftValue(expiryByKey[choice.key.id])
        : null;
      return expiresAt === undefined
        ? undefined
        : {
            endpointKeyId: choice.key.id,
            nativeServices: sharedServices(choice),
            credentialId: choice.key.credentialId,
            credentialVersion: choice.key.credentialVersion,
            grantRevision: choice.key.grantRevision,
            expiresAt,
            failureDisableThreshold,
          };
    });
    if (keys.some((key) => key === undefined)) {
      setValidation(t('user.charity.expiryInvalid'));
      return;
    }
    const input: CreateDonationInput = {
      discordPublicThanks: publicThanks === 'yes',
      description,
      keys: keys as CreateDonationInput['keys'],
      ownershipAuthorized: true,
    };
    await send(input);
  };
  const send = async (input: CreateDonationInput) => {
    try {
      const result = await mutation.mutateAsync(input);
      setDescription('');
      setSelectedChoices([]);
      manualExpiry.current.clear();
      manualThreshold.current.clear();
      setExpiryByKey({});
      setThresholdByKey({});
      setAuthorized(false);
      setPublicThanks('');
      storeDraft(draftNamespace, '');
      setReceipt(result);
    } catch (error) {
      if (isConflictError(error)) setValidation(t('user.charity.reselectAfterConflict'));
    }
  };

  return (
    <Card className="economy-donation-composer">
      <div className="card-title-row">
        <h2>{t('user.charity.submitDonation')}</h2>
        <StatusBadge tone="ok">{t('user.charity.intakeState.open')}</StatusBadge>
      </div>
      <div className="economy-donation-form">
        <Stepper
          label={t('user.charity.submitDonation')}
          doneLabel={t('common.enabled')}
          steps={[
            {
              id: 'keys',
              title: <span id={formID + '-keys'}>{t('user.charity.presentation.chooseKeys')}</span>,
              description: t('user.charity.presentation.chooseKeysHelp'),
              state: !invalidSelection ? 'done' : 'current',
              children: (
                <div className="nb-stack nb-stack--sm">
                  <p className="muted">{t('user.charity.presentation.modelSetupHelp')}</p>
                  <div>
                    <button
                      type="button"
                      className={
                        !invalidSelection ? 'nb-btn nb-btn--secondary' : 'nb-btn nb-btn--primary'
                      }
                      disabled={locked}
                      id={formID + '-pick'}
                      onClick={() =>
                        preselecting ? finishPreselection(true) : setPickerOpen(true)
                      }
                    >
                      {t('user.charity.presentation.openPicker')}
                    </button>
                  </div>
                  {preselecting &&
                    (preselectError ? (
                      <ErrorState
                        error={preselectError}
                        onRetry={() => {
                          setPreselectError(undefined);
                          setPreselectAttempt((attempt) => attempt + 1);
                        }}
                      />
                    ) : (
                      <p role="status">{t('user.charity.loadingKey')}</p>
                    ))}
                  {missingOptions &&
                    (protocolOptions.isPending || protocolOptions.isFetching ? (
                      <p role="status">{t('user.charity.loadingServices')}</p>
                    ) : (
                      <Note
                        tone="warn"
                        action={
                          <button
                            type="button"
                            className="nb-btn nb-btn--secondary"
                            onClick={() => void protocolOptions.refetch()}
                          >
                            {t('common.retry')}
                          </button>
                        }
                      >
                        {t('user.charity.serviceOptionsUnavailable')}
                      </Note>
                    ))}
                  {selectedChoices.length > 0 ? (
                    <p className="inline-notice" role="status">
                      {selectionMode.kind === 'mainstream'
                        ? t('user.charity.selectedMainstreamChannel', {
                            name: selectionMode.channelName,
                          })
                        : selectionMode.kind === 'custom'
                          ? t('user.charity.selectedCustomSources')
                          : t('user.charity.splitDonationSources')}
                    </p>
                  ) : null}
                </div>
              ),
            },
            {
              id: 'scope',
              title: t('user.charity.donationDescription'),
              state: validDonationDescription(description)
                ? 'done'
                : !invalidSelection
                  ? 'current'
                  : 'todo',
              children: (
                <div id={formID + '-description'}>
                  <Field
                    label={<span className="sr-only">{t('user.charity.donationDescription')}</span>}
                    size="long"
                  >
                    {(field) => (
                      <>
                        <textarea
                          {...field}
                          form={formID}
                          aria-label={t('user.charity.donationDescription')}
                          value={description}
                          disabled={locked}
                          onChange={(event) => setDescription(event.target.value)}
                          required
                          aria-invalid={
                            validation === t('user.charity.descriptionInvalid') &&
                            !validDonationDescription(description)
                          }
                          aria-describedby={
                            validation === t('user.charity.descriptionInvalid') &&
                            !validDonationDescription(description)
                              ? formID + '-description-error'
                              : formID + '-description-help'
                          }
                        />
                        <small id={formID + '-description-help'}>
                          {t('user.charity.presentation.descriptionHelp')}
                        </small>
                        {validation === t('user.charity.descriptionInvalid') &&
                        !validDonationDescription(description) ? (
                          <p
                            id={formID + '-description-error'}
                            className="field-error"
                            role="alert"
                          >
                            {validation}
                          </p>
                        ) : null}
                      </>
                    )}
                  </Field>
                </div>
              ),
            },
            {
              id: 'confirm',
              title: <span id={formID + '-thanks'}>{controlCopy.thanks}</span>,
              state:
                publicThanks !== '' && authorized
                  ? 'done'
                  : !invalidSelection && validDonationDescription(description)
                    ? 'current'
                    : 'todo',
              children: (
                <div className="nb-stack nb-stack--sm" id={formID + '-thanks-options'}>
                  <Segmented
                    label={controlCopy.thanks}
                    value={publicThanks}
                    onChange={setPublicThanks}
                    disabled={locked}
                    options={[
                      { value: 'yes', label: controlCopy.yes },
                      { value: 'no', label: controlCopy.no },
                    ]}
                  />
                  <small>{controlCopy.thanksHint}</small>
                </div>
              ),
            },
          ]}
        />
        {selectedChoices.length > 1 && (
          <Fold title={t('common.governance.batchKeyOptions')}>
            <p>{t('common.governance.applyUntouched', { count: selectedChoices.length })}</p>
            <Field label={t('user.charity.keyExpiry')}>
              {(props) => (
                <TimeInput
                  {...props}
                  station="user"
                  draft={bulkExpiry}
                  disabled={locked}
                  onChange={setBulkExpiry}
                />
              )}
            </Field>
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={locked || timeDraftValue(bulkExpiry) === undefined}
              onClick={() =>
                setExpiryByKey((current) => ({
                  ...current,
                  ...Object.fromEntries(
                    selectedChoices
                      .filter(({ key }) => !manualExpiry.current.has(key.id))
                      .map(({ key }) => [key.id, bulkExpiry]),
                  ),
                }))
              }
            >
              {t('common.governance.applyExpiry')}
            </button>
            <FailureThresholdInput
              value={bulkThreshold}
              onChange={setBulkThreshold}
              disabled={locked}
            />
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={locked || !validFailureThreshold(bulkThreshold)}
              onClick={() =>
                setThresholdByKey((current) => ({
                  ...current,
                  ...Object.fromEntries(
                    selectedChoices
                      .filter(({ key }) => !manualThreshold.current.has(key.id))
                      .map(({ key }) => [key.id, bulkThreshold]),
                  ),
                }))
              }
            >
              {t('common.governance.applyThreshold')}
            </button>
          </Fold>
        )}
        {selectedChoices.length > 0 ? (
          <ul className="donation-review-keys">
            {selectedChoices.map((choice) => (
              <li
                className="donation-review-key"
                key={choice.key.id}
                id={formID + '-options-' + choice.key.id}
              >
                <span className="nb-stack nb-stack--sm">
                  <span>
                    {choice.endpoint.note || choice.endpoint.baseUrl} ·{' '}
                    {choice.key.note || maskedKey(choice.key.displayHead, choice.key.displayTail)}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={locked}
                  aria-label={t('user.charity.presentation.removeKey', {
                    name:
                      choice.key.note || maskedKey(choice.key.displayHead, choice.key.displayTail),
                  })}
                  onClick={() =>
                    setSelectedChoices((current) =>
                      current.filter((item) => item.key.id !== choice.key.id),
                    )
                  }
                >
                  ×
                </button>
                <Fold
                  title={t('user.workflows.donationOptions')}
                  summary={t('user.charity.keySettingsSummary', {
                    expiry: expiryLabel(choice.key.id),
                    count: thresholdByKey[choice.key.id] ?? '10',
                  })}
                >
                  <DonationShareFields choice={choice} />
                  <Field label={t('user.charity.keyExpiry')} help={t('user.charity.expiryHint')}>
                    {(props) => (
                      <TimeInput
                        {...props}
                        station="user"
                        disabled={locked}
                        draft={expiryByKey[choice.key.id] ?? createTimeDraft()}
                        onChangeCapture={() => manualExpiry.current.add(choice.key.id)}
                        onChange={(update) => {
                          setExpiryByKey((current) => ({
                            ...current,
                            [choice.key.id]: update(current[choice.key.id] ?? createTimeDraft()),
                          }));
                        }}
                        onClick={(event) => event.stopPropagation()}
                        aria-label={t('user.charity.keyExpiryFor', {
                          key: maskedKey(choice.key.displayHead, choice.key.displayTail),
                        })}
                      />
                    )}
                  </Field>
                  <FailureThresholdInput
                    value={thresholdByKey[choice.key.id] ?? '10'}
                    disabled={locked}
                    onChange={(value) => {
                      manualThreshold.current.add(choice.key.id);
                      setThresholdByKey((current) => ({
                        ...current,
                        [choice.key.id]: value,
                      }));
                    }}
                  />
                </Fold>
              </li>
            ))}
          </ul>
        ) : null}
        <ExpandablePanel
          open={pickerOpen}
          dismissOnEscape
          onClose={() => setPickerOpen(false)}
          title={t('user.charity.presentation.chooseKeys')}
          closeLabel={t('common.close')}
          busy={mutation.isPending}
          footer={
            <button
              type="button"
              className="nb-btn nb-btn--primary"
              onClick={() => setPickerOpen(false)}
            >
              {t('user.charity.presentation.selectionDone')}
            </button>
          }
        >
          <p className="muted">{t('common.smartBackoff.automaticHelp')}</p>
          <DonationResourcePicker
            accountId={draftNamespace}
            selected={selectedChoices}
            onChange={(choices) => {
              setSelectedChoices(choices);
            }}
            disabled={locked}
            enabled={enabled}
          />
        </ExpandablePanel>
        <form id={formID} onSubmit={submit} noValidate />
        <Fold plain title={t('user.charity.disclosureTitle')}>
          <section className="economy-donation-notice">
            <h3>{t('user.charity.donationNoticeTitle')}</h3>
            <MarkdownText>{donationNotice}</MarkdownText>
          </section>
          <ul>
            <li>{t('user.charity.disclosureMasked')}</li>
            <li>{t('user.charity.disclosureThirdParty')}</li>
            <li>{t('user.charity.disclosureCost')}</li>
            <li>{t('user.charity.disclosureManagement')}</li>
            <li>{t('user.charity.disclosureLimitCounts')}</li>
            <li>{t('user.charity.disclosureResponsibility')}</li>
            <li>{t('user.charity.disclosureDeletion')}</li>
          </ul>
        </Fold>
        <Note>{t('user.charity.sharedKeyLimitsNotice')}</Note>
        <div id={formID + '-legal'}>
          <Field label={t('user.charity.ownershipAuthorization')} span>
            {(field) => (
              <input
                {...field}
                type="checkbox"
                checked={authorized}
                form={formID}
                disabled={locked}
                onChange={(event) => setAuthorized(event.target.checked)}
              />
            )}
          </Field>
        </div>
        {validation && validation !== t('user.charity.descriptionInvalid') ? (
          <p className="field-error" role="alert">
            {validation}
          </p>
        ) : null}
        <MutationNotice
          error={mutation.error}
          successKey={receipt?.status === 'pending' ? 'user.charity.submitted' : undefined}
        />
        {receipt ? (
          <div className="nb-actions" role="status">
            <DonationStatusBadge status={receipt.status} summary={receipt.useSummary} />
            <Link to={'/charity/donations/' + receipt.id}>
              {t('user.charity.donationNumber', { id: receipt.id })}
            </Link>
          </div>
        ) : null}
        {mutation.outcome === 'unknown' && mutation.variables ? (
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={!enabled || mutation.isPending}
            onClick={() => void send(mutation.variables!)}
          >
            {t('user.workflows.confirmDonation')}
          </button>
        ) : null}
        {mutation.outcome === 'refresh-failed' ? (
          <OutcomeNote
            outcome={{ kind: 'savedRefreshFailed', recheck: () => void mutation.refresh() }}
          />
        ) : mutation.refreshError ? (
          <ErrorState error={mutation.refreshError} onRetry={() => void mutation.check()} />
        ) : null}
        <FormActions
          note={t('user.charity.presentation.selectedCount', { count: selectedChoices.length })}
        >
          {unresolvedExpiry && (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              onClick={() =>
                invalid(
                  t('user.charity.expiryInvalid'),
                  'options-' + unresolvedExpiry.key.id,
                  'input[type="datetime-local"]',
                )
              }
            >
              {t('common.governance.checkExpiry')}
            </button>
          )}
          <button
            className="nb-btn nb-btn--primary"
            type="submit"
            form={formID}
            disabled={locked || waitingForKeys || !!unresolvedExpiry}
          >
            {mutation.isPending ? t('common.working') : t('user.charity.submit')}
          </button>
        </FormActions>
      </div>
    </Card>
  );
}

function ownerDonationQuotas({ limits, usage }: DonationKey): DonationQuota[] {
  return [
    { metric: 'price', limit: limits.price, used: usage.priceUsed, inflight: usage.priceInflight },
    { metric: 'calls', limit: limits.calls, used: usage.callsUsed, inflight: usage.callsInflight },
    {
      metric: 'tokens',
      limit: limits.tokens,
      used: usage.tokensUsed,
      inflight: usage.tokensInflight,
    },
    {
      metric: 'input_tokens',
      limit: limits.inputTokens ?? null,
      used: usage.inputTokensUsed ?? '0',
      inflight: usage.inputTokensInflight ?? '0',
    },
    {
      metric: 'output_tokens',
      limit: limits.outputTokens ?? null,
      used: usage.outputTokensUsed ?? '0',
      inflight: usage.outputTokensInflight ?? '0',
    },
  ];
}

function LimitValue({ metric, limit, used, inflight }: DonationQuota) {
  const { t } = useTranslation();
  const value = (input: string) => {
    if (metric === 'price') return <CreditAmount value={input} />;
    const unit =
      metric === 'calls'
        ? undefined
        : t(input === '1' ? 'user.charity.oneTokenUnit' : 'user.charity.tokensUnit');
    return <ExactCount value={input} unit={unit} />;
  };
  return (
    <div className="economy-limit-values">
      <span>
        {t('user.charity.limit')}: {limit === null ? t('user.charity.unlimited') : value(limit)}
      </span>
      <span>
        {t('user.charity.used')}: {value(used)}
      </span>
      <span>
        {t('user.charity.inflight')}: {value(inflight)}
      </span>
    </div>
  );
}

export function DonationKeyPanel({
  donationKey,
  accountID,
  donationId,
  donationStatus,
  donationRevision,
  keyPage,
  useBatch,
  compact = false,
  showDonationLink = true,
  returnTo,
  ruleSummary,
}: {
  donationKey: DonationKey & Pick<OwnerDonationKeySummary, 'serviceLimits'>;
  accountID?: string;
  donationId?: string;
  donationStatus?: Donation['status'];
  donationRevision?: string;
  keyPage?: QueryKey;
  useBatch?: readonly string[] | undefined;
  compact?: boolean;
  showDonationLink?: boolean;
  returnTo?: string;
  ruleSummary?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const controlCopy = charityControlCopy(i18n.language);
  const location = useLocation();
  const donationPath = donationId ? `/charity/donations/${donationId}` : '/charity';
  const serviceReturn = {
    returnTo,
    donationReturnTo:
      donationId && location.pathname === donationPath
        ? donationPath + location.search
        : donationPath,
  };
  const quotas = ownerDonationQuotas(donationKey);
  const ended = keySharingEnded(donationKey.charityState, donationKey.endedReason, donationStatus);
  const reason = keyEndReasonLabel(donationKey.charityState, donationKey.endedReason);
  const headings = {
    price: t('user.charity.priceQuota'),
    calls: t('user.charity.callQuota'),
    tokens: t('user.charity.tokenQuota'),
    input_tokens: controlCopy.inputTokens,
    output_tokens: controlCopy.outputTokens,
  };
  const client = useQueryClient();
  const refreshPolicy = async () => {
    if (!accountID || !donationId) return;
    await client.invalidateQueries({ queryKey: economyKeys.owner(accountID) });
    const detail = client.getQueryState<Donation>(economyKeys.donation(accountID, donationId));
    if (!detail?.data || detail.error || detail.isInvalidated || detail.fetchStatus !== 'idle')
      return;
    if (!keyPage)
      return detail.data.keys.some((item) => item.id === donationKey.id)
        ? detail.data.revision
        : undefined;
    const page = client.getQueryState<OwnerDonationPage<OwnerDonationKeySummary>>(keyPage);
    if (!page?.data || page.error || page.isInvalidated || page.fetchStatus !== 'idle') return;
    const current = page.data.data.find((item) => item.id === donationKey.id);
    return current?.donationRevision === detail.data.revision
      ? current.donationRevision
      : undefined;
  };
  return (
    <article className="economy-donation-key">
      <div className="item-header">
        <div>
          {donationId && showDonationLink ? (
            <Link
              className="eyebrow"
              to={`/charity/donations/${donationId}`}
              state={returnTo ? { returnTo } : undefined}
            >
              {t('user.charity.donationNumber', { id: donationId })}
            </Link>
          ) : null}
          <h4 className="mono">{maskedKey(donationKey.displayHead, donationKey.displayTail)}</h4>
          <p className="item-meta">
            {donationKey.source.kind === 'mainstream'
              ? donationKey.source.name
              : t('user.charity.customSource')}{' '}
            · {donationKey.source.baseUrl} ·{' '}
            <DonationConnectorLabel value={donationKey.source.connectorType} />
          </p>
        </div>
        <div className="economy-status-stack">
          <StatusBadge tone={donationKey.physicalEnabled ? 'neutral' : 'bad'}>
            {donationKey.physicalEnabled
              ? t('user.charity.physicalEnabled')
              : t('user.charity.physicalDisabled')}
          </StatusBadge>
          <StatusBadge tone={keyStateTones[donationKey.charityState]}>
            {t(`user.charity.keyState.${donationKey.charityState}`)}
          </StatusBadge>
          {donationKey.streak.failureDisabled &&
          !['ended', 'expired', 'pending'].includes(donationKey.charityState) ? (
            <StatusBadge tone="bad">{t('user.charity.keyState.failure_disabled')}</StatusBadge>
          ) : null}
        </div>
      </div>
      <DonationQuotaNotice state={donationKey.charityState} rows={quotas} />
      {donationKey.serviceLimits ? (
        <div className="nb-stack" role="group" aria-label={t('user.charity.serviceLimits')}>
          <strong>{t('user.charity.serviceLimits')}</strong>
          <KeyLimitSummary
            concurrency={donationKey.serviceLimits.maxConcurrency}
            rpm={donationKey.serviceLimits.maxRPM}
            queue={donationKey.serviceLimits}
          />
        </div>
      ) : null}
      {accountID &&
      donationId &&
      donationRevision &&
      donationKey.endpointId !== undefined &&
      (donationStatus === 'pending' || donationStatus === 'approved') &&
      !ended ? (
        <Fold plain lazy title={t('common.connections.addServices')}>
          <OwnerUseAddition
            useBatch={useBatch}
            accountId={accountID}
            donationId={donationId}
            donationRevision={donationRevision}
            donationKey={donationKey}
          />
        </Fold>
      ) : null}
      {accountID && donationKey.endpointId && donationKey.endpointKeyId ? (
        <div className="nb-actions">
          <Link
            className="nb-btn nb-btn--secondary"
            to={`/endpoints/${encodeURIComponent(donationKey.endpointId)}?focus_key_id=${encodeURIComponent(donationKey.endpointKeyId)}&edit_key=1`}
            state={serviceReturn}
          >
            {t('user.charity.editSharedKeyLimits')}
          </Link>
          <Link
            className="nb-btn nb-btn--ghost"
            to={`/endpoints/${encodeURIComponent(donationKey.endpointId)}?focus_key_id=${encodeURIComponent(donationKey.endpointKeyId)}`}
            state={serviceReturn}
          >
            {t('user.charity.manageKeyInService')}
          </Link>
        </div>
      ) : null}
      <KeyRateLimitTime
        until={donationKey.rateLimitedUntil}
        smartBackoff={donationKey.smartBackoff}
      />
      <ServiceHealth statuses={donationKey.serviceStatuses} />
      {accountID && donationId && !ended ? (
        <DonationUsesPanel
          useBatch={useBatch}
          role="owner"
          accountId={accountID}
          donationId={donationId}
          donationKeyId={donationKey.id}
        />
      ) : null}
      <dl className="detail-grid economy-key-status-details">
        <div className="detail-row">
          <dt>{t('user.charity.effectiveExpiry')}</dt>
          <dd>
            {donationKey.expiresAt === null
              ? t('user.charity.never')
              : formatDateTime(donationKey.expiresAt)}
          </dd>
        </div>
      </dl>
      <Fold
        plain
        className="economy-key-details"
        defaultOpen={!compact}
        title={t('user.charity.quotaDetails')}
      >
        <div className="economy-limit-grid">
          {quotas.map((row) => (
            <section key={row.metric}>
              <h5>{headings[row.metric]}</h5>
              <LimitValue {...row} />
            </section>
          ))}
        </div>
        <dl className="detail-grid economy-key-metadata">
          {donationKey.inputTokenReserve != null && donationKey.outputTokenReserve != null ? (
            <>
              <div className="detail-row">
                <dt>{controlCopy.inputReserve}</dt>
                <dd>
                  <ExactCount value={donationKey.inputTokenReserve} />
                </dd>
              </div>
              <div className="detail-row">
                <dt>{controlCopy.outputReserve}</dt>
                <dd>
                  <ExactCount value={donationKey.outputTokenReserve} />
                </dd>
              </div>
            </>
          ) : null}
          {donationKey.breakdownStartedAt ? (
            <div className="detail-row">
              <dt>{controlCopy.breakdown}</dt>
              <dd>{formatDateTime(donationKey.breakdownStartedAt)}</dd>
            </div>
          ) : null}
          <div className="detail-row">
            <dt>{controlCopy.unattributed}</dt>
            <dd>
              <ExactCount value={donationKey.usage.unattributedTotalTokens ?? '0'} />
            </dd>
          </div>
          <div className="detail-row">
            <dt>{t('user.charity.tokenReserve')}</dt>
            <dd>
              <ExactCount
                value={String(donationKey.tokenReserve)}
                unit={t(
                  donationKey.tokenReserve === 1
                    ? 'user.charity.tokenPerRequest'
                    : 'user.charity.tokensPerRequest',
                )}
              />
            </dd>
          </div>
          {donationKey.streak.count !== '0' || donationKey.streak.failureDisabled ? (
            <div className="detail-row">
              <dt>{t('common.resourceHealth.keyFailures', { count: donationKey.streak.count })}</dt>
              <dd>
                {donationKey.streak.failureDisabled
                  ? t('common.resourceHealth.states.failure_disabled')
                  : t('common.resourceHealth.failureNotPaused')}
              </dd>
            </div>
          ) : null}
          {reason ? (
            <div className="detail-row">
              <dt>{t('user.charity.endedReason')}</dt>
              <dd>{t(reason)}</dd>
            </div>
          ) : null}
        </dl>
      </Fold>
      {ruleSummary}
      {accountID && donationId && donationRevision ? (
        <FailurePolicyControl
          key={`policy:${accountID}:${donationId}:${donationKey.id}`}
          role="owner"
          donationID={donationId}
          keyID={donationKey.id}
          revision={donationRevision}
          threshold={donationKey.failureDisableThreshold}
          ended={ended}
          refresh={refreshPolicy}
        />
      ) : null}
      {accountID && donationId && donationRevision ? (
        <OwnerFailureReset
          key={`failure-reset:${accountID}:${donationId}:${donationKey.id}`}
          donationID={donationId}
          keyID={donationKey.id}
          revision={donationRevision}
          ended={ended}
          disabled={
            (!donationKey.streak.failureDisabled &&
              Number(donationKey.streak.count) === 0 &&
              !donationKey.serviceStatuses?.some(
                (service) => service.failure_disabled || Number(service.failure_streak) > 0,
              )) ||
            ended ||
            donationKey.charityState === 'pending' ||
            (donationStatus !== undefined && donationStatus !== 'approved')
          }
        />
      ) : null}
      {accountID && donationId ? (
        <RecurringLimitsDisclosure
          key={`recurring:${accountID}:${donationId}:${donationKey.id}`}
          role="owner"
          accountId={accountID}
          donationId={donationId}
          keyId={donationKey.id}
        />
      ) : null}
    </article>
  );
}

export function DonationCard({
  donation,
  readAt,
  accountID,
  showDetailLink = true,
  visibleKeys,
  keysContent,
  disabled = false,
}: {
  donation: Donation;
  readAt?: number;
  accountID?: string;
  showDetailLink?: boolean;
  visibleKeys?: readonly DonationKey[];
  keysContent?: ReactNode;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const edit = useEditDonation();
  const withdraw = useWithdrawDonation();
  const terminate = useTerminateDonation();
  const [editing, setEditing] = useState(false);
  const [confirmation, setConfirmation] = useState<DonationDecision | null>(null);
  const operations = { edit, withdraw, terminate };
  type Operation = keyof typeof operations;
  const [result, setResult] = useState<{
    operation: Operation;
    baseline: number;
    revision: string;
    readAt?: number;
    receipt?: Donation;
    error?: unknown;
  } | null>(null);
  const last = result && operations[result.operation];
  const current = Boolean(
    result &&
    last &&
    (last.reconcileGeneration > result.baseline ||
      (!disabled && (result.revision !== donation.revision || result.readAt !== readAt))),
  );
  const unresolved = (operation: Operation) => {
    const op = operations[operation];
    return (
      op.outcome === 'unknown' &&
      op.variables?.id === donation.id &&
      op.variables.expectedRevision === donation.revision
    );
  };
  const interrupted =
    result &&
    (isConflictError(result.error) ||
      isResponseUnknown(result.error) ||
      last?.outcome === 'unknown' ||
      last?.outcome === 'conflict');
  const needsRetry = result && current && unresolved(result.operation);
  const readFailed = Boolean(!current && last?.reconcileError);
  const pending = Object.values(operations).some((op) => op.isPending || op.isReconciling);
  const busy = pending || disabled || readFailed;
  const receipt = result?.receipt;
  // Only the returned description and status can be shown while the detail is stale.
  const shown =
    receipt?.id === donation.id && BigInt(receipt.revision) > BigInt(donation.revision)
      ? receipt
      : donation;
  const successKey = receipt
    ? result.operation === 'edit'
      ? shown.description !== receipt.description && receipt.id === donation.id
        ? 'user.charity.descriptionChanged'
        : 'user.charity.descriptionSaved'
      : result.operation === 'withdraw'
        ? 'user.charity.withdrawn'
        : 'user.charity.terminated'
    : undefined;
  const feedback = (
    <>
      {readFailed && receipt ? (
        <Note tone="warn">{t('user.charity.readAgain')}</Note>
      ) : needsRetry ? (
        result.operation !== 'edit' ? (
          <Note tone="warn">{t('user.charity.retryDecisionHelp')}</Note>
        ) : null
      ) : (
        <MutationNotice
          error={interrupted && current ? null : result?.error}
          successKey={interrupted && current ? 'user.charity.mutationReconciled' : successKey}
        />
      )}
      {readFailed && last && !disabled ? (
        <ErrorState error={last.reconcileError} onRetry={() => void last.retryReconcile()} />
      ) : null}
    </>
  );
  const perform = async (operation: Operation, request: () => Promise<Donation>) => {
    if (busy) return;
    const before = {
      operation,
      baseline: operations[operation].reconcileGeneration,
      revision: donation.revision,
      readAt,
    };
    setResult(null);
    try {
      if (unresolved(operation) && !(await operations[operation].checkForRetry())) {
        setResult({ ...before, error: operations[operation].error });
        return;
      }
      const saved = await request();
      setResult({ ...before, receipt: saved });
      setEditing(false);
    } catch (error) {
      setResult({ ...before, error });
    } finally {
      setConfirmation(null);
    }
  };
  const save = (description: string) => {
    if (!editing || donation.status !== 'pending') return;
    void perform('edit', () =>
      edit.mutateAsync({ id: donation.id, description, expectedRevision: donation.revision }),
    );
  };
  const ask = (operation: DonationDecision['operation']) => {
    const { id, revision, description } = donation;
    setConfirmation({ operation, id, revision, description });
  };
  const decisionChanged = Boolean(
    confirmation &&
    (confirmation.id !== donation.id ||
      confirmation.revision !== donation.revision ||
      confirmation.description !== donation.description ||
      donation.status !== (confirmation.operation === 'withdraw' ? 'pending' : 'approved')),
  );
  const confirm = () => {
    if (!confirmation || decisionChanged) return;
    const { id, revision, operation } = confirmation;
    void perform(operation, () =>
      operations[operation].mutateAsync({ id, expectedRevision: revision }),
    );
  };

  const review = donation.reviewResult;
  const reviewDecision = review
    ? t(
        review.decision === 'approve'
          ? 'user.charity.status.approved'
          : 'user.charity.status.rejected',
      )
    : null;

  return (
    <Card className="economy-donation-card">
      <div className="item-header">
        <div>
          <h3>{t('user.charity.donationNumber', { id: donation.id })}</h3>
          <p className="item-meta">{formatDateTime(donation.createdAt)}</p>
        </div>
        <DonationStatusBadge
          status={shown.status}
          summary={shown.useSummary}
          endReasons={shown.keys.map((key) => key.endedReason)}
        />
      </div>

      {editing ? (
        <DonationEditor
          donation={donation}
          retryValue={unresolved('edit') ? edit.variables?.description : undefined}
          busy={busy}
          onCancel={() => {
            setEditing(false);
            if (result?.operation === 'edit') setResult(null);
          }}
          onSave={save}
          feedback={result?.operation === 'edit' ? feedback : null}
        />
      ) : (
        <>
          <MarkdownText>{shown.description}</MarkdownText>
          {result?.operation === 'edit' ? feedback : null}
          {shown.status === 'pending' && (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={busy}
              onClick={() => {
                setEditing(true);
                setResult(null);
              }}
            >
              {t('common.edit')}
            </button>
          )}
        </>
      )}
      <DonationThanks value={shown.discordPublicThanks} />

      <dl className="detail-grid">
        <div className="detail-row">
          <dt>{t('user.charity.updatedAt')}</dt>
          <dd>{formatDateTime(donation.updatedAt)}</dd>
        </div>
        {review && !review.reason.trim() && (
          <div className="detail-row">
            <dt>{t('user.charity.reviewResult')}</dt>
            <dd>
              {reviewDecision} · {formatDateTime(review.reviewedAt)}
            </dd>
          </div>
        )}
      </dl>

      {review?.reason.trim() && (
        <Fold
          className="economy-review-result"
          defaultOpen={!showDetailLink}
          title={t('user.charity.reviewResult')}
          meta={reviewDecision + ' · ' + formatDateTime(review.reviewedAt)}
        >
          <MarkdownText>{review.reason}</MarkdownText>
        </Fold>
      )}

      {keysContent !== undefined ? (
        keysContent
      ) : visibleKeys ? (
        <div className="economy-donation-key-list">
          {visibleKeys.map((key) => (
            <DonationKeyPanel
              key={key.id}
              donationKey={key}
              donationId={donation.id}
              donationRevision={donation.revision}
              donationStatus={donation.status}
              accountID={accountID}
              compact={visibleKeys.length > 1}
            />
          ))}
          {visibleKeys.length === 0 ? (
            <p className="muted">{t('user.charity.noRemainingKeys')}</p>
          ) : null}
        </div>
      ) : donation.keys.length === 1 ? (
        <div className="economy-donation-key-list">
          <DonationKeyPanel
            donationKey={donation.keys[0]!}
            donationId={donation.id}
            donationRevision={donation.revision}
            donationStatus={donation.status}
            accountID={accountID}
          />
        </div>
      ) : (
        <Fold
          className="economy-donation-details"
          title={t('user.charity.resourceDetails', { count: donation.keys.length })}
        >
          {donation.keys.length > 0 ? (
            <div className="economy-donation-key-list">
              {donation.keys.map((key) => (
                <DonationKeyPanel
                  key={key.id}
                  donationKey={key}
                  donationId={donation.id}
                  donationRevision={donation.revision}
                  donationStatus={donation.status}
                  accountID={accountID}
                />
              ))}
            </div>
          ) : (
            <p className="muted">{t('user.charity.noRemainingKeys')}</p>
          )}
        </Fold>
      )}

      {result && result.operation !== 'edit' ? feedback : null}
      <div className="form-actions economy-donation-actions">
        {showDetailLink ? (
          <Link className="nb-btn nb-btn--ghost" to={`/charity/donations/${donation.id}`}>
            {t('user.charity.openDonationDetail')}
          </Link>
        ) : null}
        {shown.status === 'pending' ? (
          <button
            type="button"
            className="nb-btn nb-btn--danger"
            onClick={() => ask('withdraw')}
            disabled={busy}
          >
            {t(unresolved('withdraw') ? 'user.charity.retryWithdraw' : 'user.charity.withdraw')}
          </button>
        ) : null}
        {shown.status === 'approved' ? (
          <button
            type="button"
            className="nb-btn nb-btn--danger"
            onClick={() => ask('terminate')}
            disabled={busy}
          >
            {t(unresolved('terminate') ? 'user.charity.retryTerminate' : 'user.charity.terminate')}
          </button>
        ) : null}
      </div>
      {confirmation && (
        <DonationDecisionDialog
          decision={confirmation}
          retry={unresolved(confirmation.operation)}
          changed={decisionChanged}
          busy={pending}
          disabled={busy}
          onCancel={() => setConfirmation(null)}
          onConfirm={confirm}
        />
      )}
    </Card>
  );
}

function matchesDonationOverviewFilter(key: DonationKey, filter: DonationOverviewFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'available') return key.charityState === 'available';
  if (filter === 'ended') return key.charityState === 'ended' || key.charityState === 'expired';
  return (
    key.charityState !== 'available' &&
    key.charityState !== 'ended' &&
    key.charityState !== 'expired'
  );
}

export function DonationKeyOverview({
  donations,
  accountID,
}: {
  donations: readonly Donation[];
  accountID?: string;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<DonationOverviewFilter>('all');
  const totalKeys = donations.reduce((total, donation) => total + donation.keys.length, 0);
  const groups = donations
    .map((donation) => ({
      donation,
      keys: donation.keys.filter((key) => matchesDonationOverviewFilter(key, filter)),
    }))
    .filter((group) => filter === 'all' || group.keys.length > 0);
  const visibleKeys = groups.reduce((total, group) => total + group.keys.length, 0);

  return (
    <section className="economy-donation-overview" aria-labelledby="donation-key-overview-title">
      <div className="card-title-row economy-section-heading">
        <div>
          <h2 id="donation-key-overview-title">{t('user.charity.donationOverviewTitle')}</h2>
          <p className="muted">
            {t('user.charity.donationOverviewCount', { visible: visibleKeys, total: totalKeys })}
          </p>
        </div>
        <FilterBar
          activeCount={filter === 'all' ? 0 : 1}
          search={
            <Field label={t('user.charity.donationOverviewFilter')} size="short">
              {(field) => (
                <select
                  {...field}
                  value={filter}
                  onChange={(event) => setFilter(event.target.value as DonationOverviewFilter)}
                  aria-label={t('user.charity.donationOverviewFilter')}
                >
                  <option value="all">{t('user.charity.donationOverviewFilters.all')}</option>
                  <option value="available">
                    {t('user.charity.donationOverviewFilters.available')}
                  </option>
                  <option value="blocked">
                    {t('user.charity.donationOverviewFilters.blocked')}
                  </option>
                  <option value="ended">{t('user.charity.donationOverviewFilters.ended')}</option>
                </select>
              )}
            </Field>
          }
        />
      </div>
      {groups.length === 0 ? (
        <EmptyState
          title={t('user.charity.donationOverviewNoMatches')}
          body={t('user.charity.donationOverviewNoMatchesBody')}
        />
      ) : (
        <div className="item-list economy-donation-overview-list">
          {groups.map(({ donation, keys }) => (
            <DonationCard
              donation={donation}
              visibleKeys={keys}
              accountID={accountID}
              key={`${accountID}:${donation.id}`}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function DonationOverviewPartialError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="state-panel error-state nb-state nb-state--error" role="alert">
      <div>
        <h2>{t('user.charity.donationOverviewPartialTitle')}</h2>
        <p>{t('user.charity.donationOverviewPartialBody')}</p>
        <button type="button" className="nb-btn nb-btn--secondary" onClick={onRetry}>
          {t('common.retry')}
        </button>
      </div>
    </div>
  );
}

export function CharitySafetyNotice() {
  const { t } = useTranslation();
  return (
    <Fold
      title={t('user.charity.presentation.beforeUse')}
      summary={t('user.charity.presentation.beforeUseSummary')}
    >
      <div role="note" className="economy-safety-card">
        <p>{t('user.charity.upstreamPrivacyWarning')}</p>
        <p>{t('user.charity.upstreamQualityWarning')}</p>
        <p>{t('common.operations.charity.embeddingBillingHelp')}</p>
        <p>{t('user.charity.dispatchedFailureWarning')}</p>
      </div>
    </Fold>
  );
}
