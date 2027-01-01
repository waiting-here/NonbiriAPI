import { keyEndReasonLabel } from '@shared/operations/donationLifecycle';
import { managedDonationQuotas } from '@shared/operations/donationQuota';
import { DonationQuotaNotice, DonationQuotaValues } from '../DonationQuota';
import { refreshKeyLimits, type LimitsRefresh } from '@shared/operations/refreshKeyLimits';
import { keyHealthDeadlines, serviceCoverageNotice } from '@shared/operations/resourceHealth';
import { NullableValue } from './NullableValue';
import { QuotaAmountField } from '../QuotaAmountField';
import { ChoiceRow } from '../ui/ChoiceRow';
import { Card, ErrorState, SectionHead } from '@shared/components/States';
import { DonationDetailState } from './DonationDetailState';
import {
  Button,
  Field,
  Fields,
  Fold,
  FormActions,
  Note,
  StatusBadge,
  WrappingSelect,
} from '@shared/components/ui';
import {
  charityKeys,
  getManagedDonation,
  type CharityRole,
  type ManagedDonationKey,
} from '@shared/operations/charity';
import { getScopedDonationKey } from '@shared/operations/scopedDonationKey';
import { ApiError, isManagementForbidden, isUnauthorized } from '@shared/query/http';
import { timeDraftSignature, type TimeStation } from '@shared/time';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DonationKeyDetails, type KeyLayout, type KeyTarget } from '../DonationKeyList';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { logManagementReturnPath } from '../log/managementNavigation';
import { useKeyManagementSave } from './useKeyManagementSave';
import { KeyManagementReceiptView } from './KeyManagementReceiptView';
import { charityCopyKey, charityStateKey, tokenReserveInput } from './managementFields';
import {
  canMaintainDonationKey,
  managedKeyEnded,
  keyManagementDraft,
  keySettingsBody,
  keySettingsError,
  splitReservations,
  type KeyManagementDraft,
  type KeySettingsDraft,
  type ManagedDonation,
} from './donationKeyDraft';
import { charityControlCopy } from '../charityControlCopy';
import { useDonationActionAccess } from './donationActionAccess';
import { useCharityModelScope } from '../charityModelScopeContext';
import { CharitySourceBrowser } from '../CharitySourceBrowser';
import { DonationDiscoveryControl } from '../DonationDiscoveryControl';
import { DonationKeyModels } from '../DonationKeyModels';
import { DonationKeyUseControls } from '../DonationKeyUseControls';
import { DonationSourceContext } from '../DonationSourceContext';
import { GatewayConnectorLabel } from '@shared/components/GatewayConnectorLabel';
import { HealthLabel, ServiceHealth } from '../ResourceHealth';
import { stationSessionWrite } from '@shared/charityManagement';
import type { CharityPickerKeyManagerProps } from '../CharityBindingPicker';
import { FailurePolicyControl } from '../FailurePolicyControl';
import {
  ManagedKeyLimitsControl,
  type ManagedKeyLimitsAuthority,
} from '../ManagedKeyLimitsControl';
import { KeyRateLimitTime } from '../KeyRateLimitTime';
import { useSnapshotRefresh } from '@shared/operations/useSnapshotRefresh';
import { RecurringLimitsDisclosure } from '../RecurringLimitsDisclosure';
import { TimeInput } from '../TimeInput';

