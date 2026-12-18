import { donationEnded } from '@shared/operations/donationLifecycle';
import { refreshKeyLimits } from '@shared/operations/refreshKeyLimits';
import { TextSummary } from '../TextSummary';
import { DONATION_DISPLAY_STATUSES } from '@shared/operations/donationUses';
import { DonationStatusBadge } from '../UseSummary';
import { DonationSourceContext } from '../DonationSourceContext';
import { donationUseBatches } from '@shared/operations/useDonationUses';
import { DonationUseReviewResults, DonationUsesPanel } from '../DonationUsesPanel';
import { DonationKeyCatalogFold } from '../DonationKeyCatalogFold';
import type { UseReviewResult } from '@shared/operations/donationUses';
import type { ReviewedUseLabel } from '@shared/operations/donationUsesReview';
import { keyExpiryDeadline, keyHealthDeadlines } from '@shared/operations/resourceHealth';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { Card, EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import { DonationDetailState } from './DonationDetailState';
import {
  DataTable,
  TextFilterBar,
  RepeatedFilterError,
  Fold,
  MoreMenu,
  Segmented,
  Note,
  Button,
  OutcomeNote,
  Field,
  Fields,
  FormActions,
  Toggle,
} from '@shared/components/ui';
import {
  charityKeys,
  getManagedDonation,
  reviewManagedDonation,
  type CharityRole,
} from '@shared/operations/charity';
import { managementResourceID, validManagementSearch } from '@shared/operations/charityModelPages';
import {
  getManagedDonationKeysPage,
  getManagedDonationsPage,
  type ManagedDonationPageFilters,
  type ManagedDonationKeySummary,
} from '@shared/operations/donationPages';
import { PagePagination } from '@shared/operations/PagePagination';
import { useDetailNavigation } from '@shared/operations/useDetailNavigation';
import { useDonationKeyPage, useDonationKeyTarget } from '@shared/operations/useDonationKeyPage';
import { usePageResults } from '@shared/operations/usePageResults';
import { DonationKeyFinder, keyLayout } from '../DonationKeyList';
import { usePagePager } from '@shared/operations/usePagePager';
import { singleFilter, useSearchDraft } from '@shared/operations/useSearchDraft';
import { useSearchState } from '@shared/operations/useSearchState';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import {
  ApiError,
  isManagementForbidden,
  isTemporaryReadError,
  isUnauthorized,
} from '@shared/query/http';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useRetainedOperation } from '../../../admin/features/operations/useRetainedOperation';
import {
  charityCopyKey,
  charityStateKey,
  charityStatusKey,
  oneParam,
  reviewerRoleKey,
  samePageFamily,
  selectedID,
  snapshotPage,
  validText,
} from './managementFields';
import { DonationThanks } from '../DonationControlFacts';
import { DonationDiscoveryControl } from '../DonationDiscoveryControl';
import { DonationHandlingControl, DonationHandlingStatus } from '../DonationHandling';
import { DonationBindingWorkflow } from './DonationBindingWorkflow';
import { DonationPresetApply } from './DonationPresetApply';
import { donationHandlingStateKey } from '../donationHandlingCopy';
import { DonationKeyModels } from '../DonationKeyModels';
import { FailureResetControl } from '../FailureResetControl';
import { keyResetChoice } from '../failureResetChoice';
import { KeyLimitSummary } from '../KeyRoutingLimits';
import { useSnapshotRefresh } from '@shared/operations/useSnapshotRefresh';
import { useReviewTime } from './useReviewTime';
import { useRegisteredCopy } from '@shared/i18n/useRegisteredCopy';
import { MarkdownText } from '../MarkdownText';
import { RecurringLimitsDisclosure } from '../RecurringLimitsDisclosure';
import { DonationKeyEditor, KeyExpiryEditor, KeyQuotaFields } from './CharityKeyOperations';
import {
  canMaintainDonationKey,
  managedKeyEnded,
  keySettingsBody,
  keySettingsDraft,
  keySettingsError,
  type KeySettingsDraft,
  type KeySettingsValidation,
  type ManagedDonation,
} from './donationKeyDraft';

const reviewDecisionCopy = {
  approve: 'common.operations.charity.decision.approve',
  reject: 'common.operations.charity.decision.reject',
  force_reject: 'common.operations.charity.decision.force_reject',
} as const satisfies Record<NonNullable<ManagedDonation['review_result']>['decision'], string>;
const approvalOriginCopy = {
  none: 'common.donationReview.origin.none',
  auto: 'common.donationReview.origin.auto',
  manual: 'common.donationReview.origin.manual',
  unknown: 'common.donationReview.origin.unknown',
} as const;
const forceUnavailableCopy: Record<string, string> = {
  not_automatically_approved: 'common.donationReview.unavailable.manual',
  approval_origin_unknown: 'common.donationReview.unavailable.unknown',
  review_material_unavailable: 'common.donationReview.materialUnavailable',
  not_approved: 'common.donationReview.unavailable.notApproved',
};
type DonationReviewInput = {
  revision: string;
  decision: 'approve' | 'reject' | 'force_reject';
  reason: string;
  settings: Record<
    string,
    ReturnType<typeof keySettingsBody> & { expected_review_revision?: string }
  >;
};

interface DonationDetailProps {
  navigationReady: boolean;
  item: ManagedDonation;
  role: CharityRole;
  accountId: string;
  busy: boolean;
  refresh: () => Promise<unknown>;
  onCapabilityLoss?: () => void;
  onReviewed?: (result: ManagedDonation) => void;
  onUsesReviewed?: (results: UseReviewResult[], labels: ReviewedUseLabel[]) => void;
  onPendingChange?: (pending: boolean) => void;
  reviewRefresh?: () => Promise<unknown>;
}

function DonationDetail(props: DonationDetailProps) {
  const [reviewPending, setReviewPending] = useState(false);
  const { onPendingChange } = props;
  useEffect(() => {
    onPendingChange?.(reviewPending);
    return () => onPendingChange?.(false);
  }, [onPendingChange, reviewPending]);
  const [params] = useSearchState();
  return (
    <div className="nb-stack">
      {!selectedID(params, 'binding_key') ? (
        <DonationReview key={props.item.id} {...props} onPendingChange={setReviewPending} />
      ) : null}
      <DonationKeyPages
        navigationReady={props.navigationReady}
        disabled={props.busy || reviewPending}
        item={props.item}
        role={props.role}
        accountId={props.accountId}
        refresh={props.refresh}
        onCapabilityLoss={props.onCapabilityLoss}
      />
    </div>
  );
}

