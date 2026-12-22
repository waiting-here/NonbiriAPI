import { useState, useRef, useEffect } from 'react';
import { closeDeniedSession, expireCreditReports } from '@shared/rewards/adminSession';
import { rewardKeys } from '@shared/rewards/api';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { conflictOrUnknown } from '@shared/operations/api';
import { isForbidden, isUnauthorized, isMfaRequired } from '@shared/query/http';
import { useTranslation } from 'react-i18next';
import { useSiteTimeOffset } from '@shared/components/timeContextValue';
import { fixedOffsetZone } from '@shared/time';
import { atSite } from '../features/economyaudit/flow';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { Button, Note, Panel, PanelHead, PanelBody } from '@shared/components/ui';
import { formatAmount } from '@shared/components/Amount';
import { formatCount } from '@shared/utils/formatNumber';
import { useAdminSession } from '../data';
import { ActivityAccounts } from '../features/creditfund/ActivityAccounts';
import { useFundStatus } from '../features/creditfund/useFundStatus';
import { adminPageKeys } from '../features/operations/adminPages';
import { creditFundKey } from '../features/rewards/funding';
import { useEconomyText, assetLabel } from '../features/economyaudit/copy';
import { auditPath } from '../features/creditfund/receipt';
import { changeFund, type Change, type Status } from '../features/creditfund/api';
import {
  afterBatch,
  actionNames,
  movementName,
  rateText,
  type Action,
} from '../features/creditfund/plan';
import { ActionSheet, Balance } from '../features/creditfund/ActionSheet';
import '../features/creditfund/fund.css';

export function CreditFundPage() {
  const session = useAdminSession();
  if (session.isPending) return <LoadingState />;
  if (
    !session.data ||
    isUnauthorized(session.error) ||
    isForbidden(session.error) ||
    isMfaRequired(session.error)
  )
    return <ErrorState error={session.error} onRetry={() => void session.refetch()} />;
  return (
    <Accounts
      key={session.data.admin.username}
      account={session.data.admin.username}
      sessionIssue={session.error}
      retrySession={() => void session.refetch()}
    />
  );
}

