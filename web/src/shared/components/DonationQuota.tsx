import { Fragment } from 'react';
import type { CharityState } from '@shared/operations/charity';
import { useTranslation } from 'react-i18next';
import { type DonationQuota, quotaBlock } from '@shared/operations/donationQuota';

function metricKey(metric: DonationQuota['metric']) {
  return `common.modelLimits.${metric === 'price' ? 'credits' : metric}`;
}

export function DonationQuotaNotice({
  state,
  rows,
}: {
  state: CharityState;
  rows: DonationQuota[];
}) {
  const { t, i18n } = useTranslation();
  if (state !== 'exhausted') return null;
  const english = i18n.language.startsWith('en');
  const groups = { zero: [] as string[], used: [] as string[], held: [] as string[] };
  for (const row of rows) {
    const reason = quotaBlock(row);
    if (reason) {
      const label = t(metricKey(row.metric));
      groups[reason].push(english ? label.toLowerCase() : label);
    }
  }
  const formatter = new Intl.ListFormat(english ? 'en' : 'zh');
  const items = (labels: string[]) => {
    const text = formatter.format(labels);
    return !english && text.endsWith('Token') ? text + ' ' : text;
  };
  const details = [
    groups.zero.length && t('common.resourceHealth.quotaZero', { items: items(groups.zero) }),
    groups.used.length && t('common.resourceHealth.quotaUsed', { items: items(groups.used) }),
    groups.held.length && t('common.resourceHealth.quotaHeld', { items: items(groups.held) }),
  ].filter(Boolean);
  return details.length ? (
    <p className="inline-notice">{details.join(english ? ' ' : '')}</p>
  ) : null;
}

export function DonationQuotaValues({ rows }: { rows: DonationQuota[] }) {
  const { t } = useTranslation();
  return (
    <>
      {rows.map(({ metric, used, inflight, limit }) => (
        <Fragment key={metric}>
          <dt>{t(metricKey(metric))}</dt>
          <dd>
            {t('common.operations.charity.usageLimit', {
              used,
              inflight,
              limit: limit ?? t('common.operations.charity.unlimited'),
            })}
          </dd>
        </Fragment>
      ))}
    </>
  );
}
