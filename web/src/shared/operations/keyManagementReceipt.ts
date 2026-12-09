import { asRecord } from '@shared/query/normalize';
import { invalidResponse } from './wire';

export interface KeyManagementReceipt {
  revision?: string;
  result: Record<string, unknown>;
}

export function readKeyManagementReceipt(
  value: unknown,
  donationID: string,
  keyID: string,
): KeyManagementReceipt | null {
  const root = asRecord(value);
  if (!root) invalidResponse('donation key receipt');
  if (root.receipt_kind === 'key_management_result') {
    const result = asRecord(root.result);
    if (root.donation_id !== donationID || root.key_id !== keyID || !result)
      invalidResponse('donation key receipt');
    return {
      revision: typeof root.donation_revision === 'string' ? root.donation_revision : undefined,
      result,
    };
  }
  // Ordinary saves return the donation or the scoped key. The detail panel
  // refreshes independently and only needs to identify the acknowledged write.
  if (root.id === donationID && Array.isArray(root.keys)) return null;
  if (root.donation_id === donationID && root.key_id === keyID && asRecord(root.key)) return null;
  return invalidResponse('donation key receipt identity');
}
