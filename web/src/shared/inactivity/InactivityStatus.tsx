import { hasOwn } from '../utils/hasOwn';
import { useCallback, useRef } from 'react';
import { isTemporaryReadError } from '@shared/query/http';
import { shouldRetry } from '@shared/query/client';
import { withWordBreaks } from '@shared/components/messageText';
import { Fold, StatusBadge } from '@shared/components/ui';
import { NumberGroups } from '@shared/components/ui/NumberEntry';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { credits, getStatus, type Policy, type Status } from './api';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { fixedOffsetZone } from '@shared/time';
import './inactivity.css';

function activityText(text: string) {
  return withWordBreaks(text, ['活跃', '衰减', '政策', '保护', '操作', '积分', '豁免', '管理员']);
}

export function PolicySummary({
  policy,
  zh,
  siteOffset,
}: {
  policy: Policy;
  zh: boolean;
  siteOffset?: number | null;
}) {
  return (
    <div className="inactivity-summary">
      {!policy.enabled && (
        <p>{zh ? activityText('低活跃政策未启用。') : 'The inactivity policy is disabled.'}</p>
      )}
      {policy.execution_time && (
        <p>
          {zh ? activityText('执行时刻（站点时区）') : 'Execution time (site timezone)'}:{' '}
          {policy.execution_time}
          {siteOffset != null ? ` · ${fixedOffsetZone(siteOffset)}` : ''}
        </p>
      )}
      {policy.decay.enabled && (
        <p>
          {zh
            ? activityText(
                `连续 ${policy.decay.inactive_days} 天未活跃后，每 ${policy.decay.interval_days} 天衰减一次。`,
              )
            : `After ${policy.decay.inactive_days} inactive ${policy.decay.inactive_days === 1 ? 'day' : 'days'}, decay runs ${policy.decay.interval_days === 1 ? 'daily' : `every ${policy.decay.interval_days} days`}.`}
        </p>
      )}
      {policy.decay.enabled &&
        (['general', 'game'] as const).map((asset) => {
          const rule = policy.decay.assets[asset];
          if (!rule) return null;
          const name =
            asset === 'general'
              ? zh
                ? '通用积分'
                : 'General credits'
              : zh
                ? '游戏积分'
                : 'Game credits';
          const amount =
            rule.mode === 'percent' ? (
              `${Number(rule.value) / 100}%`
            ) : (
              <NumberGroups value={credits(rule.value)} />
            );
          return (
            <p key={asset}>
              {activityText(name)}: {amount} · {zh ? activityText('保留余额') : 'Balance floor'}{' '}
              <NumberGroups value={credits(rule.floor)} />
            </p>
          );
        })}
      {policy.protection.enabled && (
        <p>
          {zh
            ? activityText(
                `连续 ${policy.protection.inactive_days} 天未活跃后，账号将被保护性永久封禁，可联系管理员解封。`,
              )
            : `After ${policy.protection.inactive_days} inactive ${policy.protection.inactive_days === 1 ? 'day' : 'days'}, the account receives a permanent protective ban. An administrator can restore access.`}
        </p>
      )}
    </div>
  );
}

