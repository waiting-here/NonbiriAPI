import { donationUseBatches } from '@shared/operations/useDonationUses';
import { donationEnded, keySharingEnded } from '@shared/operations/donationLifecycle';
import { DonationKeyFinder, keyLayout } from '@shared/components/DonationKeyList';
import { useDonationKeyPage, useDonationKeyTarget } from '@shared/operations/useDonationKeyPage';
import { usePageResults } from '@shared/operations/usePageResults';
import { validManagementSearch } from '@shared/utils/textLimits';
import {
  DONATION_DISPLAY_STATUSES,
  type DonationDisplayStatus,
  donationDisplayStatus,
} from '@shared/operations/donationUses';
import { DonationStatusBadge } from '@shared/components/UseSummary';
import { keyHealthDeadlines } from '@shared/operations/resourceHealth';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { Link, Navigate, useLocation } from 'react-router';
import { useSearchDraft } from '@shared/operations/useSearchDraft';
import { useSearchState } from '@shared/operations/useSearchState';
import { useTranslation } from 'react-i18next';
import { EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { formatDateTime } from '@shared/utils/datetime';
import { isTemporaryReadError } from '@shared/query/http';
import { listReturnPath } from '@shared/operations/listReturn';
import { copyForRecurringLimits } from '@shared/components/recurringLimitsCopy';
import { DonationKeyPanel } from './CharityPanels';
import { useSnapshotRefresh } from '@shared/operations/useSnapshotRefresh';
import { DonationThanks } from '@shared/components/DonationControlFacts';
import { Field, TextFilterBar, Fold, StatusBadge, Tabs } from '@shared/components/ui';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { DonationConnectorLabel } from './DonationConnectorLabel';
import { economyKeys, economySessionRequest } from './queries';
import {
  getOwnerDonationsPage,
  getOwnerDonationKeysPage,
  type OwnerDonationSummary,
  type OwnerDonationView,
  type OwnerDonationKeyView,
} from './donationPages';
import { DonationHistoryBatch, DonationHistoryToggle } from './DonationHistoryControls';
import { ExactCount } from './ExactValue';
import type { DonationKey, DonationStatus } from './types';

const VIEWS = ['current', 'history', 'hidden', 'all'] as const;
const viewLabel = {
  current: 'user.charity.ownerHistory.current',
  history: 'user.charity.ownerHistory.history',
  hidden: 'user.charity.ownerHistory.hidden',
  all: 'user.charity.ownerHistory.all',
} as const;
const emptyDonations = {
  current: ['user.charity.ownerPages.emptyCurrent', 'user.charity.ownerPages.emptyCurrentHelp'],
  history: ['user.charity.ownerPages.emptyHistory', 'user.charity.ownerPages.emptyHistoryHelp'],
  hidden: ['user.charity.ownerPages.emptyHidden', 'user.charity.ownerPages.emptyHiddenHelp'],
  all: ['user.charity.noDonations', 'user.charity.ownerPages.emptyAllHelp'],
} as const;
const keyViewLabel = {
  current: 'user.charity.ownerHistory.keys.current',
  ended: 'user.charity.ownerHistory.keys.ended',
  all: 'user.charity.ownerHistory.keys.all',
} as const;
const emptyKeyViewLabel = {
  current: 'user.charity.ownerHistory.noCurrentKeys',
  ended: 'user.charity.ownerHistory.noEndedKeys',
  all: 'user.charity.noRemainingKeys',
} as const;
const STATUSES = ['', ...DONATION_DISPLAY_STATUSES] as const;
const single = (params: URLSearchParams, name: string) =>
  params.getAll(name).length === 1 ? params.get(name)! : '';
function donationID(value: string): string {
  return /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n
    ? value
    : '';
}
function inFamily(key: QueryKey | undefined, prefix: QueryKey): boolean {
  return Boolean(
    key &&
    key.length === prefix.length + 2 &&
    prefix.every((part, index) => Object.is(part, key[index])),
  );
}

const canShowLastRead = (error: unknown) => !error || isTemporaryReadError(error);

const accountParameters = [
  'donation_q',
  'donation_view',
  'donation_key',
  'donation_keys_view',
  'donation_status',
  'donation_expanded',
  'donations_page',
  'donation_keys_page',
];

export function OwnerDonationsPanel({
  accountID,
  enabled = true,
}: {
  accountID: string;
  enabled?: boolean;
}) {
  const [contextAccount, setContextAccount] = useState(accountID);
  const [params, setParams] = useSearchState();
  const changingAccount = contextAccount !== accountID;
  const needsAccountCleanup = accountParameters.some((name) => params.has(name));
  if (changingAccount && !needsAccountCleanup) setContextAccount(accountID);
  useEffect(() => {
    if (!changingAccount) return;
    const next = new URLSearchParams(params);
    for (const name of accountParameters) next.delete(name);
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [accountID, changingAccount, params, setParams]);
  if (changingAccount) return <LoadingState />;
  return <OwnerDonationsAccount key={accountID} accountID={accountID} enabled={enabled} />;
}

function OwnerDonationsAccount({ accountID, enabled }: { accountID: string; enabled: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const location = useLocation();
  const [params, setParams] = useSearchState();
  const q = single(params, 'donation_q');
  const queryValid = validManagementSearch(q);
  const rawView = single(params, 'donation_view');
  const view: OwnerDonationView = VIEWS.includes(rawView as OwnerDonationView)
    ? (rawView as OwnerDonationView)
    : 'current';
  const statuses =
    view === 'current'
      ? ([
          '',
          'pending',
          'approved_pending',
          'approved',
          'partially_approved',
          'rejected',
          'withdrawn',
          'mixed',
        ] as const)
      : view === 'all'
        ? STATUSES
        : (['', 'rejected', 'deleted', 'expired'] as const);
  const rawStatus = single(params, 'donation_status');
  const status = (statuses as readonly string[]).includes(rawStatus)
    ? (rawStatus as DonationDisplayStatus | '')
    : '';
  const filtered = Boolean(q || status);
  const expanded = donationID(single(params, 'donation_expanded'));
  const [draft, setDraft] = useSearchDraft(q, 'donation_q');
  const pager = useUrlPagePager({
    station: 'user',
    listType: 'owner-donations',
    scopeKey: accountID,
    pageParam: 'donations_page',
    pageSizeParam: 'donations_page_size',
  });
  useEffect(() => {
    if (expanded) return;
    const next = new URLSearchParams(params);
    for (const [key, value] of [
      ['donation_q', q],
      ['donation_view', view],
      ['donation_status', status],
    ]) {
      if (params.getAll(key).length > 1 || (params.has(key) && params.get(key) !== value)) {
        next.delete(key);
        if (value) next.set(key, value);
      }
    }
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [params, setParams, q, status, expanded, view]);
  const family = [...economyKeys.owner(accountID), 'pages', view, status, q];
  const query = useQuery({
    queryKey: [...family, pager.page, pager.pageSize],
    queryFn: ({ signal }) =>
      economySessionRequest(
        client,
        () =>
          getOwnerDonationsPage(
            { view, review_status: status, q },
            pager.page,
            pager.pageSize,
            signal,
          ),
        accountID,
      ),
    enabled: enabled && !expanded && queryValid,
    retry: false,
    placeholderData: (previous, previousQuery) =>
      inFamily(previousQuery?.queryKey, family) ? previous : undefined,
  });
  useSnapshotRefresh(query, [query.data?.refreshAt]);
  if (expanded && enabled) {
    const returnParams = new URLSearchParams(params);
    returnParams.delete('donation_expanded');
    returnParams.delete('donation_key');
    returnParams.delete('donation_keys_page');
    returnParams.delete('donation_keys_view');
    const returnSearch = returnParams.toString();
    return (
      <Navigate
        replace
        to={`/charity/donations/${expanded}`}
        state={{ returnTo: `${location.pathname}${returnSearch ? `?${returnSearch}` : ''}` }}
      />
    );
  }
  const setFilter = (key: string, value: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete(key);
      if (value) next.set(key, value);
      next.delete('donations_page');
      return next;
    });
  return (
    <div className="economy-owner-pages">
      <Tabs
        label={t('user.charity.ownerHistory.views')}
        value={view}
        tabs={VIEWS.map((value) => ({ value, label: t(viewLabel[value]) }))}
        onChange={(value) =>
          setParams((previous) => {
            const next = new URLSearchParams(previous);
            next.set('donation_view', value);
            for (const key of [
              'donation_status',
              'donations_page',
              'donation_expanded',
              'donation_key',
              'donation_keys_page',
              'donation_keys_view',
            ])
              next.delete(key);
            return next;
          })
        }
      >
        <TextFilterBar
          appliedValue={q}
          query={query}
          onReset={() => {
            setDraft(q);
            setParams((previous) => {
              const next = new URLSearchParams(previous);
              next.delete('donation_q');
              next.delete('donation_status');
              next.delete('donations_page');
              return next;
            });
          }}
          activeCount={status ? 1 : 0}
          label={t('user.charity.ownerPages.search')}
          placeholder={t('common.donationHandling.searchPlaceholder')}
          value={draft}
          onChange={setDraft}
          onSubmit={(query) => setFilter('donation_q', query)}
        >
          <Field label={t('user.charity.ownerPages.status')}>
            {(props) => (
              <WrappingSelect
                {...props}
                value={status}
                onChange={(event) => setFilter('donation_status', event.target.value)}
                options={statuses.map((value) => ({
                  value,
                  label: value ? t(`common.connections.donationStates.${value}`) : t('common.all'),
                }))}
              />
            )}
          </Field>
        </TextFilterBar>
        {view === 'history' || view === 'hidden' ? (
          <DonationHistoryBatch
            accountID={accountID}
            scope={{
              action: view === 'hidden' ? 'restore' : 'hide',
              q,
              status:
                status === 'deleted' || status === 'expired' || status === 'rejected'
                  ? status
                  : null,
            }}
            disabled={
              !enabled ||
              !queryValid ||
              query.isFetching ||
              Boolean(query.error) ||
              !query.data?.data.length
            }
          />
        ) : null}
        <div {...pager.results(t(viewLabel[view]))} className="nb-stack">
          {query.error ? (
            <ErrorState error={query.error} onRetry={() => void query.refetch()} />
          ) : null}
          {queryValid && query.isPending ? <LoadingState /> : null}
          {query.data && canShowLastRead(query.error) ? (
            <>
              {!query.data.data.length ? (
                <EmptyState
                  illustration={filtered ? 'search' : 'empty'}
                  title={t(
                    filtered ? 'user.charity.ownerPages.noMatches' : emptyDonations[view][0],
                  )}
                  body={t(filtered ? 'user.charity.ownerPages.tryAgain' : emptyDonations[view][1])}
                />
              ) : (
                <div className="economy-donation-list nb-list" aria-busy={query.isFetching}>
                  {query.data.data.map((item) => (
                    <DonationSummary
                      key={item.id}
                      item={item}
                      disabled={query.isFetching || Boolean(query.error)}
                      returnTo={`${location.pathname}${location.search}`}
                    />
                  ))}
                </div>
              )}
              {query.data.data.length > 0 || pager.page !== '1' ? (
                <PagePagination
                  alwaysShowJump
                  metadata={query.data.pagination}
                  {...pager.controls}
                  busy={query.isFetching}
                />
              ) : null}
            </>
          ) : null}
        </div>
      </Tabs>
    </div>
  );
}

function DonationSummary({
  item,
  disabled,
  returnTo,
}: {
  item: OwnerDonationSummary;
  disabled: boolean;
  returnTo: string;
}) {
  const { t } = useTranslation();
  const isSingleKey = item.keyCount === '1';
  const singleKeyState = isSingleKey
    ? (Object.entries(item.stateCounts).find(([, count]) => count !== '0')?.[0] as
        keyof OwnerDonationSummary['stateCounts'] | undefined)
    : undefined;
  const singleSource = isSingleKey ? item.sources[0] : undefined;
  return (
    <article className="nb-row economy-donation-summary">
      <div className="nb-row__main">
        <div className="nb-row__title">
          <h3>{t('user.charity.donationNumber', { id: item.id })}</h3>
          <DonationStatusBadge
            decision={item.reviewResult?.decision}
            status={item.status}
            summary={item.useSummary}
          />
          {singleKeyState &&
          singleKeyState !== donationDisplayStatus(item.status, item.useSummary) ? (
            <StatusBadge
              tone={
                singleKeyState === 'available'
                  ? 'ok'
                  : singleKeyState === 'ended' || singleKeyState === 'expired'
                    ? 'bad'
                    : 'warn'
              }
            >
              {t(`user.charity.keyState.${singleKeyState}`)}
            </StatusBadge>
          ) : null}
        </div>
        <p className="nb-row__sub" title={item.description}>
          {item.description}
        </p>
        <div className="nb-row__facts">
          {singleSource ? (
            <span>
              {singleSource.kind === 'mainstream'
                ? singleSource.name
                : t('user.charity.customSource')}{' '}
              · <span className="mono">{singleSource.baseUrl}</span> ·{' '}
              <DonationConnectorLabel value={singleSource.connectorType} />
            </span>
          ) : (
            <span>
              {t('user.charity.presentation.keyFacts', {
                total: item.keyCount,
                available: item.stateCounts.available,
              })}
            </span>
          )}
          <DonationThanks value={item.discordPublicThanks} />
          <p className="item-meta">{formatDateTime(item.createdAt)}</p>
        </div>
        <Fold plain title={t('user.charity.presentation.sourceDetails')}>
          <div className="economy-status-stack">
            {Object.entries(item.stateCounts)
              .filter(([, count]) => count !== '0')
              .map(([state, count]) => (
                <span key={state}>
                  {t(`user.charity.keyState.${state}`)} · <ExactCount value={count} />
                </span>
              ))}
          </div>
          <ul className="economy-source-preview">
            {item.sources.map((source) => (
              <li
                key={
                  source.kind === 'mainstream'
                    ? `channel:${source.channelId}`
                    : `${source.connectorType}:${source.baseUrl}`
                }
              >
                {source.kind === 'mainstream' ? source.name : t('user.charity.customSource')} ·{' '}
                {source.baseUrl} · <DonationConnectorLabel value={source.connectorType} />
              </li>
            ))}
          </ul>
          {BigInt(item.sourceCount) > BigInt(item.sources.length) ? (
            <p className="muted">
              {t('user.charity.ownerPages.sourcePreview', {
                shown: item.sources.length,
                total: item.sourceCount,
              })}
            </p>
          ) : null}
        </Fold>
      </div>
      <div className="donation-summary-actions">
        {donationEnded(item.status) ? (
          <DonationHistoryToggle
            id={item.id}
            hidden={item.ownerHiddenAt !== null}
            disabled={disabled}
          />
        ) : null}
        {disabled ? (
          <span className="nb-btn nb-btn--secondary" aria-disabled="true">
            {t('user.charity.manageDonation')}
          </span>
        ) : (
          <Link
            className="nb-btn nb-btn--secondary"
            to={`/charity/donations/${item.id}`}
            state={{ returnTo }}
          >
            {t('user.charity.manageDonation')}
          </Link>
        )}
      </div>
    </article>
  );
}

export function OwnerDonationKeys({
  accountID,
  donationID,
  status,
  directory,
  enabled = true,
}: {
  accountID: string;
  donationID: string;
  status?: DonationStatus;
  directory: DonationKey[];
  enabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const copy = copyForRecurringLimits(i18n.language);
  const location = useLocation();
  const [params, setParams] = useSearchState();
  const singleKey = directory.length === 1;
  const rawView = single(params, 'donation_keys_view');
  const view: OwnerDonationKeyView = singleKey
    ? 'all'
    : ['current', 'ended', 'all'].includes(rawView)
      ? (rawView as OwnerDonationKeyView)
      : donationEnded(status)
        ? 'ended'
        : 'current';
  const returnTo =
    location.pathname === '/charity'
      ? `${location.pathname}${location.search}`
      : listReturnPath(location.state, '/charity');
  const client = useQueryClient();
  const pager = useUrlPagePager({
    station: 'user',
    listType: 'owner-donation-keys',
    scopeKey: `${accountID}:${donationID}`,
    pageParam: 'donation_keys_page',
    pageSizeParam: 'donation_keys_page_size',
    clearOnWindowChange: 'donation_key',
  });
  const visible = directory.filter(
    (key) =>
      view === 'all' ||
      (view === 'ended') === keySharingEnded(key.charityState, key.endedReason, status),
  );
  const lookup = useDonationKeyPage(visible, pager);
  const results = usePageResults(t('common.operations.charity.donationKeys'));
  const effectivePage = singleKey ? '1' : lookup.page;
  const effectivePageSize = singleKey ? 20 : pager.pageSize;
  const family = [...economyKeys.owner(accountID), 'keys-page', donationID, view];
  const keyPage = [...family, effectivePage, effectivePageSize];
  const query = useQuery({
    queryKey: keyPage,
    queryFn: ({ signal }) =>
      economySessionRequest(
        client,
        () => getOwnerDonationKeysPage(donationID, effectivePage, effectivePageSize, signal, view),
        accountID,
      ),
    enabled,
    retry: false,
    placeholderData: (previous, previousQuery) =>
      inFamily(previousQuery?.queryKey, family) ? previous : undefined,
  });
  const deadlines = query.data?.data.flatMap((key) =>
    keyHealthDeadlines({
      charity_state: key.charityState,
      expires_at: key.expiresAt,
      rate_limited_until: key.rateLimitedUntil,
      smart_backoff: key.smartBackoff,
      service_statuses: key.serviceStatuses,
    }),
  );
  useSnapshotRefresh(query, [query.data?.refreshAt, ...(deadlines ?? [])]);
  const batches = donationUseBatches(
    (query.data?.data ?? [])
      .filter((key) => !keySharingEnded(key.charityState, key.endedReason, status))
      .map((key) => key.id),
  );
  const { resultsRef, missing, targetFor } = useDonationKeyTarget(lookup, query);
  const keysBody = (
    <>
      <DonationKeyFinder
        key={view}
        onChoose={lookup.choose}
        entries={visible.map((key) => ({
          id: key.id,
          head: key.displayHead,
          tail: key.displayTail,
          source:
            key.source.kind === 'mainstream'
              ? `${key.source.name} · ${key.source.baseUrl}`
              : key.source.baseUrl,
        }))}
      />
      <div {...results} ref={resultsRef}>
        {missing ? <p role="status">{t('common.operations.charity.selectedKeyMissing')}</p> : null}
        {query.error ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : null}
        {query.isPending ? <LoadingState /> : null}
        {query.data && canShowLastRead(query.error) ? (
          <>
            {!query.data.data.length && !query.error && !query.isFetching ? (
              <p>{t(emptyKeyViewLabel[view])}</p>
            ) : null}
            <fieldset
              className="nb-stack nb-unframed"
              disabled={query.isFetching || Boolean(query.error)}
              aria-busy={query.isFetching}
            >
              {query.data.data.map((key) => (
                <DonationKeyPanel
                  key={key.id}
                  donationKey={key}
                  donationId={donationID}
                  donationStatus={status}
                  donationRevision={key.donationRevision}
                  keyPage={keyPage}
                  useBatch={batches.get(key.id)}
                  accountID={accountID}
                  returnTo={returnTo}
                  ruleSummary={
                    key.ruleCount !== '0' ? (
                      <div className="economy-owner-rule-preview">
                        <strong>{copy.ruleCount(Number(key.ruleCount))}</strong>
                        {key.rules.map((rule) => (
                          <p key={rule.id}>
                            {copy.modeValue[rule.mode]} · {copy.intervalValue[rule.interval]} ·{' '}
                            {copy.metricValue[rule.metric]} · {copy.state[rule.state]}
                            <br />
                            {copy.limit}: {rule.limit} · {copy.used}: {rule.used} · {copy.reserved}:{' '}
                            {rule.reserved} · {copy.remaining}: {rule.remaining}
                          </p>
                        ))}
                        {BigInt(key.ruleCount) > BigInt(key.rules.length) ? (
                          <p className="nb-muted">
                            {t('user.charity.ownerPages.rulesPreview', {
                              shown: key.rules.length,
                              total: key.ruleCount,
                            })}
                          </p>
                        ) : null}
                      </div>
                    ) : null
                  }
                  layout={keyLayout(directory.length, query.data.data.length)}
                  target={targetFor(key.id)}
                />
              ))}
            </fieldset>
          </>
        ) : null}
      </div>
      {!singleKey &&
      query.data &&
      canShowLastRead(query.error) &&
      (query.data.data.length > 0 || effectivePage !== '1') ? (
        <PagePagination
          resultsId={results.id}
          alwaysShowJump
          metadata={query.data.pagination}
          requestedPage={effectivePage}
          onPageChange={pager.setPage}
          onPageSizeChange={pager.setPageSize}
          busy={query.isFetching}
        />
      ) : null}
    </>
  );
  return (
    <div
      className="economy-owner-keys"
      role="region"
      aria-label={t('user.charity.ownerPages.keys')}
    >
      {singleKey ? (
        keysBody
      ) : (
        <Tabs
          label={t('user.charity.ownerHistory.keyViews')}
          value={view}
          tabs={(['current', 'ended', 'all'] as const).map((value) => ({
            value,
            label: t(keyViewLabel[value]),
          }))}
          onChange={(value) =>
            setParams((previous) => {
              const next = new URLSearchParams(previous);
              next.set('donation_keys_view', value);
              next.delete('donation_key');
              next.delete('donation_keys_page');
              return next;
            })
          }
        >
          {keysBody}
        </Tabs>
      )}
    </div>
  );
}
