import { ReportPeriod } from '../ReportPeriod';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { stationSessionWrite } from '@shared/charityManagement';
import { formatCount } from '@shared/utils/formatNumber';
import { Button, DataTable, Fold } from '@shared/components/ui';
import { LoadingState, EmptyState } from '@shared/components/States';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { SimplePager } from '@shared/operations/SimplePager';
import { useRetainedQueryData } from '@shared/query/useRetainedQueryData';
import { useAdminSession } from '../../data';
import { getOperations, type AuditFilter, type Operations } from './api';
import {
  assetLabel,
  channelLabel,
  accountLabel,
  reasonLabel,
  useEconomyText,
  type Text,
} from './copy';
import { atSite, entryNets, rangeDates } from './flow';
import { AuditErrorState, Figure } from './AuditParts';

type Operation = Operations['data'][number];

function Note({ row }: { row: Operation }) {
  const t = useEconomyText();
  if (!row.note) return null;
  if (row.classification.channel === 'treasury')
    return (
      <p className="audit-note">
        <strong>
          {row.admin_id
            ? t('管理员', 'Administrator') + ' #' + row.admin_id
            : t('管理员操作', 'Administrator action')}
        </strong>{' '}
        · {row.note}
      </p>
    );
  if (row.kind !== 'charity_retirement') return null;
  const b = readBatch(row.note);
  if (!b) return null;
  return (
    <p className="audit-note">
      <strong>
        {formatCount(String(b.calls)).display} {t('笔结算', 'settlements')}
      </strong>
      {' · '}
      {t('正常实收', 'Fees collected')} <Figure value={b.fees_milli} asset="general" />
      {' · '}
      {t('留给平台', 'Kept')} ({b.retain_bp / 100}%){' '}
      <Figure value={b.retained_milli} asset="general" />
      {' · '}
      {t('另收罚金，全额销毁', 'Penalties retired in full')}{' '}
      <Figure value={b.penalty_milli} asset="general" />
    </p>
  );
}

function readBatch(note: string) {
  try {
    const b = JSON.parse(note);
    if (
      ![b.fees_milli, b.penalty_milli, b.retained_milli].every(
        (x) => typeof x === 'string' && /^\d{1,39}$/.test(x),
      ) ||
      !Number.isSafeInteger(b.calls) ||
      !Number.isInteger(b.retain_bp)
    )
      return null;
    return b;
  } catch {
    return null;
  }
}

function activityPoolName(pool: string | undefined, t: Text) {
  if (pool === 'welfare') return t('低保池', 'Welfare pool');
  if (pool === 'thursday') return t('周四池', 'Thursday pool');
}
function Entries({ operation }: { operation: Operation }) {
  const t = useEconomyText();
  return (
    <DataTable
      dense
      caption={t('各账户变动', 'Ledger')}
      rows={operation.entries}
      rowKey={(entry) => String(operation.entries.indexOf(entry))}
      columns={[
        {
          key: 'asset',
          header: t('资产', 'Asset'),
          cell: 'title',
          render: (e) => assetLabel(e.asset, t),
        },
        {
          key: 'account',
          header: t('账户', 'Account'),
          mobileLabel: t('账户', 'Account'),
          cell: 'meta',
          render: (e) =>
            e.reserve
              ? t('预扣账户', 'Reserve')
              : e.account_kind === 'pool' &&
                  (operation.kind.startsWith('fund_') || operation.kind.startsWith('funded_'))
                ? t('专款池', 'Award fund')
                : (activityPoolName(e.pool_type, t) ?? accountLabel(e.account_kind, t)),
        },
        {
          key: 'user',
          header: t('用户', 'User'),
          mobileLabel: t('用户', 'User'),
          cell: 'meta',
          render: (e) =>
            e.user_id ? (
              <Link to={'/users?user=' + e.user_id}>#{e.user_id}</Link>
            ) : e.account_kind === 'user' ? (
              t('已匿名', 'Deidentified')
            ) : (
              '—'
            ),
        },
        {
          key: 'delta',
          header: t('账户变动', 'Account change'),
          mobileLabel: t('账户变动', 'Account change'),
          cell: 'meta',
          align: 'num',
          render: (e) => <Figure asset={e.asset} value={e.delta} signed />,
        },
      ]}
    />
  );
}

