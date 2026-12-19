import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ChoiceRow, Field, FilterBar } from '@shared/components/ui';
import { PagePagination } from '@shared/operations/PagePagination';
import { usePageResults } from '@shared/operations/usePageResults';
import type { NumberedPage, PageWindow } from '../pageTypes';
import type { Endpoint } from '../types';
import { CoreErrorPanel, CoreLoading } from '../components';
import { connectionAPI } from './api';
import { connectionKeys } from './ResourceList';

const selectionLimit = 128;

export function CredentialEndpointPicker({
  accountId,
  connectionId,
  firstPage,
  selected,
  onChange,
  disabled,
}: {
  accountId: string;
  connectionId: string;
  firstPage: NumberedPage<Endpoint>;
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const results = usePageResults(t('common.connections.entries'));
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [pageWindow, setPageWindow] = useState<PageWindow>({
    page: '1',
    pageSize: firstPage.pagination.page_size,
  });
  const initial =
    search === '' &&
    pageWindow.page === '1' &&
    pageWindow.pageSize === firstPage.pagination.page_size;
  const query = useQuery({
    queryKey: [
      ...connectionKeys.root(accountId),
      connectionId,
      'new-key-entries',
      search,
      pageWindow.page,
      pageWindow.pageSize,
    ],
    queryFn: ({ signal }) => connectionAPI.entries(connectionId, pageWindow, search, signal),
    enabled: !initial,
  });
  const current = initial ? firstPage : query.data;
  const paged = firstPage.pagination.total_pages !== '1' || !initial;
  const ids = new Set(selected);
  const remaining = current?.data.filter((ep) => !ids.has(ep.id)).map((ep) => ep.id) ?? [];
  return (
    <div className="nb-stack nb-stack--xs">
      {paged ? (
        <>
          <FilterBar
            as="div"
            activeCount={search ? 1 : 0}
            search={
              <Field label={t('user.services.findEndpoint')}>
                {(props) => (
                  <input
                    {...props}
                    type="search"
                    value={draft}
                    maxLength={128}
                    onChange={(e) => setDraft(e.target.value)}
                  />
                )}
              </Field>
            }
            onSubmit={() => {
              setSearch(draft.trim());
              setPageWindow({ ...pageWindow, page: '1' });
            }}
          />
          <span role="status">
            {t('user.services.endpointSelectionCount', {
              count: selected.length,
              limit: selectionLimit,
            })}
          </span>
        </>
      ) : null}
      <div {...results} className="nb-stack nb-stack--xs">
        {query.error && !initial ? (
          <CoreErrorPanel compact error={query.error} onRetry={() => void query.refetch()} />
        ) : !current ? (
          <CoreLoading compact />
        ) : (
          <>
            {paged && current.data.length > 1 ? (
              <button
                type="button"
                className="nb-btn nb-btn--secondary nb-btn--sm"
                disabled={
                  disabled ||
                  remaining.length === 0 ||
                  selected.length + remaining.length > selectionLimit
                }
                onClick={() => onChange([...selected, ...remaining])}
              >
                {t('user.services.selectEndpointPage')}
              </button>
            ) : null}
            {current.data.length === 0 ? (
              <p>{t('common.connections.noMatches')}</p>
            ) : (
              current.data.map((ep) => (
                <ChoiceRow
                  key={ep.id}
                  label={ep.note || ep.base_url}
                  description={ep.note ? ep.base_url : undefined}
                  checked={ids.has(ep.id)}
                  disabled={disabled || (!ids.has(ep.id) && selected.length >= selectionLimit)}
                  onChange={(checked) =>
                    onChange(checked ? [...selected, ep.id] : selected.filter((id) => id !== ep.id))
                  }
                />
              ))
            )}
            {paged ? (
              <PagePagination
                resultsId={results.id}
                metadata={current.pagination}
                requestedPage={pageWindow.page}
                busy={!initial && query.isFetching}
                onPageChange={(page) => setPageWindow({ ...pageWindow, page })}
                onPageSizeChange={(pageSize) => setPageWindow({ page: '1', pageSize })}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
