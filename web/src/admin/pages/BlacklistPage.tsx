import { Fields, FormActions } from '@shared/components/ui/Fields';
import { Field } from '@shared/components/ui/Field';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  SectionHead,
} from '@shared/components/States';
import { PagePagination } from '@shared/operations/PagePagination';
import { usePageResults } from '@shared/operations/usePageResults';
import { retainQueryScope } from '@shared/query/retain';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { useSearchState } from '@shared/operations/useSearchState';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { TextFilterBar } from '@shared/components/ui/TextFilterBar';
import { TextSummary } from '@shared/components/TextSummary';
import { useDetailNavigation } from '@shared/operations/useDetailNavigation';
import { useSearchDraft } from '@shared/operations/useSearchDraft';
import { validDiscordID, validUserID } from '@shared/utils/identifiers';
import { exceedsCodePointLimit, validManagementSearch } from '@shared/utils/textLimits';
import { Button, DataTable, MoreMenu } from '@shared/components/ui';
import { ExpandablePanel } from '@shared/components/ui/ExpandablePanel';
import './blacklist.css';
import { ReasonText } from '@shared/components/ReasonText';
import { isManagementForbidden, isUnauthorized } from '@shared/query/http';
import { clearStationSession } from '@shared/charityManagement';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useAdminSession } from '../data';
import type { ManagementRole } from '@shared/operations/managedUsers';
import {
  addBlacklist,
  getBlacklist,
  getBlacklistEvents,
  removeBlacklist,
} from '../features/operations/blacklist';

export function BlacklistPage() {
  const session = useAdminSession();
  return (
    <BlacklistManagement
      role="admin"
      accountID={session.data ? `admin:${session.data.admin.username}` : undefined}
      sessionError={session.error}
      sessionFetching={session.isFetching}
      refreshSession={() => void session.refetch()}
    />
  );
}

interface BlacklistManagementProps {
  role: ManagementRole;
  accountID?: string;
  sessionError: unknown;
  sessionFetching: boolean;
  refreshSession: () => void;
  onAuthorityLoss?: () => void;
  /** Rendered inside a page that already owns the h1. */
  embedded?: boolean;
}