function DonationReview({
  item,
  role,
  accountId,
  busy,
  refresh,
  reviewRefresh,
  onCapabilityLoss,
  onPendingChange,
  onReviewed,
  onUsesReviewed,
}: DonationDetailProps & {
  onPendingChange: (pending: boolean) => void;
}) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const { t: reviewDecision } = useRegisteredCopy(reviewDecisionCopy);
  const reviewPager = usePagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'donation-review-keys',
    scopeKey: `${accountId}:${item.id}`,
  });
  const reviewPage = snapshotPage(item.keys, reviewPager.page, reviewPager.pageSize);
  const legacyPendingReview =
    !item.use_summary && item.status === 'pending' && !item.can_force_reject;
  const [pendingDecision, setPendingDecision] = useState<'approve' | 'reject'>('approve');
  const decision = legacyPendingReview ? pendingDecision : 'force_reject';
  const [reason, setReason] = useState('');
  const [useReviewPending, setUseReviewPending] = useState(false);
  const [forceConfirmation, setForceConfirmation] = useState(false);
  const [keys, setKeys] = useState<Record<string, KeySettingsDraft>>(() =>
    legacyPendingReview
      ? Object.fromEntries(item.keys.map((key) => [key.id, keySettingsDraft(key)]))
      : {},
  );
  const review = useRetainedOperation<DonationReviewInput, ManagedDonation>(
    (input, key) =>
      reviewManagedDonation(
        role,
        item.id,
        input.decision !== 'approve'
          ? { decision: input.decision, expected_revision: input.revision, reason: input.reason }
          : {
              decision: 'approve',
              expected_revision: input.revision,
              reason: input.reason,
              key_settings: Object.entries(input.settings).map(([id, settings]) => ({
                donation_key_id: id,
                ...settings,
              })),
            },
        key,
      ),
    async (_input, _error, context) => {
      context.assertCurrent();
      return (reviewRefresh ?? refresh)();
    },
    charityKeys.root(role),
  );
  useEffect(() => {
    onPendingChange(review.isPending || useReviewPending);
    return () => onPendingChange(false);
  }, [onPendingChange, review.isPending, useReviewPending]);
  useEffect(() => {
    if (onReviewed && review.outcome === 'confirmed' && review.data) onReviewed(review.data);
  }, [onReviewed, review.outcome, review.data]);
  const owner = item.owner;
  let validationError:
    KeySettingsValidation | 'reviewReason' | 'completeSettings' | 'reviewMaterial' | null = null;
  if (!validText(reason.trim(), 1_024, true)) {
    validationError = 'reviewReason';
  } else if (decision === 'approve') {
    if (
      item.keys.some(
        (entry) =>
          keys[entry.id]?.enabled &&
          entry.review?.required &&
          (!entry.review.material_available || !entry.review.revision),
      )
    ) {
      validationError = 'reviewMaterial';
    } else if (item.keys.length === 0 || item.keys.some((entry) => !keys[entry.id])) {
      validationError = 'completeSettings';
    } else {
      validationError =
        item.keys
          .map((entry) => keySettingsError(keys[entry.id], entry.authorized_expires_at))
          .find((error): error is KeySettingsValidation => error !== null) ?? null;
    }
  }
  const capabilityLost = isUnauthorized(review.error) || isManagementForbidden(review.error);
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
  if (onReviewed && review.isSuccess)
    return (
      <Card>
        {review.outcome !== 'confirmed' && (
          <Note tone="ok">
            {t('common.pendingReviews.saved', {
              status: t(charityStatusKey(role, review.data?.status ?? 'pending')),
            })}
          </Note>
        )}
        {review.refreshError ? (
          <OutcomeNote
            outcome={{ kind: 'savedRefreshFailed', recheck: () => void review.refresh() }}
          />
        ) : null}
      </Card>
    );
  return (
    <fieldset className="nb-stack nb-unframed" disabled={busy || review.isPending}>
      <Card>
        <h3>{t('common.donationReview.title')}</h3>
        {item.use_summary ? (
          <DonationUsesPanel
            role={role}
            accountId={accountId}
            donationId={item.id}
            donationRevision={item.revision}
            reviewable={
              (item.status === 'pending' || item.status === 'approved') &&
              item.use_summary.pending !== '0'
            }
            onReviewed={onUsesReviewed}
            onPendingChange={setUseReviewPending}
          />
        ) : null}
        <DonationHandlingControl
          donationID={item.id}
          role={role}
          handling={item.handling}
          refresh={refresh}
          onCapabilityLoss={onCapabilityLoss}
        />
        <div className="nb-toolbar">
          <DonationStatusBadge
            status={item.status}
            summary={item.use_summary}
            endReasons={item.keys.map((key) => key.ended_reason)}
          />
          {item.status !== 'pending' ? (
            <span>{t(approvalOriginCopy[item.first_approval_origin ?? 'unknown'])}</span>
          ) : null}
        </div>
        <dl className="nb-kv">
          <dt>{t('common.operations.charity.owner')}</dt>
          <dd>
            {owner ? owner.display_name : t('common.operations.charity.deidentified')}
            {owner
              ? ` · ${owner.discord_id ?? t('common.operations.charity.discordDetached')}`
              : ''}
          </dd>
          <dt>{t('common.operations.charity.donorDescription')}</dt>
          <dd>
            <MarkdownText>
              {item.description || t('common.operations.charity.noDescription')}
            </MarkdownText>
            <DonationThanks value={item.discord_public_thanks} />
          </dd>
          <dt>{t('common.operations.charity.createdUpdated')}</dt>
          <dd>
            {formatDateTime(item.created_at)} / {formatDateTime(item.updated_at)}
          </dd>
          {item.review_result ? (
            <>
              <dt>{t('common.operations.charity.review')}</dt>
              <dd>
                {reviewDecision(item.review_result.decision)} · {item.review_result.reason} ·{' '}
                {formatDateTime(item.review_result.reviewed_at)}
              </dd>
            </>
          ) : null}
          <dt>{t('common.operations.charity.reviewer')}</dt>
          <dd>
            {item.reviewer
              ? `${t(reviewerRoleKey(item.reviewer.role))} · ${item.reviewer.user_id ?? t('common.operations.charity.deidentified')}`
              : t('common.operations.charity.notReviewed')}
          </dd>
        </dl>
      </Card>
      {!item.can_force_reject &&
      item.force_reject_unavailable_reason !== 'not_approved' &&
      item.force_reject_unavailable_reason ? (
        <p role="note">
          {t(
            forceUnavailableCopy[item.force_reject_unavailable_reason] ??
              'common.donationReview.unavailable.unknown',
          )}
        </p>
      ) : null}
      {legacyPendingReview || item.can_force_reject ? (
        <Card>
          <h3>
            {t(
              legacyPendingReview
                ? 'common.operations.charity.pendingReviewTitle'
                : 'common.donationReview.forceTitle',
            )}
          </h3>
          <p>
            {t(
              legacyPendingReview
                ? 'common.operations.charity.pendingReviewBody'
                : 'common.donationReview.forceHelp',
            )}
          </p>
          <Fields>
            <Field label={t('common.operations.charity.decisionLabel')} size="short">
              {(field) => (
                <select
                  {...field}
                  value={decision}
                  onChange={(event) => {
                    setPendingDecision(event.target.value as typeof pendingDecision);
                  }}
                >
                  {legacyPendingReview ? (
                    <>
                      <option value="approve">
                        {t('common.operations.charity.decision.approve')}
                      </option>
                      <option value="reject">
                        {t('common.operations.charity.decision.reject')}
                      </option>
                    </>
                  ) : (
                    <option value="force_reject">{t('common.donationReview.forceTitle')}</option>
                  )}
                </select>
              )}
            </Field>
            <Field label={t('common.operations.charity.reason')} size="long">
              {(field) => (
                <input
                  {...field}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              )}
            </Field>
          </Fields>
          {decision === 'approve' ? (
            <div className="nb-stack">
              {reviewPage.data.map((entry) => {
                const draft = keys[entry.id];
                return (
                  <section key={entry.id} className="nb-subcard">
                    <h4>
                      {entry.display_head}…{entry.display_tail} · {entry.safe_source.base_url}
                    </h4>
                    <DonationSourceContext source={entry.safe_source} />
                    {entry.review?.required ? (
                      <p role="note">
                        {t(
                          entry.review.material_available
                            ? 'common.donationReview.required'
                            : 'common.donationReview.materialUnavailable',
                        )}
                      </p>
                    ) : null}
                    <KeyLimitSummary
                      concurrency={entry.max_concurrency}
                      rpm={entry.max_rpm}
                      queue={entry}
                      readOnly
                    />
                    <p>{t('common.operations.charity.embeddingQuotaHelp')}</p>
                    <Fold
                      title={t('common.operations.charity.quotaReserve', {
                        defaultValue: 'Quota and reserve',
                      })}
                    >
                      <KeyQuotaFields
                        value={draft}
                        onChange={(next) =>
                          setKeys((current) => ({
                            ...current,
                            [entry.id]: { ...current[entry.id], ...next },
                          }))
                        }
                      />
                    </Fold>
                    <Fields>
                      <Field label={t('common.operations.charity.safeNote')} size="long">
                        {(field) => (
                          <input
                            {...field}
                            value={draft.safe_note}
                            onChange={(event) =>
                              setKeys({
                                ...keys,
                                [entry.id]: { ...draft, safe_note: event.target.value },
                              })
                            }
                          />
                        )}
                      </Field>
                      <KeyExpiryEditor
                        station={role === 'admin' ? 'admin' : 'steward'}
                        draft={draft}
                        authorizedExpiresAt={entry.authorized_expires_at}
                        onChange={(update) =>
                          setKeys((current) => ({
                            ...current,
                            [entry.id]: { ...current[entry.id], ...update(current[entry.id]) },
                          }))
                        }
                      />
                      <Toggle
                        disabled={busy || review.isPending}
                        label={t('common.operations.charity.enableForCharity')}
                        checked={draft.enabled}
                        onChange={(enabled) =>
                          setKeys({ ...keys, [entry.id]: { ...draft, enabled } })
                        }
                      />
                    </Fields>
                  </section>
                );
              })}
              <PagePagination
                metadata={reviewPage.pagination}
                requestedPage={reviewPager.page}
                onPageChange={reviewPager.setPage}
                onPageSizeChange={reviewPager.setPageSize}
                busy={review.isPending}
              />
            </div>
          ) : null}
          {validationError && reason.length > 0 ? (
            <p className="field-error" role="alert">
              {t(
                validationError === 'reviewMaterial'
                  ? 'common.donationReview.materialUnavailable'
                  : `common.operations.charity.validation.${validationError}`,
              )}
            </p>
          ) : null}
          {review.error ? <ErrorState error={review.error} /> : null}
          {review.outcome === 'unknown' ? (
            <p role="status">{t('common.donationReview.unknown')}</p>
          ) : null}
          {review.outcome === 'unknown' && review.variables ? (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              onClick={() => review.variables && review.mutate(review.variables)}
            >
              {t('common.donationReview.retrySame')}
            </button>
          ) : null}
          {review.refreshError ? (
            <ErrorState error={review.refreshError} onRetry={() => void review.refresh()} />
          ) : null}
          {/* Stays at the bottom of the screen while a long key list is reviewed. */}
          <div className="charity-review-actions">
            <FormActions>
              <button
                className={
                  decision !== 'approve' ? 'nb-btn nb-btn--danger' : 'nb-btn nb-btn--primary'
                }
                type="button"
                disabled={
                  !reason.trim() ||
                  review.isPending ||
                  review.outcome === 'unknown' ||
                  Boolean(validationError)
                }
                onClick={() => {
                  if (decision === 'force_reject') {
                    setForceConfirmation(true);
                    return;
                  }
                  if (
                    !validText(reason.trim(), 1024, true) ||
                    (decision === 'approve' &&
                      item.keys.some(
                        (entry) =>
                          !keys[entry.id] ||
                          keySettingsError(keys[entry.id], entry.authorized_expires_at),
                      ))
                  )
                    return;
                  review.mutate({
                    revision: item.revision,
                    decision,
                    reason: reason.trim(),
                    settings:
                      decision === 'approve'
                        ? Object.fromEntries(
                            item.keys.map((entry) => [
                              entry.id,
                              {
                                ...keySettingsBody(keys[entry.id]),
                                ...(keys[entry.id].enabled &&
                                entry.review?.required &&
                                entry.review.revision
                                  ? { expected_review_revision: entry.review.revision }
                                  : {}),
                              },
                            ]),
                          )
                        : {},
                  });
                }}
              >
                {t(
                  decision === 'force_reject'
                    ? 'common.donationReview.forceTitle'
                    : charityCopyKey(role, decision === 'approve' ? 'approve' : 'reject'),
                )}
              </button>
            </FormActions>
          </div>
          <ConfirmDialog
            open={forceConfirmation}
            title={t('common.donationReview.forceTitle')}
            description={
              <>
                <p>
                  {owner?.display_name ?? t('common.operations.charity.deidentified')} ·{' '}
                  {item.description}
                </p>
                <p>{t('common.donationReview.forceHelp')}</p>
                <p>
                  {t('common.operations.charity.reason')}: {reason.trim()}
                </p>
              </>
            }
            confirmLabel={t('common.donationReview.forceTitle')}
            confirmDisabled={
              Boolean(validationError) || !item.can_force_reject || review.outcome === 'unknown'
            }
            busy={review.isPending}
            danger
            onCancel={() => setForceConfirmation(false)}
            onConfirm={() => {
              if (validationError || !item.can_force_reject || review.outcome === 'unknown') return;
              review.mutate(
                {
                  revision: item.revision,
                  decision: 'force_reject',
                  reason: reason.trim(),
                  settings: {},
                },
                { onSuccess: () => setForceConfirmation(false) },
              );
            }}
          />
        </Card>
      ) : null}
    </fieldset>
  );
}

