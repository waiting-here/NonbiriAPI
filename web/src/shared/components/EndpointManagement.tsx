import { Link, useLocation } from 'react-router';
import { TableCheckbox } from './ui/TableCheckbox';
import { useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { clearStationSession } from '@shared/charityManagement';
import {
  endpointKeys,
  ENDPOINT_TAGS,
  getEndpointsPage,
  getEndpointUsersPage,
  setEndpointTags,
  type EndpointOverview,
} from '@shared/operations/endpoints';
import type { ManagementRole } from '@shared/operations/managedUsers';
import { singleFilter, useSearchDraft } from '@shared/operations/useSearchDraft';
import { RepeatedFilterError, TextFilterBar } from './ui/TextFilterBar';
import { validManagementSearch } from '@shared/utils/textLimits';
import { validUserID } from '@shared/utils/identifiers';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { usePageTurnOnMount } from '@shared/operations/usePageResults';
import { useSearchState } from '@shared/operations/useSearchState';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { isStewardPermissionDenied, isUnauthorized } from '@shared/query/http';
import { formatCount } from '@shared/utils/formatNumber';
import { EmptyState, ErrorState, LoadingState, PageHeader, SectionHead } from './States';
import { StewardPermissionNotice } from './StewardPermissionNotice';
import { Button, DataTable, Field, Fold, Note, Panel, PanelBody } from './ui';
import { AsyncLeaveDialog } from './AsyncLeaveDialog';
import { EndpointTagResult, type EndpointTagChange } from './EndpointTagResult';
import { EndpointTagRules } from './EndpointTagRules';
import { endpointTagBadgeClass, endpointTagKeys } from './endpointTagLabels';
import './EndpointManagement.css';

type Props = {
  role: ManagementRole;
  account: string;
  scopeReady: boolean;
  canRead?: boolean;
  canTag?: boolean;
  canReadUsers?: boolean;
  canReadLogs?: boolean;
  sessionError?: unknown;
  back?: ReactNode;
  subnav?: ReactNode;
  embedded?: boolean;
};

function useEndpointAccessError(role: ManagementRole, error: unknown) {
  const client = useQueryClient();
  useEffect(() => {
    if (isUnauthorized(error)) clearStationSession(client, role);
    else if (role === 'steward' && isStewardPermissionDenied(error))
      void client.invalidateQueries({ queryKey: ['user', 'session'] });
  }, [client, role, error]);
}

function EndpointUsersPanel({
  role,
  account,
  baseURL,
  canReadUsers,
}: {
  canReadUsers: boolean;
  role: ManagementRole;
  account: string;
  baseURL: string;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'admin.endpoint-users',
    scopeKey: account,
    resetKey: baseURL,
    pageParam: 'endpoint_user_page',
    pageSizeParam: 'endpoint_user_page_size',
  });
  const result = useQuery({
    queryKey: endpointKeys.users(role, account, baseURL, pager.page, pager.pageSize),
    queryFn: ({ signal }) =>
      getEndpointUsersPage(role, baseURL, pager.page, pager.pageSize, signal),
    retry: false,
  });
  useEndpointAccessError(role, result.error);
  return (
    <div
      {...pager.results(t('management.endpoints.users'))}
      className="nb-stack"
      aria-busy={result.isFetching}
    >
      {result.isPending ? (
        <LoadingState />
      ) : isStewardPermissionDenied(result.error) ? (
        <StewardPermissionNotice />
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : result.data.data.length === 0 ? (
        <EmptyState title={t('common.noResults')} body={t('common.noResultsBody')} />
      ) : (
        <DataTable
          caption={t('management.endpoints.users')}
          rows={result.data.data}
          rowKey={(user) => user.user_id}
          columns={[
            {
              key: 'user',
              header: t('common.userId'),
              cell: 'title',
              render: (user) =>
                canReadUsers ? (
                  <Link
                    className="mono"
                    state={{ returnTo: location.pathname + location.search }}
                    to={
                      role === 'admin'
                        ? '/users?user=' + user.user_id
                        : '/steward?tab=users&user=' + user.user_id
                    }
                  >
                    {user.user_id}
                  </Link>
                ) : (
                  <span className="mono">{user.user_id}</span>
                ),
            },
            ...(['endpoint_count', 'key_count', 'enabled_count'] as const).map((key, index) => ({
              key,
              header: t(
                [
                  'management.endpoints.endpointCount',
                  'management.endpoints.keys',
                  'management.endpoints.enabledCount',
                ][index],
              ),
              cell: 'meta' as const,
              align: 'num' as const,
              mobileLabel: t(
                [
                  'management.endpoints.endpointCount',
                  'management.endpoints.keys',
                  'management.endpoints.enabledCount',
                ][index],
              ),
              render: (user: {
                endpoint_count: string;
                key_count: string;
                enabled_count: string;
              }) => formatCount(user[key]).display,
            })),
          ]}
        />
      )}
      {!result.error && result.data ? (
        <PagePagination
          alwaysShowJump
          metadata={result.data.pagination}
          {...pager.controls}
          busy={result.isFetching}
        />
      ) : null}
    </div>
  );
}

function validTagFilter(tag: string) {
  return tag === '' || tag === 'untagged' || ENDPOINT_TAGS.some((item) => item === tag);
}
const searchBytes = { bytes: 512 };

export function EndpointManagement({
  role,
  account,
  scopeReady,
  canRead = true,
  canTag = true,
  canReadUsers = role === 'admin',
  canReadLogs = role === 'admin',
  sessionError,
  back,
  subnav,
  embedded = false,
}: Props) {
  const { t } = useTranslation();
  const location = useLocation();
  const client = useQueryClient();
  const [params, setParams] = useSearchState();
  const rawQuery = singleFilter(params, 'q');
  const rawUser = singleFilter(params, 'user_id');
  const query = rawQuery ?? '';
  const userId = rawUser ?? '';
  const tag = singleFilter(params, 'tag') ?? 'invalid';
  const expanded = singleFilter(params, 'expanded_base_url');
  const [draft, setDraft] = useSearchDraft(rawQuery);
  const [userDraft, setUserDraft] = useSearchDraft(rawUser, 'user_id');
  const [tagDraft, setTagDraft] = useSearchDraft(tag, 'tag');
  const normalizedUser = userDraft.trim();
  const filtersValid =
    rawQuery !== null &&
    rawUser !== null &&
    validManagementSearch(query, searchBytes) &&
    (!userId || validUserID(userId)) &&
    validTagFilter(tag);
  const changed = userId !== normalizedUser || tag !== tagDraft;
  const showResults = filtersValid && !changed && draft === query && scopeReady && canRead;
  const repeatedQuery = rawQuery === null && !draft;
  const repeatedUser = rawUser === null && !normalizedUser;
  const userInvalid = !!normalizedUser && !validUserID(normalizedUser);
  const canApply =
    !userInvalid && !repeatedUser && !repeatedQuery && validManagementSearch(draft, searchBytes);
  const tagInvalid = !validTagFilter(tagDraft);
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'admin.endpoints',
    scopeKey: account,
    scopeReady,
    resetKey: JSON.stringify([query, tag, userId]),
  });
  const result = useQuery({
    queryKey: endpointKeys.list(role, account, query, pager.page, pager.pageSize, tag, userId),
    queryFn: ({ signal }) =>
      getEndpointsPage(role, query, pager.page, pager.pageSize, signal, tag, userId),
    retry: false,
    enabled: scopeReady && canRead && filtersValid,
  });
  const selectionScope = JSON.stringify([
    role,
    account,
    query,
    tag,
    userId,
    pager.page,
    pager.pageSize,
  ]);
  const [selection, setSelection] = useState<{ scope: string; urls: string[] }>({
    scope: '',
    urls: [],
  });
  const selectable =
    filtersValid && !result.error && canRead && canTag
      ? (result.data?.data.filter((group) => group.tag_rules.length === 0) ?? [])
      : [];
  const selected =
    selection.scope === selectionScope
      ? selection.urls.filter((url) => selectable.some((group) => group.base_url === url))
      : [];
  // Leaving a page or losing a match retires the selection. Keep it on a failed read.
  if (
    selection.scope !== selectionScope ||
    (selection.urls.length !== selected.length &&
      (!canRead || !canTag || !filtersValid || result.isSuccess))
  )
    setSelection({ scope: selectionScope, urls: selected });

  const [editTag, setEditTag] = useState<EndpointTagChange['tag']>(ENDPOINT_TAGS[0]);
  const { request, reveal } = usePageTurnOnMount();
  const root = [role === 'admin' ? 'admin' : 'user', 'operations', 'endpoints', account];
  const tags = useRetainedOperation<EndpointTagChange, void>(
    (change, key, context) =>
      setEndpointTags(role, change.urls, change.tag, change.add, key, context.signal),
    async (change, error, context) => {
      if (!error && change.batch)
        context.commit(() =>
          setSelection((current) =>
            current.scope === change.scope ? { scope: current.scope, urls: [] } : current,
          ),
        );
      await client.invalidateQueries({ queryKey: root });
    },
    root,
    { reconcileRejected: true },
  );
  useEndpointAccessError(role, result.error);
  const unknown = tags.outcome === 'unknown';
  const busy = tags.isPending || unknown;
  const send = (change: EndpointTagChange) => {
    request();
    tags.mutate(change);
  };
  const batch = (add: boolean) =>
    send({ scope: selectionScope, batch: true, urls: selected, tag: editTag, add });
  const change = tags.variables;
  const inRow =
    change &&
    !change.batch &&
    showResults &&
    !result.error &&
    result.data?.data.some((group) => group.base_url === change.urls[0])
      ? change.urls[0]
      : undefined;
  const feedback =
    change && canTag && !tags.isPending && (tags.error || tags.isSuccess) ? (
      <div tabIndex={-1} data-page-results="" ref={reveal}>
        <EndpointTagResult
          change={change}
          inRow={!!inRow}
          error={tags.error}
          retry={unknown && scopeReady ? () => send(change) : undefined}
        />
      </div>
    ) : null;
  const select = (urls: string[]) => setSelection({ scope: selectionScope, urls });
  const commitFilter = (nextQuery: string, nextUser: string, nextTag: string) => {
    if (!busy) tags.reset();
    setDraft(nextQuery);
    setUserDraft(nextUser);
    setTagDraft(nextTag);
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (nextTag) next.set('tag', nextTag);
      else next.delete('tag');
      if (nextQuery) next.set('q', nextQuery);
      else next.delete('q');
      if (nextUser) next.set('user_id', nextUser);
      else next.delete('user_id');
      next.set('page', '1');
      next.set('page_size', String(pager.pageSize));
      next.delete('expanded_base_url');
      next.delete('endpoint_user_page');
      return next;
    });
  };
  const clearDuplicate = (name: 'user_id' | 'q') => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete(name);
      next.set('page', '1');
      next.delete('expanded_base_url');
      next.delete('endpoint_user_page');
      return next;
    });
  };
  const toggleExpanded = (baseURL: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (result.data) next.set('page', result.data.pagination.page);
      if (next.get('expanded_base_url') === baseURL) next.delete('expanded_base_url');
      else next.set('expanded_base_url', baseURL);
      next.delete('endpoint_user_page');
      return next;
    });
  const header = embedded ? (
    <SectionHead
      title={t('management.endpoints.title')}
      description={t('management.endpoints.description')}
    />
  ) : (
    <PageHeader
      title={t('management.endpoints.title')}
      description={t('management.endpoints.description')}
      back={back}
    />
  );
  if (!canRead)
    return (
      <div className={embedded ? 'nb-stack' : 'page nb-stack'}>
        {header}
        {subnav}
        <StewardPermissionNotice />
      </div>
    );
  return (
    <div
      className={embedded ? 'nb-stack endpoint-management' : 'page nb-stack endpoint-management'}
    >
      {header}
      {subnav}
      <AsyncLeaveDialog
        dirty={busy}
        allowNavigation={({ currentLocation, nextLocation }) =>
          currentLocation.pathname === nextLocation.pathname
        }
      />
      <Fold
        title={t('management.endpoints.rules.title')}
        summary={t('management.endpoints.rules.summary')}
        lazy
      >
        <EndpointTagRules role={role} account={account} canTag={canTag} manualPending={busy} />
      </Fold>
      <Panel>
        <PanelBody>
          <TextFilterBar
            query={showResults ? result : undefined}
            label={t('management.endpoints.searchAria')}
            placeholder={t('management.endpoints.searchPlaceholder')}
            value={draft}
            appliedValue={query}
            onChange={setDraft}
            otherFiltersChanged={changed}
            limit={searchBytes}
            activeCount={Number(Boolean(query)) + Number(Boolean(userId)) + Number(Boolean(tag))}
            onSubmit={(value) => commitFilter(value, normalizedUser, tagDraft)}
            submitDisabled={userInvalid || repeatedUser || tagInvalid}
            searchError={
              repeatedQuery ? (
                <RepeatedFilterError onClear={() => clearDuplicate('q')} />
              ) : undefined
            }
            onReset={() => commitFilter('', '', '')}
          >
            <Field
              label={t('common.userId')}
              size="short"
              error={
                repeatedUser ? (
                  <RepeatedFilterError onClear={() => clearDuplicate('user_id')} />
                ) : userInvalid ? (
                  t('management.users.userIdInvalid')
                ) : undefined
              }
            >
              {(field) => (
                <input
                  {...field}
                  type="text"
                  inputMode="numeric"
                  aria-invalid={userInvalid || repeatedUser}
                  value={userDraft}
                  placeholder={t('management.endpoints.userPlaceholder')}
                  onChange={(event) => setUserDraft(event.target.value)}
                />
              )}
            </Field>
            <Field
              label={t('management.endpoints.tags')}
              size="short"
              error={tagInvalid ? t('common.invalidFilterChoice') : undefined}
            >
              {(field) => (
                <select
                  {...field}
                  aria-invalid={tagInvalid}
                  value={tagDraft}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (canApply && validTagFilter(next)) commitFilter(draft, normalizedUser, next);
                    else setTagDraft(next);
                  }}
                >
                  {tagInvalid ? (
                    <option disabled value={tagDraft}>
                      {t('common.chooseFilter')}
                    </option>
                  ) : null}
                  <option value="">{t('management.endpoints.allTags')}</option>
                  <option value="untagged">{t('management.endpoints.untagged')}</option>
                  {ENDPOINT_TAGS.map((value) => (
                    <option key={value} value={value}>
                      {t(endpointTagKeys[value])}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </TextFilterBar>
          <Note>{t('management.endpoints.noProbeNotice')}</Note>
          {showResults && userId ? (
            <p className="nb-muted">{t('management.endpoints.userFilterHint')}</p>
          ) : null}
          {!showResults ? null : canTag ? (
            <fieldset
              className="endpoint-batch-bar"
              disabled={busy || result.isFetching || !!result.error}
            >
              <span className="endpoint-batch-bar__count">
                <strong>{t('management.endpoints.selected', { count: selected.length })}</strong>
                {selected.length === 0 ? (
                  <span className="nb-small nb-muted">
                    {t('management.endpoints.selectForBatch')}
                  </span>
                ) : null}
              </span>
              <div className="endpoint-batch-bar__controls">
                <Field label={t('management.endpoints.tags')} size="short">
                  {(field) => (
                    <select
                      {...field}
                      value={editTag}
                      onChange={(event) =>
                        setEditTag(event.target.value as EndpointTagChange['tag'])
                      }
                    >
                      {ENDPOINT_TAGS.map((value) => (
                        <option key={value} value={value}>
                          {t(endpointTagKeys[value])}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                <Button type="button" disabled={selected.length === 0} onClick={() => batch(true)}>
                  {t('management.endpoints.addTag')}
                </Button>
                <Button type="button" disabled={selected.length === 0} onClick={() => batch(false)}>
                  {t('management.endpoints.removeTag')}
                </Button>
              </div>
            </fieldset>
          ) : (
            <Note>{t('management.endpoints.readOnly')}</Note>
          )}
          {!inRow ? feedback : null}
          {sessionError ? <ErrorState error={sessionError} /> : null}
          <div {...pager.results(t('management.endpoints.title'))} className="nb-stack">
            {!showResults ? null : result.isPending ? (
              <LoadingState />
            ) : isStewardPermissionDenied(result.error) ? (
              <StewardPermissionNotice />
            ) : result.error ? (
              <ErrorState
                error={result.error}
                retryLabel={t('management.endpoints.reloadList')}
                onRetry={() => void result.refetch()}
              />
            ) : result.data.data.length === 0 ? (
              <EmptyState title={t('common.noResults')} body={t('common.noResultsBody')} />
            ) : (
              <div className="nb-wide-table-region">
                <DataTable
                  caption={t('management.endpoints.title')}
                  rows={result.data.data}
                  rowKey={(group) => group.base_url}
                  columns={[
                    ...(canTag
                      ? [
                          {
                            key: 'select',
                            header: (
                              <TableCheckbox
                                indeterminate={
                                  selected.length > 0 && selected.length < selectable.length
                                }
                                text={t('management.endpoints.selectAll')}
                                title={t('management.endpoints.selectAll')}
                                aria-label={t('management.endpoints.selectAll')}
                                checked={
                                  selectable.length > 0 &&
                                  selectable.every((group) => selected.includes(group.base_url))
                                }
                                disabled={busy || result.isFetching || selectable.length === 0}
                                onChange={(event) =>
                                  select(
                                    event.target.checked
                                      ? selectable.map((group) => group.base_url)
                                      : [],
                                  )
                                }
                              />
                            ),
                            cell: 'select' as const,
                            render: (group: EndpointOverview) => (
                              <TableCheckbox
                                aria-label={t('management.endpoints.selectEndpoint', {
                                  url: group.base_url,
                                })}
                                checked={selected.includes(group.base_url)}
                                disabled={busy || result.isFetching || group.tag_rules.length > 0}
                                title={
                                  group.tag_rules.length
                                    ? t('management.endpoints.rules.managedBy', {
                                        patterns: group.tag_rules
                                          .map((rule) => rule.pattern)
                                          .join(', '),
                                      })
                                    : undefined
                                }
                                onChange={(event) =>
                                  select(
                                    event.target.checked
                                      ? [...selected, group.base_url]
                                      : selected.filter((url) => url !== group.base_url),
                                  )
                                }
                              />
                            ),
                          },
                        ]
                      : []),
                    {
                      key: 'url',
                      header: t('management.endpoints.baseUrl'),
                      cell: 'title',
                      render: (group) => (
                        <span className="mono endpoint-management-url">{group.base_url}</span>
                      ),
                    },
                    {
                      key: 'tags',
                      header: t('management.endpoints.tags'),
                      cell: 'status',
                      mobileLabel: t('management.endpoints.tags'),
                      render: (group) => (
                        <div className="nb-stack endpoint-tag-cell">
                          <div className="endpoint-tag-badges">
                            {group.tags.length
                              ? group.tags.map((value) => (
                                  <span className={endpointTagBadgeClass(value)} key={value}>
                                    {endpointTagKeys[value as keyof typeof endpointTagKeys]
                                      ? t(endpointTagKeys[value as keyof typeof endpointTagKeys])
                                      : value}
                                  </span>
                                ))
                              : t('management.endpoints.untagged')}
                          </div>
                          {inRow === group.base_url ? feedback : null}
                          {canTag && !group.tag_rules.length && (
                            <Fold plain title={t('management.endpoints.tags')}>
                              <div className="nb-actions">
                                {ENDPOINT_TAGS.map((tag) => (
                                  <Button
                                    size="sm"
                                    key={tag}
                                    aria-pressed={group.manual_tags.includes(tag)}
                                    disabled={busy || result.isFetching}
                                    onClick={() =>
                                      send({
                                        scope: selectionScope,
                                        batch: false,
                                        urls: [group.base_url],
                                        tag,
                                        add: !group.manual_tags.includes(tag),
                                      })
                                    }
                                  >
                                    {t(endpointTagKeys[tag])}
                                  </Button>
                                ))}
                              </div>
                            </Fold>
                          )}
                          {group.tag_rules.length ? (
                            <>
                              <p className="nb-muted endpoint-management-url">
                                {t('management.endpoints.rules.managedBy', {
                                  patterns: group.tag_rules.map((rule) => rule.pattern).join(', '),
                                })}
                              </p>
                              <Fold plain title={t('management.endpoints.rules.sources')}>
                                <p className="nb-muted">
                                  {t('management.endpoints.rules.manualOriginal')}:{' '}
                                  {group.manual_tags.length
                                    ? group.manual_tags
                                        .map((value) =>
                                          endpointTagKeys[value as keyof typeof endpointTagKeys]
                                            ? t(
                                                endpointTagKeys[
                                                  value as keyof typeof endpointTagKeys
                                                ],
                                              )
                                            : value,
                                        )
                                        .join(', ')
                                    : t('management.endpoints.untagged')}
                                </p>
                                <ul className="endpoint-rule-sources">
                                  {group.tag_rules.map((rule) => (
                                    <li key={rule.pattern}>
                                      <code>{rule.pattern}</code> ·{' '}
                                      {t(
                                        rule.action === 'remove'
                                          ? 'management.endpoints.rules.clearTags'
                                          : 'management.endpoints.rules.addTags',
                                      )}
                                      {rule.action === 'add'
                                        ? ': ' +
                                          rule.tags
                                            .map((value) =>
                                              endpointTagKeys[value as keyof typeof endpointTagKeys]
                                                ? t(
                                                    endpointTagKeys[
                                                      value as keyof typeof endpointTagKeys
                                                    ],
                                                  )
                                                : value,
                                            )
                                            .join(', ')
                                        : ''}
                                    </li>
                                  ))}
                                </ul>
                              </Fold>
                            </>
                          ) : null}
                        </div>
                      ),
                    },
                    ...(['user_count', 'endpoint_count', 'key_count'] as const).map(
                      (key, index) => ({
                        key,
                        header: t(
                          [
                            'management.endpoints.users',
                            'management.endpoints.endpointCount',
                            'management.endpoints.keys',
                          ][index],
                        ),
                        cell: 'meta' as const,
                        align: 'num' as const,
                        mobileLabel: t(
                          [
                            'management.endpoints.users',
                            'management.endpoints.endpointCount',
                            'management.endpoints.keys',
                          ][index],
                        ),
                        render: (group: {
                          user_count: string;
                          endpoint_count: string;
                          key_count: string;
                        }) => formatCount(group[key]).display,
                      }),
                    ),
                    {
                      key: 'expand',
                      header: t('common.workflow.actions'),
                      cell: 'action',
                      align: 'action',
                      render: (group) => (
                        <div className="nb-actions">
                          {canReadLogs && (
                            <Link
                              to={
                                (role === 'admin' ? '/logs?' : '/steward?tab=logs&') +
                                'endpoint_base_url=' +
                                encodeURIComponent(group.base_url)
                              }
                              state={{ returnTo: location.pathname + location.search }}
                            >
                              {t('management.users.viewLogs')}
                            </Link>
                          )}
                          <Button
                            type="button"
                            aria-expanded={expanded === group.base_url}
                            onClick={() => toggleExpanded(group.base_url)}
                          >
                            {t(
                              expanded === group.base_url
                                ? 'management.endpoints.hideUsers'
                                : 'management.endpoints.showUsers',
                            )}
                          </Button>
                        </div>
                      ),
                    },
                  ]}
                  renderDetail={(group) =>
                    expanded === group.base_url ? (
                      <EndpointUsersPanel
                        canReadUsers={canReadUsers}
                        role={role}
                        account={account}
                        baseURL={group.base_url}
                      />
                    ) : null
                  }
                />
              </div>
            )}
            {showResults && !result.error && result.data ? (
              <PagePagination
                alwaysShowJump
                metadata={result.data.pagination}
                {...pager.controls}
                busy={result.isFetching}
              />
            ) : null}
          </div>
        </PanelBody>
      </Panel>
    </div>
  );
}