export function KeyExpiryEditor({
  station,
  draft,
  authorizedExpiresAt,
  onChange,
}: {
  station: TimeStation;
  draft: Pick<KeySettingsDraft, 'expiry' | 'no_expiry'>;
  authorizedExpiresAt: number | null;
  onChange: (
    update: (
      value: Pick<KeySettingsDraft, 'expiry' | 'no_expiry'>,
    ) => Pick<KeySettingsDraft, 'expiry' | 'no_expiry'>,
  ) => void;
}) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  return (
    <div className="nb-form-field">
      <TimeInput
        label={t('common.operations.charity.effectiveExpiry')}
        station={station}
        draft={draft.expiry}
        disabled={draft.no_expiry}
        onChange={(update) =>
          onChange((current) => ({ ...current, expiry: update(current.expiry) }))
        }
      />
      <Field label={t('common.operations.charity.noExpiry')} size="short">
        {(field) => (
          <input
            {...field}
            type="checkbox"
            checked={draft.no_expiry}
            disabled={authorizedExpiresAt !== null}
            onChange={(event) => {
              const checked = event.target.checked;
              onChange((current) => ({ ...current, no_expiry: checked }));
            }}
          />
        )}
      </Field>
      <small className="muted">
        {authorizedExpiresAt === null
          ? t('common.operations.charity.permanentAuthorizationHint')
          : draft.expiry.mode === 'site' && draft.expiry.siteOffsetMinutes === null
            ? t('common.operations.charity.authorizationLimited')
            : t('common.operations.charity.authorizedExpiryHint', {
                value: formatDateTime(authorizedExpiresAt),
              })}
      </small>
    </div>
  );
}

