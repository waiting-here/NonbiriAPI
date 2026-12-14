import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { Button, Panel, PanelHead, PanelBody } from '@shared/components/ui';
import { useEconomyText } from '../economyaudit/copy';
import type { Status, PoolKey } from './api';
import { Balance } from './ActionSheet';
import { actionNames, type Action } from './plan';

const pools = ['welfare', 'thursday'] as const;

export function ActivityAccounts({
  status,
  locked,
  start,
  time,
}: {
  status: Status;
  locked: boolean;
  start: (action: Action) => void;
  time: (at: number) => string;
}) {
  const t = useEconomyText();
  const names = actionNames(t);
  const location = useLocation();
  useEffect(() => {
    if (!pools.some((key) => location.hash === '#' + key)) return;
    const target = document.getElementById(location.hash.slice(1));
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center' });
  }, [location.hash, location.key]);
  function account(key: PoolKey) {
    const p = status[key];
    const welfare = key === 'welfare';
    const name = welfare ? t('低保池', 'Welfare pool') : t('疯狂星期四池', 'Thursday pool');
    const detail = !p
      ? welfare
        ? t('没能读取低保池，请刷新余额。', 'Refresh the balances to check this pool.')
        : t('请检查周四排期和结算状态。', 'Check Thursday scheduling and settlement.')
      : welfare
        ? t(
            '每发 1 游戏积分，池里扣 1 通用积分。',
            'Each game credit paid out costs the pool one general credit.',
          )
        : !p.canOut
          ? t('活动开放中，只能转入', 'Event open · deposits only') +
            (p.closesAt ? ' · ' + t('结束于 ', 'Closes ') + time(p.closesAt) : '')
          : p.opensAt
            ? t('开放后只能转入。开放时间 ', 'Deposits only once open. Opens ') + time(p.opensAt)
            : t('下一期还没排期，可以提前拨款。', 'Fund the next event before it is scheduled.');
    return (
      <div key={key} id={key} tabIndex={-1} className="fund-pool" role="group" aria-label={name}>
        <div className="fund-pool-heading">
          <h3>{name}</h3>
          <Link to={welfare ? '/activities#activity-settings' : '/activities#thursday'}>
            {welfare ? t('低保设置', 'Welfare settings') : t('周四排期', 'Schedule')} →
          </Link>
        </div>
        {p ? <Balance value={p.balance} /> : <strong>{t('暂不可用', 'Unavailable')}</strong>}
        <p>{detail}</p>
        {p && (
          <div className="fund-pool-actions">
            <Button
              variant="primary"
              disabled={locked || !p.canIn}
              onClick={() => start(welfare ? 'toWelfare' : 'toThursday')}
            >
              {welfare ? names.toWelfare : names.toThursday}
            </Button>
            <Button
              aria-label={welfare ? names.fromWelfare : names.fromThursday}
              variant="secondary"
              disabled={locked || !p.canOut || p.balance === 0n}
              onClick={() => start(welfare ? 'fromWelfare' : 'fromThursday')}
            >
              {t('转回平台', 'Return to platform')}
            </Button>
          </div>
        )}
      </div>
    );
  }
  return (
    <Panel>
      <PanelHead
        title={t('活动奖池 · 通用积分', 'Activity pools · General credits')}
        actions={
          <Link
            className="fund-source"
            to="/economy-audit?view=operations&asset=general&channel=treasury&kind=pool_transfer"
          >
            {t('划转记录', 'Transfers')} →
          </Link>
        }
      />
      <PanelBody>
        <div className="fund-assets fund-pools">{pools.map(account)}</div>
        <p className="fund-caption fund-pools-help">
          {t(
            '两池分开记账，只与平台互转，积分总量不变。',
            'Each pool can transfer credits only to or from the platform. Total supply stays the same.',
          )}
        </p>
      </PanelBody>
    </Panel>
  );
}
