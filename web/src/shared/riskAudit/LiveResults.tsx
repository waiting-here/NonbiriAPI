import { useContext, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchState } from '@shared/operations/useSearchState';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Card, ErrorState } from '@shared/components/States';
import { ModelCallName } from '@shared/components/ModelCallName';
import { formatCount } from '@shared/utils/formatNumber';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { riskAPI, type Page } from './api';
import { ReviewFilters, ReviewOptions } from './ReviewFilters';
import { kindLabel } from './reviewScope';
import { modelTooLong, usageSignal, type UsageSignal } from './auditWindow';
import {
  automaticReads,
  liveFilters,
  livePart,
  ReviewChanged,
  type Cursor,
  type ReadStep,
} from './livePage';
import { riskCopy } from './copy';
import type { TaskProps } from './TaskScans';
import { usePageTurnOnMount } from '@shared/operations/usePageResults';
import { Paging, useReviewSearch, type Position } from './reviewNavigation';

export function LivePages({ children }: { children: ReactNode }) {
  const [current, set] = useState<Position>();
  const [generation, setGeneration] = useState(0);
  function restart() {
    set(undefined);
    setGeneration((n) => n + 1);
  }
  return (
    <Paging.Provider value={{ current, set, generation, restart }}>{children}</Paging.Provider>
  );
}

export function LiveResults<T>(props: TaskProps<T>) {
  const { role, scopeKey, kind, filters, canManage } = props;
  const { t } = useTranslation();
  const [params] = useSearchState();
  const signal = usageSignal(params.get('audit_signal'));
  const identity = JSON.stringify([scopeKey, kind, filters, signal]);
  const { current, restart, generation } = useContext(Paging);
  const turn = usePageTurnOnMount();
  const pos = current?.identity === identity ? current : undefined;
  const search = useReviewSearch(kind);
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
              onReset={() => search()}
            />
            {kind === 'users' && <small>{t('common.auditReview.usageHint')}</small>}
            <small>{t('common.auditReview.direct')}</small>
          </ReviewOptions>
        </Card>
      )}
      {(kind !== 'client_hits' || !modelTooLong(filters.model)) && (
        <LivePage
          {...props}
          key={JSON.stringify([identity, generation, pos?.pages.length ?? 0])}
          identity={identity}
          generation={generation}
          signal={signal}
          pos={pos}
          turn={turn}
          restart={restart}
        />
      )}
    </div>
  );
}

