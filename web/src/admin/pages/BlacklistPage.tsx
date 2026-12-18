import { Fields, FormActions } from '@shared/components/ui/Fields';
import { Field } from '@shared/components/ui/Field';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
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
import { revealPageResults, usePageResults } from '@shared/operations/usePageResults';
import { retainQueryScope } from '@shared/query/retain';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { useSearchState } from '@shared/operations/useSearchState';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { AsyncLeaveDialog } from '@shared/components/AsyncLeaveDialog';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { DirectoryFilterBar } from '@shared/components/DirectoryFilterBar';
import { useDirectoryChoice, useDirectoryFilters } from '@shared/operations/useDirectoryFilters';
import { TextSummary } from '@shared/components/TextSummary';
import { useDetailNavigation } from '@shared/operations/useDetailNavigation';
import { singleFilter } from '@shared/operations/useSearchDraft';
import { validDiscordID } from '@shared/utils/identifiers';
import { exceedsCodePointLimit, validManagementSearch } from '@shared/utils/textLimits';
import { Button, DataTable, MoreMenu, Note } from '@shared/components/ui';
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
      key={session.data?.admin.username ?? 'anonymous'}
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
  canAdd?: boolean;
  canReadUsers?: boolean;
  onAuthorityLoss?: () => void;
  /** Rendered inside a page that already owns the h1. */
  embedded?: boolean;
}

