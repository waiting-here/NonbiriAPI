import { createContext, useContext, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CharityRole } from '@shared/operations/charity';
import type { RecurringLimitRole } from '@shared/operations/recurringLimits';
import { isForbidden, isStewardPermissionDenied, isUnauthorized } from '@shared/query/http';

// The queue, donation detail and model picker can all open the same actions.
// The server rechecks each grant, including while polling a pending request.
export const DonationActionAccess = createContext<{
  review: boolean;
  forceReject: boolean;
  handle: boolean;
  discover: boolean;
  manageKeys: boolean;
  hasDonationScope: boolean;
  readLogs: boolean;
  readModels: boolean;
  editModels: boolean;
  manageBindings: boolean;
  createModels: boolean;
  quotas: boolean;
  onSourceDenied?: (() => void) | undefined;
}>({
  review: true,
  forceReject: true,
  handle: true,
  discover: true,
  manageKeys: true,
  hasDonationScope: true,
  readLogs: true,
  readModels: true,
  editModels: true,
  manageBindings: true,
  createModels: true,
  quotas: true,
});

export function useDonationActionAccess() {
  return useContext(DonationActionAccess);
}

// Only the source list and its key pages require this specific grant. A
// session or model failure still takes precedence over a simultaneous denial.
export function useSourceDenialHandler(
  role: CharityRole,
  sourcesError: unknown,
  keysError: unknown,
  otherAccessLost = false,
) {
  const { onSourceDenied } = useDonationActionAccess();
  const errors = [sourcesError, keysError];
  if (
    role === 'steward' &&
    !otherAccessLost &&
    errors.some(isStewardPermissionDenied) &&
    !errors.some((error) => isUnauthorized(error) || isForbidden(error))
  )
    return onSourceDenied;
  return undefined;
}

// Both quota editors share one grant. Losing it must not close the other
// steward workspaces, and a session loss must still clear the whole station.
export function useQuotaPermissionDenied(
  role: RecurringLimitRole,
  onDenied: (() => void) | undefined,
  readError: unknown,
  writeError?: unknown,
  otherAccessLost = false,
) {
  const client = useQueryClient();
  const denied =
    role === 'steward' &&
    !otherAccessLost &&
    (isStewardPermissionDenied(readError) || isStewardPermissionDenied(writeError)) &&
    ![readError, writeError].some((error) => isUnauthorized(error) || isForbidden(error));
  // useRetainedOperation already rechecks the session on a rejected write.
  const refreshRead = denied && !isStewardPermissionDenied(writeError);
  useEffect(() => {
    if (!denied) return;
    onDenied?.();
    if (refreshRead) void client.invalidateQueries({ queryKey: ['user', 'session'], exact: true });
  }, [client, denied, onDenied, refreshRead]);
  return denied;
}
