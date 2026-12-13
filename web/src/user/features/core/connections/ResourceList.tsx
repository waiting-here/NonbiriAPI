import { useState, type ReactNode } from 'react';
import { useSearchState } from '@shared/operations/useSearchState';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  DataTable,
  Field,
  FilterBar,
  Panel,
  PanelBody,
  PanelHead,
  type DataColumn,
} from '@shared/components/ui';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { CoreEmpty, CoreErrorPanel, CoreLoading } from '../components';
import { coreKeys } from '../queries';
import { isOutcomeUnknown } from '../request';
import { useResourceListScroll } from '../useResourceFilters';
import type { NumberedPage, PageWindow } from '../pageTypes';

export const connectionKeys = {
  root: (accountId: string) => [...coreKeys.account(accountId), 'connections'] as const,
};

export function ConnectionResourceList<T>({
  accountId,
  scope,
  listType,
  title,
  actions,
  load,
  columns,
  rowKey,
  searchPlaceholder,
  emptyAction,
  emptyTitle,
  emptyDescription,
  refetchInterval = false,
  embedded = false,
  showHeading = true,
  restoreScroll = false,
  filters,
  filterKey = '',
}: {
  accountId: string;
  scope: string;
  listType: string;
  title: string;
  actions?: ReactNode;
  load: (window: PageWindow, q: string, signal: AbortSignal) => Promise<NumberedPage<T>>;
  columns: readonly DataColumn<T>[];
  rowKey: (row: T) => string;
  searchPlaceholder: string;
  emptyAction?: ReactNode;
  emptyTitle?: string;
  emptyDescription?: string;
  refetchInterval?: number | false;
  embedded?: boolean;
  showHeading?: boolean;
  restoreScroll?: boolean;
  filters?: ReactNode;
  filterKey?: string;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchState();
  const queryParam = listType + '_q';
  const q = params.get(queryParam) ?? '';
  const [draft, setDraft] = useState(q);
  const [previousQ, setPreviousQ] = useState(q);
  if (previousQ !== q) {
    setPreviousQ(q);
    setDraft(q);
  }
  const pageParam = listType + '_page';
  const applySearch = (value: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set(queryParam, value);
      else next.delete(queryParam);
      if ((previous.get(queryParam) ?? '') !== value && next.has(pageParam))
        next.set(pageParam, '1');
      return next;
    });
  const pager = useUrlPagePager({
    station: 'user',
    listType,
    scopeKey: accountId + '\u0000' + scope,
    resetKey: q + filterKey,
    pageParam,
    pageSizeParam: listType + '_page_size',
  });
  const query = useQuery({
    queryKey: [
      ...connectionKeys.root(accountId),
      scope,
      listType,
      q,
      filterKey,
      pager.page,
      pager.pageSize,
    ],
    queryFn: ({ signal }) => load({ page: pager.page, pageSize: pager.pageSize }, q, signal),
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey.at(-1) === pager.pageSize &&
      JSON.stringify(previousQuery.queryKey.slice(0, -2)) ===
        JSON.stringify([...connectionKeys.root(accountId), scope, listType, q, filterKey])
        ? previous
        : undefined,
    refetchInterval,
  });
  useResourceListScroll(accountId, Boolean(query.data) && !query.isPlaceholderData, restoreScroll);
  const isEmptyUnfiltered = query.data?.pagination.total_items === '0' && !q.trim() && !filterKey;
  const content = (
    <>
      {showHeading || actions ? (
        <PanelHead title={showHeading ? title : ''} level={embedded ? 3 : 2} actions={actions} />
      ) : null}
      <PanelBody>
        {!isEmptyUnfiltered ? (
          <FilterBar
            query={query}
            as="div"
            activeCount={q ? 1 : 0}
            search={
              <>
                <Field label={t('common.connections.search')}>
                  {(props) => (
                    <input
                      {...props}
                      type="search"
                      placeholder={searchPlaceholder}
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                    />
                  )}
                </Field>
              </>
            }
            secondary={filters}
            onSubmit={() => applySearch(draft.trim())}
            onReset={() => {
              setDraft('');
              applySearch('');
            }}
          />
        ) : null}
        {query.error ? (
          <CoreErrorPanel error={query.error} onRetry={() => void query.refetch()} />
        ) : null}
        {query.isPending ? (
          <CoreLoading />
        ) : query.data && (!query.error || isOutcomeUnknown(query.error)) ? (
          <>
            {query.data.data.length ? (
              <DataTable caption={title} columns={columns} rows={query.data.data} rowKey={rowKey} />
            ) : (
              <CoreEmpty
                title={
                  isEmptyUnfiltered && emptyTitle ? emptyTitle : t('common.connections.emptyTitle')
                }
                body={
                  q || filterKey
                    ? t('common.connections.noMatches')
                    : (emptyDescription ?? t('common.connections.emptyBody'))
                }
                action={emptyAction}
                illustration={q || filterKey ? 'search' : 'empty'}
              />
            )}
            <PagePagination
              metadata={query.data.pagination}
              requestedPage={pager.page}
              busy={query.isPlaceholderData}
              onPageChange={pager.setPage}
              onPageSizeChange={pager.setPageSize}
            />
          </>
        ) : null}
      </PanelBody>
    </>
  );
  return embedded ? (
    <div className="nb-stack">{content}</div>
  ) : (
    <Panel aria-label={title} aria-busy={query.isPlaceholderData}>
      {content}
    </Panel>
  );
}
