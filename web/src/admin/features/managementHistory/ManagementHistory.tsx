import { hasOwn } from '@shared/utils/hasOwn';
import { Link, useLocation } from 'react-router';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { useInspectionFocus } from '@shared/components/log/useInspectionFocus';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PageHeader, ErrorState, LoadingState, EmptyState } from '@shared/components/States';
import {
  Button,
  DataTable,
  Sheet,
  Note,
  Panel,
  PanelBody,
  PanelHead,
  Tabs,
} from '@shared/components/ui';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { PagePagination } from '@shared/operations/PagePagination';
import actionTitles from '../../../../../internal/managementlog/action_titles.json';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { validResourceID } from '@shared/utils/identifiers';
import { validOpaqueID } from '@shared/operations/wire';
import { useSearchState } from '@shared/operations/useSearchState';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { pageMetadata } from '@shared/agent/api';
import { AgentTime } from '@shared/agent/AgentParts';
import { formatCount } from '@shared/utils/formatNumber';
import {
  getCleanup,
  getHistory,
  getOperation,
  getOperationItems,
  historyFilterFields as filterFields,
  historyRoot,
  prepareCleanup,
  resumeCleanup,
  startCleanup,
  type CleanupJob,
  type Filter,
  type Group,
  type Operation,
  type PreparedCleanup,
  type Subject,
} from './api';
import { historyReceipt } from '../creditfund/receipt';
import { HistoryFilters } from './HistoryFilters';
import './management-history.css';
import { SnapshotChanges } from './SnapshotChanges';
import { FeatureCopy } from '@shared/i18n/FeatureCopy';
import { snapshotCopy } from '../../i18n/snapshotCopy';

import {
  localSearchParam,
  readHistoryScope,
  needsIndividual,
  type HistoryField,
} from './historyScope';

