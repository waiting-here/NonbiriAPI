import { validTitleLength, checkAnnouncementContent } from '@shared/operations/announcementDraft';
import { AnnouncementContentFields } from './AnnouncementContentFields';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { useScopedListSearch } from '@shared/operations/useScopedListSearch';
import { useAnnouncementReturn } from '@shared/operations/useAnnouncementReturn';
import { DataTable } from '@shared/components/ui/DataTable';
import { Field } from '@shared/components/ui/Field';
import { Fields, FormActions } from '@shared/components/ui/Fields';
import { FilterBar } from '@shared/components/ui/FilterBar';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { Button } from '@shared/components/ui/Button';
import { managementRoot, type ManagementRole } from '@shared/operations/managedUsers';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useSearchState } from '@shared/operations/useSearchState';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { clearStationSession } from '@shared/charityManagement';
import { TimeInput } from '@shared/components/TimeInput';
import {
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  SectionHead,
  StatusBadge,
} from '@shared/components/States';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { createTimeDraft, timeDraftValueOrOriginal, type TimeDraft } from '@shared/time';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { isForbidden, isUnauthorized } from '@shared/query/http';
import {
  managedAnnouncementKeys,
  createAnnouncement,
  getAdminAnnouncementsPage,
  type AnnouncementSeverity,
  type AnnouncementState,
} from '@shared/operations/managedAnnouncements';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import '@shared/operations/operations.css';

// The creator stays mounted across list changes. A different steward tab or
// announcement, even on the same path, can replace it.
function creatorContext(search: string): string {
  const params = new URLSearchParams(search);
  for (const key of ['state', 'severity', 'page', 'page_size']) params.delete(key);
  return params.toString();
}

interface AnnouncementDraft {
  title_zh: string;
  body_zh: string;
  title_en: string;
  body_en: string;
  severity: string;
  pinned: boolean;
  dismissible: boolean;
  expires: TimeDraft;
}

interface AnnouncementCreateInput {
  title_zh: string;
  body_zh: string;
  title_en: string;
  body_en: string;
  severity: string;
  pinned: boolean;
  dismissible: boolean;
  expires_at: number | null;
}

