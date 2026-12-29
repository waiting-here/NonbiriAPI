import { type ReactNode } from 'react';
import { useSearchState } from '@shared/operations/useSearchState';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, ErrorState, LoadingState } from '@shared/components/States';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { shouldRetry } from '@shared/query/client';
import { isTemporaryReadError } from '@shared/query/http';
import { Field } from '@shared/components/ui/Field';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { Fold } from '@shared/components/ui/Fold';
import { PagePagination } from '@shared/operations/PagePagination';
import { isPageNumber, isPageSize } from '@shared/operations/pageNumbers';
import { useReviewTime } from './reviewScope';
import { riskAPI, type Filters, type RiskRole, type TaskKind, type TaskScan } from './api';
import { scanReasonKey } from './scanReason';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { ReviewFilters, ReviewOptions } from './ReviewFilters';
import {
  selectTask,
  taskPrefix,
  usageSignal,
  type ReviewSearch,
  type ReviewWindow,
} from './auditWindow';
import { LiveResults } from './LiveResults';
import { useReviewSearch } from './reviewNavigation';
import { usePageResults, usePageTurnOnMount } from '@shared/operations/usePageResults';

const running = (scan?: TaskScan) => scan?.state === 'running' || scan?.state === 'queued';
const options = { retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false } as const;

