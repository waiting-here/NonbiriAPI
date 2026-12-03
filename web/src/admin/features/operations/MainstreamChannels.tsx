import { NativeServicesSummary } from '@shared/components/ServiceRoutesSummary';
import { MainstreamEntries } from './MainstreamEntries';
import { CopyValue } from '@shared/components/CopyValue';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchState } from '@shared/operations/useSearchState';
import { useTranslation } from 'react-i18next';
import {
  captureStationSession,
  clearStationSession,
  StationSessionChangedError,
  stationSessionMatches,
} from '@shared/charityManagement';
import {
  Button,
  DataTable,
  Field,
  Fields,
  FilterBar,
  Fold,
  FormActions,
  StatusBadge,
  Toggle,
} from '@shared/components/ui';
import { ExpandablePanel } from '@shared/components/ui/ExpandablePanel';
import './mainstream-channels.css';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import {
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
} from '@shared/components/States';
import { conflictOrUnknown } from '@shared/operations/api';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { ApiError, isForbidden, isNotFoundError, isUnauthorized } from '@shared/query/http';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { adminKeys, useAdminSession } from '../../data';
import {
  adminMainstreamChannelKeys,
  createAdminMainstreamChannel,
  getAdminMainstreamChannel,
  getAdminNativeServiceOptions,
  MAINSTREAM_CHANNEL_CATEGORIES,
  patchAdminMainstreamChannel,
  retireAdminMainstreamChannel,
  type AdminMainstreamChannel,
  type AdminMainstreamChannelCreate,
  type AdminMainstreamChannelPatch,
  type MainstreamChannelCategory,
  type MainstreamChannelListState,
  type MainstreamConnectorType,
} from './channels';
import { adminMainstreamChannelPageKeys, useAdminMainstreamChannelPage } from './channelPage';
import { useRetainedOperation } from './useRetainedOperation';
import '@shared/operations/operations.css';

type ChannelDraft = AdminMainstreamChannelCreate;

function isAuthorityLoss(error: unknown): boolean {
  return (
    isUnauthorized(error) ||
    (isForbidden(error) && !(error instanceof ApiError && error.code === 'elevated_required'))
  );
}

const CATEGORY_LABEL_KEYS: Record<MainstreamChannelCategory, string> = {
  subscription: 'admin.mainstreamChannels.category.subscription',
  api_platform: 'admin.mainstreamChannels.category.apiPlatform',
};

const CONNECTOR_LABEL_KEYS: Record<MainstreamConnectorType, string> = {
  'openai-compatible': 'admin.mainstreamChannels.connector.openaiCompatible',
  'anthropic-compatible': 'admin.mainstreamChannels.connector.anthropicCompatible',
  'ai-sdk-gateway-v3': 'common.gatewayName',
  'ai-sdk-gateway-v4': 'common.gatewayV4Name',
  'google-gemini': 'common.connectorGemini',
  'openai-responses': 'common.connectorResponses',
  'openai-decisions': 'common.connectorDecisions',
  'cohere-rerank': 'common.connectorRerank.cohere',
  'jina-rerank': 'common.connectorRerank.jina',
  'siliconflow-rerank': 'common.connectorRerank.siliconflow',
  'voyage-rerank': 'common.connectorRerank.voyage',
  'typesafe-systemone': 'common.connectorSystemOne',
  'openai-chat-completions': 'common.connectorChatCompletions',
};

const STATE_LABEL_KEYS: Record<'active' | 'retired', string> = {
  active: 'admin.mainstreamChannels.state.active',
  retired: 'admin.mainstreamChannels.state.retired',
};

const CHANNEL_LIST_TYPE = 'mainstream-channels';
const CHANNEL_STATE_PARAM = 'state';

function channelDetailKey(accountID: string | undefined, channelID: string) {
  return accountID && channelID
    ? ([...adminMainstreamChannelKeys.root, 'detail', accountID, channelID] as const)
    : (['admin', 'operations', 'mainstream-channels', 'detail', 'none', 'none'] as const);
}

