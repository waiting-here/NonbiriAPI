import { ReportPeriod } from '../ReportPeriod';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  CategoryScale,
  Chart,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
  type ChartConfiguration,
} from 'chart.js';
import { displayAmount, siteDateTime, type Metrics, type Series } from './api';
import { chartAmountAtRatio, chartRatio, chartDivisor } from './chartMath';
import { assetLabel, useEconomyText } from './copy';
import { useTranslation } from 'react-i18next';
import { net, magnitude, creditUnit, rangeDates, hasTimeCoverage } from './flow';
import { formatCompact } from '@shared/utils/formatNumber';
import { Button, Fold } from '@shared/components/ui';
import { CreditNumber } from '@shared/components/CreditNumber';

Chart.register(
  CategoryScale,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  Legend,
);

export type Mode = 'net' | 'supply' | 'wallet';
type FlowKey =
  'circulation' | 'issued' | 'reclaimed' | 'user_income' | 'user_expense' | 'wallet' | 'supply';
const pairs: Record<Mode, [FlowKey, FlowKey]> = {
  net: ['wallet', 'supply'],
  supply: ['issued', 'reclaimed'],
  wallet: ['user_income', 'user_expense'],
};
function amount(metrics: Metrics, key: FlowKey) {
  // The circulation line is selected only when the whole series is covered.
  if (key === 'circulation') return net(metrics, key)!;
  return key === 'wallet' || key === 'supply' ? net(metrics, key) : BigInt(metrics[key]);
}
function axisLabel(value: string) {
  const units = BigInt(value) / 1000n;
  if (magnitude(units) < 10000n) return displayAmount(value);
  const compact = formatCompact(units).display;
  return compact.length > 12 ? '' : compact;
}
function chartColors() {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return {
    foreground: token('--nb-color-text'),
    muted: token('--nb-color-text-muted'),
    grid: token('--nb-color-border'),
    surface: token('--nb-color-surface-raised'),
    issued: token('--nb-color-success'),
    wallet: token('--nb-color-accent'),
    reclaimed: token('--nb-color-warning'),
  };
}

