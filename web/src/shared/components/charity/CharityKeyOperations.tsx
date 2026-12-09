import { serviceHealthDeadlines } from '@shared/operations/resourceHealth';
import { smartBackoffDeadline } from '@shared/operations/smartBackoff';
import { NullableValue } from './NullableValue';
import { QuotaAmountField } from '../QuotaAmountField';
import { ChoiceRow } from '../ui/ChoiceRow';
import { Card, ErrorState, LoadingState, SectionHead } from '@shared/components/States';
import {
  Button,
  Field,
  Fields,
  Fold,
  FormActions,
  Note,
  StatusBadge,
} from '@shared/components/ui';
import {
  charityKeys,
  getManagedDonation,
  type AdminDonation,
  type CharityRole,
  type DonationEndedReason,
  type ManagedDonationKey,
  type StewardDonation,
} from '@shared/operations/charity';
import { getScopedDonationKey } from '@shared/operations/scopedDonationKey';
import { ApiError, isManagementForbidden, isUnauthorized } from '@shared/query/http';
import { createTimeDraft, timeDraftValue, type TimeDraft, type TimeStation } from '@shared/time';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { logManagementReturnPath } from '../log/managementNavigation';
import { useKeyManagementSave } from './useKeyManagementSave';
import { KeyManagementReceiptView } from './KeyManagementReceiptView';
import {
  charityCopyKey,
  charityStateKey,
  MAX_TOKEN_RESERVE,
  MAX_UNIX_SECOND,
  validAmount,
  validCount,
  validText,
  validTokenReserve,
} from './managementFields';
import { charityControlCopy } from '../charityControlCopy';
import { useCharityModelScope } from '../charityModelScopeContext';
import { CharitySourceBrowser } from '../CharitySourceBrowser';
import { DonationDiscoveryControl } from '../DonationDiscoveryControl';
import { DonationKeyModels } from '../DonationKeyModels';
import { DonationKeyUseControls } from '../DonationKeyUseControls';
import { DonationSourceContext } from '../DonationSourceContext';
import { GatewayConnectorLabel } from '@shared/components/GatewayConnectorLabel';
import { ServiceHealth } from '../ResourceHealth';
import { stationSessionWrite } from '@shared/charityManagement';
import type { CharityPickerKeyManagerProps } from '../CharityBindingPicker';
import { FailurePolicyControl } from '../FailurePolicyControl';
import { ManagedKeyLimitsControl, type ManagedKeyLimitsAuthority } from '../ManagedKeyLimitsControl';
import { KeyRateLimitTime } from '../KeyRateLimitTime';
import { useRateLimitRefresh } from '@shared/operations/useRateLimitRefresh';
import { RecurringLimitsDisclosure } from '../RecurringLimitsDisclosure';
import { TimeInput } from '../TimeInput';

export type ManagedDonation = AdminDonation | StewardDonation;

export interface KeySettingsDraft {
  input_tokens_limit: string | null;
  output_tokens_limit: string | null;
  input_token_reserve: string | null;
  output_token_reserve: string | null;
  price_limit: string | null;
  calls_limit: string | null;
  tokens_limit: string | null;
  token_reserve: number;
  enabled: boolean;
  safe_note: string;
  expiry: TimeDraft;
  no_expiry: boolean;
}
interface KeyManagementDraft extends Omit<KeySettingsDraft, 'enabled'> {
  enabled: boolean | null;
}

export const keySettingsDraft = (key: ManagedDonationKey): KeySettingsDraft => ({
  input_tokens_limit: key.limits.input_tokens ?? null,
  output_tokens_limit: key.limits.output_tokens ?? null,
  input_token_reserve: key.input_token_reserve ?? null,
  output_token_reserve: key.output_token_reserve ?? null,
  price_limit: key.limits.price,
  calls_limit: key.limits.calls,
  tokens_limit: key.limits.tokens,
  token_reserve: key.token_reserve,
  enabled:
    key.charity_state !== 'disabled' &&
    key.charity_state !== 'ended' &&
    key.charity_state !== 'expired',
  safe_note: key.safe_note,
  expiry: createTimeDraft(key.expires_at, 'second'),
  no_expiry: key.expires_at === null,
});