function channelStateFromSearch(searchParams: URLSearchParams): MainstreamChannelListState {
  const value = searchParams.get(CHANNEL_STATE_PARAM);
  return value === 'retired' || value === 'all' ? value : 'active';
}

function needsChannelStateNormalization(searchParams: URLSearchParams): boolean {
  const values = searchParams.getAll(CHANNEL_STATE_PARAM);
  return values.length !== 1 || !['active', 'retired', 'all'].includes(values[0] ?? '');
}

function draftFor(channel?: AdminMainstreamChannel): ChannelDraft {
  return {
    name: channel?.name ?? '',
    category: channel?.category ?? 'subscription',
    connector_type: channel?.connector_type ?? 'openai-compatible',
    base_url: channel?.base_url ?? '',
    enabled: channel?.enabled ?? true,
    entries: channel?.entries ?? [],
    discovery_source: channel?.discovery_source ?? null,
    model_mappings: channel?.model_mappings ?? [],
  };
}

function changedPatch(
  channel: AdminMainstreamChannel,
  draft: ChannelDraft,
): AdminMainstreamChannelPatch {
  const patch: AdminMainstreamChannelPatch = { expected_revision: channel.revision };
  if (draft.name !== channel.name) patch.name = draft.name;
  if (draft.category !== channel.category) patch.category = draft.category;
  if (draft.connector_type !== channel.connector_type) patch.connector_type = draft.connector_type;
  if (draft.base_url !== channel.base_url) patch.base_url = draft.base_url;
  if (draft.enabled !== channel.enabled) patch.enabled = draft.enabled;
  for (const field of ['entries', 'discovery_source', 'model_mappings'] as const) {
    if (JSON.stringify(draft[field]) !== JSON.stringify(channel[field]))
      Object.assign(patch, { [field]: draft[field] });
  }
  return patch;
}

function validDraft(draft: ChannelDraft): boolean {
  if (
    !draft.entries?.length ||
    draft.entries.some((row) => !row.base_url.trim() || !row.native_services.length)
  )
    return false;
  const name = Array.from(draft.name);
  const baseURL = Array.from(draft.base_url);
  if (name.length < 1 || name.length > 128 || draft.name.trim() !== draft.name) return false;
  if (baseURL.length < 1 || baseURL.length > 4_096) return false;
  if (new TextEncoder().encode(draft.base_url).byteLength > 4_096) return false;
  return [...draft.name, ...draft.base_url].every((character) => {
    const point = character.codePointAt(0) ?? 0;
    return point >= 0x20 && !(point >= 0x7f && point <= 0x9f);
  });
}

