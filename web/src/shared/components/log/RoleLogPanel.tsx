import { withWordBreaks } from '../messageText';
import { rejectionFieldLabel } from './rejectionField';
import { LogReadError, logAccessLost } from '@shared/observability/logReadAccess';
import { useRetainedQueryData } from '@shared/query/useRetainedQueryData';
import { CreditNumber } from '@shared/components/CreditNumber';
import { FailureDetails, RequestDelivery } from '@shared/observability/FailureDiagnostics';
import {
  FAILURE_CATEGORIES,
  FAILURE_PHASES,
  failureCategoryKey,
  failurePhaseKey,
} from '@shared/observability/failure';
import { GatewayConnectorLabel } from '@shared/components/GatewayConnectorLabel';
import { MODEL_TYPES, MODEL_TYPE_LABEL_KEYS, type ModelType } from '@shared/modelTypes';
import { Button } from '@shared/components/ui/Button';
import { Link, useLocation } from 'react-router';
import { charityManagementPath, withLogContext } from './managementNavigation';
import { clearStationSession } from '@shared/charityManagement';
import { Card, EmptyState, ErrorState, LoadingState, Skeleton } from '@shared/components/States';
import { formatCredits } from '../../../user/games/common/strict';
import { LogExportMenu } from './LogExportMenu';
import { Fold, Note, StatusBadge } from '@shared/components/ui';
import { RawStorageSummary } from '@shared/observability/RawStorageSummary';
import { GlobalPressure } from '@shared/observability/GlobalPressure';
import { AttemptErrors, RequestSource } from '@shared/observability/RequestDiagnostics';
import { type PageSize } from '@shared/operations/pageNumbers';
import { PagePagination } from '@shared/operations/PagePagination';
import { usePageResults, revealPageResults } from '@shared/operations/usePageResults';
import { isCharityRoute } from '@shared/operations/requestKind';
import { useSearchState } from '@shared/operations/useSearchState';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { isApiError, isUnauthorized } from '@shared/query/http';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useQueryClient } from '@tanstack/react-query';
import { useStationSessionSnapshot } from '@shared/query/useStationSessionSnapshot';
import {
  useCallback,
  useEffect,
  startTransition,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { attemptHealthSummary } from './attemptHealthText';
import { useTranslation } from 'react-i18next';
import { CallerIdentity } from './CallerIdentity';
import {
  validateLogFilter,
  logRequestID,
  type LogFiltersValue,
  type LogResultClass,
  type LogRole,
  type LogRouteKind,
  type RoleLogRow,
  type RoleLogAttempt,
} from './data';
import { InspectionWorkspace } from './InspectionWorkspace';
import { listReturnPath } from '@shared/operations/listReturn';
import { CopyValue } from '@shared/components/CopyValue';
import { LogRecovery } from './LogRecovery';
import { LogDetailPanel } from './LogDetailPanel';
import { RequestRouteDecision } from './RequestRouteDecision';
import { LogFilters, type LogFilterActions, type LogFilterField } from './LogFilters';
import { LogOriginIdentity } from './LogOriginIdentity';
import { LogResultBadge, logResult, logResultCopyKey } from './LogResult';
import { LogTable, type LogColumn } from './LogTable';
import { LogSearchFeedback } from './LogSearchFeedback';
import {
  numberedLogKeys,
  useRoleLogDetailPage,
  useRoleLogsPage,
  type NumberedRoleLogDetail,
} from './numberedQueries';
import { rejectionDescriptionKeys } from './rejectionDescriptions';
import { TokenBuckets } from './TokenBuckets';
import { HeaderFacts } from './HeaderFacts';
import { relativeLogSeconds, useLogUrlState, type RelativeLogRange } from './useLogUrlState';
import { ATTEMPT_SEQ_PARAM, logAttemptSequence } from './managementFailures';
import {
  AttemptFailureSummary,
  AttemptHealthEffects,
  AttemptReason,
  AttemptService,
  FailureStreak,
} from './ManagementAttemptFailures';

function failedAttempt(attempt: RoleLogAttempt): boolean {
  return (
    (attempt.status_code ?? 0) >= 400 ||
    Boolean(
      attempt.error_diagnostics ||
      (attempt.result_kind === 'synthetic' && attempt.diag) ||
      (attempt.role !== 'user' &&
        (attempt.failure_disablement || attempt.health_impact?.streak_effect === 'incremented')),
    )
  );
}

const ROUTE_LABEL_KEYS: Record<LogRouteKind, string> = {
  openai_chat_completions: 'common.operations.logs.route.openaiChatCompletions',
  charity_chat_completions: 'common.operations.logs.route.charityChatCompletions',
  openai_embeddings: 'common.operations.logs.route.openaiEmbeddings',
  charity_embeddings: 'common.operations.logs.route.charityEmbeddings',
  openai_images_generations: 'common.operations.logs.route.openaiImagesGenerations',
  charity_images_generations: 'common.operations.logs.route.charityImagesGenerations',
  openai_decisions: 'common.operations.logs.route.openaiDecisions',
  charity_decisions: 'common.operations.logs.route.charityDecisions',
  openai_responses: 'common.operations.logs.route.openai_responses',
  charity_responses: 'common.operations.logs.route.charity_responses',
  openai_responses_compact: 'common.operations.logs.route.openai_responses_compact',
  charity_responses_compact: 'common.operations.logs.route.charity_responses_compact',
  openai_responses_input_tokens: 'common.operations.logs.route.openai_responses_input_tokens',
  charity_responses_input_tokens: 'common.operations.logs.route.charity_responses_input_tokens',
  openai_completions: 'common.operations.logs.route.openai_completions',
  charity_completions: 'common.operations.logs.route.charity_completions',
  openai_images_edits: 'common.operations.logs.route.openai_images_edits',
  charity_images_edits: 'common.operations.logs.route.charity_images_edits',
  openai_images_variations: 'common.operations.logs.route.openai_images_variations',
  charity_images_variations: 'common.operations.logs.route.charity_images_variations',
  openai_audio_speech: 'common.operations.logs.route.openai_audio_speech',
  charity_audio_speech: 'common.operations.logs.route.charity_audio_speech',
  openai_audio_transcriptions: 'common.operations.logs.route.openai_audio_transcriptions',
  charity_audio_transcriptions: 'common.operations.logs.route.charity_audio_transcriptions',
  openai_audio_translations: 'common.operations.logs.route.openai_audio_translations',
  charity_audio_translations: 'common.operations.logs.route.charity_audio_translations',
  openai_moderations: 'common.operations.logs.route.openai_moderations',
  charity_moderations: 'common.operations.logs.route.charity_moderations',
  openai_rerank: 'common.operations.logs.route.openai_rerank',
  charity_rerank: 'common.operations.logs.route.charity_rerank',
  openai_systemone: 'common.operations.logs.route.openai_systemone',
  charity_systemone: 'common.operations.logs.route.charity_systemone',

  model_discovery: 'common.operations.logs.route.modelDiscovery',
};

const RESULT_LABEL_KEYS: Record<LogResultClass, string> = {
  success: 'common.operations.logs.resultValue.success',
  failed: 'common.operations.logs.resultValue.failed',
  cancelled: 'common.operations.logs.resultValue.cancelled',
};

const LOG_DEFAULT_PAGE_SIZE: PageSize = 20;

function requestFrom(detail: NumberedRoleLogDetail): RoleLogRow {
  return detail.request;
}

function LogTime({ at }: { at: number }) {
  const full = useDateTimeFormatter('second')(at);
  return (
    <time className="log-record-time" dateTime={new Date(at * 1000).toISOString()} title={full}>
      {full}
    </time>
  );
}

function UsagePair({ label, count }: { label: string; count: string }) {
  return (
    <span className="log-usage__pair">
      <span>{label}</span> <span>{count}</span>
    </span>
  );
}

function UsageMismatchBadge({ visible }: { visible: boolean }) {
  const { t } = useTranslation();

  if (!visible) return null;
  const label = t('common.operations.logs.usageTotalMismatch');
  const explanation = t('common.operations.logs.usageTotalMismatchExplanation');
  return (
    <span title={explanation} aria-label={`${label}. ${explanation}`}>
      <StatusBadge tone="warn">{label}</StatusBadge>
    </span>
  );
}

function sessionIdentity(role: LogRole, value: unknown): string | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const root = value as Record<string, unknown>;
  const nested = role === 'admin' ? root.admin : root.user;
  if (nested === null || typeof nested !== 'object' || Array.isArray(nested)) return undefined;
  const identity = nested as Record<string, unknown>;
  const valueKey = role === 'admin' ? 'username' : 'id';
  const result = identity[valueKey];
  return typeof result === 'string' && result.length > 0 ? result : undefined;
}