function OperationDetails({
  row,
  metadata,
  open,
  toggle,
}: {
  row: Operation;
  metadata: Operations['metadata'];
  open: boolean;
  toggle: (open: boolean) => void;
}) {
  const t = useEconomyText();
  const { asset, offset_minutes } = metadata;
  const ids = [...new Set(row.entries.flatMap((e) => (e.user_id ? [e.user_id] : [])))];
  const { wallet, supply, circulation } = entryNets(row.entries, asset);
  const credits = asset === 'general' || asset === 'game';
  const stake = row.kind === 'fishing_payout' || row.kind === 'blackjack_payout';
  const selected = row.entries.filter((e) => e.asset === asset);
  const cleared = selected.reduce((sum, e) => (e.reserve ? sum - BigInt(e.delta) : sum), 0n);
  const pool = row.kind === 'pool_transfer' ? selected.find((e) => e.pool_type) : undefined;
  const destination = activityPoolName(pool?.pool_type, t);
  const platformLabel = t('平台', 'Platform');
  const treasury = row.classification.channel === 'treasury' || row.kind === 'charity_retirement';
  const platform = selected.reduce(
    (sum, e) => (e.account_kind === 'platform' && !e.reserve ? sum + BigInt(e.delta) : sum),
    0n,
  );
  return (
    <Fold
      plain
      className="audit-operation"
      open={open}
      onOpenChange={toggle}
      title={
        <span className="audit-operation-row">
          <span className="audit-item">
            <span>
              {destination && pool ? (
                BigInt(pool.delta) > 0n ? (
                  platformLabel + ' → ' + destination
                ) : (
                  destination + ' → ' + platformLabel
                )
              ) : (
                <>
                  <span>{channelLabel(row.classification.channel, t)} ·</span>{' '}
                  <span>{reasonLabel(row.kind, t)}</span>
                </>
              )}
            </span>
            <span className="nb-sub">
              {atSite(row.created_at, offset_minutes)} · #{row.ledger_seq}
            </span>
          </span>
          <span className="audit-entry-user">
            {ids.length > 0
              ? t('用户', 'User') +
                ' #' +
                ids[0] +
                (ids.length > 1 ? ' +' + String(ids.length - 1) : '')
              : row.entries.some((e) => e.account_kind === 'user')
                ? t('已匿名用户', 'Former user')
                : t('站内账户', 'Site account')}
          </span>
          <span className="audit-entry-value">
            <span>{treasury ? t('平台', 'Platform') : t('钱包', 'Wallet')}</span>
            <Figure asset={asset} value={treasury ? platform : wallet} signed />
          </span>
          <span className="audit-entry-value">
            <span>{credits ? t('流通', 'Circulation') : t('净发行', 'Net issued')}</span>
            <Figure asset={asset} value={credits ? circulation : supply} signed />
          </span>
        </span>
      }
    >
      {open && (
        <>
          <Note row={row} />
          {credits && (
            <p className="audit-note">
              {stake && (
                <>
                  {t('票款销毁', 'Stake retired')} <Figure value={cleared} asset={asset} /> ·{' '}
                  {t('奖励与抽成', 'Payouts and cuts')}{' '}
                  <Figure value={cleared + supply} asset={asset} /> ·{' '}
                </>
              )}
              {t('净发行', 'Net issued')} <Figure value={supply} asset={asset} signed />
              {!treasury && (
                <>
                  {' '}
                  · {t('平台净入账', 'Net to platform')}{' '}
                  <Figure value={platform} asset={asset} signed />
                </>
              )}
            </p>
          )}
          <Entries operation={row} />
        </>
      )}
      {open && row.entries.some((e) => e.account_kind === 'external' && e.delta !== '0') && (
        <p className="audit-explainer">
          {t(
            '「发行与回收」账户的负数表示发到站内，正数表示从站内收回。',
            'A negative change in the issuance and retirement account adds to supply. A positive change reduces it.',
          )}
        </p>
      )}
      <p className="audit-source">
        <span>
          {t('操作', 'Operation')} <code>{row.kind}</code> · <code>{row.id}</code>
        </span>
        {row.id !== row.source_id && (
          <span>
            {t('来源', 'Source')} <code>{row.source_type}</code> · <code>{row.source_id}</code>
          </span>
        )}
      </p>
      {open && row.id !== row.source_id && row.source_type !== 'operation' && (
        <Fold plain lazy title={t('查看同一来源的流水', 'See related entries')}>
          <SourceHistory row={row} metadata={metadata} />
        </Fold>
      )}
    </Fold>
  );
}