function OutcomeBadge({ outcome }: { outcome: string }) {
  const { t } = useTranslation();
  const tone =
    outcome === 'succeeded'
      ? 'ok'
      : ['failed', 'rejected'].includes(outcome)
        ? 'bad'
        : ['partial', 'unknown'].includes(outcome)
          ? 'warn'
          : outcome === 'accepted'
            ? 'info'
            : '';
  return (
    <span className={'nb-badge' + (tone ? ' nb-badge--' + tone : '')}>
      {t(`admin.managementHistory.outcomes.${outcome}`, { defaultValue: outcome })}
    </span>
  );
}
// Interactive routes use a path segment as the target kind. Batch and
// background operations can name the same resource with a singular kind.
function targetLink(kind: string, id: string) {
  if (kind === 'credit_fund') return { domain: 'credit-fund', to: '/credit-fund' };
  const resource = kind.replaceAll('-', '_');
  if (
    ['report', 'reports', 'report_case', 'report_cases'].includes(resource) &&
    validOpaqueID(id, 'rpc_')
  )
    return { domain: 'reports', to: '/reports/' + id };
  if (['announcement', 'announcements'].includes(resource) && validOpaqueID(id, 'ann_'))
    return { domain: 'announcements', to: '/announcements/' + id };
  if (!validResourceID(id)) return;
  switch (resource) {
    case 'user':
    case 'users':
    case 'steward':
      return { domain: 'users', to: '/users?user=' + id };
    case 'alert':
    case 'alerts':
    case 'admin_alerts':
      return { domain: 'alerts', to: '/alerts?alert_id=' + id };
    case 'donation':
    case 'donations':
      return { domain: 'donations', to: '/charity?charity_section=donations&donation_id=' + id };
    case 'charity_model':
    case 'charity_models':
      return {
        domain: 'charity-models',
        to: '/charity?charity_section=models&charity_model=' + id,
      };
    case 'charity_price_template':
    case 'charity_price_templates':
      return {
        domain: 'charity-price-templates',
        to: '/charity?charity_section=templates&price_template=' + id,
      };
  }
}
function clearDetail(params: URLSearchParams) {
  params.delete('mh_detail');
  params.delete('mh_items_page');
  params.delete('mh_items_size');
}
function Executor({
  value: { source, actor, authorizer },
}: {
  value: Pick<Operation, 'source' | 'actor' | 'authorizer'>;
}) {
  const { t } = useTranslation();
  const role = (subject: Subject) =>
    t(`admin.managementHistory.roles.${subject.role}`, { defaultValue: subject.role });
  if (source === 'ai_manual')
    return (
      <span>
        {t('admin.managementHistory.aiAuthorized', {
          name: authorizer.name || authorizer.id || '—',
        })}
        {authorizer.role ? <small className="nb-muted"> · {role(authorizer)}</small> : null}
      </span>
    );
  const channel = t(`admin.managementHistory.sources.${source}`, { defaultValue: source });
  if (source === 'ai_auto' || source === 'mainstream_rule') {
    const subject = source === 'ai_auto' ? authorizer : actor;
    const name = subject.name || subject.id;
    return (
      <span className="management-history__executor">
        <span>{channel}</span>
        {name && (
          <small className="nb-muted">
            {source === 'ai_auto'
              ? t('admin.managementHistory.autoOwner', { name })
              : t('admin.managementHistory.ruleDonor', { name })}
          </small>
        )}
      </span>
    );
  }
  const user = targetLink('user', actor.id);
  return (
    <span className="management-history__executor">
      {user ? (
        <Link to={user.to}>{actor.name || actor.id}</Link>
      ) : (
        actor.name || actor.id || t('admin.managementHistory.unidentified')
      )}
      <small className="nb-muted">
        {actor.role ? role(actor) + ' · ' : ''}
        {channel}
      </small>
    </span>
  );
}
function CountDetails({
  value,
}: {
  value: Pick<Operation, 'targets' | 'succeeded' | 'failed' | 'skipped'>;
}) {
  const { t } = useTranslation();
  return (
    <span className="management-history__counts">
      {(['succeeded', 'skipped', 'failed'] as const).map((key) => (
        <span key={key}>
          {t(`admin.managementHistory.counts.${key}`)}{' '}
          <strong>{formatCount(value[key]).display}</strong>
        </span>
      ))}
    </span>
  );
}
function ActionTitle({
  domain,
  action,
  summary,
  target_name,
}: {
  domain: string;
  action: string;
  summary?: string;
  target_name?: string;
}) {
  const { t, i18n } = useTranslation();
  const verb = action.split('.').at(-1) ?? action;
  const domainLabel = t(`admin.managementHistory.domains.${domain}`, { defaultValue: domain });
  const verbLabel = t(`admin.managementHistory.actions.${verb}`, { defaultValue: verb });
  const actionKey = domain + '/' + action;
  const known = hasOwn(actionTitles, actionKey)
    ? actionTitles[actionKey as keyof typeof actionTitles]
    : undefined;
  const chinese = i18n.resolvedLanguage?.startsWith('zh');
  const title = known
    ? known[chinese ? 'zh' : 'en']
    : (chinese && summary) ||
      t('admin.managementHistory.actionTitle', { domain: domainLabel, action: verbLabel });
  return (
    <span className="nb-stack nb-stack--sm" title={domain + ' · ' + action}>
      {title}
      {target_name ? (
        <strong className="management-history__object-name" title={target_name}>
          {target_name}
        </strong>
      ) : null}
    </span>
  );
}

