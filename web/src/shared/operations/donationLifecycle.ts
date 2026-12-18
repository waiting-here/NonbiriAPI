import type { CharityState, DonationEndedReason, DonationStatus } from './charity';

const reasons: Record<DonationEndedReason, string> = {
  withdrawn: 'common.operations.charity.endedReasonValue.withdrawn',
  terminated: 'common.operations.charity.endedReasonValue.terminated',
  expired: 'common.operations.charity.endedReasonValue.expired',
  member_removed: 'common.operations.charity.endedReasonValue.memberRemoved',
  account_deleted: 'common.operations.charity.endedReasonValue.accountDeleted',
};

export function donationEnded(status?: DonationStatus): boolean {
  return status === 'deleted' || status === 'expired' || status === 'rejected';
}

export function keySharingEnded(
  state: CharityState,
  reason: DonationEndedReason | null,
  status?: DonationStatus,
): boolean {
  return state === 'expired' || state === 'ended' || reason != null || donationEnded(status);
}

// The server can report expiry before cleanup writes its reason. A recorded
// reason still takes precedence, and a key expiring need not end its donation.
export function keyEndReasonLabel(state: CharityState, reason: DonationEndedReason | null) {
  return reason ? reasons[reason] : state === 'expired' ? reasons.expired : null;
}