export function BlacklistManagement({
  role,
  accountID,
  sessionError,
  sessionFetching,
  refreshSession,
  onAuthorityLoss,
  embedded = false,
}: BlacklistManagementProps) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const label = {
    title: t('common.blacklist.title'),
    description: t('common.blacklist.description'),
    addTitle: t('common.blacklist.addTitle'),
    reason: t('common.blacklist.reason'),
    add: t('common.blacklist.add'),
    added: t('common.blacklist.added'),
    removed: t('common.blacklist.removed'),
    invalidDiscord: t('common.account.discordInvalid'),
    invalidUser: t('management.users.userIdInvalid'),
    invalidReason: t('common.blacklist.reasonInvalid'),
    search: t('common.blacklist.search'),
    empty: t('common.blacklist.empty'),
    emptyBody: t('common.blacklist.emptyBody'),
    account: t('common.blacklist.account'),
    noAccount: t('common.blacklist.noAccount'),
    created: t('common.blacklist.created'),
    action: t('common.blacklist.action'),
    remove: t('common.blacklist.remove'),
    firstActor: t('common.blacklist.firstActor'),
    actorKind: t('common.blacklist.actorKind'),
    actorUserID: t('common.blacklist.actorUserID'),
    exactDiscord: t('common.blacklist.exactDiscord'),
    events: t('common.blacklist.events'),
    eventNote: t('common.blacklist.eventNote'),
    noEvents: t('common.blacklist.noEvents'),
  };
  const actorLabels = {
    admin: t('common.blacklist.actorAdmin'),
    steward5: t('common.blacklist.actorSteward5'),
    steward6: t('common.blacklist.actorSteward'),
    automatic: t('common.blacklist.actorAutomatic'),
    unknown: t('common.blacklist.actorUnknown'),
  };
  const client = useQueryClient();
  const [params, setParams] = useSearchState();
  const q = (params.get('q') ?? '').trim();
  const actorKind = params.get('actor_kind') ?? '';
  const actorUserID = params.get('actor_user_id') ?? '';
  const filterDiscordID = params.get('discord_id') ?? '';
  const invalidIdentity =
    (actorUserID !== '' && !validUserID(actorUserID)) ||
    (filterDiscordID !== '' && !validDiscordID(filterDiscordID));
  const filtersValid = !invalidIdentity && validManagementSearch(q, { bytes: 512 });
  const listKeys = role === 'admin' ? ['admin', 'blacklist'] : ['user', 'steward', 'blacklist'];
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'blacklist',
    scopeKey: accountID ?? 'anonymous',
    scopeReady: Boolean(accountID),
    resetKey: `${q}|${actorKind}|${actorUserID}|${filterDiscordID}`,
    clearOnWindowChange: 'event_account',
  });
  const listResults = usePageResults(label.title);
  const listScope = [...listKeys, accountID, q, actorKind, actorUserID, filterDiscordID];
  const result = useQuery({
    queryKey: [...listScope, pager.page, pager.pageSize],
    placeholderData: retainQueryScope(listScope),
    queryFn: ({ signal }) =>
      getBlacklist(
        role,
        pager.page,
        pager.pageSize,
        q,
        actorKind,
        actorUserID,
        filterDiscordID,
        signal,
      ),
    enabled: Boolean(accountID) && !sessionFetching && filtersValid,
    retry: false,
  });
  const [panelOpen, setPanelOpen] = useState(false);
  const [discordID, setDiscordID] = useState('');
  const [reason, setReason] = useState('');
  const [search, setSearch] = useSearchDraft(q);
  const [actorDraft, setActorDraft] = useSearchDraft(actorUserID, 'actor_user_id');
  const [discordDraft, setDiscordDraft] = useSearchDraft(filterDiscordID, 'discord_id');
  const invalidActor = actorDraft.trim() !== '' && !validUserID(actorDraft.trim());
  const invalidDiscord = discordDraft.trim() !== '' && !validDiscordID(discordDraft.trim());
  const eventID = params.get('event_account') ?? '';
  const selected = validDiscordID(eventID) ? eventID : '';
  const setSelected = (id: string) =>
    setParams((current) => {
      if (id) current.set('event_account', id);
      else current.delete('event_account');
      current.delete('event_page');
      return current;
    });
  const eventPager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'blacklist-events',
    scopeKey: accountID ?? 'anonymous',
    scopeReady: Boolean(accountID && selected),
    pageParam: 'event_page',
    pageSizeParam: 'event_page_size',
  });
  const eventResults = usePageResults(`${label.events}: ${selected}`);
  const eventScope = [...listKeys, 'events', accountID, selected];
  const events = useQuery({
    queryKey: [...eventScope, eventPager.page, eventPager.pageSize],
    placeholderData: retainQueryScope(eventScope),
    queryFn: ({ signal }) =>
      getBlacklistEvents(role, selected, eventPager.page, eventPager.pageSize, signal),
    enabled: Boolean(accountID && selected) && !sessionError && !sessionFetching,
    retry: false,
  });
  // Selecting the open account again should move back to its notes after the menu closes.
  const [visit, setVisit] = useState(0);
  const { listRef, detailRef, remember } = useDetailNavigation(
    selected ? `${selected}:${visit}` : '',
    !sessionFetching && (!filtersValid || !result.isPending),
  );
  const [notice, setNotice] = useState('');
  type BlacklistIntent = { id: string; reason: string; add: boolean };
  const [confirmation, setConfirmation] = useState<BlacklistIntent | null>(null);
  const mutation = useRetainedOperation<BlacklistIntent, void>(
    async (input, key, context) => {
      if (input.add) await addBlacklist(role, input.id, input.reason, key, context.signal);
      else await removeBlacklist(input.id, key, context.signal);
      context.commit(() => {
        setNotice(input.add ? label.added : label.removed);
        if (input.add) {
          setDiscordID('');
          setReason('');
          setPanelOpen(false);
        } else if (selected === input.id) setSelected('');
      });
    },
    () => client.invalidateQueries({ queryKey: listKeys }, { throwOnError: true }),
    listKeys,
  );
  useEffect(() => {
    if (isUnauthorized(mutation.error) || isManagementForbidden(mutation.error)) {
      onAuthorityLoss?.();
    }
  }, [mutation.error, onAuthorityLoss]);
  useEffect(() => {
    if (
      isUnauthorized(result.error) ||
      isManagementForbidden(result.error) ||
      isUnauthorized(events.error) ||
      isManagementForbidden(events.error)
    ) {
      if (onAuthorityLoss) onAuthorityLoss();
      else if ([result.error, events.error].some(isUnauthorized)) clearStationSession(client, role);
    }
  }, [client, events.error, onAuthorityLoss, result.error, role]);
  const busy =
    !accountID ||
    Boolean(sessionError) ||
    mutation.isPending ||
    mutation.outcome === 'unknown' ||
    result.isPlaceholderData ||
    result.isFetching ||
    sessionFetching;
  const id = discordID.trim();
  const why = reason.replace(/\r\n?/g, '\n');
  const invalidTarget = discordID !== '' && !validDiscordID(id);
  const invalidReason =
    reason !== '' &&
    (!why.trim() ||
      exceedsCodePointLimit(why, 2000) ||
      !validManagementSearch(why.replace(/[\n\t]/g, ''), 2000));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!id || !why || invalidTarget || invalidReason || busy) return;
    setNotice('');
    mutation.reset();
    setConfirmation({ id, reason: why, add: true });
  };
  const applySearch = (term: string) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (term) next.set('q', term);
      else next.delete('q');
      if (discordDraft.trim()) next.set('discord_id', discordDraft.trim());
      else next.delete('discord_id');
      if (actorDraft.trim()) next.set('actor_user_id', actorDraft.trim());
      else next.delete('actor_user_id');
      if (actorKind) next.set('actor_kind', actorKind);
      else next.delete('actor_kind');
      next.set('page', '1');
      next.delete('event_account');
      next.delete('event_page');
      return next;
    });
  };
  const feedback = (
    <>
      {notice ? <p role="status">{notice}</p> : null}
      {mutation.error ? (
        <ErrorState
          error={mutation.error}
          onRetry={() => {
            if (mutation.variables) mutation.mutate(mutation.variables);
          }}
        />
      ) : null}
      {mutation.refreshError ? (
        <ErrorState error={mutation.refreshError} onRetry={() => void mutation.refresh()} />
      ) : null}
    </>
  );
  const authorityError = [result.error, events.error, mutation.error].find(
    (error) => isUnauthorized(error) || isManagementForbidden(error),
  );
  if (authorityError) return <ErrorState error={authorityError} />;
  return (
    <div className="page blacklist-management">
      {(() => {
        const add = (
          <Button
            variant="primary"
            disabled={!accountID || Boolean(sessionError)}
            onClick={() => setPanelOpen(true)}
          >
            {label.addTitle}
          </Button>
        );
        return embedded ? (
          <SectionHead title={label.title} description={label.description} actions={add} />
        ) : (
          <PageHeader title={label.title} description={label.description} actions={add} />
        );
      })()}
      <ExpandablePanel
        open={panelOpen}
        onClose={() => setPanelOpen(false)}
        title={label.addTitle}
        closeLabel={t('common.close')}
        busy={mutation.isPending}
      >
        <p className="blacklist-consequence">{label.description}</p>
        <form onSubmit={submit} className="nb-stack" onChange={() => setNotice('')}>
          <Fields>
            <Field
              label="Discord ID"
              size="short"
              error={invalidTarget ? label.invalidDiscord : undefined}
            >
              {(field) => (
                <input
                  {...field}
                  value={discordID}
                  onChange={(event) => setDiscordID(event.target.value)}
                  inputMode="numeric"
                  autoComplete="off"
                  required
                  disabled={busy}
                />
              )}
            </Field>
            <Field
              label={label.reason}
              size="long"
              error={invalidReason ? label.invalidReason : undefined}
            >
              {(field) => (
                <textarea
                  {...field}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  required
                  disabled={busy}
                />
              )}
            </Field>
          </Fields>
          <FormActions>
            <Button
              type="submit"
              variant="danger"
              disabled={busy || invalidTarget || invalidReason}
            >
              {label.add}
            </Button>
          </FormActions>
        </form>
        {panelOpen ? feedback : null}
      </ExpandablePanel>
      <ConfirmDialog
        open={
          confirmation !== null &&
          Boolean(accountID) &&
          !isManagementForbidden(mutation.error) &&
          !isUnauthorized(mutation.error)
        }
        title={confirmation?.add ? label.addTitle : label.remove}
        description={
          <>
            <p>Discord ID: {confirmation?.id}</p>
            <p>{confirmation?.add ? label.description : t('common.governance.removeBlacklist')}</p>
            <p>
              {label.reason}: {confirmation?.reason}
            </p>
          </>
        }
        confirmLabel={confirmation?.add ? label.add : label.remove}
        danger
        busy={mutation.isPending}
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          if (confirmation) {
            mutation.mutate(confirmation);
            setConfirmation(null);
          }
        }}
      />
      {!panelOpen ? feedback : null}
      <Card className="blacklist-results">
        <TextFilterBar
          appliedValue={q}
          otherFiltersChanged={
            actorDraft.trim() !== actorUserID || discordDraft.trim() !== filterDiscordID
          }
          query={result}
          label={label.search}
          value={search}
          onChange={setSearch}
          placeholder={t('common.blacklist.searchPlaceholder')}
          limit={{ bytes: 512 }}
          trim
          secondaryAlwaysVisible={invalidIdentity}
          submitDisabled={invalidActor || invalidDiscord}
          onSubmit={applySearch}
          activeCount={[actorKind, actorUserID, filterDiscordID].filter(Boolean).length}
          onReset={() => {
            setSearch('');
            setActorDraft('');
            setDiscordDraft('');
            setParams((previous) => {
              const next = new URLSearchParams(previous);
              for (const key of [
                'q',
                'actor_kind',
                'actor_user_id',
                'discord_id',
                'event_account',
                'event_page',
              ])
                next.delete(key);
              next.set('page', '1');
              return next;
            });
          }}
          secondary={
            <>
              <Field
                label={label.exactDiscord}
                size="short"
                error={invalidDiscord ? label.invalidDiscord : undefined}
              >
                {(field) => (
                  <input
                    {...field}
                    value={discordDraft}
                    placeholder="Discord ID"
                    onChange={(event) => setDiscordDraft(event.target.value)}
                    inputMode="numeric"
                  />
                )}
              </Field>
              <Field label={label.actorKind} size="short">
                {(field) => (
                  <select
                    {...field}
                    value={actorKind}
                    onChange={(event) =>
                      setParams((previous) => {
                        const next = new URLSearchParams(previous);
                        if (event.target.value) next.set('actor_kind', event.target.value);
                        else next.delete('actor_kind');
                        next.set('page', '1');
                        next.delete('event_account');
                        next.delete('event_page');
                        return next;
                      })
                    }
                  >
                    <option value="">{t('common.blacklist.all')}</option>
                    <option value="admin">{actorLabels.admin}</option>
                    <option value="steward5">{actorLabels.steward5}</option>
                    <option value="steward6">{actorLabels.steward6}</option>
                    <option value="automatic">{actorLabels.automatic}</option>
                    <option value="unknown">{actorLabels.unknown}</option>
                  </select>
                )}
              </Field>
              <Field
                label={label.actorUserID}
                size="short"
                error={invalidActor ? label.invalidUser : undefined}
              >
                {(field) => (
                  <input
                    {...field}
                    value={actorDraft}
                    placeholder="#ID"
                    onChange={(event) => setActorDraft(event.target.value)}
                    inputMode="numeric"
                  />
                )}
              </Field>
            </>
          }
        />
        {sessionError ? (
          <ErrorState error={sessionError} onRetry={refreshSession} />
        ) : !filtersValid ? null : result.error ? (
          <ErrorState error={result.error} onRetry={() => void result.refetch()} />
        ) : !result.data ? (
          <LoadingState />
        ) : (
          <>
            {result.data.data.length === 0 ? (
              <EmptyState
                title={
                  params.get('q') || actorKind || actorUserID || filterDiscordID
                    ? label.empty
                    : t('common.blacklist.emptyInitial')
                }
                body={
                  params.get('q') || actorKind || actorUserID || filterDiscordID
                    ? label.emptyBody
                    : t('common.blacklist.emptyInitialBody')
                }
              />
            ) : (
              <div
                {...listResults}
                ref={listRef}
                aria-busy={result.isFetching}
                onFocusCapture={(event) => remember(event.target)}
              >
                <DataTable
                  caption={label.title}
                  rows={result.data.data}
                  rowKey={(item) => item.discord_id}
                  columns={[
                    {
                      key: 'discord',
                      header: 'Discord ID',
                      cell: 'title',
                      render: (item) => (
                        <div className="blacklist-identity">
                          <code>{item.discord_id}</code>
                          {item.user_id ? (
                            <Link
                              to={
                                role === 'admin'
                                  ? `/users?account_state=all&discord_id=${encodeURIComponent(item.discord_id)}`
                                  : `/steward?tab=users&account_state=all&discord_id=${encodeURIComponent(item.discord_id)}`
                              }
                            >
                              {label.account} #{item.user_id}
                            </Link>
                          ) : (
                            <small>{label.noAccount}</small>
                          )}
                        </div>
                      ),
                    },
                    {
                      key: 'reason',
                      header: label.reason,
                      cell: 'meta',
                      mobileLabel: label.reason,
                      render: (item) => (
                        <div>
                          <TextSummary
                            className="blacklist-first-reason"
                            text={item.reason}
                            moreLabel={t('common.blacklist.fullReason')}
                          />
                        </div>
                      ),
                    },
                    {
                      key: 'actor',
                      header: label.firstActor,
                      cell: 'meta',
                      mobileLabel: label.firstActor,
                      render: (item) => (
                        <>
                          {actorLabels[item.first_actor_kind]}
                          {item.first_actor_user_id ? ` #${item.first_actor_user_id}` : ''}
                        </>
                      ),
                    },
                    {
                      key: 'time',
                      header: label.created,
                      cell: 'meta',
                      mobileLabel: label.created,
                      render: (item) => formatDateTime(item.created_at),
                    },
                    {
                      key: 'action',
                      header: label.action,
                      cell: 'action',
                      render: (item) => (
                        <MoreMenu
                          label={`${label.action}: ${item.discord_id}`}
                          items={[
                            {
                              label: label.events,
                              disabled: busy,
                              onSelect: () => {
                                if (selected === item.discord_id)
                                  setVisit((previous) => previous + 1);
                                else setSelected(item.discord_id);
                              },
                            },
                            ...(role === 'admin'
                              ? [
                                  {
                                    label: label.remove,
                                    danger: true,
                                    disabled: busy,
                                    onSelect: () => {
                                      setNotice('');
                                      setConfirmation({
                                        id: item.discord_id,
                                        reason: item.reason,
                                        add: false,
                                      });
                                    },
                                  },
                                ]
                              : []),
                          ]}
                        />
                      ),
                    },
                  ]}
                />
              </div>
            )}
            <PagePagination
              resultsId={listResults.id}
              metadata={result.data.pagination}
              requestedPage={pager.page}
              busy={busy}
              onPageChange={pager.setPage}
              onPageSizeChange={pager.setPageSize}
            />
          </>
        )}
      </Card>
      {selected && accountID && !sessionError && !sessionFetching ? (
        <div
          {...eventResults}
          className="blacklist-events"
          ref={detailRef}
          role="region"
          aria-busy={events.isFetching}
        >
          <Card>
            <SectionHead
              title={`${label.events}: ${selected}`}
              actions={
                <Button variant="ghost" onClick={() => setSelected('')}>
                  {t('common.blacklist.close')}
                </Button>
              }
            />
            <QueryFeedback query={events} />
            {events.isPending ? (
              <LoadingState />
            ) : events.error ? (
              <ErrorState error={events.error} onRetry={() => void events.refetch()} />
            ) : events.data.data.length === 0 ? (
              <p>{label.noEvents}</p>
            ) : (
              <ul>
                {events.data.data.map((event) => (
                  <li key={event.id}>
                    {formatDateTime(event.created_at)} · {actorLabels[event.actor_kind]}
                    {event.actor_user_id ? ` #${event.actor_user_id}` : ''} · {label.eventNote}:{' '}
                    <ReasonText reason={event.safe_note} reasonCodes={event.reason_codes} />
                  </li>
                ))}
              </ul>
            )}
            {events.data && (
              <PagePagination
                resultsId={eventResults.id}
                metadata={events.data.pagination}
                requestedPage={eventPager.page}
                onPageChange={eventPager.setPage}
                onPageSizeChange={eventPager.setPageSize}
                busy={events.isFetching}
              />
            )}
          </Card>
        </div>
      ) : null}
    </div>
  );
}