export interface TaskProps<T> {
  role: RiskRole;
  scopeKey: string;
  kind: TaskKind;
  userID?: string;
  filters: Filters;
  canManage: boolean;
  renderRows: (items: T[], window: ReviewWindow) => ReactNode;
}
export function TaskScans<T>(props: TaskProps<T>) {
  return props.canManage ? <SavedResults {...props} /> : <LiveResults {...props} />;
}
function SavedResults<T>(props: TaskProps<T>) {
  const { role, scopeKey, filters, kind, userID, renderRows } = props;
  const { t } = useTranslation();
  const formatDateTime = useReviewTime();
  const [params, setParams] = useSearchState();
  const search = useReviewSearch(kind);
  const { request: requestTurn, reveal } = usePageTurnOnMount();
  const results = usePageResults(t('common.auditScans.publishedResults'));
  const prefix = taskPrefix[kind];
  const rawPage = params.get(prefix + 'page');
  const page = isPageNumber(rawPage) ? rawPage : '1';
  const rawSize = Number(params.get(prefix + 'size'));
  const size = isPageSize(rawSize) && rawSize !== 10 ? rawSize : 20;
  const signal = usageSignal(params.get('audit_signal'));
  const client = useQueryClient();
  const key = ['risk', role, scopeKey, 'tasks'];
  const recent = useQuery({
    queryKey: [...key, 'recent'],
    queryFn: ({ signal: abort }) => riskAPI(role).recentTasks(abort),
    refetchInterval: ({ state }) =>
      state.data?.some(running) && (!state.error || shouldRetry(0, state.error)) ? 2500 : false,
    ...options,
  });
  const recentScans = recent.error && !isTemporaryReadError(recent.error) ? undefined : recent.data;
  const visible =
    recentScans?.filter((item) => item.kind === kind && item.user_id === userID) ?? [];
  const active = recentScans?.filter(running) ?? [];
  const latest =
    kind === 'users' &&
    !params.has(prefix + 'scan') &&
    !params.has('audit_signal') &&
    !filters.from &&
    !filters.lookback_hours &&
    filters.kind === 'total'
      ? visible.find(
          (s) => s.signal === 'any' && s.call_kind === 'total' && s.to - s.from === 86400,
        )
      : undefined;
  const id = params.get(prefix + 'scan') ?? latest?.id ?? '';
  const task = useQuery({
    queryKey: [...key, kind, userID ?? 'all', id, page, size],
    enabled: !!id,
    queryFn: ({ signal: abort }) =>
      riskAPI(role).taskResults<T>(id, kind, page, size, abort, userID),
    refetchInterval: ({ state }) =>
      running(state.data?.scan) && (!state.error || shouldRetry(0, state.error)) ? 1500 : false,
    ...options,
  });
  const scan = task.error && !isTemporaryReadError(task.error) ? undefined : task.data?.scan;
  function select(value: TaskScan, search?: ReviewSearch) {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      selectTask(next, value, search);
      return next;
    });
  }
  const refresh = () => client.invalidateQueries({ queryKey: key }, { throwOnError: true });
  const authorityRoot =
    role === 'admin' ? ['admin', 'risk-audit'] : ['user', 'steward', 'risk-audit'];
  const start = useRetainedOperation<ReviewSearch, TaskScan>(
    async (value, token, context) => {
      const result = await riskAPI(role).createTask(
        {
          request_token: token,
          kind,
          user_id: userID,
          call_kind: value.kind,
          from: value.from,
          to: value.to,
          lookback_hours: value.lookback_hours,
          signal: value.signal,
          model: value.model,
        },
        context.signal,
      );
      context.commit(() => select(result, value));
      return result;
    },
    refresh,
    authorityRoot,
  );
  const cancel = useRetainedOperation<string, TaskScan>(
    (scanID, _key, context) => riskAPI(role).cancelTask(scanID, context.signal),
    refresh,
    authorityRoot,
  );
  const statuses: Record<TaskScan['state'], string> = {
    queued: t('common.auditScans.queued'),
    running: t('common.auditScans.scanning'),
    completed: t('common.auditScans.completed'),
    cancelled: t('common.auditScans.stoppedResultsIncomplete'),
    limited: t('common.auditScans.scanLimitReachedResultsIncomplete'),
    failed: t('common.auditScans.scanFailedResultsIncomplete'),
  };
  const callKindLabel = (value: string) =>
    ({
      total: t('common.auditScans.allCalls'),
      self: t('common.auditScans.personal'),
      charity: t('common.auditScans.charity'),
      unclassified: t('common.auditScans.unclassified'),
    })[value] ?? value;
  const signalLabel = (value: string) =>
    ({
      '': t('common.auditScans.allUsers'),
      any: t('common.auditReview.any'),
      rpm: t('common.auditScans.highRpm'),
      concurrency: t('common.auditScans.highConcurrency'),
    })[value] ?? value;
  const frozenLabel = (value: TaskScan) => {
    const parts = [callKindLabel(value.call_kind)];
    if (value.user_id) parts.unshift(t('common.audit.selectedAccount', { user: value.user_id }));
    if (kind === 'users') parts.push(signalLabel(value.signal));
    if (kind === 'shared_ips')
      parts.push(
        value.shared_ip_users === undefined
          ? t('common.audit.sharedIPThresholdUnavailable')
          : t('common.audit.sharedIPThreshold', { count: value.shared_ip_users }),
      );
    if (value.model) parts.push(value.model);
    parts.push(`${formatDateTime(value.from)} – ${formatDateTime(value.to)}`);
    return parts.join(' · ');
  };
  const titles = {
    users: t('common.auditScans.scanUserSummaries'),
    user_ips: userID
      ? t('common.audit.userIPHistoryTitle', { user: userID })
      : t('common.audit.userIPsTitle'),
    shared_ips: t('common.auditScans.scanSharedIps'),
    client_hits: t('common.auditScans.scanClientEvidence'),
  };
  const blocked = active.length >= 2;

  const busy =
    start.isPending ||
    start.outcome === 'unknown' ||
    cancel.isPending ||
    cancel.outcome === 'unknown';
  const browse = (number: string, rows?: number) => {
    setParams((previous) => {
      const p = new URLSearchParams(previous);
      p.set(prefix + 'scan', id);
      p.set(prefix + 'page', number);
      if (rows) p.set(prefix + 'size', String(rows));
      return p;
    });
  };
  return (
    <div className="nb-stack review-workspace">
      <Card className="review-controls">
        <ReviewOptions kind={kind} canManage>
          <div className="review-section-line">
            <h2>{titles[kind]}</h2>
            {visible.length > 0 && (
              <Field label={t('common.auditScans.recentScans')} size="medium">
                {(field) => (
                  <WrappingSelect
                    {...field}
                    value={visible.some((item) => item.id === id) ? id : ''}
                    disabled={busy}
                    onChange={(event) => {
                      const item = visible.find((v) => v.id === event.target.value);
                      if (item) select(item);
                    }}
                    options={[
                      { value: '', disabled: true, label: t('common.auditScans.chooseAScan') },
                      ...visible.map((item) => ({
                        value: item.id,
                        label: `${statuses[item.state]} · ${frozenLabel(item)} · ${item.matched}`,
                      })),
                    ]}
                  />
                )}
              </Field>
            )}
          </div>
          <ReviewFilters
            kind={kind}
            role={role}
            filters={filters}
            signal={signal}
            label={
              start.isPending
                ? t('common.auditScans.starting')
                : t('common.auditScans.startNewScan')
            }
            disabled={busy || blocked}
            onSubmit={(search) => start.mutate(search)}
            onReset={() => search()}
          />
          {kind === 'users' && <small>{t('common.auditReview.usageHint')}</small>}
        </ReviewOptions>
        {kind === 'client_hits' && (
          <small>{t('common.auditScans.scanRequestsUsingTheCurrentFiltersAnd')}</small>
        )}
        {active.some((item) => item.id !== id) && (
          <div className="review-active" role="status">
            {blocked && <strong>{t('common.auditReview.busy')}</strong>}
            {active
              .filter((item) => item.id !== id)
              .map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className="nb-btn nb-btn--secondary nb-btn--sm"
                  disabled={busy}
                  onClick={() =>
                    setParams((previous) => {
                      const next = new URLSearchParams(previous);
                      next.set(
                        'audit_tab',
                        item.kind === 'shared_ips'
                          ? 'ips'
                          : item.kind === 'client_hits'
                            ? 'clients'
                            : item.kind,
                      );
                      selectTask(next, item);
                      return next;
                    })
                  }
                >
                  {t('common.auditScans.openActiveScan')} ·{' '}
                  {item.kind === 'user_ips' && item.user_id
                    ? t('common.audit.userIPHistoryTitle', { user: item.user_id })
                    : titles[item.kind]}
                </button>
              ))}
          </div>
        )}
        {start.error && (
          <ErrorState
            error={start.error}
            onRetry={start.variables ? () => start.mutate(start.variables!) : undefined}
          />
        )}
        {cancel.error && (
          <ErrorState error={cancel.error} onRetry={() => cancel.mutate(cancel.variables!)} />
        )}
        {start.refreshError ? (
          <ErrorState error={start.refreshError} onRetry={() => void start.refresh()} />
        ) : null}
        {cancel.refreshError ? (
          <ErrorState error={cancel.refreshError} onRetry={() => void cancel.refresh()} />
        ) : null}
        {recent.error && <ErrorState error={recent.error} onRetry={() => void recent.refetch()} />}
        {recent.error && (visible.length > 0 || active.length > 0) && (
          <QueryFeedback
            query={{
              data: recentScans,
              error: recent.error,
              isFetching: recent.isFetching,
              retained: true,
            }}
          />
        )}
        {!id && !recent.isPending && !recent.error && kind !== 'users' && (
          <small>{t('common.auditScans.theFiltersAboveStartANewScan')}</small>
        )}
      </Card>
      {!id && kind === 'users' && !recent.isPending && <LiveResults {...props} />}
      {!!id &&
        (task.error ? (
          <div tabIndex={-1} className="review-page-start" ref={reveal}>
            <ErrorState error={task.error} onRetry={() => void task.refetch()} />
            {scan && (
              <QueryFeedback
                query={{
                  data: scan,
                  error: task.error,
                  isFetching: task.isFetching,
                  retained: true,
                }}
              />
            )}
          </div>
        ) : task.isPending ? (
          <LoadingState />
        ) : null)}
      {scan && task.data && (
        <>
          <section className="review-run">
            <div className="review-section-line">
              <div className="review-scan-status">
                {latest && <span>{t('common.auditReview.latest')}</span>}
                <strong aria-live="polite">{statuses[scan.state]}</strong>
                <span>
                  {t('common.auditScans.publishedResults')} {scan.matched}
                </span>
                <span>
                  {t('common.auditScans.examinedCandidates')} {scan.scanned_candidates} /{' '}
                  {scan.candidates}
                </span>
                {kind === 'client_hits' && (
                  <span>
                    {t('common.auditScans.enabledRules')}: {scan.rule_count}
                  </span>
                )}
              </div>
              <div className="nb-actions">
                {running(scan) && (
                  <button
                    type="button"
                    className="nb-btn nb-btn--secondary nb-btn--sm"
                    disabled={cancel.isPending || cancel.outcome === 'unknown'}
                    onClick={() => cancel.mutate(id)}
                  >
                    {t('common.auditScans.stopScan')}
                  </button>
                )}
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary nb-btn--sm"
                  disabled={task.isFetching}
                  onClick={() => void client.invalidateQueries({ queryKey: key })}
                >
                  {t('common.auditScans.refresh')}
                </button>
              </div>
            </div>
            {running(scan) && (
              <progress
                className="audit-scan-progress"
                aria-label={t('common.auditScans.scanProgress')}
                value={Number((BigInt(scan.scanned) * 1000n) / (BigInt(scan.candidates) || 1n))}
                max={1000}
              />
            )}
            <div className="review-frozen">
              <p>
                {t('common.auditScans.frozenConditionsForThisScan')}: {frozenLabel(scan)}
              </p>
              <Fold plain className="nb-fold--inline" title={t('common.audit.progressDetails')}>
                <p>
                  {t('common.auditScans.availableUntil')}: {formatDateTime(scan.expires_at)}
                </p>
                {kind === 'client_hits' && (
                  <p>{t('common.auditScans.filtersAndRulesAreFrozenNewRequests')}</p>
                )}
                {scan.source_watermark && (
                  <p>
                    {t('common.audit.sourceSnapshot')}: {scan.source_watermark}
                  </p>
                )}
                {scan.last_source_id && (
                  <p>
                    {t('common.audit.lastSource')}: {scan.last_source_id}
                  </p>
                )}
                {scan.last_source_at !== undefined && (
                  <p>
                    {t('common.audit.lastSourceTime')}: {formatDateTime(scan.last_source_at)}
                  </p>
                )}
              </Fold>
            </div>
            {(running(scan) || scan.coverage !== 'complete') && (
              <p role="status">
                {running(scan)
                  ? t('common.auditScans.resultsAndPageCountsAreProvisionalFor')
                  : t('common.auditScans.resultsCoverOnlyExaminedCandidatesNarrowThe')}
              </p>
            )}
            {scan.changed && (
              <p role="status">{t('common.auditScans.relatedUsersOrSourcesWereRemovedVisible')}</p>
            )}
            {(scan.truncated_reason || scan.reason) && (
              <p>
                {t('common.auditScans.incompleteReason')}:{' '}
                {t(scanReasonKey(scan.truncated_reason || scan.reason))}
              </p>
            )}
          </section>
          <div
            ref={reveal}
            key={page + '/' + size}
            {...results}
            className="nb-stack review-page-start"
          >
            <PagePagination
              resultsId={results.id}
              onTurn={requestTurn}
              metadata={task.data}
              requestedPage={page}
              pageSizes={[20, 50, 100]}
              busy={task.isFetching}
              onPageChange={(next) => browse(next)}
              onPageSizeChange={(next) => browse('1', next)}
            />
            {task.data.items.length ? (
              renderRows(task.data.items, {
                from: scan.from,
                to: scan.to,
                kind: scan.call_kind,
                model: scan.model,
                saved: { kind: scan.kind, id: scan.id },
              })
            ) : (
              <p className="review-no-results" role="status">
                {running(scan)
                  ? t('common.auditScans.theScanIsStillRunning')
                  : kind === 'client_hits' && scan.rule_count === 0
                    ? t('common.auditScans.noClientRulesAreEnabledSaveAnd')
                    : t('common.auditScans.noRetainedResultsMatchThisScan')}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
