import { useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from './States';
import { useLongPending } from './QueryFeedback';

export interface StationReadQuery {
  isPending: boolean;
  isFetching: boolean;
  fetchStatus: string;
  error: unknown;
  refetch: (options: { cancelRefetch: false }) => Promise<unknown>;
}

interface StationReadProps {
  query: StationReadQuery;
  onRetry?: () => Promise<unknown>;
  loading?: ReactNode;
  Failure?: ComponentType<{
    error: unknown;
    onRetry: () => void;
    retryPending: boolean;
    keepTogether: readonly string[];
  }>;
}

const terms = ['网络', '请求', '失败', '检查', '连接', '重试', '服务端', '返回', '无效', '响应'];

function revealProblem(region: HTMLElement) {
  const active = document.activeElement;
  if (active !== document.body && active !== region.closest('main') && !region.contains(active))
    return;
  const rect = region.getBoundingClientRect();
  const height = window.visualViewport?.height ?? window.innerHeight;
  const top = window.visualViewport?.offsetTop ?? 0;
  if (rect.top >= top && rect.bottom <= top + height) return;
  const control = region.querySelector('button, a');
  const target = rect.height > height && active === control ? control : region;
  target?.scrollIntoView?.({
    block: target === region && rect.height > height ? 'start' : 'center',
    inline: 'nearest',
    behavior: 'instant',
  });
}

// For a blocking first read. Keep its explanation and action mounted until
// the retry settles, even though the query briefly has neither data nor error.
export function StationReadState({
  query,
  onRetry,
  loading = <LoadingState />,
  Failure = ErrorState,
}: StationReadProps) {
  const { t } = useTranslation();
  const panel = useRef<HTMLDivElement>(null);
  const [lastError, setLastError] = useState<unknown>();
  const error = query.error ?? (query.isPending ? lastError : undefined);
  const busy = query.isFetching || query.fetchStatus === 'paused';
  const long = useLongPending(Boolean(error) && busy);

  useLayoutEffect(() => {
    const region = panel.current;
    if (!region || !error) return;
    const show = () => revealProblem(region);
    let frame = requestAnimationFrame(show);
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(show);
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    observer?.observe(region);
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, [error]);

  useLayoutEffect(() => {
    const region = panel.current;
    const here = location.href;
    return () => {
      // A second blocking read can replace the first main before the page opens.
      const active = document.activeElement;
      if (!region || (!region.contains(active) && active !== region.closest('main'))) return;
      requestAnimationFrame(() => {
        if (
          region.isConnected ||
          location.href !== here ||
          document.activeElement !== document.body
        )
          return;
        const main = document.getElementById('main');
        main?.focus({ preventScroll: true });
        main?.scrollIntoView?.({ block: 'start', inline: 'nearest', behavior: 'instant' });
      });
    };
  }, []);

  const retry = () => {
    if (busy) return;
    setLastError(error);
    if (onRetry) void onRetry();
    else void query.refetch({ cancelRefetch: false });
  };

  return (
    <div className="nb-station-read" ref={panel}>
      {error ? (
        <>
          <Failure error={error} onRetry={retry} retryPending={busy} keepTogether={terms} />
          {busy && (
            <span role="status" className={long ? undefined : 'sr-only'}>
              {t(long ? 'common.query.stillLoading' : 'common.loading')}
            </span>
          )}
        </>
      ) : (
        loading
      )}
    </div>
  );
}
