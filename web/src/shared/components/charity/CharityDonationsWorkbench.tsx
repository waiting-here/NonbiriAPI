import { donationEnded } from '@shared/operations/donationLifecycle';
import { refreshKeyLimits } from '@shared/operations/refreshKeyLimits';
import { actionLabel } from '../actionLabel';
import { TextSummary } from '../TextSummary';
import { observeStickyActions } from '../ui/observeStickyActions';
import { DONATION_DISPLAY_STATUSES } from '@shared/operations/donationUses';
import { DonationStatusBadge } from '../UseSummary';
import { DonationSourceContext } from '../DonationSourceContext';
import {
  donationUseBatches,
  useDonationUses,
  type KeyUseScope,
} from '@shared/operations/useDonationUses';
import { StewardPermissionNotice } from '../StewardPermissionNotice';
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
  WrappingSelect,
  RepeatedFilterError,
  Fold,
  MoreMenu,
  type MoreMenuItem,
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
import { focusAndReveal, useDetailNavigation } from '@shared/operations/useDetailNavigation';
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
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useRetainedOperation } from '../../../admin/features/operations/useRetainedOperation';
import {
  charityCopyKey,
  charityStateKey,
  oneParam,
  reviewerRoleKey,
  samePageFamily,
  selectedID,
  snapshotPage,
  validText,
} from './managementFields';
import { DonationReviewFacts, DonationThanks } from '../DonationControlFacts';
import { useDonationActionAccess } from './donationActionAccess';
import { DonationDiscoveryControl } from '../DonationDiscoveryControl';
import {
  DonationHandlingControl,
  DonationHandlingStatus,
  DonationSearchLabel,
} from '../DonationHandling';
import { DonationBindingWorkflow } from './DonationBindingWorkflow';
import { DonationPresetApply } from './DonationPresetApply';
import { donationDecisionKey, donationHandlingStateKey } from '../donationHandlingCopy';
import { DonationKeyModels } from '../DonationKeyModels';
import { FailureResetControl } from '../FailureResetControl';
import { keyResetChoice } from '../failureResetChoice';
import { KeyLimitSummary } from '../KeyRoutingLimits';
import { useSnapshotRefresh } from '@shared/operations/useSnapshotRefresh';
import { useReviewTime } from './useReviewTime';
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

function ReviewSaved({ receipt }: { receipt?: ManagedDonation | null }) {
  const { t } = useTranslation();
  return (
    <Note tone="ok">
      {receipt?.review_result
        ? t('common.pendingReviews.saved', {
            id: receipt.id,
            decision: t(donationDecisionKey(receipt.status, receipt.review_result.decision)),
          })
        : t('common.connections.reviewSaved')}
    </Note>
  );
}

function DonorName({ owner }: { owner: ManagedDonation['owner'] }) {
  const { t } = useTranslation();
  return owner
    ? owner.display_name.trim() || `#${owner.user_id}`
    : t('common.operations.charity.identityHidden');
}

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