export function KeyQuotaFields({
  value,
  onChange,
}: {
  value: Omit<KeySettingsDraft, 'enabled'>;
  onChange: (value: Partial<KeySettingsDraft>) => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = charityControlCopy(i18n.language);
  const previousReservations = useRef({ input: '', output: '' });
  const { required: splitRequired, active: split, total } = splitReservations(value);
  return (
    <>
      <fieldset className="nb-form-section">
        <legend>{copy.cumulativeLimits}</legend>
        <Fields>
          <NullableValue
            label={t('common.operations.charity.priceLimitCredits')}
            inputMode="decimal"
            value={value.price_limit}
            onChange={(next) => onChange({ price_limit: next })}
          />
          <NullableValue
            label={t('common.operations.charity.callLimit')}
            value={value.calls_limit}
            onChange={(next) => onChange({ calls_limit: next })}
          />
          <NullableValue
            label={t('common.operations.charity.tokenLimit')}
            value={value.tokens_limit}
            onChange={(next) => onChange({ tokens_limit: next })}
          />
          <NullableValue
            label={copy.inputTokens}
            value={value.input_tokens_limit}
            onChange={(next) => onChange({ input_tokens_limit: next })}
          />
          <NullableValue
            label={copy.outputTokens}
            value={value.output_tokens_limit}
            onChange={(next) => onChange({ output_tokens_limit: next })}
          />
        </Fields>
      </fieldset>
      <fieldset className="nb-form-section">
        <legend>{copy.tokenReservations}</legend>
        <ChoiceRow
          label={copy.splitReservations}
          description={splitRequired ? copy.splitRequired : copy.splitHint}
          checked={split}
          disabled={splitRequired}
          onChange={(enabled) => {
            if (!enabled)
              previousReservations.current = {
                input: value.input_token_reserve ?? '',
                output: value.output_token_reserve ?? '',
              };
            onChange({
              input_token_reserve: enabled ? previousReservations.current.input : null,
              output_token_reserve: enabled ? previousReservations.current.output : null,
            });
          }}
        />
        <Fields>
          {split && (
            <>
              <QuotaAmountField
                label={copy.inputReserve}
                required
                value={value.input_token_reserve}
                onChange={(next) => onChange({ input_token_reserve: next })}
              />
              <QuotaAmountField
                label={copy.outputReserve}
                required
                value={value.output_token_reserve}
                onChange={(next) => onChange({ output_token_reserve: next })}
              />
            </>
          )}
          <Field
            label={t('common.operations.charity.tokenReserve')}
            size="short"
            help={
              total !== null
                ? t('common.operations.charity.splitTokenReserveHelp', { total })
                : undefined
            }
            error={
              tokenReserveInput(value.token_reserve) === null
                ? t('common.operations.charity.validation.tokenReserve')
                : undefined
            }
          >
            {(field) => (
              <input
                {...field}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                required
                value={value.token_reserve}
                onChange={(event) => onChange({ token_reserve: event.target.value })}
              />
            )}
          </Field>
        </Fields>
      </fieldset>
    </>
  );
}

function ManagedKeyStatus({ item }: { item: ManagedDonationKey }) {
  const { t } = useTranslation();
  const endReason = keyEndReasonLabel(item.charity_state, item.ended_reason);
  const notice = serviceCoverageNotice(item.charity_state, item.service_statuses);
  return (
    <>
      <div className="nb-toolbar">
        <StatusBadge
          tone={
            item.streak.failure_disabled ||
            item.charity_state === 'suspended' ||
            item.charity_state === 'exhausted'
              ? 'bad'
              : item.charity_state === 'available'
                ? (notice?.tone ?? 'ok')
                : item.charity_state === 'pending' || item.charity_state === 'rate_limited'
                  ? 'warn'
                  : 'neutral'
          }
        >
          <HealthLabel>
            {notice ? t(notice.label) : t(charityStateKey(item.charity_state))}
          </HealthLabel>
        </StatusBadge>
        <span>
          {t('common.operations.charity.physicalState', {
            state: t(item.physical_enabled ? 'common.enabled' : 'common.disabled'),
          })}
        </span>
        {item.streak.count !== '0' || item.streak.failure_disabled ? (
          <span>{t('common.resourceHealth.keyFailures', { count: item.streak.count })}</span>
        ) : null}
        <span>
          {t(item.idle ? 'common.donationHandling.idle' : 'common.donationHandling.bound', {
            count: item.binding_count,
          })}
        </span>
      </div>
      {endReason ? (
        <p>
          {t('common.operations.charity.endedReason')} · {t(endReason)}
        </p>
      ) : null}
      <DonationQuotaNotice state={item.charity_state} rows={managedDonationQuotas(item)} />
    </>
  );
}

export function DonationKeyEditor(
  props: Parameters<typeof DonationKeySettings>[0] & {
    accountId: string;
    useBatch?: readonly string[] | undefined;
    layout?: KeyLayout;
    target?: KeyTarget | undefined;
    binding?: ReactNode;
    children?: ReactNode;
    refreshLimits: (reason: LimitsRefresh) => Promise<ManagedKeyLimitsAuthority | null>;
  },
) {
  const { t } = useTranslation();
  const { role, item, layout = 'standalone', target } = props;
  const modelID = useCharityModelScope();
  const { manageKeys, readLogs } = useDonationActionAccess();
  const showLogs = readLogs && !modelID;
  const ended = managedKeyEnded(item, props.donation.status);
  const editable = canMaintainDonationKey(props.donation, item, manageKeys);
  return (
    <section className="nb-subcard nb-unframed donation-key-editor">
      <h4
        className="donation-key-heading"
        tabIndex={-1}
        ref={target?.headingRef}
        onFocus={target?.onHeadingFocus}
      >
        {layout !== 'standalone' ? <span className="nb-muted">#{item.id} · </span> : null}
        <bdi>
          {t('common.donationReview.memberHeading', {
            head: item.display_head,
            tail: item.display_tail,
          })}
        </bdi>
      </h4>
      {item.safe_note ? (
        <p>
          <bdi>{item.safe_note}</bdi>
        </p>
      ) : null}
      <DonationSourceContext source={item.safe_source} />
      <p className="nb-muted">
        <GatewayConnectorLabel value={item.safe_source.connector_type} /> ·{' '}
        {item.safe_source.base_url}
      </p>
      <ManagedKeyStatus item={item} />
      <ServiceHealth statuses={props.item.service_statuses} />
      {!ended ? (
        <DonationKeyUseControls
          useBatch={props.useBatch}
          role={props.role}
          accountId={props.accountId}
          donationId={props.donation.id}
          donationKeyId={props.item.id}
        />
      ) : null}
      {props.item.rate_limited_until !== null || props.item.smart_backoff ? (
        <KeyRateLimitTime
          until={props.item.rate_limited_until}
          smartBackoff={props.item.smart_backoff}
        />
      ) : null}
      {props.binding || showLogs ? (
        <div className="nb-actions">
          {props.binding}
          {showLogs ? (
            item.endpoint_key_id ? (
              <Link
                className="nb-btn nb-btn--secondary"
                to={
                  role === 'admin'
                    ? `/logs?endpoint_key_id=${encodeURIComponent(item.endpoint_key_id)}`
                    : `/steward?tab=logs&endpoint_key_id=${encodeURIComponent(item.endpoint_key_id)}`
                }
              >
                {t('common.operations.logs.viewKeyLogs')}
              </Link>
            ) : (
              <p className="nb-muted">{t('common.operations.logs.keyLogsUnavailable')}</p>
            )
          ) : null}
        </div>
      ) : null}
      <DonationKeyDetails
        layout={layout}
        target={target}
        finalThreshold={ended ? item.failure_disable_threshold : null}
      >
        {editable ? <ManagedKeyLimitsControl {...props} refresh={props.refreshLimits} /> : null}
        {editable || ended ? (
          <Fold
            title={t('common.operations.charity.failureStrategy', {
              defaultValue: 'Failure strategy',
            })}
          >
            <FailurePolicyControl
              key={props.accountId}
              role={props.role}
              donationID={props.donation.id}
              keyID={props.item.id}
              revision={props.donation.revision}
              ended={ended}
              threshold={props.item.failure_disable_threshold}
              refresh={async () => (await props.refreshLimits('reconcile'))?.donationRevision}
            />
          </Fold>
        ) : null}
        <DonationKeySettings key={props.item.id} {...props} />
        {props.children}
      </DonationKeyDetails>
    </section>
  );
}

function DonationKeySettings({
  item,
  donation,
  role,
  refresh,
  onCapabilityLoss,
}: {
  item: ManagedDonationKey;
  donation: Pick<ManagedDonation, 'id' | 'revision' | 'status'>;
  role: CharityRole;
  refresh: () => Promise<unknown>;
  onCapabilityLoss?: () => void;
}) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const modelID = useCharityModelScope();
  const { manageKeys } = useDonationActionAccess();
  const client = useQueryClient();
  const copy = charityControlCopy(useTranslation().i18n.language);
  const quotas = managedDonationQuotas(item);
  const [draft, setDraft] = useState(() => keyManagementDraft(item));
  const [prior, setPrior] = useState({
    revision: donation.revision,
    draft: keyManagementDraft(item),
  });
  const [conflict, setConflict] = useState(false);
  if (prior.revision !== donation.revision) {
    const next = keyManagementDraft(item);
    const merged = { ...draft };
    let changedBoth = false;
    for (const field of Object.keys(next) as (keyof KeyManagementDraft)[]) {
      const comparable = (source: KeyManagementDraft) => {
        if (field === 'token_reserve') return tokenReserveInput(source.token_reserve);
        if (field === 'expiry' || field === 'no_expiry') {
          return source.no_expiry ? null : JSON.stringify(timeDraftSignature(source.expiry));
        }
        return source[field];
      };
      const before = comparable(prior.draft),
        latest = comparable(next),
        local = comparable(draft);
      if (local === before) Object.assign(merged, { [field]: next[field] });
      else if (latest !== before && latest !== local) changedBoth = true;
    }
    setDraft(merged);
    setPrior({ revision: donation.revision, draft: next });
    if (changedBoth) setConflict(true);
  }
  const [reset, setReset] = useState(false);
  const save = useKeyManagementSave<
    Omit<ReturnType<typeof keySettingsBody>, 'enabled'> & {
      expected_revision: string;
      enabled?: boolean;
      reset_failure_streak?: boolean;
    }
  >(role, modelID, donation.id, item.id, () =>
    Promise.all([
      refresh(),
      client.invalidateQueries({
        queryKey:
          role === 'admin' ? ['admin', 'operations', 'donation-uses'] : ['user', 'donation-uses'],
      }),
    ]),
  );
  const validationError = keySettingsError(draft, item.authorized_expires_at);
  const terminal = managedKeyEnded(item, donation.status);
  function readOnlyReason() {
    if (terminal) return t('common.operations.charity.terminalKeyImmutable');
    if (!manageKeys)
      return t('common.operations.charity.keyLimitsPermission', {
        permission: t('management.permissions.labels.donations_manage_keys'),
      });
    return t(
      item.charity_state === 'pending'
        ? 'common.operations.charity.keyEditableAfterApproval'
        : 'common.operations.charity.keyLimitsReadOnly',
    );
  }
  const capabilityLost = [save.error, save.refreshError].some(
    (failure) =>
      isUnauthorized(failure) ||
      isManagementForbidden(failure) ||
      (failure instanceof ApiError && failure.status === 404),
  );
  const retryingSave = save.outcome === 'unknown';
  useEffect(() => {
    if (capabilityLost) onCapabilityLoss?.();
  }, [capabilityLost, onCapabilityLoss]);
  if (capabilityLost) {
    return (
      <p className="field-error" role="alert">
        {t('common.operations.charity.accessLost')}
      </p>
    );
  }
  return (
    <div className="nb-stack">
      <h5>{copy.keyUsage}</h5>
      <dl className="nb-kv">
        <DonationQuotaValues rows={quotas} />
        <dt>{copy.breakdown}</dt>
        <dd>{item.breakdown_started_at ? formatDateTime(item.breakdown_started_at) : '—'}</dd>
        <dt>{copy.unattributed}</dt>
        <dd>{item.usage.unattributed_total_tokens ?? '0'}</dd>
        <dt>{t('common.operations.charity.effectiveExpiry')}</dt>
        <dd>
          {item.expires_at === null
            ? t('common.operations.charity.noExpiry')
            : formatDateTime(item.expires_at)}
        </dd>
        <dt>{t('common.operations.charity.authorizedExpiry')}</dt>
        <dd>
          {item.authorized_expires_at === null
            ? t('common.operations.charity.noExpiry')
            : formatDateTime(item.authorized_expires_at)}
        </dd>
      </dl>
      {save.receipt && (
        <KeyManagementReceiptView
          receipt={save.receipt}
          item={item}
          revision={donation.revision}
          loading={save.isPending}
          refreshFailed={save.outcome === 'refresh-failed'}
        />
      )}
      {save.refreshError ? (
        <ErrorState
          error={save.refreshError}
          onRetry={() => void (save.isSuccess ? save.refresh() : save.check())}
        />
      ) : null}
      {canMaintainDonationKey(donation, item, manageKeys) ? (
        <>
          <p>{t('common.operations.charity.embeddingQuotaHelp')}</p>
          <Fold
            title={t('common.operations.charity.quotaReserve', {
              defaultValue: 'Quota and reserve',
            })}
          >
            <KeyQuotaFields
              value={draft}
              onChange={(next) => setDraft((current) => ({ ...current, ...next }))}
            />
          </Fold>
          <fieldset className="nb-form-section">
            <legend>{copy.keyManagement}</legend>
            <Fields>
              <Field label={t('common.operations.charity.safeNote')} size="long">
                {(field) => (
                  <input
                    {...field}
                    value={draft.safe_note}
                    onChange={(event) => setDraft({ ...draft, safe_note: event.target.value })}
                  />
                )}
              </Field>
              <Field label={t('common.operations.charity.charitySwitchChange')} size="short">
                {(field) => (
                  <WrappingSelect
                    {...field}
                    value={draft.enabled === null ? '' : String(draft.enabled)}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        enabled: event.target.value === '' ? null : event.target.value === 'true',
                      })
                    }
                    options={[
                      { value: '', label: t('common.operations.charity.leaveUnchanged') },
                      { value: 'true', label: t('common.operations.charity.enableForCharity') },
                      { value: 'false', label: t('common.operations.charity.disableForCharity') },
                    ]}
                  />
                )}
              </Field>
              <KeyExpiryEditor
                station={role === 'admin' ? 'admin' : 'steward'}
                draft={draft}
                authorizedExpiresAt={item.authorized_expires_at}
                onChange={(update) => setDraft((current) => ({ ...current, ...update(current) }))}
              />
              {item.streak.failure_disabled ? (
                <Field label={t('common.operations.charity.resetFailureStreak')} size="short">
                  {(field) => (
                    <input
                      {...field}
                      type="checkbox"
                      checked={reset}
                      onChange={(event) => setReset(event.target.checked)}
                    />
                  )}
                </Field>
              ) : null}
            </Fields>
          </fieldset>
          {validationError ? (
            <p className="field-error" role="alert">
              {t(`common.operations.charity.validation.${validationError}`)}
            </p>
          ) : null}
          {conflict && (
            <Note
              tone="warn"
              action={
                <Button
                  onClick={() => {
                    setDraft(prior.draft);
                    setConflict(false);
                  }}
                >
                  {t('common.outcome.reload')}
                </Button>
              }
            >
              {t('common.governance.conflict')}
            </Note>
          )}
          {save.error ? <ErrorState error={save.error} /> : null}
          <FormActions>
            <button
              className="nb-btn nb-btn--primary"
              type="button"
              disabled={
                save.isPending ||
                save.outcome === 'refresh-failed' ||
                (!retryingSave && (conflict || Boolean(validationError)))
              }
              onClick={() => {
                if (retryingSave && save.variables) {
                  save.mutate(save.variables);
                  return;
                }
                if (keySettingsError(draft, item.authorized_expires_at)) return;
                const { enabled, ...fields } = keySettingsBody(draft);
                save.mutate(
                  {
                    ...fields,
                    expected_revision: donation.revision,
                    ...(enabled === null ? {} : { enabled }),
                    ...(reset ? { reset_failure_streak: true } : {}),
                  },
                  { onSuccess: () => setReset(false) },
                );
              }}
            >
              {t(
                retryingSave
                  ? 'common.operations.charity.retrySavedModel'
                  : charityCopyKey(role, 'saveKeyLimits'),
              )}
            </button>
          </FormActions>
        </>
      ) : (
        <p className="muted steward-permission-message">{readOnlyReason()}</p>
      )}
    </div>
  );
}