function DonationKeyPages({
  navigationReady,
  item,
  disabled = false,
  role,
  accountId,
  refresh,
  onCapabilityLoss,
}: {
  disabled?: boolean;
  navigationReady: boolean;
  item: ManagedDonation;
  role: CharityRole;
  accountId: string;
  refresh: () => Promise<unknown>;
  onCapabilityLoss?: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [params, setParams] = useSearchState();
  const [bindingSnapshot, setBindingSnapshot] = useState<ManagedDonationKeySummary | null>(null);
  const bindingKey = selectedID(params, 'binding_key');
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'managed-donation-keys',
    scopeKey: `${accountId}:${item.id}`,
    pageParam: 'donation_keys_page',
    pageSizeParam: 'donation_keys_page_size',
    clearOnWindowChange: 'donation_key',
  });
  const lookup = useDonationKeyPage(item.keys, pager);
  const { page, focusKey } = lookup;
  const results = usePageResults(t('common.operations.charity.donationKeys'));
  const queryKey = [
    ...charityKeys.root(role),
    'key-pages',
    accountId,
    item.id,
    page,
    pager.pageSize,
  ] as const;
  const keys = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      getManagedDonationKeysPage(role, item.id, page, pager.pageSize, signal),
    retry: false,
    placeholderData: (previous, query) =>
      samePageFamily(query?.queryKey, queryKey) ? previous : undefined,
  });
  const capabilityLost = isManagementForbidden(keys.error) || isUnauthorized(keys.error);
  useSnapshotRefresh(keys, keys.data?.data.flatMap(keyHealthDeadlines) ?? []);
  useEffect(() => {
    if (capabilityLost) onCapabilityLoss?.();
  }, [capabilityLost, onCapabilityLoss]);
  const batches = donationUseBatches(
    (keys.data?.data ?? [])
      .filter((key) => !managedKeyEnded(key, item.status))
      .map((key) => key.id),
  );
  const staleRevision = keys.data?.data.some((key) => key.donation_revision !== item.revision);
  const maintenanceScopeRequired = keys.data?.data.some((key) => key.maintenance_scope_required);
  const { resultsRef, missing, targetFor } = useDonationKeyTarget(lookup, keys, {
    ready: navigationReady,
    enabled: !bindingKey && item.keys.length > 1,
  });
  const bindingItem =
    keys.data?.data.find((key) => key.key_id === bindingKey) ??
    (bindingSnapshot?.key_id === bindingKey ? bindingSnapshot : null);
  if (capabilityLost)
    return (
      <p className="field-error" role="alert">
        {t('common.operations.charity.accessLost')}
      </p>
    );
  if (keys.error && !isTemporaryReadError(keys.error))
    return (
      <div {...results} ref={resultsRef}>
        <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />
      </div>
    );
  if (bindingItem && canMaintainDonationKey(item, bindingItem))
    return (
      <DonationBindingWorkflow
        key={`${item.id}:${bindingItem.key_id}`}
        role={role}
        accountId={accountId}
        item={bindingItem}
        initialTarget={selectedID(params, 'binding_target')}
        onCapabilityLoss={onCapabilityLoss}
        onBack={() =>
          setParams((current) => {
            const next = new URLSearchParams(current);
            next.delete('binding_key');
            next.delete('binding_target');
            next.delete('binding_use');
            next.delete('binding_service');
            return next;
          })
        }
        onCreate={() =>
          setParams((current) => {
            const next = new URLSearchParams(current);
            next.set('charity_section', 'models');
            next.set('model_workspace', 'new');
            next.set('binding_donation', item.id);
            next.set('binding_key', bindingItem.key_id);
            next.delete('charity_model');
            return next;
          })
        }
      />
    );
  return (
    <Card>
      <h3>{t('common.operations.charity.donationKeys')}</h3>
      {item.use_summary ? (
        <p className="nb-sub">{t('common.connections.legacyKeyHealth')}</p>
      ) : null}
      {maintenanceScopeRequired ? (
        <Note>{t('common.donationHistory.maintenanceScope')}</Note>
      ) : null}
      <DonationKeyFinder
        onChoose={lookup.choose}
        entries={item.keys.map((key) => ({
          id: key.id,
          head: key.display_head,
          tail: key.display_tail,
          note: key.safe_note,
          source:
            key.safe_source.kind === 'mainstream'
              ? `${key.safe_source.name} · ${key.safe_source.base_url}`
              : key.safe_source.base_url,
        }))}
      />
      <DonationDiscoveryControl
        key={`discovery:${role}:${accountId}:${item.id}`}
        role={role}
        target={{ donation_id: item.id }}
        disabled={
          donationEnded(item.status) ||
          keys.isFetching ||
          Boolean(keys.error) ||
          staleRevision ||
          maintenanceScopeRequired
        }
        onCapabilityLoss={onCapabilityLoss}
      />
      {keys.data ? (
        <FailureResetControl
          key={`${role}:${accountId}:${item.id}`}
          role={role}
          selection={{ view: 'donation_keys', donation_id: item.id }}
          disabled={
            donationEnded(item.status) ||
            keys.isFetching ||
            Boolean(keys.error) ||
            staleRevision ||
            maintenanceScopeRequired
          }
          onCapabilityLoss={onCapabilityLoss}
          choices={keys.data.data.map((key) => keyResetChoice(key, t, item.status))}
        />
      ) : null}
      <div {...results} ref={resultsRef}>
        {missing ? (
          <p className="inline-notice">{t('common.operations.charity.selectedKeyMissing')}</p>
        ) : null}
        {keys.isPending ? (
          <LoadingState />
        ) : keys.error ? (
          <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />
        ) : null}
        {staleRevision ? (
          <div role="status">
            <p>{t('common.operations.charity.changedWhileReading')}</p>
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              onClick={() => void refresh()}
            >
              {t('common.refresh')}
            </button>
          </div>
        ) : null}
        {keys.data ? (
          <>
            <fieldset
              className="nb-stack nb-unframed"
              disabled={keys.isFetching || Boolean(keys.error) || staleRevision}
            >
              {keys.data.data.map((key) => (
                <section
                  className={key.id === focusKey ? 'nb-subcard is-selected' : 'nb-subcard'}
                  key={key.id}
                >
                  <DonationKeyEditor
                    target={targetFor(key.id)}
                    layout={keyLayout(item.keys.length, keys.data.data.length)}
                    binding={
                      canMaintainDonationKey(item, key) ? (
                        <Button
                          type="button"
                          variant="primary"
                          onClick={() => {
                            setBindingSnapshot(key);
                            setParams((current) => {
                              const next = new URLSearchParams(current);
                              next.set('donation_key', key.id);
                              next.set('binding_key', key.key_id);
                              next.delete('binding_target');
                              return next;
                            });
                          }}
                        >
                          {t(
                            key.can_manage === undefined
                              ? 'common.workflow.bindThisKey'
                              : 'common.connections.modelsAndBindings',
                          )}
                        </Button>
                      ) : null
                    }
                    useBatch={batches.get(key.id)}
                    key={key.id}
                    accountId={accountId}
                    item={key}
                    // A summary can advance while the key page still holds its previous values.
                    donation={{ id: item.id, status: item.status, revision: key.donation_revision }}
                    role={role}
                    refresh={refresh}
                    refreshLimits={async (reason) => {
                      const detailKey = [...charityKeys.donation(role, item.id), accountId];
                      if (!(await refreshKeyLimits(client, role, reason, [detailKey, queryKey])))
                        return null;
                      const current = client
                        .getQueryData<NonNullable<typeof keys.data>>(queryKey)
                        ?.data.find((entry) => entry.id === key.id);
                      if (!current) throw new ApiError('not_found', 'Donation key not found.', 404);
                      const latest = client.getQueryData<ManagedDonation>(detailKey);
                      if (current.donation_revision !== latest?.revision)
                        throw new ApiError(
                          'service_unavailable',
                          'Donation details changed during the read.',
                          503,
                        );
                      return { item: current, donationRevision: current.donation_revision };
                    }}
                    onCapabilityLoss={onCapabilityLoss}
                  >
                    <DonationKeyCatalogFold
                      role={role}
                      accountId={accountId}
                      donationId={item.id}
                      keyId={key.id}
                      onCapabilityLoss={onCapabilityLoss}
                    />
                    {!key.maintenance_scope_required ? (
                      <>
                        <DonationKeyModels
                          role={role}
                          accountId={accountId}
                          donationId={item.id}
                          keyId={key.id}
                          editable={!managedKeyEnded(key, item.status)}
                          onCapabilityLoss={onCapabilityLoss}
                        />
                        <DonationDiscoveryControl
                          key={`discovery:${role}:${accountId}:${key.id}`}
                          role={role}
                          target={{ donation_id: item.id, key_id: key.id }}
                          disabled={managedKeyEnded(key, item.status)}
                          onCapabilityLoss={onCapabilityLoss}
                        />
                        <RecurringLimitsDisclosure
                          disabled={
                            disabled || keys.isFetching || Boolean(keys.error) || staleRevision
                          }
                          accountId={accountId}
                          role={role}
                          donationId={item.id}
                          keyId={key.id}
                          label={t('common.operations.charity.keyHeading', {
                            id: key.id,
                            head: key.display_head,
                            tail: key.display_tail,
                          })}
                          readOnly={managedKeyEnded(key, item.status)}
                          onSaved={() => {
                            void refresh();
                          }}
                          onCapabilityLoss={onCapabilityLoss}
                        />
                      </>
                    ) : null}
                  </DonationKeyEditor>
                </section>
              ))}
            </fieldset>
          </>
        ) : null}
      </div>
      {keys.data ? (
        <PagePagination
          resultsId={results.id}
          metadata={keys.data.pagination}
          requestedPage={page}
          onPageChange={pager.setPage}
          onPageSizeChange={pager.setPageSize}
          busy={keys.isFetching}
        />
      ) : null}
    </Card>
  );
}

