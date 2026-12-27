import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card, ErrorState, LoadingState } from '@shared/components/States';
import { ModelCallName } from '@shared/components/ModelCallName';
import { DataTable, Fold } from '@shared/components/ui';
import { queryPath } from '@shared/operations/api';
import { useSearchState } from '@shared/operations/useSearchState';
import { formatCount } from '@shared/utils/formatNumber';
import { sourceQualityLabel } from '@shared/observability/sourceLabels';
import { usePageResults, usePageTurnOnMount } from '@shared/operations/usePageResults';
import { PagePagination } from '@shared/operations/PagePagination';
import { isPageNumber, isPageSize } from '@shared/operations/pageNumbers';
import { riskAPI, type Detail, type Stats } from './api';
import type { RiskCopy } from './copy';
import { RequestView } from './RequestView';
import { SummaryView } from './UsageReview';
import { NarrowFilters, ReviewFilters } from './ReviewFilters';
import { kindLabel, queryOptions, useStamp, type Scope } from './reviewScope';
import { clearAccount, modelTooLong, type ReviewSearch } from './auditWindow';

function Coverage({ value, c }: { value: string; c: RiskCopy }) {
  const { t } = useTranslation();
  return (
    <p>
      <strong>{c.coverage}: </strong>
      {(
        {
          complete: c.observations,
          observed_minutes: c.observations,
          latest_100_observations: c.latestObservations,
          source_page: c.sourcePage,
          candidate_page: c.candidatePage,
          authenticated_logical_calls: c.authenticatedCalls,
          bounded_scan: t('common.auditReview.bounded'),
        } as Record<string, string>
      )[value] ?? c.partial}
    </p>
  );
}
function Samples({ value, c }: { value: Stats; c: RiskCopy }) {
  const { t } = useTranslation();
  if (!value.samples) return <p>{t('common.auditReview.noSamples')}</p>;
  const ranges = new Map([
    ['[0,2)', t('common.auditReview.beforeTwo')],
    ['[2,30)', t('common.auditReview.underThirty')],
    ['[30,120)', t('common.auditReview.underTwoMinutes')],
    ['[120,130)', t('common.auditReview.nearTimeout')],
    ['[130,+∞)', t('common.auditReview.overTimeout')],
  ]);
  const buckets = value.cancellations
    .filter(({ count }) => count > 0)
    .map(({ label, count }) => `${ranges.get(label) ?? label} × ${count}`);
  if (value.unknown_duration > 0) buckets.push(`${c.unknown} × ${value.unknown_duration}`);
  return (
    <>
      <p>
        {c.sampled} {value.samples} · {c.dispatched} {value.dispatched} · {c.rejected}{' '}
        {value.rejected}
      </p>
      <p>
        {buckets.length
          ? `${c.cancellations}: ${buckets.join(' · ')}`
          : t('common.auditReview.noCancellations')}
      </p>
    </>
  );
}
function DetailBody({ detail, c }: { detail: Detail; c: RiskCopy }) {
  const { t } = useTranslation();
  const stamp = useStamp();
  const streak = new Map([
    ['counted', t('common.auditReview.streak.counted')],
    ['breakdown', t('common.auditReview.streak.breakdown')],
    ['earlier_settings', t('common.auditReview.streak.earlier_settings')],
    ['partial_window', t('common.auditReview.streak.partial_window')],
    ['overlap', t('common.auditReview.streak.overlap')],
    ['gap', t('common.auditReview.streak.gap')],
    ['clock', t('common.auditReview.streak.clock')],
    ['limit_changed', t('common.auditReview.streak.limit_changed')],
    ['pending', t('common.auditReview.streak.pending')],
    ['missing_limit', t('common.auditReview.streak.missing_limit')],
    ['incomplete', t('common.auditReview.streak.incomplete')],
  ]);
  const streakCheck = t('common.auditReview.streakCheck');
  const signalLabel = (rpm: boolean, concurrent: boolean) => {
    if (rpm && concurrent) return t('common.auditReview.highBoth');
    if (rpm) return t('common.auditReview.highRate');
    if (concurrent) return t('common.auditReview.highConcurrent');
    return t('common.auditReview.belowBoth');
  };
  return (
    <>
      <Card className="review-stats">
        <SummaryView value={detail.summary} c={c} />
        <Coverage value={detail.coverage} c={c} />

        <Fold title={c.minutes} plain lazy>
          {detail.threshold_percent && detail.consecutive_minutes ? (
            <p>
              {t('common.auditReview.streakPolicy', {
                percent: detail.threshold_percent,
                minutes: detail.consecutive_minutes,
              })}
            </p>
          ) : null}
          <p className="nb-muted">{t('common.auditReview.streakHelp')}</p>
          <DataTable
            caption={c.minutes}
            wrapClassName="review-minutes"
            rows={detail.minutes}
            rowKey={(m) => `${m.epoch}/${m.minute}/${m.call_kind}`}
            columns={[
              { key: 'minute', header: c.minute, cell: 'title', render: (m) => stamp(m.minute) },
              {
                key: 'kind',
                header: c.kind,
                cell: 'meta',
                mobileLabel: c.kind,
                render: (m) => kindLabel(m.call_kind, c),
              },
              {
                key: 'rpm',
                header: c.rpmUsed,
                cell: 'meta',
                mobileLabel: c.rpmUsed,
                render: (m) => (
                  <span className="review-minute-reading">
                    <span>{formatCount(m.rpm_committed).display}</span>
                    <small>
                      {c.cap} {m.rpm_limit ? formatCount(m.rpm_limit).display : c.unknown}
                    </small>
                    {m.rpm_pending > 0 && (
                      <small>
                        {t('common.auditReview.pendingCalls', {
                          n: formatCount(m.rpm_pending).display,
                        })}
                      </small>
                    )}
                  </span>
                ),
              },
              {
                key: 'average',
                header: c.average,
                cell: 'meta',
                mobileLabel: c.average,
                render: (m) => (
                  <span className="review-minute-reading">
                    <span>{(m.occupancy_millis / 60000).toFixed(3)}</span>
                    <small>
                      {c.cap}{' '}
                      {m.concurrency_limit ? formatCount(m.concurrency_limit).display : c.unknown}
                    </small>
                  </span>
                ),
              },
              {
                key: 'peak',
                header: c.peak,
                cell: 'meta',
                mobileLabel: c.peak,
                render: (m) => formatCount(m.peak).display,
              },
              {
                key: 'streak_use',
                header: streakCheck,
                cell: 'meta',
                mobileLabel: streakCheck,
                render: (m) => (
                  <span className="review-minute-reading">
                    <span>
                      {streak.get(m.streak_use ?? '') ?? t('common.auditReview.streak.unknown')}
                    </span>
                    {m.streak_use === 'counted' && m.signals && (
                      <small data-high={m.signals.rpm || m.signals.concurrency}>
                        {signalLabel(m.signals.rpm, m.signals.concurrency)}
                      </small>
                    )}
                  </span>
                ),
              },
            ]}
          />
        </Fold>
        {detail.comparison.model && (
          <Fold
            title={
              <>
                {c.comparison}:{' '}
                <bdi>
                  <ModelCallName value={detail.comparison.model} />
                </bdi>
              </>
            }
            plain
            className="review-comparison"
            lazy
          >
            <p>{c.comparisonHelp}</p>
            <div className="review-peer-columns">
              <div>
                <h3>{c.thisUser}</h3>
                <Samples value={detail.comparison.user} c={c} />
              </div>
              <div>
                <h3>{c.others}</h3>
                <Samples value={detail.comparison.others} c={c} />
              </div>
            </div>
            {detail.comparison.coverage === 'first_100_other_logical_calls' ? (
              <small>
                {t(
                  detail.comparison.has_more
                    ? 'common.auditReview.firstHundred'
                    : 'common.auditReview.sameWindow',
                )}
              </small>
            ) : (
              <Coverage value={detail.comparison.coverage} c={c} />
            )}
          </Fold>
        )}
        {detail.source_distribution.length > 0 && (
          <Fold plain title={c.distribution} lazy>
            {detail.source_distribution.map((s, i) => (
              <p key={i} className="nb-wrap-anywhere">
                {s.user_agent || c.unknown} · {sourceQualityLabel(s.ip_quality, t)} · {s.count}
              </p>
            ))}
          </Fold>
        )}
      </Card>
    </>
  );
}

