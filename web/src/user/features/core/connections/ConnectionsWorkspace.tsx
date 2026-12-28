import {
  donationReturnPath,
  endpointReturnState,
  listReturnPath,
} from '@shared/operations/listReturn';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { useId, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useSearchState } from '@shared/operations/useSearchState';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@shared/components/States';
import { Sheet } from '@shared/components/ui/Sheet';
import { Tabs } from '@shared/components/ui/Tabs';
import { Note } from '@shared/components/ui';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { EndpointDetail } from '../EndpointDetail';
import { getEndpoint } from '../api';
import { coreKeys } from '../queries';
import { formatCount } from '@shared/utils/formatNumber';
import { CoreErrorPanel, CoreLoading } from '../components';
import type { UserProfile } from '../types';
import { ConnectionResourceList, connectionKeys } from './ResourceList';
import { connectionAPI } from './api';
import { ServiceCreateForm } from './ServiceCreateForm';
import { isTemporaryReadError } from '@shared/query/http';
import { ConnectionEditor } from './ConnectionEditor';
import { ConnectionSummary } from './ConnectionSummary';
import { CredentialsPanel } from './CredentialsPanel';
import { DiscoverySourceDetail } from './DiscoverySourceDetail';
import { SectionTabs } from '../../../components/SectionTabs';

type ConnectionView = 'entries' | 'credentials' | 'settings';

function clearDetailScope(params: URLSearchParams) {
  for (const field of [
    'connection_view',
    'endpoint_id',
    'entry_id',
    'key_id',
    'focus_key_id',
    'edit_key',
    'credential_id',
    'discovery_source_id',
    'quickstart',
  ])
    params.delete(field);
  for (const field of [...params.keys()])
    if (/^(keys_|manual_|routes_|impact_|source_models_|service-endpoint-switch_)/.test(field))
      params.delete(field);
}
function connectionURL(search: string, id: string) {
  const next = new URLSearchParams(search);
  clearDetailScope(next);
  next.set('connection_id', id);
  next.delete('quickstart');
  next.set('connection_view', 'entries');
  return '/endpoints?' + next.toString();
}
export function ConnectionsWorkspace({ user }: { user: UserProfile }) {
  const { t } = useTranslation();
  const location = useLocation();
  const [params, setParams] = useSearchState();
  const selected = params.get('connection_id');
  const [creating, setCreating] = useState(params.get('quickstart') === '1');
  const [setupReady, setSetupReady] = useState(false);
  const [createTask, setCreateTask] = useState(0);
  const beginCreate = () => {
    if (setupReady) {
      setCreateTask((task) => task + 1);
      setSetupReady(false);
    }
    setCreating(true);
  };
  const close = () => {
    setCreating(false);
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('quickstart');
      return next;
    });
  };
  if (!selected && params.get('discovery_source_id'))
    return (
      <div className="page page--detail core-page core-stack">
        <PageHeader title={t('common.connections.discoverySource')} />
        <DiscoverySourceDetail
          accountId={user.id}
          id={params.get('discovery_source_id')!}
          onBack={() =>
            setParams((previous) => {
              const next = new URLSearchParams(previous);
              next.delete('discovery_source_id');
              return next;
            })
          }
        />
      </div>
    );
  // Opening a service from the finished form ends the create task, so returning to the
  // list does not reopen the sheet.
  if (selected && creating) setCreating(false);
  if (selected)
    return <ConnectionDetail key={user.id + ':' + selected} accountId={user.id} id={selected} />;
  const createButton = (
    <button type="button" className="nb-btn nb-btn--primary" onClick={beginCreate}>
      {t('user.workflows.addService')}
    </button>
  );
  return (
    <div className="page page--workspace core-page core-stack services-page">
      <PageHeader icon="resources" title={t('common.connections.title')} actions={createButton} />
      <SectionTabs group="own" />
      <Sheet
        key={user.id}
        open={creating}
        keepMounted
        size="lg"
        onClose={close}
        title={t('user.workflows.addService')}
        closeLabel={t('common.connections.close')}
      >
        <ServiceCreateForm
          key={createTask}
          accountId={user.id}
          open={creating}
          onManage={close}
          onReady={setSetupReady}
        />
      </Sheet>
      <ConnectionResourceList
        restoreScroll
        showHeading={false}
        accountId={user.id}
        scope="all"
        listType="connections"
        title={t('common.connections.yourConnections')}
        searchPlaceholder={t('common.connections.connectionSearch')}
        load={connectionAPI.list}
        rowKey={(row) => row.id}
        emptyTitle={t('user.services.emptyServices')}
        emptyDescription={t('common.connections.intro')}
        columns={[
          {
            key: 'name',
            header: t('common.connections.name'),
            cell: 'title',
            render: (row) => (
              <ConnectionSummary
                connection={row}
                to={connectionURL(location.search, row.id)}
                showEntryCount={false}
              />
            ),
          },
          {
            key: 'entries',
            header: t('common.connections.entries'),
            mobileLabel: t('common.connections.entries'),
            cell: 'meta',
            align: 'num',
            render: (row) => formatCount(row.entry_count).display,
          },
          {
            key: 'credentials',
            header: t('common.connections.credentials'),
            mobileLabel: t('common.connections.credentials'),
            cell: 'meta',
            align: 'num',
            render: (row) => formatCount(row.credential_count).display,
          },
        ]}
      />
    </div>
  );
}

