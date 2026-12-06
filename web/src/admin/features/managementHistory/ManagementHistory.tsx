import { Link, useLocation } from 'react-router';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { retainQueryScope } from '@shared/query/retain';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { TimeInput } from '@shared/components/TimeInput';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { createTimeDraft, timeDraftValue, type TimeDraft } from '@shared/time';
import { PageHeader, ErrorState, LoadingState, EmptyState } from '@shared/components/States';
import {
  Button,
  DataTable,
  Field,
  FilterBar,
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
import { usePagePager } from '@shared/operations/usePagePager';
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
import './management-history.css';
import { SnapshotChanges } from './SnapshotChanges';
import { FeatureCopy } from '@shared/i18n/FeatureCopy';
import { snapshotCopy } from '../../i18n/snapshotCopy';

const sources = ['web', 'caller_key', 'mainstream_rule', 'ai_auto', 'ai_manual'];
const outcomes = ['succeeded', 'partial', 'failed', 'rejected', 'no_change', 'accepted', 'unknown'];
const domains = [
  'users',
  'donations',
  'donation-keys',
  'donation-sources',
  'mainstream-channels',
  'charity-models',
  'model-bindings',
  'charity-binding-presets',
  'charity-price-templates',
  'endpoint-tags',
  'endpoint-tag-rules',
  'gateway-model-capabilities',
  'config',
  'blacklist',
  'reports',
  'announcements',
  'maintenance',
  'alerts',
  'abuse-audit',
  'activities',
  'attendance',
  'limited-activities',
  'inactivity-policy',
  'pools',
  'rewards',
  'gacha',
  'games',
  'legal-holds',
  'ai',
  'agent-requests',
  'branding',
  'egress',
  'endpoint-backoff-policy',
  'donation-key-failure-policy',
  'management-operations',
];
function readFilter(params: URLSearchParams): Filter {
  const filter: Filter = {};
  for (const field of filterFields) {
    if (field === 'search') continue;
    const value = params.get('mh_' + field);
    if (!value) continue;
    if (field === 'time_from' || field === 'time_to') {
      const number = Number(value);
      if (Number.isSafeInteger(number) && number > 0 && number <= 253402300799999)
        filter[field] = number;
    } else filter[field] = value;
  }
  return filter;
}
function timeFilterDraft(value?: number) {
  return createTimeDraft(value ? Math.floor(value / 1000) : null, 'second');
}
function timeFilterMillis(draft: TimeDraft, original?: number) {
  if (draft.text === draft.originalText && !draft.invalidInput) return original ?? null;
  const instant = timeDraftValue(draft);
  return typeof instant === 'number' ? instant * 1000 : instant;
}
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
function targetLink(kind: string, id: string | undefined) {
  if (!id) return undefined;
  if (/^[1-9]\d{0,18}$/.test(id)) {
    if (kind === 'user') return '/users?user=' + id;
    if (kind === 'alert') return '/alerts?alert_id=' + id;
    if (kind === 'donation') return '/charity?charity_section=donations&managed_donation=' + id;
  }
  if (kind === 'report' && /^rpc_[A-Za-z0-9_-]{22}$/.test(id)) return '/reports/' + id;
  return undefined;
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
  if (source === 'ai_auto' || source === 'mainstream_rule')
    return <span>{t(`admin.managementHistory.sources.${source}`)}</span>;
  return (
    <span>
      {actor.id && targetLink('user', actor.id) ? (
        <Link to={targetLink('user', actor.id)!}>{actor.name || actor.id}</Link>
      ) : (
        actor.name || actor.id || t('admin.managementHistory.unidentified')
      )}
      {actor.role ? <small className="nb-muted"> · {role(actor)}</small> : null}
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
  const known = Object.hasOwn(actionTitles, actionKey)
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

function textFields(filter: Filter): Record<string, string> {
  return Object.fromEntries(
    filterFields
      .filter((key) => key !== 'time_from' && key !== 'time_to')
      .map((key) => [key, filter[key] ?? '']),
  );
}
function Filters({
  filter,
  onApply,
  onDraftChange,
}: {
  filter: Filter;
  onApply: (value: Filter) => void;
  onDraftChange: (dirty: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const [draft, setDraft] = useState<Record<string, string>>(() => textFields(filter));
  const [from, setFrom] = useState(() => timeFilterDraft(filter.time_from));
  const [to, setTo] = useState(() => timeFilterDraft(filter.time_to));
  const textSeed = JSON.stringify(
    filterFields
      .filter((key) => !['source', 'outcome', 'domain'].includes(key))
      .map((key) => filter[key]),
  );
  const [seededFor, setSeededFor] = useState(textSeed);
  const [invalidRange, setInvalidRange] = useState(false);
  if (seededFor !== textSeed) {
    setSeededFor(textSeed);
    setInvalidRange(false);
    setDraft(textFields(filter));
    setFrom(timeFilterDraft(filter.time_from));
    setTo(timeFilterDraft(filter.time_to));
  }
  const hasDraft =
    from.invalidInput ||
    to.invalidInput ||
    timeFilterMillis(from, filter.time_from) !== (filter.time_from ?? null) ||
    timeFilterMillis(to, filter.time_to) !== (filter.time_to ?? null) ||
    filterFields.some(
      (key) =>
        !['time_from', 'time_to', 'source', 'outcome', 'domain', 'group_key'].includes(key) &&
        (draft[key] ?? '').trim() !== (filter[key] ?? ''),
    );
  useEffect(() => onDraftChange(Boolean(hasDraft)), [hasDraft, onDraftChange]);
  const field = (name: string, type = 'text') => (
    <Field label={t(`admin.managementHistory.fields.${name}`)} key={name}>
      {(props) => (
        <input
          {...props}
          type={type}
          list={name === 'action' || name === 'target_kind' ? `history-options-${name}` : undefined}
          value={draft[name] ?? ''}
          onChange={(event) => setDraft((old) => ({ ...old, [name]: event.target.value }))}
        />
      )}
    </Field>
  );
  const select = (name: string, values: string[], labelGroup: string) => (
    <Field label={t(`admin.managementHistory.fields.${name}`)} key={name}>
      {(props) => (
        <select
          {...props}
          value={filter[name as keyof Filter] ?? ''}
          onChange={(event) => {
            onApply({ ...filter, [name]: event.target.value || undefined });
          }}
        >
          <option value="">{t('admin.managementHistory.all')}</option>
          {values.map((value) => (
            <option key={value} value={value}>
              {t(`admin.managementHistory.${labelGroup}.${value}`, { defaultValue: value })}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
  return (
    <>
      <FilterBar
        ariaLabel={t('admin.managementHistory.fields.search')}
        activeCount={
          filterFields.filter((key) => filter[key] !== undefined && filter[key] !== '').length
        }
        onReset={() => {
          setDraft({});
          setFrom(timeFilterDraft());
          setTo(timeFilterDraft());
          setInvalidRange(false);
          onApply({});
        }}
        onSubmit={() => {
          const next: Filter = {};
          for (const key of filterFields) {
            if (key === 'group_key') continue;
            if (key === 'time_from' || key === 'time_to') {
              const value = timeFilterMillis(key === 'time_from' ? from : to, filter[key]);
              if (value === undefined) {
                setInvalidRange(true);
                return;
              }
              if (value !== null) next[key] = value;
              continue;
            }
            const value = ['source', 'outcome', 'domain'].includes(key)
              ? filter[key]
              : draft[key]?.trim();
            if (!value) continue;
            next[key] = value;
          }
          if (next.time_from && next.time_to && next.time_from >= next.time_to) {
            setInvalidRange(true);
            return;
          }
          setInvalidRange(false);
          onApply(next);
        }}
        search={
          <>
            <Field label={t('admin.managementHistory.fields.search')}>
              {(props) => (
                <input
                  {...props}
                  type="search"
                  placeholder={t('admin.managementHistory.searchHelp')}
                  value={draft.search ?? ''}
                  onChange={(event) => setDraft((old) => ({ ...old, search: event.target.value }))}
                />
              )}
            </Field>
            {select('source', sources, 'sources')}
            {select('outcome', outcomes, 'outcomes')}
            {select('domain', domains, 'domains')}
          </>
        }
        secondary={
          <>
            <TimeInput
              label={t('admin.managementHistory.fields.time_from')}
              station="admin"
              showZoneHint={false}
              draft={from}
              onChange={setFrom}
            />
            <TimeInput
              label={t('admin.managementHistory.fields.time_to')}
              station="admin"
              showZoneHint={false}
              draft={to}
              onChange={setTo}
            />
            <div className="nb-field--span">
              <TimeContextNotice station="admin" />
            </div>
            {field('actor_id')}
            {field('authorizer_id')}
            {field('action')}
            {field('target_kind')}
            {field('target_id')}
            <datalist id="history-options-action">
              {Object.entries(actionTitles).map(([id, label]) => (
                <option
                  key={id}
                  value={id.split('/').at(-1)}
                  label={i18n.language.startsWith('zh') ? label.zh : label.en}
                />
              ))}
            </datalist>
            <datalist id="history-options-target_kind">
              {['user', 'donation', 'donation_key', 'model', 'report', 'alert'].map((kind) => (
                <option key={kind} value={kind} />
              ))}
            </datalist>
            {field('event_id')}
            <p className="management-history__filter-help nb-small nb-muted">
              {t('admin.managementHistory.filterHelp')}
            </p>
          </>
        }
      />
      {invalidRange ? <Note tone="warn">{t('admin.managementHistory.invalidRange')}</Note> : null}
    </>
  );
}

export function ManagementHistory({ account }: { account: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [params, setParams] = useSearchState();
  const location = useLocation();
  const legacySearch = params.get('mh_search');
  const savedSearch = location.state?.managementHistorySearch;
  const filter = readFilter(params);
  if (account && legacySearch) filter.search = legacySearch;
  else if (account && savedSearch?.account === account && typeof savedSearch.value === 'string')
    filter.search = savedSearch.value;
  useEffect(() => {
    if (!account || legacySearch === null) return;
    setParams(
      (previous) => {
        previous.delete('mh_search');
        return previous;
      },
      {
        replace: true,
        state: {
          ...location.state,
          managementHistorySearch: legacySearch ? { account, value: legacySearch } : undefined,
        },
      },
    );
  }, [account, legacySearch, location.state, setParams]);
  const filterKey = JSON.stringify(filter);
  const view = params.get('mh_view') === 'operations' ? 'operations' : 'groups';
  const selected = params.get('mh_detail') ?? '';
  const job = params.get('mh_job') ?? '';
  const root = historyRoot(account);
  const scope = filterKey + ':' + view;
  const [unapplied, setUnapplied] = useState(false);
  const detailPosition = useRef<HTMLDivElement>(null);
  const progressPosition = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) detailPosition.current?.focus();
  }, [selected]);
  useEffect(() => {
    if (job) progressPosition.current?.focus();
  }, [job]);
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
    placeholderData: retainQueryScope([...root, 'list']),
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
    if (query.data && !query.isPlaceholderData)
      snapshot.current = { scope, id: query.data.snapshot_max_id };
  }, [query.data, query.isPlaceholderData, scope]);
  const update = (key: string, value: string) =>
    setParams((old) => {
      const next = new URLSearchParams(old);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  const apply = (value: Filter) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        for (const key of filterFields) {
          next.delete('mh_' + key);
          if (key !== 'search' && value[key] !== undefined)
            next.set('mh_' + key, String(value[key]));
        }
        next.delete('mh_page');
        next.delete('mh_detail');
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
  const changeView = (value: string) =>
    setParams((old) => {
      const next = new URLSearchParams(old);
      next.set('mh_view', value);
      next.delete('mh_detail');
      if (value === 'groups' && old.has('mh_group_key')) {
        next.delete('mh_group_key');
        next.set('mh_page', old.get('mh_group_page') ?? '1');
        next.delete('mh_group_page');
      } else {
        next.delete('mh_page');
      }
      return next;
    });
  const refresh = async () => {
    snapshot.current = null;
    await client.invalidateQueries({ queryKey: [...root, 'list'] });
  };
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
      key: 'source',
      header: t('admin.managementHistory.fields.source'),
      mobileLabel: t('admin.managementHistory.fields.source'),
      cell: 'meta' as const,
      render: (row: Group) => (
        <span>
          {t(`admin.managementHistory.sources.${row.source}`, { defaultValue: row.source })}
        </span>
      ),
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
              next.delete('mh_detail');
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
          <Filters filter={filter} onApply={apply} onDraftChange={setUnapplied} />
        </PanelBody>
      </Panel>
      <Panel>
        <PanelHead
          title={t('admin.managementHistory.records')}
          description={t('admin.managementHistory.groupHelp')}
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void refresh()}
              disabled={query.isFetching}
            >
              {t('common.refresh')}
            </Button>
          }
        />
        <PanelBody>
          <Tabs
            label={t('admin.managementHistory.view')}
            value={query.data?.view ?? view}
            onChange={changeView}
            tabs={[
              {
                value: 'groups',
                id: 'management-history-tab-groups',
                label: t('admin.managementHistory.groups'),
              },
              {
                value: 'operations',
                id: 'management-history-tab-operations',
                label: t('admin.managementHistory.individual'),
              },
            ]}
            panelId="management-history-results"
          />
          <div
            className="nb-tab-content"
            role="tabpanel"
            id="management-history-results"
            aria-labelledby={'management-history-tab-' + (query.data?.view ?? view)}
            tabIndex={0}
          >
            {filter.group_key ? (
              <Note>
                {t('admin.managementHistory.selectedGroup')}{' '}
                <Button variant="ghost" size="sm" onClick={() => changeView('groups')}>
                  {t('admin.managementHistory.backToGroups')}
                </Button>
              </Note>
            ) : null}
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
                        render: (row) => <OutcomeBadge outcome={row.outcome} />,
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
                            onClick={() => update('mh_detail', row.id)}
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
                  requestedPage={pager.page}
                  busy={query.isFetching}
                  onPageChange={pager.setPage}
                  onPageSizeChange={pager.setPageSize}
                />
              </>
            )}
          </div>
        </PanelBody>
      </Panel>
      {selected ? (
        <div tabIndex={-1} ref={detailPosition}>
          <OperationDetail
            key={selected}
            id={selected}
            account={account}
            onClose={() => update('mh_detail', '')}
            onJob={(value) => update('mh_job', value)}
          />
        </div>
      ) : null}
      <CleanupPanel
        key={filterKey}
        account={account}
        filter={filter}
        unapplied={unapplied}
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
  onClose,
  onJob,
}: {
  id: string;
  account: string;
  onClose: () => void;
  onJob: (value: string) => void;
}) {
  const { t } = useTranslation();
  const pager = usePagePager({
    station: 'admin',
    listType: 'management-history-targets',
    scopeKey: account + ':' + id,
  });
  const detail = useQuery({
    queryKey: [...historyRoot(account), 'detail', id],
    queryFn: ({ signal }) => getOperation(id, signal),
    retry: false,
  });
  const items = useQuery({
    queryKey: [...historyRoot(account), 'items', id, pager.page, pager.pageSize],
    placeholderData: retainQueryScope([...historyRoot(account), 'items', id]),
    queryFn: ({ signal }) => getOperationItems(id, pager.page, pager.pageSize, signal),
    retry: false,
  });
  return (
    <Panel>
      <PanelHead title={t('admin.managementHistory.detailTitle', { id })} />
      <PanelBody>
        <div className="nb-actions">
          <Button variant="secondary" onClick={onClose}>
            {t('admin.managementHistory.closeDetails')}
          </Button>
        </div>
        {detail.isPending ? (
          <LoadingState />
        ) : detail.error ? (
          <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
        ) : (
          <div className="nb-stack">
            <p>
              <ActionTitle {...detail.data} /> · <OutcomeBadge outcome={detail.data.outcome} />
            </p>
            <p>
              <Executor value={detail.data} /> · <AgentTime value={detail.data.created_at} />
            </p>
            <dl className="management-history__facts">
              <dt>{t('admin.managementHistory.fields.source')}</dt>
              <dd>
                {t(`admin.managementHistory.sources.${detail.data.source}`, {
                  defaultValue: detail.data.source,
                })}
              </dd>
              <dt>{t('admin.managementHistory.fields.event_id')}</dt>
              <dd>{detail.data.event_id}</dd>
              <dt>{t('admin.managementHistory.fields.domain')}</dt>
              <dd>{detail.data.domain}</dd>
              <dt>{t('admin.managementHistory.fields.action')}</dt>
              <dd>{detail.data.action}</dd>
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
                    {detail.data.correlation_kind === 'cleanup_job' ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onJob(detail.data.correlation_id!)}
                      >
                        {t('admin.managementHistory.cleanupProgress')}
                      </Button>
                    ) : null}
                  </dd>
                </>
              ) : null}
              {detail.data.code ? (
                <>
                  <dt>{t('admin.managementHistory.resultCode')}</dt>
                  <dd>{detail.data.code}</dd>
                </>
              ) : null}
            </dl>
            <CountDetails value={detail.data} />
          </div>
        )}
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
                      render: (item) => (
                        <span>
                          {targetLink(item.target_kind, item.target_id) ? (
                            <Link to={targetLink(item.target_kind, item.target_id)!}>
                              {item.target_name || item.target_id}
                            </Link>
                          ) : (
                            item.target_name || item.target_id || '—'
                          )}
                          <small className="nb-muted management-history__target-kind">
                            {item.target_kind}{' '}
                            {item.target_name && item.target_id ? ' · ' + item.target_id : ''}
                          </small>
                        </span>
                      ),
                    },
                    {
                      key: 'outcome',
                      header: t('admin.managementHistory.fields.outcome'),
                      cell: 'status',
                      render: (item) => <OutcomeBadge outcome={item.outcome} />,
                    },
                    {
                      key: 'code',
                      header: t('admin.managementHistory.resultCode'),
                      cell: 'meta',
                      render: (item) => <span>{item.code || '—'}</span>,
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
              requestedPage={pager.page}
              busy={items.isFetching}
              onPageChange={pager.setPage}
              onPageSizeChange={pager.setPageSize}
            />
          </>
        )}
      </PanelBody>
    </Panel>
  );
}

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
  const { t } = useTranslation();
  const client = useQueryClient();
  const [preview, setPreview] = useState<{ prepared: PreparedCleanup; total: string } | null>(null);
  const prepare = useRetainedOperation<Filter, PreparedCleanup>(
    async (input, _key, context) => {
      const prepared = await prepareCleanup(input, context.signal);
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
  const cleanup = useRetainedOperation<PreparedCleanup, CleanupJob>(
    async (input, key, context) => {
      const result = await startCleanup(input, key, context.signal);
      context.commit(() => {
        onJob(result.id);
        setPreview(null);
      });
      return result;
    },
    async (_input, error) => {
      if (!error) await client.invalidateQueries({ queryKey: historyRoot(account) });
    },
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
            disabled={
              unapplied || prepare.isPending || cleanup.isPending || cleanup.outcome === 'unknown'
            }
            onClick={() => {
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
        {cleanup.error && !preview ? <ErrorState error={cleanup.error} /> : null}
        {cleanup.outcome === 'unknown' && !preview ? (
          <Note tone="warn">
            <p>{t('admin.managementHistory.unknownCleanup')}</p>
            <Button
              variant="secondary"
              disabled={cleanup.isPending}
              onClick={() => cleanup.variables && cleanup.mutate(cleanup.variables)}
            >
              {t('common.connections.checkResult')}
            </Button>
          </Note>
        ) : null}
        <ConfirmDialog
          open={Boolean(preview)}
          title={t('admin.managementHistory.cleanupConfirm')}
          description={
            preview
              ? t('admin.managementHistory.cleanupScope', {
                  value: formatCount(preview.total).display,
                  cutoff: preview.prepared.cutoff_max_id,
                })
              : ''
          }
          confirmLabel={t('admin.managementHistory.cleanupStart')}
          danger
          busy={cleanup.isPending}
          confirmDisabled={unapplied || preview?.total === '0' || cleanup.outcome === 'unknown'}
          onConfirm={() => preview && cleanup.mutate(preview.prepared)}
          onCancel={() => setPreview(null)}
        >
          <p>{t('admin.managementHistory.cleanupConsequence')}</p>
          {preview ? (
            <dl className="management-history__facts">
              <dt>{t('admin.managementHistory.scope')}</dt>
              <dd className="nb-stack">
                {preview.prepared.all
                  ? t('admin.managementHistory.allRecords')
                  : Object.entries(preview.prepared.filter).map(([key, value]) => (
                      <span key={key}>
                        {t(`admin.managementHistory.fields.${key}`, { defaultValue: key })}:{' '}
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
          ) : null}
          {cleanup.error ? <ErrorState error={cleanup.error} /> : null}
          {cleanup.outcome === 'unknown' ? (
            <Note tone="warn">
              <p>{t('admin.managementHistory.unknownCleanup')}</p>
              <Button
                variant="secondary"
                disabled={cleanup.isPending}
                onClick={() => cleanup.variables && cleanup.mutate(cleanup.variables)}
              >
                {t('common.connections.checkResult')}
              </Button>
            </Note>
          ) : null}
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