export function AnnouncementManagement({
  role,
  canManage = role === 'admin',
  account,
  sessionError,
  onAuthorityLoss,
  embedded = false,
}: {
  role: ManagementRole;
  canManage?: boolean;
  account: string | undefined;
  sessionError?: unknown;
  onAuthorityLoss?: () => void;
  /** Render a section heading when another page already owns the h1. */
  embedded?: boolean;
}) {
  const formatDateTime = useDateTimeFormatter();
  const { t, i18n } = useTranslation();
  const preferZh = Boolean(i18n.resolvedLanguage?.startsWith('zh'));
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchState();
  const client = useQueryClient();
  const state =
    params.getAll('state').length === 1 &&
    ['draft', 'published', 'withdrawn', 'expired'].includes(params.get('state') ?? '')
      ? params.get('state')!
      : '';
  const severity =
    params.getAll('severity').length === 1 &&
    ['info', 'warning', 'important'].includes(params.get('severity') ?? '')
      ? params.get('severity')!
      : '';
  const accountID = account;
  const root = managementRoot(role);
  const detailPath = (id: string) =>
    role === 'admin'
      ? `/announcements/${encodeURIComponent(id)}`
      : `/steward?tab=announcements&announcement=${encodeURIComponent(id)}`;
  const {
    draft: titleSearch,
    setDraft: setTitleSearch,
    applied: titleQuery,
    apply: applyTitleSearch,
    listSearch,
  } = useScopedListSearch(
    accountID && !sessionError ? role + ':announcements:' + accountID : '',
    validTitleLength,
  );
  const [reviewed, setReviewed] = useState(false);
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'announcements',
    scopeKey: accountID ?? 'anonymous',
    scopeReady: Boolean(accountID) && !sessionError,
    resetKey: `${state}\u0000${severity}\u0000${titleQuery}`,
  });
  const savedDestination = useRef<string | undefined>(undefined);
  const [separate, setSeparate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<AnnouncementDraft>(() => ({
    title_zh: '',
    body_zh: '',
    title_en: '',
    body_en: '',
    severity: 'info',
    pinned: false,
    dismissible: true,
    expires: createTimeDraft(null, 'minute'),
  }));
  const updateDraft = <K extends keyof AnnouncementDraft>(key: K, value: AnnouncementDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const list = useQuery({
    queryKey: managedAnnouncementKeys.page(
      role,
      accountID ?? 'none',
      state,
      severity,
      pager.page,
      pager.pageSize,
      titleQuery,
    ),
    queryFn: ({ signal }) =>
      getAdminAnnouncementsPage(
        state,
        severity,
        pager.page,
        pager.pageSize,
        signal,
        role,
        titleQuery,
      ),
    enabled: Boolean(accountID) && !sessionError,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[3] === accountID &&
      previousQuery?.queryKey[4] === state &&
      previousQuery?.queryKey[5] === severity &&
      (previousQuery?.queryKey[8] ?? '') === titleQuery
        ? previous
        : undefined,
    retry: false,
  });
  const create = useRetainedOperation(
    (input: AnnouncementCreateInput, key) => createAnnouncement(input, key, role),
    async () => {
      await list.refetch();
    },
    root,
  );
  const expiry = timeDraftValueOrOriginal(draft.expires);
  const searchValid = validTitleLength(titleSearch);
  const uncertain = create.outcome === 'unknown';
  const locked = create.isPending || create.isSuccess || (uncertain && !separate);
  const pageData = list.data;
  const busy = list.isFetching;
  const { announcementSource, remember } = useAnnouncementReturn(Boolean(pageData) && !busy);
  const returnParams = new URLSearchParams(location.search);
  returnParams.set('page', pageData?.pagination.page ?? pager.page);
  returnParams.set('page_size', String(pager.pageSize));
  const returnTo = `${role === 'admin' ? '/announcements' : '/steward'}?${returnParams.toString()}`;
  const setFilter = (name: 'state' | 'severity', value: string) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete(name);
      if (value) next.set(name, value);
      next.set('page', '1');
      next.set('page_size', String(pager.pageSize));
      return next;
    });
  };
  const draftValid = checkAnnouncementContent(draft).valid && expiry !== undefined;
  const input: AnnouncementCreateInput = {
    title_zh: draft.title_zh,
    body_zh: draft.body_zh,
    title_en: draft.title_en,
    body_en: draft.body_en,
    severity: draft.severity,
    pinned: draft.pinned,
    dismissible: draft.dismissible,
    expires_at: expiry ?? null,
  };
  const original = uncertain ? create.variables : undefined;
  const changed = !!original && JSON.stringify(input) !== JSON.stringify(original);
  const submitCreate = (value: AnnouncementCreateInput) => {
    if (!canManage || create.isPending || create.isSuccess || !accountID || sessionError) return;
    setSeparate(false);
    create.mutate(value, {
      onSuccess: (receipt) => {
        const destination = detailPath(receipt.id);
        savedDestination.current = destination;
        navigate(destination, { state: { returnTo, listSearch } });
      },
    });
  };
  const authorityError = list.error ?? create.error;
  useEffect(() => {
    if (isUnauthorized(authorityError) || isForbidden(authorityError)) {
      if (onAuthorityLoss) onAuthorityLoss();
      else if (isUnauthorized(authorityError)) clearStationSession(client, role);
    }
  }, [client, authorityError, role, onAuthorityLoss]);
  const stateLabels: Record<AnnouncementState, string> = {
    draft: t('management.announcements.state.draft'),
    published: t('management.announcements.state.published'),
    withdrawn: t('management.announcements.state.withdrawn'),
    expired: t('management.announcements.state.expired'),
  };
  const severityLabels: Record<AnnouncementSeverity, string> = {
    info: t('management.announcements.severity.info'),
    warning: t('management.announcements.severity.warning'),
    important: t('management.announcements.severity.important'),
  };
  const severityOptions = Object.entries(severityLabels).map(([value, label]) => ({
    value,
    label,
  }));
  if (isUnauthorized(authorityError) || isForbidden(authorityError))
    return <ErrorState error={authorityError} />;
  const intro = t(
    canManage ? 'management.announcements.description' : 'management.announcements.readOnly',
  );
  const createAction = canManage && (
    <Button
      variant="primary"
      type="button"
      disabled={locked || !accountID || Boolean(sessionError)}
      onClick={() => setCreating((value) => !value)}
    >
      {creating
        ? t('management.announcements.closeCreator')
        : t('management.announcements.createDraft')}
    </Button>
  );
  return (
    <div className="page nb-page-stack">
      <DraftLeaveGuard
        dirty={Boolean(
          create.isPending ||
          uncertain ||
          (!create.isSuccess &&
            (draft.title_zh ||
              draft.title_en ||
              draft.body_zh ||
              draft.body_en ||
              draft.pinned ||
              !draft.dismissible ||
              draft.severity !== 'info' ||
              expiry !== null)),
        )}
        allowNavigation={({ currentLocation, nextLocation }) =>
          nextLocation.pathname + nextLocation.search === savedDestination.current ||
          (nextLocation.pathname === currentLocation.pathname &&
            creatorContext(nextLocation.search) === creatorContext(currentLocation.search))
        }
      />
      {embedded ? (
        <SectionHead
          title={t('management.announcements.title')}
          description={intro}
          actions={createAction}
        />
      ) : (
        <PageHeader
          title={t('management.announcements.title')}
          description={intro}
          actions={createAction}
        />
      )}
      {canManage && creating ? (
        <Card>
          <h2>{t('management.announcements.newDraft')}</h2>
          <p>{t('management.announcements.draftHint')}</p>
          <AnnouncementContentFields
            disabled={locked}
            draft={draft}
            onReview={() => setReviewed(true)}
            onChange={updateDraft}
          />
          {reviewed && !draftValid ? (
            <p className="field-error" role="alert">
              {t('management.announcements.validation')}
            </p>
          ) : null}
          {/* Keep validation outside the fieldset. Inserting a sibling before a size
              container here can collapse all its controls in Chromium. */}
          <fieldset disabled={locked} className="nb-fieldset nb-stack">
            <Fields className="announcement-settings">
              <Field label={t('management.announcements.severityLabel')} size="short">
                {(field) => (
                  <WrappingSelect
                    {...field}
                    value={draft.severity}
                    onChange={(event) => updateDraft('severity', event.target.value)}
                    options={severityOptions}
                  />
                )}
              </Field>
              <TimeInput
                disabled={locked}
                station={role === 'admin' ? 'admin' : 'steward'}
                label={t('management.announcements.expiryOptional')}
                draft={draft.expires}
                onChange={(update) =>
                  setDraft((current) => ({
                    ...current,
                    expires: update(current.expires),
                  }))
                }
              />
              <Field label={t('management.announcements.pinned')} size="short">
                {(field) => (
                  <input
                    {...field}
                    type="checkbox"
                    checked={draft.pinned}
                    onChange={(event) => updateDraft('pinned', event.target.checked)}
                  />
                )}
              </Field>
              <Field label={t('management.announcements.dismissible')} size="short">
                {(field) => (
                  <input
                    {...field}
                    type="checkbox"
                    checked={draft.dismissible}
                    onChange={(event) => updateDraft('dismissible', event.target.checked)}
                  />
                )}
              </Field>
            </Fields>
          </fieldset>
          {create.error && !uncertain ? <ErrorState error={create.error} /> : null}
          {create.isSuccess || create.isPending ? (
            <p role="status">
              {t(
                create.isSuccess
                  ? 'management.announcements.opening'
                  : 'management.announcements.creating',
              )}
            </p>
          ) : null}
          {original && !create.isPending ? (
            <div role="alert" className="nb-stack">
              <p>
                {t(
                  separate
                    ? 'management.announcements.otherDraftHelp'
                    : 'management.announcements.unknownCreate',
                )}
              </p>
              {!separate && (
                <FormActions>
                  <Button
                    variant="primary"
                    disabled={!accountID || Boolean(sessionError)}
                    onClick={() => submitCreate(original)}
                  >
                    {t('management.announcements.retryCreate')}
                  </Button>
                  <Button variant="secondary" onClick={() => setSeparate(true)}>
                    {t('management.announcements.otherDraft')}
                  </Button>
                </FormActions>
              )}
            </div>
          ) : null}
          {(!original || separate) && (
            <FormActions>
              <Button
                variant="primary"
                type="button"
                disabled={locked || !draftValid || !accountID || Boolean(sessionError)}
                onClick={() => submitCreate(input)}
              >
                {t(
                  original && !changed
                    ? 'management.announcements.retryCreate'
                    : 'management.announcements.createPrivateDraft',
                )}
              </Button>
            </FormActions>
          )}
        </Card>
      ) : null}
      <Card className="announcement-records">
        <FilterBar
          query={list}
          activeCount={[state, severity, titleQuery].filter(Boolean).length}
          submitDisabled={!searchValid}
          onSubmit={() => applyTitleSearch()}
          search={
            <>
              <Field
                label={t('common.announcementTitleSearch')}
                error={searchValid ? undefined : t('management.announcements.titleTooLong')}
              >
                {(field) => (
                  <input
                    {...field}
                    type="search"
                    value={titleSearch}
                    onChange={(event) => setTitleSearch(event.target.value)}
                  />
                )}
              </Field>
              <Field label={t('management.announcements.stateLabel')} size="short">
                {(field) => (
                  <WrappingSelect
                    {...field}
                    value={state}
                    onChange={(event) => {
                      setFilter('state', event.target.value);
                    }}
                    options={[
                      { value: '', label: t('management.announcements.all') },
                      ...Object.entries(stateLabels).map(([value, label]) => ({ value, label })),
                    ]}
                  />
                )}
              </Field>
              <Field label={t('management.announcements.severityLabel')} size="short">
                {(field) => (
                  <WrappingSelect
                    {...field}
                    value={severity}
                    onChange={(event) => {
                      setFilter('severity', event.target.value);
                    }}
                    options={[
                      { value: '', label: t('management.announcements.all') },
                      ...severityOptions,
                    ]}
                  />
                )}
              </Field>
              {state || severity || titleQuery ? (
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() =>
                    applyTitleSearch('', (params) => {
                      params.delete('state');
                      params.delete('severity');
                    })
                  }
                >
                  {t('common.resetFilter')}
                </Button>
              ) : null}
            </>
          }
        />
        <div {...pager.results(t('management.announcements.title'))} className="nb-stack">
          {sessionError ? (
            <ErrorState error={sessionError} />
          ) : list.isPending || list.isPlaceholderData ? (
            <LoadingState />
          ) : list.error ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : pageData ? (
            <>
              {pageData.data.length === 0 ? (
                <EmptyState
                  title={t('management.announcements.emptyTitle')}
                  body={t('management.announcements.emptyBody')}
                />
              ) : (
                <div aria-busy={busy}>
                  <DataTable
                    caption={t('management.announcements.title')}
                    rows={pageData.data}
                    rowKey={(item) => item.id}
                    columns={[
                      {
                        key: 'state',
                        header: t('management.announcements.table.state'),
                        cell: 'status',
                        render: (item) => (
                          <StatusBadge
                            active={item.state === 'published'}
                            label={stateLabels[item.state]}
                          />
                        ),
                      },
                      {
                        key: 'draftTitle',
                        header: t('management.announcements.table.draftTitle'),
                        cell: 'title',
                        render: (item) => {
                          const zhTitle = item.draft.zh?.title?.trim() || '';
                          const enTitle = item.draft.en?.title?.trim() || '';
                          const primary = preferZh ? zhTitle || enTitle : enTitle || zhTitle;
                          const secondary = preferZh
                            ? zhTitle && enTitle && zhTitle !== enTitle
                              ? enTitle
                              : ''
                            : enTitle && zhTitle && enTitle !== zhTitle
                              ? zhTitle
                              : '';
                          if (!primary) {
                            return (
                              <span className="nb-muted">
                                {t('management.announcements.emptyDraft')}
                              </span>
                            );
                          }
                          return secondary ? (
                            <div className="nb-stack nb-stack--xs">
                              <strong>{primary}</strong>
                              <span className="nb-small nb-muted">{secondary}</span>
                            </div>
                          ) : (
                            <strong>{primary}</strong>
                          );
                        },
                      },
                      {
                        key: 'severity',
                        header: t('management.announcements.table.severity'),
                        mobileLabel: t('management.announcements.table.severity'),
                        cell: 'meta',
                        render: (item) => (
                          <>
                            {severityLabels[item.severity]}
                            {item.pinned ? ` · ${t('management.announcements.pinned')}` : ''}
                          </>
                        ),
                      },
                      {
                        key: 'publication',
                        header: t('management.announcements.table.publication'),
                        mobileLabel: t('management.announcements.table.publication'),
                        cell: 'meta',
                        render: (item) =>
                          item.published
                            ? t('management.announcements.publicationValue', {
                                revision: item.published.revision,
                                date: formatDateTime(item.published.published_at),
                              })
                            : t('management.announcements.neverPublished'),
                      },
                      {
                        key: 'updated',
                        header: t('management.announcements.table.updated'),
                        mobileLabel: t('management.announcements.table.updated'),
                        cell: 'meta',
                        render: (item) => formatDateTime(item.updated_at),
                      },
                      {
                        key: 'open',
                        header: t('management.announcements.table.open'),
                        cell: 'action',
                        align: 'action',
                        render: (item) => (
                          <Button
                            variant="secondary"
                            size="sm"
                            type="button"
                            id={`edit-${item.id}`}
                            onClick={(event) => {
                              remember(event.currentTarget);
                              navigate(detailPath(item.id), {
                                state: { returnTo, announcementSource, listSearch },
                              });
                            }}
                          >
                            {t(
                              canManage
                                ? 'management.announcements.edit'
                                : 'management.announcements.readAction',
                            )}
                          </Button>
                        ),
                      },
                    ]}
                  />
                </div>
              )}
              <PagePagination metadata={pageData.pagination} {...pager.controls} busy={busy} />
            </>
          ) : (
            <LoadingState />
          )}
        </div>
      </Card>
    </div>
  );
}
