import { readSnapshot } from '@shared/query/readSnapshot';
import { decoded, idempotentOptions } from './api';
import { charityScopePath } from './charityScope';
import { normalizeKeySummary } from './donationPages';
import { readKeyManagementReceipt } from './keyManagementReceipt';
import { decimalID, invalidResponse } from './wire';

function path(modelID: string, donationID: string, keyID: string) {
  return charityScopePath(
    `/api/steward/donations/${decimalID(donationID, 'donation id')}/keys/${decimalID(keyID, 'key id')}`,
    modelID,
  );
}

export function getScopedDonationKey(
  modelID: string,
  donationID: string,
  keyID: string,
  signal?: AbortSignal,
) {
  return readSnapshot(
    path(modelID, donationID, keyID),
    (value) => {
      const result = normalizeKeySummary(value, 0);
      if (result.donation_id !== donationID || result.key_id !== keyID)
        invalidResponse('donation key identity');
      return result;
    },
    { signal },
  );
}

export function patchScopedDonationKey(
  modelID: string,
  donationID: string,
  keyID: string,
  input: unknown,
  key: string,
  signal?: AbortSignal,
) {
  return decoded(
    path(modelID, donationID, keyID),
    (value) => readKeyManagementReceipt(value, donationID, keyID),
    idempotentOptions(key, { method: 'PATCH', json: input, signal }),
  );
}
