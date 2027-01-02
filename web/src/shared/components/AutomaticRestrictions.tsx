import { Button } from '@shared/components/ui/Button';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { type AutomaticRestriction } from '@shared/operations/restrictions';
import { getAccessDenial } from '@shared/operations/accessDenial';
import {
  isAccountChanged,
  isApiError,
  isForbidden,
  isTemporaryReadError,
  isUnauthorized,
} from '@shared/query/http';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { Card, ErrorState, LoadingState, RequestErrorText } from './States';
import { actionLabel } from './actionLabel';
import { ReasonText } from './ReasonText';
import { withWordBreaks } from './messageText';

export function AutomaticRestrictions({ restrictions }: { restrictions: AutomaticRestriction[] }) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!restrictions.length) return;
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [restrictions.length]);
  const current = restrictions.filter((r) => r.ends_at === null || r.ends_at > now);
  if (!current.length) return null;
  return (
    <Card className="nb-stack" aria-label={t('common.reasons.automaticTitle')}>
      <h2>{t('common.reasons.automaticTitle')}</h2>
      {current.map((r) => (
        <div key={r.kind}>
          <strong>
            {t(r.kind === 'ban' ? 'common.reasons.ban' : 'common.reasons.charitySuspend')}
          </strong>
          <ReasonText reason={r.reason} reasonCode={r.reason_code} />
          <p>
            {t('common.reasons.ends')}:{' '}
            {r.ends_at === null ? t('common.reasons.noEnd') : formatDateTime(r.ends_at)}
          </p>
        </div>
      ))}
    </Card>
  );
}

export function LoginRestrictions({ fallback = null }: { fallback?: ReactNode }) {
  const { t } = useTranslation();
  const formatDateTime = useDateTimeFormatter();
  const enabled = window.location.pathname === '/access-denied';
  const client = useQueryClient();
  const queryKey = ['login-denial'] as const;
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => getAccessDenial(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.restricted ? page.next_cursor : undefined),
    enabled,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    // A new sign-in can replace this short-lived grant while the tab is offline.
    refetchOnReconnect: false,
    networkMode: 'always',
  });
  useEffect(() => {
    if (window.location.pathname === '/access-denied' && window.location.hash) {
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + window.location.search,
      );
    }
  }, []);
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const retryPage = query.isFetchNextPageError && isTemporaryReadError(query.error);
  const more = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLElement>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  // Restore keyboard position after paging, unless the visitor moved on while waiting.
  const firstNew = useRef<number | null>(null);
  useEffect(() => {
    if (firstNew.current === null || query.isFetching) return;
    const index = firstNew.current;
    firstNew.current = null;
    if (document.activeElement !== document.body && document.activeElement !== more.current) return;
    const heading = list.current?.querySelectorAll<HTMLElement>(':scope > article > h3')[index];
    (heading ?? more.current ?? outcome.current)?.focus();
  }, [query.isFetching, query.data, query.error]);

  if (!enabled) return fallback;

  // A 403 at sign-in doesn't tell us whether a restriction is still active.
  const status = (content: ReactNode) => (
    <>
      <h1>{actionLabel(t('common.reasons.signInStatus'))}</h1>
      {content}
    </>
  );
  if (query.isPending) return status(<LoadingState />);
  const recheck =
    isUnauthorized(query.error) ||
    isForbidden(query.error) ||
    isAccountChanged(query.error) ||
    (query.isFetchNextPageError && isApiError(query.error) && query.error.status === 400);
  if (recheck || query.data?.pages.some((page) => !page.restricted))
    return status(
      <p role="status" tabIndex={-1} ref={outcome}>
        {withWordBreaks(t(recheck ? 'common.reasons.recheckLogin' : 'common.reasons.cleared'), [
          '首页',
          '重新',
          '核对',
          '访问',
          '权限',
        ])}
      </p>,
    );
  if (query.error && !retryPage)
    return status(
      <ErrorState
        error={query.error}
        retryRef={more}
        onRetry={() => {
          if (firstNew.current !== null) return;
          firstNew.current = 0;
          // Refetching an infinite query would also replay every prior page.
          void client.resetQueries({ queryKey, exact: true });
        }}
      />,
    );
  const kinds = {
    ban: 'common.reasons.ban',
    blacklist: 'common.reasons.blacklist',
    blacklist_note: 'common.reasons.additionalNote',
  } as const;
  return (
    <>
      <h1>{actionLabel(t('common.forbiddenTitle'))}</h1>
      <section
        ref={list}
        className="nb-stack nb-access-reasons"
        aria-label={t('common.reasons.accessTitle')}
      >
        <h2>{actionLabel(t('common.reasons.accessTitle'))}</h2>
        {items.map((item, index) => (
          <article key={index} className="nb-stack nb-stack--xs">
            <h3 tabIndex={-1}>{actionLabel(t(kinds[item.kind]))}</h3>
            <ReasonText
              reason={item.reason}
              automatic={item.automatic_reason}
              reasonCode={item.automatic?.reason_code}
              reasonCodes={item.reason_codes}
            />
            <p className="nb-access-period">
              {t('common.reasons.started')}: {formatDateTime(item.started_at)}
            </p>
            <p className="nb-access-period">
              {t('common.reasons.ends')}:{' '}
              {item.ends_at === null
                ? withWordBreaks(t('common.reasons.noEnd'), ['设定', '结束'])
                : formatDateTime(item.ends_at)}
            </p>
          </article>
        ))}
        {retryPage && !query.isFetching ? (
          <p role="alert">
            <RequestErrorText error={query.error} />
          </p>
        ) : null}
        {query.hasNextPage ? (
          <div className="state-actions">
            <Button
              type="button"
              ref={more}
              aria-busy={query.isFetchingNextPage}
              disabled={query.isFetching}
              onClick={() => {
                firstNew.current = items.length;
                void query.fetchNextPage({ cancelRefetch: false });
              }}
            >
              {query.isFetchingNextPage
                ? t('common.loading')
                : retryPage
                  ? t('common.retry')
                  : actionLabel(t('common.reasons.more'))}
            </Button>
          </div>
        ) : null}
      </section>
    </>
  );
}