export function ManagementHistory({ account }: { account: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [params, setParams] = useSearchState();
  const location = useLocation();
  const { filter, invalid } = readHistoryScope(
    params,
    account,
    location.state?.managementHistorySearch,
  );
  const blocked = invalid.length > 0;
  const precise = needsIndividual(filter);
  const mustClear = precise.some((field) => field !== 'group_key');
  const view = precise.length || params.get('mh_view') === 'operations' ? 'operations' : 'groups';
  const selected = params.get('mh_detail') ?? '';
  const job = params.get('mh_job') ?? '';
  const root = historyRoot(account);
  const scope = JSON.stringify([account, filter, view, invalid]);
  const [unapplied, setUnapplied] = useState(false);
  const { list, record, originRef } = useInspectionFocus(selected || null, !job);
  const progressPosition = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!job || selected) return;
    // A job opened from a record takes precedence over modal focus restoration.
    const frame = requestAnimationFrame(() => progressPosition.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [job, selected]);
  const snapshot = useRef<{ scope: string; id: string } | null>(null);
  const pager = useUrlPagePager({
    station: 'admin',
    listType: 'management-history',
    scopeKey: account,
    pageParam: 'mh_page',
    pageSizeParam: 'mh_size',
  });
  const query = useQuery({
    queryKey: [...root, 'list', scope, pager.page, pager.pageSize],
    enabled: !blocked,
    queryFn: ({ signal }) =>
      getHistory(
        filter,
        view,
        pager.page,
        pager.pageSize,
        snapshot.current?.scope === scope ? snapshot.current.id : '',
        signal,
      ),
    retry: false,
  });
  useEffect(() => {
    if (query.data) snapshot.current = { scope, id: query.data.snapshot_max_id };
  }, [query.data, scope]);
  const update = (key: string, value: string) =>
    setParams((old) => {
      const next = new URLSearchParams(old);
      if (key === 'mh_detail' || (key === 'mh_job' && value)) clearDetail(next);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  const apply = (value: Filter, nextView?: string) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        for (const key of filterFields) {
          next.delete('mh_' + key);
          if (key !== 'search' && value[key] !== undefined)
            next.set('mh_' + key, String(value[key]));
        }
        if (value.search) next.set(localSearchParam, '1');
        else next.delete(localSearchParam);
        if (nextView) next.set('mh_view', nextView);
        next.delete('mh_page');
        if (nextView === 'groups' && filter.group_key && !mustClear && old.has('mh_group_page'))
          next.set('mh_page', old.get('mh_group_page')!);
        clearDetail(next);
        next.delete('mh_group_page');
        return next;
      },
      {
        state: {
          ...location.state,
          managementHistorySearch: value.search ? { account, value: value.search } : undefined,
        },
      },
    );
  const remove = (fields: readonly HistoryField[], nextView?: string) => {
    const next = { ...filter };
    for (const name of fields) delete next[name];
    apply(next, nextView);
  };
  const changeView = (value: string) => {
    if (value === 'groups') remove(precise, value);
    else apply(filter, value);
  };
  const select = (name: 'source' | 'outcome' | 'domain', value: string) =>
    setParams((old) => {
      const next = new URLSearchParams(old);
      if (value) next.set('mh_' + name, value);
      else next.delete('mh_' + name);
      if (filter.search) next.set(localSearchParam, '1');
      next.delete('mh_page');
      next.delete('mh_group_page');
      clearDetail(next);
      return next;
    });
  const refresh = async () => {
    snapshot.current = null;
    await client.invalidateQueries({ queryKey: [...root, 'list'] });
  };
  const operations = query.data?.view === 'operations' && !query.error ? query.data.operations : [];
  const current = operations.findIndex((row) => row.id === selected);
  const hasNeighbors = current >= 0 && operations.length > 1;
  const backToGroup =
    !blocked && filter.group_key ? (
      <Button
        variant="secondary"
        size="sm"
        onClick={() => (mustClear ? remove(['group_key']) : changeView('groups'))}
      >
        {t(
          mustClear ? 'admin.managementHistory.leaveGroup' : 'admin.managementHistory.backToGroups',
        )}
      </Button>
    ) : null;
  const columns = [
    {
      key: 'action',
      header: t('admin.managementHistory.action'),
      cell: 'title' as const,
      render: (row: Group) => <ActionTitle domain={row.domain} action={row.action} />,
    },
    {
      key: 'time',
      header: t('admin.managementHistory.hour'),
      mobileLabel: t('admin.managementHistory.hour'),
      cell: 'meta' as const,
      render: (row: Group) => <AgentTime value={row.bucket} />,
    },
    {
      key: 'actor',
      header: t('admin.managementHistory.executor'),
      mobileLabel: t('admin.managementHistory.executor'),
      cell: 'meta' as const,
      render: (row: Group) => <Executor value={row} />,
    },
    {
      key: 'outcome',
      header: t('admin.managementHistory.fields.outcome'),
      cell: 'status' as const,
      render: (row: Group) => <OutcomeBadge outcome={row.outcome} />,
    },
    {
      key: 'counts',
      header: t('admin.managementHistory.targetResults'),
      mobileLabel: t('admin.managementHistory.targetResults'),
      cell: 'meta' as const,
      render: (row: Group) => <CountDetails value={row} />,
    },
    {
      key: 'open',
      header: t('admin.managementHistory.operations'),
      cell: 'action' as const,
      render: (row: Group) => (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setParams((old) => {
              const next = new URLSearchParams(old);
              next.set('mh_group_key', row.key);
              next.set('mh_group_page', pager.page);
              next.set('mh_view', 'operations');
              next.delete('mh_page');
              clearDetail(next);
              return next;
            });
          }}
        >
          {t('admin.managementHistory.viewCount', { value: formatCount(row.operations).display })}
        </Button>
      ),
    },
  ];
  return (
    <div className="page nb-stack management-history">
      <PageHeader
        eyebrow={t('admin.navigation.records')}
        title={t('admin.managementHistory.title')}
        description={t('admin.managementHistory.description')}
      />
      <Panel>
        <PanelBody>
          <HistoryFilters
            key={account}
            filter={filter}
            invalid={invalid}
            onDiscard={() => remove(invalid)}
            onSelect={select}
            onApply={apply}
            onDraftChange={setUnapplied}
          />
        </PanelBody>
      </Panel>
      {!blocked && (
        <Panel>
          <PanelBody>
            <div
              className="management-history__toolbar"
              role="group"
              aria-label={t('admin.managementHistory.records')}
            >
              <Tabs
                label={t('admin.managementHistory.view')}
                value={query.data?.view ?? view}
                onChange={changeView}
                tabs={[
                  {
                    value: 'groups',
                    id: 'management-history-tab-groups',
                    label: t(
                      mustClear
                        ? 'admin.managementHistory.clearForGroups'
                        : 'admin.managementHistory.groups',
                    ),
                  },
                  {
                    value: 'operations',
                    id: 'management-history-tab-operations',
                    label: t('admin.managementHistory.individual'),
                  },
                ]}
                panelId="management-history-results"
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void refresh()}
                disabled={query.isFetching}
              >
                {t('common.refresh')}
              </Button>
            </div>
            {mustClear && (
              <p className="nb-muted nb-small management-history__group-help">
                {t('admin.managementHistory.clearForGroupsHelp', {
                  fields: precise
                    .map((field) => t(`admin.managementHistory.fields.${field}`))
                    .join(' · '),
                })}
              </p>
            )}
            {(query.data?.view ?? view) === 'groups' && (
              <p className="nb-muted nb-small management-history__group-help">
                {t('admin.managementHistory.groupHelp')}
              </p>
            )}
            <div
              className="nb-tab-content nb-wide-table-region"
              role="tabpanel"
              ref={list}
              id="management-history-results"
              aria-labelledby={'management-history-tab-' + (query.data?.view ?? view)}
              tabIndex={0}
            >
              {filter.group_key ? (
                <Note>
                  {t('admin.managementHistory.selectedGroup')} {!selected && backToGroup}
                </Note>
              ) : null}
              <div
                {...pager.results(
                  t(
                    view === 'groups'
                      ? 'admin.managementHistory.groups'
                      : 'admin.managementHistory.individual',
                  ),
                )}
                className="nb-stack"
              >
                <QueryFeedback query={query} />
                {query.isPending ? (
                  <LoadingState />
                ) : query.error ? (
                  <ErrorState error={query.error} onRetry={() => void query.refetch()} />
                ) : (
                  <>
                    {query.data.total === '0' ? (
                      <EmptyState
                        title={t('admin.managementHistory.empty')}
                        body={t('admin.managementHistory.emptyHelp')}
                      />
                    ) : query.data.view === 'groups' ? (
                      <DataTable
                        caption={t('admin.managementHistory.groups')}
                        rows={query.data.groups}
                        rowKey={(row) => row.key}
                        columns={columns}
                      />
                    ) : (
                      <DataTable
                        caption={t('admin.managementHistory.individual')}
                        rows={query.data.operations}
                        rowKey={(row) => row.id}
                        selectedKey={selected}
                        columns={[
                          {
                            key: 'action',
                            header: t('admin.managementHistory.action'),
                            cell: 'title',
                            render: (row) => <ActionTitle {...row} />,
                          },
                          {
                            key: 'time',
                            header: t('admin.managementHistory.time'),
                            mobileLabel: t('admin.managementHistory.time'),
                            cell: 'meta',
                            render: (row) => <AgentTime value={row.created_at} />,
                          },
                          {
                            key: 'actor',
                            header: t('admin.managementHistory.executor'),
                            mobileLabel: t('admin.managementHistory.executor'),
                            cell: 'meta',
                            render: (row) => <Executor value={row} />,
                          },
                          {
                            key: 'outcome',
                            header: t('admin.managementHistory.fields.outcome'),
                            cell: 'status',
                            render: (row) =>
                              row.outcome === 'rejected' && row.code === 'account_changed' ? (
                                <span className="management-history__outcome">
                                  <OutcomeBadge outcome={row.outcome} />
                                  <small className="management-history__reason">
                                    {t('admin.managementHistory.accountMismatch')}
                                  </small>
                                </span>
                              ) : (
                                <OutcomeBadge outcome={row.outcome} />
                              ),
                          },
                          {
                            key: 'counts',
                            header: t('admin.managementHistory.targetResults'),
                            mobileLabel: t('admin.managementHistory.targetResults'),
                            cell: 'meta',
                            render: (row) => <CountDetails value={row} />,
                          },
                          {
                            key: 'detail',
                            header: t('admin.managementHistory.details'),
                            cell: 'action',
                            render: (row) => (
                              <Button
                                variant="secondary"
                                size="sm"
                                aria-label={`${t('admin.managementHistory.details')} · ${row.id}`}
                                data-inspect-id={row.id}
                                onClick={(event) => {
                                  originRef.current = event.currentTarget;
                                  update('mh_detail', row.id);
                                }}
                              >
                                {t('admin.managementHistory.details')}
                              </Button>
                            ),
                          },
                        ]}
                      />
                    )}
                    <PagePagination
                      metadata={pageMetadata(query.data)}
                      {...pager.controls}
                      busy={query.isFetching}
                    />
                  </>
                )}
              </div>
            </div>
          </PanelBody>
        </Panel>
      )}
      {selected && (
        <Sheet
          open
          size="lg"
          title={
            <span className="nb-sheet__record-title">
              {t('admin.managementHistory.detailTitle', { id: selected })}
            </span>
          }
          onClose={() => update('mh_detail', '')}
          closeLabel={t('admin.managementHistory.closeDetails')}
          footer={
            backToGroup || hasNeighbors ? (
              <>
                {backToGroup}
                {hasNeighbors && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      disabled={current === 0}
                      onClick={() => update('mh_detail', operations[current - 1].id)}
                    >
                      {t('common.logAdjacentPrevious')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={current === operations.length - 1}
                      onClick={() => update('mh_detail', operations[current + 1].id)}
                    >
                      {t('common.logAdjacentNext')}
                    </Button>
                  </>
                )}
              </>
            ) : undefined
          }
        >
          <div className="management-history__detail" ref={record}>
            <OperationDetail
              key={selected}
              id={selected}
              account={account}
              onJob={(value) => update('mh_job', value)}
            />
          </div>
        </Sheet>
      )}
      <CleanupPanel
        key={account}
        account={account}
        filter={filter}
        unapplied={unapplied || blocked}
        onJob={(value) => update('mh_job', value)}
      />
      {job ? (
        <div ref={progressPosition} tabIndex={-1}>
          <CleanupProgress
            key={job}
            id={job}
            account={account}
            onClose={() => update('mh_job', '')}
          />
        </div>
      ) : null}
    </div>
  );
}

