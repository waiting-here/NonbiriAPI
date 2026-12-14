import { ReportPeriod } from '../ReportPeriod';
import { useTranslation } from 'react-i18next';
import { Fold, Panel, PanelBody } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import type { Summary, Asset } from './api';
import { useEconomyText } from './copy';
import {
  magnitude,
  atSite,
  hasPeriodCoverage,
  endsToday,
  net,
  firstTerm,
  secondTerm,
  rangeDates,
  walletShare,
  type Basis,
} from './flow';
import { Coverage, Figure } from './AuditParts';

function NetFigure({
  summary,
  basis,
  label,
  filtered,
}: {
  summary: Summary;
  basis: Basis;
  label: string;
  filtered: boolean;
}) {
  const t = useEconomyText();
  const {
    previous,
    flows,
    metadata: { asset },
  } = summary;
  const value = net(flows, basis);
  const r = summary.reconciliation;
  const prior = previous ? net(previous.flows, basis) : null;
  const base =
    basis === 'circulation'
      ? r.circulating_opening_net
      : basis === 'wallet'
        ? r.wallet_opening_net
        : r.interval_opening_net;
  const growth =
    !filtered &&
    r.status === 'matched' &&
    base &&
    BigInt(base) > 0n &&
    value != null &&
    value !== 0n
      ? walletShare(String(magnitude(value)), base)
      : null;
  return (
    <div>
      <dt>
        {label}{' '}
        {growth && (
          <span className="audit-growth">
            {value != null && value > 0n
              ? t('较期初增加 ' + growth, 'Up ' + growth + ' since start')
              : t('较期初减少 ' + growth, 'Down ' + growth + ' since start')}
          </span>
        )}
      </dt>
      <dd>
        <strong>
          <Figure value={value} asset={asset} signed />
        </strong>
        {previous && (
          <span className="audit-formula">
            <span>
              {t('上期', 'Previous')} <Figure showUnit={false} value={prior} asset={asset} signed />
            </span>
            <span>
              {t('增减', 'Change')}{' '}
              <Figure
                showUnit={false}
                value={value === null || prior === null ? null : value - prior}
                asset={asset}
                signed
              />
            </span>
          </span>
        )}
        <span className="audit-formula">
          <span>
            {basis === 'circulation'
              ? t('净发行', 'Net issued')
              : basis === 'wallet'
                ? t('入账', 'In')
                : t('发行', 'Issued')}{' '}
            <Figure
              showUnit={false}
              value={firstTerm(flows, basis)}
              signed={basis === 'circulation'}
              asset={asset}
            />
          </span>
          <span>
            {basis === 'circulation'
              ? t('平台净入账', 'Net to platform')
              : basis === 'wallet'
                ? t('支出', 'Out')
                : t('回收', 'Retired')}{' '}
            <Figure
              showUnit={false}
              value={secondTerm(flows, basis)}
              signed={basis === 'circulation'}
              asset={asset}
            />
          </span>
        </span>
      </dd>
    </div>
  );
}

