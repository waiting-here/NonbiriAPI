import { useRetainedQueryData } from '@shared/query/useRetainedQueryData';
import { CreditChange } from '../features/credits/CreditChange';
import {
  DataTable,
  Field,
  FilterBar,
  Fold,
  Note,
  Segmented,
  WrappingSelect,
  type DataColumn,
} from '@shared/components/ui';
import { RecordsHeader } from '../components/RecordsHeader';
import { getWallet } from '@shared/limitedactivities/api';
import { limitedActivityKeys } from '../features/limitedactivities/queries';
import { economySessionRequest } from '../features/economy/queries';
import { useCallback, useEffect, useState } from 'react';
import { CancelledError, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router';
import { listReturnPath } from '@shared/operations/listReturn';
import { Card, EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import { TimeInput } from '@shared/components/TimeInput';
import { UtcFilterNotice } from '@shared/components/TimeZoneLabel';
import { PagePagination } from '@shared/operations/PagePagination';
import { usePageResults } from '@shared/operations/usePageResults';
import { DEFAULT_PAGE } from '@shared/operations/usePagePager';
import {
  browserTimeZone,
  createTimeDraft,
  timeDraftValue,
  usesUtcFallback,
  type TimeDraft,
} from '@shared/time';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { UserPageGate } from '../components/UserPageGate';
import { useUserSession } from '../data';
import { coreSessionMatchesAccount } from '../features/core/queries';
import { ExactCredits, ExactCount } from '../features/core/components';
import {
  HISTORY_ASSET_FILTERS,
  HISTORY_CATEGORIES,
  MAX_HISTORY_PAGE,
  isHistoryRequest,
  loadHistory,
  type HistoryPage,
} from '../features/credits/data';
import { useCreditCopy } from '../features/credits/copy';
import { creditHistoryKeys } from '../features/credits/queries';
import { useCreditHistoryUrl } from '../features/credits/url';
import '../features/credits/credits.css';

function CreditHistory({
  accountID,
  scopeReset = false,
}: {
  accountID: string;
  scopeReset?: boolean;
}) {
  const { copy, reason } = useCreditCopy();
  const formatDateTime = useDateTimeFormatter('second');
  const results = usePageResults(copy.title);
  const client = useQueryClient();
  const location = useLocation();
  const url = useCreditHistoryUrl(scopeReset);
  const appliedRequest = url.filter.request_id ?? '';
  const [request, setRequest] = useState({ applied: appliedRequest, draft: appliedRequest });
  if (request.applied !== appliedRequest)
    setRequest({ applied: appliedRequest, draft: appliedRequest });
  const draft = request.draft;
  const requestInvalid = draft !== '' && !isHistoryRequest(draft.trim());
  const [fromTimeDraft, setFromTimeDraft] = useState<TimeDraft>(() =>
    createTimeDraft(url.filter.from ?? null),
  );
  const [toTimeDraft, setToTimeDraft] = useState<TimeDraft>(() =>
    createTimeDraft(url.filter.to ?? null),
  );
  const [checkDates, setCheckDates] = useState<'zone' | 'dates' | null>(null);
  const restoreDates = useCallback((from?: number, to?: number) => {
    setFromTimeDraft(createTimeDraft(from ?? null));
    setToTimeDraft(createTimeDraft(to ?? null));
    setCheckDates(null);
  }, []);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) restoreDates(url.filter.from, url.filter.to);
    });
    return () => {
      active = false;
    };
  }, [url.filter.from, url.filter.to, restoreDates]);
  const historyScope = creditHistoryKeys.account(accountID);
  const history = useQuery<HistoryPage, Error>({
    queryKey: [...historyScope, url.filter],
    queryFn: async ({ signal }) => {
      if (!coreSessionMatchesAccount(client, accountID)) throw new CancelledError();
      const page = await loadHistory(
        { ...url.filter, asset_type: url.filter.asset_type ?? 'all' },
        signal,
      );
      if (!coreSessionMatchesAccount(client, accountID)) throw new CancelledError();
      return page;
    },
    enabled: !url.blocked,
    retry: false,
  });
  const wallet = useQuery({
    queryKey: limitedActivityKeys.wallet(accountID),
    queryFn: () => economySessionRequest(client, getWallet, accountID),
    enabled: Boolean(accountID),
    retry: false,
  });
  // Keep the previous page while paging within the same set. A different
  // request or filter must never show amounts from a previous search.
  const data = useRetainedQueryData(
    history,
    [
      ...historyScope,
      appliedRequest,
      url.filter.asset_type ?? 'all',
      url.filter.category,
      url.filter.direction,
      url.filter.from,
      url.filter.to,
    ],
    !url.blocked,
  );
  const balanceSnapshot = useRetainedQueryData(history, historyScope, !url.blocked);
  const busy = history.isFetching;
  const pendingTime = [fromTimeDraft, toTimeDraft].some(
    (draft) => draft.invalidInput || draft.text !== draft.originalText,
  );
  // Recheck the current drafts when a pending conversion completes. Only an
  // explicit submission may replace the previously applied filters.
  const readDates = () => {
    const zone = browserTimeZone();
    const from = timeDraftValue(fromTimeDraft, zone);
    const to = timeDraftValue(toTimeDraft, zone);
    if (fromTimeDraft.browserZone !== zone || toTimeDraft.browserZone !== zone)
      return { issue: 'zone' } as const;
    if (from === undefined || to === undefined) return { issue: 'time' } as const;
    if (from !== null && to !== null && from >= to) return { issue: 'range' } as const;
    return { issue: null, from: from ?? undefined, to: to ?? undefined };
  };
  const issue =
    checkDates === 'zone' && !pendingTime
      ? 'zone'
      : (checkDates || pendingTime) && readDates().issue;
  const applyDates = (from?: number, to?: number) => {
    if (!url.apply({ from, to })) {
      setCheckDates('dates');
      return;
    }
    // Picking the current range again can still discard an unsubmitted edit.
    if (from === url.filter.from && to === url.filter.to) restoreDates(from, to);
  };
  const setPeriod = (days: number) => {
    const now = new Date();
    const zone = browserTimeZone();
    const utc = !zone || (zone === fromTimeDraft.browserZone && fromTimeDraft.zone === 'UTC');
    // Calendar days can be shorter or longer than 24 hours at a clock change.
    const midnight = (offset: number) =>
      (utc
        ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset)
        : new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime()) / 1000;
    applyDates(midnight(1 - days), midnight(1));
  };
  const refresh = () => {
    // Mark cached pages stale before returning to the first page without its old anchor.
    void client.invalidateQueries({ queryKey: historyScope, refetchType: 'none' });
    if (url.filter.page === DEFAULT_PAGE && url.filter.anchor === undefined) {
      void history.refetch();
    }
    url.refresh();
    void wallet.refetch();
  };
  const reset = () => {
    setRequest({ applied: appliedRequest, draft: '' });
    restoreDates();
    url.reset();
  };
  const apply = () => {
    if (requestInvalid) return;
    const dates = readDates();
    if (dates.issue) {
      setCheckDates(dates.issue === 'zone' ? 'zone' : 'dates');
      return;
    }
    const { from, to } = dates;
    const request_id = draft.trim() || undefined;
    if (!url.apply({ from, to, request_id })) {
      setCheckDates('dates');
      return;
    }
    setRequest({ applied: appliedRequest, draft: request_id ?? '' });
    restoreDates(from, to);
  };
  if (url.blocked) {
    const problems = [
      url.invalidRequest && copy.requestID,
      url.invalidAnchor && copy.invalidAnchor,
      url.invalidAsset && copy.asset,
      url.invalidCategory && copy.category,
      url.invalidDirection && copy.direction,
      (url.invalidFrom || url.invalidRange) && copy.from,
      (url.invalidTo || url.invalidRange) && copy.to,
    ].filter(Boolean);
    return (
      <div className="page credit-history">
        <RecordsHeader description={copy.description} />
        <Note tone="warn" title={copy.invalidFilters}>
          <p>{problems.join(' · ')}</p>
          <button className="nb-btn nb-btn--secondary" type="button" onClick={url.repair}>
            {copy.repair}
          </button>
        </Note>
      </div>
    );
  }
  const zone = fromTimeDraft.zone;
  const utcFilters = usesUtcFallback(fromTimeDraft) || usesUtcFallback(toTimeDraft);
  const zoneSplit = zone.lastIndexOf('/') + 1;
  const filters = (
    <>
      <div className="credit-history__overview" aria-label={copy.asset}>
        <div className="nb-stats">
          {[
            [copy.balance, balanceSnapshot?.current_balance ?? '—'],
            [copy.game, balanceSnapshot?.game_balance ?? '—'],
          ].map(([label, value]) => (
            <div
              className={`nb-stat${value.length > 12 ? ' credit-history__balance--long' : ''}`}
              key={label}
            >
              <span>{label}</span>
              <strong>
                {value === '—' ? value : <ExactCredits value={value} wrapThousands />}
              </strong>
            </div>
          ))}
          {(['sketch_paper', 'sketch_brush'] as const).map((asset) => {
            const value = wallet.isError ? undefined : wallet.data?.[asset];
            if (!wallet.isError && url.filter.asset_type !== asset && (!value || value === '0'))
              return null;
            return (
              <div
                className={`nb-stat${value && value.length > 12 ? ' credit-history__balance--long' : ''}`}
                key={asset}
              >
                <span>{copy[asset]}</span>
                <strong>{value === undefined ? '—' : <ExactCount value={value} />}</strong>
              </div>
            );
          })}
        </div>
      </div>
      {wallet.isError ? (
        <ErrorState error={wallet.error} onRetry={() => void wallet.refetch()} />
      ) : null}
      <p className="credit-history__time-note">{copy.note}</p>
      <div className="credit-history__toolbar">
        <Segmented
          label={copy.asset}
          value={url.filter.asset_type ?? 'all'}
          options={['all', ...HISTORY_ASSET_FILTERS.filter((asset) => asset !== 'all')].map(
            (value) => ({
              value: value as (typeof HISTORY_ASSET_FILTERS)[number],
              label: copy[value as (typeof HISTORY_ASSET_FILTERS)[number]],
            }),
          )}
          onChange={(asset_type) => url.apply({ asset_type })}
        />
        <div className="nb-actions credit-history__periods">
          {([1, 7, 30] as const).map((days) => (
            <button
              key={days}
              type="button"
              className="nb-btn nb-btn--ghost nb-btn--sm"
              onClick={() => setPeriod(days)}
            >
              {days === 1 ? copy.today : days === 7 ? copy.lastWeek : copy.lastMonth}
            </button>
          ))}
          <button
            type="button"
            className="nb-btn nb-btn--ghost nb-btn--sm"
            onClick={() => applyDates()}
          >
            {copy.clearTime}
          </button>
        </div>
      </div>
      <FilterBar
        query={{ ...history, data, retained: history.isError && data !== undefined }}
        onSubmit={apply}
        onReset={reset}
        submitDisabled={busy || requestInvalid}
        submitLabel={copy.apply}
        resetDisabled={busy}
        activeCount={Number(url.filter.from !== undefined) + Number(url.filter.to !== undefined)}
        search={
          <>
            <Field
              span
              label={copy.requestID}
              error={requestInvalid ? copy.requestError : undefined}
            >
              {(props) => (
                <input
                  {...props}
                  type="search"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="req_…"
                  value={draft}
                  onChange={(event) =>
                    setRequest({ applied: appliedRequest, draft: event.target.value })
                  }
                />
              )}
            </Field>
            <Field label={copy.category} size="short">
              {(props) => (
                <WrappingSelect
                  {...props}
                  value={url.filter.category ?? ''}
                  onChange={(event) => url.apply({ category: event.target.value || undefined })}
                  options={[
                    { value: '', label: copy.all },
                    ...HISTORY_CATEGORIES.map((key) => ({ value: key, label: copy[key] })),
                  ]}
                />
              )}
            </Field>
            <Field label={copy.direction} size="short">
              {(props) => (
                <WrappingSelect
                  {...props}
                  value={url.filter.direction ?? ''}
                  onChange={(event) => url.apply({ direction: event.target.value || undefined })}
                  options={[
                    { value: '', label: copy.all },
                    { value: 'income', label: copy.income },
                    { value: 'expense', label: copy.expense },
                  ]}
                />
              )}
            </Field>
            <Field label={copy.from}>
              {(props) => (
                <TimeInput
                  {...props}
                  station="user"
                  showZoneHint={false}
                  draft={fromTimeDraft}
                  onChange={setFromTimeDraft}
                />
              )}
            </Field>
            <Field label={copy.to}>
              {(props) => (
                <TimeInput
                  {...props}
                  station="user"
                  showZoneHint={false}
                  draft={toTimeDraft}
                  onChange={setToTimeDraft}
                />
              )}
            </Field>
          </>
        }
      />
      <p className="credit-history__time-note">
        {utcFilters ? (
          <UtcFilterNotice browserZone={fromTimeDraft.browserZone} />
        ) : (
          <>
            {copy.localTime} ({zone.slice(0, zoneSplit)}
            {zoneSplit > 0 && <wbr />}
            {zone.slice(zoneSplit)})
          </>
        )}
        {pendingTime && !issue ? <span role="status"> {copy.pendingTime}</span> : null}
      </p>
      {draft !== appliedRequest && !requestInvalid ? (
        <p className="nb-small" role="status">
          {copy.requestPending}
        </p>
      ) : null}
      {checkDates && issue ? (
        <p className="field-error" role="alert">
          {issue === 'range' ? copy.invalidRange : copy.checkTime}
        </p>
      ) : null}
    </>
  );
  const otherFilters = [
    url.filter.asset_type && url.filter.asset_type !== 'all',
    url.filter.category,
    url.filter.direction,
    url.filter.from !== undefined,
    url.filter.to !== undefined,
  ].filter(Boolean).length;
  const returnTo = listReturnPath(location.state, '/logs');
  const requestIDs = new URLSearchParams(returnTo.slice('/logs'.length)).getAll('request_id');
  const requestPath =
    requestIDs.length === 1 && requestIDs[0] === appliedRequest
      ? returnTo
      : '/logs?request_id=' + appliedRequest;
  return (
    <div className="page credit-history">
      <RecordsHeader
        description={copy.description}
        actions={
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={busy}
            onClick={refresh}
          >
            {copy.refresh}
          </button>
        }
      />
      <Card>
        {appliedRequest ? (
          <>
            <div className="credit-history__request">
              <h2>
                {copy.requestID} <code>{appliedRequest}</code>
              </h2>
              <div className="nb-actions">
                <Link className="nb-btn nb-btn--secondary nb-btn--sm" to={requestPath}>
                  {copy.openRequest}
                </Link>
                <button
                  type="button"
                  className="nb-btn nb-btn--ghost nb-btn--sm"
                  onClick={() => url.apply({ request_id: undefined })}
                >
                  {copy.clearRequest}
                </button>
              </div>
            </div>
            <Fold
              key={appliedRequest}
              plain
              title={copy.changeFilters}
              defaultOpen={otherFilters > 0}
              summary={otherFilters ? String(otherFilters) : undefined}
            >
              {filters}
            </Fold>
          </>
        ) : (
          filters
        )}
        <div
          {...results}
          className="credit-history__results"
          aria-busy={busy && data !== undefined}
        >
          {history.error && data ? (
            <>
              <ErrorState error={history.error} onRetry={() => void history.refetch()} />
              <p className="nb-small nb-muted" role="status">
                {copy.previousResult}
              </p>
            </>
          ) : null}
          {history.isPending && !data ? (
            <LoadingState />
          ) : history.error && !data ? (
            <ErrorState error={history.error} onRetry={() => void history.refetch()} />
          ) : data ? (
            <>
              {data.data.length === 0 ? (
                <EmptyState
                  title={copy.empty}
                  body={appliedRequest ? copy.requestEmpty : copy.emptyBody}
                />
              ) : (
                <DataTable<HistoryPage['data'][number]>
                  wrapClassName="credit-history__table-wrap"
                  tableClassName="credit-history__table"
                  caption={copy.title}
                  columns={[
                    {
                      key: 'time',
                      header: copy.time,
                      cell: 'meta',
                      render: (entry) => (
                        <time dateTime={new Date(entry.created_at * 1000).toISOString()}>
                          {formatDateTime(entry.created_at)}
                        </time>
                      ),
                    },
                    {
                      key: 'asset',
                      header: copy.asset,
                      cell: 'meta',
                      render: (entry) => copy[entry.asset_type],
                    },
                    {
                      key: 'change',
                      header: copy.change,
                      cell: 'meta',
                      align: 'num',
                      cellClassName: 'credit-history__amount',
                      render: (entry) => <CreditChange value={entry.delta} />,
                    },
                    {
                      key: 'category',
                      header: copy.category,
                      cell: 'title',
                      render: (entry) => reason(entry),
                    },
                    ...(!appliedRequest && data.data.some((entry) => entry.request_id !== null)
                      ? ([
                          {
                            key: 'request',
                            header: copy.request,
                            cell: 'meta',
                            render: (entry) =>
                              entry.request_id ? (
                                <Link
                                  to={`/logs?request_id=${encodeURIComponent(entry.request_id)}`}
                                >
                                  {copy.openRequest}
                                </Link>
                              ) : (
                                copy.noRequest
                              ),
                          },
                        ] satisfies DataColumn<HistoryPage['data'][number]>[])
                      : []),
                  ]}
                  rows={data.data}
                  rowKey={(entry) => `${entry.operation_id}:${entry.line}`}
                />
              )}
              <div className="credit-history__pagination">
                <PagePagination
                  resultsId={results.id}
                  metadata={{
                    page: data.page,
                    page_size: data.page_size,
                    total_items: data.total,
                    total_pages: data.total_pages,
                  }}
                  requestedPage={history.data === undefined ? undefined : url.filter.page}
                  maxPage={MAX_HISTORY_PAGE}
                  busy={busy}
                  onPageChange={(page) => {
                    if (history.error && page === url.filter.page) void history.refetch();
                    else url.setPage(page, history.data === undefined ? undefined : data.anchor);
                  }}
                  onPageSizeChange={(pageSize) => {
                    if (history.error && pageSize === url.filter.page_size) void history.refetch();
                    else
                      url.setPageSize(
                        pageSize,
                        history.data === undefined ? undefined : data.anchor,
                      );
                  }}
                />
              </div>
            </>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

export function CreditsPage() {
  const session = useUserSession();
  const [knownAccount, setKnownAccount] = useState<string | undefined>(undefined);
  const accountID = session.data?.user.id;
  const scopeReset =
    accountID !== undefined && knownAccount !== undefined && knownAccount !== accountID;
  useEffect(() => {
    if (accountID === undefined || knownAccount === accountID) return;
    let active = true;
    queueMicrotask(() => {
      if (active) setKnownAccount(accountID);
    });
    return () => {
      active = false;
    };
  }, [accountID, knownAccount]);
  return (
    <UserPageGate>
      {accountID ? (
        <CreditHistory key={accountID} accountID={accountID} scopeReset={scopeReset} />
      ) : null}
    </UserPageGate>
  );
}