function ConnectionDetail({ accountId, id }: { accountId: string; id: string }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchState();
  const [adding, setAdding] = useState(false);
  const [addTask, setAddTask] = useState(0);
  const [setupReady, setSetupReady] = useState(false);
  const [settingsVersion, setSettingsVersion] = useState(0);
  const tabsID = useId();
  const requestedView = params.get('connection_view');
  // Explicit tabs take precedence; old key detail links still infer the credentials tab.
  const view: ConnectionView =
    requestedView === 'entries' || requestedView === 'credentials' || requestedView === 'settings'
      ? requestedView
      : params.get('credential_id')
        ? 'credentials'
        : 'entries';
  const [visitedViews, setVisitedViews] = useState<ConnectionView[]>([view]);
  if (!visitedViews.includes(view)) setVisitedViews([...visitedViews, view]);
  const setView = (next: ConnectionView) =>
    setParams((previous) => {
      const updated = new URLSearchParams(previous);
      updated.set('connection_view', next);
      return updated;
    });
  const connection = useQuery({
    queryKey: [...connectionKeys.root(accountId), 'connection', id],
    queryFn: ({ signal }) => connectionAPI.get(id, signal),
  });
  const backParams = new URLSearchParams(params);
  backParams.delete('connection_id');
  clearDetailScope(backParams);
  const location = useLocation();
  const listBack = '/endpoints' + (backParams.size ? '?' + backParams.toString() : '');
  const back =
    donationReturnPath(location.state) ??
    (location.state?.returnTo
      ? listReturnPath(location.state, '/endpoints', '/issues', '/models')
      : listBack);
  const backLabel = back.startsWith('/charity/donations/')
    ? t('user.charity.backToDonation')
    : back.startsWith('/charity')
      ? t('user.charity.backToDonations')
      : back.split('?')[0] === '/models'
        ? t('user.services.backToModelSources')
        : back.startsWith('/issues')
          ? t('user.records.issues')
          : t('common.connections.backToConnections');
  const returnLink = (
    <Link to={back} state={endpointReturnState(location.state, back)}>
      {backLabel}
    </Link>
  );
  if (connection.isPending)
    return (
      <div className="page page--detail core-page core-stack">
        <PageHeader title={t('common.connections.title')} back={returnLink} />
        <CoreLoading />
      </div>
    );
  if (
    !connection.data ||
    (connection.error &&
      (!visitedViews.includes('settings') || !isTemporaryReadError(connection.error)))
  )
    return (
      <div className="page page--detail core-page core-stack">
        <PageHeader title={t('common.connections.title')} back={returnLink} />
        <CoreErrorPanel error={connection.error} onRetry={() => void connection.refetch()} />
      </div>
    );
  const unavailable = Boolean(connection.error);
  const tabs = [
    { value: 'entries', label: t('common.connections.entries') },
    { value: 'credentials', label: t('common.connections.credentials') },
    { value: 'settings', label: t('common.connections.editConnection') },
  ] as const;
  return (
    <div className="page page--detail core-page core-stack services-detail">
      <PageHeader
        title={connection.data.display_name}
        description={connection.data.note}
        back={returnLink}
        actions={
          view === 'entries' && !unavailable ? (
            <button
              type="button"
              className="nb-btn nb-btn--primary"
              onClick={() => {
                if (setupReady) {
                  setAddTask((task) => task + 1);
                  setSetupReady(false);
                }
                setAdding(true);
              }}
            >
              {t('common.connections.addEntry')}
            </button>
          ) : null
        }
      />
      <Tabs
        label={connection.data.display_name}
        value={view}
        onChange={setView}
        tabs={tabs.map((tab) => ({
          ...tab,
          id: tabsID + '-' + tab.value,
          panelId: tabsID + '-' + tab.value + '-panel',
        }))}
      />
      {unavailable && view !== 'settings' ? (
        <CoreErrorPanel error={connection.error} onRetry={() => void connection.refetch()} />
      ) : null}
      {tabs.map((tab) =>
        visitedViews.includes(tab.value) ? (
          <div
            key={tab.value}
            className="services-detail__panel"
            role="tabpanel"
            id={tabsID + '-' + tab.value + '-panel'}
            aria-labelledby={tabsID + '-' + tab.value}
            hidden={view !== tab.value || (unavailable && tab.value !== 'settings')}
          >
            {tab.value === 'settings' ? (
              <section className="nb-panel services-settings">
                <ConnectionEditor
                  key={settingsVersion}
                  accountId={accountId}
                  connection={connection.data}
                  readback={connection}
                  onSaved={() => {
                    setSettingsVersion((version) => version + 1);
                    setParams((previous) => {
                      if (previous.get('connection_view') !== 'settings') return previous;
                      const next = new URLSearchParams(previous);
                      next.set('connection_view', 'entries');
                      return next;
                    });
                  }}
                  onDeleted={() => setParams(backParams)}
                />
              </section>
            ) : tab.value === 'credentials' ? (
              <div className="nb-stack">
                <Note>{t('user.services.serviceKeysHelp')}</Note>
                <CredentialsPanel accountId={accountId} connectionId={id} />
              </div>
            ) : (
              <ConnectionEndpoints accountId={accountId} connectionId={id} />
            )}
          </div>
        ) : null,
      )}
      <Sheet
        key={addTask}
        open={adding && !unavailable}
        keepMounted
        size="lg"
        onClose={() => setAdding(false)}
        title={t('common.connections.addEntry')}
        closeLabel={t('common.connections.close')}
      >
        <ServiceCreateForm
          accountId={accountId}
          open={adding && !unavailable}
          connection={connection.data}
          onReady={setSetupReady}
          onManage={() => setAdding(false)}
        />
      </Sheet>
    </div>
  );
}