export function Overview({
  summary,
  filtered,
  retained,
}: {
  summary: Summary;
  filtered: boolean;
  retained?: boolean;
}) {
  const t = useEconomyText();
  const { metadata, inventory: stock, wallets, previous, reconciliation } = summary;
  const { asset, from, to, offset_minutes: offset } = metadata;
  if (!stock || metadata.coverage.status === 'catching_up') return <Coverage meta={metadata} />;
  if (!hasPeriodCoverage(summary)) {
    const first = metadata.coverage.first_occurred_at;
    return (
      <div className="audit-periods" role="status">
        <strong>
          <ReportPeriod dates={rangeDates(from, to, offset)} />
        </strong>
        <span>
          {from > metadata.snapshot_at
            ? t(
                '这个时段还没开始，请选择更早的日期。',
                'This period has not started. Choose an earlier date.',
              )
            : first === null
              ? t('本站还没有积分流水。', 'This site has no journal entries yet.')
              : t(
                  '这段时间早于本站首笔流水，无法核对收支。首笔流水时间',
                  'No records cover this period. The first site entry was at',
                ) +
                ' ' +
                atSite(first, offset)}
        </span>
      </div>
    );
  }
  return (
    <>
      <div className="audit-periods">
        <span>
          {retained ? t('上次查询', 'Previous query') : t('本期', 'Period')}{' '}
          <strong>
            <ReportPeriod dates={rangeDates(from, to, offset)} />
          </strong>
        </span>
        {previous === undefined || wallets === undefined ? (
          <span role="status">
            {t(
              '部分对比或分布数据未能读取，可以刷新重试。',
              'Some comparison or distribution data could not be read. Refresh to retry.',
            )}
          </span>
        ) : previous ? (
          <span>
            {t('上期', 'Previous')}{' '}
            <ReportPeriod dates={rangeDates(previous.from, previous.to, offset)} />
          </span>
        ) : (
          <span>
            {t(
              '没有同样长的上期记录可供比较。',
              'No complete preceding period of the same length is available.',
            )}
          </span>
        )}
      </div>
      {metadata.range_adjusted && (
        <p className="audit-explainer" role="status">
          {t(
            '较早的流水只保留整小时汇总。本期起止时间已按站点整点向外调整。',
            'Older entries are stored by the hour. The displayed period includes each full boundary hour.',
          )}
        </p>
      )}
      {metadata.coverage.first_occurred_at !== null &&
        from < metadata.coverage.first_occurred_at && (
          <p className="audit-explainer">
            {t('站内首笔流水在', 'The earliest site entry is at')}{' '}
            {atSite(metadata.coverage.first_occurred_at, offset)}
            {t('，更早的时段没有可核对的记录。', '. Earlier periods have no records to check.')}
          </p>
        )}
      {to > metadata.snapshot_at + 1 && (
        <p className="audit-explainer">
          {endsToday(metadata)
            ? t('今天还没结束，已统计到', 'Today is in progress. Entries are counted through')
            : t(
                '所选范围包含未来时段，实际只统计到',
                'Part of this period is in the future. Entries are counted through',
              )}{' '}
          {atSite(metadata.snapshot_at, offset)}
        </p>
      )}
      {reconciliation.status === 'mismatch' && (
        <p className="audit-warning" role="alert">
          {t(
            '余额与账本不一致，请先查看下方对账结果。',
            'The balances and ledger disagree. Check the reconciliation below.',
          )}
        </p>
      )}
      <dl className="nb-stats audit-totals">
        {asset === 'general' || asset === 'game' ? (
          <NetFigure
            summary={summary}
            filtered={filtered}
            basis="circulation"
            label={
              filtered
                ? t('本项流通净变化', 'Change in circulation here')
                : t('流通净变化', 'Change in circulation')
            }
          />
        ) : (
          <NetFigure
            summary={summary}
            filtered={filtered}
            basis="supply"
            label={t('净发行', 'Net issuance')}
          />
        )}
        <NetFigure
          summary={summary}
          filtered={filtered}
          basis="wallet"
          label={t('用户钱包净变化', 'Net wallet change')}
        />
        <div>
          <dt>{t('当前用户正余额合计', 'Current positive balances')}</dt>
          <dd>
            <strong>
              <Figure value={stock.user_available} asset={asset} />
            </strong>
            {wallets && (
              <>
                <span>
                  {formatCount(wallets.positive).display}{' '}
                  {t(
                    '个钱包余额为正',
                    wallets.positive === '1' ? 'wallet above zero' : 'wallets above zero',
                  )}
                </span>
                {BigInt(wallets.positive) > 1n && (
                  <span>
                    {t('其中至少一半不超过', 'Half hold at most')}{' '}
                    <Figure value={wallets.p50} asset={asset} />
                  </span>
                )}
              </>
            )}
          </dd>
        </div>
      </dl>
      <p className="audit-explainer">
        {asset === 'general' || asset === 'game'
          ? t(
              '流通净变化 = 净发行 − 平台净入账。预扣和可发放的奖池仍在流通。平台收下调用费时已扣除，稍后销毁不再扣一次。',
              'Change in circulation = net issuance − net platform receipts. Holds and award pools remain in circulation. Fees leave circulation upon collection, so later retirement has no further effect.',
            )
          : t(
              '钱包收支包括预扣和退回。净发行等于发行减去回收。',
              'Wallet flows include holds and releases. Net issuance equals credits issued minus credits retired.',
            )}
        {net(summary.flows, 'circulation') === null &&
          (asset === 'general' || asset === 'game') && (
            <span className="audit-warning">
              {' '}
              {t(
                '这段历史无法完整区分平台与奖池，仍可查钱包和净发行。',
                'Some older entries cannot distinguish the platform from pools. Wallets and issuance are still available.',
              )}
            </span>
          )}
      </p>
    </>
  );
}

