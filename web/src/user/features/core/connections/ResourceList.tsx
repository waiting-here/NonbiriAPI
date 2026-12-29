import { useTransition, type ReactNode } from 'react';
import { actionLabel } from '@shared/components/actionLabel';
import { useSearchDraft } from '@shared/operations/useSearchDraft';
import { useSearchState } from '@shared/operations/useSearchState';
import { useSearchError } from '@shared/operations/useSearchError';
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
  searchLabel,
  emptyAction,
  rowsNotice,
  emptyTitle,
  emptyDescription,
  refetchInterval = false,
  embedded = false,
  showHeading = true,
  restoreScroll = false,
  filters,
  filterKey = '',
  searchLimit = 128,
  invalidFilter = false,
  clearFilters,
}: {
  accountId: string;
  scope: string;
  listType: string;
  title: string;
  actions?: ReactNode;
  load: (window: PageWindow, q: string, signal: AbortSignal) => Promise<NumberedPage<T>>;
  columns: readonly DataColumn<T>[];
  rowKey: (row: T) => string;
  searchLabel: string;
  emptyAction?: ReactNode;
  rowsNotice?: ReactNode;
  emptyTitle?: string;
  emptyDescription?: string;
  refetchInterval?: number | false;
  embedded?: boolean;
  showHeading?: boolean;
  restoreScroll?: boolean;
  filters?: ReactNode;
  filterKey?: string;
  searchLimit?: number;
  invalidFilter?: boolean;
  clearFilters?: () => void;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchState();
  const queryParam = listType + '_q';
  const values = params.getAll(queryParam);
  const repeated = values.length > 1;
  const applied = values.length === 1 ? values[0]! : '';
  const q = applied.trim();
  const linkError = useSearchError(q, searchLimit);
  const invalidLink = repeated || Boolean(linkError) || invalidFilter;
  const [draft, setEdit, edited] = useSearchDraft(
    repeated ? null : applied,
    queryParam,
    JSON.stringify([accountId, scope, listType]),
  );
  const [changing, startChange] = useTransition();
  const inputError = useSearchError(draft.trim(), searchLimit);
  const error = repeated && !edited ? t('common.repeatedFilter') : inputError;
  const pending = changing || draft.trim() !== q || invalidLink;

  const pageParam = listType + '_page';
  const applySearch = (value: string, reset = false) => {
    // The URL can change before the router replaces the old rows. Do not
    // re-enable the old page's Next button or let a picker use those rows.
    setEdit(value);
    startChange(() => {
      if (reset) clearFilters?.();
      setParams((previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set(queryParam, value);
        else next.delete(queryParam);
        if ((repeated || (previous.get(queryParam) ?? '') !== value) && next.has(pageParam))
          next.set(pageParam, '1');
        return next;
      });
    });
  };
  const pager = useUrlPagePager({
    station: 'user',
    listType,
    scopeKey: accountId + '\u0000' + scope,
    resetKey: JSON.stringify([values, filterKey]),
    pageParam,
    pageSizeParam: listType + '_page_size',
  });
  const query = useQuery({
    enabled: !invalidLink,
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
  // Embedded pickers and the source directory can attach a result to a draft.
  const picker = embedded || listType === 'source-models';
  const showResults = !invalidLink && !(pending && picker);
  useResourceListScroll(
    accountId,
    showResults && Boolean(query.data) && !query.isPlaceholderData,
    restoreScroll,
  );
  const isEmptyUnfiltered =
    showResults && query.data?.pagination.total_items === '0' && !q && !filterKey && !draft;
  const content = (
    <>
      {showHeading || actions ? (
        <PanelHead title={showHeading ? title : ''} level={embedded ? 3 : 2} actions={actions} />
      ) : null}
      <PanelBody>
        {!isEmptyUnfiltered ? (
          <FilterBar
            query={showResults ? query : undefined}
            as="div"
            activeCount={
              Number(Boolean(q || repeated)) + Number(Boolean(filterKey || invalidFilter))
            }
            revealSecondary={invalidFilter}
            submitDisabled={Boolean(error) || invalidFilter}
            search={
              <>
                <Field
                  label={<span className="resource-search-scope">{actionLabel(searchLabel)}</span>}
                  error={error}
                  help={
                    pending && !error && !invalidFilter ? t('common.searchNotApplied') : undefined
                  }
                >
                  {(props) => (
                    <input
                      {...props}
                      type="search"
                      value={draft}
                      onChange={(event) => setEdit(event.target.value)}
                    />
                  )}
                </Field>
              </>
            }
            secondary={filters}
            onSubmit={() => {
              if (!error && !invalidFilter) applySearch(draft.trim());
            }}
            onReset={() => applySearch('', true)}
          />
        ) : null}
        <div {...pager.results(title)} className="nb-stack">
          {showResults && query.error ? (
            <CoreErrorPanel error={query.error} onRetry={() => void query.refetch()} />
          ) : null}
          {!showResults ? null : query.isPending || (query.isPlaceholderData && picker) ? (
            <CoreLoading />
          ) : query.data && (!query.error || isOutcomeUnknown(query.error)) ? (
            <>
              {query.data.data.length ? rowsNotice : null}
              {query.data.data.length ? (
                <DataTable
                  caption={title}
                  columns={columns}
                  rows={query.data.data}
                  rowKey={rowKey}
                />
              ) : (
                <CoreEmpty
                  title={
                    isEmptyUnfiltered && emptyTitle
                      ? emptyTitle
                      : t('common.connections.emptyTitle')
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
                {...pager.controls}
                busy={query.isPlaceholderData || pending}
              />
            </>
          ) : null}
        </div>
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
