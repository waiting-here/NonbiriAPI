import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { cleanupPath, hasPeriodCoverage, rangeLabel } from '../features/economyaudit/flow';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { stationSessionWrite } from '@shared/charityManagement';
import { useRetainedQueryData } from '@shared/query/useRetainedQueryData';
import { ApiError } from '@shared/query/http';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { Button, Panel, PanelBody, Tabs } from '@shared/components/ui';
import { ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { formatCount } from '@shared/utils/formatNumber';
import { useAdminSession } from '../data';
import { getChannels, getSeries, getSummary, type Metadata } from '../features/economyaudit/api';
import {
  assetLabel,
  channelLabel,
  reasonLabel,
  useEconomyText,
} from '../features/economyaudit/copy';
import { useAuditAddress } from '../features/economyaudit/useAuditAddress';
import { PeriodPicker, RepairAuditLink } from '../features/economyaudit/PeriodPicker';
import { AuditErrorState, Coverage } from '../features/economyaudit/AuditParts';
import { Overview, Stock } from '../features/economyaudit/Overview';
import { Trend } from '../features/economyaudit/Trend';
import { CreditComparison } from '../features/economyaudit/CreditComparison';
import { ChannelDetails } from '../features/economyaudit/Drivers';
import { Ledger } from '../features/economyaudit/Ledger';
import '../features/economyaudit/economy.css';

// Do not poll indefinitely while the background worker imports a long backlog.
function retryDelay(query: {
  state: { data?: { metadata: Metadata }; dataUpdateCount: number; error: unknown };
}) {
  const { data, dataUpdateCount, error } = query.state;
  return !error && data?.metadata.coverage.status === 'catching_up' && dataUpdateCount < 6
    ? Math.min(5000, 1000 * dataUpdateCount)
    : false;
}

function independentReadAllowed(error: unknown) {
  return (
    !(error instanceof ApiError) ||
    ['invalid_response', 'service_unavailable', 'network_error', 'timeout'].includes(error.code)
  );
}

export function EconomyAuditPage() {
  const t = useEconomyText();
  const { t: copy } = useTranslation();
  const client = useQueryClient();
  const session = useAdminSession();
  const account = session.data?.admin.username;
  const address = useAuditAddress(account);
  const { filter, view, focus, period, update } = address;
  const location = useLocation();
  const [revision, setRevision] = useState(0);
  const tabs = useRef<HTMLDivElement>(null);
  const entering = useRef(false);
  useEffect(() => {
    if (!entering.current) return;
    entering.current = false;
    const active = tabs.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    active?.focus({ preventScroll: true });
    tabs.current?.scrollIntoView?.({ block: 'start' });
  }, [location.key]);

  const ready = !!account && !address.rejected && !address.needsClock;
  const summary = useQuery({
    queryKey: ['admin', account, 'economy-summary', filter],
    queryFn: ({ signal }) => stationSessionWrite(client, 'admin', () => getSummary(filter, signal)),
    staleTime: 0,
    enabled: ready,
    retry: false,
    refetchInterval: retryDelay,
  });
  // A failed replacement can leave an earlier interval visible, but never mix
  // accounts, assets or business scopes and never drill using the new dates.
  const data = useRetainedQueryData(summary, [
    'admin',
    account,
    'economy-summary',
    filter.asset,
    filter.kind,
    filter.channel,
  ]);
  const retained = !!data && (!summary.data || !!summary.error);
  const waiting = data?.metadata.coverage.status === 'catching_up';
  const observed = !!data && hasPeriodCoverage(data);
  const cleanup =
    filter.kind === 'inactivity_decay' && !retained && summary.data
      ? cleanupPath(summary.data.metadata)
      : null;
  const supplement =
    ready &&
    !waiting &&
    !retained &&
    (observed || (!!summary.error && independentReadAllowed(summary.error)));

  // A healthy page uses one report. The independent readers allow investigation
  // if inventory is unavailable or one optional section could not be decoded.
  const trend = useQuery({
    queryKey: ['admin', account, 'economy-series', filter],
    queryFn: ({ signal }) => stationSessionWrite(client, 'admin', () => getSeries(filter, signal)),
    staleTime: 0,
    enabled: supplement && view === 'series' && !data?.trend,
    retry: false,
    refetchInterval: retryDelay,
  });
  const channels = useQuery({
    queryKey: ['admin', account, 'economy-channels', filter],
    queryFn: ({ signal }) =>
      stationSessionWrite(client, 'admin', () => getChannels(filter, signal)),
    staleTime: 0,
    enabled: supplement && view === 'channels' && !data?.channels,
    retry: false,
    refetchInterval: retryDelay,
  });
  const refresh = () => {
    void summary.refetch();
    if (trend.isEnabled) void trend.refetch();
    if (channels.isEnabled) void channels.refetch();
    if (view === 'operations') setRevision((value) => value + 1);
  };
  const rows = data?.channels ?? channels.data?.data;
  const chart = data?.trend ?? trend.data;
  const prior = data?.previous?.channels ?? null;
  const busy = retained || summary.isFetching;
  function drill(kind: string, channel: string, priorOnly: boolean) {
    const previous = priorOnly && data?.previous;
    entering.current = true;
    update(
      { ...filter, kind, channel, ...(previous ? { from: previous.from, to: previous.to } : {}) },
      { view: 'operations', period: previous ? null : period },
    );
  }
  function details() {
    if (!account || (summary.error && !independentReadAllowed(summary.error))) return null;
    if (view === 'operations')
      return (
        <Ledger
          filter={filter}
          initialEntry={address.operation}
          key={JSON.stringify([account, filter, revision, address.operation])}
          showTotals={() => address.switchView('series')}
          showAll={address.clear}
        />
      );
    if (waiting) return null;
    if (view === 'channels' && rows) {
      if (!data?.channels && channels.data?.metadata.coverage.status === 'catching_up')
        return <Coverage meta={channels.data.metadata} />;
      const pair = data?.counterpart;
      const credit = filter.asset === 'general' || filter.asset === 'game' ? filter.asset : null;
      if (pair && credit && data.channels && !focus.single && !focus.channel) {
        return (
          <CreditComparison
            general={credit === 'general' ? rows : pair.channels}
            game={credit === 'game' ? rows : pair.channels}
            asset={credit}
            disabled={busy}
            basis={focus.basis}
            change={(basis) => address.adjust({ ...focus, basis })}
            select={(asset, channel) => {
              entering.current = true;
              address.open({ ...focus, channel, single: true }, asset);
            }}
          />
        );
      }
      return (
        <>
          {pair && credit && (
            <Button
              size="sm"
              variant="link"
              className="audit-comparison-back"
              onClick={() => {
                entering.current = true;
                address.compare();
              }}
            >
              {t('← 返回两种积分对照', '← Compare both currencies')}
            </Button>
          )}
          <ChannelDetails
            rows={rows}
            previous={data?.channels ? prior : null}
            asset={filter.asset}
            busy={busy}
            focus={focus}
            update={address.adjust}
            select={drill}
          />
        </>
      );
    }
    if (view === 'series' && chart) {
      if (chart.metadata.coverage.status === 'catching_up')
        return <Coverage meta={chart.metadata} />;
      return (
        <Trend
          series={chart}
          rows={data?.channels}
          previous={prior}
          busy={busy}
          open={(next) => {
            entering.current = true;
            address.open(next);
          }}
          inspect={(from, to) => {
            entering.current = true;
            address.inspect(from, to);
          }}
        />
      );
    }
    const other = view === 'channels' ? channels : trend;
    if (other.error)
      return <AuditErrorState error={other.error} onRetry={() => void other.refetch()} />;
    return other.isFetching || summary.isFetching ? <LoadingState /> : null;
  }
  if (session.error && (!account || !independentReadAllowed(session.error)))
    return <ErrorState error={session.error} onRetry={() => void session.refetch()} />;
  if (!ready)
    return (
      <div className="page economy-audit">
        <PageHeader title={copy('common.audit.economy')} />
        {address.rejected ? (
          <RepairAuditLink key={location.key} address={address} />
        ) : address.clock.error ? (
          <>
            {independentReadAllowed(address.clock.error) && (
              <p>
                {t(
                  '无法读取站点时间，尚未查询。',
                  'Unable to read site time. No report was requested.',
                )}
              </p>
            )}
            <AuditErrorState
              error={address.clock.error}
              onRetry={() => void address.clock.refetch()}
            />
          </>
        ) : (
          <LoadingState />
        )}
      </div>
    );
  return (
    <div className="page economy-audit">
      <PageHeader title={copy('common.audit.economy')} />
      <Panel>
        <PanelBody>
          <PeriodPicker
            filter={filter}
            period={period}
            update={update}
            refresh={refresh}
            pending={summary.isFetching}
          />
          <div className="audit-row audit-heading">
            <h2>{assetLabel(filter.asset, t)}</h2>
            {!filter.kind && (filter.asset === 'general' || filter.asset === 'game') && (
              <Link className="audit-fund-link" to="/credit-fund">
                {t('平台积分与专款', 'Platform credits and funding')} →
              </Link>
            )}
            {filter.kind && (
              <div className="audit-filter">
                <span>
                  {channelLabel(filter.channel ?? filter.kind, t)} · {reasonLabel(filter.kind, t)}
                </span>
                {cleanup && (
                  <Link to={cleanup}>
                    {cleanup === '/activity-stats#cleanup'
                      ? t('查看近 30 天清理人数', 'Cleanup counts for the last 30 days')
                      : t('查看清理人数', 'View cleanup counts')}{' '}
                    →
                  </Link>
                )}
                <Button size="sm" variant="link" onClick={address.clear}>
                  {t('清除操作筛选', 'Clear operation filter')}
                </Button>
              </div>
            )}
            {data && observed && !retained && !waiting && (
              <span className="audit-entry-count">
                {formatCount(data.flows.operations).display}{' '}
                {t('笔流水', data.flows.operations === '1' ? 'entry' : 'entries')}
              </span>
            )}
          </div>
          <QueryFeedback query={{ ...summary, data, retained }} />
          {summary.error ? (
            <AuditErrorState error={summary.error} onRetry={() => void summary.refetch()} />
          ) : null}
          {data ? (
            retained && view === 'operations' ? (
              <details>
                <summary>
                  {t('上次查询的汇总', 'Previous query totals')} ·{' '}
                  {rangeLabel(data.metadata.from, data.metadata.to, data.metadata.offset_minutes)}
                </summary>
                <Overview summary={data} filtered={!!filter.kind} retained />
              </details>
            ) : (
              <Overview summary={data} filtered={!!filter.kind} retained={retained} />
            )
          ) : summary.isPending ? (
            <LoadingState />
          ) : null}
        </PanelBody>
      </Panel>
      {(!data || observed || waiting || retained) && (
        <div className="audit-detail-area" ref={tabs}>
          <Panel>
            <PanelBody>
              <Tabs
                label={t('审计视图', 'Audit view')}
                value={view}
                onChange={address.switchView}
                tabs={[
                  { value: 'series', label: t('收支走势', 'Trends') },
                  { value: 'channels', label: t('按业务查', 'Channels') },
                  { value: 'operations', label: t('逐笔明细', 'Ledger') },
                ]}
              >
                {details()}
              </Tabs>
            </PanelBody>
          </Panel>
        </div>
      )}
      {data && <Stock summary={data} retained={retained} key={filter.asset} />}
    </div>
  );
}
