import { createContext, useContext, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchState } from '@shared/operations/useSearchState';
import { useQuery } from '@tanstack/react-query';
import { Card, ErrorState, LoadingState } from '@shared/components/States';
import { formatCount } from '@shared/utils/formatNumber';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { riskAPI, type Page, type Filters } from './api';
import { ReviewFilters, ReviewOptions } from './ReviewFilters';
import { kindLabel } from './reviewScope';
import { clearSelection, setWindow, usageSignal, type ReviewSearch } from './auditWindow';
import { riskCopy } from './copy';
import type { TaskProps } from './TaskScans';

interface Position {
  identity: string;
  from: number;
  to: number;
  pages: string[];
}
// A shared-IP page cursor can itself be an address. Keep it in this mounted
// review only, including trips to an account and back.
const Paging = createContext<{ current?: Position; set: (page?: Position) => void }>({
  set: () => {},
});
export function LivePages({ children }: { children: ReactNode }) {
  const [current, set] = useState<Position>();
  return <Paging.Provider value={{ current, set }}>{children}</Paging.Provider>;
}

export function LiveResults<T>({
  role,
  scopeKey,
  kind,
  filters,
  renderRows,
  canManage,
}: TaskProps<T>) {
  const { t } = useTranslation();
  const stamp = useDateTimeFormatter();
  const [params, setParams] = useSearchState();
  const c = riskCopy(t);
  const signal = usageSignal(params.get('audit_signal'));
  const identity = JSON.stringify([scopeKey, kind, filters, signal]);
  const { current, set } = useContext(Paging);
  const pos = current?.identity === identity ? current : undefined;
  const pages = pos?.pages ?? [];
  const f: Filters = {
    limit: 100,
    kind: filters.kind,
    from: pos?.from ?? filters.from,
    to: pos?.to ?? filters.to,
    lookback_hours: pos ? undefined : filters.lookback_hours,
    model: kind === 'client_hits' ? filters.model : undefined,
    signal: kind === 'users' ? signal : undefined,
    after: pages.at(-1),
  };
  const results = useQuery({
    queryKey: ['risk', role, scopeKey, 'live', kind, f],
    queryFn: ({ signal: abort }) => {
      const api = riskAPI(role);
      const request = kind === 'users' ? api.users : kind === 'shared_ips' ? api.ips : api.clients;
      return request(f, abort) as Promise<Page<T>>;
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  function search(value: ReviewSearch) {
    set();
    const p = new URLSearchParams(params);
    clearSelection(p, kind);
    setWindow(p, value);
    if (!pos && p.toString() === params.toString()) void results.refetch();
    else setParams(p);
  }
  const data = results.data;
  const move = (list: string[]) => {
    if (data) set({ identity, from: data.from, to: data.to, pages: list });
  };
  return (
    <div className="nb-stack">
      {!canManage && (
        <Card className="review-controls">
          <ReviewOptions kind={kind} canManage={false}>
            <ReviewFilters
              role={role}
              kind={kind}
              filters={filters}
              signal={signal}
              label={t('common.search')}
              onSubmit={search}
              onReset={() =>
                search({ kind: 'total', signal: kind === 'users' ? 'any' : undefined })
              }
            />
            {kind === 'users' && <small>{t('common.auditReview.usageHint')}</small>}
            <small>{t('common.auditReview.direct')}</small>
          </ReviewOptions>
        </Card>
      )}
      {results.error ? (
        <ErrorState error={results.error} onRetry={() => void results.refetch()} />
      ) : !data ? (
        <LoadingState />
      ) : (
        <>
          <div className="review-run review-section-line">
            <div className="review-batch">
              <strong>
                {t('common.auditReview.pageMatches', {
                  page: pages.length + 1,
                  count: data.items.length,
                })}
              </strong>
              <span className="review-time-range">
                <span>{stamp(data.from)}</span> – <span>{stamp(data.to)}</span>
              </span>
              {data.scanned > 0 && (
                <span>
                  {t('common.auditScans.examinedCandidates')} {formatCount(data.scanned).display}
                </span>
              )}
              {kind === 'users' && (
                <span className="review-live-scope">
                  {kindLabel(filters.kind ?? 'total', c)} ·{' '}
                  {signal === 'any'
                    ? t('common.auditReview.any')
                    : signal === 'rpm'
                      ? c.rpm
                      : signal === 'concurrency'
                        ? c.concurrency
                        : t('common.auditScans.allUsers')}
                </span>
              )}
              <span className="nb-muted">
                {data.coverage === 'bounded_scan'
                  ? c.partial
                  : data.has_more || pages.length
                    ? t('common.auditReview.part')
                    : kind === 'users'
                      ? c.observations
                      : kind === 'shared_ips'
                        ? c.authenticatedCalls
                        : c.sourcePage}
              </span>
            </div>
            {(pages.length > 0 || data.has_more) && (
              <div className="nb-actions">
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary nb-btn--sm"
                  disabled={!pages.length}
                  onClick={() => move(pages.slice(0, -1))}
                >
                  {t('common.auditReview.previous')}
                </button>
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary nb-btn--sm"
                  disabled={!data.has_more || !data.next}
                  onClick={() => move([...pages, data.next])}
                >
                  {c.next}
                </button>
              </div>
            )}
          </div>
          {data.items.length ? (
            renderRows(data.items, {
              from: data.from,
              to: data.to,
              kind: String(filters.kind ?? 'total'),
              model: kind === 'client_hits' ? String(filters.model ?? '') : undefined,
            })
          ) : (
            <p role="status" className="review-no-results">
              {data.has_more
                ? t('common.auditReview.nextBatch')
                : pages.length
                  ? t('common.auditReview.emptyBatch')
                  : c.empty}
            </p>
          )}
        </>
      )}
    </div>
  );
}
