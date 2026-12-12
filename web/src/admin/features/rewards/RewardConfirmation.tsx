import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ErrorState } from '@shared/components/States';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { formatCount } from '@shared/utils/formatNumber';
import { insufficient, quoteFund, type RewardFund } from './funding';
import { Note } from '@shared/components/ui';
import { Amount } from '@shared/components/Amount';
import { isApiError } from '@shared/query/http';
import { scaledAmount } from '@shared/inactivity/amounts';
import { rewardLabels, conditionSummary } from '@shared/rewards/copy';
import { RewardSummary } from '@shared/rewards/RewardSummary';
import type { Input, Preview, Asset } from '@shared/rewards/api';
import { FundOverview } from './RewardFunding';

export type PendingReward = { input: Input; preview: Preview; previous?: Preview };

export function RewardConfirmation({
  pending,
  open,
  fund,
  assets,
  offline,
  saving,
  error,
  create,
  close,
  confirm,
}: {
  pending: PendingReward;
  open: boolean;
  fund: RewardFund;
  assets: Asset[];
  offline: ReactNode;
  saving: boolean;
  error: unknown;
  create: { error: Error | null; outcome: string };
  close: () => void;
  confirm: (needsPreview: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  const text = (zh: string, en: string) => (english ? en : zh);
  const time = useDateTimeFormatter();
  const unknown = create.outcome === 'unknown';
  const matched = formatCount(pending.preview.matched).display;
  const banned = formatCount(pending.preview.banned).display;
  const previewPlan = quoteFund(pending.input, fund, undefined, pending.preview);
  const needsPreview =
    !unknown &&
    !!previewPlan &&
    (previewPlan.stale || (isApiError(create.error) && create.error.code === 'refresh_required'));
  // A retry checks the original key. Its reserve may have already reduced the available balance.
  const fundingBlocked = !unknown && !needsPreview && previewPlan?.blocked;

  return (
    <ConfirmDialog
      open={open}
      title={t('common.rewards.confirmTitle')}
      description={
        pending.input.kind === 'broadcast'
          ? previewPlan
            ? text(
                '当前符合条件 ' +
                  matched +
                  ' 人，其中封禁账号 ' +
                  banned +
                  ' 人。名单有变时需重新预览。',
                matched +
                  (pending.preview.matched === 1
                    ? ' eligible account, including '
                    : ' eligible accounts, including ') +
                  banned +
                  ' banned. If the list changes, preview again.',
              )
            : t('common.rewards.confirmBroadcast', { amount: matched, banned })
          : t('common.rewards.confirmCode')
      }
      confirmLabel={
        unknown
          ? text('核实创建结果', 'Check original request')
          : needsPreview
            ? text('重新预览', 'Preview again')
            : t(rewardLabels[pending.input.kind === 'broadcast' ? 'send' : 'createCode'])
      }
      busy={saving}
      confirmDisabled={!!offline || fundingBlocked}
      onCancel={close}
      onConfirm={() => {
        if (!saving && !offline && !fundingBlocked) confirm(needsPreview);
      }}
    >
      {offline}
      <h3>{pending.input.title}</h3>
      {needsPreview ? (
        <Note tone="warn">
          {previewPlan?.stale
            ? text(
                '预留金额或名单未能核实，请重新预览。',
                'Preview again to verify the reserve and recipients.',
              )
            : text(
                '发放名单或设置有变，尚未发放。请重新预览并确认。',
                'Recipients or settings changed. Nothing was sent. Preview and confirm again.',
              )}
        </Note>
      ) : (
        pending.previous && (
          <Note>
            {pending.input.kind === 'broadcast' &&
              text(
                '上次预览 ' + formatCount(pending.previous.matched).display + ' 人。',
                'Previous preview counted ' +
                  formatCount(pending.previous.matched).display +
                  ' accounts. ',
              )}
            {pending.input.kind === 'broadcast' &&
              pending.preview.matched === pending.previous.matched &&
              text(
                '人数没变，名单可能不同。',
                'The count is the same, but recipients may differ. ',
              )}
            {text('请核对新的预览后再确认。', 'Review the new preview before confirming.')}
          </Note>
        )
      )}
      {!!error && <ErrorState error={error} />}
      <p className="reward-summary-text">
        {t('common.rewards.conditions')} ·{' '}
        {conditionSummary(pending.input.conditions, assets, english, t, time)}
      </p>
      {previewPlan && !needsPreview && !unknown && (
        <FundOverview
          fund={fund}
          plan={previewPlan}
          locked={saving || !!offline}
          denied={insufficient(create.error)}
        />
      )}
      {pending.input.kind === 'code' && (
        <dl className="nb-facts nb-facts--inline">
          <div>
            <dt>{t('common.rewards.codeText')}</dt>
            <dd>{pending.input.code || text('自动生成', 'Generated on creation')}</dd>
          </div>
          <div>
            <dt>{t('common.rewards.quota')}</dt>
            <dd>
              {pending.input.quota != null
                ? formatCount(pending.input.quota).display
                : t('common.rewards.unlimited')}
            </dd>
          </div>
          <div>
            <dt>{t('common.rewards.starts')}</dt>
            <dd>
              {pending.input.starts_at != null
                ? time(pending.input.starts_at)
                : t('common.rewards.unlimited')}
            </dd>
          </div>
          <div>
            <dt>{t('common.rewards.ends')}</dt>
            <dd>
              {pending.input.ends_at != null
                ? time(pending.input.ends_at)
                : t('common.rewards.unlimited')}
            </dd>
          </div>
        </dl>
      )}
      {pending.input.kind === 'code' && !pending.input.enabled && (
        <Note>{text('创建后仍为停用状态。', 'This code will be disabled on creation.')}</Note>
      )}
      <strong>
        {text('每人可得', 'Per person')}
        {pending.input.rewards.some((item) => item.asset === 'general') &&
          (previewPlan
            ? text(' · 专款只付通用积分', ' · The fund covers general credits only')
            : text(' · 普通发放', ' · Standard issue'))}
      </strong>
      <RewardSummary items={pending.input.rewards} assets={assets} />
      {pending.input.kind === 'broadcast' &&
        pending.input.rewards
          .filter((item) => (!previewPlan && item.asset === 'general') || item.asset === 'game')
          .map((item) => {
            const milli = scaledAmount(item.quantity, 3);
            return (
              milli !== null && (
                <p className="reward-budget" key={item.asset}>
                  {text('按当前人数估算', 'Estimated total')}{' '}
                  <Amount
                    value={BigInt(milli) * BigInt(pending.preview.matched)}
                    unit={
                      item.asset === 'game'
                        ? text('游戏积分', 'game credits')
                        : text('通用积分', 'general credits')
                    }
                  />
                </p>
              )
            );
          })}
      {unknown ? (
        <Note tone="warn">
          {previewPlan?.total != null && (
            <p className="reward-budget">
              {text('申请预留', 'Requested reserve')}{' '}
              <Amount value={previewPlan.total} unit={text('通用积分', 'general credits')} />
              {text('。', '. ')}
            </p>
          )}
          {text(
            '还没收到创建结果。核实时会用原单号查询，不会重复发奖。',
            'No confirmation yet. Checking the original request will not send a second reward.',
          )}
        </Note>
      ) : (
        create.error &&
        !needsPreview &&
        !(previewPlan && insufficient(create.error)) && <ErrorState error={create.error} />
      )}
      {create.outcome === 'conflict' && !needsPreview && pending.input.kind === 'code' && (
        <p>
          {text(
            '请检查兑换码是否已用过，或留空自动生成新码。',
            'Check whether this code already exists, or leave it blank to generate one.',
          )}
        </p>
      )}
    </ConfirmDialog>
  );
}
