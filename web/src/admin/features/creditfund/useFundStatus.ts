import { useQuery, useQueryClient } from '@tanstack/react-query';
import { adminCreditRequest } from '@shared/rewards/adminSession';
import { creditFundKey, nextRewardCheck } from '../rewards/funding';
import { readFund } from './api';

// The current activity accounts are independent of the page and filters
// used to browse old pools in Activities.
export function useFundStatus(account: string, enabled = true) {
  const client = useQueryClient();
  return useQuery({
    queryKey: [...creditFundKey(account), 'summary'],
    queryFn: ({ signal }) => adminCreditRequest(client, () => readFund(signal)),
    retry: false,
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: (q) => {
      const s = q.state.data;
      return q.state.error
        ? false
        : nextRewardCheck(s?.at, [s?.nextReleaseAt, s?.thursday?.opensAt, s?.thursday?.closesAt]);
    },
  });
}