function OperationDetail({
  id,
  account,
  onJob,
}: {
  id: string;
  account: string;
  onJob: (value: string) => void;
}) {
  const { t } = useTranslation();
  const pager = useUrlPagePager({
    station: 'admin',
    listType: 'management-history-targets',
    pageParam: 'mh_items_page',
    pageSizeParam: 'mh_items_size',
    scopeKey: account + ':' + id,
  });
  const detail = useQuery({
    queryKey: [...historyRoot(account), 'detail', id],
    queryFn: ({ signal }) => getOperation(id, signal),
    retry: false,
  });
  const items = useQuery({
    queryKey: [...historyRoot(account), 'items', id, pager.page, pager.pageSize],
    queryFn: ({ signal }) => getOperationItems(id, pager.page, pager.pageSize, signal),
    retry: false,
  });
  return (
    <>
      {detail.isPending ? (
        <LoadingState />
      ) : detail.error ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        <div className="management-history__overview">
          <div className="management-history__subject">
            <ActionTitle {...detail.data} />
            <OutcomeBadge outcome={detail.data.outcome} />
          </div>
          <div className="management-history__byline nb-small">
            <Executor value={detail.data} />
            <AgentTime value={detail.data.created_at} />
          </div>
          <CountDetails value={detail.data} />
          {detail.data.outcome === 'rejected' && detail.data.code === 'account_changed' && (
            <p>{t('admin.managementHistory.accountMismatchExplanation')}</p>
          )}
          {detail.data.code && (
            <div className="nb-small">
              {t('admin.managementHistory.resultCode')} · {detail.data.code}
            </div>
          )}
          {detail.data.correlation_kind === 'cleanup_job' && detail.data.correlation_id && (
            <div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onJob(detail.data.correlation_id!)}
              >
                {t('admin.managementHistory.cleanupProgress')}
              </Button>
            </div>
          )}
          <details className="management-history__references">
            <summary>{t('admin.managementHistory.identifiers')}</summary>
            <dl className="management-history__facts">
              <dt>{t('admin.managementHistory.fields.event_id')}</dt>
              <dd>{detail.data.event_id}</dd>
              <dt>{t('admin.managementHistory.fields.domain')}</dt>
              <dd>{detail.data.domain}</dd>
              <dt>{t('admin.managementHistory.fields.action')}</dt>
              <dd>{detail.data.action}</dd>
              {detail.data.actor.id && (
                <>
                  <dt>
                    {detail.data.source === 'mainstream_rule'
                      ? t('admin.managementHistory.donorId')
                      : t('admin.managementHistory.fields.actor_id')}
                  </dt>
                  <dd>{detail.data.actor.id}</dd>
                </>
              )}
              {detail.data.authorizer.id && (
                <>
                  <dt>{t('admin.managementHistory.fields.authorizer_id')}</dt>
                  <dd>{detail.data.authorizer.id}</dd>
                </>
              )}
              {detail.data.authorization_ref ? (
                <>
                  <dt>{t('admin.managementHistory.authorization')}</dt>
                  <dd>{detail.data.authorization_ref}</dd>
                </>
              ) : null}
              {detail.data.correlation_id ? (
                <>
                  <dt>{t('admin.managementHistory.related')}</dt>
                  <dd>
                    {detail.data.correlation_kind} · {detail.data.correlation_id}{' '}
                  </dd>
                </>
              ) : null}
            </dl>
          </details>
        </div>
      )}
      <div {...pager.results(t('admin.managementHistory.targets'))} className="nb-stack">
        <QueryFeedback query={items} />
        {items.isPending ? (
          <LoadingState />
        ) : items.error ? (
          <ErrorState error={items.error} onRetry={() => void items.refetch()} />
        ) : (
          <>
            {items.data.items.length ? (
              <FeatureCopy catalog={snapshotCopy}>
                <DataTable
                  caption={t('admin.managementHistory.targets')}
                  rows={items.data.items}
                  rowKey={(item) => item.ordinal}
                  columns={[
                    {
                      key: 'target',
                      header: t('admin.managementHistory.target'),
                      cell: 'title',
                      render: (item) => {
                        const target = targetLink(item.target_kind, item.target_id);
                        const fund = item.target_kind === 'credit_fund';
                        const entry =
                          fund && historyReceipt(item, detail.data?.created_at, account);
                        const label = fund
                          ? t('admin.creditFund.title')
                          : item.target_name ||
                            (target
                              ? t(`admin.managementHistory.domains.${target.domain}`) +
                                ' · ' +
                                item.target_id
                              : item.target_id || '—');
                        const hint = fund
                          ? item.target_id !== '1' && item.target_id
                          : item.target_kind +
                            (item.target_name && item.target_id ? ' · ' + item.target_id : '');
                        return (
                          <span>
                            {target ? <Link to={target.to}>{label}</Link> : label}
                            {hint && (
                              <small className="nb-muted management-history__target-kind">
                                {hint}
                              </small>
                            )}
                            {entry && (
                              <Link className="management-history__entry" {...entry}>
                                {t('admin.creditFund.entry')} →
                              </Link>
                            )}
                          </span>
                        );
                      },
                    },
                    {
                      key: 'outcome',
                      header: t('admin.managementHistory.fields.outcome'),
                      cell: 'status',
                      render: (item) => (
                        <span className="management-history__outcome">
                          <OutcomeBadge outcome={item.outcome} />
                          {item.code && (
                            <small>
                              <span className="nb-sr">
                                {t('admin.managementHistory.resultCode')}{' '}
                              </span>
                              {item.code}
                            </small>
                          )}
                        </span>
                      ),
                    },
                    {
                      key: 'changes',
                      header: t('admin.managementHistory.changedFields'),
                      cell: 'meta',
                      render: (item) => <SnapshotChanges item={item} />,
                    },
                  ]}
                />
              </FeatureCopy>
            ) : (
              <p className="nb-muted">{t('admin.managementHistory.noTargets')}</p>
            )}
            <PagePagination
              metadata={pageMetadata(items.data)}
              {...pager.controls}
              busy={items.isFetching}
            />
          </>
        )}
      </div>
    </>
  );
}