function validDonorDiscord(value: string): boolean {
  return !value || /^[1-9][0-9]{0,19}$/.test(value);
}

function NextPendingReview({
  findNext,
  onSelect,
}: {
  findNext: (signal: AbortSignal) => Promise<string | undefined>;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  const request = useRef<AbortController | null>(null);
  const [error, setError] = useState<unknown>();
  const [status, setStatus] = useState<'idle' | 'pending' | 'empty'>('idle');
  useLayoutEffect(() => () => request.current?.abort(), []);
  const openNext = async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setStatus('pending');
    setError(undefined);
    try {
      const id = await findNext(controller.signal);
      if (controller.signal.aborted) return;
      setStatus(id ? 'idle' : 'empty');
      if (id) onSelect(id);
    } catch (error) {
      if (controller.signal.aborted) return;
      setError(error);
      setStatus('idle');
    }
  };
  return (
    <>
      <Button disabled={status === 'pending'} onClick={() => void openNext()}>
        {t('common.governance.nextPending')}
      </Button>
      {error ? <ErrorState error={error} onRetry={() => void openNext()} /> : null}
      {status === 'empty' && <Note>{t('common.noResultsBody')}</Note>}
    </>
  );
}

export function DonationsPanel({
  role,
  accountId,
  onCapabilityLoss,
}: {
  role: CharityRole;
  accountId: string;
  onCapabilityLoss?: () => void;
}) {
  const { t } = useTranslation();
  const [batch, setBatch] = useState<'discovery' | 'reset' | null>(null);
  const [receipt, setReceipt] = useState<ManagedDonation | null>(null);
  const [useReceipt, setUseReceipt] = useState<{
    donationId: string;
    results: UseReviewResult[];
    labels: ReviewedUseLabel[];
  } | null>(null);
  const [reviewPending, setReviewPending] = useState(false);
  const resetBatchRef = useRef<HTMLDivElement>(null);
  const client = useQueryClient();
  const [searchParams, setSearchParams] = useSearchState();
  const rawHandling = singleFilter(searchParams, 'handling');
  const handling =
    rawHandling && ['pending', 'processed', 'legacy', 'closed'].includes(rawHandling)
      ? rawHandling
      : '';
  const rawStatus = singleFilter(searchParams, 'donation_status');
  const status =
    rawStatus &&
    (rawStatus === 'any_pending' ||
      (DONATION_DISPLAY_STATUSES as readonly string[]).includes(rawStatus))
      ? rawStatus
      : '';
  const rawSort = singleFilter(searchParams, 'donation_sort');
  const sort = rawSort === 'newest' ? 'newest' : 'oldest';
  const invalidSort = rawSort !== '' && rawSort !== sort;
  const invalidHandling = rawHandling !== handling;
  const invalidStatus = rawStatus !== status;
  const invalidChoice = invalidSort || invalidHandling || invalidStatus;
  const formatDateTime = useDateTimeFormatter();
  const rawQuery = singleFilter(searchParams, 'q');
  const rawUser = singleFilter(searchParams, 'donor_user_id');
  const rawDiscord = singleFilter(searchParams, 'donor_discord_id');
  const query = rawQuery ?? '';
  const userID = rawUser ?? '';
  const discordID = rawDiscord ?? '';
  const queryValid = rawQuery !== null && validManagementSearch(query);
  const userValid = rawUser !== null && (!userID || managementResourceID(userID));
  const discordValid = rawDiscord !== null && validDonorDiscord(discordID);
  const filtersValid = !invalidChoice && userValid && discordValid && queryValid;
  const selected = selectedID(searchParams, 'donation_id');
  const binding = Boolean(selected && selectedID(searchParams, 'binding_key'));
  const [queryDraft, setQueryDraft] = useSearchDraft(rawQuery);
  const [userDraft, setUserDraft] = useSearchDraft(rawUser, 'donor_user_id');
  const [discordDraft, setDiscordDraft] = useSearchDraft(rawDiscord, 'donor_discord_id');
  const pendingIdentity = userID !== userDraft || discordID !== discordDraft;
  const pendingSearch = query !== queryDraft || pendingIdentity;
  const canSelect = filtersValid && !pendingSearch;
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'managed-donations',
    scopeKey: accountId,
    pageParam: 'donations_page',
    pageSizeParam: 'donations_page_size',
  });
  // A shortcut changes its own fields only. Never clear a second error or
  // silently submit a partially entered search when switching queues.
  const updateFilters = (
    changes: Partial<
      Record<
        | 'handling'
        | 'donation_status'
        | 'q'
        | 'donor_user_id'
        | 'donor_discord_id'
        | 'donation_sort',
        string
      >
    >,
  ) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const [name, value] of Object.entries(changes)) {
        if (value) next.set(name, value);
        else next.delete(name);
      }
      next.set('donations_page', '1');
      return next;
    });
  };
  const resetFilters = () => {
    setQueryDraft('');
    setUserDraft('');
    setDiscordDraft('');
    updateFilters({
      handling: '',
      q: '',
      donation_status: '',
      donor_user_id: '',
      donor_discord_id: '',
      ...(invalidSort && { donation_sort: '' }),
    });
  };
  const choiceError = t('common.invalidFilterChoice');
  const choicePrompt = (
    <option value="invalid" disabled>
      {t('common.chooseFilter')}
    </option>
  );
  const userError =
    rawUser === null && !userDraft ? (
      <RepeatedFilterError onClear={() => updateFilters({ donor_user_id: '' })} />
    ) : !userDraft || managementResourceID(userDraft) ? undefined : /^[1-9][0-9]*$/.test(
        userDraft,
      ) ? (
      t('common.donationHistory.donorUserRange')
    ) : (
      t('common.donationHistory.invalidDonorUser')
    );
  const discordError =
    rawDiscord === null && !discordDraft ? (
      <RepeatedFilterError onClear={() => updateFilters({ donor_discord_id: '' })} />
    ) : validDonorDiscord(discordDraft) ? undefined : (
      t('common.donationHistory.invalidDonorDiscord')
    );
  const setSelected = (id: string) => {
    if (id) remember();
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (id) next.set('donation_id', id);
      else next.delete('donation_id');
      for (const name of [
        'donation_key',
        'donation_keys_page',
        'donation_keys_page_size',
        'binding_donation',
        'binding_key',
        'binding_target',
      ])
        next.delete(name);
      const from = oneParam(current, 'donation_from');
      if (!id && (from === 'sources' || from === 'models')) next.set('charity_section', from);
      next.delete('donation_from');
      return next;
    });
  };
  useEffect(() => {
    if (!searchParams.has('donation_id') || selected) return;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('donation_id');
        return next;
      },
      { replace: true },
    );
  }, [selected, searchParams, setSearchParams]);
  const listKey = [
    ...charityKeys.root(role),
    'donation-pages',
    accountId,
    status,
    handling,
    query,
    userID,
    discordID,
    sort,
    pager.page,
    pager.pageSize,
  ] as const;
  const list = useQuery({
    queryKey: listKey,
    enabled: filtersValid,
    queryFn: ({ signal }) =>
      getManagedDonationsPage(
        role,
        {
          review_status: status,
          sort: sort === 'newest' ? sort : undefined,
          handling,
          q: query,
          user_id: userID,
          discord_id: discordID,
        } as ManagedDonationPageFilters,
        pager.page,
        pager.pageSize,
        signal,
      ),
    retry: false,
    placeholderData: (previous, previousQuery) =>
      samePageFamily(previousQuery?.queryKey, listKey) ? previous : undefined,
  });
  const detail = useQuery({
    queryKey: [...charityKeys.donation(role, selected), accountId],
    queryFn: ({ signal }) => getManagedDonation(role, selected, signal),
    enabled: Boolean(selected),
    retry: false,
  });
  const listReady = !filtersValid || (!list.isPending && !list.isFetching);
  const navigationReady = listReady && (!selected || (!detail.isPending && !detail.isFetching));
  const requestedKey = selectedID(searchParams, 'donation_key');
  const keyDestination =
    !binding &&
    !detail.error &&
    detail.data &&
    detail.data.keys.length > 1 &&
    detail.data.keys.some((key) => key.id === requestedKey);
  const { listRef, detailRef, remember } = useDetailNavigation(
    selected,
    navigationReady && keyDestination ? 'nested' : navigationReady,
  );
  const capabilityLost =
    isManagementForbidden(list.error) || isUnauthorized(list.error) || isUnauthorized(detail.error);
  useSnapshotRefresh(list, binding ? [] : [list.data?.refreshAt]);
  useSnapshotRefresh(
    detail,
    detail.data?.keys.map((key) => keyExpiryDeadline(key.charity_state, key.expires_at)) ?? [],
  );
  const hasWaitingRows =
    filtersValid &&
    !binding &&
    list.data?.data.some(
      (row) => row.review_submitted_at !== undefined || row.status === 'pending',
    );
  const now = useReviewTime(list.data?.serverNow, list.dataUpdatedAt, !!hasWaitingRows);
  const reviewedTargetUnavailable =
    useReceipt?.donationId === selected &&
    (isManagementForbidden(detail.error) ||
      (detail.error instanceof ApiError && detail.error.status === 404));
  useEffect(() => {
    if (capabilityLost) onCapabilityLoss?.();
  }, [capabilityLost, onCapabilityLoss]);
  const refresh = () =>
    client.invalidateQueries({ queryKey: charityKeys.root(role) }, { throwOnError: true });
  const refreshReviewList = () =>
    client.invalidateQueries(
      { queryKey: [...charityKeys.root(role), 'donation-pages', accountId] },
      { throwOnError: true },
    );
  if (capabilityLost) {
    return (
      <Card>
        <p className="field-error" role="alert">
          {t('common.operations.charity.accessLost')}
        </p>
      </Card>
    );
  }
  const reviewReceipt = (
    <>
      {receipt ? (
        <Note tone="ok">
          {t('common.pendingReviews.saved', { status: t(charityStatusKey(role, receipt.status)) })}
        </Note>
      ) : null}
      {useReceipt ? (
        <DonationUseReviewResults
          results={useReceipt.results}
          labels={useReceipt.labels}
          configurationStatus={(label) => {
            if (useReceipt.donationId !== selected || detail.isFetching) return undefined;
            if (reviewedTargetUnavailable) return 'denied';
            if (detail.error || !detail.data) return undefined;
            const key = detail.data.keys.find((row) => row.id === label.donation_key_id);
            return key && canMaintainDonationKey(detail.data, key) ? 'available' : 'denied';
          }}
          onConfigure={(label) =>
            setSearchParams((current) => {
              const next = new URLSearchParams(current);
              next.set('donation_id', useReceipt.donationId);
              next.set('donation_key', label.donation_key_id);
              next.set('binding_key', label.donation_key_id);
              next.delete('binding_use');
              next.delete('binding_service');
              next.delete('binding_target');
              next.delete('donation_keys_page');
              return next;
            })
          }
        />
      ) : null}
      {canSelect && (receipt || useReceipt) && (
        <NextPendingReview
          key={searchParams.toString()}
          findNext={async (signal) => {
            const page = await getManagedDonationsPage(
              role,
              {
                review_status: 'any_pending',
                handling: handling as ManagedDonationPageFilters['handling'],
                sort,
                q: query,
                user_id: userID,
                discord_id: discordID,
              },
              '1',
              10,
              signal,
            );
            return page.data.find((row) => row.id !== selected)?.id;
          }}
          onSelect={(id) => {
            setSelected(id);
            setReceipt(null);
            setUseReceipt(null);
          }}
        />
      )}
    </>
  );
  return (
    <div className="charity-donations" ref={listRef} tabIndex={-1}>
      {!selected && reviewReceipt}
      <div className={`charity-donations__panes${selected && !binding ? ' nb-md' : ''}`}>
        <div className="charity-donations__list" hidden={binding}>
          <Card>
            <div className="nb-toolbar">
              <Segmented
                label={t('common.governance.queueViewLabel')}
                value={
                  invalidHandling || invalidStatus
                    ? ('' as 'all' | 'review' | 'handling')
                    : !status && !handling
                      ? 'all'
                      : status === 'any_pending' && !handling
                        ? 'review'
                        : handling === 'pending' && !status
                          ? 'handling'
                          : ('' as 'all' | 'review' | 'handling')
                }
                options={[
                  { value: 'all', label: t('common.governance.queueViewAll') },
                  { value: 'review', label: t('common.governance.queueViewReview') },
                  { value: 'handling', label: t('common.governance.queueViewHandling') },
                ]}
                onChange={(view) =>
                  updateFilters({
                    handling: view === 'handling' ? 'pending' : '',
                    donation_status: view === 'review' ? 'any_pending' : '',
                  })
                }
              />
              <div className="charity-batch-menu">
                <MoreMenu
                  label={t('common.operations.charity.batchActions', {
                    defaultValue: 'Batch actions',
                  })}
                  trigger={t('common.operations.charity.batchActions', {
                    defaultValue: 'Batch actions',
                  })}
                  triggerClassName=""
                  items={[
                    {
                      label: t('common.operations.charity.batchDiscovery', {
                        defaultValue: 'Discover all donations',
                      }),
                      onSelect: () => setBatch('discovery'),
                    },
                    {
                      label: t('common.operations.charity.batchFailureReset', {
                        defaultValue: 'Reset failure streaks',
                      }),
                      disabled: !canSelect || !list.data || list.isFetching || Boolean(list.error),
                      onSelect: () => {
                        setBatch('reset');
                        const details = resetBatchRef.current?.querySelector('details');
                        if (details) details.open = true;
                      },
                    },
                  ]}
                />
              </div>
            </div>
            <div className="charity-donation-toolbar">
              <TextFilterBar
                appliedValue={query}
                otherFiltersChanged={pendingIdentity}
                query={filtersValid ? list : undefined}
                onReset={resetFilters}
                revealSecondary={!userValid || !discordValid || invalidHandling || invalidStatus}
                searchError={
                  rawQuery === null && !queryDraft ? (
                    <RepeatedFilterError onClear={() => updateFilters({ q: '' })} />
                  ) : undefined
                }
                activeCount={
                  [handling, status, userValid && userID, discordValid && discordID].filter(Boolean)
                    .length
                }
                label={t('common.donationHandling.search')}
                placeholder={t('common.donationHandling.searchPlaceholder')}
                value={queryDraft}
                onChange={setQueryDraft}
                secondary={
                  <>
                    <Field label={t('common.donationHistory.userId')} error={userError}>
                      {(field) => (
                        <input
                          {...field}
                          inputMode="numeric"
                          placeholder={t('common.donationHistory.userIdPlaceholder')}
                          value={userDraft}
                          onChange={(event) => setUserDraft(event.target.value.trim())}
                        />
                      )}
                    </Field>
                    <Field label="Discord ID" error={discordError}>
                      {(field) => (
                        <input
                          {...field}
                          inputMode="numeric"
                          placeholder={t('common.donationHistory.discordIdPlaceholder')}
                          value={discordDraft}
                          onChange={(event) => setDiscordDraft(event.target.value.trim())}
                        />
                      )}
                    </Field>
                    <Field
                      label={t('common.donationHandling.filter')}
                      error={invalidHandling ? choiceError : undefined}
                    >
                      {(field) => (
                        <select
                          {...field}
                          value={invalidHandling ? 'invalid' : handling}
                          onChange={(event) => updateFilters({ handling: event.target.value })}
                        >
                          {invalidHandling && choicePrompt}
                          <option value="">{t('common.donationHandling.all')}</option>
                          {(['pending', 'processed', 'closed', 'legacy'] as const).map((state) => (
                            <option key={state} value={state}>
                              {t(donationHandlingStateKey[state])}
                            </option>
                          ))}
                        </select>
                      )}
                    </Field>
                    <Field
                      label={t(charityCopyKey(role, 'statusFilter'))}
                      error={invalidStatus ? choiceError : undefined}
                    >
                      {(field) => (
                        <select
                          {...field}
                          value={invalidStatus ? 'invalid' : status}
                          onChange={(event) =>
                            updateFilters({ donation_status: event.target.value })
                          }
                        >
                          {invalidStatus && choicePrompt}
                          <option value="">{t(charityCopyKey(role, 'allStatuses'))}</option>
                          <option value="any_pending">{t('common.governance.reviewOnly')}</option>
                          {DONATION_DISPLAY_STATUSES.map((value) => (
                            <option key={value} value={value}>
                              {t(`common.connections.donationStates.${value}`)}
                            </option>
                          ))}
                        </select>
                      )}
                    </Field>
                  </>
                }
                chips={[
                  ...[
                    {
                      value: userValid && userID,
                      name: 'donor_user_id',
                      label: t('common.donationHistory.userId'),
                    },
                    {
                      value: discordValid && discordID,
                      name: 'donor_discord_id',
                      label: 'Discord ID',
                    },
                  ]
                    .filter((item) => item.value)
                    .map((item) => ({
                      key: item.name,
                      label: `${item.label}: ${item.value}`,
                      removeLabel: t('common.resetFilter'),
                      onRemove: () => updateFilters({ [item.name]: '' }),
                    })),
                  ...(handling
                    ? [
                        {
                          key: 'handling',
                          label: t(
                            donationHandlingStateKey[
                              handling as keyof typeof donationHandlingStateKey
                            ],
                          ),
                          onRemove: () => updateFilters({ handling: '' }),
                          removeLabel: t('common.resetFilter'),
                        },
                      ]
                    : []),
                  ...(status
                    ? [
                        {
                          key: 'status',
                          label:
                            status === 'any_pending'
                              ? t('common.governance.reviewOnly')
                              : t(`common.connections.donationStates.${status}`),
                          onRemove: () => updateFilters({ donation_status: '' }),
                          removeLabel: t('common.resetFilter'),
                        },
                      ]
                    : []),
                  ...(queryValid && query
                    ? [
                        {
                          key: 'query',
                          label: query,
                          onRemove: () => updateFilters({ q: '' }),
                          removeLabel: t('common.resetFilter'),
                        },
                      ]
                    : []),
                ]}
                onClearAll={resetFilters}
                clearAllLabel={t('common.resetFilter')}
                submitDisabled={Boolean(userError || discordError || invalidChoice)}
                onSubmit={(term) =>
                  updateFilters({
                    q: term,
                    donor_user_id: userDraft,
                    donor_discord_id: discordDraft,
                  })
                }
              >
                <Field
                  label={t('common.governance.queueOrder')}
                  size="short"
                  error={invalidSort ? choiceError : undefined}
                >
                  {(props) => (
                    <select
                      {...props}
                      value={invalidSort ? 'invalid' : sort}
                      onChange={(event) => updateFilters({ donation_sort: event.target.value })}
                    >
                      {invalidSort && choicePrompt}
                      <option value="oldest">{t('common.governance.oldest')}</option>
                      <option value="newest">{t('common.governance.newest')}</option>
                    </select>
                  )}
                </Field>
              </TextFilterBar>
            </div>
            <div hidden={batch !== 'discovery'} className="charity-batch-section">
              <DonationDiscoveryControl
                key={`discovery-all:${role}:${accountId}`}
                role={role}
                target={{ donation_id: null }}
                onCapabilityLoss={onCapabilityLoss}
              />
            </div>
            <div hidden={batch !== 'reset'} ref={resetBatchRef} className="charity-batch-section">
              {filtersValid && list.data ? (
                <FailureResetControl
                  key={`${role}:${accountId}:${status}:${handling}:${query}:${userID}:${discordID}`}
                  role={role}
                  selection={{
                    view: 'donations',
                    ...({
                      review_status: status,
                      handling,
                      q: query,
                      ...(userID ? { user_id: userID } : {}),
                      ...(discordID ? { discord_id: discordID } : {}),
                    } as ManagedDonationPageFilters),
                  }}
                  disabled={!canSelect || list.isFetching || Boolean(list.error)}
                  onCapabilityLoss={onCapabilityLoss}
                  choices={list.data.data.map((item) => ({
                    id: item.id,
                    eligible: !donationEnded(item.status),
                    label: t('common.failureReset.donation', {
                      donation: item.id,
                      description: item.description || t('common.operations.charity.noDescription'),
                    }),
                    target: { view: 'donation_keys', donation_id: item.id },
                  }))}
                />
              ) : null}
            </div>
            {batch ? (
              <button type="button" className="nb-btn nb-btn--ghost" onClick={() => setBatch(null)}>
                {t('common.close')}
              </button>
            ) : null}
            {!filtersValid ? null : list.isPending ? (
              <LoadingState />
            ) : list.error ? (
              <ErrorState error={list.error} onRetry={() => void list.refetch()} />
            ) : list.data.data.length === 0 ? (
              <EmptyState
                title={t(charityCopyKey(role, 'noDonations'))}
                body={t(charityCopyKey(role, 'noDonationsBody'))}
              />
            ) : (
              <>
                <DataTable
                  caption={t(charityCopyKey(role, 'donationsTitle'))}
                  rows={list.data.data}
                  rowKey={(item) => item.id}
                  selectedKey={selected}
                  columns={[
                    {
                      key: 'description',
                      header: t('common.operations.charity.description'),
                      cell: 'title',
                      render: (item) => (
                        <div className="charity-donation-summary">
                          <TextSummary
                            className="charity-donation-description"
                            text={item.description || t('common.operations.charity.noDescription')}
                          >
                            <Fold
                              plain
                              lazy
                              className="charity-donation-fulltext"
                              title={t('common.operations.management.details')}
                            >
                              <MarkdownText>{item.description}</MarkdownText>
                            </Fold>
                          </TextSummary>
                          <small
                            className="charity-donation-meta"
                            title={[
                              item.id,
                              ...item.sources.map(
                                (source) =>
                                  `${source.kind === 'mainstream' ? `${source.name} · ` : ''}${source.base_url}`,
                              ),
                            ].join(' · ')}
                          >
                            {t('common.itemId', { id: item.id })} ·{' '}
                            {formatDateTime(item.review_submitted_at ?? item.created_at)}{' '}
                            {(item.review_submitted_at !== undefined ||
                              item.status === 'pending') &&
                              t('common.governance.waitMinutes', {
                                count: Math.max(
                                  0,
                                  Math.floor(
                                    (now - (item.review_submitted_at ?? item.created_at)) / 60,
                                  ),
                                ),
                              })}
                            {BigInt(item.source_count) > BigInt(item.sources.length)
                              ? ' · ' +
                                t('common.operations.charity.sourcePreview', {
                                  shown: item.sources.length,
                                  total: item.source_count,
                                })
                              : ''}
                          </small>
                          {item.sources.map((source, index) => (
                            <DonationSourceContext key={index} source={source} showAddress />
                          ))}
                        </div>
                      ),
                    },
                    {
                      key: 'owner',
                      header: t('common.operations.charity.owner'),
                      mobileLabel: t('common.operations.charity.owner'),
                      cell: 'meta',
                      render: (item) =>
                        item.owner?.display_name ?? t('common.operations.charity.deidentified'),
                    },
                    {
                      key: 'status',
                      header: t('common.status'),
                      cell: 'status',
                      render: (item) => (
                        <div>
                          <DonationStatusBadge status={item.status} summary={item.use_summary} />
                        </div>
                      ),
                    },
                    {
                      key: 'handling',
                      header: t('common.donationHandling.title'),
                      mobileLabel: t('common.donationHandling.title'),
                      cell: 'meta',
                      render: (item) => <DonationHandlingStatus handling={item.handling} />,
                    },
                    {
                      key: 'keys',
                      header: t('common.operations.charity.keys'),
                      mobileLabel: t('common.operations.charity.keys'),
                      cell: 'meta',
                      align: 'num',
                      render: (item) => (
                        <>
                          {item.key_count}
                          <small className="charity-available-count">
                            {t(charityStateKey('available'))}: {item.state_counts.available}
                          </small>
                        </>
                      ),
                    },
                    {
                      key: 'actions',
                      header: t('common.operations.charity.open'),
                      cell: 'action',
                      align: 'action',
                      render: (item) => (
                        <button
                          type="button"
                          className="nb-btn nb-btn--secondary nb-row-action"
                          disabled={list.isFetching}
                          title={t('common.workflow.openDonationHandling')}
                          onClick={() => setSelected(item.id)}
                        >
                          {t('common.operations.charity.openReview')}
                        </button>
                      ),
                    },
                  ]}
                />
              </>
            )}
            {filtersValid && list.data && !list.error ? (
              <PagePagination
                metadata={list.data.pagination}
                requestedPage={pager.page}
                onPageChange={pager.setPage}
                onPageSizeChange={pager.setPageSize}
                busy={list.isFetching}
              />
            ) : null}
          </Card>
        </div>
        {selected ? (
          <div className="nb-stack nb-detail-target" ref={detailRef} tabIndex={-1}>
            {reviewReceipt}
            <button
              className="nb-btn nb-btn--ghost"
              type="button"
              disabled={reviewPending}
              onClick={() => setSelected('')}
            >
              {t(
                oneParam(searchParams, 'donation_from') === 'models'
                  ? 'common.operations.charity.returnToModel'
                  : 'common.operations.charity.returnToList',
              )}
            </button>
            {reviewedTargetUnavailable ? (
              <Note>{t('common.pendingReviews.noLongerPending')}</Note>
            ) : (
              <DonationDetailState query={detail}>
                {(current) => (
                  <>
                    <DonationPresetApply
                      role={role}
                      accountId={accountId}
                      item={current}
                      busy={detail.isFetching}
                      onCapabilityLoss={onCapabilityLoss}
                    />
                    <DonationDetail
                      key={current.id}
                      navigationReady={navigationReady}
                      item={current}
                      accountId={accountId}
                      busy={detail.isFetching}
                      role={role}
                      refresh={refresh}
                      reviewRefresh={refreshReviewList}
                      onCapabilityLoss={onCapabilityLoss}
                      onPendingChange={setReviewPending}
                      onReviewed={(value) => {
                        setReceipt(value);
                        setUseReceipt(null);
                      }}
                      onUsesReviewed={(results, labels) => {
                        setReceipt(null);
                        setUseReceipt({ donationId: selected, results, labels });
                      }}
                    />
                  </>
                )}
              </DonationDetailState>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
