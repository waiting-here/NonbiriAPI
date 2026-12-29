import { createContext, useContext, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RecurringLimitRole } from '@shared/operations/recurringLimits';
import { isForbidden, isStewardPermissionDenied, isUnauthorized } from '@shared/query/http';

// The queue, donation detail and model picker can all open the same actions.
// The server rechecks each grant, including while polling a pending request.
export const DonationActionAccess = createContext({
  discover: true,
  manageKeys: true,
  quotas: true,
});

export function useDonationActionAccess() {
  return useContext(DonationActionAccess);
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
