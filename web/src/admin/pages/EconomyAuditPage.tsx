import { useSearchState } from '@shared/operations/useSearchState';
import { Link, useLocation } from 'react-router';
import { useRetainedQueryData } from '@shared/query/useRetainedQueryData';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { CreditNumber } from '@shared/components/CreditNumber';
import { SimplePager } from '@shared/operations/SimplePager';
import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  DataTable,
  Field,
  FilterBar,
  Fold,
  Panel,
  PanelBody,
  PanelHead,
  Tabs,
} from '@shared/components/ui';
import { useQuery } from '@tanstack/react-query';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { TimeInput } from '@shared/components/TimeInput';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { createTimeDraft, timeDraftValue } from '@shared/time';
import { ApiError } from '@shared/query/http';
import { useAdminSession } from '../data';
import {
  assets,
  displayAmount,
  getChannels,
  getOperations,
  getSeries,
  getSummary,
  siteDateTime,
  type AuditFilter,
  type Metadata,
  type Metrics,
  type Summary,
  type View,
} from '../features/economyaudit/api';
import { assetLabel, channelLabel, useEconomyText, type Text } from '../features/economyaudit/copy';
import { EconomyTrendChart } from '../features/economyaudit/EconomyTrendChart';
import '../features/economyaudit/economy.css';

function time(at: number, offset: number) {
  return siteDateTime(at, offset).replace('T', ' ');
}
function zone(offset: number) {
  return `UTC${offset >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')}:${String(Math.abs(offset) % 60).padStart(2, '0')}`;
}
const metricKeys = [
  'issued',
  'reclaimed',
  'user_income',
  'user_expense',
  'internal_transfer',
] as const;
function metricLabel(key: (typeof metricKeys)[number], t: Text) {
  return {
    issued: t('新增发行', 'New issuance'),
    reclaimed: t('永久回收', 'Permanent retirement'),
    user_income: t('用户收入', 'User income'),
    user_expense: t('用户支出', 'User spending'),
    internal_transfer: t('内部转账', 'Internal transfers'),
  }[key];
}

function AuditErrorState({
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
      '请检查资产、时间区间和筛选条件。',
      'Check the asset, time range and filters.',
    ),
    feature_disabled: t(
      '请先配置站点时区，再查看账务审计。',
      'Configure the site time zone before viewing the audit.',
    ),
    service_unavailable: t(
      '账务审计暂时无法加载，请重试。',
      'The accounting audit could not be loaded. Please try again.',
    ),
  }[error.code];
  return (
    <div className="state-panel error-state nb-state nb-state--error" role="alert">
      <div>
        <h2>{t('账务审计无法加载', 'Accounting audit unavailable')}</h2>
        <p>{message}</p>
        <Button variant="secondary" onClick={onRetry}>
          {t('重试', 'Retry')}
        </Button>
      </div>
    </div>
  );
}

function Coverage({
  meta,
  compact = false,
}: {
  readonly meta: Metadata;
  readonly compact?: boolean;
}) {
  const { t: copy } = useTranslation();
  const t = useEconomyText();
  const c = meta.coverage;
  return (
    <div className="audit-coverage" role="status">
      <Fold
        plain
        title={copy('admin.economyAudit.presentation.coverage')}
        summary={!compact ? `${zone(meta.offset_minutes)} · #${meta.projected_seq}` : undefined}
        defaultOpen={!compact && Boolean(meta.range_adjusted || c.status === 'catching_up')}
      >
        {!compact && (
          <p>
            {t(
              '逐笔明细保留30天；更早的记录保留小时和日汇总。',
              'Transaction details are retained for 30 days; older records remain as hourly and daily totals.',
            )}
          </p>
        )}
        {meta.range_adjusted && (
          <p>
            {t('历史范围已对齐整点', 'Historical range aligned to whole hours')}:{' '}
            {time(meta.from, meta.offset_minutes)} – {time(meta.to, meta.offset_minutes)}
          </p>
        )}
        <p>
          {t('业务时区', 'Site time zone')} {zone(meta.offset_minutes)} ·{' '}
          <span title={copy('admin.economyAudit.presentation.watermarkHelp')}>
            {t('账本水位', 'Ledger watermark')} {meta.projected_seq} / {meta.ledger_seq}
          </span>{' '}
          · {t('快照', 'Snapshot')} {time(meta.snapshot_at, meta.offset_minutes)}
        </p>
        <p>
          {c.first_occurred_at === null
            ? t('尚无已处理的账本记录。', 'No ledger records have been processed yet.')
            : `${t('统计记录起于', 'Records begin at')} ${time(c.first_occurred_at, meta.offset_minutes)} · #${c.first_ledger_seq}`}
        </p>
      </Fold>
      {c.status === 'catching_up' && (
        <p>
          {t(
            '正在按账本重建统计，请稍候。追平前不显示库存对账结果。',
            'Statistics are catching up with the ledger. Inventory reconciliation is withheld until they agree on a watermark.',
          )}
        </p>
      )}
      {!c.opening_known && (
        <p>
          {t(
            '期初未知：不能核对完整存量恒等式。',
            'The opening balance is unknown; a complete stock reconciliation is unavailable.',
          )}
        </p>
      )}
      {c.unclassified_operations !== '0' && (
        <p>
          {t('未分类操作', 'Unclassified operations')}: {c.unclassified_operations} ·{' '}
          {t(
            '金额仍计入，渠道分类存在缺口。',
            'Amounts are included, but channel classification has gaps.',
          )}
        </p>
      )}
    </div>
  );
}