function LinkedEvidence({
  scope,
  userID,
  from,
  to,
}: {
  scope: Scope;
  userID: string;
  from?: number;
  to?: number;
}) {
  const { role, canReadUsers, canReadLogs, canManage, canReadAccess } = scope;
  const { t } = useTranslation();
  const location = useLocation();
  const admin = role === 'admin';
  const state = { returnTo: location.pathname + location.search };
  const evidence = (section: string, extra: Record<string, string | number | undefined>) =>
    queryPath(admin ? '/abuse-audit' : '/steward', {
      tab: admin ? undefined : 'risk',
      audit_tab: section,
      ...extra,
    });
  return (
    <nav className="nb-actions review-links" aria-label={t('common.auditReview.related')}>
      <Link state={state} to={evidence('browsers', { audit_browser_user: userID })}>
        {t('common.audit.browsers.tab')}
      </Link>
      {canManage && (
        <Link
          state={state}
          to={evidence('user_ips', { audit_ip_user: userID, audit_from: from, audit_to: to })}
        >
          {t('common.auditReview.ipHistory')}
        </Link>
      )}
      {canReadAccess && (
        <Link
          state={state}
          to={evidence('access', { audit_access_user: userID, audit_from: from, audit_to: to })}
        >
          {scope.c.access}
        </Link>
      )}
      {canReadLogs && (
        <Link
          state={state}
          to={queryPath(admin ? '/logs' : '/steward', {
            tab: admin ? undefined : 'logs',
            user_id: userID,
            from,
            to,
          })}
        >
          {t('common.audit.openLogs')}
        </Link>
      )}
      {canReadUsers && (
        <Link
          className="nb-btn nb-btn--secondary nb-btn--sm"
          state={state}
          to={queryPath(admin ? '/users' : '/steward', {
            tab: admin ? undefined : 'users',
            user: userID,
          })}
        >
          {t('common.auditReview.profile')}
        </Link>
      )}
    </nav>
  );
}