export function InactivityStatus({ accountId }: { readonly accountId: string }) {
  const { t, i18n } = useTranslation();
  const zh = Boolean(i18n.resolvedLanguage?.startsWith('zh'));
  const heading = useRef<HTMLHeadingElement>(null);
  const retryRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      const target = heading.current;
      if (!target || button !== document.activeElement) return;
      target.focus({ preventScroll: true });
      // The replacement facts can change the page height after the ref detaches.
      queueMicrotask(() => {
        if (document.activeElement === target) {
          target.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        }
      });
    };
  }, []);
  const query = useQuery({
    queryKey: ['user', accountId, 'inactivity-status'],
    queryFn: ({ signal }) => getStatus(signal),
    staleTime: 60_000,
    retry: (count, error) => isTemporaryReadError(error) && shouldRetry(count, error),
  });
  const value = query.isSuccess ? query.data : null;
  const waiting = query.fetchStatus !== 'idle';
  // With no previous data a retry clears the query error while it is fetching.
  const showRetry =
    isTemporaryReadError(query.error) || (query.isPending && query.errorUpdateCount > 0);
  return (
    <section
      className="core-card account-activity"
      aria-label={zh ? '低活跃政策' : 'Inactivity policy'}
    >
      <div className="account-activity__heading">
        <h2 ref={heading} tabIndex={-1}>
          {zh ? activityText('账号活跃与保护') : 'Account activity and protection'}
        </h2>
        {value ? <ActivityBadge value={value} zh={zh} /> : null}
      </div>
      {value ? (
        <ActivityDetails value={value} zh={zh} />
      ) : (
        <>
          {waiting ? (
            <p role="status">
              {zh ? activityText('正在读取活跃政策…') : 'Loading inactivity policy…'}
            </p>
          ) : (
            <p role="alert">
              {zh
                ? activityText('暂时无法读取活跃政策。')
                : 'The inactivity policy could not be loaded.'}
            </p>
          )}
          {showRetry ? (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              aria-busy={waiting}
              aria-disabled={waiting}
              ref={retryRef}
              onClick={waiting ? undefined : () => void query.refetch({ cancelRefetch: false })}
            >
              {t('common.retry')}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

function ActivityBadge({ value, zh }: { value: Status; zh: boolean }) {
  const reasons: Record<string, string> = {
    administrator: zh ? '管理员豁免' : 'Administrator exemption',
    steward: zh ? '协管豁免' : 'Steward exemption',
    banned: zh ? '已封禁，停止衰减' : 'Banned; decay is stopped',
    disabled: zh ? '政策未启用' : 'Policy disabled',
  };
  const reason = value.exempt_reason;
  const enabled = value.configuration.enabled && !reason;
  const label = reason
    ? hasOwn(reasons, reason)
      ? reasons[reason]
      : reason
    : enabled
      ? zh
        ? '政策已启用'
        : 'Policy enabled'
      : reasons.disabled;
  return (
    <StatusBadge tone={enabled ? 'ok' : 'neutral'}>
      <span>{activityText(label)}</span>
    </StatusBadge>
  );
}

function ActivityDetails({ value, zh }: { value: Status; zh: boolean }) {
  const { t } = useTranslation();
  const formatDateTime = useDateTimeFormatter();
  const date = (at: number | null) => (at === null ? '—' : formatDateTime(at, zh ? 'zh' : 'en'));
  return (
    <>
      <dl className="nb-facts nb-facts--inline">
        <div>
          <dt>{zh ? activityText('最近主动活跃') : 'Last active action'}</dt>
          <dd>{date(value.activity.last_active_at)}</dd>
        </div>
        <div>
          <dt>{zh ? activityText('预计下次衰减') : 'Next projected decay'}</dt>
          <dd>{date(value.decay_at)}</dd>
        </div>
        <div>
          <dt>{zh ? activityText('预计保护封禁') : 'Projected protective ban'}</dt>
          <dd>{date(value.protection_at)}</dd>
        </div>
      </dl>
      <Fold plain title={activityText(t('common.inactivity.activityRules'))}>
        <PolicySummary
          policy={value.configuration}
          zh={zh}
          siteOffset={value.configuration.site_timezone_offset_minutes}
        />
        <dl className="nb-facts nb-facts--inline">
          <div>
            <dt>{zh ? activityText('观察开始') : 'Observation started'}</dt>
            <dd>{date(value.activity.observation_started_at)}</dd>
          </div>
        </dl>
        <p>
          {zh
            ? activityText(
                '本人成功登录、成功 API 调用、签到或领取福利，以及有效游戏和活动操作可刷新活跃时间。页面轮询和被动捐赠回馈不计入活跃。',
              )
            : 'Successful sign-ins, successful API calls, check-ins, welfare claims, and accepted game or activity actions refresh activity. Page polling and passive donation rewards do not.'}
        </p>
        <p>
          {zh
            ? activityText(
                '衰减仅影响正的可用通用和游戏积分，不扣冻结积分或活动币。新启用或收紧政策至少提供 7 天宽限；恢复活跃会停止后续衰减。捐赠者不因此豁免。',
              )
            : 'Decay affects only positive available general and game credits, excluding frozen funds and activity currencies. Enabling or tightening a policy grants at least seven days of grace. Becoming active stops subsequent decay. Donors are not exempt.'}
        </p>
      </Fold>
    </>
  );
}
