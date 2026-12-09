import { useRetainedQueryData } from '@shared/query/useRetainedQueryData';
import { CreditChange } from '../features/credits/CreditChange';
import { DataTable, Field, FilterBar, Segmented, type DataColumn } from '@shared/components/ui';
import { RecordsHeader } from '../components/RecordsHeader';
import { getWallet } from '@shared/limitedactivities/api';
import { limitedActivityKeys } from '../features/limitedactivities/queries';
import { economySessionRequest } from '../features/economy/queries';
import { useEffect, useState } from 'react';
import { CancelledError, keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Card, EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import { TimeInput } from '@shared/components/TimeInput';
import { PagePagination } from '@shared/operations/PagePagination';
import { DEFAULT_PAGE } from '@shared/operations/usePagePager';
import { createTimeDraft, timeDraftValue, type TimeDraft } from '@shared/time';
import { formatDateTime } from '@shared/utils/datetime';
import { UserPageGate } from '../components/UserPageGate';
import { useUserSession } from '../data';
import { coreSessionMatchesAccount } from '../features/core/queries';
import { ExactCredits, ExactCount } from '../features/core/components';
import {
  HISTORY_ASSET_FILTERS,
  HISTORY_CATEGORIES,
  MAX_HISTORY_PAGE,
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
  const client = useQueryClient();
  const url = useCreditHistoryUrl(scopeReset);
  const [fromTimeDraft, setFromTimeDraft] = useState<TimeDraft>(() =>
    createTimeDraft(url.filter.from ?? null),
  );
  const [toTimeDraft, setToTimeDraft] = useState<TimeDraft>(() =>
    createTimeDraft(url.filter.to ?? null),
  );
  const [validation, setValidation] = useState<'range' | null>(null);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setFromTimeDraft(createTimeDraft(url.filter.from ?? null));
      setToTimeDraft(createTimeDraft(url.filter.to ?? null));
    });
    return () => {
      active = false;
    };
  }, [url.filter.from, url.filter.to]);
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
    placeholderData: keepPreviousData,
    retry: false,
  });
  const wallet = useQuery({
    queryKey: limitedActivityKeys.wallet(accountID),
    queryFn: () => economySessionRequest(client, getWallet, accountID),
    enabled: Boolean(accountID),
    retry: false,
  });
  const data = useRetainedQueryData(history, historyScope);
  const busy = history.isFetching;
  const setPeriod = (days: number) => {
    const end = new Date();
    const utc = fromTimeDraft.zone === 'UTC';
    if (utc) {
      end.setUTCHours(0, 0, 0, 0);
      end.setUTCDate(end.getUTCDate() + 1);
    } else {
      end.setHours(0, 0, 0, 0);
      end.setDate(end.getDate() + 1);
    }
    const start = new Date(end);
    if (utc) start.setUTCDate(end.getUTCDate() - days);
    else start.setDate(end.getDate() - days);
    setFromTimeDraft(createTimeDraft(start.getTime() / 1000, 'minute', fromTimeDraft.zone));
    setToTimeDraft(createTimeDraft(end.getTime() / 1000, 'minute', toTimeDraft.zone));
    setValidation(null);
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
    setValidation(null);
    setFromTimeDraft(createTimeDraft(null));
    setToTimeDraft(createTimeDraft(null));
    url.reset();
  };
  const apply = () => {
    const fromValue = timeDraftValue(fromTimeDraft);
    const toValue = timeDraftValue(toTimeDraft);
    if (fromValue === undefined || toValue === undefined) {
      setValidation('range');
      return;
    }
    const from = fromValue === null ? undefined : fromValue;
    const to = toValue === null ? undefined : toValue;
    if (
      [from, to].some(
        (value) =>
          value !== undefined &&
          (!Number.isSafeInteger(value) || value < 0 || value > 253_402_300_799),
      ) ||
      (from !== undefined && to !== undefined && from >= to)
    ) {
      setValidation('range');
      return;
    }
    setValidation(null);
    url.apply({
      asset_type: url.filter.asset_type ?? 'all',
      category: url.filter.category,
      direction: url.filter.direction,
      from,
      to,
    });
  };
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
        <div className="credit-history__overview" aria-label={copy.asset}>
          <div className="nb-stats">
            {[
              [copy.balance, data?.current_balance ?? '—'],
              [copy.game, data?.game_balance ?? '—'],
            ].map(([label, value]) => (
              <div
                className={`nb-stat${value.length > 12 ? ' credit-history__balance--long' : ''}`}
                key={label}
              >
                <span>{label}</span>
                <strong>{value === '—' ? value : <ExactCredits value={value} />}</strong>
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
            onChange={(asset_type) => url.apply({ ...url.filter, asset_type })}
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
              onClick={() => {
                setFromTimeDraft(createTimeDraft(null));
                setToTimeDraft(createTimeDraft(null));
                setValidation(null);
              }}
            >
              {copy.clearTime}
            </button>
          </div>
        </div>
        <FilterBar
          query={{ ...history, data, retained: history.isError && data !== undefined }}
          onSubmit={apply}
          onReset={reset}
          submitDisabled={busy}
          submitLabel={copy.apply}
          resetDisabled={busy}
          activeCount={Number(url.filter.from !== undefined) + Number(url.filter.to !== undefined)}
          search={
            <>
              <Field label={copy.category} size="short">
                {(props) => (
                  <select
                    {...props}
                    value={url.filter.category ?? ''}
                    onChange={(event) =>
                      url.apply({ ...url.filter, category: event.target.value || undefined })
                    }
                  >
                    <option value="">{copy.all}</option>
                    {HISTORY_CATEGORIES.map((key) => (
                      <option key={key} value={key}>
                        {copy[key]}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label={copy.direction} size="short">
                {(props) => (
                  <select
                    {...props}
                    value={url.filter.direction ?? ''}
                    onChange={(event) =>
                      url.apply({ ...url.filter, direction: event.target.value || undefined })
                    }
                  >
                    <option value="">{copy.all}</option>
                    <option value="income">{copy.income}</option>
                    <option value="expense">{copy.expense}</option>
                  </select>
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
          {copy.localTime} ({fromTimeDraft.zone})
        </p>
        {validation ? (
          <p className="field-error" role="alert">
            {copy.invalidRange}
          </p>
        ) : null}
        <div className="credit-history__results" aria-busy={busy && data !== undefined}>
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
                <EmptyState title={copy.empty} body={copy.emptyBody} />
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
                    ...(data.data.some((entry) => entry.request_id !== null)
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