export function UserDetail({
  userID,
  back,
  ...scope
}: Scope & { userID: string; back: () => void }) {
  const { role, scopeKey, c } = scope;
  const [params, setParams] = useSearchState();
  const rawPage = params.get('audit_user_page');
  const page = isPageNumber(rawPage) ? rawPage : '1';
  const rawSize = Number(params.get('audit_user_size'));
  const size = isPageSize(rawSize) && rawSize !== 10 ? rawSize : 20;
  const selectedModel = params.get('audit_user_model') ?? '';
  const invalidModel = modelTooLong(selectedModel);
  const { t } = useTranslation();
  const results = usePageResults(c.request);
  const { request: requestTurn, reveal } = usePageTurnOnMount();
  const stamp = useStamp();
  const title = useRef<HTMLHeadingElement>(null);
  const identity = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const heading = title.current;
    if (!heading) return;
    heading.focus({ preventScroll: true });
    // The tabs above a deep link can wrap after their first layout. Anchor
    // the return action too, so adding the account name won't hide either.
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === heading) {
        identity.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [userID]);
  const from = Number(params.get('audit_user_from')) || undefined;
  const to = Number(params.get('audit_user_to')) || undefined;
  const hours = from ? undefined : Number(params.get('audit_user_hours')) || undefined;
  const kind = params.get('audit_user_kind') ?? String(scope.filters.kind ?? 'total');
  const watermark = params.get('audit_user_watermark') ?? undefined;
  const expectedTotal = params.get('audit_user_total') ?? undefined;
  const client = useQueryClient();
  const query = useQuery({
    queryKey: [
      'risk',
      role,
      scopeKey,
      'user',
      userID,
      kind,
      selectedModel,
      page,
      size,
      from,
      to,
      hours,
      watermark,
      expectedTotal,
    ],
    queryFn: ({ signal }) =>
      riskAPI(role).user(
        userID,
        {
          from,
          to,
          lookback_hours: hours,
          kind,
          model: selectedModel,
          page,
          page_size: size,
          watermark,
          expected_total: expectedTotal,
        },
        signal,
      ),
    ...queryOptions,
    enabled: !invalidModel,
    staleTime: 3000,
    refetchOnReconnect: 'always',
  });
  const data = query.data;
  const range = data?.requests;
  useEffect(() => {
    if (!range?.watermark || watermark !== undefined) return;
    // Keep the server's actual time and page boundary when following a result
    // into another workspace. Pinning it shouldn't read the same evidence twice.
    const total = range.total_items ?? '0';
    client.setQueryData(
      [
        'risk',
        role,
        scopeKey,
        'user',
        userID,
        kind,
        selectedModel,
        page,
        size,
        range.from,
        range.to,
        undefined,
        range.watermark,
        total,
      ],
      data,
    );
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (next.get('audit_user') === userID && !next.has('audit_user_watermark')) {
          next.set('audit_user_watermark', range.watermark!);
          next.set('audit_user_total', total);
          next.set('audit_user_from', String(range.from));
          next.set('audit_user_to', String(range.to));
          next.delete('audit_user_hours');
        }
        return next;
      },
      { replace: true },
    );
  }, [
    data,
    range,
    userID,
    watermark,
    setParams,
    client,
    role,
    scopeKey,
    kind,
    selectedModel,
    page,
    size,
  ]);
  function search(value: ReviewSearch) {
    const next = new URLSearchParams(params);
    clearAccount(next);
    next.set('audit_user', userID);
    next.set('audit_user_kind', value.kind);
    next.set('audit_user_page', '1');
    if (value.model) next.set('audit_user_model', value.model);
    if (value.from && value.to) {
      next.set('audit_user_from', String(value.from));
      next.set('audit_user_to', String(value.to));
    }
    if (value.lookback_hours) next.set('audit_user_hours', String(value.lookback_hours));
    if (next.toString() === params.toString()) void query.refetch();
    else setParams(next);
  }
  return (
    <div className="nb-stack">
      <Card className="review-controls">
        <div className="review-section-line">
          <div className="nb-actions review-identity" ref={identity}>
            <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={back}>
              {c.back}
            </button>
            <h2 className="review-user-title" ref={title} tabIndex={-1}>
              {scope.canReadUsers && data?.summary.username && <bdi>{data.summary.username}</bdi>}
              <span>
                {c.user}: {userID}
              </span>
            </h2>
          </div>
          {range && (
            <small>
              {stamp(range.from)} – {stamp(range.to)} · {kindLabel(kind, c)}
              {selectedModel && (
                <>
                  {' '}
                  · {c.model}{' '}
                  <bdi>
                    <ModelCallName value={selectedModel} />
                  </bdi>
                </>
              )}
            </small>
          )}
        </div>
        <LinkedEvidence
          scope={scope}
          userID={userID}
          from={range?.from ?? from}
          to={range?.to ?? to}
        />
        <NarrowFilters
          key={invalidModel ? 'invalid' : 'details'}
          defaultOpen={invalidModel}
          label={t('common.auditReview.detailsOptions')}
        >
          <ReviewFilters
            role={role}
            kind="client_hits"
            filters={{ from, to, kind, lookback_hours: hours, model: selectedModel }}
            label={t('common.search')}
            onSubmit={search}
            onReset={() => search({ kind: 'total' })}
          />
          <small>{t('common.auditReview.modelHelp')}</small>
        </NarrowFilters>
      </Card>
      {invalidModel ? null : query.error ? (
        <div {...results} ref={reveal}>
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        </div>
      ) : query.data ? (
        <>
          <DetailBody detail={query.data} c={c} />
          <div key={page + '/' + size} {...results} className="nb-stack" ref={reveal}>
            <h2>{c.request}</h2>
            {query.data.requests.items.length === 0 && (
              <p className="review-no-results">{c.empty}</p>
            )}
            {query.data.requests.items.map((item) => (
              <RequestView key={item.log_id} item={item} scope={scope} />
            ))}
            <Coverage value={query.data.requests.coverage} c={c} />
            {query.data.requests.page &&
              query.data.requests.page_size &&
              query.data.requests.total_items &&
              query.data.requests.total_pages && (
                <PagePagination
                  resultsId={results.id}
                  onTurn={requestTurn}
                  metadata={{
                    page: query.data.requests.page,
                    page_size: query.data.requests.page_size,
                    total_items: query.data.requests.total_items,
                    total_pages: query.data.requests.total_pages,
                  }}
                  requestedPage={page}
                  pageSizes={[20, 50, 100]}
                  busy={query.isFetching}
                  onPageChange={(next) =>
                    setParams((previous) => {
                      const p = new URLSearchParams(previous);
                      p.set('audit_user_page', next);
                      return p;
                    })
                  }
                  onPageSizeChange={(next) =>
                    setParams((previous) => {
                      const p = new URLSearchParams(previous);
                      p.set('audit_user_size', String(next));
                      p.set('audit_user_page', '1');
                      return p;
                    })
                  }
                />
              )}
            {query.data.requests.changed && (
              <p role="status">
                {c.partial}: {c.sourcePage}
              </p>
            )}
          </div>
        </>
      ) : (
        <LoadingState />
      )}
    </div>
  );
}
