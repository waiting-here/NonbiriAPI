import { useAnnouncementReturn } from '@shared/operations/useAnnouncementReturn';
import {
  CancelledError,
  notifyManager,
  useInfiniteQuery,
  useQueries,
  useQueryClient,
  type InfiniteData,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  captureStationSession,
  clearStationSession,
  stationSessionMatches,
} from '@shared/charityManagement';
import { StatusBadge } from '@shared/components/ui';
import { QUERY_DEFAULTS } from '@shared/query/client';
import { ApiError, isUnauthorized } from '@shared/query/http';
import { Link } from 'react-router';
import { SafeAnnouncementBody } from './SafeAnnouncementBody';
import {
  announcementDismissalKey,
  normalizeAnnouncementDetail,
  type AnnouncementDetail,
} from './data';
import { loadHomeAnnouncementWindow, visibleHomeAnnouncements } from './homeAnnouncementsData';
import { CoreErrorPanel, CoreLoading, CoreTime, CoreUnavailable } from '../core/components';
import { useCoreCopy } from '../core/copy';
import { coreSessionMatchesAccount } from '../core/queries';
import { createHomeBodyLoader } from './homeAnnouncementBodies';
import type {
  AccountLanguage,
  HomeAnnouncementCapability,
  HomeAnnouncementPage,
  HomeAnnouncementSummary,
} from '../core/types';
import './homeAnnouncements.css';

const SEVERITY_TONES = { info: 'info', warning: 'warn', important: 'bad' } as const;
const SEVERITY_KEYS = {
  info: 'home.announcement.severity.info',
  warning: 'home.announcement.severity.warning',
  important: 'home.announcement.severity.important',
} as const;
const LANGUAGE_KEYS = {
  zh: 'home.announcement.language.zh',
  en: 'home.announcement.language.en',
} as const;
const noDismissals: ReadonlySet<string> = new Set();

async function readForAccount<T>(
  queryClient: ReturnType<typeof useQueryClient>,
  accountId: string,
  signal: AbortSignal | undefined,
  request: (guard: () => void) => Promise<T>,
): Promise<T> {
  if (signal?.aborted || !coreSessionMatchesAccount(queryClient, accountId))
    throw new CancelledError();
  const authority = captureStationSession(queryClient, 'steward');
  const guard = () => {
    if (
      signal?.aborted ||
      !coreSessionMatchesAccount(queryClient, accountId) ||
      !stationSessionMatches(queryClient, 'steward', authority)
    )
      throw new CancelledError();
  };
  try {
    guard();
    const result = await request(guard);
    guard();
    return result;
  } catch (error) {
    guard();
    if (isUnauthorized(error)) clearStationSession(queryClient, 'steward');
    throw error;
  }
}

function sameSummary(a: HomeAnnouncementSummary, b: HomeAnnouncementSummary): boolean {
  return (
    a.epoch === b.epoch &&
    a.id === b.id &&
    a.revision === b.revision &&
    a.effective_language === b.effective_language
  );
}

function writeDismissal(key: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, '1');
  } catch {
    // The account-scoped in-memory set keeps this visit's dismissal.
  }
}