export function EconomyTrendChart({
  series,
  mode = 'supply',
  inspect,
}: {
  readonly series: Series;
  readonly mode?: Mode;
  readonly inspect?: (from: number, to: number) => void;
}) {
  const t = useEconomyText();
  const { t: text } = useTranslation();
  const captionId = useId();
  const credits = series.metadata.asset === 'general' || series.metadata.asset === 'game';
  const canCompare =
    mode === 'net' && credits && series.data.every((p) => net(p.metrics, 'circulation') !== null);
  const [first, second]: [FlowKey, FlowKey] = canCompare ? ['wallet', 'circulation'] : pairs[mode];
  const legends = {
    circulation: t('流通净变化', 'Change in circulation'),
    wallet: t('钱包净变化', 'Wallet change'),
    supply: t('净发行', 'Net issuance'),
    issued: t('新增发行', 'New issuance'),
    reclaimed: t('永久回收', 'Permanent retirement'),
    user_income: t('钱包入账', 'Wallet credits'),
    user_expense: t('钱包支出', 'Wallet debits'),
  };
  const one = legends[first],
    two = legends[second];
  const unit = creditUnit(series.metadata.asset, t);
  const canvas = useRef<HTMLCanvasElement>(null);
  const chart = useRef<Chart<'line'> | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [themeRevision, setThemeRevision] = useState(0);
  const points = series.data;
  const selectedIndex =
    selected === null || points.length === 0 ? null : Math.min(selected, points.length - 1);
  const selectedPoint = selectedIndex === null ? undefined : points[selectedIndex];
  const labels = useMemo(
    () =>
      points.map((point) =>
        siteDateTime(point.start, series.metadata.offset_minutes).slice(0, 16).replace('T', ' '),
      ),
    [points, series.metadata.offset_minutes],
  );
  const covered = selectedPoint ? hasTimeCoverage(selectedPoint, series.metadata) : false;
  const dates = selectedPoint
    ? rangeDates(selectedPoint.start, selectedPoint.end, series.metadata.offset_minutes)
    : undefined;
  const selectedLabel = dates?.join(' – ') ?? '';
  const gapText = selectedLabel + ' · ' + t('不在记录范围内', 'Outside recorded history');
  const selectedText =
    selectedPoint && !covered
      ? gapText
      : selectedPoint
        ? selectedLabel +
          ' · ' +
          one +
          ' ' +
          displayAmount(String(amount(selectedPoint.metrics, first))) +
          ' · ' +
          two +
          ' ' +
          displayAmount(String(amount(selectedPoint.metrics, second))) +
          ' ' +
          unit
        : '';

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeRevision((value) => value + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = canvas.current;
    if (!element || points.length === 0) return undefined;
    let context: CanvasRenderingContext2D | null;
    try {
      context = element.getContext('2d');
    } catch {
      context = null;
    }
    if (!context) return undefined;

    const colors = chartColors();
    const visible = points.filter((point) => hasTimeCoverage(point, series.metadata)).length;
    const pointRadius = visible > 60 ? 0 : visible > 14 ? 2 : 3;
    const maximum = points.reduce((max, point) => {
      const a = magnitude(amount(point.metrics, first));
      const b = magnitude(amount(point.metrics, second));
      return a > max ? (b > a ? b : a) : b > max ? b : max;
    }, 0n);
    const divisor = chartDivisor(maximum);
    const firstColor = first === 'wallet' ? colors.wallet : colors.issued;
    const values = (key: FlowKey) =>
      points.map((point) =>
        hasTimeCoverage(point, series.metadata)
          ? chartRatio(String(amount(point.metrics, key)), divisor)
          : null,
      );
    const exact = (key: FlowKey, index: number) =>
      displayAmount(String(amount(points[index].metrics, key))) + ' ' + unit;
    const configuration: ChartConfiguration<'line'> = {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: one,
            data: values(first),
            borderColor: firstColor,
            backgroundColor: firstColor,
            // Chart.js paints the first series on top. The dashed line lets
            // both remain visible when all activity is issuance or retirement.
            borderDash: [5, 3],
            pointRadius,
            pointHoverRadius: 6,
            pointHitRadius: 12,
            tension: 0,
          },
          {
            label: two,
            data: values(second),
            borderColor: colors.reclaimed,
            backgroundColor: colors.reclaimed,
            pointRadius,
            pointHoverRadius: 6,
            pointHitRadius: 12,
            tension: 0,
          },
        ],
      },
      options: {
        color: colors.foreground,
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        onClick: (_event, elements) => {
          if (elements[0]) setSelected(elements[0].index);
        },
        plugins: {
          legend: {
            display: true,
            labels: {
              color: colors.foreground,
              usePointStyle: true,
              pointStyle: 'line',
              boxWidth: 24,
            },
          },
          tooltip: {
            // On small charts the exact selection below leaves both lines and axes visible.
            enabled: ({ chart }) => chart.width >= 480,
            backgroundColor: colors.surface,
            titleColor: colors.foreground,
            bodyColor: colors.foreground,
            borderColor: colors.grid,
            borderWidth: 1,
            callbacks: {
              title: (items) => (items[0] ? labels[items[0].dataIndex] : ''),
              label: (item) =>
                `${item.dataset.label ?? ''}: ${exact(item.datasetIndex === 0 ? first : second, item.dataIndex)}`,
            },
          },
        },
        scales: {
          x: {
            grid: { color: colors.grid },
            ticks: {
              color: colors.muted,
              maxTicksLimit: 12,
              maxRotation: 0,
              autoSkipPadding: 16,
              callback: (value) => {
                const stamp = labels[Number(value)];
                if (!stamp) return '';
                return series.bucket === 'day'
                  ? stamp.slice(5, 10)
                  : [stamp.slice(5, 10), stamp.slice(11)];
              },
            },
            title: { display: true, color: colors.foreground, text: t('站点时间', 'Site time') },
          },
          y: {
            beginAtZero: true,
            ...(maximum === 0n ? { max: 1 } : {}),
            grid: { color: colors.grid, lineWidth: ({ tick }) => (tick.value === 0 ? 1.8 : 1) },
            ticks: {
              precision: 0,
              maxTicksLimit: 8,
              ...(series.metadata.asset.startsWith('sketch_') && maximum > 0n && maximum < 10000n
                ? { stepSize: 1000 }
                : {}),
              color: colors.muted,
              callback: (value) =>
                maximum === 0n && Number(value) !== 0
                  ? ''
                  : axisLabel(chartAmountAtRatio(Number(value), divisor)),
            },
            title: {
              display: true,
              color: colors.foreground,
              text: assetLabel(series.metadata.asset, t),
            },
          },
        },
      },
    };
    chart.current = new Chart(context, configuration);
    return () => {
      chart.current?.destroy();
      chart.current = null;
    };
  }, [series, points, labels, first, second, one, two, t, unit, themeRevision]);

  useEffect(() => {
    const current = chart.current;
    if (!current || selectedIndex === null) return;
    const active = (covered ? [0, 1] : []).map((datasetIndex) => ({
      datasetIndex,
      index: selectedIndex,
    }));
    const position = (
      current.getDatasetMeta(0).data[selectedIndex] as PointElement | undefined
    )?.getCenterPoint();
    current.setActiveElements(active);
    current.tooltip?.setActiveElements(active, covered && position ? position : { x: 0, y: 0 });
    current.update('none');
  }, [selectedIndex, covered, series, themeRevision, mode]);

  function selectFromKeyboard(key: string): boolean {
    if (points.length === 0) return false;
    const last = points.length - 1;
    switch (key) {
      case 'ArrowRight':
        setSelected((value) => Math.min((value ?? -1) + 1, last));
        return true;
      case 'ArrowLeft':
        setSelected((value) => Math.max((value ?? 0) - 1, 0));
        return true;
      case 'Home':
        setSelected(0);
        return true;
      case 'End':
        setSelected(last);
        return true;
      default:
        return false;
    }
  }

  return (
    <figure className="audit-chart">
      {points.length > 0 ? (
        <>
          {mode === 'net' && credits && !canCompare && (
            <p className="audit-explainer">
              {t(
                '部分时段缺少平台明细，图中改为对照钱包与净发行。',
                'Platform details are missing in some intervals. The chart compares wallets and net issuance.',
              )}
            </p>
          )}
          <div className="audit-chart-canvas">
            <canvas
              ref={canvas}
              role="slider"
              tabIndex={0}
              aria-label={
                mode === 'supply'
                  ? t('发行与回收趋势时段', 'Issuance and retirement time bucket')
                  : mode === 'net'
                    ? canCompare
                      ? t('钱包与流通净变化', 'Wallet change and change in circulation')
                      : t('钱包变化与净发行', 'Wallet change and net issuance')
                    : t('钱包收支', 'Wallet flows')
              }
              aria-describedby={captionId}
              aria-valuemin={1}
              aria-valuemax={points.length}
              aria-valuenow={(selectedIndex ?? 0) + 1}
              aria-valuetext={selectedText || labels[0]}
              onFocus={() => setSelected((value) => value ?? 0)}
              onKeyDown={(event) => {
                if (selectFromKeyboard(event.key)) event.preventDefault();
              }}
            />
          </div>
          <output className="audit-chart-selection" aria-live="polite">
            {dates && !covered ? (
              <>
                <ReportPeriod dates={dates} /> · {t('不在记录范围内', 'Outside recorded history')}
              </>
            ) : dates && selectedPoint ? (
              <>
                <ReportPeriod dates={dates} /> · {one}{' '}
                <CreditNumber value={displayAmount(String(amount(selectedPoint.metrics, first)))} />{' '}
                · {two}{' '}
                <CreditNumber
                  value={displayAmount(String(amount(selectedPoint.metrics, second)))}
                />{' '}
                {unit}
              </>
            ) : (
              t(
                '点图上的时段查看收支和明细。',
                'Select a period on the chart to see its exact amounts.',
              )
            )}
          </output>
          {inspect && selectedPoint && covered && (
            <Button
              size="sm"
              variant="link"
              onClick={() => inspect(selectedPoint.start, selectedPoint.end)}
            >
              {t('查这个时段的业务', 'Inspect this period')} →
            </Button>
          )}
        </>
      ) : (
        <p>{t('所选区间没有趋势数据。', 'No trend data for this interval.')}</p>
      )}
      {points.length > 0 ? (
        <figcaption>
          <Fold plain title={text('admin.economyAudit.keyboardTitle')}>
            <p id={captionId}>{text('admin.economyAudit.keyboardHelp')}</p>
          </Fold>
        </figcaption>
      ) : null}
    </figure>
  );
}
