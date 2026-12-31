import type { UseQueryResult } from '@tanstack/react-query';
import { useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@shared/components/States';
import { withWordBreaks } from '@shared/components/messageText';
import { Note } from '@shared/components/ui';
import { useActionFeedback } from './useActionFeedback';

type Read = Pick<UseQueryResult, 'error' | 'isFetching' | 'isPaused' | 'isPending' | 'refetch'>;

// A first refetch clears query.error, even when the browser pauses the read.
// Only keep its error while this button's own retry is pending. The section
// may disappear on success when the server returns an empty list.
export function useActivityReadRetry(
  query: Read,
  heading: RefObject<HTMLHeadingElement | null>,
  options: { label?: string; nextHeading?: () => HTMLHeadingElement | null } = {},
) {
  const { t } = useTranslation();
  const [retryError, setRetryError] = useState<Error | null>(null);
  const pending = query.isFetching || query.isPaused || retryError !== null;
  const retryRef = useRef<HTMLButtonElement>(null);
  const begin = useActionFeedback(pending, () => ({
    message: retryRef.current ?? heading.current ?? options.nextHeading?.(),
  }));
  const error = query.error ?? (query.isPending ? retryError : null);
  const retry = () => {
    if (!error || pending) return;
    begin();
    setRetryError(error);
    void query.refetch({ cancelRefetch: false }).finally(() => setRetryError(null));
  };
  const paused = query.isPaused
    ? withWordBreaks(t('user.activities.readFailure.paused'), [
        '读取',
        '暂停',
        '联网',
        '回到',
        '本页',
        '自动',
        '继续',
      ])
    : null;
  const notice = paused && (
    <div className="economy-read-state">
      <Note title={error ? undefined : options.label}>{paused}</Note>
    </div>
  );
  const feedback = error ? (
    <>
      <ErrorState
        error={error}
        title={options.label}
        onRetry={retry}
        retryPending={pending}
        retryRef={retryRef}
      />
      {notice}
    </>
  ) : (
    notice
  );
  return { error, feedback, paused, pending, retry, retryRef };
}
