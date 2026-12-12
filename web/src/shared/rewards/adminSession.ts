import type { QueryClient } from '@tanstack/react-query';
import { clearStationSession, stationSessionWrite } from '@shared/charityManagement';
import { isApiError, isMfaRequired } from '@shared/query/http';

// Only an explicit loss of access closes the station. Budget errors may
// also return 403 and a transient failure must not erase an unsent draft.
export function closeDeniedSession(client: QueryClient, error: unknown) {
  if (isMfaRequired(error) || (isApiError(error) && error.code === 'forbidden')) {
    clearStationSession(client, 'admin');
    return true;
  }
  return false;
}

export async function adminCreditRequest<T>(
  client: QueryClient,
  request: () => Promise<T>,
): Promise<T> {
  try {
    // The station checks the account and login generation on both resolve
    // and reject, including a late 401 from a previous session.
    return await stationSessionWrite(client, 'admin', request);
  } catch (error) {
    closeDeniedSession(client, error);
    throw error;
  }
}

export function expireCreditReports(client: QueryClient, account: string) {
  void client.invalidateQueries({
    queryKey: ['admin', account],
    predicate: ({ queryKey }) =>
      typeof queryKey[2] === 'string' && queryKey[2].startsWith('economy-'),
    refetchType: 'none',
  });
}
