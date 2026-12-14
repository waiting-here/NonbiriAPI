import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Amount } from '@shared/components/Amount';
import { Button, Field, Segmented } from '@shared/components/ui';
import type { Input } from '@shared/rewards/api';
import { formatCount } from '@shared/utils/formatNumber';
import type { FundQuote, RewardFund } from './funding';

function useLabels() {
  const english = useTranslation().i18n.language.startsWith('en');
  return (zh: string, en: string) => (english ? en : zh);
}

export function FundingChoice({
  input,
  disabled,
  change,
}: {
  input: Input;
  disabled: boolean;
  change: (next: Input) => void;
}) {
  const text = useLabels();
  const help = useId();
  const usingFund = input.funding === 'fund';
  const general = input.rewards.some((r) => r.asset === 'general');
  if (!general && !usingFund) return null;
  const label = text('通用积分来源', 'Funding source');
  return (
    <div className="reward-source">
      <div className="reward-source__choice">
        <strong>{label}</strong>
        <Segmented
          label={label}
          describedBy={help}
          value={input.funding ?? 'standard'}
          disabled={disabled}
          options={[
            { value: 'standard', label: text('普通发放', 'Standard') },
            { value: 'fund', label: text('使用专款', 'Use fund') },
          ]}
          onChange={(next) => change({ ...input, funding: next === 'fund' ? 'fund' : undefined })}
        />
      </div>
      <p id={help} className={general ? 'nb-small nb-muted' : 'nb-small reward-fund__warning'}>
        {!usingFund
          ? text(
              '直接增发通用积分，不占用专款。',
              'Issue new general credits without drawing on the fund.',
            )
          : !general
            ? text('请添加通用积分，或改选普通发放。', 'Add general credits or choose Standard.')
            : text(
                '只用专款支付通用积分，其他奖励照常发放。',
                'Only general credits come from the fund. Other rewards are issued as usual.',
              )}
      </p>
    </div>
  );
}

export function QuotaField({
  value,
  change,
  pooled,
  claimed = 0,
}: {
  value: string;
  change: (next: string) => void;
  pooled: boolean;
  claimed?: number;
}) {
  const { t } = useTranslation();
  const text = useLabels();
  const below = pooled && value !== '' && Number(value) < claimed;
  return (
    <Field
      label={t('common.rewards.quota')}
      help={
        below
          ? undefined
          : pooled
            ? text(
                '使用专款时必填，每人限领一次。',
                'A funded code needs a fixed limit. One claim per account.',
              )
            : t('common.rewards.optionalLimit')
      }
      error={
        below
          ? text(
              '总人数不能低于已领取人数。',
              'The limit cannot be lower than the number already claimed.',
            )
          : undefined
      }
    >
      {(props) => (
        <input
          {...props}
          required={pooled}
          inputMode="numeric"
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </Field>
  );
}

export function FundOverview({
  plan,
  fund,
  locked = false,
  denied = false,
}: {
  plan: FundQuote;
  fund: RewardFund;
  locked?: boolean;
  denied?: boolean;
}) {
  const text = useLabels();
  const money = (amount: bigint) => (
    <Amount value={amount} unit={text('通用积分', 'general credits')} />
  );
  const count = plan.copies == null ? '' : formatCount(plan.copies).display;
  return (
    <section className="reward-fund" aria-label={text('专款明细', 'Funding details')}>
      <div className="reward-fund__head">
        <span>
          {text('可用专款', 'Available in fund')}{' '}
          {fund.available !== undefined
            ? money(fund.available)
            : fund.failed
              ? text('暂时无法读取', 'Unavailable')
              : '…'}
        </span>
        <div className="reward-fund__controls">
          <Button
            size="sm"
            variant="ghost"
            disabled={locked || fund.fetching}
            onClick={fund.refresh}
          >
            {fund.fetching ? text('刷新中…', 'Refreshing…') : text('刷新余额', 'Refresh balance')}
          </Button>
          <Link
            to="/credit-fund"
            target="_blank"
            rel="noopener"
            title={text(
              '在新标签页打开平台积分与专款',
              'Open platform credits and funding in a new tab',
            )}
          >
            {text('管理专款', 'Manage fund')} <span aria-hidden="true">↗</span>
          </Link>
        </div>
      </div>
      {plan.each !== undefined && (
        <dl className="reward-fund__facts">
          <div>
            <dt>{text('每份', 'Per person')}</dt>
            <dd>{money(plan.each)}</dd>
          </div>
          <div>
            <dt>
              {plan.updating
                ? text('调整后预留', 'New reserve')
                : text('预留总额', 'Total reserve')}
              {count && !plan.inactive && text(' · ' + count + ' 份', ' for ' + count)}
            </dt>
            <dd>
              {plan.total !== undefined
                ? money(plan.total)
                : plan.invalidQuota
                  ? text('请先填写可兑总人数', 'Set a redemption limit')
                  : text('预览后按名单计算', 'Based on the preview')}
            </dd>
          </div>
          {plan.updating && plan.delta !== undefined && plan.delta !== 0n && (
            <div>
              <dt>
                {plan.delta > 0n
                  ? text('需追加', 'Add to reserve')
                  : text('退回专款', 'Return to fund')}
              </dt>
              <dd>{money(plan.delta > 0n ? plan.delta : -plan.delta)}</dd>
            </div>
          )}
        </dl>
      )}
      {plan.expired ? (
        <p>
          {text(
            '已过期。延长有效期并启用时，才会为剩余名额预留专款。',
            'Expired. Reopen with a later end date to reserve funds for unclaimed slots.',
          )}
        </p>
      ) : plan.inactive ? (
        <p>
          {text('停用时不占专款。', 'Disabled codes hold no funds.')}
          {plan.expected !== undefined && (
            <>
              {text('启用时需预留', ' Enabling this code will reserve')} {money(plan.expected)}
              {text('。', '.')}
            </>
          )}
        </p>
      ) : (
        plan.ready && (
          <p>
            {plan.copies !== undefined && plan.code
              ? text(
                  '启用时就预留，停用或过期后退回未用部分。',
                  'Funds are reserved on activation. Disabling or expiry returns unused credits.',
                )
              : text(
                  '确认时按名单留足专款。跳过的份额退回，发放失败的保留至重试。',
                  'Confirm to reserve for this list. Skipped grants are refunded. Failed grants stay reserved for retry.',
                )}
          </p>
        )
      )}
      {denied && (
        <p role="alert" className="reward-fund__warning">
          {text(
            '提交时可用专款不足，本次未生效。请核对余额后重试。',
            'The fund was short at submission. Nothing changed. Check the balance and retry.',
          )}
        </p>
      )}
      {plan.missing > 0n && (
        <p role="alert" className="reward-fund__warning">
          {text('专款还差', 'Short by')} {money(plan.missing)}
          {text('。补足后刷新余额即可继续。', '. Top up, then refresh the balance.')}
        </p>
      )}
      {fund.failed && (
        <p>
          {text(
            '可重试读取余额。提交时仍会检查专款，不会自动改为普通发放。',
            'Retry the balance check. The server still checks the fund and never switches to Standard.',
          )}
        </p>
      )}
    </section>
  );
}