export function BlacklistManagement({
  role,
  accountID,
  canAdd = role === 'admin',
  canReadUsers = role === 'admin',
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
  const actor = useDirectoryChoice(params, 'actor_kind', label.actorKind, [
    ['', t('common.blacklist.all')],
    ...Object.entries(actorLabels),
  ]);
  const filters = useDirectoryFilters(params, setParams, {
    userField: 'actor_user_id',
    choices: [actor],
    close: ['event_account', 'event_page'],
  });
  const { valid: filtersValid } = filters;
  const q = filters.query.applied;
  const actorKind = actor.applied;
  const actorUserID = filters.user.applied;
  const filterDiscordID = filters.discord.applied;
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
  const eventID = singleFilter(params, 'event_account');
  const invalidEvent =
    eventID === null ||
    (!!eventID && (!validDiscordID(eventID) || (!!filterDiscordID && eventID !== filterDiscordID)));
  const selected = filtersValid && !invalidEvent ? eventID : '';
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
  const showEvents = (id: string) => {
    if (selected === id) setVisit((previous) => previous + 1);
    else setSelected(id);
  };
  const menuButton = useRef<HTMLButtonElement>(null);
  const dialogTarget = useRef<HTMLElement>(null);
  const feedbackRef = useCallback((node: HTMLDivElement | null) => {
    dialogTarget.current = node;
  }, []);
  type BlacklistIntent = { id: string; reason: string } & (
    { add: true } | { add: false; version: string; count: string }
  );
  const [confirmation, setConfirmation] = useState<BlacklistIntent | null>(null);
  const mutation = useRetainedOperation<BlacklistIntent, void>(
    async (input, key, context) => {
      if (input.add) await addBlacklist(role, input.id, input.reason, key, context.signal);
      else await removeBlacklist(input.id, input.version, key, context.signal);
      context.commit(() => {
        if (input.add) {
          setDiscordID('');
          setReason('');
          setPanelOpen(false);
        } else if (selected === input.id) setSelected('');
      });
    },
    () => client.invalidateQueries({ queryKey: listKeys }),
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
  const change = mutation.variables;
  const unknown = mutation.outcome === 'unknown';
  const pending = mutation.isPending || unknown;
  const reading =
    !accountID ||
    Boolean(sessionError) ||
    result.isPlaceholderData ||
    result.isFetching ||
    sessionFetching;
  const busy = pending || reading;
  const reloadList = () => {
    revealPageResults(listResults.id);
    void result.refetch();
  };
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
    if (!canAdd || !id || !why || invalidTarget || invalidReason || busy) return;
    mutation.reset();
    setConfirmation({ id, reason: why, add: true });
  };
  const feedback =
    mutation.isPending || change ? (
      <div
        className="blacklist-feedback nb-stack"
        aria-live="polite"
        ref={feedbackRef}
        tabIndex={-1}
        data-page-results=""
      >
        {mutation.isPending ? (
          <LoadingState />
        ) : change ? (
          <>
            {mutation.isSuccess ? (
              <Note tone="ok">
                <strong>Discord ID · {change.id}</strong>
                <p>{change.add ? label.added : label.removed}</p>
              </Note>
            ) : unknown ? (
              <Note tone="warn" title={t('common.blacklist.unknown')}>
                <p>
                  {change.add ? label.add : label.remove} · {change.id}
                </p>
                <p className="blacklist-confirm-reason">{change.reason}</p>
                <Button
                  type="button"
                  disabled={
                    Boolean(sessionError) ||
                    sessionFetching ||
                    !accountID ||
                    (change.add ? !canAdd : role !== 'admin')
                  }
                  onClick={() => {
                    dialogTarget.current?.focus({ preventScroll: true });
                    mutation.mutate(change);
                  }}
                >
                  {t(change.add ? 'common.blacklist.retryAdd' : 'common.blacklist.retryRemoval')}
                </Button>
              </Note>
            ) : !change.add && mutation.outcome === 'conflict' ? (
              <Note tone="warn">
                <strong>Discord ID · {change.id}</strong>
                <p>{t('common.blacklist.changed')}</p>
              </Note>
            ) : mutation.error ? (
              <ErrorState error={mutation.error} />
            ) : null}
          </>
        ) : null}
      </div>
    ) : null;
  const authorityError = [result.error, events.error, mutation.error].find(
    (error) => isUnauthorized(error) || isManagementForbidden(error),
  );
  if (authorityError) return <ErrorState error={authorityError} />;
  return (
    <div className="page blacklist-management">
      {(() => {
        const add = canAdd && (
          <Button
            variant="primary"
            disabled={!accountID || Boolean(sessionError) || pending}
            onClick={() => {
              mutation.reset();
              setPanelOpen(true);
            }}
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
      <AsyncLeaveDialog
        dirty={pending || !!discordID || !!reason}
        allowNavigation={({ currentLocation, nextLocation }) =>
          currentLocation.pathname === nextLocation.pathname &&
          new URLSearchParams(currentLocation.search).get('tab') ===
            new URLSearchParams(nextLocation.search).get('tab')
        }
      />
      {canAdd ? (
        <ExpandablePanel
          open={panelOpen}
          onClose={() => setPanelOpen(false)}
          title={label.addTitle}
          closeLabel={t('common.close')}
          busy={mutation.isPending}
        >
          <p className="blacklist-consequence">{label.description}</p>
          <form
            onSubmit={submit}
            className="nb-stack"
            onChange={() => {
              if (!pending) mutation.reset();
            }}
          >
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
        </ExpandablePanel>
      ) : null}
      <ConfirmDialog
        returnFocusRef={dialogTarget}
        open={
          confirmation !== null &&
          Boolean(accountID) &&
          (confirmation.add ? canAdd : role === 'admin') &&
          !isManagementForbidden(mutation.error) &&
          !isUnauthorized(mutation.error)
        }
        title={confirmation?.add ? label.addTitle : label.remove}
        description={
          <>
            <p>Discord ID: {confirmation?.id}</p>
            <p>{confirmation?.add ? label.description : t('common.governance.removeBlacklist')}</p>
            {confirmation && !confirmation.add && confirmation.count !== '0' ? (
              <p>
                {t(
                  confirmation.count === '1'
                    ? 'common.blacklist.oneReason'
                    : 'common.blacklist.reasonCount',
                  { total: confirmation.count },
                )}
              </p>
            ) : null}
            <p className="blacklist-confirm-reason">
              {confirmation?.add ? label.reason : t('common.blacklist.firstReason')} ·{' '}
              {confirmation?.reason}
            </p>
          </>
        }
        confirmLabel={confirmation?.add ? label.add : label.remove}
        danger
        busy={mutation.isPending}
        confirmDisabled={busy}
        onCancel={() => {
          dialogTarget.current = confirmation?.add ? null : menuButton.current;
          setConfirmation(null);
        }}
        onConfirm={() => {
          if (confirmation && !busy) {
            dialogTarget.current = null;
            mutation.mutate(confirmation);
            setConfirmation(null);
          }
        }}
      >
        {confirmation && !confirmation.add && confirmation.count !== '0' ? (
          <Button
            type="button"
            onClick={() => {
              dialogTarget.current = null;
              showEvents(confirmation.id);
              setConfirmation(null);
            }}
          >
            {t('common.blacklist.viewReasons')}
          </Button>
        ) : null}
      </ConfirmDialog>
      {feedback}
      <Card className="blacklist-results">
        <DirectoryFilterBar
          filters={filters}
          query={result}
          label={label.search}
          placeholder={t('common.blacklist.searchPlaceholder')}
        />
        {invalidEvent ? (
          <Note tone="warn">
            <p>{t('common.blacklist.repeatedAccount')}</p>
            <Button type="button" onClick={() => setSelected('')}>
              {t('common.blacklist.closeEvents')}
            </Button>
          </Note>
        ) : null}
        <div {...listResults} ref={listRef} aria-busy={result.isFetching}>
          {sessionError ? (
            <ErrorState error={sessionError} onRetry={refreshSession} />
          ) : !filters.showResults ? null : result.error ? (
            <ErrorState
              error={result.error}
              retryLabel={t('common.blacklist.reload')}
              onRetry={reloadList}
            />
          ) : !result.data ? (
            <LoadingState />
          ) : (
            <>
              {role === 'admin' &&
              result.data.data.some((item) => !item.version || item.event_count === undefined) ? (
                <Note tone="warn">
                  <p>{t('common.blacklist.versionMissing')}</p>
                  <Button disabled={reading} onClick={reloadList}>
                    {t('common.blacklist.reload')}
                  </Button>
                </Note>
              ) : null}
              {result.data.data.length === 0 ? (
                <EmptyState
                  title={
                    q || actorKind || actorUserID || filterDiscordID
                      ? label.empty
                      : t('common.blacklist.emptyInitial')
                  }
                  body={
                    q || actorKind || actorUserID || filterDiscordID
                      ? label.emptyBody
                      : t(
                          canAdd
                            ? 'common.blacklist.emptyInitialBody'
                            : 'common.blacklist.readOnly',
                        )
                  }
                />
              ) : (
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
                          {item.user_id && canReadUsers ? (
                            <Link
                              to={
                                role === 'admin'
                                  ? `/users?account_state=all&discord_id=${encodeURIComponent(item.discord_id)}`
                                  : `/steward?tab=users&account_state=all&discord_id=${encodeURIComponent(item.discord_id)}`
                              }
                            >
                              {label.account} #{item.user_id}
                            </Link>
                          ) : item.user_id ? (
                            <small>
                              {label.account} #{item.user_id}
                            </small>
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
                          onOpen={(trigger) => {
                            remember(trigger);
                            menuButton.current = trigger;
                          }}
                          label={`${label.action}: ${item.discord_id}`}
                          items={[
                            {
                              label: label.events,
                              disabled: reading || mutation.isPending,
                              onSelect: () => showEvents(item.discord_id),
                            },
                            ...(role === 'admin'
                              ? [
                                  {
                                    label: label.remove,
                                    danger: true,
                                    disabled:
                                      busy || !item.version || item.event_count === undefined,
                                    onSelect: () => {
                                      if (!item.version || item.event_count === undefined) return;
                                      mutation.reset();
                                      setConfirmation({
                                        id: item.discord_id,
                                        reason: item.reason,
                                        version: item.version,
                                        count: item.event_count,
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
              )}
            </>
          )}
        </div>
        {filters.showResults && !sessionError && !result.error && result.data ? (
          <PagePagination
            resultsId={listResults.id}
            metadata={result.data.pagination}
            requestedPage={pager.page}
            busy={reading || mutation.isPending}
            onPageChange={pager.setPage}
            onPageSizeChange={pager.setPageSize}
          />
        ) : null}
      </Card>
      {filters.showResults && selected && accountID && !sessionError && !sessionFetching ? (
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
