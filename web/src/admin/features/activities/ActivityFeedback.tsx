import { useState, type ReactNode } from 'react';
import { ErrorState } from '@shared/components/States';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { Button, Note, OutcomeNote } from '@shared/components/ui';
import type { useControlChange } from '@shared/operations/useControlChange';
import { useLoanText } from '@shared/components/loanCopy';

type Operation = Pick<
  ReturnType<typeof useControlChange>,
  | 'outcome'
  | 'isPending'
  | 'isChecking'
  | 'error'
  | 'refresh'
  | 'needsRead'
  | 'unknown'
  | 'check'
  | 'expired'
  | 'retryable'
  | 'refreshError'
  | 'retry'
  | 'superseded'
>;

export function ActivityFeedback({
  operation,
  refreshing,
  saved,
  retryTitle,
  details,
  settlement = false,
}: {
  operation: Operation;
  refreshing: boolean;
  saved: ReactNode;
  retryTitle: string;
  details: ReactNode;
  settlement?: boolean;
}) {
  const text = useLoanText();
  const [confirm, setConfirm] = useState(false);
  const busy = refreshing || operation.isChecking;
  if (operation.isPending) return null;
  const checkSettlement = (
    <Button
      size="sm"
      disabled={busy}
      onClick={() => void (operation.needsRead ? operation.refresh() : operation.check())}
    >
      {text('重新检查', 'Check again')}
    </Button>
  );
  if (operation.needsRead && settlement)
    return (
      <Note tone="ok" action={checkSettlement}>
        {text(
          '已继续结算。暂时读不到最新进度，可重新检查。',
          'Settlement resumed. Check again for the latest progress.',
        )}
      </Note>
    );
  if (operation.needsRead)
    return (
      <OutcomeNote
        busy={busy}
        outcome={{ kind: 'savedRefreshFailed', recheck: () => void operation.refresh() }}
      />
    );
  if (operation.unknown) {
    const body = operation.expired
      ? text(
          '已过 24 小时，无法重试原操作。再次操作前请核对管理日志和当前状态。',
          'The 24-hour retry window has closed. Check the management log and current state before starting over.',
        )
      : operation.refreshError
        ? text(
            '暂时无法核对原操作。检查时没有重新提交。',
            'The original action could not be checked. No change was resubmitted.',
          )
        : text(
            '暂未查到原回执。「重新检查」只读取结果和当前状态。',
            'No receipt yet. Check again only reads the receipt and current state.',
          );
    return (
      <>
        {settlement ? (
          <Note
            tone="warn"
            title={text('暂时无法确认是否已继续结算', 'Settlement has not been confirmed')}
            action={checkSettlement}
          >
            <p>{body}</p>
          </Note>
        ) : (
          <OutcomeNote
            busy={busy}
            outcome={{ kind: 'unknown', recheck: () => void operation.check() }}
            body={body}
          />
        )}
        {operation.retryable && (
          <div className="nb-actions">
            <Button disabled={busy} onClick={() => setConfirm(true)}>
              {text('核对后重试', 'Review and retry')}
            </Button>
          </div>
        )}
        <ConfirmDialog
          open={confirm && operation.retryable}
          danger={settlement}
          title={retryTitle}
          description={text(
            '会再次检查。若仍无回执且原条件没有变化，将用相同编号重试以下操作。',
            'We’ll check once more. If there is still no receipt and the original conditions hold, this will retry with the same operation ID.',
          )}
          confirmLabel={text('重试原操作', 'Retry original action')}
          confirmDisabled={busy || !operation.retryable}
          onCancel={() => setConfirm(false)}
          onConfirm={() => {
            setConfirm(false);
            if (!busy && operation.retryable) void operation.retry();
          }}
        >
          {details}
        </ConfirmDialog>
      </>
    );
  }
  if (operation.superseded)
    return (
      <Note tone="warn">
        {text(
          '当前状态已变化，未重新提交。请核对最新内容。',
          'The state changed. Nothing was resubmitted. Check the latest details.',
        )}
      </Note>
    );
  if (operation.outcome === 'confirmed') return <Note tone="ok">{saved}</Note>;
  return operation.error ? <ErrorState error={operation.error} /> : null;
}
