import { useTranslation } from 'react-i18next';
import type { CharitySuccess } from '@shared/operations/charitySuccess';
import type { DonationStatus } from '@shared/operations/charity';
import type { DonationPageReviewResult } from '@shared/operations/donationPages';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { donationDecisionKey } from './donationHandlingCopy';
import { MarkdownText } from './MarkdownText';
import { charityControlCopy } from './charityControlCopy';

export function DonationReviewFacts({
  status,
  review,
}: {
  status: DonationStatus;
  review: (Partial<DonationPageReviewResult> & { reason: string }) | null;
}) {
  const { t } = useTranslation();
  const formatDateTime = useDateTimeFormatter();
  if (!review) return null;
  const facts = [
    review.decision && t(donationDecisionKey(status, review.decision)),
    review.reviewed_at !== undefined && formatDateTime(review.reviewed_at),
  ].filter(Boolean);
  if (!facts.length && !review.reason.trim()) return null;
  return (
    <>
      <dt>
        {t(
          review.decision ? 'common.operations.charity.review' : 'common.connections.reviewReason',
        )}
      </dt>
      <dd>
        {facts.join(' · ')}
        {review.reason.trim() ? <MarkdownText>{review.reason}</MarkdownText> : null}
      </dd>
    </>
  );
}

export function DonationThanks({ value }: { value?: boolean | null }) {
  const copy = charityControlCopy(useTranslation().i18n.language);
  return (
    <p>
      {copy.thanks}: {value === true ? copy.yes : value === false ? copy.no : copy.unknown}
    </p>
  );
}

export function DonationKeyNotes({
  note,
  donor,
  approval,
}: {
  note?: string;
  donor?: string;
  approval?: string | null;
}) {
  const copy = charityControlCopy(useTranslation().i18n.language);
  return (
    <span className="nb-stack">
      {note !== undefined ? (
        <span>
          {copy.keyNote}: {note || '—'}
        </span>
      ) : null}
      <span>
        {copy.donorNote}: {donor || '—'}
      </span>
      <span>
        {copy.approvalNote}: {approval || '—'}
      </span>
    </span>
  );
}

export function RecentCharitySuccess({ value }: { value?: CharitySuccess | null }) {
  const { i18n } = useTranslation();
  const copy = charityControlCopy(i18n.language);
  if (value === undefined) return null;
  if (value === null)
    return (
      <p className="muted">
        {copy.recent} · {copy.unavailable}
      </p>
    );
  return (
    <div className="muted" aria-label={copy.recent}>
      <p>
        {copy.recent} · {copy.window}:{' '}
        {value.rate === null
          ? '—'
          : new Intl.NumberFormat(i18n.language, {
              style: 'percent',
              maximumFractionDigits: 1,
            }).format(value.rate)}{' '}
        {value.insufficient_sample ? `(${copy.insufficient})` : ''}
      </p>
      <p>
        {copy.samples}: {value.sample_count} · {copy.cancelled}: {value.cancelled}
      </p>
    </div>
  );
}