function MetricCards({ metrics }: { readonly metrics: Metrics }) {
  const t = useEconomyText();
  return (
    <dl className="nb-stats audit-metrics">
      {metricKeys.map((key) => (
        <div className="nb-stat" key={key}>
          <dt className="nb-stat__label">{metricLabel(key, t)}</dt>
          <dd className="nb-stat__value">
            <CreditNumber value={displayAmount(metrics[key])} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Stock({ summary }: { readonly summary: Summary }) {
  const { t: copy } = useTranslation();
  const t = useEconomyText(),
    s = summary.inventory,
    r = summary.reconciliation;
  if (!s) return null;
  const rows = [
    [t('用户可用正余额', 'Available user balances'), s.user_available],
    [t('冻结与预扣', 'Frozen and reserved'), s.frozen],
    [t('奖池', 'Pools'), s.pools],
    [t('平台持有', 'Platform holdings'), s.platform],
    [t('净存量', 'Net stock'), s.net],
  ];
  const negative = [
    [t('用户负余额', 'Negative user balances'), s.negative_users],
    [t('冻结账户负余额', 'Negative reserve balances'), s.negative_frozen],
    [t('奖池负余额', 'Negative pool balances'), s.negative_pools],
    [t('平台负余额', 'Negative platform balances'), s.negative_platform],
  ];
  const hasNegative = negative.some(([, value]) => BigInt(value) !== 0n);
  return (
    <section>
      <h2>{t('当前库存', 'Current stock')}</h2>
      <dl className="nb-stats audit-metrics">
        {rows.map(([label, value]) => (
          <div className="nb-stat" key={label}>
            <dt className="nb-stat__label">{label}</dt>
            <dd className="nb-stat__value">
              <CreditNumber value={displayAmount(value)} />
            </dd>
          </div>
        ))}
      </dl>
      {hasNegative ? (
        <Fold key="negative" title={copy('admin.economyAudit.presentation.negative')} defaultOpen>
          <dl className="nb-stats audit-metrics">
            {negative.map(([label, value]) => (
              <div className="nb-stat audit-warning" key={label}>
                <dt className="nb-stat__label">{label}</dt>
                <dd className="nb-stat__value">
                  <CreditNumber value={displayAmount(value)} />
                </dd>
              </div>
            ))}
          </dl>
        </Fold>
      ) : (
        <p>{copy('admin.economyAudit.presentation.negativeZero')}</p>
      )}
      <Fold
        plain
        title={copy('admin.economyAudit.presentation.reconciliation')}
        meta={
          <span
            className={`nb-badge nb-badge--${r.status === 'matched' ? 'ok' : r.status === 'mismatch' ? 'bad' : 'warn'}`}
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
                '保留账本对账一致：净存量 = 累计发行 − 累计回收。',
                'Retained-ledger reconciliation matches: net stock = issuance − retirement.',
              )
            : r.status === 'mismatch'
              ? t(
                  '对账不一致，请检查库存与账本。',
                  'Reconciliation does not match. Review inventory and ledger records.',
                )
              : t(
                  '对账覆盖不完整，请查看统计说明。',
                  'Reconciliation coverage is incomplete; see the coverage details.',
                )}
        </p>
        {r.interval_opening_net !== null &&
          r.interval_closing_net !== null &&
          r.interval_net_change !== null && (
            <p>
              {t('所选币种的区间净存量', 'Interval net stock for the selected asset')}:{' '}
              <CreditNumber value={displayAmount(r.interval_closing_net)} /> −{' '}
              <CreditNumber value={displayAmount(r.interval_opening_net)} /> ={' '}
              <CreditNumber value={displayAmount(r.interval_net_change)} />
            </p>
          )}
        <p>
          {t(
            '库存对应当前快照；区间收支对应上方时间筛选。渠道筛选不会改变整个币种的库存。',
            'Inventory belongs to the current snapshot; flows belong to the selected interval. A channel filter does not change the stock of the entire asset.',
          )}
        </p>
      </Fold>
    </section>
  );
}

function Trend({ filter }: { readonly filter: AuditFilter }) {
  const { t: copy } = useTranslation();
  const t = useEconomyText(),
    session = useAdminSession();
  const q = useQuery<Awaited<ReturnType<typeof getSeries>>>({
    queryKey: ['admin', session.data?.admin.username, 'economy-series', filter],
    placeholderData: (previous, query) =>
      query &&
      query.queryKey[1] === session.data?.admin.username &&
      (query.queryKey[3] as AuditFilter).asset === filter.asset
        ? previous
        : undefined,
    queryFn: ({ signal }) => getSeries(filter, signal),
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.metadata.coverage.status === 'catching_up' ? 1000 : false,
  });
  const data = useRetainedQueryData(q, [
    'admin',
    session.data?.admin.username,
    'economy-series',
    filter.asset,
  ]);
  if (data === undefined)
    return q.error ? (
      <AuditErrorState error={q.error} onRetry={() => void q.refetch()} />
    ) : (
      <LoadingState />
    );
  return (
    <>
      <QueryFeedback query={{ ...q, data, retained: q.data === undefined }} quietRefetch />
      <div className="nb-stack" aria-busy={q.isFetching}>
        {q.error ? <AuditErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
        <Coverage meta={data.metadata} compact />
        {data.metadata.coverage.status !== 'catching_up' && (
          <>
            <EconomyTrendChart series={data} />
            <Fold
              plain
              title={copy('admin.economyAudit.presentation.periods', { count: data.data.length })}
            >
              <DataTable
                caption={t('分时段收支', 'Flows by time bucket')}
                rows={data.data}
                rowKey={(point) => String(point.start)}
                columns={[
                  {
                    key: 'start',
                    header: t('区间起点', 'Interval start'),
                    cell: 'title',
                    render: (point) => time(point.start, data.metadata.offset_minutes),
                  },
                  ...metricKeys.map((key) => ({
                    key,
                    header: metricLabel(key, t),
                    mobileLabel: metricLabel(key, t),
                    cell: 'meta' as const,
                    align: 'num' as const,
                    render: (point: (typeof data.data)[number]) => (
                      <CreditNumber value={displayAmount(point.metrics[key])} />
                    ),
                  })),
                ]}
              />
            </Fold>
          </>
        )}
      </div>
    </>
  );
}

function ChannelDetails({
  filter,
  select,
}: {
  readonly filter: AuditFilter;
  readonly select: (kind: string, channel: string) => void;
}) {
  const t = useEconomyText(),
    session = useAdminSession();
  const q = useQuery<Awaited<ReturnType<typeof getChannels>>>({
    queryKey: ['admin', session.data?.admin.username, 'economy-channels', filter],
    placeholderData: (previous, query) =>
      query &&
      query.queryKey[1] === session.data?.admin.username &&
      (query.queryKey[3] as AuditFilter).asset === filter.asset
        ? previous
        : undefined,
    queryFn: ({ signal }) => getChannels(filter, signal),
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.metadata.coverage.status === 'catching_up' ? 1000 : false,
  });
  const data = useRetainedQueryData(q, [
    'admin',
    session.data?.admin.username,
    'economy-channels',
    filter.asset,
  ]);
  if (data === undefined)
    return q.error ? (
      <AuditErrorState error={q.error} onRetry={() => void q.refetch()} />
    ) : (
      <LoadingState />
    );
  return (
    <>
      <QueryFeedback query={{ ...q, data, retained: q.data === undefined }} quietRefetch />
      <div className="nb-stack" aria-busy={q.isFetching}>
        {q.error ? <AuditErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
        <Coverage meta={data.metadata} compact />
        <DataTable
          caption={t('点击渠道查看对应分录', 'Open a channel to inspect its ledger entries')}
          rows={data.data}
          rowKey={(channel) => `${channel.kind}/${channel.source_type}/${channel.channel}`}
          columns={[
            {
              key: 'channel',
              header: t('渠道 / 操作', 'Channel / operation'),
              cell: 'title',
              render: (channel) => (
                <>
                  <Button variant="secondary" onClick={() => select(channel.kind, channel.channel)}>
                    {channelLabel(channel.channel, t)}
                  </Button>
                  <span className="nb-sub">
                    <code>{channel.kind}</code>
                    {!channel.known ? t('未分类', 'Unclassified') : null}
                  </span>
                </>
              ),
            },
            ...metricKeys.map((key) => ({
              key,
              header: metricLabel(key, t),
              mobileLabel: metricLabel(key, t),
              cell: 'meta' as const,
              align: 'num' as const,
              render: (channel: (typeof data.data)[number]) => (
                <CreditNumber value={displayAmount(channel.metrics[key])} />
              ),
            })),
            {
              key: 'operations',
              header: t('操作数', 'Operations'),
              mobileLabel: t('操作数', 'Operations'),
              cell: 'meta',
              align: 'num',
              render: (channel) => channel.metrics.operations,
            },
          ]}
        />
        {data.data.length === 0 && data.metadata.coverage.status !== 'catching_up' && (
          <EmptyState
            title={t('该区间没有账本操作', 'No ledger operations in this interval')}
            body={t(
              '可调整上方起止时间或资产类型查看其他记录。',
              'Adjust the time range or asset filter above to inspect other activity.',
            )}
          />
        )}
      </div>
    </>
  );
}

function LedgerDetails({ filter }: { readonly filter: AuditFilter }) {
  const t = useEconomyText(),
    session = useAdminSession();
  const [cursors, setCursors] = useState<string[]>([]);
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const cursor = cursors.at(-1);
  const q = useQuery<Awaited<ReturnType<typeof getOperations>>>({
    queryKey: ['admin', session.data?.admin.username, 'economy-operations', filter, cursor],
    placeholderData: (previous, query) =>
      query &&
      query.queryKey[1] === session.data?.admin.username &&
      (query.queryKey[3] as AuditFilter).asset === filter.asset
        ? previous
        : undefined,
    queryFn: ({ signal }) => getOperations({ ...filter, cursor }, signal),
    retry: false,
  });
  const data = useRetainedQueryData(q, [
    'admin',
    session.data?.admin.username,
    'economy-operations',
    filter.asset,
  ]);
  if (data === undefined)
    return q.error ? (
      <AuditErrorState error={q.error} onRetry={() => void q.refetch()} />
    ) : (
      <LoadingState />
    );
  return (
    <>
      <QueryFeedback query={{ ...q, data, retained: q.data === undefined }} />
      <div className="nb-stack" aria-busy={q.isFetching}>
        {q.error ? <AuditErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
        <Coverage meta={data.metadata} compact />
        {data.data.length > 0 && (
          <div className="nb-actions">
            {[true, false].map((open) => (
              <Button
                key={String(open)}
                variant="secondary"
                size="sm"
                onClick={() =>
                  setOpenMap((prev) =>
                    Object.fromEntries([
                      ...Object.entries(prev),
                      ...data.data.map((row) => [row.id, open] as const),
                    ]),
                  )
                }
              >
                {open ? t('展开本页', 'Expand this page') : t('收起本页', 'Collapse this page')}
              </Button>
            ))}
          </div>
        )}
        <p className="nb-small nb-muted">
          {t(
            '每页最多100笔；每个币种的分录独立展示。',
            'Up to 100 operations per page; each asset is shown separately.',
          )}{' '}
          {t('本次翻页固定于账本水位', 'Pagination is anchored at ledger watermark')}{' '}
          {data.anchor_seq}.
        </p>
        {data.data.map((o) => (
          <Fold
            key={o.id}
            plain
            lazy={false}
            className="audit-operation"
            open={Boolean(openMap[o.id])}
            onOpenChange={(next) => setOpenMap((prev) => ({ ...prev, [o.id]: next }))}
            title={
              <>
                {time(o.created_at, data.metadata.offset_minutes)} ·{' '}
                {channelLabel(o.classification.channel, t)} · <code>{o.kind}</code> · #{o.ledger_seq}
                {' · '}
                {t('用户', 'Users')}{' '}
                {Array.from(
                  new Set(o.entries.flatMap((entry) => (entry.user_id ? [entry.user_id] : []))),
                ).join(', ') || '—'}
                {' · '}
                {t('用户净变动', 'Net user change')}{' '}
                {displayAmount(
                  String(
                    o.entries
                      .filter(
                        (entry) => entry.account_kind === 'user' && entry.asset === filter.asset,
                      )
                      .reduce((sum, entry) => sum + BigInt(entry.delta), 0n),
                  ),
                )}{' '}
                {assetLabel(filter.asset, t)}
              </>
            }
          >
            <p>
              <code>{o.id}</code> · {o.source_type}: <code>{o.source_id}</code>
            </p>
            <DataTable
              caption={t('分录', 'Ledger')}
              rows={o.entries}
              rowKey={(entry) => String(o.entries.indexOf(entry))}
              columns={[
                {
                  key: 'asset',
                  header: t('资产', 'Asset'),
                  cell: 'title',
                  render: (entry) => assetLabel(entry.asset, t),
                },
                {
                  key: 'account',
                  header: t('账户', 'Account'),
                  mobileLabel: t('账户', 'Account'),
                  cell: 'meta',
                  render: (entry) => entry.account_kind,
                },
                {
                  key: 'user',
                  header: t('用户', 'User'),
                  mobileLabel: t('用户', 'User'),
                  cell: 'meta',
                  render: (entry) =>
                    entry.user_id ? (
                      <Link to={'/users?user=' + entry.user_id}>{entry.user_id}</Link>
                    ) : entry.account_kind === 'user' ? (
                      t('已去身份', 'Deidentified')
                    ) : (
                      '—'
                    ),
                },
                {
                  key: 'delta',
                  header: t('变动', 'Delta'),
                  mobileLabel: t('变动', 'Delta'),
                  cell: 'meta',
                  align: 'num',
                  render: (entry) => <CreditNumber value={displayAmount(entry.delta)} />,
                },
              ]}
            />
          </Fold>
        ))}
        {data.data.length === 0 && (
          <EmptyState
            title={t('该区间没有账本操作', 'No ledger operations in this interval')}
            body={t(
              '可调整上方起止时间或切换渠道查看其他记录。',
              'Adjust the time range or channel filter above to inspect other activity.',
            )}
          />
        )}
        <SimplePager
          disabled={q.isFetching}
          page={cursors.length + 1}
          hasMore={q.data !== undefined && Boolean(data.next_cursor)}
          onPrev={() => setCursors((v) => v.slice(0, -1))}
          onNext={() => {
            if (data.next_cursor) setCursors((v) => [...v, data.next_cursor!]);
          }}
          labels={{ previous: t('上一页', 'Previous'), next: t('下一页', 'Next') }}
        />
      </div>
    </>
  );
}

const linkableChannels: Readonly<Record<string, string>> = {
  reward_grant: 'admin',
  admin_user_adjustment: 'admin',
  admin_pool_adjustment: 'admin',
  account_delete_zero: 'account',
  checkin_award: 'checkin',
  anti_abuse_penalty: 'penalty',
  welfare_claim: 'welfare',
  thursday_contribution: 'thursday',
  thursday_payout: 'thursday',
  thursday_finalize: 'thursday',
  forward_reserve: 'api',
  forward_settle: 'api',
  forward_release: 'api',
  charity_reserve: 'charity',
  charity_settle: 'charity',
  charity_release: 'charity',
  donor_reward: 'donation',
  fishing_reserve: 'fishing',
  fishing_settle: 'fishing',
  fishing_release: 'fishing',
  linklink_entry: 'linklink',
  rps_queue_reserve: 'rps',
  rps_queue_release: 'rps',
  rps_session_start: 'rps',
  rps_round_cut: 'rps',
  rps_terminal: 'rps',
  blackjack_reserve: 'blackjack',
  blackjack_settle: 'blackjack',
  blackjack_release: 'blackjack',
  bluewhale_ticket: 'bluewhale',
  bluewhale_refund: 'bluewhale',
  bluewhale_reward: 'bluewhale',
  catch_ticket: 'steadycatch',
  catch_refund: 'steadycatch',
  catch_reward: 'steadycatch',
  game_onboarding_reward: 'onboarding',
  activity_loan: 'loan',
  activity_exchange: 'picture_book',
  image_reserve: 'picture_book',
  image_settle: 'picture_book',
  image_refund: 'picture_book',
  image_delete_finalize: 'picture_book',
  inactivity_decay: 'inactivity',
  fatfish_unlock: 'fat_fish',
  fatfish_ticket: 'fat_fish',
  fatfish_reward: 'fat_fish',
  fatfish_refund: 'fat_fish',
  whale_haven_feed_purchase: 'whale_haven',
  whale_haven_exchange: 'whale_haven',
  lake_entry: 'lake_notes',
  lake_exchange: 'lake_notes',
  lake_collection_reward: 'lake_notes',
  gacha_ticket_purchase: 'gacha',
  gacha_theme_reward: 'gacha',
};
const duelAuditKinds = new Set([
  'duel_queue_reserve',
  'duel_queue_release',
  'duel_session_start',
  'duel_terminal',
  'ai_ticket',
  'ai_terminal',
]);
function publicDrill(kind: string, channel: string) {
  return (
    (Object.hasOwn(linkableChannels, kind) && linkableChannels[kind] === channel) ||
    (duelAuditKinds.has(kind) &&
      ['rps', 'bidding', 'likes', 'gwent', 'unclassified'].includes(channel))
  );
}
function readAuditFilter(params: URLSearchParams, defaults: AuditFilter): AuditFilter {
  const one = (key: string) => (params.getAll(key).length === 1 ? params.get(key) : null);
  const asset = assets.find((asset) => asset === one('asset')) ?? defaults.asset;
  const bucket = one('bucket') === 'day' ? 'day' : 'hour';
  const bounds = [one('from'), one('to')].map((value) =>
    value && /^\d{1,12}$/.test(value) ? Number(value) : NaN,
  );
  const [from, to] = bounds;
  const valid =
    from >= 0 &&
    to > from &&
    to <= 253402300799 &&
    to - from <= (bucket === 'day' ? 366 : 31) * 86400;
  const kind = one('kind'),
    channel = one('channel');
  return {
    asset,
    bucket,
    from: valid ? from : defaults.from,
    to: valid ? to : defaults.to,
    ...(kind && channel && publicDrill(kind, channel) ? { kind, channel } : {}),
  };
}
export function EconomyAuditPage() {
  const t = useEconomyText(),
    session = useAdminSession();
  const [params, setParams] = useSearchState();
  const [defaults] = useState<AuditFilter>(() => {
    const to = Math.floor(Date.now() / 1000) + 1;
    return { asset: 'general', from: to - 86400, to, bucket: 'hour' };
  });
  const location = useLocation();
  const account = session.data?.admin.username;
  const filter = useMemo(() => {
    const parsed = readAuditFilter(params, defaults);
    const drill = location.state?.economyDrill;
    if (
      !parsed.kind &&
      account &&
      drill?.account === account &&
      typeof drill.kind === 'string' &&
      typeof drill.channel === 'string'
    )
      return { ...parsed, kind: drill.kind, channel: drill.channel };
    return parsed;
  }, [params, defaults, account, location.state]);
  const rawView = params.getAll('view').length === 1 ? params.get('view') : null;
  const view: View = rawView === 'channels' || rawView === 'operations' ? rawView : 'series';
  const setView = (value: View) =>
    setParams((previous) => {
      previous.set('view', value);
      return previous;
    });
  const setFilter = (
    value: AuditFilter | ((current: AuditFilter) => AuditFilter),
    targetView?: View,
  ) => {
    const next = typeof value === 'function' ? value(filter) : value;
    const linkable = Boolean(next.kind && next.channel && publicDrill(next.kind, next.channel));
    const economyDrill =
      next.kind && next.channel && !linkable
        ? { account, kind: next.kind, channel: next.channel }
        : undefined;
    setParams(
      (previous) => {
        if (targetView) previous.set('view', targetView);
        for (const key of ['asset', 'bucket', 'from', 'to'] as const)
          previous.set(key, String(next[key]));
        previous.delete('kind');
        previous.delete('channel');
        if (linkable) {
          previous.set('kind', next.kind!);
          previous.set('channel', next.channel!);
        }
        return previous;
      },
      { state: { ...location.state, economyDrill } },
    );
  };
  const [draft, setDraft] = useState(filter),
    [invalid, setInvalid] = useState(false),
    [refreshing, setRefreshing] = useState(false);
  const [fromInput, setFromInput] = useState(() => createTimeDraft(filter.from, 'second'));
  const [toInput, setToInput] = useState(() => createTimeDraft(filter.to, 'second'));
  const filterSeed = JSON.stringify(filter);
  const [seed, setSeed] = useState(filterSeed);
  if (seed !== filterSeed) {
    setSeed(filterSeed);
    setDraft(filter);
    setFromInput(createTimeDraft(filter.from, 'second'));
    setToInput(createTimeDraft(filter.to, 'second'));
    setInvalid(false);
  }
  const summary = useQuery<Awaited<ReturnType<typeof getSummary>>>({
    queryKey: ['admin', session.data?.admin.username, 'economy-summary', filter],
    placeholderData: (previous, query) =>
      query &&
      query.queryKey[1] === session.data?.admin.username &&
      (query.queryKey[3] as AuditFilter).asset === filter.asset
        ? previous
        : undefined,
    queryFn: ({ signal }) => getSummary(filter, signal),
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.metadata.coverage.status === 'catching_up' ? 1000 : false,
  });
  const summaryData = useRetainedQueryData(summary, [
    'admin',
    session.data?.admin.username,
    'economy-summary',
    filter.asset,
  ]);
  const from = timeDraftValue(fromInput),
    to = timeDraftValue(toInput);
  const offset = fromInput.siteOffsetMinutes;
  const ready =
    typeof from === 'number' &&
    typeof to === 'number' &&
    offset !== null &&
    toInput.siteOffsetMinutes === offset;
  function apply(next = draft) {
    if (!ready) return;
    const step = next.bucket === 'hour' ? 3600 : 86400;
    const count =
      Math.floor((to - 1 + offset * 60) / step) - Math.floor((from + offset * 60) / step) + 1;
    if (to <= from || count > (next.bucket === 'hour' ? 744 : 366)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setFilter({ ...filter, ...next, from, to });
  }
  return (
    <div className="page economy-audit">
      <PageHeader
        title={t('积分体系审计', 'Credit economy audit')}
        description={t(
          '分别查看发行、回收、用户收支和库存；不同资产不会相加。',
          'Inspect issuance, retirement, user flows and stock separately for each asset.',
        )}
      />
      <Panel>
        <PanelBody>
          <div className="nb-stack nb-stack--sm">
            <div className="economy-audit__presets">
              <div className="nb-actions">
                {[1, 7, 30].map((days) => (
                  <Button
                    key={days}
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const to = Math.floor(Date.now() / 1000) + 1;
                      setFilter({
                        ...filter,
                        from: to - days * 86400,
                        to,
                        bucket: days === 1 ? 'hour' : 'day',
                      });
                    }}
                  >
                    {t('最近 ' + days + ' 天', 'Last ' + days + ' days')}
                  </Button>
                ))}
              </div>
              <TimeContextNotice station="admin" />
            </div>
            <FilterBar
              query={{
                data: summaryData,
                error: summary.error,
                retained: summary.data === undefined && summaryData !== undefined,
                isFetching: summary.isFetching && (summary.isPlaceholderData || refreshing),
              }}
              activeCount={Number(filter.asset !== 'general') + Number(filter.bucket !== 'hour')}
              onSubmit={() => apply()}
              onReset={() => {
                const to = Math.floor(Date.now() / 1000) + 1;
                const next: AuditFilter = {
                  asset: 'general',
                  from: to - 86400,
                  to,
                  bucket: 'hour',
                };
                setDraft(next);
                setFilter(next);
                setFromInput(createTimeDraft(next.from, 'second'));
                setToInput(createTimeDraft(next.to, 'second'));
                setInvalid(false);
              }}
              search={
                <>
                  <Field size="short" label={t('资产', 'Asset')}>
                    {(props) => (
                      <select
                        {...props}
                        value={draft.asset}
                        onChange={(e) => {
                          const next = { ...draft, asset: e.target.value as AuditFilter['asset'] };
                          setDraft(next);
                          apply(next);
                        }}
                      >
                        {assets.map((a) => (
                          <option value={a} key={a}>
                            {assetLabel(a, t)}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                  <Field label={t('开始', 'From')}>
                    {(props) => (
                      <TimeInput
                        {...props}
                        station="admin"
                        showZoneHint={false}
                        draft={fromInput}
                        onChange={setFromInput}
                        required
                      />
                    )}
                  </Field>
                  <Field label={t('结束（不含）', 'To (exclusive)')}>
                    {(props) => (
                      <TimeInput
                        {...props}
                        station="admin"
                        showZoneHint={false}
                        draft={toInput}
                        onChange={setToInput}
                        required
                      />
                    )}
                  </Field>
                  <Field size="short" label={t('分时粒度', 'Bucket')}>
                    {(props) => (
                      <select
                        {...props}
                        value={draft.bucket}
                        onChange={(e) => {
                          const next = {
                            ...draft,
                            bucket: e.target.value as AuditFilter['bucket'],
                          };
                          setDraft(next);
                          apply(next);
                        }}
                      >
                        <option value="hour">{t('小时（最多744个）', 'Hour (up to 744)')}</option>
                        <option value="day">{t('日（最多366个）', 'Day (up to 366)')}</option>
                      </select>
                    )}
                  </Field>
                </>
              }
            />
            {invalid && (
              <p role="alert">
                {t(
                  '请检查时间区间；较长区间请按日分段查询。',
                  'Check the range; use daily buckets and separate ranges for longer periods.',
                )}
              </p>
            )}
          </div>
        </PanelBody>
      </Panel>
      <Panel>
        <PanelHead
          title={assetLabel(filter.asset, t)}
          actions={
            <Button
              variant="secondary"
              size="sm"
              disabled={summary.isFetching}
              onClick={() => {
                setRefreshing(true);
                void summary.refetch().finally(() => setRefreshing(false));
              }}
            >
              {t('刷新库存', 'Refresh stock')}
            </Button>
          }
        />
        <PanelBody>
          <div className="nb-stack" aria-busy={summary.isFetching && summaryData !== undefined}>
            {summary.error && summaryData ? (
              <AuditErrorState error={summary.error} onRetry={() => void summary.refetch()} />
            ) : null}
            {summary.isPending && !summaryData ? (
              <LoadingState />
            ) : summary.error && !summaryData ? (
              <AuditErrorState error={summary.error} onRetry={() => void summary.refetch()} />
            ) : summaryData ? (
              <>
                <Coverage meta={summaryData.metadata} />
                {summaryData.metadata.coverage.status !== 'catching_up' && (
                  <>
                    <h3>{t('所选区间收支', 'Selected interval flows')}</h3>
                    <MetricCards metrics={summaryData.flows} />
                    <Stock summary={summaryData} />
                  </>
                )}
              </>
            ) : null}
          </div>
        </PanelBody>
      </Panel>
      <Panel>
        <PanelBody>
          <Tabs
            label={t('审计视图', 'Audit view')}
            value={view}
            onChange={setView}
            tabs={[
              { value: 'series', label: t('趋势', 'Trends') },
              { value: 'channels', label: t('渠道', 'Channels') },
              { value: 'operations', label: t('分录', 'Ledger') },
            ]}
          >
            <div className="audit-actions">
              {filter.kind && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setFilter((v) => ({ ...v, kind: undefined, channel: undefined }))}
                >
                  {t('清除操作筛选', 'Clear operation filter')}:{' '}
                  {channelLabel(filter.channel ?? filter.kind, t)}
                </Button>
              )}
            </div>
            {view === 'series' ? (
              <Trend filter={filter} />
            ) : view === 'channels' ? (
              <ChannelDetails
                filter={filter}
                select={(kind, channel) =>
                  setFilter((v) => ({ ...v, kind, channel }), 'operations')
                }
              />
            ) : (
              <LedgerDetails key={JSON.stringify(filter)} filter={filter} />
            )}
          </Tabs>
        </PanelBody>
      </Panel>
    </div>
  );
}
