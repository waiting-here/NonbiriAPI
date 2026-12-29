import { createContext, useContext } from 'react';

// The queue, donation detail and model picker can all open the same actions.
// The server rechecks each grant, including while polling a pending request.
export const DonationActionAccess = createContext({ discover: true, manageKeys: true });

export function useDonationActionAccess() {
  return useContext(DonationActionAccess);
}
