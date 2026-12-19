import { useRef, useState } from 'react';
import { managementRoot, type ManagementRole } from './managedUsers';
import { useRetainedOperation, type OperationContext } from './useRetainedOperation';
import { responseOutcomeUnknown } from './api';

import { startAttempt, withinWindow, type Attempt } from './receiptAttempt';

interface ControlChange<T, Result> {
  role: ManagementRole | 'owner';
  write: (input: T, key: string, context: OperationContext) => Promise<Result>;
  check: (
    input: T,
    key: string,
    context: OperationContext,
  ) => Promise<'applied' | 'not_recorded' | 'superseded' | 'partial'>;
  refresh: (source: 'write' | 'receipt') => Promise<void>;
  onConflict?: () => Promise<void>;
  onConfirmed?: (input: T) => void;
  onSaved?: () => void;
  refreshOnRejection?: boolean;
}

/** Both retry and check read the original receipt. Only a new, positive
 * decision for that same attempt may proceed to a write. */
export function useControlChange<T, Result>({
  role,
  write,
  check,
  refresh,
  onConflict,
  onConfirmed,
  onSaved,
  refreshOnRejection = false,
}: ControlChange<T, Result>) {
  const [missing, setMissing] = useState<'missing' | 'expired' | 'superseded' | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const delivered = useRef<string | undefined>(undefined);
  const operation = useRetainedOperation(
    ({ input }: Attempt<T>, key, context) => write(input, key, context),
    async (attempt, error, context) => {
      if (error) {
        if (!responseOutcomeUnknown(error)) {
          await onConflict?.();
          return;
        }
        if (!context.operationKey) return;
        setMissing(null);
        const status = await check(attempt.input, context.operationKey, context);
        context.assertCurrent();
        if (status === 'superseded') {
          setMissing('superseded');
          if (refreshOnRejection) await onConflict?.();
          return { operationSuperseded: true };
        }
        if (status === 'not_recorded' || status === 'partial') {
          const allowed = withinWindow(attempt);
          setMissing(allowed ? 'missing' : 'expired');
          // A receipt that advanced the plan cannot authorize the next step.
          // Let the user check the remaining scope before continuing.
          return { retryAllowed: allowed && status === 'not_recorded' };
        }
      }
      if (onConfirmed && delivered.current !== context.operationKey) {
        context.commit(() => {
          delivered.current = context.operationKey;
          onConfirmed(attempt.input);
        });
      }
      // A matching receipt establishes the write, even if a separate read fails.
      try {
        await refresh(error ? 'receipt' : 'write');
      } catch (failure) {
        if (!error) throw failure;
        context.commit(() => setReadFailed(true));
        return { operationConfirmed: true };
      }
      context.commit(() => {
        setReadFailed(false);
        setMissing(null);
        onSaved?.();
      });
      return { operationConfirmed: true };
    },
    role === 'owner' ? ['user'] : managementRoot(role),
    { reconcileRejected: refreshOnRejection },
  );
  const unknown = operation.outcome === 'unknown';
  const retryable = unknown && missing === 'missing' && !operation.refreshError;
  const retry = async () => {
    const original = operation.variables;
    if (!retryable || !original) return;
    if (!withinWindow(original)) {
      setMissing('expired');
      return;
    }
    if (!(await operation.checkForRetry())) return;
    if (!withinWindow(original)) {
      setMissing('expired');
      return;
    }
    operation.mutate(original);
  };
  return {
    ...operation,
    unknown,
    expired: unknown && missing === 'expired',
    retryable,
    retry,
    superseded: operation.outcome === 'conflict' && missing === 'superseded',
    needsRead: operation.outcome === 'refresh-failed' || (operation.isSuccess && readFailed),
    submit: (input: T) => {
      if (operation.isPending || operation.isChecking || unknown) return;
      setReadFailed(false);
      setMissing(null);
      operation.mutate(startAttempt(input));
    },
  };
}