function AnnouncementCard({
  summary,
  detail,
  busy,
  onRetry,
  onDismiss,
  origin,
}: {
  summary: HomeAnnouncementSummary;
  origin: ReturnType<typeof useAnnouncementReturn>;
  detail: UseQueryResult<AnnouncementDetail, Error> | undefined;
  busy: boolean;
  onRetry: () => void;
  onDismiss: (summary: HomeAnnouncementSummary) => void;
}) {
  const { t } = useCoreCopy();
  const linkProps = {
    state: { returnTo: '/', announcementSource: origin.announcementSource },
    onClick: (event: React.MouseEvent<HTMLAnchorElement>) => origin.remember(event.currentTarget),
  };
  const title = `/announcements/${encodeURIComponent(summary.id)}`;
  return (
    <li className={`nb-row home-announcement-card home-announcement-card--${summary.severity}`}>
      <div className="home-announcement-card__top">
        <div className="home-announcement-severity">
          <StatusBadge tone={SEVERITY_TONES[summary.severity]}>
            {t(SEVERITY_KEYS[summary.severity])}
          </StatusBadge>
          {summary.pinned ? (
            <StatusBadge tone="accent">{t('home.announcement.pinned')}</StatusBadge>
          ) : null}
        </div>
        <div className="home-announcement-meta">
          <CoreTime value={summary.published_at} />
          {summary.fallback_from ? (
            <span>
              {t('home.announcement.languageFallback', {
                language: t(LANGUAGE_KEYS[summary.effective_language]),
              })}
            </span>
          ) : null}
        </div>
      </div>
      <h3 className="home-announcement-card__title">
        <Link {...linkProps} id={`home-title-${summary.id}`} to={title}>
          {summary.title}
        </Link>
      </h3>
      <div className="home-announcement-preview">
        {detail?.isSuccess ? (
          <SafeAnnouncementBody html={detail.data.rendered_body} />
        ) : (
          <p>{summary.excerpt}</p>
        )}
      </div>
      {detail?.isPending ? (
        <p className="home-announcement-detail-status" role="status">
          {t('home.announcement.loadingBody')}
        </p>
      ) : detail?.error ? (
        <div className="home-announcement-detail-error" role="alert">
          <span>{t('home.announcement.detailError')}</span>
          <button type="button" className="nb-btn nb-btn--ghost" disabled={busy} onClick={onRetry}>
            {busy ? t('common.working') : t('common.retry')}
          </button>
        </div>
      ) : null}
      <div className="home-announcement-card__actions">
        <Link
          {...linkProps}
          id={`home-read-${summary.id}`}
          className="nb-btn nb-btn--secondary"
          to={title}
        >
          {t('home.announcement.viewFull')}
        </Link>
        {summary.dismissible ? (
          <button type="button" className="nb-btn nb-btn--ghost" onClick={() => onDismiss(summary)}>
            {t('home.announcement.hide')}
          </button>
        ) : null}
      </div>
    </li>
  );
}