export function ScopedKeyBrowser({
  disabled = false,
  modelID,
  accountId,
  onCapabilityLoss,
}: {
  disabled?: boolean;
  modelID: string;
  accountId: string;
  onCapabilityLoss?: () => void;
}) {
  const [selected, setSelected] = useState<{ donationID: string; keyID: string } | null>(null);
  const { t } = useTranslation();
  const selectedArea = useRef<HTMLDivElement>(null);
  const keyTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (selected) {
      selectedArea.current?.focus();
      selectedArea.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [selected]);
  const copy = charityControlCopy(useTranslation().i18n.language);
  const client = useQueryClient();
  const detailKey = [
    ...charityKeys.root('steward'),
    'scoped-key',
    accountId,
    modelID,
    selected?.donationID,
    selected?.keyID,
  ] as const;
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: ({ signal }) =>
      getScopedDonationKey(modelID, selected!.donationID, selected!.keyID, signal),
    enabled: selected !== null,
    retry: false,
  });
  const refresh = () =>
    client.invalidateQueries({ queryKey: charityKeys.root('steward') }, { throwOnError: true });
  useSnapshotRefresh(detail, detail.data ? keyHealthDeadlines(detail.data) : []);
  const lost = isUnauthorized(detail.error) || isManagementForbidden(detail.error);
  useEffect(() => {
    if (lost) onCapabilityLoss?.();
  }, [lost, onCapabilityLoss]);
  return (
    <div className="nb-stack">
      <CharitySourceBrowser
        role="steward"
        accountId={accountId}
        enabled
        charityModelID={modelID}
        onCapabilityLoss={onCapabilityLoss}
        onOpenDonation={(donationID, keyID) => {
          if (keyID) {
            keyTrigger.current = document.activeElement as HTMLElement;
            setSelected({ donationID, keyID });
          }
        }}
        renderKeyDetail={(row) =>
          selected?.donationID === row.donation_id && selected.keyID === row.key_id ? (
            <div tabIndex={-1} ref={selectedArea}>
              <Button
                onClick={() => {
                  setSelected(null);
                  keyTrigger.current?.focus();
                }}
              >
                {t('common.close')}
              </Button>
              <DonationDetailState query={detail}>
                {(snapshot) => (
                  <Card key={`${modelID}:${snapshot.key_id}`}>
                    <p>{copy.shared}</p>
                    <p>
                      {copy.totalBindings}: {snapshot.binding_count}
                    </p>
                    <p>
                      {copy.visibleModels}:{' '}
                      {(snapshot.visible_models ?? []).map((model) => model.full_name).join(', ') ||
                        '—'}{' '}
                      {snapshot.visible_models_truncated ? copy.truncated : ''}
                    </p>
                    <dl className="nb-kv">
                      <dt>{copy.donorNote}</dt>
                      <dd>{snapshot.donation_note || '—'}</dd>
                      <dt>{copy.approvalNote}</dt>
                      <dd>{snapshot.approval_note ?? '—'}</dd>
                    </dl>
                    <DonationKeyEditor
                      accountId={accountId}
                      item={snapshot}
                      donation={{
                        id: snapshot.donation_id,
                        revision: snapshot.donation_revision,
                        status: snapshot.charity_state === 'pending' ? 'pending' : 'approved',
                      }}
                      role="steward"
                      refresh={refresh}
                      refreshLimits={async (reason) => {
                        if (!(await refreshKeyLimits(client, 'steward', reason, [detailKey])))
                          return null;
                        const current =
                          client.getQueryData<NonNullable<typeof detail.data>>(detailKey);
                        if (!current)
                          throw new ApiError('not_found', 'Donation key not found.', 404);
                        return { item: current, donationRevision: current.donation_revision };
                      }}
                      onCapabilityLoss={onCapabilityLoss}
                    />
                    <DonationDiscoveryControl
                      key={`discovery:${accountId}:${snapshot.key_id}`}
                      accountId={accountId}
                      role="steward"
                      target={{ donation_id: snapshot.donation_id, key_id: snapshot.key_id }}
                      disabled={managedKeyEnded(snapshot)}
                      onCapabilityLoss={onCapabilityLoss}
                    />
                    <DonationKeyModels
                      role="steward"
                      accountId={accountId}
                      donationId={snapshot.donation_id}
                      keyId={snapshot.key_id}
                      editable={!managedKeyEnded(snapshot)}
                      onCapabilityLoss={onCapabilityLoss}
                    />
                    <RecurringLimitsDisclosure
                      disabled={disabled}
                      role="steward"
                      accountId={accountId}
                      donationId={snapshot.donation_id}
                      keyId={snapshot.key_id}
                      readOnly={managedKeyEnded(snapshot)}
                      onSaved={() => void refresh()}
                      onCapabilityLoss={onCapabilityLoss}
                    />
                  </Card>
                )}
              </DonationDetailState>
            </div>
          ) : null
        }
      />
    </div>
  );
}

