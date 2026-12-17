import { useState } from 'react';
import { managementRoot, type ManagementRole } from '@shared/operations/managedUsers';
import {
  adjustManagedResource,
  checkResourceAdjustment,
  type ResourceAdjustment,
} from '@shared/operations/managedResources';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { responseOutcomeUnknown } from '@shared/operations/api';

interface Attempt {
  input: ResourceAdjustment;
  started: number;
  clock: number;
}
const lifetime = 24 * 60 * 60;
function withinWindow(original: Attempt) {
  const seconds = Math.floor(Date.now() / 1000) - original.started;
  return seconds >= 0 && seconds < lifetime && performance.now() - original.clock < lifetime * 1000;
}

export function useResourceAdjustment(
  role: ManagementRole,
  userId: string,
  refresh: () => Promise<void>,
  onSaved: () => void,
) {
  const [missing, setMissing] = useState<'missing' | 'expired' | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const operation = useRetainedOperation(
    ({ input }: Attempt, key, context) =>
      adjustManagedResource(role, userId, input, key, context.signal),
    async (attempt, error, context) => {
      if (error) {
        if (!responseOutcomeUnknown(error) || !context.operationKey) return;
        setMissing(null);
        const receipt = await checkResourceAdjustment(
          role,
          userId,
          attempt.input,
          context.operationKey,
          context.signal,
        );
        context.assertCurrent();
        if (receipt === 'not_recorded') {
          const allowed = withinWindow(attempt);
          setMissing(allowed ? 'missing' : 'expired');
          return { retryAllowed: allowed };
        }
      }
      // A receipt proves the adjustment, even if the subsequent inventory read fails.
      try {
        await refresh();
      } catch (failure) {
        if (!error) throw failure;
        context.commit(() => setReadFailed(true));
        return { operationConfirmed: true };
      }
      context.commit(() => {
        setReadFailed(false);
        setMissing(null);
        onSaved();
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
    needsRead: operation.outcome === 'refresh-failed' || (operation.isSuccess && readFailed),
    submit: (input: ResourceAdjustment) =>
      operation.mutate({ input, started: Math.floor(Date.now() / 1000), clock: performance.now() }),
  };
}