// Observe the authoritative session without replacing its fetch function.
function useStationScope(
  role: LogRole,
  explicitAccountID: string | undefined,
  explicitScopeReady: boolean | undefined,
) {
  const session = useStationSessionSnapshot(role === 'admin' ? 'admin' : 'user');
  const derivedAccountID = sessionIdentity(role, session?.data);
  const accountID = explicitAccountID ?? derivedAccountID ?? '';
  const scopeReady = explicitScopeReady ?? (accountID.length > 0 && !session?.error);
  return { accountID, scopeReady, sessionError: session?.error };
}

function DiagnosticValue({
  value,
  label,
  onFilter,
}: {
  value: string | null | undefined;
  label: string;
  onFilter?: (value: string) => void;
}) {
  const { t } = useTranslation();
  return value ? (
    <span className="nb-actions">
      <CopyValue value={value} label={label} />
      {onFilter && (
        <Button type="button" size="sm" onClick={() => onFilter(value)}>
          {t('common.logFilterValue')}
        </Button>
      )}
    </span>
  ) : (
    <>—</>
  );
}
function AttemptTable({
  detail,
  role,
  accountID,
  endpointKeyID,
  page,
  busy,
  onRefresh,
  onPageChange,
  onPageSizeChange,
  logReturnTo,
  focusAttemptSeq,
  locatingFocus,
  filterBy,
  canReadModels,
  readFailureMetadata,
}: {
  readFailureMetadata?: string;
  logReturnTo: string;
  detail: NumberedRoleLogDetail;
  role: LogRole;
  accountID: string;
  endpointKeyID?: string;
  page: string;
  busy: boolean;
  onRefresh: () => void;
  onPageChange: (page: string) => void;
  onPageSizeChange: (size: PageSize) => void;
  focusAttemptSeq?: string;
  locatingFocus: boolean;
  filterBy: (field: string, value: string) => void;
  canReadModels: boolean;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const attemptResults = usePageResults(t('common.operations.logs.attempts'));
  const isDiscovery = detail.request.route_kind === 'model_discovery';
  const managedCharityRequest =
    detail.request.role !== 'user' && isCharityRoute(detail.request.route_kind)
      ? detail.request
      : undefined;
  const [previousFocus, setPreviousFocus] = useState(focusAttemptSeq);
  const [open, setOpen] = useState(
    isDiscovery ||
      focusAttemptSeq !== undefined ||
      (detail.request.caller_status ?? 0) >= 400 ||
      Boolean(detail.request.caller_error_code) ||
      ('attempts' in detail && detail.attempts.data.some(failedAttempt)),
  );
  if (focusAttemptSeq !== previousFocus) {
    setPreviousFocus(focusAttemptSeq);
    if (focusAttemptSeq !== undefined) setOpen(true);
  }
  const focusTarget = useRef<HTMLElement | null>(null);
  const registerFocusTarget = useCallback((target: HTMLElement | null) => {
    focusTarget.current = target;
  }, []);
  useEffect(() => {
    if (!open || focusAttemptSeq === undefined || locatingFocus) return;
    // Let the containing detail panel finish its own initial focus and scroll.
    const frame = requestAnimationFrame(() => {
      focusTarget.current?.scrollIntoView?.({ block: 'start' });
      focusTarget.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusAttemptSeq, locatingFocus, open]);
  if (!('attempts' in detail)) return null;
  const attempts = detail.attempts;
  if (detail.request.phase === 'pre_handler' && !focusAttemptSeq && attempts.data.length === 0)
    return null;
  const focused = attempts.data.find((attempt) => attempt.attempt_seq === focusAttemptSeq);
  const focusMissing = focusAttemptSeq !== undefined && !locatingFocus && focused === undefined;
  const table = (
    <div {...attemptResults} className="nb-stack" aria-busy={busy}>
      {managedCharityRequest &&
        attempts.data.some(
          (a) => a.role !== 'user' && a.health_impact?.streak_effect === 'pending',
        ) && (
          <div className="nb-actions">
            <Button type="button" size="sm" disabled={busy} onClick={onRefresh}>
              {t('common.operations.logs.healthImpact.refresh')}
            </Button>
          </div>
        )}
      {focusMissing && (
        <p
          className="log-focused-attempt-heading"
          ref={registerFocusTarget}
          tabIndex={-1}
          role="status"
        >
          {t('common.operations.logs.attemptUnavailable')}
        </p>
      )}
      {locatingFocus ? (
        <p role="status">{t('common.loading')}</p>
      ) : attempts.data.length === 0 ? (
        <p>
          {'attempt_count' in detail.request && detail.request.attempt_count === '0'
            ? t('common.operations.logs.noAttempts')
            : t('common.operations.logs.noMatchingAttempts')}
        </p>
      ) : (
        <ol className="log-attempts">
          {attempts.data.map((attempt) => (
            <li
              className="log-attempt"
              key={attempt.attempt_seq}
              aria-current={attempt === focused || undefined}
            >
              <div className="log-attempt-heading">
                {endpointKeyID && attempt.endpoint_key_id === endpointKeyID ? (
                  <StatusBadge tone="accent">
                    {t('common.operations.logs.matchedKeyAttempt')}
                  </StatusBadge>
                ) : null}
                <h3
                  ref={attempt === focused ? registerFocusTarget : undefined}
                  tabIndex={attempt === focused ? -1 : undefined}
                >
                  {t('common.operations.logs.attemptNumber', { number: attempt.attempt_seq })}
                </h3>
                <StatusBadge tone={attempt.result_kind === 'synthetic' ? 'neutral' : 'info'}>
                  {t(
                    attempt.result_kind === 'synthetic'
                      ? isDiscovery
                        ? 'common.operations.logs.discoveryNoResponse'
                        : 'common.operations.logs.platformRecord'
                      : 'common.operations.logs.upstreamResponse',
                  )}
                </StatusBadge>
                {attempt.role !== 'user' ? (
                  <UsageMismatchBadge visible={attempt.usage_total_mismatch} />
                ) : null}
              </div>
              {Boolean(attempt.ignored_parameters?.count) && (
                <p className="nb-sub">
                  {t('logs.samplingSent', {
                    count: attempt.ignored_parameters?.count,
                    names: attempt.ignored_parameters?.names.join(', '),
                  })}
                </p>
              )}
              {attempt.role !== 'user' && attempt.failure_disablement && (
                <div className="log-attempt-disablement">
                  <Note tone="warn" title={t('common.operations.logs.failureDisablement')}>
                    <p>
                      <AttemptService observation={attempt.failure_disablement} />
                    </p>
                    <p>
                      <FailureStreak observation={attempt.failure_disablement} />
                    </p>
                  </Note>
                </div>
              )}
              {managedCharityRequest && attempt.role !== 'user' && (
                <AttemptHealthEffects attempt={attempt} />
              )}
              {attempt.result_kind === 'synthetic' ? (
                <p className="log-attempt-notice">
                  {t(
                    isDiscovery
                      ? 'common.operations.logs.discoveryNoResponseHint'
                      : 'common.operations.logs.syntheticExplanation',
                  )}
                </p>
              ) : null}
              <dl className="nb-facts log-attempt-facts">
                {attempt.role !== 'user' &&
                  attempt.error_diagnostics?.provider_reason &&
                  (!managedCharityRequest ||
                    attempt.health_impact?.backoff?.reason !==
                      attempt.error_diagnostics.provider_reason) && (
                    <div>
                      <dt>{t('common.operations.logs.failureReason')}</dt>
                      <dd>
                        <AttemptReason
                          failure={{ reason: attempt.error_diagnostics.provider_reason }}
                        />
                      </dd>
                    </div>
                  )}
                <div>
                  <dt>{t('logs.endpointBaseUrl')}</dt>
                  <dd>
                    <DiagnosticValue
                      value={attempt.endpoint_base_url}
                      label={t('logs.endpointBaseUrl')}
                      onFilter={
                        role !== 'user' ? (v) => filterBy('endpoint_base_url', v) : undefined
                      }
                    />
                  </dd>
                </div>
                {'endpoint_note' in attempt && (attempt.endpoint_note || attempt.key_note) ? (
                  <div>
                    <dt>{t('common.operations.logs.notes')}</dt>
                    <dd>
                      {attempt.endpoint_note || '—'} / {attempt.key_note || '—'}
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt>{t('common.operations.logs.endpointKeyId')}</dt>
                  <dd>
                    <DiagnosticValue
                      value={attempt.endpoint_key_id}
                      label={t('common.operations.logs.endpointKeyId')}
                      onFilter={role !== 'user' ? (v) => filterBy('endpoint_key_id', v) : undefined}
                    />
                  </dd>
                </div>
                <div>
                  <dt>{t('common.operations.logs.connectorModel')}</dt>
                  <dd>
                    <GatewayConnectorLabel value={attempt.connector_type} />
                    <br />
                    <DiagnosticValue
                      value={attempt.upstream_model_id}
                      label={t('common.operations.logs.connectorModel')}
                      onFilter={role !== 'user' ? (v) => filterBy('upstream_model', v) : undefined}
                    />
                  </dd>
                </div>
                <div>
                  <dt>
                    {t(
                      attempt.result_kind === 'synthetic' && !isDiscovery
                        ? 'common.operations.logs.recordedStatus'
                        : 'common.operations.logs.upstreamStatus',
                    )}
                  </dt>
                  <dd>
                    {isDiscovery && attempt.result_kind === 'synthetic'
                      ? t('common.operations.logs.discoveryNoResponse')
                      : (attempt.status_code ?? '—')}{' '}
                    <span className="mono">{attempt.upstream_code ?? ''}</span>
                  </dd>
                </div>
                <div>
                  <dt>{t('logs.time')}</dt>
                  <dd>
                    <LogTime at={attempt.started_at} /> ·{' '}
                    {Math.max(0, attempt.completed_at - attempt.started_at)}s
                  </dd>
                </div>
                <div>
                  <dt>{t('logs.tokens')}</dt>
                  <dd>
                    <TokenBuckets row={attempt.usage} />
                  </dd>
                </div>
              </dl>
              {attempt.diag && (
                <Fold plain title={t('logs.diag')}>
                  <p className="mono log-attempt-diagnostic">{attempt.diag}</p>
                </Fold>
              )}
              {(attempt.error_diagnostics !== undefined ||
                attempt.diag ||
                attempt.result_kind === 'synthetic' ||
                (attempt.status_code ?? 0) >= 400) && (
                <FailureDetails
                  failure={attempt.error_diagnostics}
                  showMissing={
                    attempt.role === 'user' ||
                    !managedCharityRequest ||
                    !attempt.health_impact?.backoff
                  }
                />
              )}
              {attempt.role !== 'user' && managedCharityRequest && canReadModels ? (
                managedCharityRequest.charity_model_id &&
                attempt.donation_id &&
                attempt.donation_key_id ? (
                  <div className="nb-actions">
                    <Link
                      className="nb-btn nb-btn--secondary"
                      to={withLogContext(
                        charityManagementPath(
                          attempt.role,
                          managedCharityRequest.charity_model_id,
                          {
                            donationID: attempt.donation_id,
                            keyID: attempt.donation_key_id,
                          },
                        ),
                        logReturnTo,
                      )}
                      state={{ logReturnTo, logPrivate: location.state?.logPrivate }}
                    >
                      {t('common.operations.logs.manageCharityKey')}
                    </Link>
                  </div>
                ) : (
                  <p className="nb-sub">{t('common.operations.logs.charityKeyUnavailable')}</p>
                )
              ) : null}
              {role !== 'user' ? (
                <HeaderFacts
                  role={role}
                  accountID={accountID}
                  requestID={detail.request.id}
                  attempt={Number(attempt.attempt_seq)}
                />
              ) : null}
              {role !== 'user' ? (
                <AttemptErrors
                  readMetadata={readFailureMetadata === attempt.attempt_seq}
                  role={role}
                  requestID={detail.request.id}
                  attempt={Number(attempt.attempt_seq)}
                />
              ) : null}
            </li>
          ))}
        </ol>
      )}
      {!locatingFocus && (
        <PagePagination
          metadata={detail.attempt_pagination}
          resultsId={attemptResults.id}
          requestedPage={focusAttemptSeq === undefined ? page : undefined}
          busy={busy}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
        />
      )}
    </div>
  );
  return (
    <Fold
      plain
      open={open}
      onOpenChange={setOpen}
      title={t('common.operations.logs.attempts')}
      summary={'attempt_count' in detail.request ? detail.request.attempt_count : undefined}
    >
      {table}
    </Fold>
  );
}

interface RoleLogPanelProps {
  role: LogRole;
  language?: string;
  canReadUsers?: boolean;
  canReadModels?: boolean;
  enabled?: boolean;
  onAuthorityLoss?: () => void;
  requestID?: string | null;
  onRequestClose?: () => void;
  accountId?: string;
  scopeReady?: boolean;
  scopeFallback?: ReactNode;
}

export function RoleLogPanel(props: RoleLogPanelProps) {
  const scope = useStationScope(props.role, props.accountId, props.scopeReady);
  const queryClient = useQueryClient();
  const previousScope = useRef({ role: props.role, accountID: scope.accountID });
  useEffect(() => {
    const previous = previousScope.current;
    previousScope.current = { role: props.role, accountID: scope.accountID };
    if (
      !previous.accountID ||
      (previous.role === props.role && previous.accountID === scope.accountID)
    )
      return;
    for (const kind of ['page', 'detail-page', 'headers']) {
      queryClient.removeQueries({
        queryKey: [...numberedLogKeys.root(previous.role), kind, previous.accountID],
      });
    }
  }, [props.role, queryClient, scope.accountID]);
  return <ScopedRoleLogPanel key={`${props.role}:${scope.accountID}`} {...props} {...scope} />;
}

function ScopedRoleLogPanel({
  canReadUsers = true,
  canReadModels = true,
  role,
  enabled = true,
  onAuthorityLoss,
  requestID,
  onRequestClose,
  accountID,
  scopeReady,
  scopeFallback,
  sessionError,
}: RoleLogPanelProps & {
  accountID: string;
  scopeReady: boolean;
  sessionError: unknown;
}) {
  const formatDateTime = useDateTimeFormatter('second');
  const { t } = useTranslation();
  const location = useLocation();
  const logReturnTo = location.pathname + location.search;
  const rejectionDescription = (reason: string) => {
    const counts = /^content has (\d+) characters; minimum is (\d+)$/.exec(reason);
    return counts
      ? t('logs.rejectionContentLength', { actual: counts[1], minimum: counts[2] })
      : typeof rejectionDescriptionKeys[reason] === 'string'
        ? t(rejectionDescriptionKeys[reason])
        : reason;
  };
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchState();
  const station = role === 'admin' ? 'admin' : role === 'steward' ? 'steward' : 'user';
  // Preserve pagination storage while time inputs use the steward context.
  const pageStation = role === 'admin' ? 'admin' : 'user';
  const { state: urlState, patch: patchUrlState } = useLogUrlState(
    role,
    LOG_DEFAULT_PAGE_SIZE,
    scopeReady && accountID ? role + ':' + accountID : '',
  );
  const invalidFilter = Boolean(urlState.rejected);
  const lookbackSeconds = urlState.range ? relativeLogSeconds[urlState.range] : undefined;
  const appliedFilters = useMemo(
    () => validateLogFilter(role, urlState.filters),
    [role, urlState.filters],
  );
  const filter = useMemo(
    () =>
      ({
        ...appliedFilters,
        ...(urlState.fromUnix !== undefined && { from: urlState.fromUnix }),
        ...(urlState.toUnix !== undefined && { to: urlState.toUnix }),
      }) satisfies LogFiltersValue,
    [appliedFilters, urlState.fromUnix, urlState.toUnix],
  );
  const filterKey = JSON.stringify(urlState.range ? [urlState.range, appliedFilters] : filter);
  const pager = useUrlPagePager({
    station: pageStation,
    listType: 'logs',
    scopeKey: accountID,
    scopeReady,
    resetKey: `${role}:${filterKey}`,
  });
  const requestIDValues = searchParams.getAll('request_id');
  const urlRequestID = logRequestID(requestIDValues.length === 1 ? requestIDValues[0] : null);
  const [selectedID, setSelectedID] = useState<string | null>(requestID ?? urlRequestID);
  const previousURLID = useRef(urlRequestID);
  const previousPropID = useRef(requestID);
  useEffect(() => {
    if (urlRequestID !== previousURLID.current) {
      previousURLID.current = urlRequestID;
      setSelectedID(urlRequestID);
    }
  }, [urlRequestID]);
  useEffect(() => {
    if (requestID === undefined || requestID === previousPropID.current) return;
    previousPropID.current = requestID;
    setSelectedID(requestID);
  }, [requestID]);
  const attemptPager = useUrlPagePager({
    station: pageStation,
    listType: 'log-attempts',
    // Opening a request clears its nested URL window below. Deep links and
    // browser history already carry that request's window; closing the panel
    // must not enqueue a new page reset after those parameters were removed.
    scopeKey: accountID,
    scopeReady,
    pageParam: 'attempt_page',
    pageSizeParam: 'attempt_page_size',
    clearOnWindowChange: ATTEMPT_SEQ_PARAM,
  });
  const attemptSeqValues = searchParams.getAll(ATTEMPT_SEQ_PARAM);
  const focusAttemptSeq =
    role !== 'user' &&
    selectedID !== null &&
    selectedID === urlRequestID &&
    attemptSeqValues.length === 1
      ? logAttemptSequence(attemptSeqValues[0])
      : undefined;
  const [revoked, setRevoked] = useState(false);
  const [revokedError, setRevokedError] = useState<unknown>(null);
  const authorityClosedRef = useRef(false);
  const observerEnabled = enabled && scopeReady && !revoked;
  const listEnabled = observerEnabled && !invalidFilter;
  const logs = useRoleLogsPage(
    role,
    accountID,
    pager.page,
    pager.pageSize,
    filter,
    listEnabled,
    lookbackSeconds,
  );
  const refreshOnFocus = useEffectEvent(() => {
    if (logs.settledOrdinaryResult()) logs.refresh();
  });
  useEffect(() => {
    if (!urlState.range) return;
    const refresh = () => refreshOnFocus();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [urlState.range]);
  const detail = useRoleLogDetailPage(
    role,
    accountID,
    selectedID,
    attemptPager.page,
    attemptPager.pageSize,
    observerEnabled,
    focusAttemptSeq,
  );
  const authorityError =
    revokedError ??
    (logAccessLost(sessionError)
      ? sessionError
      : logAccessLost(logs.error)
        ? logs.error
        : logAccessLost(detail.error)
          ? detail.error
          : null);
  const retainedLogData = useRetainedQueryData(
    { data: logs.data, error: authorityError ?? logs.error },
    [role, accountID],
    listEnabled,
  );
  const authorityClosed = revoked || authorityError !== null;

  useEffect(() => {
    if (!authorityError || authorityClosedRef.current) return;
    authorityClosedRef.current = true;
    setRevoked(true);
    setRevokedError(authorityError);
    setSelectedID(null);
    patchUrlState(
      { filters: {}, fromUnix: undefined, toUnix: undefined },
      { clearDetail: true, replace: true },
    );
    for (const kind of ['page', 'detail-page', 'headers']) {
      queryClient.removeQueries({ queryKey: [...numberedLogKeys.root(role), kind, accountID] });
    }
    if (isUnauthorized(authorityError))
      clearStationSession(queryClient, role === 'admin' ? 'admin' : 'steward');
    onAuthorityLoss?.();
  }, [accountID, authorityError, onAuthorityLoss, patchUrlState, queryClient, role]);

  const fields = useMemo<readonly LogFilterField[]>(() => {
    const values: LogFilterField[] = [
      {
        name: 'outcome',
        label: t('logs.outcomeFilter'),
        ariaLabel: t('logs.outcomeFilter'),
        options: [
          { value: '', label: t('common.all') },
          { value: 'failed', label: t('logs.finalFailure') },
          { value: 'success', label: t('logs.finalSuccess') },
          { value: 'cancelled', label: t(RESULT_LABEL_KEYS.cancelled) },
          ...(role === 'user'
            ? []
            : [
                { value: 'before_dispatch', label: t('logs.beforeDispatch') },
                { value: 'actual_backoff', label: t('logs.actualBackoff') },
              ]),
        ],
      },
      {
        name: 'operation',
        label: t('logs.operation'),
        ariaLabel: t('logs.operation'),
        options: [
          { value: '', label: t('common.all') },
          ...MODEL_TYPES.map((value) => ({ value, label: t(MODEL_TYPE_LABEL_KEYS[value]) })),
          { value: 'model_discovery', label: t('common.operations.logs.route.modelDiscovery') },
        ],
      },
      {
        name: 'phase',
        label: t('logs.phase'),
        ariaLabel: t('logs.phase'),
        options: [
          { value: '', label: t('logs.phaseAll') },
          { value: 'pre_handler', label: t('logs.phasePreHandler') },
          { value: 'handler', label: t('logs.phaseHandler') },
        ],
      },
    ];
    if (role === 'user')
      values.push({
        name: 'model',
        label: t('common.model'),
        ariaLabel: t('common.model'),
        placeholder: t('common.operations.logs.presentation.modelPlaceholder'),
      });
    if (role !== 'user')
      values.push({
        name: 'user_id',
        label: t('common.userId'),
        ariaLabel: t('common.userId'),
        placeholder: t('common.operations.logs.presentation.userPlaceholder'),
        inputMode: 'numeric',
      });
    if (role !== 'user') {
      values.push(
        {
          name: 'error_category',
          label: t('common.failure.categoryLabel'),
          ariaLabel: t('common.failure.categoryLabel'),
          options: [
            { value: '', label: t('common.failure.allCategories') },
            ...FAILURE_CATEGORIES.map((value) => ({ value, label: t(failureCategoryKey(value)) })),
          ],
        },
        {
          name: 'error_phase',
          label: t('common.failure.phaseLabel'),
          ariaLabel: t('common.failure.phaseLabel'),
          options: [
            { value: '', label: t('common.failure.allPhases') },
            ...FAILURE_PHASES.map((value) => ({ value, label: t(failurePhaseKey(value)) })),
          ],
        },
      );
      values.push({
        name: 'discord_id',
        label: t('logs.callerDiscordId'),
        ariaLabel: t('logs.callerDiscordId'),
        placeholder: t('common.operations.logs.discordFilterHint'),
        inputMode: 'numeric',
      });
      values.push({
        name: 'usage_total_mismatch',
        label: t('common.operations.logs.usageTotalMismatchFilter'),
        ariaLabel: t('common.operations.logs.usageTotalMismatchFilter'),
        options: [
          { value: '', label: t('common.operations.logs.usageTotalMismatchAll') },
          { value: 'true', label: t('common.operations.logs.usageTotalMismatchOnly') },
          { value: 'false', label: t('common.operations.logs.noUsageMismatch') },
        ],
      });
      values.push({
        name: 'endpoint_key_id',
        label: t('common.operations.logs.endpointKeyId'),
        ariaLabel: t('common.operations.logs.endpointKeyId'),
        inputMode: 'numeric',
      });
      values.push({
        name: 'endpoint_base_url',
        label: t('logs.endpointBaseUrl'),
        ariaLabel: t('logs.endpointBaseUrl'),
      });
      values.push({
        name: 'upstream_model',
        label: t('logs.upstreamModel'),
        ariaLabel: t('logs.upstreamModel'),
        placeholder: t('common.operations.logs.presentation.upstreamPlaceholder'),
      });
      values.push({
        name: 'charity_model',
        label: t('common.operations.logs.charityModelFilter'),
        ariaLabel: t('common.operations.logs.charityModelFilter'),
        placeholder: t('common.operations.logs.charityModelFilterHint'),
      });
    }
    values.push({
      name: 'error_code',
      label: t('logs.errorCode'),
      ariaLabel: t('logs.errorCode'),
      placeholder: t('logs.errorCodeExample'),
    });
    values.push({
      name: 'status',
      label: t('logs.httpStatus'),
      ariaLabel: t('logs.httpStatus'),
      inputMode: 'numeric',
      placeholder: t('logs.statusExample'),
    });
    return values;
  }, [role, t]);
  const routeLabel = (route: LogRouteKind) => t(ROUTE_LABEL_KEYS[route]);
  const resultLabel = (row: RoleLogRow) =>
    logResult(row).key === 'discoveryAccepted'
      ? t('common.operations.logs.discoveryAccepted')
      : row.caller_result_class
        ? t(RESULT_LABEL_KEYS[row.caller_result_class])
        : t('common.operations.logs.resultValue.pending');

  const alertOrigin =
    role === 'admin' && searchParams.has('return_to')
      ? listReturnPath({ returnTo: searchParams.get('return_to') }, '/alerts')
      : undefined;
  const [jump, setJump] = useState<{ request: string; seq: string }>();
  const clearDetailURL = () => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (!alertOrigin) next.delete('return_to');
        next.delete('request_id');
        next.delete('attempt_page');
        next.delete('attempt_page_size');
        next.delete(ATTEMPT_SEQ_PARAM);
        const actualPage =
          logs.searchStatus === 'complete' ? logs.data?.pagination.page : undefined;
        if (actualPage !== undefined) next.set('page', actualPage);
        next.set('page_size', String(pager.pageSize));
        return next;
      },
      { replace: true },
    );
  };
  const closeDetail = () => {
    setJump(undefined);
    setSelectedID(null);
    onRequestClose?.();
    clearDetailURL();
  };
  const openDetail = (id: string) => {
    setJump(undefined);
    setSelectedID(id);
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (!alertOrigin) next.delete('return_to');
      next.set('request_id', id);
      const actualPage = logs.searchStatus === 'complete' ? logs.data?.pagination.page : undefined;
      if (actualPage !== undefined) next.set('page', actualPage);
      next.set('page_size', String(pager.pageSize));
      next.delete('attempt_page');
      next.delete('attempt_page_size');
      next.delete(ATTEMPT_SEQ_PARAM);
      return next;
    });
  };
  const applyFilters = (
    next: {
      filters: Record<string, string>;
      fromUnix?: number;
      toUnix?: number;
      range?: RelativeLogRange;
    },
    keepFilters?: readonly string[],
  ) => {
    const currentFilters =
      next.range === urlState.range &&
      next.fromUnix === urlState.fromUnix &&
      next.toUnix === urlState.toUnix &&
      JSON.stringify(validateLogFilter(role, next.filters)) === JSON.stringify(appliedFilters);
    if (!invalidFilter && currentFilters && !next.range && pager.page === '1') {
      if (logs.searchStatus === 'canceled') logs.refresh();
      if (logs.searchStatus === 'error') logs.retry();
    }
    setSelectedID(null);
    // Renew the time period together with navigation. Otherwise the old
    // page starts its own relative search before the first page loads.
    startTransition(() => {
      if (!invalidFilter && currentFilters && next.range) logs.refresh();
      patchUrlState({ ...next, page: 1 }, { clearDetail: true, keepFilters });
    });
  };

  const filterActions = useRef<LogFilterActions>(null);
  const filterBy = (field: string, value: string) =>
    filterActions.current?.fromDetail(field, value);
  const routeSummary = (route: LogRouteKind) =>
    route === 'model_discovery'
      ? t('common.operations.logs.presentation.models')
      : route.endsWith('chat_completions')
        ? t('common.operations.logs.presentation.chat')
        : route.endsWith('embeddings')
          ? t('common.operations.logs.presentation.embeddings')
          : route.endsWith('images_generations')
            ? t('common.operations.logs.presentation.images')
            : t(MODEL_TYPE_LABEL_KEYS[route.replace(/^(openai|charity)_/, '') as ModelType]);
  const modelCell = (row: RoleLogRow) => {
    const model = 'model' in row ? row.model : row.charity_model;
    const kind =
      row.route_kind === 'model_discovery'
        ? routeSummary(row.route_kind)
        : t(
            row.route_kind.startsWith('charity_')
              ? 'common.operations.logs.presentation.charity'
              : 'common.operations.logs.presentation.personal',
          ) +
          ' · ' +
          routeSummary(row.route_kind);
    const charity = row.route_kind.startsWith('charity_');
    const mode =
      charity && (row.requested_streaming == null ? t('logs.modeUnknown') : requestMode(row));
    return (
      <span className="log-model">
        {model && (
          <span className="mono" title={model}>
            {model}
          </span>
        )}
        <span className={model ? 'log-model__kind nb-sub' : 'log-model__kind'}>
          {kind}
          {mode && (
            <>
              {' '}
              · <span>{withWordBreaks(mode, ['请求方式', '非流式'])}</span>
            </>
          )}
        </span>
      </span>
    );
  };
  const usageCell = (row: RoleLogRow) => {
    if (row.usage.usage_unknown) return '—';
    const read = row.usage.cache_read_input_tokens;
    const write = row.usage.cache_write_input_tokens;
    const input = (
      BigInt(row.usage.uncached_input_tokens) +
      BigInt(read) +
      BigInt(write)
    ).toString();
    return (
      <span className="log-usage">
        <UsagePair label={t('common.operations.logs.presentation.totalInput')} count={input} />{' '}
        <UsagePair label={t('common.usageDetails.output')} count={row.usage.output_tokens} />
        {read !== '0' || write !== '0' ? (
          <span className="nb-sub">
            {read !== '0' && (
              <UsagePair label={t('common.usageDetails.cache_read_input')} count={read} />
            )}
            {read !== '0' && write !== '0' && ' '}
            {write !== '0' && (
              <UsagePair label={t('common.usageDetails.cache_write_input')} count={write} />
            )}
          </span>
        ) : null}
      </span>
    );
  };
  const requestMode = (row: RoleLogRow) =>
    t(
      row.requested_streaming == null
        ? 'common.operations.logs.facts.unknown'
        : row.requested_streaming
          ? 'common.operations.logs.facts.streaming'
          : 'common.operations.logs.facts.nonStreaming',
    );
  const actionLabels = {
    short_content_deduction: t('common.operations.logs.facts.short_content_deduction'),
    short_content_ban: t('common.operations.logs.facts.short_content_ban'),
    short_content_suspension: t('common.operations.logs.facts.short_content_suspension'),
    rpm_ban: t('common.operations.logs.facts.rpm_ban'),
    client_rule_ban: t('common.operations.logs.facts.client_rule_ban'),
    context_penalty: t('common.operations.logs.facts.context_penalty'),
  };
  const actionList = (row: RoleLogRow) =>
    row.automatic_actions == null
      ? t('common.operations.logs.facts.unknown')
      : row.automatic_actions.length === 0
        ? t('common.operations.logs.facts.noActions')
        : row.automatic_actions.map((action, index, actions) => (
            <span className="log-result__action" key={`${action}:${index}`}>
              {actionLabels[action]}
              {index < actions.length - 1 && ' · '}
            </span>
          ));
  function duration(row: RoleLogRow) {
    if (row.completed_at === null) return '—';
    const seconds = row.completed_at - row.started_at;
    return t(
      seconds === 1
        ? 'common.operations.logs.presentation.seconds_one'
        : 'common.operations.logs.presentation.seconds_other',
      { seconds },
    );
  }
  const columns: LogColumn<RoleLogRow>[] = [
    {
      key: 'time',
      header: t('logs.time'),
      cell: 'meta',
      align: 'nowrap',
      render: (row) => <LogTime at={row.started_at} />,
    },
    ...(role !== 'user'
      ? [
          {
            key: 'user',
            header: t('common.history.originalIdentity'),
            cell: 'title' as const,
            render: (row: RoleLogRow) =>
              row.role !== 'user' ? (
                <LogOriginIdentity
                  value={row}
                  role={row.role}
                  canOpen={canReadUsers}
                  compact
                  nickname={
                    row.origin_discord_id &&
                    row.origin_discord_id === row.caller_identity?.discord_id
                      ? row.caller_identity.discord_nickname
                      : null
                  }
                />
              ) : (
                '—'
              ),
          },
        ]
      : []),
    {
      key: 'model',
      header: t('common.model'),
      cell: role === 'user' ? 'title' : 'meta',
      render: modelCell,
    },
    {
      key: 'result',
      header: t('common.operations.logs.result'),
      cell: 'status',
      render: (row) => (
        <>
          <LogResultBadge row={row} />
          {Boolean(row.ignored_parameters?.count) && (
            <span className="nb-sub">
              {t('logs.samplingBrief', { count: row.ignored_parameters?.count })}
            </span>
          )}
          {row.route_kind.startsWith('charity_') && row.automatic_actions?.length !== 0 && (
            <span className="nb-sub">
              {row.automatic_actions == null ? t('logs.actionsUnknown') : actionList(row)}
            </span>
          )}
        </>
      ),
    },
    {
      key: 'elapsed',
      header: t('common.logDuration'),
      cell: 'meta',
      render: (row) => (
        <>
          {duration(row)}
          {'attempt_count' in row && (
            <span className="nb-sub">
              {t(
                row.attempt_count === '1'
                  ? 'common.operations.logs.attemptCount_one'
                  : 'common.operations.logs.attemptCount_other',
                { amount: row.attempt_count },
              )}
            </span>
          )}
        </>
      ),
    },
    { key: 'usage', header: t('logs.tokens'), cell: 'meta', align: 'num', render: usageCell },
    {
      key: 'charge',
      header: t('common.operations.logs.charge'),
      cell: 'meta',
      align: 'num',
      render: (row) => (
        <span className="nb-amount">
          <CreditNumber value={formatCredits(row.usage.charge)} wrapThousands />
        </span>
      ),
    },
  ];

  const modelManagement = (row: RoleLogRow) =>
    canReadModels && row.role !== 'user' && row.route_kind.startsWith('charity_') ? (
      row.charity_model_id ? (
        <Link
          className="nb-btn nb-btn--secondary"
          to={withLogContext(charityManagementPath(row.role, row.charity_model_id), logReturnTo)}
          state={{ logReturnTo, logPrivate: location.state?.logPrivate }}
        >
          {t('common.operations.logs.manageCharityModel')}
        </Link>
      ) : (
        <span className="nb-sub">{t('common.operations.logs.charityModelUnavailable')}</span>
      )
    ) : null;

  let detailBody: ReactNode = null;
  if (selectedID && detail.isPending) detailBody = t('common.loading');
  else if (selectedID && detail.error)
    detailBody =
      isApiError(detail.error) && detail.error.code === 'not_found' ? (
        <p role="status">
          {t(
            role === 'user'
              ? 'common.operations.logs.requestUnavailable'
              : focusAttemptSeq !== undefined
                ? 'common.operations.logs.attemptUnavailable'
                : 'logs.lookupMissing',
          )}
        </p>
      ) : (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      );

  const detailData = detail.error ? undefined : detail.data;
  const detailRequest = detailData ? requestFrom(detailData) : null;
  const sentStatus = detailData?.delivery?.http_status;
  const finalStatus = detailRequest?.caller_status;
  const statusDifference =
    sentStatus != null && finalStatus != null && sentStatus !== finalStatus
      ? t('logs.statusDifference', { sent: sentStatus, final: finalStatus })
      : undefined;
  const writeFailed = detailData?.delivery?.failed === true;
  const writeFailure = writeFailed ? t('logs.recovery.writeFailure') : undefined;
  const outcome = detailRequest && logResult(detailRequest);
  const failureGroups =
    role !== 'user' && detailData && 'failure_summary' in detailData
      ? detailData.failure_summary
      : undefined;
  const attemptSummaries =
    detailData && 'attempts' in detailData
      ? detailData.attempts.data.map((attempt) => {
          const status =
            attempt.status_code == null
              ? undefined
              : attempt.result_kind === 'response'
                ? 'HTTP ' + attempt.status_code
                : t('common.operations.logs.recordedStatus') + ' ' + attempt.status_code;
          return [
            t('common.operations.logs.attemptNumber', { number: attempt.attempt_seq }),
            attempt.result_kind === 'synthetic'
              ? t('common.operations.logs.platformRecord')
              : undefined,
            status,
            attempt.upstream_model_id,
            attempt.role !== 'user' && detailRequest && isCharityRoute(detailRequest.route_kind)
              ? attemptHealthSummary(attempt, t, formatDateTime)
              : undefined,
          ].filter(Boolean);
        })
      : [];
  const detailFields =
    detailData && detailRequest
      ? [
          {
            label: t('common.operations.logs.request'),
            value: <CopyValue value={detailRequest.id} label={t('logs.lookupLabel')} />,
          },
          ...(role !== 'user' &&
          (detailRequest.role === 'admin' || detailRequest.role === 'steward')
            ? [
                {
                  label: t('logs.charityModel'),
                  value: detailRequest.charity_model ?? '—',
                },
                {
                  label: t('common.history.originalIdentity'),
                  value: (
                    <LogOriginIdentity
                      canOpen={canReadUsers}
                      value={detailRequest}
                      role={detailRequest.role}
                    />
                  ),
                },
                {
                  label: t('logs.caller'),
                  value: <CallerIdentity identity={detailRequest.caller_identity} />,
                },
              ]
            : []),
          { label: t('logs.time'), value: <LogTime at={detailRequest.started_at} /> },
          {
            label: t('common.model'),
            value:
              'model' in detailRequest ? detailRequest.model : (detailRequest.charity_model ?? '—'),
          },
          {
            label: t('common.operations.logs.presentation.duration'),
            value: duration(detailRequest),
          },
          { label: t('logs.routeKind'), value: routeLabel(detailRequest.route_kind) },
          ...(detailRequest.route_kind.endsWith('_chat_completions') ||
          detailRequest.route_kind.endsWith('_responses')
            ? [
                {
                  label: t('logs.samplingPolicy'),
                  value: detailRequest.ignored_parameters?.count
                    ? t('logs.samplingSent', {
                        count: detailRequest.ignored_parameters.count,
                        names: detailRequest.ignored_parameters.names.join(', '),
                      })
                    : detailRequest.auto_ignore_unsupported_parameters == null
                      ? t('logs.samplingUnknown')
                      : detailRequest.auto_ignore_unsupported_parameters
                        ? t('logs.samplingEmpty')
                        : t('logs.samplingDisabled'),
                },
              ]
            : []),
          ...(detailRequest.route_kind.startsWith('charity_')
            ? [
                {
                  label: t('common.operations.logs.facts.mode'),
                  value: requestMode(detailRequest),
                },
                {
                  label: t('common.operations.logs.facts.actions'),
                  value: actionList(detailRequest),
                },
              ]
            : []),
          {
            label: t('logs.phase'),
            value: t(
              detailRequest.phase === 'pre_handler' ? 'logs.phasePreHandler' : 'logs.phaseHandler',
            ),
          },
          ...(detailRequest.phase === 'pre_handler'
            ? [
                {
                  label: t('logs.rejectionStage'),
                  value:
                    detailRequest.rejection_stage === null
                      ? '—'
                      : t(
                          {
                            authorization: 'logs.rejectionStages.authorization',
                            flow: 'logs.rejectionStages.flow',
                            preflight: 'logs.rejectionStages.preflight',
                          }[detailRequest.rejection_stage],
                        ),
                },
                { label: t('logs.rejectionReason'), value: detailRequest.rejection_reason },
              ]
            : []),
          ...(detailRequest.phase === 'pre_handler'
            ? [
                {
                  label: t('logs.requestRoute'),
                  value: `${detailRequest.request_method} ${detailRequest.request_path}`,
                },
              ]
            : []),
          {
            label: t('common.operations.logs.callerResult'),
            technical: true,
            value: `${resultLabel(detailRequest)} / ${detailRequest.caller_status ?? '—'}`,
          },
          {
            label: t('common.operations.logs.callerError'),
            technical: true,
            value: (
              <DiagnosticValue
                value={detailRequest.caller_error_code}
                label={t('logs.errorCode')}
                onFilter={(v) => filterBy('error_code', v)}
              />
            ),
          },
          {
            label: t('logs.tokens'),
            value: (
              <div className="nb-stack">
                <TokenBuckets row={detailRequest.usage} />
                {detailRequest.role !== 'user' ? (
                  <UsageMismatchBadge visible={detailRequest.usage_total_mismatch} />
                ) : null}
              </div>
            ),
          },
          ...(role !== 'user'
            ? [
                {
                  label: t('common.audit.source'),
                  wide: true,
                  value: (
                    <RequestSource
                      key={`${accountID}:${detailRequest.id}`}
                      role={role}
                      requestID={detailRequest.id}
                    />
                  ),
                },
              ]
            : []),
          {
            label: t('common.operations.logs.charge'),
            value: (
              <span className="nb-amount">
                <CreditNumber value={formatCredits(detailRequest.usage.charge)} wrapThousands />
              </span>
            ),
          },
          ...('kind' in detailData && detailData.kind === 'charity'
            ? [
                {
                  label: t('common.operations.logs.result'),
                  value: t(RESULT_LABEL_KEYS[detailData.caller_safe_result.class]),
                },
              ]
            : []),
        ]
      : detailBody
        ? [{ label: t('logs.details'), value: detailBody }]
        : [];

  const title =
    role === 'admin'
      ? t('admin.logs.logsTitle')
      : role === 'user'
        ? t('user.logs.title')
        : t('common.operations.logs.stewardTitle');
  const results = usePageResults(title);
  const empty =
    role === 'admin'
      ? t('admin.logs.noLogs')
      : role === 'user'
        ? t('user.logs.empty')
        : t('common.operations.logs.stewardEmpty');
  const emptyBody =
    role === 'admin'
      ? t('admin.logs.noLogsBody')
      : role === 'user'
        ? t('user.logs.emptyBody')
        : t('common.operations.logs.stewardEmptyBody');

  if (authorityClosed) {
    return (
      <Card>
        <ErrorState error={authorityError ?? revokedError} />
      </Card>
    );
  }

  if (!enabled || !scopeReady || !accountID)
    return (
      scopeFallback ?? (
        <Card>
          <LoadingState />
        </Card>
      )
    );

  const pageData = invalidFilter ? undefined : retainedLogData;
  const listBusy = logs.isFetching || logs.searchStatus === 'canceling';
  const listComplete = logs.searchStatus === 'complete';
  const hasRows = Boolean(pageData?.data.length);
  const selectedIndex = pageData?.data.findIndex((row) => row.id === selectedID) ?? -1;
  const exportFilters = !urlState.range
    ? filter
    : listComplete && !logs.isPlaceholderData && logs.data?.period
      ? { ...filter, ...logs.data.period }
      : undefined;
  const exportMenu =
    !invalidFilter && exportFilters ? (
      <LogExportMenu role={role} filters={exportFilters} onAccessLost={setRevokedError} />
    ) : null;
  return (
    <Card className={`nb-stack log-panel log-panel--${role}`}>
      {role === 'steward' && <h2 className="sr-only">{title}</h2>}
      {role !== 'user' ? <GlobalPressure role={role} accountID={accountID} /> : null}
      {alertOrigin && !selectedID && <Link to={alertOrigin}>{t('logs.returnToAlert')}</Link>}
      <InspectionWorkspace
        selected={selectedID}
        title={
          <>
            {t('logs.drawerTitle')}{' '}
            <bdi className="inspection-request-id" dir="ltr">
              {selectedID}
            </bdi>
          </>
        }
        closeLabel={t('common.close')}
        onClose={closeDetail}
        navigation={
          pageData &&
          selectedIndex >= 0 && (
            <>
              <Button
                type="button"
                variant="secondary"
                disabled={selectedIndex === 0}
                onClick={() => openDetail(pageData.data[selectedIndex - 1].id)}
              >
                {t('common.logAdjacentPrevious')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={selectedIndex + 1 >= pageData.data.length}
                onClick={() => openDetail(pageData.data[selectedIndex + 1].id)}
              >
                {t('common.logAdjacentNext')}
              </Button>
            </>
          )
        }
        detail={
          <LogReadError value={setRevokedError}>
            {alertOrigin && (
              <Link className="nb-btn nb-btn--secondary" to={alertOrigin}>
                {t('logs.returnToAlert')}
              </Link>
            )}
            <LogDetailPanel
              key={selectedID}
              fields={detailFields}
              headers={
                role !== 'user' && detailRequest ? (
                  <HeaderFacts role={role} accountID={accountID} requestID={detailRequest.id} />
                ) : null
              }
              diagnostics={
                detailRequest
                  ? {
                      label: t('common.operations.logs.request'),
                      text: [
                        detailRequest.id,
                        formatDateTime(detailRequest.started_at),
                        resultLabel(detailRequest),
                        statusDifference,
                        writeFailure,
                        detailRequest.request_path,
                        detailRequest.caller_error_code,
                        detailRequest.caller_status,
                        detailRequest.rejection_detail?.field,
                        detailRequest.rejection_detail &&
                          rejectionDescription(detailRequest.rejection_detail.reason),
                        ...attemptSummaries.map((parts) => parts.join(' · ')),
                      ]
                        .filter((value) => value != null)
                        .join('\n'),
                    }
                  : undefined
              }
              result={
                detailRequest && outcome ? (
                  <>
                    <Note
                      tone={
                        writeFailed && detailRequest.caller_result_class === 'success'
                          ? 'warn'
                          : outcome.tone
                      }
                      title={withWordBreaks(
                        [
                          t(
                            logResultCopyKey(
                              role,
                              outcome.key,
                              detailRequest.rejection_reason ?? detailRequest.caller_error_code,
                            ),
                            {
                              status: detailRequest.caller_status ?? '—',
                            },
                          ),
                          writeFailure,
                        ]
                          .filter(Boolean)
                          .join(' · '),
                        ['发送', '回复', '出错'],
                      )}
                    >
                      {statusDifference && (
                        <p>
                          {withWordBreaks(statusDifference.replace('HTTP ', 'HTTP\u00a0'), [
                            '本站',
                            '最终',
                            '状态码',
                          ])}
                        </p>
                      )}
                      {detailRequest.phase === 'pre_handler' && !statusDifference && (
                        <p>
                          {t('logs.stoppedBeforeDispatch', { status: detailRequest.caller_status })}
                        </p>
                      )}
                      {((detailRequest.phase === 'pre_handler' &&
                        detailRequest.rejection_reason !== 'service_unavailable') ||
                        detailRequest.rejection_detail) && (
                        <div className="log-outcome__reason">
                          <strong>
                            {t('logs.rejectionDetail')}
                            {detailRequest.rejection_detail?.parameter_source &&
                              ' · ' +
                                t(
                                  (
                                    {
                                      client: 'logs.sentByClient',
                                      personal_setting: 'logs.fromPersonalSettings',
                                      charity_setting: 'logs.fromCharitySettings',
                                    } as const
                                  )[detailRequest.rejection_detail.parameter_source],
                                )}
                          </strong>
                          <p>
                            {detailRequest.rejection_detail
                              ? `${rejectionFieldLabel(detailRequest.rejection_detail.field, t)}: ${rejectionDescription(detailRequest.rejection_detail.reason)}`
                              : t('logs.rejectionDetailMissing')}
                          </p>
                        </div>
                      )}
                      {detailRequest.rejection_detail?.suggestion ? (
                        <div className="log-outcome__reason">
                          <strong>{t('logs.rejectionSuggestion')}</strong>
                          <p>{rejectionDescription(detailRequest.rejection_detail.suggestion)}</p>
                        </div>
                      ) : null}
                      <LogRecovery
                        request={detailRequest}
                        hasFailureSummary={Boolean(failureGroups?.length)}
                        writeFailed={writeFailed}
                      />
                    </Note>
                    {Boolean(failureGroups?.length) && (
                      <AttemptFailureSummary groups={failureGroups} />
                    )}
                    {detailData && 'route_decision' in detailData && detailData.route_decision && (
                      <RequestRouteDecision decision={detailData.route_decision} />
                    )}
                    {detailData && 'attempts' in detailData && (
                      <>
                        {attemptSummaries.length > 0 && (
                          <ol
                            className="log-attempt-summary"
                            role="list"
                            aria-label={t('logs.attemptSummary')}
                          >
                            {attemptSummaries.map((parts, index) => {
                              const line = (
                                <span className="log-attempt-line">
                                  {parts.map((part, i) => (
                                    <span key={i}>
                                      {i > 0 && <span> · </span>}
                                      {part}
                                    </span>
                                  ))}
                                </span>
                              );
                              return (
                                <li key={index}>
                                  {failedAttempt(detailData.attempts.data[index]) ? (
                                    <button
                                      type="button"
                                      className="nb-btn nb-btn--ghost"
                                      onClick={() =>
                                        setJump({
                                          request: detailRequest.id,
                                          seq: detailData.attempts.data[index].attempt_seq,
                                        })
                                      }
                                    >
                                      {line}
                                    </button>
                                  ) : (
                                    line
                                  )}
                                </li>
                              );
                            })}
                          </ol>
                        )}
                        <AttemptTable
                          key={detailRequest.id}
                          detail={detailData}
                          filterBy={filterBy}
                          logReturnTo={logReturnTo}
                          role={role}
                          accountID={accountID}
                          canReadModels={canReadModels}
                          endpointKeyID={role === 'user' ? undefined : filter.endpoint_key_id}
                          page={attemptPager.page}
                          busy={detail.isFetching}
                          onRefresh={() => void detail.refetch()}
                          readFailureMetadata={
                            jump?.request === detailRequest.id ? jump.seq : undefined
                          }
                          focusAttemptSeq={
                            jump?.request === detailRequest.id ? jump.seq : focusAttemptSeq
                          }
                          locatingFocus={focusAttemptSeq !== undefined && detail.isPlaceholderData}
                          onPageChange={(page) => {
                            setJump(undefined);
                            attemptPager.setPage(page);
                          }}
                          onPageSizeChange={(size) => {
                            setJump(undefined);
                            attemptPager.setPageSize(size);
                          }}
                        />
                      </>
                    )}
                    {(detailRequest.phase !== 'pre_handler' ||
                      (detailRequest.role !== 'user' && detailRequest.charity_model_id)) &&
                      modelManagement(detailRequest)}
                    <Fold
                      plain
                      title={t('common.failure.deliveryTitle')}
                      defaultOpen={writeFailed || Boolean(statusDifference)}
                      key={detailRequest.id}
                    >
                      <RequestDelivery
                        delivery={detailData?.delivery}
                        result={resultLabel(detailRequest)}
                      />
                    </Fold>
                  </>
                ) : null
              }
            />
          </LogReadError>
        }
      >
        <LogFilters
          ref={filterActions}
          onOpenRequest={openDetail}
          station={station}
          fields={fields}
          state={urlState}
          onApply={applyFilters}
        />
        {role !== 'user' && filter.endpoint_key_id ? (
          <p className="inline-notice" role="status">
            {t('common.operations.logs.keyFilterNotice', { id: filter.endpoint_key_id })}
          </p>
        ) : null}
        {!invalidFilter && (
          <div className="log-results-tools" {...results}>
            <LogSearchFeedback
              state={logs.searchStatus}
              hasEarlierResults={!listComplete && hasRows}
              error={logs.error}
              onCancel={logs.cancel}
              onRetry={logs.retry}
              onSearchAgain={logs.refresh}
            />
            <div className="log-results-actions">
              <Button type="button" disabled={listBusy} onClick={logs.refresh}>
                {t('common.refresh')}
              </Button>
              {exportMenu}
            </div>
            {!listComplete && (!exportFilters || hasRows) && (
              <p className="log-results-notice">
                {t(exportFilters ? 'logs.exportEarlier' : 'logs.exportWait')}
              </p>
            )}
          </div>
        )}
        {role === 'user' &&
          !invalidFilter &&
          !pageData &&
          (logs.searchStatus === 'loading' || logs.searchStatus === 'long') && (
            <div className="log-pending-rows" aria-hidden="true">
              {Array.from({ length: 6 }, (_, row) => (
                <Skeleton key={row} />
              ))}
            </div>
          )}
        {pageData && (hasRows || listComplete) ? (
          <div className="nb-stack" aria-busy={listBusy}>
            {pageData.data.length === 0 ? (
              <EmptyState title={empty} body={emptyBody} />
            ) : (
              <LogTable
                caption={title}
                columns={columns}
                rows={pageData.data}
                rowKey={(row) => row.id}
                actions={(row) => (
                  <div className="nb-actions">
                    <Button
                      type="button"
                      data-inspect-id={row.id}
                      data-inspect-trigger=""
                      aria-current={selectedID === row.id || undefined}
                      onClick={() => openDetail(row.id)}
                    >
                      {t('logs.details')}
                    </Button>
                    {row.role !== 'user' && row.charity_model_id ? modelManagement(row) : null}
                  </div>
                )}
              />
            )}
            <PagePagination
              metadata={pageData.pagination}
              resultsId={results.id}
              requestedPage={listComplete && !logs.isPlaceholderData ? pager.page : undefined}
              busy={listBusy}
              onPageChange={(page) => {
                if (logs.error && page === pageData.pagination.page) revealPageResults(results.id);
                if (logs.error && page === pager.page) logs.retry();
                else pager.setPage(page);
              }}
              onPageSizeChange={(size) => {
                if (logs.error && size === pageData.pagination.page_size)
                  revealPageResults(results.id);
                if (logs.error && size === pager.pageSize) logs.retry();
                else pager.setPageSize(size);
              }}
            />
          </div>
        ) : null}
        {role !== 'user' && accountID ? (
          <RawStorageSummary key={`${role}:${accountID}`} role={role} accountID={accountID} />
        ) : null}
      </InspectionWorkspace>
    </Card>
  );
}
