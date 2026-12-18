import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { useControlChange } from '@shared/operations/useControlChange';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorState } from './States';
import { Button, Note, OutcomeNote } from './ui';

type Operation = Pick<
  ReturnType<typeof useControlChange>,
  | 'error'
  | 'isPending'
  | 'isChecking'
  | 'isSuccess'
  | 'unknown'
  | 'expired'
  | 'retryable'
  | 'superseded'
  | 'needsRead'
  | 'refreshError'
  | 'check'
  | 'refresh'
  | 'retry'
>;

export function DonationActionFeedback({
  operation,
  title,
  details,
  saved,
  danger = false,
  continuing = false,
  inDialog = false,
  disabled = false,
}: {
  operation: Operation;
  title: string;
  details: ReactNode;
  saved?: string;
  danger?: boolean;
  continuing?: boolean;
  inDialog?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [review, setReview] = useState(false);
  const busy = operation.isPending || operation.isChecking;
  const allowRetry = operation.retryable && !disabled;
  if (operation.isPending) return null;
  if (operation.needsRead)
    return (
      <OutcomeNote
        busy={busy}
        outcome={{ kind: 'savedRefreshFailed', recheck: () => void operation.refresh() }}
      />
    );
  if (operation.isSuccess) return <Note tone="ok">{saved ?? t('common.outcome.saved')}</Note>;
  if (operation.superseded) return <Note tone="warn">{t('common.connections.resultChanged')}</Note>;
  if (!operation.unknown)
    return (
      <>
        {operation.error ? <ErrorState error={operation.error} /> : null}
        {operation.refreshError ? (
          <ErrorState
            error={operation.refreshError}
            onRetry={busy ? undefined : () => void operation.refresh()}
          />
        ) : null}
      </>
    );
  const explain = t(
    continuing ? 'common.connections.continueExplain' : 'common.connections.retryExplain',
  );
  return (
    <>
      <Note tone="warn">
        <p>
          {operation.expired
            ? t('common.connections.resultExpired')
            : operation.refreshError
              ? t('common.connections.resultReadFailed')
              : continuing
                ? explain
                : t('common.connections.resultPending')}
        </p>
        {inDialog && allowRetry && !continuing ? <p>{explain}</p> : null}
        <div className="nb-actions">
          {!operation.expired && (!continuing || operation.refreshError) ? (
            <Button disabled={busy} onClick={() => void operation.check()}>
              {t('common.connections.checkResult')}
            </Button>
          ) : null}
          {!inDialog && allowRetry ? (
            <Button disabled={busy} onClick={() => setReview(true)}>
              {t(
                continuing ? 'common.connections.reviewContinue' : 'common.connections.reviewRetry',
              )}
            </Button>
          ) : null}
        </div>
      </Note>
      {!inDialog ? (
        <ConfirmDialog
          open={review && allowRetry}
          title={title}
          description={explain}
          confirmLabel={t(
            continuing ? 'common.connections.continueServices' : 'common.connections.retryOriginal',
          )}
          danger={danger}
          confirmDisabled={busy}
          onCancel={() => setReview(false)}
          onConfirm={() => {
            setReview(false);
            if (!busy && allowRetry) void operation.retry();
          }}
        >
          {details}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
