import type { TFunction } from 'i18next';
import type { DonationStatus } from '@shared/operations/charity';
import type { ManagedDonationKeySummary } from '@shared/operations/donationPages';
import { keySharingEnded } from '@shared/operations/donationLifecycle';
import type { FailureResetChoice } from './FailureResetControl';

export function keyResetChoice(
  key: ManagedDonationKeySummary,
  t: TFunction,
  status?: DonationStatus,
): FailureResetChoice {
  const services =
    key.service_statuses?.filter((row) => row.failure_disabled || row.failure_streak !== '0')
      .length ?? 0;
  const keyFailed = key.streak.failure_disabled || key.streak.count !== '0';
  const parts = [
    t('common.failureReset.item', { donation: key.donation_id, key: key.key_id }),
    `${key.display_head}…${key.display_tail}`,
  ];
  parts.push(t('common.resourceHealth.keyFailures', { count: key.streak.count }));
  if (services) parts.push(t('common.failureReset.serviceFailures', { count: services }));
  return {
    id: key.key_id,
    label: parts.join(' · '),
    eligible:
      key.can_manage !== false && !keySharingEnded(key.charity_state, key.ended_reason, status),
    failed: keyFailed || services > 0,
    target: {
      donation_id: key.donation_id,
      key_id: key.key_id,
      expected_revision: key.donation_revision,
    },
  };
}