function ChannelForm({
  mode,
  channel,
  draft,
  onChange,
  busy,
  error,
  canWrite = true,
  onSubmit,
  onCancel,
}: {
  mode: 'create' | 'edit';
  channel?: AdminMainstreamChannel;
  draft: ChannelDraft;
  onChange: (draft: ChannelDraft) => void;
  busy: boolean;
  error: unknown;
  canWrite?: boolean;
  onSubmit: (draft: ChannelDraft) => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const session = useAdminSession();
  const nativeOptions = useQuery({
    queryKey: [
      ...adminMainstreamChannelKeys.root,
      'native-options',
      session.data?.admin.username ?? 'none',
    ],
    queryFn: ({ signal }) => getAdminNativeServiceOptions(signal),
    enabled: Boolean(session.data),
  });
  const [invalid, setInvalid] = useState(false);
  const canEdit = canWrite && (mode === 'create' || channel?.state === 'active');

  return (
    <form
      className="nb-stack"
      onChange={() => setInvalid(false)}
      onSubmit={(event) => {
        event.preventDefault();
        const valid = validDraft(draft);
        setInvalid(!valid);
        if (valid) onSubmit(draft);
      }}
    >
      <Fields>
        <Field label={t('admin.mainstreamChannels.form.name')}>
          {(props) => (
            <input
              {...props}
              value={draft.name}
              maxLength={128}
              autoComplete="off"
              disabled={!canEdit || busy}
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
            />
          )}
        </Field>
        <Field label={t('admin.mainstreamChannels.form.category')}>
          {(field) => (
            <select
              {...field}
              value={draft.category}
              disabled={!canEdit || busy}
              onChange={(event) =>
                onChange({ ...draft, category: event.target.value as MainstreamChannelCategory })
              }
            >
              {MAINSTREAM_CHANNEL_CATEGORIES.map((value) => (
                <option key={value} value={value}>
                  {t(CATEGORY_LABEL_KEYS[value])}
                </option>
              ))}
            </select>
          )}
        </Field>
      </Fields>
      {nativeOptions.error ? (
        <ErrorState error={nativeOptions.error} onRetry={() => void nativeOptions.refetch()} />
      ) : null}
      <MainstreamEntries
        showErrors={invalid || Boolean(error)}
        connectorLabels={CONNECTOR_LABEL_KEYS}
        options={nativeOptions.data ?? []}
        disabled={!canEdit || busy}
        value={{
          entries: draft.entries ?? [],
          discovery_source: draft.discovery_source ?? null,
          model_mappings: draft.model_mappings ?? [],
        }}
        onChange={(layout) => {
          const first = layout.entries[0];
          onChange({
            ...draft,
            ...layout,
            ...(first
              ? {
                  connector_type: first.connector_type as MainstreamConnectorType,
                  base_url: first.base_url,
                }
              : { base_url: '' }),
          });
        }}
      />
      <Toggle
        label={t('admin.mainstreamChannels.form.enabled')}
        checked={draft.enabled}
        disabled={!canEdit || busy}
        onChange={(enabled) => onChange({ ...draft, enabled })}
      />
      {invalid ? (
        <p className="inline-notice">{t('admin.mainstreamChannels.validation.invalid')}</p>
      ) : null}
      {error ? <ErrorState error={error} /> : null}
      <FormActions>
        <Button variant="primary" type="submit" disabled={!canEdit || busy}>
          {busy
            ? t('common.working')
            : t(
                mode === 'create'
                  ? 'admin.mainstreamChannels.actions.create'
                  : 'admin.mainstreamChannels.actions.save',
              )}
        </Button>
        {onCancel ? (
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        ) : null}
      </FormActions>
    </form>
  );
}

function ChannelDetails({ channel }: { channel: AdminMainstreamChannel }) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  return (
    <>
      <dl className="nb-facts nb-facts--inline">
        <div>
          <dt>{t('admin.mainstreamChannels.detail.category')}</dt>
          <dd>{t(CATEGORY_LABEL_KEYS[channel.category])}</dd>
        </div>
        <div>
          <dt>{t('admin.mainstreamChannels.detail.connector')}</dt>
          <dd>
            {[
              ...new Set(
                channel.entries?.map((entry) => entry.connector_type) ?? [channel.connector_type],
              ),
            ]
              .map((type) => t(CONNECTOR_LABEL_KEYS[type as MainstreamConnectorType]))
              .join(' · ')}
          </dd>
        </div>
        <div>
          <dt>{t('common.connections.entries')}</dt>
          <dd className="channel-wrap">
            {channel.entries?.length ? (
              <ul className="nb-list">
                {channel.entries.map((entry) => (
                  <li key={entry.id}>
                    <strong>{entry.name || entry.base_url}</strong>
                    <p>{entry.base_url}</p>
                    <NativeServicesSummary value={entry.native_services} />
                  </li>
                ))}
              </ul>
            ) : (
              channel.base_url
            )}
          </dd>
        </div>
        <div>
          <dt>{t('admin.mainstreamChannels.detail.enabled')}</dt>
          <dd>{t(channel.enabled ? 'admin.mainstreamChannels.available' : 'common.disabled')}</dd>
        </div>
        <div>
          <dt>{t('admin.mainstreamChannels.detail.state')}</dt>
          <dd>{t(STATE_LABEL_KEYS[channel.state])}</dd>
        </div>
        <div>
          <dt>{t('admin.mainstreamChannels.detail.created')}</dt>
          <dd>{formatDateTime(channel.created_at)}</dd>
        </div>
        <div>
          <dt>{t('admin.mainstreamChannels.detail.updated')}</dt>
          <dd>{formatDateTime(channel.updated_at)}</dd>
        </div>
        {channel.retired_at !== null ? (
          <div>
            <dt>{t('admin.mainstreamChannels.detail.retired')}</dt>
            <dd>{formatDateTime(channel.retired_at)}</dd>
          </div>
        ) : null}
      </dl>
      <Fold plain title={t('admin.mainstreamChannels.detail.technicalDetails')}>
        <dl className="nb-facts nb-facts--inline">
          <div>
            <dt>{t('admin.mainstreamChannels.detail.idRevision')}</dt>
            <dd>
              {channel.id} / {channel.revision}
            </dd>
          </div>
        </dl>
      </Fold>
    </>
  );
}