function StockRows({ rows, asset }: { rows: string[][]; asset: Asset }) {
  return (
    <dl className="audit-stock-grid">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            <Figure value={value} asset={asset} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Stock({ summary, retained }: { summary: Summary; retained?: boolean }) {
  const { t: copy } = useTranslation();
  const t = useEconomyText();
  const { metadata, inventory: s, reconciliation: r, wallets, flows } = summary;
  if (!s || metadata.coverage.status === 'catching_up') return null;
  const { asset } = metadata;
  const observed = hasPeriodCoverage(summary);
  const rows = [
    [t('用户正余额', 'Positive balances'), s.user_available],
    [t('冻结与预扣', 'Frozen and reserved'), s.frozen],
    [t('奖池', 'Pools'), s.pools],
    [t('平台持有', 'Platform holdings'), String(BigInt(s.platform) - BigInt(s.negative_platform))],
    ...(s.circulating_net != null && (asset === 'general' || asset === 'game')
      ? [[t('流通净额', 'In circulation'), s.circulating_net]]
      : []),
    [t('净存量', 'Net stock'), s.net],
  ];
  const negative = [
    [t('用户负余额', 'Negative user balances'), s.negative_users],
    [t('预扣账户负余额', 'Negative reserve balances'), s.negative_frozen],
    [t('奖池负余额', 'Negative pool balances'), s.negative_pools],
    [t('平台赤字', 'Platform deficit'), s.negative_platform],
  ]
    .filter(([, value]) => value !== '0')
    .map(([label, value]) => [label, '-' + value]);
  return (
    <Panel>
      <PanelBody>
        <section className="audit-stock">
          <h2>{t('全站当前余额', 'Current stock')}</h2>
          {retained && (
            <p className="audit-warning">
              {t('上次查询时的余额', 'Previous balance snapshot')} ·{' '}
              {atSite(metadata.snapshot_at, metadata.offset_minutes)}
            </p>
          )}
          <p className="audit-explainer">
            {t(
              '这里显示查询时的余额，含已暂停业务的账号。冻结与预扣指交易中暂时占用的余额。净存量已扣除负余额。',
              'Current balances include suspended accounts. Reserves are funds held for pending transactions. Net stock subtracts negative balances.',
            )}
          </p>
          <StockRows rows={rows} asset={asset} />
          {wallets && BigInt(wallets.positive) > 1n && (
            <div className="audit-concentration">
              <p>
                <strong>
                  {BigInt(wallets.positive) >= 100n
                    ? t('余额最高的 1%', 'Top 1%')
                    : t('余额最高的钱包', 'Largest wallet')}
                </strong>{' '}
                {BigInt(wallets.positive) >= 100n && (
                  <>
                    ({formatCount(wallets.top_count).display}{' '}
                    {t(
                      '个钱包，向上取整',
                      wallets.top_count === '1' ? 'wallet, rounded up' : 'wallets, rounded up',
                    )}
                    ){' '}
                  </>
                )}
                {t('持有', BigInt(wallets.positive) >= 100n ? 'hold' : 'holds')}{' '}
                <Figure value={wallets.top_amount} asset={asset} />
                {' · '}
                {t('占所有用户正余额的 ', '')}
                <strong>{walletShare(wallets.top_amount, s.user_available)}</strong>
                {t('', ' of positive balances')}
              </p>
            </div>
          )}
          {negative.length > 0 ? (
            <Fold
              plain
              title={copy('admin.economyAudit.presentation.negative')}
              defaultOpen
              summary={
                wallets && wallets.negative !== '0'
                  ? t('负余额用户', 'Wallets below zero') +
                    ' ' +
                    formatCount(wallets.negative).display
                  : undefined
              }
            >
              <StockRows rows={negative} asset={asset} />
            </Fold>
          ) : (
            <p className="audit-explainer">
              {copy('admin.economyAudit.presentation.negativeZero')}
            </p>
          )}
          <Fold
            plain
            title={copy('admin.economyAudit.presentation.reconciliation')}
            defaultOpen={r.status === 'mismatch'}
            meta={
              <span
                className={
                  'nb-badge nb-badge--' +
                  (r.status === 'matched' ? 'ok' : r.status === 'mismatch' ? 'bad' : 'warn')
                }
              >
                {copy(
                  r.status === 'matched'
                    ? 'admin.economyAudit.presentation.matched'
                    : r.status === 'mismatch'
                      ? 'admin.economyAudit.presentation.mismatch'
                      : 'admin.economyAudit.presentation.incomplete',
                )}
              </span>
            }
          >
            <p className={r.status === 'mismatch' ? 'audit-warning' : undefined}>
              {r.status === 'matched'
                ? t(
                    '净存量与账本一致，等于累计发行减去累计回收。',
                    'Balances match the ledger. Net stock equals cumulative issues minus retirements.',
                  )
                : r.status === 'mismatch'
                  ? t(
                      '余额与账本不一致，请核对相应流水。',
                      'Current balances and the ledger disagree. Review the entries.',
                    )
                  : t('记录不完整，请查看统计说明。', 'See the coverage note for missing records.')}
            </p>
            {r.inventory_net !== null && r.ledger_net !== null && (
              <p>
                {t('当前净存量', 'Current net stock')}{' '}
                <Figure value={r.inventory_net} asset={asset} />
                {' · '}
                {t('账本累计净发行', 'Cumulative net issuance')}{' '}
                <Figure value={r.ledger_net} asset={asset} />
              </p>
            )}
            {observed &&
              r.circulating_opening_net != null &&
              r.circulating_closing_net != null &&
              (asset === 'general' || asset === 'game') && (
                <p>
                  {t('流通净额', 'Net circulation')}{' '}
                  <Figure asset={asset} value={r.circulating_opening_net} /> →{' '}
                  <Figure asset={asset} value={r.circulating_closing_net} />
                </p>
              )}
            {observed && r.wallet_opening_net != null && r.wallet_closing_net != null && (
              <p>
                {t('全站用户钱包净额（含负余额）', 'Net wallet stock including negative balances')}{' '}
                <Figure value={r.wallet_opening_net} asset={asset} />
                {' → '}
                <Figure value={r.wallet_closing_net} asset={asset} />
              </p>
            )}
            {observed &&
              r.interval_opening_net !== null &&
              r.interval_closing_net !== null &&
              r.interval_net_change !== null && (
                <p>
                  {t('全站期初', 'Opening stock')}{' '}
                  <Figure value={r.interval_opening_net} asset={asset} />
                  {' → '}
                  {t('全站期末', 'Closing stock')}{' '}
                  <Figure value={r.interval_closing_net} asset={asset} />
                  {' · '}
                  {t('本期净发行', 'Period net issuance')}{' '}
                  <Figure value={r.interval_net_change} asset={asset} signed />
                </p>
              )}
            {observed && (
              <p>
                {t('筛选范围内的内部转账', 'Transfers inside this selection')}{' '}
                <Figure value={flows.internal_transfer} asset={asset} />
                {t(
                  '，包含冻结和退回，不能再加到发行额里。',
                  '. This includes holds and releases and does not add to issuance.',
                )}
              </p>
            )}
          </Fold>
          <Coverage meta={metadata} />
        </section>
      </PanelBody>
    </Panel>
  );
}
