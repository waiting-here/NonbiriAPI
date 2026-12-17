import { useState } from 'react';
import { managementRoot, type ManagementRole } from './managedUsers';
import { useRetainedOperation, type OperationContext } from './useRetainedOperation';
import { responseOutcomeUnknown } from './api';

interface Attempt<T> {
  input: T;
  started: number;
  clock: number;
}
interface ControlChange<T, Result> {
  role: ManagementRole;
  write: (input: T, key: string, context: OperationContext) => Promise<Result>;
  check: (
    input: T,
    key: string,
    context: OperationContext,
  ) => Promise<'applied' | 'not_recorded' | 'superseded'>;
  refresh: (source: 'write' | 'receipt') => Promise<void>;
  onConflict?: () => Promise<void>;
  onSaved?: () => void;
}

const lifetime = 24 * 60 * 60;
function withinWindow(original: Attempt<unknown>) {
  const seconds = Math.floor(Date.now() / 1000) - original.started;
  return seconds >= 0 && seconds < lifetime && performance.now() - original.clock < lifetime * 1000;
}

/** Both retry and check read the original receipt. Only a new, positive
 * decision for that same attempt may proceed to a write. */
export function useControlChange<T, Result>({
  role,
  write,
  check,
  refresh,
  onConflict,
  onSaved,
}: ControlChange<T, Result>) {
  const [missing, setMissing] = useState<'missing' | 'expired' | 'superseded' | null>(null);
  const [readFailed, setReadFailed] = useState(false);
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
          return { operationSuperseded: true };
        }
        if (status === 'not_recorded') {
          const allowed = withinWindow(attempt);
          setMissing(allowed ? 'missing' : 'expired');
          return { retryAllowed: allowed };
        }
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
    managementRoot(role),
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
      setReadFailed(false);
      setMissing(null);
      operation.mutate({ input, started: Math.floor(Date.now() / 1000), clock: performance.now() });
    },
  };
}
