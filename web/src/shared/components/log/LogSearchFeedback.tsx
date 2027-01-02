import { type FocusEvent, useLayoutEffect, useRef, useState } from 'react';
import { Icon, type IconName } from '@shared/components/Icon';
import { ErrorState } from '@shared/components/States';
import { Button } from '@shared/components/ui/Button';
import { useTranslation } from 'react-i18next';
import type { LogSearchStatus } from './numberedQueries';

const FEEDBACK = {
  loading: { icon: 'search', title: 'common.operations.logs.search.loading' },
  long: { icon: 'search', title: 'common.operations.logs.search.long' },
  complete: { icon: 'check', title: 'common.operations.logs.search.complete' },
  canceling: { icon: 'close', title: 'common.operations.logs.search.canceling' },
  canceled: { icon: 'close', title: 'common.operations.logs.search.canceled' },
  'cancel-error': { icon: 'error', title: 'common.operations.logs.search.cancelError' },
} satisfies Record<Exclude<LogSearchStatus, 'error'>, { icon: IconName; title: string }>;

// Keep keyboard focus in the feedback panel while the Retry button is
// temporarily replaced by progress. Once the reader moves on, leave them there.
function useLogRetryFocus(state: LogSearchStatus) {
  const panel = useRef<HTMLDivElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const [following, setFollowing] = useState(false);
  if (following && state !== 'error' && state !== 'loading' && state !== 'long')
    setFollowing(false);

  useLayoutEffect(() => {
    if (!following) return;
    const button = retry.current;
    if (button && document.activeElement === panel.current) button.focus({ preventScroll: true });

    const header = document.querySelector('.site-header');
    const message = button?.closest('.error-state') ?? button;
    let frame = 0;
    function reveal() {
      if (!button || !message || document.activeElement !== button) return;
      const viewport = window.visualViewport;
      const start = viewport?.offsetTop ?? 0;
      const top =
        header && !header.hasAttribute('data-inline')
          ? Math.max(start, header.getBoundingClientRect().bottom)
          : start;
      const bottom = Math.min(window.innerHeight, start + (viewport?.height ?? Infinity));
      const target = message.getBoundingClientRect().height <= bottom - top ? message : button;
      const rect = target.getBoundingClientRect();
      if (rect.top < top || rect.bottom > bottom)
        target.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
    }
    function schedule() {
      // The header can become sticky on the frame after the resize.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(reveal);
      });
    }
    function stop(event: Event) {
      if (event instanceof WheelEvent && event.ctrlKey) return;
      if (
        event instanceof KeyboardEvent &&
        !/^(Arrow|Page|Home|End|Escape|Tab)/.test(event.key) &&
        !(event.key === ' ' && event.target === panel.current)
      )
        return;
      setFollowing(false);
    }
    const events = ['pointerdown', 'wheel', 'touchmove', 'keydown'] as const;
    for (const event of events) window.addEventListener(event, stop, { passive: true });
    let observer: ResizeObserver | undefined;
    if (message) {
      // Text size or zoom can reflow either box after the last viewport resize.
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(schedule);
        observer.observe(message, { box: 'border-box' });
        if (header) observer.observe(header, { box: 'border-box' });
      }
      schedule();
      window.addEventListener('resize', schedule);
      window.visualViewport?.addEventListener('resize', schedule);
    }
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      for (const event of events) window.removeEventListener(event, stop);
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, [state, following]);

  const props = {
    ref: panel,
    tabIndex: following ? -1 : undefined,
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFollowing(false);
    },
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (event.target === retry.current && event.target.matches(':focus-visible'))
        setFollowing(true);
    },
  };
  return {
    props,
    retry,
    beforeRetry: () => {
      if (following && document.activeElement === retry.current)
        panel.current?.focus({ preventScroll: true });
    },
  };
}

export function LogSearchFeedback({
  state,
  hasEarlierResults,
  error,
  onCancel,
  onRetry,
  onSearchAgain,
}: {
  state: LogSearchStatus;
  hasEarlierResults: boolean;
  error: Error | null;
  onCancel: () => void;
  onRetry: () => void;
  onSearchAgain: () => void;
}) {
  const { t } = useTranslation();
  const focus = useLogRetryFocus(state);
  const earlier = hasEarlierResults ? (
    <span className="log-search-feedback__hint">
      {t('common.operations.logs.search.earlierResults')}
    </span>
  ) : null;
  if (state === 'error')
    return (
      <div {...focus.props} className="nb-stack" data-log-search-state={state}>
        <ErrorState
          error={error}
          retryRef={focus.retry}
          onRetry={() => {
            focus.beforeRetry();
            onRetry();
          }}
        />
        {earlier}
      </div>
    );

  const { icon, title } = FEEDBACK[state];
  const action =
    state === 'canceled'
      ? 'common.operations.logs.search.again'
      : state === 'cancel-error'
        ? 'common.operations.logs.search.retryCancel'
        : state === 'long' || state === 'canceling'
          ? 'common.operations.logs.search.cancel'
          : undefined;
  return (
    <div {...focus.props} className="log-search-feedback" data-log-search-state={state}>
      <div
        className="log-search-feedback__status"
        role={state === 'cancel-error' ? 'alert' : 'status'}
        aria-atomic="true"
      >
        <span className="log-search-feedback__icon" aria-hidden="true">
          <Icon name={icon} />
        </span>
        <div>
          <strong>{t(title)}</strong>
          {state === 'long' ? (
            <span className="log-search-feedback__hint">
              {t('common.operations.logs.search.longHint')}
            </span>
          ) : null}
          {earlier}
        </div>
      </div>
      {action ? (
        <Button
          type="button"
          aria-disabled={state === 'canceling' || undefined}
          onClick={state === 'canceled' ? onSearchAgain : onCancel}
        >
          {t(action)}
        </Button>
      ) : null}
    </div>
  );
}
