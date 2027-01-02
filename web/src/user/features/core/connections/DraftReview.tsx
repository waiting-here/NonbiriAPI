import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { actionLabel } from '@shared/components/actionLabel';
import { Note } from '@shared/components/ui';
import { CoreErrorPanel } from '../components';
import { ConnectionOperationNotice } from './OperationNotice';
import type { draftReview } from './draftState';

export function DraftReview({
  state,
  onReview,
  children,
}: {
  state: ReturnType<typeof draftReview>;
  onReview: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { operation, readback, revision, required, ready } = state;
  return (
    <>
      {!required || operation.outcome !== 'conflict' ? (
        <ConnectionOperationNotice operation={operation} showSaved={!required} />
      ) : null}
      {readback?.error ? (
        <CoreErrorPanel error={readback.error} onRetry={() => void readback.refetch()} />
      ) : null}
      {required ? (
        <Note
          tone="warn"
          action={
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={!ready}
              onClick={() => {
                if (!ready) return;
                onReview();
                operation.reset();
              }}
            >
              {actionLabel(t('common.connections.useCurrentRevision'))}
            </button>
          }
        >
          <p>{t('common.connections.conflictDraft')}</p>
          {ready ? (
            <div className="nb-stack nb-stack--sm nb-wrap-anywhere">
              <strong>{t('common.connections.savedSettings', { revision })}</strong>
              {children}
            </div>
          ) : null}
          {!ready &&
          operation.outcome === 'conflict' &&
          operation.error &&
          readback &&
          !readback.isFetching &&
          !readback.error ? (
            <CoreErrorPanel error={operation.error} onRetry={() => void readback.refetch()} />
          ) : null}
        </Note>
      ) : null}
    </>
  );
}
