import { useTranslation } from 'react-i18next';
import { CreditNumber } from '@shared/components/CreditNumber';
import { Button, Fold } from '@shared/components/ui';
import { ErrorState } from '@shared/components/States';
import { ApiError } from '@shared/query/http';
import { formatCount } from '@shared/utils/formatNumber';
import { fixedOffsetZone } from '@shared/time';
import { displayAmount, type Asset, type Metadata } from './api';
import { useEconomyText } from './copy';
import { atSite, creditUnit, signed } from './flow';

export function Figure({
  value,
  asset,
  signed: withSign = false,
  showUnit = true,
}: {
  value: string | bigint | null | undefined;
  asset: Asset;
  signed?: boolean;
  showUnit?: boolean;
}) {
  const t = useEconomyText();
  if (value == null)
    return <span className="audit-unavailable">{t('缺少明细', 'Unavailable')}</span>;
  const direction = withSign || BigInt(value) < 0n;
  const tone =
    direction && BigInt(value) !== 0n ? (BigInt(value) > 0n ? 'gain' : 'loss') : undefined;
  return (
    <span className="audit-figure" data-tone={tone}>
      <CreditNumber value={direction ? signed(BigInt(value)) : displayAmount(String(value))} />
      {showUnit && (
        <>
          {' '}
          <span className="audit-unit">{creditUnit(asset, t)}</span>
        </>
      )}
    </span>
  );
}

export function AuditErrorState({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const t = useEconomyText();
  if (
    !(error instanceof ApiError) ||
    !['invalid_request', 'feature_disabled', 'service_unavailable'].includes(error.code)
  ) {
    return <ErrorState error={error} onRetry={onRetry} />;
  }
  const message = {
    invalid_request: t(
      '请检查时间和筛选条件。翻页超时可以回到第一页。',
      'Check the time range and filters. If the page expired, return to the first page.',
    ),
    feature_disabled: t(
      '请先设置站点时区，再查看积分审计。',
      'Configure the site time zone before viewing the audit.',
    ),
    service_unavailable: t(
      '暂时查不到积分记录，请稍后重试。',
      'The accounting audit could not be loaded. Please try again.',
    ),
  }[error.code];
  return (
    <div className="state-panel error-state nb-state nb-state--error" role="alert">
      <div>
        <h2>{t('积分审计暂时无法加载', 'Accounting audit unavailable')}</h2>
        <p>{message}</p>
        <Button variant="secondary" onClick={onRetry}>
          {t('重试', 'Retry')}
        </Button>
      </div>
    </div>
  );
}

export function Coverage({ meta }: { meta: Metadata }) {
  const { t: copy } = useTranslation();
  const t = useEconomyText();
  const c = meta.coverage;
  return (
    <div className="audit-coverage">
      {c.status === 'catching_up' ? (
        <p role="status">
          {t('还有', 'Finishing the last')}{' '}
          {formatCount(BigInt(meta.ledger_seq) - BigInt(meta.projected_seq)).display}{' '}
          {t(
            '笔流水正在汇总，稍后可手动刷新。逐笔明细照常可查。',
            'entries. Refresh shortly or inspect the ledger now.',
          )}
        </p>
      ) : c.first_occurred_at === null ? (
        <p>{t('本站还没有积分流水。', 'This site has no journal entries yet.')}</p>
      ) : null}
      {!c.opening_known && (
        <p>
          {t(
            '缺少初始余额，只能核对已有记录里的收支。',
            'Without an opening balance, only recorded flows can be checked.',
          )}
        </p>
      )}
      {c.unclassified_operations !== '0' && (
        <p>
          {t('全站历史中有', 'Across all assets and dates,')}{' '}
          {formatCount(c.unclassified_operations).display}{' '}
          {t(
            '笔流水未分类，符合筛选条件的金额已计入收支。',
            (c.unclassified_operations === '1' ? 'entry is' : 'entries are') +
              ' unclassified. Matching entries still count toward these totals.',
          )}
        </p>
      )}
      <Fold
        plain
        title={copy('admin.economyAudit.presentation.coverage')}
        summary={
          <>
            {t('截至', 'As of')}{' '}
            <span className="audit-as-of">{atSite(meta.snapshot_at, meta.offset_minutes)}</span>
          </>
        }
      >
        <p>
          {t(
            '逐笔明细保留 30 天，更早的流水保留小时和日汇总。',
            'Details are retained for 30 days. Hourly and daily totals remain available beyond that.',
          )}
        </p>
        <p>
          {fixedOffsetZone(meta.offset_minutes)} ·{' '}
          <span title={copy('admin.economyAudit.presentation.watermarkHelp')}>
            {t('已汇总至', 'Included through')} #{meta.projected_seq} / #{meta.ledger_seq}
          </span>
          {c.first_occurred_at !== null && (
            <>
              {' '}
              · {t('首笔流水', 'First entry')} {atSite(c.first_occurred_at, meta.offset_minutes)} ·
              #{c.first_ledger_seq}
            </>
          )}
        </p>
      </Fold>
    </div>
  );
}