function LivePage<T>({
  role,
  scopeKey,
  kind,
  filters,
  renderRows,
  pos,
  identity,
  generation,
  signal,
  turn: { request: requestTurn, reveal },
  restart,
}: TaskProps<T> & {
  pos?: Position;
  identity: string;
  generation: number;
  signal: UsageSignal;
  turn: ReturnType<typeof usePageTurnOnMount>;
  restart: () => void;
}) {
  const { t } = useTranslation();
  const c = riskCopy(t);
  const stamp = useDateTimeFormatter();
  const { set } = useContext(Paging);
  const client = useQueryClient();
  const pages = pos?.pages ?? [];
  const queryKey = ['risk', role, scopeKey, 'live', kind, identity, generation, pages.at(-1)];
  const [until, setUntil] = useState(automaticReads);
  const initial: ReadStep = { time: pos?.time, cursor: pages.at(-1), count: 0 };
  const results = useInfiniteQuery({
    queryKey,
    initialPageParam: initial,
    queryFn: async ({ signal: abort, pageParam }) => {
      const api = riskAPI(role);
      const request = kind === 'users' ? api.users : kind === 'shared_ips' ? api.ips : api.clients;
      const page = await (request(liveFilters(kind, filters, signal, pageParam), abort) as Promise<
        Page<T>
      >);
      return livePart(page, pageParam, kind, signal);
    },
    getNextPageParam: (part) => part.resume,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const { fetchNextPage, hasNextPage, isFetching, error } = results;
  const parts = results.data?.pages;
  const time = parts?.[0]?.time;
  const reads = parts?.length ?? 0;
  const pending = !time || hasNextPage;
  const paused = pending && reads >= until;
  useEffect(() => {
    // Remember the actual first window as soon as it is known, including
    // when a reviewer opens a detail before the first page has filled.
    if (!pos && time) set({ identity, time, pages: [] });
  }, [identity, pos, set, time]);
  useEffect(() => {
    if (!hasNextPage || isFetching || error || paused) return;
    const next = window.setTimeout(() => void fetchNextPage({ cancelRefetch: false }), 100);
    return () => window.clearTimeout(next);
  }, [hasNextPage, isFetching, error, paused, fetchNextPage, reads]);

  const checked = parts?.reduce((n, part) => n + part.scanned, 0) ?? 0;
  function move(to: Cursor[]) {
    const reviewTime = time ?? pos?.time;
    if (!reviewTime) return;
    requestTurn();
    set({ identity, time: reviewTime, pages: to });
  }
  const previous = (
    <button
      type="button"
      className="nb-btn nb-btn--secondary nb-btn--sm"
      disabled={!pages.length}
      onClick={() => move(pages.slice(0, -1))}
    >
      {t('common.auditReview.previous')}
    </button>
  );
  if (error instanceof ReviewChanged)
    return (
      <div
        ref={reveal}
        tabIndex={-1}
        role="status"
        className="review-run review-section-line review-page-start"
      >
        <p>{t('common.auditReview.reviewChanged')}</p>
        <button className="nb-btn nb-btn--secondary" type="button" onClick={restart}>
          {t('common.auditReview.startOver')}
        </button>
      </div>
    );
  if (error)
    return (
      <div ref={reveal} tabIndex={-1} className="nb-stack review-page-start">
        {checked > 0 && (
          <p>{t('common.auditReview.interrupted', { checked: formatCount(checked).display })}</p>
        )}
        <ErrorState
          error={error}
          onRetry={() => void (results.isFetchNextPageError ? fetchNextPage() : results.refetch())}
        />
        {pages.length > 0 && <div className="nb-actions">{previous}</div>}
      </div>
    );

  function toggle() {
    if (paused) {
      setUntil(reads + automaticReads);
      if (!time) void results.refetch();
    } else {
      setUntil(0);
      void client.cancelQueries({ queryKey, exact: true });
    }
  }
  const items = parts?.flatMap((part) => part.items) ?? [];
  const last = parts?.at(-1);
  const next = last?.next;
  const limited = last?.coverage === 'bounded_scan';
  const missing = parts?.some(
    (part) => part.coverage === 'invalid_source' || part.coverage === 'invalid_ip_excluded',
  );
  const status = paused
    ? t('common.auditReview.paused')
    : pending
      ? t('common.auditReview.checking')
      : null;
  return (
    <>
      <div
        className="review-run review-section-line review-page-start"
        role="group"
        aria-label={t('common.auditScans.publishedResults')}
        ref={time || paused ? reveal : undefined}
        tabIndex={-1}
      >
        <div className="review-batch">
          {items.length > 0 && (
            <strong>
              {t('common.auditReview.pageMatches', { page: pages.length + 1, count: items.length })}
            </strong>
          )}
          {time && (
            <span className="review-time-range">
              <span>{stamp(time.from)}</span> – <span>{stamp(time.to)}</span>
            </span>
          )}
          {checked > 0 && (
            <span>
              {t('common.auditScans.examinedCandidates')} {formatCount(checked).display}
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
          {kind === 'client_hits' && (
            <span>
              {kindLabel(filters.kind ?? 'total', c)} · {c.model}{' '}
              <bdi>
                {filters.model ? (
                  <ModelCallName value={filters.model} />
                ) : (
                  t('common.auditScans.any')
                )}
              </bdi>
            </span>
          )}
          {status && <strong role="status">{status}</strong>}
          {!pending && !limited && !missing && items.length > 0 && !pages.length && !next && (
            <span className="nb-muted">
              {kind === 'users'
                ? c.observations
                : kind === 'shared_ips'
                  ? c.authenticatedCalls
                  : c.sourcePage}
            </span>
          )}
        </div>
        {(pending || pages.length > 0 || next) && (
          <div className="nb-actions">
            {pending && (
              <button
                type="button"
                className="nb-btn nb-btn--secondary nb-btn--sm"
                onClick={toggle}
              >
                {t(paused ? 'common.auditReview.resume' : 'common.auditScans.stopScan')}
              </button>
            )}
            {(pages.length > 0 || next) && (
              <>
                {previous}
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary nb-btn--sm"
                  disabled={!next}
                  onClick={() => next && move([...pages, next])}
                >
                  {c.next}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {limited && (
        <p role="status" className="review-no-results">
          {t('common.auditReview.bounded')}
        </p>
      )}
      {missing && (
        <p role="status" className="review-no-results">
          {t('common.auditReview.incompleteSource')}
        </p>
      )}
      {time && items.length > 0
        ? renderRows(items, {
            from: time.from,
            to: time.to,
            kind: filters.kind ?? 'total',
            model: kind === 'client_hits' ? (filters.model ?? '') : undefined,
          })
        : !pending &&
          !limited &&
          !missing && (
            <p role="status" className="review-no-results">
              {last?.coverage === 'no_rules'
                ? t('common.auditReview.noEnabledRules')
                : pages.length
                  ? t('common.auditReview.noLongerAvailable')
                  : t('common.auditReview.noMatches')}
            </p>
          )}
    </>
  );
}
