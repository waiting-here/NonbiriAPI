import type { ReactNode } from 'react';
import { Amount } from '@shared/components/Amount';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import type { Action, Profile } from '../api';
import { useWhaleText } from '../copy';
import { feedPriceMilli } from '../game/catalog';
import { FoodPayment } from './FoodPayment';

export interface PendingChoice {
  command: Action;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  revision: string;
  profileRevision: number;
  unitPrice?: number;
  error?: string;
  conflict?: boolean;
}

// Use the same profile that was visible at submission when checking a lost reply.
export function ChoiceDetails({ choice, profile }: { choice: PendingChoice; profile: Profile }) {
  const { command } = choice;
  const t = useWhaleText();
  if (command.type === 'buy_feed')
    return (
      <FoodPayment
        wallet={profile.snapshot.wallet}
        unitPrice={feedPriceMilli(profile.settings.values, command.feedId)}
        quantity={command.quantity ?? 1}
      />
    );
  if (command.type === 'spin_conch_gacha')
    return (
      <>
        {t('本次花费 ', 'Cost ')}
        {profile.settings.values.conch_cost_shards}
        {t(' 海螺碎片', ' conch shards')}
      </>
    );
  return <>{choice.description}</>;
}

interface Props {
  choice: PendingChoice;
  profile: Profile;
  busy: boolean;
  refreshing: boolean;
  refreshFailed: boolean;
  onRefresh: () => void;
  onReview: (action: Action) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ActionConfirmation({
  choice,
  profile,
  busy,
  refreshing,
  refreshFailed,
  onRefresh,
  onReview,
  onCancel,
  onConfirm,
}: Props) {
  const t = useWhaleText();
  const { command } = choice;
  const rulesChanged = choice.revision !== profile.settings_revision;
  const progressChanged = choice.profileRevision !== profile.snapshot.revision;
  let label = choice.confirmLabel;
  let action = onConfirm;
  let disabled = false;
  let notice: ReactNode = choice.error;
  if (choice.conflict && refreshing) {
    label = t('刷新中…', 'Refreshing…');
    disabled = true;
    notice = null;
  } else if (choice.conflict && refreshFailed) {
    label = t('刷新进度', 'Refresh progress');
    action = onRefresh;
    notice = t(
      '上次操作未完成。现在显示的是旧进度，请先刷新。',
      'The action did not go through. Refresh to check the latest progress.',
    );
  } else if (rulesChanged || progressChanged) {
    // Other actions may take effect immediately after the contents of a
    // bowl, room or wardrobe change. Never dispatch them on review.
    const reviewable = command.type === 'buy_feed' || command.type === 'spin_conch_gacha';
    disabled = !reviewable;
    if (reviewable) {
      label = t('重新核对', 'Review changes');
      action = () => onReview(command);
    }
    const oldPrice = choice.unitPrice;
    notice = (
      <>
        {rulesChanged
          ? t('小筑规则已更新。', 'Haven rules changed. ')
          : t('小筑进度已更新。', 'Haven progress changed. ')}
        {command.type === 'buy_feed' && (
          <>
            {t('当前库存 ', 'Stock on hand ')}
            {profile.snapshot.inventory[command.feedId] ?? 0}
            {t(' 份。', '. ')}
            {oldPrice !== undefined &&
              oldPrice !== feedPriceMilli(profile.settings.values, command.feedId) && (
                <>
                  {t('原合计 ', 'Previous total ')}
                  <Amount
                    className="wh-confirm-amount"
                    value={BigInt(oldPrice) * BigInt(command.quantity ?? 1)}
                    unit={t('积分', 'credits')}
                  />
                  {t('。', '. ')}
                </>
              )}
          </>
        )}
        {reviewable
          ? t('请先核对，确认后再提交。', 'Review the changes before confirming the cost.')
          : t('请取消后重新选择。', 'Cancel and choose again.')}
      </>
    );
  }
  return (
    <ConfirmDialog
      open
      title={choice.title}
      description={<ChoiceDetails choice={choice} profile={profile} />}
      busy={busy}
      confirmDisabled={disabled}
      confirmLabel={label}
      onCancel={onCancel}
      onConfirm={action}
    >
      {!busy && notice && <p role="alert">{notice}</p>}
    </ConfirmDialog>
  );
}
