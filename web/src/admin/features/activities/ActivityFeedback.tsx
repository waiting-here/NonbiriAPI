import type { ReactNode } from 'react';
import { ErrorState } from '@shared/components/States';
import { Note, OutcomeNote } from '@shared/components/ui';
import type { OperationOutcome } from '@shared/operations/useRetainedOperation';

type Operation = {
  outcome: OperationOutcome;
  isPending: boolean;
  error: unknown;
  refresh: () => Promise<void>;
};

export function ActivityFeedback({
  operation,
  retry,
  saved,
}: {
  operation: Operation;
  retry: () => void;
  saved: ReactNode;
}) {
  if (operation.isPending) return null;
  switch (operation.outcome) {
    case 'unknown':
      return <OutcomeNote outcome={{ kind: 'unknown', recheck: retry }} />;
    case 'refresh-failed':
      return (
        <OutcomeNote
          outcome={{ kind: 'savedRefreshFailed', recheck: () => void operation.refresh() }}
        />
      );
    case 'confirmed':
      return <Note tone="ok">{saved}</Note>;
    default:
      return operation.error ? <ErrorState error={operation.error} /> : null;
  }
}