export function PickerKeyManager({
  disabled = false,
  backLabel,
  modelID,
  donationID,
  keyID,
  onBack,
  role,
  accountId,
  onCapabilityLoss,
}: CharityPickerKeyManagerProps & {
  role: CharityRole;
  accountId: string;
  onCapabilityLoss?: () => void;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const logReturnTo = logManagementReturnPath(location.state, role, location.search);
  const client = useQueryClient();
  const detailKey = [
    ...charityKeys.root(role),
    'picker-key',
    accountId,
    modelID,
    donationID,
    keyID,
  ] as const;
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: ({ signal }) =>
      stationSessionWrite(client, role, async () => {
        if (role === 'steward') {
          const key = await getScopedDonationKey(modelID, donationID, keyID, signal);
          return {
            key,
            serverNow: key.serverNow,
            donation: {
              id: key.donation_id,
              revision: key.donation_revision,
              status:
                key.charity_state === 'pending' ? ('pending' as const) : ('approved' as const),
            },
          };
        }
        const donation = await getManagedDonation(role, donationID, signal);
        const key = donation.keys.find((item) => item.id === keyID);
        if (!key) throw new ApiError('not_found', 'Donation key not found.', 404);
        return { key, donation, serverNow: donation.serverNow };
      }),
    retry: false,
  });
  const lost = isUnauthorized(detail.error) || isManagementForbidden(detail.error);
  useEffect(() => {
    if (lost && !(logReturnTo && isManagementForbidden(detail.error))) onCapabilityLoss?.();
  }, [lost, logReturnTo, detail.error, onCapabilityLoss]);
  const refresh = () =>
    client.invalidateQueries({ queryKey: charityKeys.root(role) }, { throwOnError: true });
  useSnapshotRefresh(detail, detail.data ? keyHealthDeadlines(detail.data.key) : []);
  return (
    <div className="nb-stack">
      <SectionHead
        title={t('common.operations.charity.sourceBrowser.manageKey', { id: keyID })}
        back={
          <Button type="button" variant="ghost" onClick={onBack}>
            {backLabel ?? t('common.operations.charity.returnToCandidates')}
          </Button>
        }
      />
      <DonationDetailState query={detail}>
        {(snapshot) => (
          <Card>
            <DonationKeyEditor
              key={snapshot.key.id}
              accountId={accountId}
              item={snapshot.key}
              donation={snapshot.donation}
              role={role}
              refresh={refresh}
              refreshLimits={async (reason) => {
                if (!(await refreshKeyLimits(client, role, reason, [detailKey]))) return null;
                const current = client.getQueryData<NonNullable<typeof detail.data>>(detailKey);
                if (!current) throw new ApiError('not_found', 'Donation key not found.', 404);
                return { item: current.key, donationRevision: current.donation.revision };
              }}
              onCapabilityLoss={onCapabilityLoss}
            />
            <DonationDiscoveryControl
              key={`discovery:${role}:${accountId}:${keyID}`}
              accountId={accountId}
              role={role}
              target={{ donation_id: donationID, key_id: keyID }}
              disabled={managedKeyEnded(snapshot.key, snapshot.donation.status)}
              onCapabilityLoss={onCapabilityLoss}
            />
            <DonationKeyModels
              role={role}
              accountId={accountId}
              donationId={donationID}
              keyId={keyID}
              editable={!managedKeyEnded(snapshot.key, snapshot.donation.status)}
              onCapabilityLoss={onCapabilityLoss}
            />
            <RecurringLimitsDisclosure
              disabled={disabled}
              role={role}
              accountId={accountId}
              donationId={donationID}
              keyId={keyID}
              readOnly={managedKeyEnded(snapshot.key, snapshot.donation.status)}
              onSaved={() => void refresh()}
              onCapabilityLoss={onCapabilityLoss}
            />
          </Card>
        )}
      </DonationDetailState>
    </div>
  );
}
