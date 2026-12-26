import { useMemo, useState } from 'react';
import { Button, Segmented } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import type { Channel, Metrics } from './api';
import { Figure } from './AuditParts';
import { channelLabel, useEconomyText } from './copy';
import { pairCredits, firstTerm, secondTerm, net, magnitude, type Basis } from './flow';

type Credit = 'general' | 'game';
const credits = ['general', 'game'] as const;

interface Props {
  general: readonly Channel[];
  game: readonly Channel[];
  basis: Basis;
  asset: Credit;
  disabled: boolean;
  change: (basis: Basis) => void;
  select: (asset: Credit, channel: string) => void;
}
export function CreditComparison({ general, game, basis, asset, disabled, change, select }: Props) {
  const t = useEconomyText();
  const [sort, setSort] = useState<Credit>(asset);
  const pairs = useMemo(() => pairCredits(general, game), [general, game]);
  // Order by one currency. Never convert or total the two amounts implicitly.
  const score = (m?: Metrics) => {
    if (!m) return -2n;
    const value = net(m, basis);
    return value === null ? -1n : magnitude(value);
  };
  const rows = [...pairs].sort((a, b) => {
    const diff = score(b[sort]) - score(a[sort]);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });
  const names = { general: t('通用积分', 'General credits'), game: t('游戏积分', 'Game credits') };
  const first =
    basis === 'circulation'
      ? t('净发行', 'Net issued')
      : basis === 'wallet'
        ? t('入账', 'In')
        : t('发行', 'Issued');
  const second =
    basis === 'circulation'
      ? t('平台净入账', 'Net to platform')
      : basis === 'wallet'
        ? t('支出', 'Out')
        : t('回收', 'Retired');
  return (
    <section className="credit-comparison">
      <div className="audit-row">
        <h3>{t('按业务对照两种积分', 'Compare credits by business')}</h3>
        <Segmented
          label={t('统计对象', 'Measure')}
          value={basis}
          onChange={change}
          options={[
            { value: 'circulation', label: t('流通', 'Circulation') },
            { value: 'wallet', label: t('钱包', 'Wallets') },
            { value: 'supply', label: t('发行', 'Supply') },
          ]}
        />
      </div>
      <p className="audit-explainer">
        {t(
          '点列名按变动幅度排序，点金额查看收支和明细。横线表示没有流水。同一笔可能涉及两种积分，笔数不能相加。',
          'Select a column to sort by absolute change, or an amount for details. A dash means no entries. One operation can involve both currencies, so the counts may overlap.',
        )}
      </p>
      {rows.length === 0 ? (
        <p>{t('本期两种积分都没有流水。', 'Neither currency has entries in this period.')}</p>
      ) : (
        <table className="audit-pair">
          <thead>
            <tr>
              <th scope="col">{t('业务', 'Business')}</th>
              {credits.map((c) => (
                <th scope="col" key={c} aria-sort={sort === c ? 'descending' : 'none'}>
                  <button type="button" onClick={() => setSort(c)}>
                    {names[c]}
                    <span aria-hidden="true">{sort === c ? ' ↓' : ' ↕'}</span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const channel = channelLabel(row.channel, t);
              return (
                <tr key={row.channel}>
                  <th scope="row">{channel}</th>
                  {credits.map((c) => {
                    const m = row[c];
                    const v = m ? net(m, basis) : null;
                    return (
                      <td key={c}>
                        {!m ? (
                          <span className="audit-pair-none">
                            <span className="audit-pair-heading" aria-hidden="true">
                              {names[c]}
                            </span>
                            <span aria-hidden="true">—</span>
                            <span className="sr-only">{t('没有流水', 'No entries')}</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="audit-pair-entry"
                            disabled={disabled}
                            onClick={() => select(c, row.channel)}
                          >
                            <span className="sr-only">
                              {channel} · {names[c]}{' '}
                            </span>
                            <span className="audit-pair-heading" aria-hidden="true">
                              {names[c]}
                            </span>
                            <strong>
                              <Figure value={v} signed showUnit={false} asset={c} />{' '}
                              <span aria-hidden="true">›</span>
                            </strong>
                            <span className="audit-pair-terms">
                              <span>
                                {first}{' '}
                                <Figure asset={c} showUnit={false} value={firstTerm(m, basis)} />
                              </span>
                              <span>
                                {second}{' '}
                                <Figure asset={c} showUnit={false} value={secondTerm(m, basis)} />
                              </span>
                            </span>
                            <span className="audit-pair-count">
                              {formatCount(m.operations).display} {t('笔', 'entries')}
                            </span>
                          </button>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <Button size="sm" variant="link" onClick={() => select(asset, '')} disabled={disabled}>
        <span>{t('查看全部操作', 'All operations')}</span>
        <span>· {names[asset]} →</span>
      </Button>
    </section>
  );
}