function Accounts({
  account,
  sessionIssue,
  retrySession,
}: {
  account: string;
  sessionIssue: unknown;
  retrySession: () => void;
}) {
  const t = useEconomyText();
  const { t: copy } = useTranslation();
  const offset = useSiteTimeOffset() ?? 0;
  const time = (at: number) => atSite(at, offset) + ' ' + fixedOffsetZone(offset);
  const client = useQueryClient();
  const root = creditFundKey(account);
  const query = useFundStatus(account);
  const [editing, setEditing] = useState<{ action: Action; initial: Status; open: boolean }>();
  const change = useRetainedOperation(
    changeFund,
    () => {
      expireCreditReports(client, account);
      void client.invalidateQueries({
        queryKey: ['admin', 'operations', 'pools', account],
        refetchType: 'none',
      });
      void client.invalidateQueries({
        queryKey: adminPageKeys.thursday(account),
        refetchType: 'none',
      });
      void client.invalidateQueries({
        queryKey: rewardKeys.list(account),
        refetchType: 'none',
      });
      return client.invalidateQueries({ queryKey: root }, { throwOnError: true });
    },
    root,
  );
  const result = useRef<HTMLDivElement>(null);
  const announced = !!(change.isSuccess || change.outcome === 'unknown') && !editing?.open;
  useEffect(() => {
    if (!announced) return;
    // An all-funds return removes its trigger. Announce the result after
    // the sheet releases focus, regardless of whether that button survived.
    const frame = requestAnimationFrame(() => {
      const item = result.current;
      if (!item) return;
      (item.querySelector<HTMLElement>('a,button') ?? item).focus({ preventScroll: true });
      item.scrollIntoView?.({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [announced]);
  const s = query.data;
  if (!s)
    return query.isPending ? (
      <LoadingState />
    ) : (
      <ErrorState error={query.error} onRetry={() => void query.refetch()} />
    );
  const uncertain = change.outcome === 'unknown' ? change.variables : undefined;
  const locked = !!uncertain || change.isPending || !!query.error || !!sessionIssue;
  const start = (action: Action) => {
    change.reset();
    setEditing({ action, initial: s, open: true });
  };
  const save = (input: Change) => {
    if (!uncertain) setEditing((current) => current && { ...current, initial: s });
    change.mutate(input, {
      onSuccess: () => setEditing(undefined),
      onError: (error) => {
        if (closeDeniedSession(client, error)) return;
        if (!conflictOrUnknown(error)) void client.invalidateQueries({ queryKey: root });
      },
    });
  };
  const refresh = () => void query.refetch();
  const names = actionNames(t);
  const actionButton = (action: Action, primary = false) => (
    <Button
      variant={primary ? 'primary' : action === 'retire' ? 'danger-outline' : 'secondary'}
      disabled={locked}
      onClick={() => start(action)}
    >
      {names[action]}
    </Button>
  );
  const general = afterBatch(s);
  return (
    <div className="page credit-fund">
      <DraftLeaveGuard dirty={!!uncertain || change.isPending} />
      <PageHeader title={copy('admin.creditFund.title')} />
      {sessionIssue != null && <ErrorState error={sessionIssue} onRetry={retrySession} />}
      <div className="fund-toolbar">
        <div className="nb-inline">
          <span className="nb-muted nb-small">
            {t('更新于 ', 'Updated ')}
            <time dateTime={new Date(s.at * 1000).toISOString()}>{time(s.at)}</time>
          </span>
          <Button size="sm" disabled={query.isFetching} onClick={refresh}>
            {query.isFetching ? t('正在刷新…', 'Refreshing…') : t('刷新', 'Refresh')}
          </Button>
        </div>
        <Link to="/economy-audit">{t('查看积分审计', 'Credit audit')} →</Link>
      </div>
      {query.error && (
        <Note
          tone="warn"
          role="alert"
          action={
            <Button size="sm" onClick={refresh}>
              {t('重试', 'Retry')}
            </Button>
          }
        >
          {t(
            '没能更新余额，仍显示上次的结果。刷新成功后就能继续操作。',
            'These are the previous balances. Refresh to resume changes.',
          )}
        </Note>
      )}
      {announced && (
        <div className="fund-result" ref={result} tabIndex={-1}>
          {uncertain && editing && !editing.open && (
            <Note
              tone="warn"
              role="alert"
              action={
                <Button onClick={() => setEditing({ ...editing, open: true })}>
                  {t('查看原单', 'Review action')}
                </Button>
              }
            >
              {t(
                '上一次操作还没收到结果。离开本页前，请先核实原单。',
                'The last result is unknown. Check the original action before leaving this page.',
              )}
            </Note>
          )}
          {change.isSuccess && change.variables && (
            <Note
              tone="ok"
              role="status"
              action={
                change.variables.action !== 'settings' ? (
                  <Link
                    to={auditPath(change.variables)}
                    state={{
                      audit: { account, operation: change.data?.operation, at: change.data?.at },
                    }}
                  >
                    {change.data?.operation
                      ? copy('admin.creditFund.entry')
                      : t('查看同类流水', 'View related entries')}{' '}
                    →
                  </Link>
                ) : undefined
              }
            >
              {change.variables.action === 'settings'
                ? t('设置已保存。', 'Settings saved.')
                : t('已记账。', 'Recorded. ') +
                  movementName(change.variables, t) +
                  ' ' +
                  formatAmount(change.variables.amount_milli) +
                  ' ' +
                  assetLabel(change.variables.asset, t)}
              {query.error
                ? t(' 余额还没刷新，请重试刷新。', ' Refresh to see the latest balances.')
                : null}
            </Note>
          )}
        </div>
      )}
      <Panel className="fund-holdings">
        <PanelHead
          title={t('平台持有', 'Platform holdings')}
          actions={
            <>
              {actionButton('exchange', true)}
              {actionButton('issue')}
              {actionButton('retire')}
            </>
          }
        />
        <PanelBody>
          <div className="fund-assets">
            <div>
              <h3>{assetLabel('general', t)}</h3>
              <Balance value={general} />
              <p>
                {s.nextRetirement > 0n ? (
                  <>
                    {t('账面 ', 'Posted ')}
                    {formatAmount(s.general)} − {t('待销毁 ', 'pending retirement ')}
                    {formatAmount(s.nextRetirement)}
                  </>
                ) : (
                  t('公益实收按留存比例计入。', 'Includes retained API fees.')
                )}
              </p>
            </div>
            <div>
              <h3>{assetLabel('game', t)}</h3>
              <Balance value={s.game} />
              <p>{t('两种积分可以按 1∶1 互转。', 'You can convert either way at 1:1.')}</p>
            </div>
          </div>
          <div className="fund-loan-info">
            <span>
              {t(
                '赛博网贷确认借款时，平台付出游戏积分，收到通用积分。平台出现赤字也能照常放款。',
                'Each Cyber loan pays out game credits from the platform and collects general credits immediately. A platform deficit does not block lending.',
              )}
            </span>
            <Link to="/economy-audit?view=operations&channel=loan&kind=activity_loan">
              {t('借款流水', 'Loan entries')} →
            </Link>
          </div>
        </PanelBody>
      </Panel>
      <ActivityAccounts status={s} locked={locked} start={start} time={time} />
      <div className="fund-columns">
        <Panel>
          <PanelHead title={t('奖励专款', 'Award funds')} actions={actionButton('cap')} />
          <PanelBody>
            <div className="fund-lead">
              <span className="fund-key fund-key--available">
                {t('可用通用积分', 'Available general credits')}
              </span>
              <Balance value={s.available} />
            </div>
            <FundMeter status={s} />
            <dl className="fund-details">
              <div>
                <dt className="fund-key fund-key--reserved">{t('已预留', 'Reserved')}</dt>
                <dd>
                  {s.reserved > 0n ? (
                    <Link to="/rewards?reserved=1#reward-history">
                      {formatAmount(s.reserved)} · {t('查看预留明细', 'View reservations')} →
                    </Link>
                  ) : (
                    formatAmount(s.reserved)
                  )}
                </dd>
              </div>
              <div>
                <dt>{t('专款余额', 'Total in fund')}</dt>
                <dd>{formatAmount(s.fund)}</dd>
              </div>
              <div>
                <dt>{t('上限', 'Limit')}</dt>
                <dd>{formatAmount(s.cap)}</dd>
              </div>
            </dl>
            {s.nextReleaseAt != null && (
              <p className="fund-caption">
                {t('最近的兑换码到期时间 ', 'Next code expires ')}
                {time(s.nextReleaseAt)}
              </p>
            )}
            <div className="fund-options">
              {s.fund < s.cap && actionButton('deposit', true)}
              {s.available > 0n && actionButton('return')}
            </div>
            <p className="fund-caption">
              {s.cap === 0n
                ? t(
                    '要用专款，先设置上限，再从平台拨入通用积分。普通发放不受影响。',
                    'Set a limit, then allocate general credits. Standard awards are unchanged.',
                  )
                : s.fund === s.cap
                  ? t(
                      '专款已达上限。提高上限后可以继续拨款。',
                      'The fund is full. Raise the limit to allocate more.',
                    )
                  : t(
                      '派发和限量兑换码会先预留专款。停用或到期后，未用的部分可以退回平台。',
                      'Deliveries and limited codes reserve their full cost. Unused credits come back here and can be returned to the platform.',
                    )}
            </p>
            <Link to="/rewards">{t('去派发奖励或创建兑换码', 'Create a delivery or code')} →</Link>
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHead
            title={t('公益调用实收', 'Collected API fees')}
            actions={actionButton('rate')}
          />
          <PanelBody>
            <div className="fund-lead">
              <span>{t('正常调用费留存比例', 'Share kept by platform')}</span>
              <strong>{rateText(s.rate)}</strong>
            </div>
            <p className="fund-caption">
              {t(
                '每 5 分钟结算一次，销毁剩余调用费和全部罚金。只算实际收回的积分。',
                'Settles every five minutes. Remaining fees and paid penalties are retired. Unpaid debt is excluded.',
              )}
            </p>
            {s.pendingCount > 0 && (
              <section className="fund-batch">
                <h3>
                  {t('待处理 ', 'Pending ')}
                  {formatCount(s.pendingCount).display}
                  {t(' 笔', ' payments')}
                </h3>
                <dl className="fund-details">
                  <div>
                    <dt>{t('正常实收', 'Regular fees')}</dt>
                    <dd>{formatAmount(s.fees)}</dd>
                  </div>
                  <div>
                    <dt>{t('处罚实收', 'Penalties')}</dt>
                    <dd>{formatAmount(s.penalty)}</dd>
                  </div>
                  <div>
                    <dt>{t('预计留存', 'To keep')}</dt>
                    <dd>{formatAmount(s.fees + s.penalty - s.nextRetirement)}</dd>
                  </div>
                  <div>
                    <dt>{t('预计销毁', 'To retire')}</dt>
                    <dd>{formatAmount(s.nextRetirement)}</dd>
                  </div>
                </dl>
                <p className="fund-caption">
                  {t('首笔收款 ', 'First payment ')}
                  {time(s.since)}
                </p>
              </section>
            )}
            <dl className="fund-details">
              <div>
                <dt>{t('累计留存', 'Total kept')}</dt>
                <dd>{formatAmount(s.retained)}</dd>
              </div>
              <div>
                <dt>{t('累计销毁', 'Total retired')}</dt>
                <dd>{formatAmount(s.retired)}</dd>
              </div>
              <div>
                <dt>{t('其中处罚', 'Of which penalties')}</dt>
                <dd>{formatAmount(s.penalties)}</dd>
              </div>
            </dl>
            <p className="fund-caption">
              {s.settledAt
                ? t('上次结算 ', 'Last settlement ') + time(s.settledAt)
                : t('还没有结算记录。', 'No settlements yet.')}
            </p>
            <Link to="/economy-audit?view=operations&asset=general&channel=charity&kind=charity_retirement">
              {t('查看批量销毁记录', 'Batch retirements')} →
            </Link>
          </PanelBody>
        </Panel>
      </div>
      {editing && (
        <ActionSheet
          open={editing.open}
          action={editing.action}
          initial={editing.initial}
          status={uncertain || change.isPending ? editing.initial : s}
          busy={change.isPending}
          sessionIssue={sessionIssue}
          retrySession={retrySession}
          unavailable={!!query.error}
          refreshing={query.isFetching}
          refresh={refresh}
          error={change.error}
          uncertain={uncertain}
          onEdit={() => {
            if (change.isError) change.reset();
          }}
          onClose={() => setEditing(uncertain ? { ...editing, open: false } : undefined)}
          onSave={save}
        />
      )}
    </div>
  );
}

function FundMeter({ status: s }: { status: Status }) {
  if (!s.cap) return null;
  const width = (value: bigint) => Number((value * 10000n) / s.cap) / 100 + '%';
  return (
    <div className="fund-meter" aria-hidden="true">
      <span style={{ width: width(s.available) }} />
      <span style={{ width: width(s.reserved) }} />
    </div>
  );
}
