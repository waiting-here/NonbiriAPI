import { CreditNumber } from '@shared/components/CreditNumber';
import { useLoanText } from '@shared/components/loanCopy';
import { formatCount } from '@shared/utils/formatNumber';
import { useTranslation } from 'react-i18next';
import { formatCredits } from '../../../user/games/common/strict';
import type { Settlement } from '../operations/economy';
import type { SettlementCheckpoint } from './useActivityChange';

function Progress({ value }: { value: Settlement }) {
  const text = useLoanText();
  if (value.participant_count === '0') return text('无人参与', 'No participants');
  const processed = formatCount(value.processed_count).display;
  return value.participant_count === undefined
    ? processed
    : `${processed} / ${formatCount(value.participant_count).display}`;
}

export function SettlementFacts({ value }: { value: Settlement }) {
  const { t } = useTranslation();
  const text = useLoanText();
  const entries = formatCount(value.contribution_count).display;
  const eligible = formatCount(value.eligible_contribution_count).display;
  return (
    <>
      <div>
        <dt>{t('admin.activities.thursday.processed')}</dt>
        <dd>
          <Progress value={value} />
        </dd>
      </div>
      <div>
        <dt>{text('投入次数', 'Entries')}</dt>
        <dd>
          {text(
            `${entries} 次（冻结时符合条件 ${eligible} 次）`,
            `${entries} (${eligible} eligible at freeze)`,
          )}
        </dd>
      </div>
      <div>
        <dt>{t('admin.activities.thursday.payoutRollover')}</dt>
        <dd>
          <CreditNumber value={formatCredits(value.payout_total)} />{' '}
          {t('admin.activities.units.credits')} /{' '}
          <CreditNumber value={formatCredits(value.rollover)} />{' '}
          {t('admin.activities.units.credits')}
        </dd>
      </div>
    </>
  );
}

export function SettlementDetails({ checkpoint }: { checkpoint: SettlementCheckpoint }) {
  const text = useLoanText();
  const { t } = useTranslation();
  return (
    <>
      {text(
        `将继续结算 ${checkpoint.period_key} 的活动，可能向参与者发放积分。`,
        `Resuming ${checkpoint.period_key} may pay credits to participants.`,
      )}
      {checkpoint.settlement && (
        <p>
          {t('admin.activities.thursday.processed')} · <Progress value={checkpoint.settlement} />
        </p>
      )}
    </>
  );
}
