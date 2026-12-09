import { useState } from 'react';
import { charityKeys, patchManagedDonationKey, type CharityRole } from '@shared/operations/charity';
import type { KeyManagementReceipt } from '@shared/operations/keyManagementReceipt';
import { patchScopedDonationKey } from '@shared/operations/scopedDonationKey';
import {
  useRetainedOperation,
  type OperationContext,
} from '@shared/operations/useRetainedOperation';

export function useKeyManagementSave<T>(
  role: CharityRole,
  modelID: string | undefined,
  donationID: string,
  keyID: string,
  reconcile: (input: T, error: unknown, context: OperationContext) => unknown,
) {
  const [receipt, setReceipt] = useState<KeyManagementReceipt | null>(null);
  const save = useRetainedOperation<T, KeyManagementReceipt | null>(
    async (input, key, context) => {
      const result = modelID
        ? await patchScopedDonationKey(modelID, donationID, keyID, input, key, context.signal)
        : await patchManagedDonationKey(role, donationID, keyID, input, key, context.signal);
      context.commit(() => setReceipt(result));
      return result;
    },
    reconcile,
    charityKeys.root(role),
  );
  return { ...save, receipt: save.isSuccess ? receipt : null };
}
