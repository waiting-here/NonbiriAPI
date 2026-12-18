import { StatusBadge } from './ui';
import { useTranslation } from 'react-i18next';
import { donationDisplayStatus, type UseSummary as Summary } from '@shared/operations/donationUses';

export function DonationStatusBadge({
  status,
  summary,
  endReasons,
}: {
  status: Parameters<typeof donationDisplayStatus>[0];
  summary?: Summary;
  /** All key reasons from this donation, never a filtered or paged subset. */
  endReasons?: readonly (string | null)[];
}) {
  const { t } = useTranslation();
  const display = donationDisplayStatus(status, summary);
  const tone =
    display === 'approved'
      ? 'ok'
      : display === 'pending' ||
          display === 'approved_pending' ||
          display === 'partially_approved' ||
          display === 'mixed'
        ? 'warn'
        : display === 'rejected'
          ? 'bad'
          : 'neutral';
  if (display === 'deleted' && endReasons?.length) {
    if (endReasons.every((reason) => reason === 'withdrawn'))
      return <StatusBadge tone={tone}>{t('common.connections.donationWithdrawn')}</StatusBadge>;
    if (endReasons.every((reason) => reason === 'terminated'))
      return <StatusBadge tone={tone}>{t('common.connections.donationTerminated')}</StatusBadge>;
  }
  // A pending donation may already have an approved use. Only the use
  // summary can distinguish the two review queues.
  const label =
    display === 'pending' && summary?.review_status !== 'pending'
      ? t('common.connections.pending')
      : t(`common.connections.donationStates.${display}`);
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}