function EntryPage({
  filter,
  locate,
  children,
}: {
  filter: AuditFilter & { related?: string };
  locate?: string;
  children: (data: Operations, pending: boolean) => ReactNode;
}) {
  const t = useEconomyText();
  const client = useQueryClient();
  const session = useAdminSession();
  const account = session.data?.admin.username;
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const listStart = useRef<HTMLDivElement>(null);
  const moveTo = (pages: string[]) => {
    // Keep the open receipt in place if the replacement page fails.
    setCursors(pages);
    listStart.current?.focus({ preventScroll: true });
    listStart.current?.scrollIntoView?.({ block: 'start' });
  };
  const q = useQuery<Operations & { page: number }>({
    queryKey: ['admin', account, 'economy-operations', filter, cursor],
    staleTime: 0,
    enabled: Boolean(account),
    placeholderData: (prev, query) => (query?.queryKey[1] === account ? prev : undefined),
    queryFn: async ({ signal }) => ({
      ...(await stationSessionWrite(client, 'admin', () =>
        getOperations({ ...filter, cursor }, signal),
      )),
      page: cursors.length + 1,
    }),
    retry: false,
  });
  const data = useRetainedQueryData(q, ['admin', account, 'economy-operations', filter]);
  const located = useRef(false);
  useEffect(() => {
    if (!locate || !data || located.current) return;
    const index = data.data.findIndex((row) => row.id === locate);
    if (index < 0) return;
    const summary = listStart.current?.querySelectorAll<HTMLElement>(
      '.audit-lines .audit-operation > summary',
    )[index];
    if (!summary) return;
    located.current = true;
    summary.focus({ preventScroll: true });
    summary.scrollIntoView?.({ block: 'center' });
  }, [locate, data]);
  const retry = <AuditErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!data) return q.error ? retry : <LoadingState />;
  const previous = q.data === undefined || q.isPlaceholderData;
  return (
    <div className="audit-ledger" tabIndex={-1} ref={listStart}>
      <QueryFeedback query={{ ...q, data, retained: q.data === undefined }} />
      {q.error ? retry : null}
      {previous && data.page !== cursors.length + 1 && (
        <p className="audit-explainer" role="status">
          {t(
            '第 ' + (cursors.length + 1) + ' 页尚未加载，仍显示第 ' + data.page + ' 页。',
            'Page ' +
              (cursors.length + 1) +
              ' has not loaded. Still showing page ' +
              data.page +
              '.',
          )}
        </p>
      )}
      {children(data, q.isFetching)}
      {cursors.length > 0 && (
        <Button size="sm" variant="link" disabled={q.isFetching} onClick={() => moveTo([])}>
          {t('回到第一页', 'First page')}
        </Button>
      )}
      <SimplePager
        disabled={q.isFetching}
        page={cursors.length + 1}
        hasMore={!previous && Boolean(data.next_cursor)}
        onPrev={() => moveTo(cursors.slice(0, -1))}
        onNext={() => {
          if (!previous && data.next_cursor) moveTo([...cursors, data.next_cursor]);
        }}
        labels={{ previous: t('上一页', 'Previous'), next: t('下一页', 'Next') }}
      />
    </div>
  );
}