export function HomeAnnouncements({
  accountId,
  language,
  capability,
  sessionReady = true,
  loadDetail,
}: {
  accountId: string;
  language: AccountLanguage;
  capability: HomeAnnouncementCapability;
  sessionReady?: boolean;
  loadDetail?: (id: string, signal?: AbortSignal) => Promise<AnnouncementDetail>;
}) {
  const { t } = useCoreCopy();
  const queryClient = useQueryClient();
  const sessionIdentity = useCallback(() => {
    if (!coreSessionMatchesAccount(queryClient, accountId)) return '';
    try {
      const authority = captureStationSession(queryClient, 'steward');
      return `${authority.subject}:${authority.generation}`;
    } catch {
      return '';
    }
  }, [queryClient, accountId]);
  const identity = useSyncExternalStore(
    useCallback(
      (notify) => queryClient.getQueryCache().subscribe(notifyManager.batchCalls(notify)),
      [queryClient],
    ),
    sessionIdentity,
    () => '',
  );
  const active = sessionReady && identity !== '';
  const [memoryScope, setMemoryScope] = useState<{ scope: string; keys: Set<string> }>({
    scope: '',
    keys: new Set(),
  });
  const memoryDismissals = memoryScope.scope === accountId ? memoryScope.keys : noDismissals;
  const loader = capability.state === 'available' ? capability.load : null;
  const queryRoot = ['user', 'core', 'account', accountId, 'home', identity, language];
  const announcementKey = [...queryRoot, 'announcements'];
  const announcementQuery = useInfiniteQuery({
    queryKey: announcementKey,
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) =>
      readForAccount(queryClient, accountId, signal, async (guard) => {
        if (!loader)
          throw new ApiError('capability_unavailable', 'Announcements are unavailable.', 503);
        return loadHomeAnnouncementWindow(
          async (cursor, pageSignal) => {
            guard();
            const result = await loader(cursor, pageSignal);
            guard();
            return result;
          },
          accountId,
          memoryDismissals,
          signal,
          pageParam,
        );
      }),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    enabled: active && capability.state === 'available',
    staleTime: QUERY_DEFAULTS.staleTime,
    gcTime: 0,
    retry: false,
  });
  const summaries = useMemo(
    () =>
      active
        ? visibleHomeAnnouncements(announcementQuery.data?.pages ?? [], accountId, memoryDismissals)
        : [],
    [active, announcementQuery.data, accountId, memoryDismissals],
  );
  const { hasNextPage, fetchNextPage, isFetching, isError } = announcementQuery;
  useEffect(() => {
    if (active && loader && summaries.length < 3 && hasNextPage && !isFetching && !isError)
      void fetchNextPage({ cancelRefetch: false });
  }, [active, loader, summaries.length, hasNextPage, isFetching, isError, fetchNextPage]);
  const batchLoader = useMemo(
    () => createHomeBodyLoader(() => identity !== '' && sessionIdentity() === identity),
    [identity, sessionIdentity],
  );
  const detailLoader = loadDetail ?? batchLoader;
  const detailQueries = useQueries({
    queries: summaries.map((summary) => ({
      queryKey: [
        ...queryRoot,
        'announcement-detail',
        summary.epoch,
        summary.id,
        summary.revision,
        summary.effective_language,
      ],
      queryFn: ({ signal }: { signal?: AbortSignal }) =>
        readForAccount(queryClient, accountId, signal, async () => {
          const detail = normalizeAnnouncementDetail(await detailLoader(summary.id, signal));
          if (
            detail.epoch !== summary.epoch ||
            detail.id !== summary.id ||
            detail.revision !== summary.revision ||
            detail.effective_language !== summary.effective_language
          ) {
            throw new ApiError(
              'invalid_response',
              'The announcement detail no longer matches its summary.',
              200,
            );
          }
          return detail;
        }),
      enabled: active,
      gcTime: 0,
      retry: false,
    })),
  });

  const origin = useAnnouncementReturn(
    active && announcementQuery.isSuccess && !detailQueries.some((query) => query.isFetching),
  );
  if (!active) return null;
  if (
    capability.state === 'available' &&
    announcementQuery.isSuccess &&
    !hasNextPage &&
    summaries.length === 0
  )
    return (
      <Link className="nb-btn nb-btn--ghost home-announcements__archive" to="/announcements">
        {t('home.announcement.viewAll')}
      </Link>
    );

  const dismiss = (summary: HomeAnnouncementSummary) => {
    if (sessionIdentity() !== identity) return;
    const key = announcementDismissalKey(accountId, summary);
    writeDismissal(key);
    setMemoryScope((current) => ({
      scope: accountId,
      keys: new Set(current.scope === accountId ? current.keys : []).add(key),
    }));
    if ((announcementQuery.data?.pages.length ?? 0) > 1) {
      // Keep the surviving notices and the last cursor as one window. A later
      // refetch starts at the head so newly published revisions can surface.
      queryClient.setQueryData<InfiniteData<HomeAnnouncementPage, string | null>>(
        announcementKey,
        (cached) => {
          if (!cached) return cached;
          const data = visibleHomeAnnouncements(
            cached.pages,
            accountId,
            new Set(memoryDismissals).add(key),
            Infinity,
          );
          const next_cursor = cached.pages[cached.pages.length - 1].next_cursor;
          return { pages: [{ data, next_cursor }], pageParams: [null] };
        },
        { updatedAt: queryClient.getQueryState(announcementKey)?.dataUpdatedAt },
      );
    }
    if (announcementQuery.isStale) void announcementQuery.refetch({ cancelRefetch: false });
  };
  const retryDetail = async (summary: HomeAnnouncementSummary, index: number) => {
    if (sessionIdentity() !== identity) return;
    const refreshed = await announcementQuery.refetch();
    if (sessionIdentity() !== identity || refreshed.isError) return;
    // A changed revision gets its own detail query. An unchanged summary
    // still needs a manual retry because automatic error retries are disabled.
    const visible = visibleHomeAnnouncements(
      refreshed.data?.pages ?? [],
      accountId,
      memoryDismissals,
    );
    if (visible.some((next) => sameSummary(next, summary))) await detailQueries[index]?.refetch();
  };

  return (
    <section
      className="nb-panel home-announcements"
      aria-labelledby="home-announcements-title"
      aria-busy={announcementQuery.isFetching}
    >
      <div className="nb-panel__head">
        <h2 id="home-announcements-title">{t('home.announcementsTitle')}</h2>
        <Link to="/announcements">{t('home.announcement.viewAll')}</Link>
      </div>
      {capability.state === 'unavailable' ? (
        <CoreUnavailable compact />
      ) : announcementQuery.isPending ? (
        <CoreLoading compact />
      ) : announcementQuery.error && !announcementQuery.isFetchNextPageError ? (
        <CoreErrorPanel
          compact
          error={announcementQuery.error}
          onRetry={() => void announcementQuery.refetch()}
        />
      ) : (
        <ul className="nb-list home-announcement-list">
          {summaries.map((summary, index) => (
            <AnnouncementCard
              key={`${summary.epoch}:${summary.id}:${summary.revision}`}
              summary={summary}
              origin={origin}
              detail={detailQueries[index]}
              busy={announcementQuery.isFetching || detailQueries[index]?.isFetching === true}
              onRetry={() => void retryDetail(summary, index)}
              onDismiss={dismiss}
            />
          ))}
        </ul>
      )}
      {announcementQuery.isFetchNextPageError && (
        <CoreErrorPanel
          compact
          error={announcementQuery.error}
          onRetry={() => void fetchNextPage()}
        />
      )}
    </section>
  );
}