export function MainstreamChannelsPanel({ showHeader = false }: { showHeader?: boolean }) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const client = useQueryClient();
  const [searchParams, setSearchParams] = useSearchState();
  const state = channelStateFromSearch(searchParams);
  const session = useAdminSession();
  const accountID = session.data?.admin.username;
  const scopeReady = Boolean(accountID) && !session.error;
  const pager = useUrlPagePager({
    station: 'admin',
    listType: CHANNEL_LIST_TYPE,
    scopeKey: accountID ?? 'anonymous',
    scopeReady,
    resetKey: state,
  });
  useEffect(() => {
    if (!needsChannelStateNormalization(searchParams)) return;
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete(CHANNEL_STATE_PARAM);
        next.set(CHANNEL_STATE_PARAM, 'active');
        return next;
      },
      { replace: true },
    );
  }, [searchParams, setSearchParams]);
  const [createDraft, setCreateDraft] = useState<ChannelDraft>(() => draftFor());
  const [channelDrafts, setChannelDrafts] = useState<
    Record<
      string,
      {
        base: AdminMainstreamChannel;
        value: ChannelDraft;
      }
    >
  >({});
  const discardChannelDraft = (id: string) => {
    setChannelDrafts((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)),
    );
  };
  const rememberChannelDraft = (base: AdminMainstreamChannel, value: ChannelDraft) => {
    if (Object.keys(changedPatch(base, value)).length === 1) discardChannelDraft(base.id);
    else setChannelDrafts((current) => ({ ...current, [base.id]: { base, value } }));
  };
  const [selected, setSelected] = useState('');
  const [creating, setCreating] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [retireTarget, setRetireTarget] = useState<AdminMainstreamChannel | null>(null);
  const [authorityLoss, setAuthorityLoss] = useState<unknown>(null);
  const [accountScope, setAccountScope] = useState(accountID);
  const accountRef = useRef(accountID);

  const isCurrentAccount = (expectedAccountID: string): boolean =>
    accountRef.current === expectedAccountID &&
    client.getQueryData<{ admin?: { username?: unknown } }>(adminKeys.session)?.admin?.username ===
      expectedAccountID;

  const accountScopedRequest = async <T,>(
    expectedAccountID: string,
    request: () => Promise<T>,
  ): Promise<T> => {
    if (!isCurrentAccount(expectedAccountID)) throw new StationSessionChangedError();
    const station = captureStationSession(client, 'admin');
    try {
      const value = await request();
      if (
        !stationSessionMatches(client, 'admin', station) ||
        !isCurrentAccount(expectedAccountID)
      ) {
        throw new StationSessionChangedError();
      }
      return value;
    } catch (error) {
      if (
        !stationSessionMatches(client, 'admin', station) ||
        !isCurrentAccount(expectedAccountID)
      ) {
        throw new StationSessionChangedError();
      }
      if (isAuthorityLoss(error)) {
        setAuthorityLoss(error);
        if (isUnauthorized(error)) clearStationSession(client, 'admin');
      }
      throw error;
    }
  };

  const channels = useAdminMainstreamChannelPage(
    accountID,
    state,
    pager.page,
    pager.pageSize,
    !session.isPending && !session.isFetching && !session.error,
  );
  const detail = useQuery({
    queryKey: channelDetailKey(accountID, selected),
    queryFn: ({ signal }) =>
      accountScopedRequest(accountID ?? '', () => getAdminMainstreamChannel(selected, signal)),
    retry: false,
    enabled:
      Boolean(selected) &&
      scopeReady &&
      accountScope === accountID &&
      !session.isPending &&
      !session.isFetching,
  });

  const operationAccountID = (variables: unknown): string | undefined => {
    if (!variables || typeof variables !== 'object') return undefined;
    const value = (variables as { accountID?: unknown }).accountID;
    return typeof value === 'string' ? value : undefined;
  };

  const reconcile = async (variables: unknown) => {
    const requestedAccountID = operationAccountID(variables);
    if (
      !requestedAccountID ||
      requestedAccountID !== accountID ||
      !isCurrentAccount(requestedAccountID)
    ) {
      return;
    }
    await Promise.all([
      client.invalidateQueries({ queryKey: adminMainstreamChannelPageKeys.root }),
      selected ? detail.refetch() : Promise.resolve(),
    ]);
  };
  const create = useRetainedOperation(
    (input: { accountID: string; draft: ChannelDraft }, key) =>
      accountScopedRequest(input.accountID, () => createAdminMainstreamChannel(input.draft, key)),
    reconcile,
    adminMainstreamChannelKeys.root,
  );
  const patch = useRetainedOperation(
    (input: { accountID: string; id: string; patch: AdminMainstreamChannelPatch }, key) =>
      accountScopedRequest(input.accountID, () =>
        patchAdminMainstreamChannel(input.id, input.patch, key),
      ),
    reconcile,
    adminMainstreamChannelKeys.root,
  );
  const retire = useRetainedOperation(
    (input: { accountID: string; id: string; revision: string }, key) =>
      accountScopedRequest(input.accountID, () =>
        retireAdminMainstreamChannel(input.id, input.revision, key),
      ),
    reconcile,
    adminMainstreamChannelKeys.root,
  );
  useEffect(() => {
    if (accountScope === accountID) return;
    const previousAccountID = accountScope;
    accountRef.current = accountID;
    // The account transition must synchronously close old-account controls.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAccountScope(accountID);
    setCreateDraft(draftFor());
    setChannelDrafts({});
    setSelected('');
    setPanelOpen(false);
    setCreating(false);
    setRetireTarget(null);
    if (previousAccountID && accountID && previousAccountID !== accountID) {
      setAuthorityLoss(null);
    }
    create.reset();
    patch.reset();
    retire.reset();
  }, [accountID, accountScope, create, patch, retire]);

  const createError =
    accountID !== undefined && create.variables?.accountID === accountID ? create.error : undefined;
  const patchError =
    accountID !== undefined && patch.variables?.accountID === accountID ? patch.error : undefined;
  const retireError =
    accountID !== undefined && retire.variables?.accountID === accountID ? retire.error : undefined;
  const authorityError = channels.error ?? detail.error ?? createError ?? patchError ?? retireError;
  const authorityRevoked = Boolean(authorityLoss) || isAuthorityLoss(authorityError);
  const canWrite =
    Boolean(accountID) &&
    accountScope === accountID &&
    !session.error &&
    !session.isPending &&
    !session.isFetching &&
    !authorityRevoked;

  /* eslint-disable react-hooks/set-state-in-effect -- Authority loss must clear selected state and mutation UI. */
  useEffect(() => {
    if (isAuthorityLoss(authorityError)) {
      setAuthorityLoss(authorityError);
      setCreateDraft(draftFor());
      setChannelDrafts({});
      setSelected('');
      setPanelOpen(false);
      setCreating(false);
      setRetireTarget(null);
      create.reset();
      patch.reset();
      retire.reset();
      if (isUnauthorized(authorityError)) clearStationSession(client, 'admin');
    } else if (isNotFoundError(detail.error)) {
      setChannelDrafts((current) =>
        Object.fromEntries(Object.entries(current).filter(([key]) => key !== selected)),
      );
      setSelected('');
      setPanelOpen(false);
      setCreating(false);
      setRetireTarget(null);
    }
  }, [
    authorityError,
    authorityLoss,
    client,
    create,
    detail.error,
    patch,
    retire,
    session.data,
    session.error,
    selected,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const mutationError = createError ?? patchError ?? retireError;
  const conflictNotice = conflictOrUnknown(mutationError);
  const selectedChannel = detail.data;
  const editingChannel =
    (selectedChannel && channelDrafts[selectedChannel.id]?.base) ?? selectedChannel;
  const pageData = channels.data;
  const busy = channels.isFetching;

  const newChannelAction = (
    <Button
      variant="primary"
      disabled={!canWrite}
      onClick={() => {
        setCreating(true);
        setPanelOpen(true);
      }}
    >
      <span aria-hidden="true">＋</span>{' '}
      {t('admin.mainstreamChannels.actions.new', { defaultValue: 'New channel' })}
    </Button>
  );

  return (
    <div className="nb-stack">
      {showHeader ? (
        <PageHeader
          title={t('admin.mainstreamChannels.title')}
          description={t('admin.mainstreamChannels.description')}
          actions={newChannelAction}
        />
      ) : null}
      <Card>
        <FilterBar
          query={channels}
          activeCount={Number(state !== 'active')}
          search={
            <>
              <Field size="short" label={t('admin.mainstreamChannels.filters.state')}>
                {(props) => (
                  <select
                    {...props}
                    value={state}
                    onChange={(event) => {
                      const nextState = event.target.value as MainstreamChannelListState;
                      if (nextState !== 'active' && nextState !== 'retired' && nextState !== 'all')
                        return;
                      setSearchParams((previous) => {
                        const next = new URLSearchParams(previous);
                        next.set(CHANNEL_STATE_PARAM, nextState);
                        next.delete('page');
                        next.set('page', '1');
                        next.delete('page_size');
                        next.set('page_size', String(pager.pageSize));
                        return next;
                      });
                    }}
                  >
                    <option value="active">{t(STATE_LABEL_KEYS.active)}</option>
                    <option value="retired">{t(STATE_LABEL_KEYS.retired)}</option>
                    <option value="all">{t('admin.mainstreamChannels.state.all')}</option>
                  </select>
                )}
              </Field>
              {!showHeader ? newChannelAction : null}
            </>
          }
        />
        {session.error || authorityLoss ? (
          <ErrorState
            error={session.error ?? authorityLoss}
            onRetry={() => {
              void session.refetch().then((result) => {
                if (result.data && !result.error) {
                  setAuthorityLoss(null);
                  void channels.refetch();
                }
              });
            }}
          />
        ) : session.isPending || (channels.isPending && !pageData) ? (
          <LoadingState />
        ) : channels.error && !pageData ? (
          <ErrorState error={channels.error} onRetry={() => void channels.refetch()} />
        ) : pageData ? (
          <div className="channel-list nb-wide-table-region" aria-busy={busy}>
            {channels.error ? (
              <ErrorState error={channels.error} onRetry={() => void channels.refetch()} />
            ) : null}
            {pageData.data.length === 0 ? (
              <EmptyState
                title={t('admin.mainstreamChannels.empty.title')}
                body={t('admin.mainstreamChannels.empty.body')}
              />
            ) : (
              <>
                <DataTable
                  caption={t('admin.mainstreamChannels.title')}
                  rows={pageData.data}
                  rowKey={(channel) => channel.id}
                  selectedKey={selected}
                  columns={[
                    {
                      key: 'name',
                      header: t('admin.mainstreamChannels.table.name'),
                      cell: 'title',
                      render: (channel) => channel.name,
                    },
                    {
                      key: 'category',
                      header: t('admin.mainstreamChannels.table.category'),
                      mobileLabel: t('admin.mainstreamChannels.table.category'),
                      cell: 'meta',
                      render: (channel) => t(CATEGORY_LABEL_KEYS[channel.category]),
                    },
                    {
                      key: 'connector',
                      header: t('admin.mainstreamChannels.table.connector'),
                      mobileLabel: t('admin.mainstreamChannels.table.connector'),
                      cell: 'meta',
                      render: (channel) =>
                        [
                          ...new Set(
                            channel.entries?.map((entry) => entry.connector_type) ?? [
                              channel.connector_type,
                            ],
                          ),
                        ]
                          .map((type) => t(CONNECTOR_LABEL_KEYS[type as MainstreamConnectorType]))
                          .join(' · '),
                    },
                    {
                      key: 'base-url',
                      header: t('admin.mainstreamChannels.table.baseUrl'),
                      mobileLabel: t('admin.mainstreamChannels.table.baseUrl'),
                      cell: 'meta',
                      render: (channel) => (
                        <span className="channel-url-row">
                          <span className="channel-base-url" title={channel.base_url}>
                            {channel.base_url}
                            {channel.entries && channel.entries.length > 1
                              ? ' · ' +
                                t('common.connections.entryCount', {
                                  count: channel.entries.length,
                                })
                              : ''}
                          </span>
                          <CopyValue
                            value={channel.base_url}
                            label={t('admin.mainstreamChannels.table.baseUrl')}
                            showValue={false}
                          />
                        </span>
                      ),
                    },
                    {
                      key: 'status',
                      header: t('admin.mainstreamChannels.table.enabled'),
                      cell: 'status',
                      render: (channel) => (
                        <StatusBadge
                          tone={
                            channel.state === 'retired'
                              ? 'neutral'
                              : channel.enabled
                                ? 'ok'
                                : 'neutral'
                          }
                        >
                          {t(
                            channel.state === 'retired'
                              ? STATE_LABEL_KEYS.retired
                              : channel.enabled
                                ? 'admin.mainstreamChannels.available'
                                : 'common.disabled',
                          )}
                        </StatusBadge>
                      ),
                    },
                    {
                      key: 'updated',
                      header: t('admin.mainstreamChannels.table.updated'),
                      mobileLabel: t('admin.mainstreamChannels.table.updated'),
                      cell: 'meta',
                      render: (channel) => formatDateTime(channel.updated_at),
                    },
                    {
                      key: 'actions',
                      header: t('admin.mainstreamChannels.table.actions'),
                      cell: 'action',
                      render: (channel) => (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={
                            busy ||
                            !scopeReady ||
                            accountScope !== accountID ||
                            session.isPending ||
                            session.isFetching ||
                            Boolean(authorityLoss)
                          }
                          onClick={() => {
                            setCreating(false);
                            setSelected(channel.id);
                            setPanelOpen(true);
                          }}
                        >
                          {t('admin.mainstreamChannels.actions.view')}
                        </Button>
                      ),
                    },
                  ]}
                />
                <PagePagination
                  metadata={pageData.pagination}
                  requestedPage={pager.page}
                  busy={busy}
                  onPageChange={pager.setPage}
                  onPageSizeChange={pager.setPageSize}
                />
              </>
            )}
            {pageData.data.length === 0 ? (
              <PagePagination
                metadata={pageData.pagination}
                requestedPage={pager.page}
                busy={busy}
                onPageChange={pager.setPage}
                onPageSizeChange={pager.setPageSize}
              />
            ) : null}
          </div>
        ) : (
          <LoadingState />
        )}
      </Card>

      <ExpandablePanel
        open={panelOpen && scopeReady && accountScope === accountID && !authorityRevoked}
        onClose={() => setPanelOpen(false)}
        busy={create.isPending || patch.isPending || retire.isPending}
        title={t(
          creating
            ? 'admin.mainstreamChannels.create.title'
            : 'admin.mainstreamChannels.detail.title',
        )}
        closeLabel={t('common.close')}
      >
        {creating ? (
          <div className="nb-stack">
            <p>{t('admin.mainstreamChannels.create.description')}</p>
            <ChannelForm
              key={`create:${accountID ?? 'anonymous'}`}
              mode="create"
              draft={createDraft}
              onChange={setCreateDraft}
              onCancel={() => {
                setCreateDraft(draftFor());
                create.reset();
                setPanelOpen(false);
              }}
              busy={create.isPending}
              error={createError}
              canWrite={canWrite}
              onSubmit={(draft) => {
                if (!canWrite || !accountID) return;
                const submittedAccountID = accountID;
                create.mutate(
                  { accountID: submittedAccountID, draft },
                  {
                    onSuccess: (channel) => {
                      if (isCurrentAccount(submittedAccountID)) {
                        setCreateDraft(draftFor());
                        setCreating(false);
                        setSelected(channel.id);
                      }
                    },
                  },
                );
              }}
            />
          </div>
        ) : null}

        {!creating && selected ? (
          <div className="nb-stack">
            {detail.isPending ? (
              <LoadingState />
            ) : detail.error ? (
              <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
            ) : selectedChannel ? (
              <>
                <ChannelDetails channel={selectedChannel} />
                {selectedChannel.state === 'active' && editingChannel ? (
                  <>
                    <h3>{t('admin.mainstreamChannels.edit.title')}</h3>
                    <ChannelForm
                      key={`${accountID ?? 'anonymous'}:${selectedChannel.id}:${selectedChannel.revision}`}
                      mode="edit"
                      channel={editingChannel}
                      draft={channelDrafts[selectedChannel.id]?.value ?? draftFor(selectedChannel)}
                      onChange={(draft) => rememberChannelDraft(editingChannel, draft)}
                      busy={patch.isPending}
                      error={patchError}
                      canWrite={canWrite}
                      onCancel={() => {
                        discardChannelDraft(selectedChannel.id);
                        patch.reset();
                        setPanelOpen(false);
                      }}
                      onSubmit={(draft) => {
                        if (!canWrite || !accountID) return;
                        const input = changedPatch(editingChannel, draft);
                        if (Object.keys(input).length === 1) return;
                        const submittedAccountID = accountID;
                        patch.mutate(
                          {
                            accountID,
                            id: selectedChannel.id,
                            patch: input,
                          },
                          {
                            onSuccess: (updated) => {
                              if (!isCurrentAccount(submittedAccountID)) return;
                              discardChannelDraft(updated.id);
                              client.setQueryData(
                                channelDetailKey(submittedAccountID, updated.id),
                                (current: AdminMainstreamChannel | undefined) =>
                                  current && BigInt(current.revision) > BigInt(updated.revision)
                                    ? current
                                    : updated,
                              );
                            },
                          },
                        );
                      }}
                    />
                    <section className="channel-retire-zone nb-stack nb-stack--sm">
                      <h3>{t('admin.mainstreamChannels.retire.title')}</h3>
                      <p>{t('admin.mainstreamChannels.retire.description')}</p>
                      <div className="nb-actions">
                        <Button
                          variant="danger"
                          disabled={!canWrite || retire.isPending || patch.isPending}
                          onClick={() => setRetireTarget(selectedChannel)}
                        >
                          {t('admin.mainstreamChannels.actions.retire')}
                        </Button>
                      </div>
                    </section>
                  </>
                ) : (
                  <p className="inline-notice">
                    {t('admin.mainstreamChannels.detail.retiredImmutable')}
                  </p>
                )}
              </>
            ) : null}
          </div>
        ) : null}

        {retireTarget && canWrite ? (
          <ConfirmDialog
            open
            danger
            busy={retire.isPending}
            title={t('admin.mainstreamChannels.retire.confirmTitle')}
            description={t('admin.mainstreamChannels.retire.confirmDescription', {
              name: retireTarget.name,
            })}
            confirmLabel={t('admin.mainstreamChannels.actions.retire')}
            onCancel={() => setRetireTarget(null)}
            onConfirm={() => {
              const target = retireTarget;
              setRetireTarget(null);
              if (!accountID || !canWrite) return;
              const submittedAccountID = accountID;
              retire.mutate(
                { accountID, id: target.id, revision: target.revision },
                {
                  onSuccess: () => {
                    if (isCurrentAccount(submittedAccountID)) discardChannelDraft(target.id);
                  },
                },
              );
            }}
          />
        ) : null}
      </ExpandablePanel>

      {mutationError && conflictNotice ? (
        <p className="inline-notice" role="status">
          {t('admin.mainstreamChannels.authorityChanged')}
        </p>
      ) : null}
      {retireError && !conflictNotice ? <ErrorState error={retireError} /> : null}
    </div>
  );
}

export function MainstreamChannelsPage() {
  return (
    <div className="page">
      <MainstreamChannelsPanel showHeader />
    </div>
  );
}