const keyManagementDraft = (key: ManagedDonationKey): KeyManagementDraft => ({
  ...keySettingsDraft(key),
  enabled: null,
});

export type KeySettingsValidation =
  'priceLimit' | 'countLimits' | 'tokenReserve' | 'safeNote' | 'expiry' | 'expiryAuthorization';

function effectiveExpiry(value: Omit<KeySettingsDraft, 'enabled'>): number | null | undefined {
  return value.no_expiry ? null : timeDraftValue(value.expiry);
}

export function keySettingsError(
  value: Omit<KeySettingsDraft, 'enabled'>,
  authorizedExpiresAt: number | null,
): KeySettingsValidation | null {
  if (!validAmount(value.price_limit)) {
    return 'priceLimit';
  }
  if (!validCount(value.calls_limit) || !validCount(value.tokens_limit)) {
    return 'countLimits';
  }
  if (!validTokenReserve(value.token_reserve)) {
    return 'tokenReserve';
  }
  const split = [
    value.input_tokens_limit,
    value.output_tokens_limit,
    value.input_token_reserve,
    value.output_token_reserve,
  ];
  if (
    split.some(
      (item) =>
        item !== null &&
        (!/^(0|[1-9][0-9]{0,18})$/.test(item) || BigInt(item) > 9_223_372_036_854_775_807n),
    )
  )
    return 'countLimits';
  if (
    (value.input_token_reserve === null) !== (value.output_token_reserve === null) ||
    ((value.input_tokens_limit !== null || value.output_tokens_limit !== null) &&
      value.input_token_reserve === null) ||
    (value.input_token_reserve !== null &&
      value.output_token_reserve !== null &&
      (BigInt(value.input_token_reserve) + BigInt(value.output_token_reserve) === 0n ||
        BigInt(value.input_token_reserve) + BigInt(value.output_token_reserve) >
          9_223_372_036_854_775_807n))
  )
    return 'tokenReserve';
  if (!validText(value.safe_note, 256)) {
    return 'safeNote';
  }
  const expiry = effectiveExpiry(value);
  if (
    !value.no_expiry &&
    (expiry === undefined ||
      expiry === null ||
      !Number.isSafeInteger(expiry) ||
      expiry < 0 ||
      expiry > MAX_UNIX_SECOND)
  ) {
    return 'expiry';
  }
  if (
    authorizedExpiresAt !== null &&
    (expiry === undefined || expiry === null || expiry > authorizedExpiresAt)
  ) {
    return 'expiryAuthorization';
  }
  return null;
}

export function keySettingsBody(value: KeySettingsDraft | KeyManagementDraft) {
  const expiresAt = effectiveExpiry(value);
  if (expiresAt === undefined) throw new Error('Time is not ready');
  return {
    price_limit: value.price_limit,
    input_tokens_limit: value.input_tokens_limit,
    output_tokens_limit: value.output_tokens_limit,
    input_token_reserve: value.input_token_reserve,
    output_token_reserve: value.output_token_reserve,
    calls_limit: value.calls_limit,
    tokens_limit: value.tokens_limit,
    token_reserve: value.token_reserve,
    enabled: value.enabled,
    safe_note: value.safe_note,
    expires_at: expiresAt,
  };
}

const endedReasonKey: Record<DonationEndedReason, string> = {
  withdrawn: 'withdrawn',
  terminated: 'terminated',
  expired: 'expired',
  member_removed: 'memberRemoved',
  account_deleted: 'accountDeleted',
};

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
  const splitRequired = value.input_tokens_limit !== null || value.output_tokens_limit !== null;
  const split =
    splitRequired || value.input_token_reserve !== null || value.output_token_reserve !== null;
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
          <Field label={t('common.operations.charity.tokenReserve')} size="short">
            {(field) => (
              <input
                {...field}
                type="number"
                min="0"
                max={MAX_TOKEN_RESERVE}
                step="1"
                value={value.token_reserve}
                onChange={(event) => onChange({ token_reserve: Number(event.target.value) })}
              />
            )}
          </Field>
        </Fields>
      </fieldset>
    </>
  );
}

