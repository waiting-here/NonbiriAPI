import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router';
import { queryPath } from '@shared/operations/api';
import { Card, ErrorState } from '@shared/components/States';
import { DataTable, Fold, Note } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import { TaskScans } from './TaskScans';
import { RequestView } from './RequestView';
import { riskAPI, type Request, type SharedIP, type UserIPs } from './api';
import { kindLabel, queryOptions, useStamp, type Scope } from './reviewScope';
import { validAccount, type Inspect } from './auditWindow';

export function Clients({ inspect, ...scope }: Scope & { inspect: Inspect }) {
  return (
    <TaskScans<Request>
      {...scope}
      kind="client_hits"
      renderRows={(rows, period) =>
        rows.map((item) => (
          <RequestView
            key={item.log_id}
            scope={scope}
            item={item}
            inspect={inspect}
            period={period}
          />
        ))
      }
    />
  );
}
function useIPStamp() {
  const stamp = useStamp();
  // Balancing two dates in one cell can move AM or PM onto the next line.
  return (seconds: number | null) => stamp(seconds).replace(/ (?=[AP]M$)/, '\u00a0');
}

function observedRange(first: string, last: string) {
  return first === last ? first : first + ' – ' + last;
}

export function IPs({ inspect, ...scope }: Scope & { inspect: Inspect }) {
  const { t } = useTranslation();
  const stamp = useIPStamp();
  const { c } = scope;
  const config = useQuery({
    queryKey: ['risk', scope.role, scope.scopeKey, 'config'],
    queryFn: ({ signal }) => riskAPI(scope.role).config(signal),
    ...queryOptions,
  });
  return (
    <div className="nb-stack">
      <div className="review-association-note">
        <p>{c.ipHelp}</p>
        {config.data && (
          <p>
            {t('common.audit.newSharedIPThreshold', { count: config.data.shared_ip_users })}{' '}
            {t('common.audit.sharedIPDefaultWindow', { hours: config.data.shared_ip_hours })}
          </p>
        )}
        {config.error && <ErrorState error={config.error} onRetry={() => void config.refetch()} />}
      </div>
      <TaskScans<SharedIP>
        {...scope}
        kind="shared_ips"
        renderRows={(items, period) =>
          items.map((ip) => (
            <Card key={ip.ip} className="review-ip">
              <div className="review-section-line">
                <h3 className="mono audit-ip-address">{ip.ip}</h3>
                <span>
                  {t('common.audit.distinctDiscord')}: {formatCount(ip.users).display} · {c.count}:{' '}
                  {formatCount(ip.requests).display} ·{' '}
                  {observedRange(stamp(ip.first_seen), stamp(ip.last_seen))}
                </span>
              </div>
              <DataTable
                rows={ip.associations}
                caption={c.related}
                rowKey={(row) => row.user_id + row.call_kind}
                columns={[
                  {
                    key: 'account',
                    header: c.user,
                    cell: 'title',
                    render: (row) => (
                      <button
                        type="button"
                        data-review-id={row.user_id}
                        aria-label={`${c.inspect} · ${c.user} ${row.user_id}`}
                        className="nb-btn nb-btn--secondary nb-btn--sm"
                        onClick={(event) =>
                          inspect(row.user_id, event.currentTarget, {
                            ...period,
                            kind: row.call_kind,
                          })
                        }
                      >
                        {row.user_id}
                      </button>
                    ),
                  },
                  {
                    key: 'kind',
                    header: c.kind,
                    cell: 'meta',
                    mobileLabel: c.kind,
                    render: (row) => kindLabel(row.call_kind, c),
                  },
                  {
                    key: 'count',
                    header: c.count,
                    cell: 'meta',
                    align: 'num',
                    mobileLabel: c.count,
                    render: (row) => formatCount(row.requests).display,
                  },
                  {
                    key: 'dispatched',
                    header: c.dispatched,
                    cell: 'meta',
                    align: 'num',
                    mobileLabel: c.dispatched,
                    render: (row) => formatCount(row.dispatched).display,
                  },
                  {
                    key: 'refused',
                    header: c.rejected,
                    cell: 'meta',
                    align: 'num',
                    mobileLabel: c.rejected,
                    render: (row) => formatCount(row.rejected).display,
                  },
                  {
                    key: 'window',
                    header: c.from + ' / ' + c.to,
                    cell: 'meta',
                    mobileLabel: c.from + ' / ' + c.to,
                    render: (row) => observedRange(stamp(row.first_seen), stamp(row.last_seen)),
                  },
                ]}
              />
              {ip.associations_truncated && <p>{c.partialAssociations}</p>}
            </Card>
          ))
        }
      />
    </div>
  );
}
export function UserIPWindows({
  userID,
  inspect,
  ...scope
}: Scope & { userID?: string; inspect: Inspect }) {
  const location = useLocation();
  const state = { returnTo: location.pathname + location.search };
  const { t } = useTranslation();
  const stamp = useIPStamp();
  if (userID !== undefined && !validAccount(userID)) {
    return <Note tone="bad">{t('common.audit.invalidTargetUser')}</Note>;
  }
  if (userID !== undefined) {
    return (
      <div className="nb-stack">
        <Note>{t('common.audit.userIPHistoryHelp')}</Note>
        <TaskScans<SharedIP>
          {...scope}
          kind="user_ips"
          userID={userID}
          renderRows={(items) =>
            items.map((item) => (
              <Card key={item.ip} className="review-ip">
                <h3 className="mono audit-ip-address">{item.ip}</h3>
                <dl className="nb-facts nb-facts--inline">
                  <dt>{scope.c.count}</dt>
                  <dd>{formatCount(item.requests).display}</dd>
                  <dt>{scope.c.first}</dt>
                  <dd>{stamp(item.first_seen)}</dd>
                  <dt>{scope.c.last}</dt>
                  <dd>{stamp(item.last_seen)}</dd>
                </dl>
                <DataTable
                  caption={t('common.audit.ipCalls')}
                  rows={item.associations}
                  rowKey={(row) => row.call_kind}
                  columns={[
                    {
                      key: 'kind',
                      header: scope.c.kind,
                      cell: 'title',
                      render: (row) => kindLabel(row.call_kind, scope.c),
                    },
                    {
                      key: 'count',
                      header: scope.c.count,
                      cell: 'meta',
                      mobileLabel: scope.c.count,
                      align: 'num',
                      render: (row) => formatCount(row.requests).display,
                    },
                    {
                      key: 'dispatched',
                      header: scope.c.dispatched,
                      cell: 'meta',
                      mobileLabel: scope.c.dispatched,
                      align: 'num',
                      render: (row) => formatCount(row.dispatched).display,
                    },
                    {
                      key: 'rejected',
                      header: scope.c.rejected,
                      cell: 'meta',
                      mobileLabel: scope.c.rejected,
                      align: 'num',
                      render: (row) => formatCount(row.rejected).display,
                    },
                  ]}
                />
                {scope.canReadLogs && (
                  <Link
                    state={state}
                    to={queryPath(scope.role === 'admin' ? '/logs' : '/steward', {
                      tab: scope.role === 'steward' ? 'logs' : undefined,
                      user_id: userID,
                      from: item.first_seen,
                      to: item.last_seen + 1,
                    })}
                  >
                    {t('common.audit.openLogs')}
                  </Link>
                )}
              </Card>
            ))
          }
        />
      </div>
    );
  }
  return (
    <div className="nb-stack">
      <p>{t('common.audit.userIPsHelp')}</p>
      <TaskScans<UserIPs>
        {...scope}
        kind="user_ips"
        renderRows={(items, period) =>
          items.map((item) => (
            <Card key={item.discord_id} className="review-ip">
              <h2>
                {t('common.history.discord')}: {item.discord_id}
              </h2>
              <p>
                {t('common.audit.ipPeak', { count: item.peak })} · {stamp(item.window_from)} —{' '}
                {stamp(item.window_to)}
              </p>
              <DataTable
                caption={t('common.audit.userIPsHelp')}
                rows={item.accounts}
                rowKey={(account) => `${account.user_id}:${account.call_kind}`}
                columns={[
                  {
                    key: 'account',
                    header: t('common.history.originalAccount'),
                    cell: 'title',
                    render: (account) => (
                      <button
                        type="button"
                        className="nb-btn nb-btn--secondary nb-btn--sm"
                        data-review-id={account.user_id}
                        aria-label={`${scope.c.inspect} · ${scope.c.user} ${account.user_id}`}
                        onClick={(event) =>
                          inspect(account.user_id, event.currentTarget, {
                            ...period,
                            kind: account.call_kind,
                          })
                        }
                      >
                        {account.user_id}
                      </button>
                    ),
                  },
                  {
                    key: 'kind',
                    header: scope.c.kind,
                    cell: 'meta',
                    mobileLabel: scope.c.kind,
                    render: (account) => kindLabel(account.call_kind, scope.c),
                  },
                  {
                    key: 'count',
                    header: scope.c.count,
                    cell: 'meta',
                    mobileLabel: scope.c.count,
                    align: 'num',
                    render: (account) => formatCount(account.requests).display,
                  },
                  {
                    key: 'dispatched',
                    header: scope.c.dispatched,
                    cell: 'meta',
                    mobileLabel: scope.c.dispatched,
                    align: 'num',
                    render: (account) => formatCount(account.dispatched).display,
                  },
                  {
                    key: 'rejected',
                    header: scope.c.rejected,
                    cell: 'meta',
                    mobileLabel: scope.c.rejected,
                    align: 'num',
                    render: (account) => formatCount(account.rejected).display,
                  },
                  {
                    key: 'window',
                    header: `${scope.c.from} / ${scope.c.to}`,
                    cell: 'meta',
                    mobileLabel: `${scope.c.from} / ${scope.c.to}`,
                    render: (account) =>
                      observedRange(stamp(account.first_seen), stamp(account.last_seen)),
                  },
                  ...(scope.canReadLogs
                    ? [
                        {
                          key: 'logs',
                          header: t('common.operations.logs.presentation.actions'),
                          cell: 'action' as const,
                          render: (account: UserIPs['accounts'][number]) => (
                            <Link
                              state={state}
                              to={queryPath(scope.role === 'admin' ? '/logs' : '/steward', {
                                tab: scope.role === 'steward' ? 'logs' : undefined,
                                user_id: account.user_id,
                                from: item.window_from,
                                to: item.window_to + 1,
                              })}
                            >
                              {t('common.audit.openLogs')}
                            </Link>
                          ),
                        },
                      ]
                    : []),
                ]}
              />
              <Fold title={t('common.audit.windowIPs')} plain lazy>
                <ul>
                  {item.ips.map((ip, index) => (
                    <li key={index} className="mono">
                      {ip}
                    </li>
                  ))}
                </ul>
              </Fold>
              {item.ips_truncated || item.accounts_truncated ? (
                <p>{t('common.audit.windowTruncated')}</p>
              ) : null}
            </Card>
          ))
        }
      />
    </div>
  );
}