export function Ledger({
  filter,
  initialEntry,
  showTotals,
  showAll,
}: {
  filter: AuditFilter;
  initialEntry?: string;
  showTotals: () => void;
  showAll: () => void;
}) {
  const t = useEconomyText();
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    initialEntry ? { [initialEntry]: true } : {},
  );
  const [selected, setSelected] = useState(initialEntry);
  return (
    <EntryPage
      key={selected ?? 'all'}
      filter={selected ? { ...filter, related: selected } : filter}
      locate={selected}
    >
      {(data, pending) => {
        const detailStart = data.metadata.detail_retained_from;
        const expired = detailStart !== undefined && filter.to <= detailStart;
        const partial = detailStart !== undefined && filter.from < detailStart;
        const setAll = (expanded: boolean) =>
          setOpen(Object.fromEntries(data.data.map((o) => [o.id, expanded])));
        return (
          <>
            <div className="audit-periods">
              <span>
                {t('明细查询范围', 'Ledger range')}{' '}
                <strong>
                  <ReportPeriod
                    dates={rangeDates(
                      data.metadata.from,
                      data.metadata.to,
                      data.metadata.offset_minutes,
                    )}
                  />
                </strong>
              </span>
              {data.metadata.to > data.metadata.snapshot_at + 1 && (
                <span>
                  {t('统计到', 'As of')}{' '}
                  {atSite(data.metadata.snapshot_at, data.metadata.offset_minutes)}
                </span>
              )}
            </div>
            {filter.kind && (
              <div className="audit-row audit-filter">
                <strong>
                  {assetLabel(filter.asset, t)} · {channelLabel(filter.channel ?? filter.kind, t)} ·{' '}
                  {reasonLabel(filter.kind, t)}
                </strong>
                {selected && (
                  <Button size="sm" variant="link" onClick={() => setSelected(undefined)}>
                    {t('查看同类流水', 'View related entries')}
                  </Button>
                )}
                <Button size="sm" variant="link" onClick={showAll}>
                  {t('看本期全部流水', 'All entries for this period')}
                </Button>
              </div>
            )}
            {partial && (
              <div className="audit-retention">
                <p>
                  {expired
                    ? t(
                        '这一段只保留了小时和日汇总。',
                        'Only hourly and daily totals remain for this period.',
                      )
                    : t('只能查到部分明细。', 'Only part of this period has details.')}{' '}
                  {t('能查看的最早时间', 'Details start at')}{' '}
                  {atSite(detailStart, data.metadata.offset_minutes)}
                </p>
                <Button size="sm" variant="link" onClick={showTotals}>
                  {t('查看这段时间的汇总', 'View period totals')}
                </Button>
              </div>
            )}
            {data.data.length > 0 && (
              <div className="audit-row audit-ledger-tools">
                <p className="audit-explainer">
                  {t('本页 ', '')}
                  {formatCount(data.data.length).display}{' '}
                  {t(
                    '笔，最新的在前。本次查询截至全站流水',
                    (data.data.length === 1 ? 'entry' : 'entries') +
                      ' on this page, newest first. Pages include entries through sitewide ID',
                  )}{' '}
                  #{data.anchor_seq}
                  {t('。展开一笔可看各账户的收支。', '. Expand an entry to see each account.')}
                </p>
                <div className="audit-options">
                  <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
                    {t('展开本页', 'Expand this page')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setAll(false)}>
                    {t('收起本页', 'Collapse this page')}
                  </Button>
                </div>
              </div>
            )}
            <div className="audit-lines" aria-busy={pending}>
              {data.data.map((row) => (
                <OperationDetails
                  key={row.id}
                  row={row}
                  metadata={data.metadata}
                  open={Boolean(open[row.id])}
                  toggle={(expanded) => setOpen((last) => ({ ...last, [row.id]: expanded }))}
                />
              ))}
            </div>
            {data.data.length === 0 && !expired && (
              <EmptyState
                title={t('没有匹配的逐笔明细', 'No matching ledger entries')}
                body={t(
                  '可以换个时间范围，或清除操作筛选再查。',
                  'Try another period or clear the operation filter.',
                )}
              />
            )}
          </>
        );
      }}
    </EntryPage>
  );
}

function SourceHistory({ row, metadata }: { row: Operation; metadata: Operations['metadata'] }) {
  const t = useEconomyText();
  const { asset, offset_minutes: offset, snapshot_at: at } = metadata;
  const filter = { asset, bucket: 'day' as const, from: 0, to: at + 1, related: row.id };
  const wallet = t('钱包净变化', 'Wallet change');
  const issued = t('净发行', 'Net issued');
  return (
    <>
      <p className="audit-explainer">
        {t(
          '按来源编号查最近 30 天的同种资产，含当前这笔。页顶的时间和操作筛选在这里不生效。',
          'This includes the selected entry and up to 30 days of entries with the same source and asset. Page filters do not apply here.',
        )}
      </p>
      <EntryPage filter={filter}>
        {(data) => {
          if (data.data.length === 0)
            return <p>{t('这笔流水已不在明细保留期内。', 'This entry is no longer available.')}</p>;
          const items = data.data.map((o) => ({ ...o, ...entryNets(o.entries, asset) }));
          const total = items.reduce((n, o) => n + o.wallet, 0n);
          return (
            <>
              <span>
                {t('本页钱包合计', 'Wallet change on this page')}{' '}
                <Figure value={total} asset={asset} signed />
              </span>
              <DataTable
                dense
                caption={t('同一来源的流水', 'Related entries')}
                rows={items}
                rowKey={(item) => item.id}
                columns={[
                  {
                    key: 'kind',
                    header: t('操作', 'Operation'),
                    cell: 'title',
                    render: (item) => (
                      <span className="audit-item">
                        <span>
                          {reasonLabel(item.kind, t)}{' '}
                          {row.id === item.id && <strong>{t('（当前）', ' (selected)')}</strong>}
                        </span>
                        <span className="nb-sub">
                          {atSite(item.created_at, offset)} · #{item.ledger_seq}
                        </span>
                      </span>
                    ),
                  },
                  {
                    key: 'wallet',
                    header: wallet,
                    mobileLabel: wallet,
                    cell: 'meta',
                    align: 'num',
                    render: (item) => <Figure value={item.wallet} asset={asset} signed />,
                  },
                  {
                    key: 'issued',
                    header: issued,
                    mobileLabel: issued,
                    cell: 'meta',
                    align: 'num',
                    render: (item) => <Figure value={item.supply} asset={asset} signed />,
                  },
                ]}
              />
            </>
          );
        }}
      </EntryPage>
    </>
  );
}