export function DonationKeyEditor(
  props: Parameters<typeof DonationKeySettings>[0] & {
    accountId: string;
    refreshLimits: () => Promise<ManagedKeyLimitsAuthority>;
  },
) {
  const { t } = useTranslation();
  return (
    <section className="nb-subcard nb-unframed donation-key-editor">
      <h4>
        {t('common.donationReview.memberHeading', {
          head: props.item.display_head,
          tail: props.item.display_tail,
        })}
      </h4>
      <DonationSourceContext source={props.item.safe_source} />
      <ServiceHealth statuses={props.item.service_statuses} />
      <DonationKeyUseControls
        role={props.role}
        accountId={props.accountId}
        donationId={props.donation.id}
        donationKeyId={props.item.id}
      />
      {props.item.rate_limited_until !== null || props.item.smart_backoff ? (
        <KeyRateLimitTime
          until={props.item.rate_limited_until}
          smartBackoff={props.item.smart_backoff}
        />
      ) : null}
      {canMaintainDonationKey(props.donation, props.item) ? (
        <>
          <ManagedKeyLimitsControl {...props} refresh={props.refreshLimits} />
          <Fold
            title={t('common.operations.charity.failureStrategy', {
              defaultValue: 'Failure strategy',
            })}
          >
            <FailurePolicyControl
              role={props.role}
              donationID={props.donation.id}
              keyID={props.item.id}
              revision={props.donation.revision}
              threshold={props.item.failure_disable_threshold}
              refresh={props.refresh}
            />
          </Fold>
        </>
      ) : null}
      <DonationKeySettings key={props.item.id} {...props} />
    </section>
  );
}