function CleanupSelection({ selection }: { selection: PreparedCleanup }) {
  const { t } = useTranslation();
  return (
    <dl className="management-history__facts">
      <dt>{t('admin.managementHistory.scope')}</dt>
      <dd className="nb-stack">
        {selection.all
          ? t('admin.managementHistory.allRecords')
          : Object.entries(selection.filter).map(([key, value]) => (
              <span key={key}>
                {t(`admin.managementHistory.fields.${key}`, { defaultValue: key })} ·{' '}
                {typeof value === 'number' ? (
                  <AgentTime value={value} />
                ) : key === 'source' ? (
                  t(`admin.managementHistory.sources.${value}`, { defaultValue: value })
                ) : key === 'outcome' ? (
                  t(`admin.managementHistory.outcomes.${value}`, { defaultValue: value })
                ) : key === 'domain' ? (
                  t(`admin.managementHistory.domains.${value}`, { defaultValue: value })
                ) : (
                  value
                )}
              </span>
            ))}
      </dd>
    </dl>
  );
}

function useCleanup(account: string, onJob: (id: string) => void) {
  const client = useQueryClient();
  return useRetainedOperation<PreparedCleanup, CleanupJob>(
    async (input, key, context) => {
      const result = await startCleanup(input, key, context.signal);
      context.commit(() => onJob(result.id));
      return result;
    },
    async (_input, error) => {
      if (!error) await client.invalidateQueries({ queryKey: historyRoot(account) });
    },
    ['admin'],
  );
}