function ConnectionEndpoints({
  accountId,
  connectionId,
}: {
  accountId: string;
  connectionId: string;
}) {
  const [modelsLocked, setModelsLocked] = useState(false);
  const { t } = useTranslation();
  const [params, setParams] = useSearchState();
  const pager = useUrlPagePager({
    station: 'user',
    listType: 'service-endpoint-switch',
    scopeKey: accountId + ':' + connectionId,
    pageParam: 'service-endpoint-switch_page',
    pageSizeParam: 'service-endpoint-switch_page_size',
  });
  const query = useQuery({
    queryKey: [
      ...connectionKeys.root(accountId),
      connectionId,
      'endpoint-switch',
      pager.page,
      pager.pageSize,
    ],
    queryFn: ({ signal }) => connectionAPI.entries(connectionId, pager, '', signal),
  });
  const requested = params.get('endpoint_id') || params.get('entry_id');
  const requestedEntry = useQuery({
    queryKey: coreKeys.endpoint(accountId, requested || ''),
    queryFn: ({ signal }) => getEndpoint(requested!, signal),
    enabled: Boolean(requested) && !query.data?.data.some((row) => row.id === requested),
  });
  const selected = requested
    ? (query.data?.data.find((row) => row.id === requested) ?? requestedEntry.data)
    : query.data?.data[0];
  const endpointId = selected?.connection_id === connectionId ? selected.id : undefined;
  return (
    <div className="nb-stack">
      <QueryFeedback query={query} />
      <div {...pager.results(t('common.connections.entries'))} className="nb-stack">
        {query.isPending ? (
          <CoreLoading />
        ) : query.error ? (
          <CoreErrorPanel error={query.error} onRetry={() => void query.refetch()} />
        ) : query.data &&
          query.data.pagination.total_items !== '1' &&
          (query.data.data.length > 0 || selected) ? (
          <>
            <div className="services-entry-list">
              {/* An entry opened from a link stays listed even when it is on another page. */}
              {[
                ...(selected && !query.data.data.some((row) => row.id === selected.id)
                  ? [selected]
                  : []),
                ...query.data.data,
              ].map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="services-entry"
                  data-entry-id={row.id}
                  aria-pressed={row.id === selected?.id}
                  disabled={modelsLocked}
                  onClick={() =>
                    setParams((previous) => {
                      const next = new URLSearchParams(previous);
                      next.set('endpoint_id', row.id);
                      next.delete('key_id');
                      next.delete('focus_key_id');
                      for (const field of [...next.keys()])
                        if (/^(keys_|manual_|routes_)/.test(field)) next.delete(field);
                      return next;
                    })
                  }
                >
                  <strong>{row.note || row.base_url}</strong>
                  <span className="mono">{row.base_url}</span>
                </button>
              ))}
            </div>
            <PagePagination
              metadata={query.data.pagination}
              {...pager.controls}
              busy={modelsLocked || query.isFetching}
            />
          </>
        ) : null}
      </div>
      {query.data && !query.error ? (
        endpointId ? (
          <EndpointDetail
            key={endpointId}
            accountId={accountId}
            endpointId={endpointId}
            embedded
            onModelsLockChange={setModelsLocked}
          />
        ) : requestedEntry.isFetching ? (
          <CoreLoading />
        ) : requestedEntry.error ? (
          <CoreErrorPanel
            error={requestedEntry.error}
            onRetry={() => void requestedEntry.refetch()}
          />
        ) : (
          <Note>{t('user.services.noEndpoints')}</Note>
        )
      ) : null}
    </div>
  );
}