function DonationDetail(props: DonationDetailProps & { bindingKey: string }) {
  const [reviewPending, setReviewPending] = useState(false);
  const { onPendingChange } = props;
  useEffect(() => {
    onPendingChange?.(reviewPending);
    return () => onPendingChange?.(false);
  }, [onPendingChange, reviewPending]);
  return (
    <div className="nb-stack">
      {!props.bindingKey ? (
        <DonationReview key={props.item.id} {...props} onPendingChange={setReviewPending} />
      ) : null}
      <DonationKeyPages
        bindingKey={props.bindingKey}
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
  const { review: canReview, forceReject } = useDonationActionAccess();
  const reviewPager = usePagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'donation-review-keys',
    scopeKey: `${accountId}:${item.id}`,
  });
  const reviewPage = snapshotPage(item.keys, reviewPager.page, reviewPager.pageSize);
  const legacyPendingReview =
    canReview && !item.use_summary && item.status === 'pending' && !item.can_force_reject;
  const pendingReview =
    (item.status === 'pending' || item.status === 'approved') &&
    (item.use_summary ? item.use_summary.pending !== '0' : item.status === 'pending');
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
        {review.outcome !== 'confirmed' && <ReviewSaved receipt={review.data} />}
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
        <h3>{t(canReview ? 'common.donationReview.title' : 'common.donationHistory.detail')}</h3>
        {pendingReview && !canReview ? (
          <p className="nb-muted">
            {t('common.donationReview.permission', {
              permission: t('management.permissions.labels.donations_review'),
            })}
          </p>
        ) : null}
        {item.use_summary ? (
          <DonationUsesPanel
            role={role}
            accountId={accountId}
            donationId={item.id}
            donationRevision={item.revision}
            reviewable={canReview && pendingReview}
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
            decision={item.review_result?.decision}
            status={item.status}
            summary={item.use_summary}
            endReasons={item.keys.map((key) => key.ended_reason)}
          />
          {item.status !== 'pending' ||
          item.first_approval_origin === 'auto' ||
          item.first_approval_origin === 'manual' ? (
            <span>{t(approvalOriginCopy[item.first_approval_origin ?? 'unknown'])}</span>
          ) : null}
        </div>
        <dl className="nb-kv">
          <dt>{t('common.operations.charity.owner')}</dt>
          <dd>
            <DonorName owner={owner} />
            {owner?.discord_id ? ` · Discord ${owner.discord_id}` : null}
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
          <DonationReviewFacts review={item.review_result} status={item.status} />
          {item.reviewer ? (
            <>
              <dt>{t('common.operations.charity.reviewer')}</dt>
              <dd>
                {t(reviewerRoleKey(item.reviewer.role))}
                {item.reviewer.user_id ? ` · #${item.reviewer.user_id}` : null}
              </dd>
            </>
          ) : null}
        </dl>
      </Card>
      {forceReject &&
      !item.can_force_reject &&
      item.force_reject_unavailable_reason !== 'not_approved' &&
      item.force_reject_unavailable_reason ? (
        <p role="note">
          {t(
            forceUnavailableCopy[item.force_reject_unavailable_reason] ??
              'common.donationReview.unavailable.unknown',
          )}
        </p>
      ) : null}
      {legacyPendingReview || (forceReject && item.can_force_reject) ? (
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
                <WrappingSelect
                  {...field}
                  value={decision}
                  onChange={(event) => {
                    setPendingDecision(event.target.value as typeof pendingDecision);
                  }}
                  options={
                    legacyPendingReview
                      ? [
                          {
                            value: 'approve',
                            label: t('common.operations.charity.decision.approve'),
                          },
                          {
                            value: 'reject',
                            label: t('common.operations.charity.decision.reject'),
                          },
                        ]
                      : [{ value: 'force_reject', label: t('common.donationReview.forceTitle') }]
                  }
                />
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
            <div
              {...reviewPager.results(t('common.operations.charity.donationKeys'))}
              className="nb-stack"
            >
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
                {...reviewPager.controls}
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
          <div ref={observeStickyActions} className="charity-review-actions nb-sticky-actions">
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
                  {t('common.operations.charity.donationNumber', { id: item.id })} ·{' '}
                  <DonorName owner={owner} />
                  {item.description.trim() ? ` · ${item.description}` : null}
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

function clearDonationBinding(params: URLSearchParams) {
  params.delete('binding_donation');
  params.delete('binding_key');
  params.delete('binding_target');
  params.delete('binding_use');
  params.delete('binding_service');
}

function bindingUnavailableReason(donation: ManagedDonation, id: string) {
  const key = donation.keys.find((entry) => entry.id === id);
  if (!key) return 'common.operations.charity.selectedKeyMissing';
  if (managedKeyEnded(key, donation.status))
    return 'common.operations.charity.sourceBrowser.stateReason.ended';
  // A pending donation may already contain approved keys. Check the individual
  // key, including when the reviewer only has the separate binding grant.
  if (key.charity_state === 'pending')
    return 'common.operations.charity.sourceBrowser.stateReason.pending';
  return null;
}

function shouldFocusDonationKey(params: URLSearchParams, count: number) {
  // A stale binding may point elsewhere. Show its notice before the selected key.
  const binding = selectedID(params, 'binding_key');
  if (binding && binding !== selectedID(params, 'donation_key')) return false;
  // A model shortcut names a specific key, even in a single-key donation.
  // Opening the donation itself still starts at its review and return link.
  return count > 1 || oneParam(params, 'donation_from') === 'models';
}

// Key limits and model bindings have separate grants. Without key maintenance,
// consult the per-service capability from the same batch as the key controls.
function BindingForKey({
  children,
  known,
  onBack,
  ...scope
}: KeyUseScope & {
  known: boolean;
  children: ReactNode;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const uses = useDonationUses({ ...scope, enabled: !known });
  if (known || (!uses.error && uses.data?.some((row) => row.capabilities.can_bind)))
    return children;
  if (!onBack) return null;
  return (
    <div className="nb-stack">
      {uses.isPending ? (
        <LoadingState />
      ) : uses.error ? (
        <ErrorState error={uses.error} onRetry={() => void uses.refetch()} />
      ) : (
        <Note>{t('common.operations.charity.keyUnavailable')}</Note>
      )}
      <Button type="button" variant="ghost" onClick={onBack}>
        {t('common.workflow.returnDonation')}
      </Button>
    </div>
  );
}

function DonationKeyPages({
  bindingKey,
  navigationReady,
  item,
  disabled = false,
  role,
  accountId,
  refresh,
  onCapabilityLoss,
}: {
  disabled?: boolean;
  bindingKey: string;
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
  const { manageKeys, manageBindings, readModels } = useDonationActionAccess();
  const [bindingSnapshot, setBindingSnapshot] = useState<ManagedDonationKeySummary | null>(null);
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'managed-donation-keys',
    scopeKey: `${accountId}:${item.id}`,
    pageParam: 'donation_keys_page',
    pageSizeParam: 'donation_keys_page_size',
    clearOnWindowChange: 'donation_key',
  });
  const lookup = useDonationKeyPage(item.keys, pager);
  const { focusKey } = lookup;
  // A direct binding can name a key on a different page from the list selection.
  const bindingPage = bindingKey ? lookup.pageForKey(bindingKey) : undefined;
  const page = bindingPage ?? lookup.page;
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
    enabled: !bindingKey && shouldFocusDonationKey(params, item.keys.length),
  });
  const requestedBinding = selectedID(params, 'binding_key');
  const missingAtReview =
    lookup.missing &&
    manageBindings &&
    readModels &&
    requestedBinding &&
    requestedBinding === selectedID(params, 'donation_key');
  const bindingItem =
    keys.data?.data.find((key) => key.key_id === bindingKey) ??
    (bindingSnapshot?.key_id === bindingKey ? bindingSnapshot : null);
  // Model creation hides the binding form to preserve its draft. When it
  // reappears, navigate to it again even though the key did not change.
  const bindingHidden = oneParam(params, 'charity_section') === 'models';
  // A direct link or browser history can select a key without clicking
  // a launcher here. Keep the last binding distinct from the list filter.
  const returnKey = useRef(bindingKey);
  useEffect(() => {
    if (bindingKey) returnKey.current = bindingKey;
  }, [bindingKey]);
  const bindingReady =
    !bindingHidden &&
    navigationReady &&
    !keys.isPending &&
    !keys.isFetching &&
    !keys.isPlaceholderData;
  const { listRef: bindingButton, detailRef: bindingPanel } =
    useDetailNavigation<HTMLButtonElement>(
      bindingHidden ? '' : bindingKey,
      bindingReady && 'after-layout',
    );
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
  const closeBinding = () =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (bindingPage && !next.has('donation_key') && bindingPage !== lookup.page) {
        next.set('donation_keys_page', bindingPage);
      }
      clearDonationBinding(next);
      return next;
    });
  if (bindingItem && !managedKeyEnded(bindingItem, item.status))
    return (
      <div className="nb-detail-target" ref={bindingPanel} tabIndex={-1}>
        <BindingForKey
          role={role}
          accountId={accountId}
          donationId={item.id}
          donationKeyId={bindingItem.id}
          useBatch={batches.get(bindingItem.id)}
          known={canMaintainDonationKey(item, bindingItem, manageKeys)}
          onBack={closeBinding}
        >
          <DonationBindingWorkflow
            key={`${item.id}:${bindingItem.key_id}`}
            role={role}
            accountId={accountId}
            item={bindingItem}
            initialTarget={selectedID(params, 'binding_target')}
            onCapabilityLoss={onCapabilityLoss}
            onBack={closeBinding}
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
        </BindingForKey>
      </div>
    );
  return (
    <Card>
      <h3>{t('common.operations.charity.donationKeys')}</h3>
      {bindingKey && !keys.isPending ? (
        <>
          <Note>{t('common.operations.charity.keyUnavailable')}</Note>
          <Button type="button" variant="ghost" onClick={closeBinding}>
            {t('common.workflow.returnDonation')}
          </Button>
        </>
      ) : null}
      {item.use_summary ? (
        <p className="nb-sub">{t('common.connections.legacyKeyHealth')}</p>
      ) : null}
      {maintenanceScopeRequired ? (
        <Note>{t('common.donationHistory.maintenanceScope')}</Note>
      ) : null}
      <DonationKeyFinder
        onChoose={(id) => lookup.choose(id, clearDonationBinding)}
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
        accountId={accountId}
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
        {missing && !missingAtReview ? (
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
                      manageBindings && readModels && !managedKeyEnded(key, item.status) ? (
                        <BindingForKey
                          role={role}
                          accountId={accountId}
                          donationId={item.id}
                          donationKeyId={key.id}
                          useBatch={batches.get(key.id)}
                          known={canMaintainDonationKey(item, key, manageKeys)}
                        >
                          <Button
                            type="button"
                            variant="primary"
                            ref={(button) => {
                              if (key.key_id === returnKey.current) bindingButton(button);
                            }}
                            onClick={() => {
                              setBindingSnapshot(key);
                              setParams((current) => {
                                const next = new URLSearchParams(current);
                                next.set('donation_key', key.id);
                                clearDonationBinding(next);
                                next.set('binding_key', key.key_id);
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
                        </BindingForKey>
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
                          accountId={accountId}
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
  const {
    discover,
    manageKeys,
    review: canReview,
    readModels,
    manageBindings,
  } = useDonationActionAccess();
  const canBind = readModels && manageBindings;
  // Choosing the same action again should bring its retained panel back into view.
  const [batch, setBatch] = useState<{ kind: 'discovery' | 'reset' } | null>(null);
  const [receipt, setReceipt] = useState<ManagedDonation | null>(null);
  const [useReceipt, setUseReceipt] = useState<{
    donationId: string;
    results: UseReviewResult[];
    labels: ReviewedUseLabel[];
  } | null>(null);
  const [reviewPending, setReviewPending] = useState(false);
  const batchTrigger = useRef<HTMLButtonElement>(null);
  const discoveryBatchRef = useRef<HTMLDivElement>(null);
  const resetBatchRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!batch) return;
    const panel = batch.kind === 'reset' ? resetBatchRef.current : discoveryBatchRef.current;
    const reset = panel?.querySelector<HTMLDetailsElement>('details.failure-reset-control');
    if (reset) reset.open = true;
    const notice = panel?.querySelector<HTMLElement>('.inline-notice > p[tabindex]');
    focusAndReveal(
      notice ??
        panel?.querySelector<HTMLElement>('[role="status"][tabindex]') ??
        panel?.querySelector<HTMLElement>('summary, button:enabled, [role="status"]'),
      notice ? 'start' : 'center',
    );
  }, [batch]);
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
  const requestedBinding = selectedID(searchParams, 'binding_key');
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
  const choicePrompt = { value: 'invalid', label: t('common.chooseFilter'), disabled: true };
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
  const setSelected = (id: string, trigger?: HTMLButtonElement) => {
    if (id) remember(trigger);
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (id) next.set('donation_id', id);
      else next.delete('donation_id');
      clearDonationBinding(next);
      next.delete('donation_key');
      next.delete('donation_keys_page');
      next.delete('donation_keys_page_size');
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
  const donation = detail.data;
  const bindingNotice =
    requestedBinding && canBind && donation
      ? bindingUnavailableReason(donation, requestedBinding)
      : null;
  const binding = Boolean(selected && requestedBinding && canBind && !bindingNotice);
  const keyDestination =
    !detail.error &&
    donation &&
    (binding ||
      (shouldFocusDonationKey(searchParams, donation.keys.length) &&
        donation.keys.some((key) => key.id === requestedKey)));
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
  const batchItems: MoreMenuItem[] = [];
  if (discover)
    batchItems.push({
      label: t('common.operations.charity.batchDiscovery', {
        defaultValue: 'Fetch model lists',
      }),
      onSelect: () => setBatch({ kind: 'discovery' }),
    });
  if (manageKeys)
    batchItems.push({
      label: t('common.operations.charity.batchFailureReset', {
        defaultValue: 'Reset failure counts',
      }),
      disabled: !canSelect || !list.data || list.isFetching || Boolean(list.error),
      onSelect: () => setBatch({ kind: 'reset' }),
    });
  const reviewReceipt = (
    <>
      {receipt ? <ReviewSaved receipt={receipt} /> : null}
      {useReceipt ? (
        <DonationUseReviewResults
          results={useReceipt.results}
          labels={useReceipt.labels}
          configurationStatus={(label) => {
            if (useReceipt.donationId !== selected || detail.isFetching) return undefined;
            if (reviewedTargetUnavailable) return 'denied';
            if (detail.error || !detail.data) return undefined;
            const key = detail.data.keys.find((row) => row.id === label.donation_key_id);
            return key && canBind && !managedKeyEnded(key, detail.data.status)
              ? 'available'
              : 'denied';
          }}
          onConfigure={(label) =>
            setSearchParams((current) => {
              const next = new URLSearchParams(current);
              next.set('donation_id', useReceipt.donationId);
              next.set('donation_key', label.donation_key_id);
              clearDonationBinding(next);
              next.set('binding_key', label.donation_key_id);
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
              {batchItems.length > 0 ? (
                <div className="charity-batch-menu">
                  <MoreMenu
                    label={t('common.operations.charity.batchActions', {
                      defaultValue: 'Batch actions',
                    })}
                    trigger={t('common.operations.charity.batchActions', {
                      defaultValue: 'Batch actions',
                    })}
                    triggerClassName=""
                    menuClassName="charity-batch-options"
                    onOpen={(button) => {
                      batchTrigger.current = button;
                    }}
                    items={batchItems}
                  />
                </div>
              ) : null}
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
                label={<DonationSearchLabel />}
                value={queryDraft}
                onChange={setQueryDraft}
                secondary={
                  <>
                    <Field label={t('common.donationHistory.userId')} error={userError}>
                      {(field) => (
                        <input
                          {...field}
                          inputMode="numeric"
                          placeholder={t('common.donationHistory.idPlaceholder')}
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
                          placeholder={t('common.donationHistory.idPlaceholder')}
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
                        <WrappingSelect
                          {...field}
                          value={invalidHandling ? 'invalid' : handling}
                          onChange={(event) => updateFilters({ handling: event.target.value })}
                          options={[
                            ...(invalidHandling ? [choicePrompt] : []),
                            { value: '', label: t('common.donationHandling.all') },
                            ...(['pending', 'processed', 'closed', 'legacy'] as const).map(
                              (value) => ({ value, label: t(donationHandlingStateKey[value]) }),
                            ),
                          ]}
                        />
                      )}
                    </Field>
                    <Field
                      label={t(charityCopyKey(role, 'statusFilter'))}
                      error={invalidStatus ? choiceError : undefined}
                    >
                      {(field) => (
                        <WrappingSelect
                          {...field}
                          value={invalidStatus ? 'invalid' : status}
                          onChange={(event) =>
                            updateFilters({ donation_status: event.target.value })
                          }
                          options={[
                            ...(invalidStatus ? [choicePrompt] : []),
                            { value: '', label: t(charityCopyKey(role, 'allStatuses')) },
                            { value: 'any_pending', label: t('common.governance.reviewOnly') },
                            ...DONATION_DISPLAY_STATUSES.map((value) => ({
                              value,
                              label: t(`common.connections.donationStates.${value}`),
                            })),
                          ]}
                        />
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
                    <WrappingSelect
                      {...props}
                      value={invalidSort ? 'invalid' : sort}
                      onChange={(event) => updateFilters({ donation_sort: event.target.value })}
                      options={[
                        ...(invalidSort ? [choicePrompt] : []),
                        { value: 'oldest', label: t('common.governance.oldest') },
                        { value: 'newest', label: t('common.governance.newest') },
                      ]}
                    />
                  )}
                </Field>
              </TextFilterBar>
            </div>
            <div
              hidden={batch?.kind !== 'discovery'}
              ref={discoveryBatchRef}
              className="charity-batch-section"
            >
              <DonationDiscoveryControl
                key={`discovery-all:${role}:${accountId}`}
                accountId={accountId}
                role={role}
                target={{ donation_id: null }}
                onCapabilityLoss={onCapabilityLoss}
              />
            </div>
            <div
              hidden={batch?.kind !== 'reset'}
              ref={resetBatchRef}
              className="charity-batch-section"
            >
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
              <button
                type="button"
                className="nb-btn nb-btn--ghost charity-batch-hide"
                onClick={() => {
                  setBatch(null);
                  focusAndReveal(batchTrigger.current, 'center');
                }}
              >
                {actionLabel(t('common.operations.charity.hideBatch'))}
              </button>
            ) : null}
            <div {...pager.results(t(charityCopyKey(role, 'donationsTitle')))}>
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
                      render: (item) => <DonorName owner={item.owner} />,
                    },
                    {
                      key: 'status',
                      header: t('common.status'),
                      cell: 'status',
                      render: (item) => (
                        <div>
                          <DonationStatusBadge
                            decision={item.review_result?.decision}
                            status={item.status}
                            summary={item.use_summary}
                          />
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
                          onClick={(event) => setSelected(item.id, event.currentTarget)}
                        >
                          {t(
                            canReview
                              ? 'common.operations.charity.openReview'
                              : 'common.operations.charity.view',
                          )}
                        </button>
                      ),
                    },
                  ]}
                />
              )}
            </div>
            {filtersValid && list.data && !list.error ? (
              <PagePagination
                metadata={list.data.pagination}
                {...pager.controls}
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
                    {bindingNotice ? <Note>{t(bindingNotice)}</Note> : null}
                    {requestedBinding && !canBind ? (
                      <StewardPermissionNotice
                        permission={manageBindings ? 'charity.read' : 'charity.manage'}
                      />
                    ) : null}
                    <DonationDetail
                      key={current.id}
                      bindingKey={binding ? requestedBinding : ''}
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