// Only the preview belongs to the current filter. A submitted cleanup keeps
// its original request and cutoff until this account knows the result.
function CleanupPanel({
  account,
  filter,
  unapplied,
  onJob,
}: {
  account: string;
  filter: Filter;
  unapplied: boolean;
  onJob: (id: string) => void;
}) {
  const cleanup = useCleanup(account, onJob);
  return (
    <CleanupControls
      key={JSON.stringify([filter, unapplied])}
      filter={filter}
      unapplied={unapplied}
      cleanup={cleanup}
    />
  );
}

function CleanupControls({
  filter,
  unapplied,
  cleanup,
}: {
  filter: Filter;
  unapplied: boolean;
  cleanup: ReturnType<typeof useCleanup>;
}) {
  const { t } = useTranslation();
  const uncertain = cleanup.outcome === 'unknown';
  const [preview, setPreview] = useState<{ prepared: PreparedCleanup; total: string } | null>(null);
  const prepare = useRetainedOperation<Filter, PreparedCleanup>(
    async (input, _key, context) => {
      const prepared = await prepareCleanup(input, context.signal);
      context.assertCurrent();
      const page =
        prepared.cutoff_max_id === '0'
          ? null
          : await getHistory(
              prepared.filter,
              'operations',
              '1',
              10,
              prepared.cutoff_max_id,
              context.signal,
            );
      context.commit(() => setPreview({ prepared, total: page?.total ?? '0' }));
      return prepared;
    },
    () => undefined,
    ['admin'],
  );

  return (
    <Panel>
      <PanelHead
        title={t('admin.managementHistory.cleanupTitle')}
        description={t('admin.managementHistory.cleanupHelp')}
      />
      <PanelBody>
        <div className="nb-actions">
          <Button
            variant="danger-outline"
            disabled={unapplied || prepare.isPending || cleanup.isPending || uncertain}
            onClick={() => {
              setPreview(null);
              cleanup.reset();
              prepare.mutate(filter);
            }}
          >
            {Object.keys(filter).length
              ? t('admin.managementHistory.cleanupFiltered')
              : t('admin.managementHistory.cleanupAll')}
          </Button>
        </div>
        {unapplied && <Note tone="warn">{t('admin.audit.cleanupDraft')}</Note>}
        {prepare.error ? <ErrorState error={prepare.error} /> : null}
        {!uncertain && cleanup.error && !preview ? <ErrorState error={cleanup.error} /> : null}
        {uncertain && !preview ? (
          <Note tone="warn">
            <p>{t('admin.managementHistory.unknownCleanup')}</p>
            {cleanup.variables && (
              <>
                <p>
                  {t('admin.managementHistory.cleanupThrough', {
                    cutoff: cleanup.variables.cutoff_max_id,
                  })}
                </p>
                <CleanupSelection selection={cleanup.variables} />
              </>
            )}
            <Button
              variant="secondary"
              disabled={cleanup.isPending}
              onClick={() => cleanup.variables && cleanup.mutate(cleanup.variables)}
            >
              {t('admin.managementHistory.retryCleanup')}
            </Button>
          </Note>
        ) : null}
        <ConfirmDialog
          open={Boolean(preview) && !cleanup.isSuccess}
          title={t(
            uncertain
              ? 'admin.managementHistory.cleanupPending'
              : 'admin.managementHistory.cleanupConfirm',
          )}
          description={
            preview
              ? t('admin.managementHistory.cleanupScope', {
                  value: formatCount(preview.total).display,
                  cutoff: preview.prepared.cutoff_max_id,
                })
              : ''
          }
          confirmLabel={t(
            uncertain
              ? 'admin.managementHistory.retryCleanup'
              : 'admin.managementHistory.cleanupStart',
          )}
          cancelLabel={uncertain ? t('common.close') : undefined}
          danger
          busy={cleanup.isPending}
          confirmDisabled={unapplied || preview?.total === '0'}
          onConfirm={() => preview && cleanup.mutate(preview.prepared)}
          onCancel={() => setPreview(null)}
        >
          {uncertain ? (
            <Note tone="warn">{t('admin.managementHistory.unknownCleanup')}</Note>
          ) : (
            <p>{t('admin.managementHistory.cleanupConsequence')}</p>
          )}
          {preview && <CleanupSelection selection={preview.prepared} />}
          {!uncertain && cleanup.error ? <ErrorState error={cleanup.error} /> : null}
        </ConfirmDialog>
      </PanelBody>
    </Panel>
  );
}