export function canMaintainDonationKey(
  donation: Pick<ManagedDonation, 'status'>,
  key: Pick<ManagedDonationKey, 'can_manage' | 'charity_state' | 'ended_reason'>,
) {
  return (
    (donation.status === 'pending' || donation.status === 'approved') &&
    key.ended_reason === null &&
    key.charity_state !== 'ended' &&
    key.charity_state !== 'expired' &&
    (key.can_manage ?? donation.status === 'approved')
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
  const client = useQueryClient();
  const copy = charityControlCopy(useTranslation().i18n.language);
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
      const before = JSON.stringify(prior.draft[field]),
        latest = JSON.stringify(next[field]),
        local = JSON.stringify(draft[field]);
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
  const terminal = item.charity_state === 'ended' || item.charity_state === 'expired';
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
      {!modelID ? (
        item.endpoint_key_id ? (
          <div className="nb-actions">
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
          </div>
        ) : (
          <p className="nb-muted">{t('common.operations.logs.keyLogsUnavailable')}</p>
        )
      ) : null}
      <p className="nb-muted">
        <GatewayConnectorLabel value={item.safe_source.connector_type} /> ·{' '}
        {item.safe_source.base_url}
      </p>
      <h5>{copy.keyUsage}</h5>
      <div className="nb-toolbar">
        <StatusBadge
          tone={
            item.streak.failure_disabled ||
            item.charity_state === 'suspended' ||
            item.charity_state === 'exhausted'
              ? 'bad'
              : item.charity_state === 'available'
                ? 'ok'
                : item.charity_state === 'pending' || item.charity_state === 'rate_limited'
                  ? 'warn'
                  : 'neutral'
          }
        >
          {t(charityStateKey(item.charity_state))}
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
      <dl className="nb-kv">
        <dt>{t('common.operations.charity.priceCredits')}</dt>
        <dd>
          {t('common.operations.charity.usageLimit', {
            used: item.usage.price_used,
            inflight: item.usage.price_inflight,
            limit: item.limits.price ?? t('common.operations.charity.unlimited'),
          })}
        </dd>
        <dt>{t('common.operations.charity.calls')}</dt>
        <dd>
          {t('common.operations.charity.usageLimit', {
            used: item.usage.calls_used,
            inflight: item.usage.calls_inflight,
            limit: item.limits.calls ?? t('common.operations.charity.unlimited'),
          })}
        </dd>
        <dt>{t('common.operations.charity.tokens')}</dt>
        <dd>
          {t('common.operations.charity.usageLimit', {
            used: item.usage.tokens_used,
            inflight: item.usage.tokens_inflight,
            limit: item.limits.tokens ?? t('common.operations.charity.unlimited'),
          })}
        </dd>
        <dt>{copy.inputTokens}</dt>
        <dd>
          {item.usage.input_tokens_used ?? '0'} + {item.usage.input_tokens_inflight ?? '0'} /{' '}
          {item.limits.input_tokens ?? t('common.operations.charity.unlimited')}
        </dd>
        <dt>{copy.outputTokens}</dt>
        <dd>
          {item.usage.output_tokens_used ?? '0'} + {item.usage.output_tokens_inflight ?? '0'} /{' '}
          {item.limits.output_tokens ?? t('common.operations.charity.unlimited')}
        </dd>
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
        {item.ended_reason ? (
          <>
            <dt>{t('common.operations.charity.endedReason')}</dt>
            <dd>
              {t(`common.operations.charity.endedReasonValue.${endedReasonKey[item.ended_reason]}`)}
            </dd>
          </>
        ) : null}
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
      {canMaintainDonationKey(donation, item) && !terminal ? (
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
                  <select
                    {...field}
                    value={draft.enabled === null ? '' : String(draft.enabled)}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        enabled: event.target.value === '' ? null : event.target.value === 'true',
                      })
                    }
                  >
                    <option value="">{t('common.operations.charity.leaveUnchanged')}</option>
                    <option value="true">{t('common.operations.charity.enableForCharity')}</option>
                    <option value="false">
                      {t('common.operations.charity.disableForCharity')}
                    </option>
                  </select>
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
                const expiresAt = effectiveExpiry(draft);
                if (expiresAt === undefined || keySettingsError(draft, item.authorized_expires_at))
                  return;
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
        <p className="muted">
          {t(
            terminal
              ? 'common.operations.charity.terminalKeyImmutable'
              : 'common.operations.charity.keyEditableAfterApproval',
          )}
        </p>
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
  useRateLimitRefresh(
    detail.data
      ? [
          detail.data.rate_limited_until,
          smartBackoffDeadline(detail.data.smart_backoff),
          ...serviceHealthDeadlines(detail.data.service_statuses),
        ]
      : [],
    () => detail.refetch({ throwOnError: true }),
  );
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
              {detail.isPending ? (
                <LoadingState />
              ) : detail.error ? (
                <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
              ) : detail.data ? (
                <Card key={`${modelID}:${detail.data.key_id}`}>
                  <p>{copy.shared}</p>
                  <p>
                    {copy.totalBindings}: {detail.data.binding_count}
                  </p>
                  <p>
                    {copy.visibleModels}:{' '}
                    {(detail.data.visible_models ?? [])
                      .map((model) => model.full_name)
                      .join(', ') || '—'}{' '}
                    {detail.data.visible_models_truncated ? copy.truncated : ''}
                  </p>
                  <dl className="nb-kv">
                    <dt>{copy.donorNote}</dt>
                    <dd>{detail.data.donation_note || '—'}</dd>
                    <dt>{copy.approvalNote}</dt>
                    <dd>{detail.data.approval_note ?? '—'}</dd>
                  </dl>
                  <DonationKeyEditor
                    accountId={accountId}
                    item={detail.data}
                    donation={{
                      id: detail.data.donation_id,
                      revision: detail.data.donation_revision,
                      status: detail.data.charity_state === 'pending' ? 'pending' : 'approved',
                    }}
                    role="steward"
                    refresh={refresh}
                    refreshLimits={async () => {
                      await refresh();
                      const current =
                        client.getQueryData<NonNullable<typeof detail.data>>(detailKey);
                      if (!current) throw new ApiError('not_found', 'Donation key not found.', 404);
                      return { item: current, donationRevision: current.donation_revision };
                    }}
                    onCapabilityLoss={onCapabilityLoss}
                  />
                  <DonationDiscoveryControl
                    role="steward"
                    target={{ donation_id: detail.data.donation_id, key_id: detail.data.key_id }}
                    onCapabilityLoss={onCapabilityLoss}
                  />
                  <DonationKeyModels
                    role="steward"
                    accountId={accountId}
                    donationId={detail.data.donation_id}
                    keyId={detail.data.key_id}
                    editable={
                      detail.data.charity_state !== 'ended' &&
                      detail.data.charity_state !== 'expired'
                    }
                    onCapabilityLoss={onCapabilityLoss}
                  />
                  <RecurringLimitsDisclosure
                    disabled={disabled}
                    role="steward"
                    accountId={accountId}
                    donationId={detail.data.donation_id}
                    keyId={detail.data.key_id}
                    readOnly={
                      detail.data.charity_state === 'ended' ||
                      detail.data.charity_state === 'expired'
                    }
                    onSaved={() => void refresh()}
                    onCapabilityLoss={onCapabilityLoss}
                  />
                </Card>
              ) : null}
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
        return { key, donation };
      }),
    retry: false,
  });
  const lost = isUnauthorized(detail.error) || isManagementForbidden(detail.error);
  useEffect(() => {
    if (lost && !(logReturnTo && isManagementForbidden(detail.error))) onCapabilityLoss?.();
  }, [lost, logReturnTo, detail.error, onCapabilityLoss]);
  const refresh = () =>
    client.invalidateQueries({ queryKey: charityKeys.root(role) }, { throwOnError: true });
  useRateLimitRefresh(
    detail.data
      ? [
          detail.data.key.rate_limited_until,
          smartBackoffDeadline(detail.data.key.smart_backoff),
          ...serviceHealthDeadlines(detail.data.key.service_statuses),
        ]
      : [],
    () => detail.refetch({ throwOnError: true }),
  );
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
      {detail.isPending ? (
        <LoadingState />
      ) : detail.error ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        <Card>
          <DonationKeyEditor
            key={detail.data.key.id}
            accountId={accountId}
            item={detail.data.key}
            donation={detail.data.donation}
            role={role}
            refresh={refresh}
            refreshLimits={async () => {
              await refresh();
              const current = client.getQueryData<NonNullable<typeof detail.data>>(detailKey);
              if (!current) throw new ApiError('not_found', 'Donation key not found.', 404);
              return { item: current.key, donationRevision: current.donation.revision };
            }}
            onCapabilityLoss={onCapabilityLoss}
          />
          <DonationDiscoveryControl
            role={role}
            target={{ donation_id: donationID, key_id: keyID }}
            disabled={
              !(detail.data.key.can_manage ?? detail.data.key.charity_state === 'available')
            }
            onCapabilityLoss={onCapabilityLoss}
          />
          <DonationKeyModels
            role={role}
            accountId={accountId}
            donationId={donationID}
            keyId={keyID}
            editable={
              detail.data.key.charity_state !== 'ended' &&
              detail.data.key.charity_state !== 'expired'
            }
            onCapabilityLoss={onCapabilityLoss}
          />
          <RecurringLimitsDisclosure
            disabled={disabled}
            role={role}
            accountId={accountId}
            donationId={donationID}
            keyId={keyID}
            readOnly={
              detail.data.key.charity_state === 'ended' ||
              detail.data.key.charity_state === 'expired'
            }
            onSaved={() => void refresh()}
            onCapabilityLoss={onCapabilityLoss}
          />
        </Card>
      )}
    </div>
  );
}
