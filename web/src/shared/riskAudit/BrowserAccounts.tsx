import { useEffect, useRef } from 'react';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { retainQueryScope } from '@shared/query/retain';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AccountIdentity } from './AccountIdentity';
import { useSearchState } from '@shared/operations/useSearchState';
import { ErrorState, LoadingState } from '@shared/components/States';
import { DataTable } from '@shared/components/ui';
import { usePageResults } from '@shared/operations/usePageResults';
import { PagePagination } from '@shared/operations/PagePagination';
import { isPageNumber, isPageSize } from '@shared/operations/pageNumbers';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import type { Inspect } from './auditWindow';
import type { RiskRole } from './api';
import { getBrowserAccounts } from './browserAPI';

export function BrowserAccounts({
  role,
  scopeKey,
  profiles,
  browserID,
  selectedID,
  position,
  inspect,
}: {
  role: RiskRole;
  scopeKey: string;
  profiles: boolean;
  browserID: string;
  selectedID?: string;
  position?: number;
  inspect?: Inspect;
}) {
  const { t } = useTranslation();
  const results = usePageResults(t('common.audit.browsers.viewAccounts'));
  const stamp = useDateTimeFormatter();
  const [params, setParams] = useSearchState();
  const rawPage = params.get('audit_browser_account_page');
  const table = useRef<HTMLDivElement>(null);
  const rawSize = Number(params.get('audit_browser_account_size'));
  const size = isPageSize(rawSize) ? rawSize : 20;
  const selectedPage = selectedID && position ? String(Math.ceil(position / size)) : undefined;
  const page = isPageNumber(rawPage) ? rawPage : (selectedPage ?? '1');
  const query = useQuery({
    queryKey: ['risk', role, scopeKey, 'browser-accounts', browserID, page, size],
    placeholderData: retainQueryScope(['risk', role, scopeKey, 'browser-accounts', browserID]),
    queryFn: ({ signal }) => getBrowserAccounts(role, browserID, page, size, signal),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const selectedHere =
    !!selectedID &&
    !query.isPlaceholderData &&
    query.data?.associations.some((row) => row.user_id === selectedID);
  useEffect(() => {
    if (selectedHere && table.current !== document.activeElement)
      table.current
        ?.querySelector('.review-person[data-selected="true"]')
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedHere, selectedID]);
  return (
    <div
      {...results}
      className={query.isPlaceholderData ? 'nb-stack review-page-pending' : 'nb-stack'}
      ref={table}
    >
      {query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : !query.data || query.isPlaceholderData ? (
        <LoadingState />
      ) : (
        <>
          <QueryFeedback query={query} />
          {selectedPage &&
            !selectedHere &&
            !query.isFetching &&
            (page !== selectedPage ? (
              <div>
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary nb-btn--sm"
                  onClick={() =>
                    setParams((previous) => {
                      const next = new URLSearchParams(previous);
                      next.delete('audit_browser_account_page');
                      return next;
                    })
                  }
                >
                  {t('common.audit.browsers.locate', { id: selectedID })}
                </button>
              </div>
            ) : (
              <p role="status">{t('common.audit.browsers.changed', { id: selectedID })}</p>
            ))}
          <DataTable
            caption={t('common.audit.browsers.viewAccounts')}
            rows={query.data.associations}
            rowKey={(row) => row.user_id}
            columns={[
              {
                key: 'user',
                header: t('common.riskAudit.user'),
                cell: 'title',
                render: (row) => (
                  <AccountIdentity
                    inspect={inspect}
                    account={row}
                    newest={row.first_seen === query.data.last_added}
                    selected={row.user_id === selectedID}
                    role={role}
                    profiles={profiles && query.data.can_read_users}
                    browserID={browserID}
                  />
                ),
              },
              {
                key: 'first',
                header: t('common.audit.browsers.first'),
                mobileLabel: t('common.audit.browsers.first'),
                cell: 'meta',
                render: (row) => stamp(row.first_seen),
              },
              {
                key: 'latest',
                header: t('common.audit.browsers.latest'),
                mobileLabel: t('common.audit.browsers.latest'),
                cell: 'meta',
                render: (row) => stamp(row.last_seen),
              },
            ]}
          />
          <div role="group" aria-label={t('common.audit.browsers.accountPages')}>
            <PagePagination
              resultsId={results.id}
              metadata={query.data}
              requestedPage={page}
              alwaysShowJump
              busy={query.isFetching}
              onPageChange={(value) =>
                setParams((previous) => {
                  const next = new URLSearchParams(previous);
                  next.set('audit_browser_account_page', value);
                  return next;
                })
              }
              onPageSizeChange={(value) =>
                setParams((previous) => {
                  const next = new URLSearchParams(previous);
                  next.set('audit_browser_account_size', String(value));
                  next.delete('audit_browser_account_page');
                  return next;
                })
              }
            />
          </div>
        </>
      )}
    </div>
  );
}
