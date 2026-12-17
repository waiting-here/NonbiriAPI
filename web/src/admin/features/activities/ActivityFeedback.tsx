import type { ReactNode } from 'react';
import { ErrorState } from '@shared/components/States';
import { Note, OutcomeNote } from '@shared/components/ui';
import type { OperationOutcome } from '@shared/operations/useRetainedOperation';
import { useLoanText } from '@shared/components/loanCopy';

type Operation = {
  outcome: OperationOutcome;
  isPending: boolean;
  error: unknown;
  refresh: () => Promise<void>;
};

export function ActivityFeedback({
  operation,
  refreshing,
  retry,
  saved,
}: {
  operation: Operation;
  refreshing: boolean;
  retry: () => void;
  saved: ReactNode;
}) {
  const text = useLoanText();
  if (operation.isPending) return null;
  switch (operation.outcome) {
    case 'unknown':
      return (
        <OutcomeNote
          outcome={{ kind: 'unknown', recheck: retry }}
          body={text(
            '重新检查会沿用上次的内容和操作编号。若已成功，将取回原结果。',
            'Check again uses the same operation ID and submitted values. If the action succeeded, it retrieves the original result.',
          )}
        />
      );
    case 'refresh-failed':
      return (
        <OutcomeNote
          busy={refreshing}
          outcome={{ kind: 'savedRefreshFailed', recheck: () => void operation.refresh() }}
        />
      );
    case 'confirmed':
      return <Note tone="ok">{saved}</Note>;
    default:
      return operation.error ? <ErrorState error={operation.error} /> : null;
  }
}