function CleanupProgress({
  id,
  account,
  onClose,
}: {
  id: string;
  account: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const root = historyRoot(account);
  const query = useQuery({
    queryKey: [...root, 'cleanup', id],
    queryFn: ({ signal }) => getCleanup(id, signal),
    retry: false,
    refetchInterval: (query) =>
      ['pending', 'running'].includes(query.state.data?.state ?? '') ? 2000 : false,
  });
  useEffect(() => {
    if (query.data?.state !== 'completed') return;
    const key = historyRoot(account);
    void client.invalidateQueries({ queryKey: [...key, 'list'] });
    void client.invalidateQueries({ queryKey: [...key, 'detail'] });
    void client.invalidateQueries({ queryKey: [...key, 'items'] });
  }, [account, client, query.data?.state]);
  const resume = useRetainedOperation<string, void>(
    async (value, _key, context) => resumeCleanup(value, context.signal),
    async (value, error, context) => {
      const current = await getCleanup(value, context.signal);
      context.commit(() => client.setQueryData([...root, 'cleanup', value], current));
      // A successful status read resolves uncertainty, including a job still needing a retry.
      if (error && responseOutcomeUnknown(error)) return { operationConfirmed: true };
    },
    ['admin'],
  );
  return (
    <Panel>
      <PanelHead title={t('admin.managementHistory.progressTitle', { id })} />
      <PanelBody>
        <div className="nb-actions">
          <Button variant="secondary" onClick={onClose}>
            {t('admin.managementHistory.hideProgress')}
          </Button>
        </div>
        {query.isPending ? (
          <LoadingState />
        ) : query.error ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <div className="nb-stack">
            <p>
              {t(`admin.managementHistory.cleanupStates.${query.data.state}`, {
                defaultValue: query.data.state,
              })}{' '}
              · <AgentTime value={query.data.updated_at} />
            </p>
            <div className="management-history__counts">
              <span>
                {t('admin.managementHistory.deletedOperations', {
                  value: formatCount(query.data.deleted_operations).display,
                })}
              </span>
              <span>
                {t('admin.managementHistory.deletedItems', {
                  value: formatCount(query.data.deleted_items).display,
                })}
              </span>
              <span>
                {t('admin.managementHistory.skippedActive', {
                  value: formatCount(query.data.skipped_active).display,
                })}
              </span>
            </div>
            <details className="management-history__references">
              <summary>
                {t('admin.managementHistory.cleanupThrough', { cutoff: query.data.cutoff_max_id })}
              </summary>
              <CleanupSelection
                selection={{ ...query.data, all: Object.keys(query.data.filter).length === 0 }}
              />
            </details>
            {query.data.state === 'failed' ? (
              <Note tone="warn">
                <p>
                  {t('admin.managementHistory.cleanupFailed')} {query.data.error_code}
                </p>
                <Button
                  variant="secondary"
                  disabled={resume.isPending}
                  onClick={() => {
                    if (resume.outcome === 'unknown') void resume.check();
                    else if (resume.outcome === 'refresh-failed') void resume.refresh();
                    else resume.mutate(id);
                  }}
                >
                  {t(
                    resume.outcome === 'unknown' || resume.outcome === 'refresh-failed'
                      ? 'common.connections.checkResult'
                      : 'admin.managementHistory.resume',
                  )}
                </Button>
              </Note>
            ) : null}
            {resume.refreshError || resume.error ? (
              <ErrorState error={resume.refreshError ?? resume.error} />
            ) : null}
            <p className="nb-small nb-muted">{t('admin.managementHistory.progressHelp')}</p>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}
