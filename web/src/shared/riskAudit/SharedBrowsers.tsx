import { QueryFeedback } from '@shared/components/QueryFeedback';
import { retainQueryScope } from '@shared/query/retain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { useEffect, useRef } from 'react';
import { useSearchState } from '@shared/operations/useSearchState';
import { BrowserFilters } from './BrowserFilters';
import { NarrowFilters } from './ReviewFilters';
import { AccountIdentity } from './AccountIdentity';
import type { BrowserFilters as Filters } from './browserAPI';
import './sharedBrowsers.css';
import { Card, EmptyState, ErrorState, LoadingState, SectionHead } from '@shared/components/States';
import { Fold, Note } from '@shared/components/ui';
import { usePageResults } from '@shared/operations/usePageResults';
import { PagePagination } from '@shared/operations/PagePagination';
import { isPageNumber, isPageSize } from '@shared/operations/pageNumbers';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { formatCount } from '@shared/utils/formatNumber';
import type { RiskRole } from './api';
import { getSharedBrowsers } from './browserAPI';
import { browserMinimum, validAccount, type Inspect } from './auditWindow';
import { BrowserAccounts } from './BrowserAccounts';

export function SharedBrowsers({
  role,
  scopeKey,
  inspect,
}: {
  role: RiskRole;
  scopeKey: string;
  inspect?: Inspect;
}) {
  const { t } = useTranslation();
  const results = usePageResults(t('common.audit.browsers.title'));
  const client = useQueryClient();
  const stamp = useDateTimeFormatter();
  const [params, setParams] = useSearchState();
  const location = useLocation();
  const restored = useRef<string | undefined>(undefined);
  const rawMinimum = params.get('audit_browser_min') ?? '';
  // Older direct links may request zero or one. The repository always requires at least two accounts.
  const minimum = rawMinimum === '0' || rawMinimum === '1' ? '2' : browserMinimum(rawMinimum).value;
  const invalidMinimum = minimum === null;
  const filters: Filters = {
    sort: params.get('audit_browser_sort') || undefined,
    lookback_hours: params.get('audit_browser_hours') || undefined,
    min_users: minimum === '2' ? undefined : (minimum ?? rawMinimum),
    user_id: params.get('audit_browser_user') || undefined,
    q: params.get('audit_browser_q') || undefined,
  };
  const filtered = Boolean(
    filters.user_id || filters.q || filters.min_users || filters.lookback_hours,
  );
  const updateFilters = (values: Filters) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const [key, value] of Object.entries({
        audit_browser_user: values.user_id,
        audit_browser_q: values.q,
        audit_browser_sort: values.sort === 'added' ? '' : values.sort,
        audit_browser_hours: values.lookback_hours,
        audit_browser_min: values.min_users,
      })) {
        // A second control can fire before the previous navigation renders.
        if (value === undefined) continue;
        if (value) next.set(key, value);
        else next.delete(key);
      }
      next.delete('audit_browser_page');
      next.delete('audit_browser');
      next.delete('audit_browser_account_page');
      return next;
    });
  const rawPage = params.get('audit_browser_page');
  const page = isPageNumber(rawPage) ? rawPage : '1';
  const rawSize = Number(params.get('audit_browser_size'));
  const size = isPageSize(rawSize) ? rawSize : 20;
  const queryScope = [
    'risk',
    role,
    scopeKey,
    'shared-browsers',
    filters.user_id,
    filters.q,
    filters.sort,
    filters.lookback_hours,
    filters.min_users,
  ];
  const query = useQuery({
    queryKey: [...queryScope, page, size],
    enabled: !invalidMinimum,
    placeholderData: retainQueryScope(queryScope),
    queryFn: ({ signal }) => getSharedBrowsers(role, page, size, signal, filters),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    const groupID = location.state?.focusBrowser;
    if (
      !query.data ||
      query.isPlaceholderData ||
      typeof groupID !== 'string' ||
      restored.current === groupID
    )
      return;
    const group = document.getElementById('browser-group-' + groupID);
    if (group) {
      restored.current = groupID;
      group.focus();
    }
  }, [query.data, query.isPlaceholderData, location.state]);
  const controls = (
    <BrowserFilters
      key={JSON.stringify([filters.q, filters.min_users])}
      filters={filters}
      profiles={query.data?.can_read_users ?? role === 'admin'}
      update={updateFilters}
    />
  );
  return (
    <div className="nb-stack review-shared">
      <SectionHead
        title={t('common.audit.browsers.title')}
        actions={
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={invalidMinimum || query.isFetching}
            onClick={() =>
              void Promise.all([
                query.refetch(),
                client.refetchQueries({
                  queryKey: ['risk', role, scopeKey, 'browser-accounts'],
                  type: 'active',
                }),
              ])
            }
          >
            {t('common.refresh')}
          </button>
        }
      />
      {!invalidMinimum && !query.isPlaceholderData && <QueryFeedback query={query} />}
      <Note>{t('common.audit.browsers.help')}</Note>
      {filters.user_id ? (
        <div className="review-section-line review-association-scope">
          <strong>{t('common.audit.browsers.including', { id: filters.user_id })}</strong>
          <button
            type="button"
            className="nb-btn nb-btn--secondary nb-btn--sm"
            onClick={() => updateFilters({ user_id: '' })}
          >
            {t('common.audit.browsers.unpin')}
          </button>
        </div>
      ) : filters.q && validAccount(filters.q) ? (
        <div className="nb-actions">
          <button
            type="button"
            className="nb-btn nb-btn--secondary nb-btn--sm"
            onClick={() => updateFilters({ user_id: filters.q, q: '' })}
          >
            {t('common.audit.browsers.pin', { id: filters.q })}
          </button>
        </div>
      ) : null}
      <NarrowFilters
        key={invalidMinimum ? 'invalid' : 'applied'}
        label={t('common.auditReview.browserOptions')}
        defaultOpen={Boolean(
          filters.q || filters.min_users || filters.sort || filters.lookback_hours,
        )}
      >
        {controls}
      </NarrowFilters>
      <div
        {...results}
        className={query.isPlaceholderData ? 'nb-stack review-page-pending' : 'nb-stack'}
      >
        {invalidMinimum ? null : query.error ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : query.data && !query.isPlaceholderData ? (
          <>
            {query.data.items.length === 0 ? (
              <EmptyState
                title={t(
                  filtered ? 'common.audit.browsers.noMatch' : 'common.audit.browsers.empty',
                )}
                illustration={filtered ? 'search' : 'empty'}
                body={t(
                  filters.q && !query.data.can_read_users && !validAccount(filters.q.trim())
                    ? 'common.audit.browsers.onlyID'
                    : filtered
                      ? 'common.audit.browsers.noMatchHelp'
                      : 'common.audit.browsers.emptyHelp',
                )}
              />
            ) : (
              query.data.items.map((group) => {
                const expanded = params.get('audit_browser') === group.browser_id;
                return (
                  <Card key={group.browser_id} className="review-browser">
                    <div id={'browser-group-' + group.browser_id} tabIndex={-1}>
                      <SectionHead
                        title={t('common.audit.browsers.group', {
                          id: group.browser_id.slice(-12),
                        })}
                        description={t('common.audit.browsers.accounts', {
                          total: formatCount(group.users).display,
                        })}
                      />
                    </div>
                    <p className="nb-small nb-muted review-browser-dates">
                      <span>
                        {t('common.audit.browsers.added')}
                        {t('common.audit.browsers.time', { time: stamp(group.last_added) })}
                      </span>
                      <span>
                        {t('common.audit.browsers.active')}
                        {t('common.audit.browsers.time', { time: stamp(group.last_seen) })}
                      </span>
                    </p>
                    <Fold
                      plain
                      lazy
                      title={t('common.audit.browsers.viewAccounts')}
                      open={expanded}
                      onOpenChange={(open) =>
                        setParams((previous) => {
                          const next = new URLSearchParams(previous);
                          if (open) {
                            if (next.get('audit_browser') !== group.browser_id)
                              next.delete('audit_browser_account_page');
                            next.set('audit_browser', group.browser_id);
                          } else next.delete('audit_browser');
                          return next;
                        })
                      }
                    >
                      {expanded ? (
                        <BrowserAccounts
                          inspect={inspect}
                          profiles={query.data.can_read_users}
                          role={role}
                          scopeKey={scopeKey}
                          selectedID={filters.user_id}
                          position={group.member_position}
                          browserID={group.browser_id}
                        />
                      ) : null}
                    </Fold>
                    {!expanded && (
                      <>
                        {group.preview.length < group.users && (
                          <small>
                            {t('common.audit.browsers.preview', { shown: group.preview.length })}
                          </small>
                        )}
                        <ul className="nb-browser-preview">
                          {group.preview.map((account) => (
                            <li key={account.user_id}>
                              <AccountIdentity
                                inspect={inspect}
                                account={account}
                                role={role}
                                profiles={query.data.can_read_users}
                                selected={account.user_id === filters.user_id}
                                newest={account.first_seen === group.last_added}
                                browserID={group.browser_id}
                              />
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </Card>
                );
              })
            )}
            <p className="nb-small nb-muted">{t('common.audit.browsers.observations')}</p>
            <div role="group" aria-label={t('common.audit.browsers.groupPages')}>
              <PagePagination
                resultsId={results.id}
                metadata={query.data}
                requestedPage={page}
                alwaysShowJump
                busy={query.isFetching}
                onPageChange={(value) =>
                  setParams((previous) => {
                    const next = new URLSearchParams(previous);
                    next.set('audit_browser_page', value);
                    next.delete('audit_browser');
                    return next;
                  })
                }
                onPageSizeChange={(value) =>
                  setParams((previous) => {
                    const next = new URLSearchParams(previous);
                    next.set('audit_browser_size', String(value));
                    next.set('audit_browser_page', '1');
                    next.delete('audit_browser');
                    return next;
                  })
                }
              />
            </div>
          </>
        ) : (
          <LoadingState />
        )}
      </div>
    </div>
  );
}
