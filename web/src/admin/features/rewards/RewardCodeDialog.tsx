import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ErrorState } from '@shared/components/States';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { formatCount } from '@shared/utils/formatNumber';
import { insufficient, quoteFund, type RewardFund } from './funding';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { adminCreditRequest } from '@shared/rewards/adminSession';
import { campaignByID, rewardKeys, type Campaign } from '@shared/rewards/api';
import { rewardLabels } from '@shared/rewards/copy';
import { Button, Note, Field, StatusBadge } from '@shared/components/ui';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { TimeInput } from '@shared/components/TimeInput';
import { createTimeDraft, timeDraftValue } from '@shared/time';
import { validRewardWindow } from '@shared/rewards/form';
import { FundOverview, QuotaField } from './RewardFunding';

export type CodeTask = { code: Campaign; mode: 'toggle' | 'edit' };

export function RewardCodeDialog({
  account,
  task,
  visible,
  asOf,
  fund,
  error,
  offline,
  saving,
  setCode,
  save,
}: {
  account: string;
  task: CodeTask;
  visible?: Campaign;
  asOf: number;
  fund: RewardFund;
  error: unknown;
  offline: ReactNode;
  saving: boolean;
  setCode: (value?: Campaign) => void;
  save: (code: Campaign, mode: CodeTask['mode']) => void;
}) {
  const { t, i18n } = useTranslation();
  const text = (zh: string, en: string) => (i18n.language.startsWith('en') ? en : zh);
  const client = useQueryClient();
  const { code, mode } = task;
  const codeID = code.id;
  // An entry may leave the reserved filter or move to another page while
  // its editor is open. Never silently change the target to a different row.
  const detail = useQuery({
    queryKey: [...rewardKeys.list(account), 'campaign', codeID],
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    queryFn: ({ signal }) => adminCreditRequest(client, () => campaignByID(codeID, signal)),
  });
  const direct = detail.data?.items.find((c) => c.id === codeID);
  const latest =
    direct && visible
      ? visible.revision > direct.revision ||
        (visible.revision === direct.revision && visible.claimed > direct.claimed)
        ? visible
        : direct
      : (direct ?? visible);
  const codeBlocker =
    offline ||
    (detail.error ? (
      <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
    ) : detail.isSuccess && !direct ? (
      <Note
        tone="warn"
        action={<Button onClick={() => void detail.refetch()}>{t('common.retry')}</Button>}
      >
        {text(
          '暂时查不到这张兑换码。已保留你的改动。',
          'This code could not be found. Your edits have been kept.',
        )}
      </Note>
    ) : null);

  const at = Math.max(detail.data?.at ?? 0, asOf);
  const close = () => setCode();
  if (mode === 'edit')
    return (
      <LimitEditor
        campaign={code}
        latest={latest}
        fund={fund}
        at={at}
        blocker={codeBlocker}
        checking={detail.isFetching}
        review={setCode}
        error={error}
        busy={saving}
        close={close}
        save={(next) => save(next, mode)}
      />
    );
  const changed = latest && code.revision !== latest.revision;
  const toggled = { ...code, enabled: !code.enabled };
  const togglePlan = quoteFund(toggled, fund, latest ?? code);
  return (
    <ConfirmDialog
      open
      danger={code.enabled}
      busy={saving}
      title={t(rewardLabels[code.enabled ? 'disable' : 'enable'])}
      confirmLabel={t(rewardLabels[code.enabled ? 'disable' : 'enable'])}
      confirmDisabled={!!codeBlocker || detail.isFetching || !!changed || togglePlan?.blocked}
      description={
        code.enabled
          ? t('common.rewards.disableExplanation', { title: code.title })
          : text(
              '启用「' + code.title + '」后，仅在有效期内接受兑换。',
              'Once enabled, “' + code.title + '” accepts claims only within its scheduled dates.',
            )
      }
      onCancel={close}
      onConfirm={() => save(toggled, mode)}
    >
      {codeBlocker}
      {changed && latest ? (
        <Note
          tone="warn"
          action={
            latest.enabled === code.enabled && (
              <Button disabled={!!codeBlocker || detail.isFetching} onClick={() => setCode(latest)}>
                {text('核对新设置', 'Review updated code')}
              </Button>
            )
          }
        >
          {latest.enabled !== code.enabled
            ? latest.enabled
              ? text(
                  '这张兑换码已经启用，无需再次提交。',
                  'Already enabled. No further action is needed.',
                )
              : text(
                  '这张兑换码已经停用，无需再次提交。',
                  'Already disabled. No further action is needed.',
                )
            : text(
                '兑换码已在别处更新。请核对新设置。',
                'This code changed elsewhere. Review its latest settings.',
              )}
          <p>
            {latest.title} · <CodeStatus code={latest} at={at} />
          </p>
        </Note>
      ) : (
        <>
          {togglePlan && (
            <FundOverview
              plan={togglePlan}
              fund={fund}
              locked={saving || !!offline}
              denied={insufficient(error)}
            />
          )}
          {error && !(togglePlan && insufficient(error)) ? <ErrorState error={error} /> : null}
        </>
      )}
    </ConfirmDialog>
  );
}
export function CodeStatus({ code, at }: { code: Campaign; at: number }) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  let reason: string | undefined;
  if (!code.enabled) reason = t('common.rewards.disabled');
  else if (code.ends_at != null && code.ends_at <= at) reason = english ? 'Expired' : '已过期';
  else if (code.quota != null && code.claimed >= code.quota)
    reason = english ? 'All claimed' : '名额已满';
  else if (code.starts_at != null && code.starts_at > at) reason = english ? 'Scheduled' : '未开始';
  return (
    <StatusBadge tone={reason ? 'neutral' : 'ok'}>
      {reason ?? t('common.rewards.enabled')}
    </StatusBadge>
  );
}
function LimitEditor({
  campaign,
  fund,
  latest,
  blocker,
  checking,
  at,
  review,
  error,
  busy,
  close,
  save,
}: {
  campaign: Campaign;
  fund: RewardFund;
  latest?: Campaign;
  blocker: ReactNode;
  checking: boolean;
  at: number;
  review: (c: Campaign) => void;
  error: unknown;
  busy: boolean;
  close: () => void;
  save: (c: Campaign) => void;
}) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  const time = useDateTimeFormatter();
  const stale = latest && latest.revision !== campaign.revision;
  const currentClaimed = latest?.claimed ?? campaign.claimed;
  const [title, setTitle] = useState(campaign.title);
  const [quota, setQuota] = useState(campaign.quota == null ? '' : String(campaign.quota));
  const [start, setStart] = useState(() => createTimeDraft(campaign.starts_at ?? null, 'second'));
  const [end, setEnd] = useState(() => createTimeDraft(campaign.ends_at ?? null, 'second'));
  const next = {
    ...campaign,
    title,
    quota: quota === '' ? undefined : Number(quota),
    starts_at: timeDraftValue(start) ?? undefined,
    ends_at: timeDraftValue(end) ?? undefined,
  };
  const plan = quoteFund(next, fund, latest ?? campaign);
  return (
    <ConfirmDialog
      open
      title={t('common.rewards.editLimits')}
      description={t('common.rewards.frozenBundle')}
      confirmLabel={t('common.rewards.save')}
      onCancel={close}
      busy={busy}
      confirmDisabled={
        !!blocker ||
        checking ||
        Boolean(stale) ||
        !validRewardWindow(quota, start, end) ||
        !title.trim() ||
        (plan && (!plan.ready || plan.blocked))
      }
      onConfirm={() => save(next)}
    >
      {blocker}
      {!!error && !stale && !(plan && insufficient(error)) && <ErrorState error={error} />}
      {!blocker && stale && latest && (
        <Note
          tone="warn"
          action={
            <Button
              disabled={busy || checking}
              onClick={() => {
                if (title === campaign.title) setTitle(latest.title);
                if (quota === (campaign.quota?.toString() ?? ''))
                  setQuota(latest.quota?.toString() ?? '');
                if (timeDraftValue(start) === (campaign.starts_at ?? null))
                  setStart(createTimeDraft(latest.starts_at ?? null, 'second'));
                if (timeDraftValue(end) === (campaign.ends_at ?? null))
                  setEnd(createTimeDraft(latest.ends_at ?? null, 'second'));
                review(latest);
              }}
            >
              {english ? 'Keep edits and review' : '保留改动并核对'}
            </Button>
          }
        >
          {english
            ? 'This code changed. Review the latest settings before saving.'
            : '兑换码设置已更新。核对最新设置后再保存。'}
          <p>
            {latest.title} · {t(rewardLabels[latest.enabled ? 'enabled' : 'disabled'])} ·{' '}
            {latest.quota ?? t('common.rewards.unlimited')} ·{' '}
            {latest.starts_at != null ? time(latest.starts_at) : t('common.rewards.unlimited')} —{' '}
            {latest.ends_at != null ? time(latest.ends_at) : t('common.rewards.unlimited')}
          </p>
        </Note>
      )}
      <p>
        {campaign.code} · <CodeStatus code={latest ?? campaign} at={at} /> ·{' '}
        {english && currentClaimed === 1
          ? '1 recipient'
          : t('common.rewards.claimedCount', { amount: formatCount(currentClaimed).display })}
      </p>
      {!plan?.invalidQuota &&
        quota !== '' &&
        Number(quota) <= currentClaimed &&
        Number(quota) > 0 && (
          <Note tone="warn">
            {english
              ? 'The quota has already been reached. No one else can redeem this code.'
              : '新上限不超过已领取人数，保存后不会再有新名额。'}
          </Note>
        )}
      {!validRewardWindow(quota, start, end) && (
        <Note tone="warn">{t('common.rewards.invalidWindow')}</Note>
      )}
      <fieldset className="nb-fieldset reward-form" disabled={busy}>
        <div className="reward-limit-fields">
          <Field label={t('common.rewards.title')}>
            {(p) => (
              <input
                {...p}
                required
                maxLength={80}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            )}
          </Field>
          <QuotaField value={quota} change={setQuota} pooled={!!plan} claimed={currentClaimed} />
        </div>
        <TimeContextNotice station="admin" />
        <div className="reward-limit-fields">
          <TimeInput
            showZoneHint={false}
            label={t('common.rewards.starts')}
            station="admin"
            draft={start}
            onChange={setStart}
          />
          <TimeInput
            label={t('common.rewards.ends')}
            showZoneHint={false}
            station="admin"
            draft={end}
            onChange={setEnd}
          />
        </div>
      </fieldset>
      {plan && !stale && (
        <FundOverview fund={fund} plan={plan} locked={busy} denied={insufficient(error)} />
      )}
    </ConfirmDialog>
  );
}
