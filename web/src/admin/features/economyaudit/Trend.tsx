import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, DataTable, Fold, Segmented } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import type { Series, Channel } from './api';
import { Figure } from './AuditParts';
import { useEconomyText } from './copy';
import { Drivers, type Focus } from './Drivers';
import { EconomyTrendChart, type Mode } from './EconomyTrendChart';
import { atSite, net, hasTimeCoverage } from './flow';

interface TrendProps {
  series: Series;
  rows?: readonly Channel[] | null;
  previous: readonly Channel[] | null;
  busy: boolean;
  open: (focus: Focus) => void;
  inspect: (from: number, to: number) => void;
}

export function Trend({ series, rows, previous, busy, open, inspect }: TrendProps) {
  const t = useEconomyText();
  const { t: copy } = useTranslation();
  const [mode, setMode] = useState<Mode>('net');
  const { asset, offset_minutes: offset } = series.metadata;
  const circulation = t('流通净变化', 'Change in circulation');
  const wallet = t('钱包净变化', 'Wallet change');
  const issued = t('净发行', 'Net issued');
  const count = t('笔数', 'Entries');
  const observed = series.data.filter((p) => hasTimeCoverage(p, series.metadata));
  const tableMetrics = [
    ['user_income', t('钱包入账', 'Wallet in')],
    ['user_expense', t('钱包支出', 'Wallet out')],
    ['issued', t('新增发行', 'Issued')],
    ['reclaimed', t('回收', 'Retired')],
    ['internal_transfer', t('内部转账', 'Transfers')],
  ] as const;
  return (
    <>
      <div className="audit-trend" data-sources={Boolean(rows)}>
        <section className="audit-plot">
          <div className="audit-row">
            <h3>
              {series.bucket === 'hour' ? t('每小时收支', 'By hour') : t('每天收支', 'By day')}
            </h3>
            <Segmented
              label={t('图表内容', 'Chart measure')}
              value={mode}
              onChange={setMode}
              options={[
                { value: 'net', label: t('净变化', 'Net change') },
                { value: 'wallet', label: t('钱包收支', 'Wallet flows') },
                { value: 'supply', label: t('发行与回收', 'Issuance') },
              ]}
            />
          </div>
          <EconomyTrendChart
            key={
              series.metadata.from + '/' + series.metadata.to + '/' + asset + '/' + series.bucket
            }
            series={series}
            mode={mode}
            inspect={busy ? undefined : inspect}
          />
        </section>
        {rows && (
          <Drivers
            asset={asset}
            rows={rows}
            previous={previous}
            busy={busy}
            open={(channel, basis, sort) => open({ channel, basis, sort, single: true })}
          />
        )}
      </div>
      {observed.length > 0 && (
        <Fold
          lazy
          plain
          title={
            observed.length === 1
              ? t('分时明细（1 个时段）', 'Time details (1 period)')
              : copy('admin.economyAudit.presentation.periods', { count: observed.length })
          }
        >
          <DataTable
            dense
            caption={t('分时段收支', 'Flows by time bucket')}
            rows={observed.reverse()}
            rowKey={(p) => String(p.start)}
            columns={[
              {
                key: 'start',
                header: t('时段起点', 'Period start'),
                cell: 'title',
                render: (p) => (
                  <Button
                    size="sm"
                    variant="link"
                    disabled={busy}
                    onClick={() => inspect(p.start, p.end)}
                  >
                    {atSite(p.start, offset)}
                  </Button>
                ),
              },
              ...(asset === 'general' || asset === 'game'
                ? [
                    {
                      key: 'circulation',
                      header: circulation,
                      mobileLabel: circulation,
                      cell: 'meta' as const,
                      align: 'num' as const,
                      render: (p: Series['data'][number]) => (
                        <Figure value={net(p.metrics, 'circulation')} asset={asset} signed />
                      ),
                    },
                  ]
                : []),
              {
                key: 'wallet',
                header: wallet,
                mobileLabel: wallet,
                cell: 'meta',
                align: 'num',
                render: (p) => <Figure value={net(p.metrics, 'wallet')} asset={asset} signed />,
              },
              {
                key: 'net',
                header: issued,
                mobileLabel: issued,
                cell: 'meta',
                align: 'num',
                render: (p) => <Figure value={net(p.metrics, 'supply')} asset={asset} signed />,
              },
              ...tableMetrics.map(([key, label]) => ({
                key,
                header: label,
                mobileLabel: label,
                cell: 'meta' as const,
                align: 'num' as const,
                render: (p: Series['data'][number]) => (
                  <Figure value={p.metrics[key]} asset={asset} />
                ),
              })),
              {
                key: 'count',
                header: count,
                mobileLabel: count,
                cell: 'meta',
                align: 'num',
                render: (p) => formatCount(p.metrics.operations).display,
              },
            ]}
          />
        </Fold>
      )}
    </>
  );
}
