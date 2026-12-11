import { throwIfAborted } from '@shared/query/cancellation';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Field, Fold, Note, Segmented } from '@shared/components/ui';
import { OptionCards } from '@shared/components/ui/OptionCards';
import { ProtocolRerankField } from '@shared/components/ProtocolRerankField';
import type { NativeService, RerankFormat } from '@shared/nativeServices';
import { configurationOptions, DISCOVERY_FORMATS, type DiscoveryPreset } from '@shared/connections';
import { useQueryClient } from '@tanstack/react-query';
import { coreKeys, coreSessionMatchesAccount, useEndpointCreateOptions } from '../queries';
import { canonicalBaseURLPreview, validateEndpointSecret } from '../normalizers';
import { CoreErrorPanel, CoreLoading } from '../components';
import type { ConnectorType, Endpoint, EndpointCreateInput, EndpointKey } from '../types';
import type { Connection, Credential, DiscoverySource } from './types';
import type { ConnectionIntent, ConnectionResult } from './resourceOperation';
import { CredentialPicker, credentialLabel } from './CredentialPicker';
import { ConnectionOperationNotice } from './OperationNotice';
import { useConnectionOperation } from './useConnectionOperation';
import { PresetModels } from './PresetModels';
import { ServiceModelSetup } from './ServiceModelSetup';
import { CONNECTOR_COPY_KEYS, useCoreCopy } from '../copy';
import { defaultDiscovery } from './discoveryDefaults';
import { MainstreamMatches } from './MainstreamMatches';
import { useMainstreamMatches } from './useMainstreamMatches';
import { KeyLimitFields } from '@shared/components/KeyRoutingLimits';
import { keyQueueDraft, keyQueueChanges } from '@shared/operations/keyQueue';

function setupProgress(connection?: Connection) {
  return {
    connection: connection ?? null,
    setupRow: '',
    credential: null as Credential | null,
    extraCredentials: {} as Record<string, Credential>,
    entries: {} as Record<string, Endpoint>,
    sources: {} as Record<string, DiscoverySource>,
    grants: {} as Record<string, EndpointKey>,
  };
}

export function ServiceCreateForm({
  accountId,
  open = true,
  connection,
  onManage,
  onReady,
}: {
  accountId: string;
  open?: boolean;
  connection?: Connection;
  onManage?: () => void;
  onReady?: (ready: boolean) => void;
}) {
  const { t } = useTranslation();
  const { t: coreText } = useCoreCopy();
  const formID = useId();
  const client = useQueryClient();
  const options = useEndpointCreateOptions(accountId);
  const [chosenMode, setMode] = useState<'custom' | 'mainstream'>();
  const [channelFilter, setChannelFilter] = useState('');
  const [channelId, setChannelId] = useState('');
  const [chosenConnector, setConnector] = useState<string>();
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState(false);
  const addressInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string | null>(null);
  const [format, setFormat] = useState<RerankFormat | null>(null);
  const [rerankPath, setRerankPath] = useState('');
  const [discoveryOverride, setDiscoveryOverride] = useState<DiscoveryPreset | null | undefined>();
  const [selected, setSelected] = useState<Record<string, NativeService[]>>({});
  const [skipCatalog, setSkipCatalog] = useState<Record<string, boolean>>({});
  const [credentialMode, setCredentialMode] = useState<'new' | 'existing'>(
    connection && connection.credential_count !== '0' ? 'existing' : 'new',
  );
  const [chosenCredential, setChosenCredential] = useState<Credential | null>(null);
  const [secret, setSecret] = useState('');
  const [extraSecrets, setExtraSecrets] = useState<string[]>([]);
  const [concurrency, setConcurrency] = useState('0');
  const [rpm, setRPM] = useState('0');
  const [queue, setQueue] = useState(() => keyQueueDraft());
  const activeSecret = useRef(0);
  const [localError, setLocalError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const batching = useRef(false);
  const [batch, setBatch] = useState<AbortController | null>(null);
  useLayoutEffect(() => {
    // Keep the dispatched operation and its receipt, but stop scheduling writes on dismissal.
    if (open) return () => batch?.abort();
  }, [open, batch]);
  const [saved, setSaved] = useState(() => setupProgress(connection));
  const progress = useRef(setupProgress(connection));
  const activeRow = useRef('');
  const accept = (result: ConnectionResult) => {
    const saved = progress.current;
    switch (result.kind) {
      case 'setup':
        saved.setupRow = activeRow.current;
        saved.entries[saved.setupRow] = result.endpoint;
        saved.grants[saved.setupRow] = result.key;
        break;
      case 'connection':
        saved.connection = result.connection;
        break;
      case 'credential':
        if (activeSecret.current === 0) saved.credential = result.credential;
        else saved.extraCredentials[String(activeSecret.current)] = result.credential;
        break;
      case 'endpoint':
        saved.entries[activeRow.current] = result.endpoint;
        break;
      case 'discovery_source':
        saved.sources[activeRow.current] = result.source;
        break;
      case 'key':
        saved.grants[activeRow.current] = result.key;
        break;
    }
    setSaved({
      ...saved,
      entries: { ...saved.entries },
      sources: { ...saved.sources },
      grants: { ...saved.grants },
    });
  };
  const operation = useConnectionOperation(
    accountId,
    accept,
    () => {
      setSecret('');
      setExtraSecrets((previous) => previous.map(() => ''));
    },
    { deferRefetch: () => batching.current },
  );
  const channels = options.data?.mainstream_channels ?? [];
  const mode: 'custom' | 'mainstream' =
    channels.length === 0 ? 'custom' : (chosenMode ?? 'mainstream');
  const channel = mode === 'mainstream' ? channels.find((row) => row.id === channelId) : undefined;
  const trimmedChannelFilter = channelFilter.trim().toLowerCase();
  const filteredChannels = trimmedChannelFilter
    ? channels.filter((row) => row.name.toLowerCase().includes(trimmedChannelFilter))
    : channels;
  const visibleChannels =
    channel && !filteredChannels.some((row) => row.id === channel.id)
      ? [channel, ...filteredChannels]
      : filteredChannels;
  const nativeOptions = options.data?.native_service_options ?? [];
  const configurations = configurationOptions(nativeOptions);
  const connector =
    chosenConnector ??
    (
      configurations.find((row) => row.configuration_type === 'openai-compatible') ??
      configurations[0]
    )?.connector_type ??
    '';
  const chosenProtocol = nativeOptions.find((row) => row.connector_type === connector);
  const services = chosenProtocol?.native_services ?? [];
  const protocolServices = (type: string) =>
    nativeOptions.find((row) => row.connector_type === type)?.native_services.slice() ?? [];
  const customDiscovery =
    discoveryOverride === undefined
      ? defaultDiscovery(chosenProtocol?.configuration_type, address)
      : discoveryOverride;
  const suggestedName =
    channel?.name ||
    (() => {
      try {
        return new URL(address).hostname;
      } catch {
        return t('user.workflows.defaultServiceName');
      }
    })();
  const serviceName = name ?? suggestedName;
  const inputs: { row: string; input: EndpointCreateInput; discovery?: DiscoveryPreset | null }[] =
    mode === 'custom'
      ? [
          {
            row: 'custom',
            discovery: customDiscovery,
            input: {
              source: 'custom',
              connector_type: connector as ConnectorType,
              base_url: address.trim(),
              note: serviceName.trim(),
              enabled: true,
              native_services: services,
              rerank_format:
                format ?? (chosenProtocol?.rerank_formats.includes('generic') ? 'generic' : ''),
              ...(chosenProtocol?.rerank_formats.length ? { rerank_path: rerankPath.trim() } : {}),
            },
          },
        ]
      : (channel?.entries ?? [])
          .filter((entry) => entry.id && selected[entry.id])
          .map((entry) => ({
            row: entry.id!,
            discovery: skipCatalog[entry.id!] ? null : (channel?.discovery_source ?? undefined),
            input: {
              source: 'mainstream',
              channel_id: channel!.id,
              channel_entry_id: entry.id,
              channel_revision: channel!.revision,
              native_services: protocolServices(entry.connector_type),
              rerank_format:
                entry.rerank_format ||
                (nativeOptions
                  .find((row) => row.connector_type === entry.connector_type)
                  ?.rerank_formats.includes('generic')
                  ? 'generic'
                  : ''),
              note: entry.name,
              enabled: true,
            },
          }));
  // A channel can change during the post-save refresh. Keep the entry that was actually created.
  const rows = saved.setupRow ? [{ row: saved.setupRow }] : inputs;
  const complete =
    rows.length > 0 &&
    rows.every(
      ({ row }) =>
        Boolean(saved.grants[row]) &&
        extraSecrets.every((_, index) => Boolean(saved.grants[row + ':' + (index + 1)])),
    );
  useEffect(() => {
    onReady?.(complete);
  }, [complete, onReady]);
  const locked =
    busy ||
    operation.isPending ||
    operation.outcome === 'unknown' ||
    operation.outcome === 'refresh-failed';
  const started = Object.keys(saved.entries).length > 0;
  const suggestions = useMainstreamMatches(
    accountId,
    address,
    mode === 'custom' && !started && !locked,
  );
  const ready = Boolean(
    ((connection && mode === 'mainstream') || serviceName.trim()) &&
    inputs.length &&
    (mode === 'mainstream' || (chosenProtocol && address.trim() && services.length)) &&
    inputs.every(({ input }) => input.native_services?.length) &&
    (saved.credential || (credentialMode === 'existing' ? chosenCredential : secret)) &&
    extraSecrets.every((value, index) => saved.extraCredentials[String(index + 1)] || value.trim()),
  );
  const save = async () => {
    if (batching.current || locked || !open || !ready) return;
    const saved = progress.current;
    let baseURL = address.trim();
    if (mode === 'custom' && !saved.entries.custom) {
      try {
        baseURL = canonicalBaseURLPreview(baseURL);
      } catch {
        setAddressError(true);
        addressInput.current?.focus();
        return;
      }
    }
    try {
      if (credentialMode === 'new' && !progress.current.credential) validateEndpointSecret(secret);
      extraSecrets.forEach((value, index) => {
        if (!progress.current.extraCredentials[String(index + 1)]) validateEndpointSecret(value);
      });
    } catch (error) {
      setLocalError(error as Error);
      return;
    }
    setLocalError(undefined);
    const controller = new AbortController();
    setBatch(controller);
    batching.current = true;
    const run = async (row: string, intent: ConnectionIntent, requestSecret?: string) => {
      throwIfAborted(controller.signal);
      activeRow.current = row;
      await operation.run(intent, requestSecret);
      throwIfAborted(controller.signal);
    };
    setBusy(true);
    const requestSecret = secret;
    const requestExtras = extraSecrets.slice();
    activeSecret.current = 0;
    const keySettings = {
      ownership_confirmed: true as const,
      max_concurrency: Number(concurrency),
      max_rpm: Number(rpm),
      ...keyQueueChanges(queue, {}),
    };
    try {
      if (
        !saved.connection &&
        credentialMode === 'new' &&
        inputs.length === 1 &&
        !requestExtras.length
      ) {
        const { row, input, discovery } = inputs[0]!;
        await run(
          row,
          {
            kind: 'setup',
            input: {
              name: serviceName.trim(),
              endpoint: input.source === 'custom' ? { ...input, base_url: baseURL } : input,
              key: keySettings,
              discovery_source: mode === 'mainstream' ? discovery : discoveryOverride,
            },
          },
          requestSecret,
        );
        return;
      }
      if (!saved.connection)
        await run('', {
          kind: 'connection',
          input: { name: serviceName.trim(), note: '' },
        });
      for (const { row, input } of inputs) {
        if (saved.entries[row]) continue;
        await run(row, {
          kind: 'endpoint',
          input: {
            ...input,
            ...(input.source === 'custom' ? { base_url: baseURL } : {}),
            connection_id: saved.connection!.id,
          },
        });
      }
      if (!saved.credential) {
        if (credentialMode === 'existing')
          accept({ kind: 'credential', credential: chosenCredential! });
        else
          await run(
            '',
            {
              kind: 'credential',
              connectionId: saved.connection!.id,
              input: { note: '', ownership_confirmed: true },
            },
            requestSecret,
          );
      }
      for (const item of inputs) {
        const entry = saved.entries[item.row]!;
        if (
          item.discovery &&
          (mode === 'mainstream' || discoveryOverride) &&
          !saved.sources[item.row]
        ) {
          await run(item.row, {
            kind: 'discovery_source',
            connectionId: saved.connection!.id,
            input: { ...item.discovery, credential_id: saved.credential!.id, enabled: true },
          });
        }
        if (!saved.grants[item.row])
          await run(item.row, {
            kind: 'key',
            endpointId: entry.id,
            input: {
              credential_id: saved.credential!.id,
              native_services: entry.native_services,
              ...(saved.sources[item.row]
                ? { discovery_source_id: saved.sources[item.row]!.id }
                : item.discovery === null
                  ? { discovery_source_id: null }
                  : {}),
              note: '',
              enabled: true,
              force_store_false: false,
              ...keySettings,
            },
          });
      }
      for (const [index, value] of requestExtras.entries()) {
        const slot = String(index + 1);
        activeSecret.current = index + 1;
        if (!saved.extraCredentials[slot])
          await run(
            '',
            {
              kind: 'credential',
              connectionId: saved.connection!.id,
              input: { note: '', ownership_confirmed: true },
            },
            value,
          );
        for (const item of inputs) {
          const row = item.row + ':' + slot;
          const entry = saved.entries[item.row]!;
          if (item.discovery && (mode === 'mainstream' || discoveryOverride) && !saved.sources[row])
            await run(row, {
              kind: 'discovery_source',
              connectionId: saved.connection!.id,
              input: {
                ...item.discovery,
                credential_id: saved.extraCredentials[slot]!.id,
                enabled: true,
              },
            });
          if (!saved.grants[row])
            await run(row, {
              kind: 'key',
              endpointId: entry.id,
              input: {
                credential_id: saved.extraCredentials[slot]!.id,
                native_services: entry.native_services,
                ...(saved.sources[row]
                  ? { discovery_source_id: saved.sources[row]!.id }
                  : item.discovery === null
                    ? { discovery_source_id: null }
                    : {}),
                note: '',
                enabled: true,
                force_store_false: false,
                ...keySettings,
              },
            });
        }
      }
    } catch {
      // Completed resources remain available when the next stage is retried.
    } finally {
      batching.current = false;
      if (coreSessionMatchesAccount(client, accountId))
        await client.refetchQueries({ queryKey: coreKeys.account(accountId), type: 'active' });
      setBusy(false);
    }
  };
  if (!complete && options.isPending) return <CoreLoading />;
  if (!complete && options.error)
    return <CoreErrorPanel error={options.error} onRetry={() => void options.refetch()} />;
  if (complete) {
    const firstRow = rows[0]!;
    const firstEntry = saved.entries[firstRow.row] ?? Object.values(saved.entries)[0]!;
    const singleGrant =
      rows.length === 1 && extraSecrets.length === 0 ? saved.grants[firstRow.row] : undefined;
    const donateHref = singleGrant
      ? `/charity?tab=donate&preselect_endpoint_id=${encodeURIComponent(firstEntry.id)}&preselect_key_id=${encodeURIComponent(singleGrant.id)}`
      : `/charity?tab=donate&endpoint_id=${encodeURIComponent(firstEntry.id)}`;
    return (
      <div className="nb-stack service-create-result">
        <div className="nb-stack nb-stack--sm">
          <Note tone="ok">{t('user.workflows.serviceReady')}</Note>
          <div className="nb-actions">
            <Link className="nb-btn nb-btn--secondary" to={donateHref}>
              {t('user.workflows.donateService')}
            </Link>
            <Link
              className="nb-btn nb-btn--ghost"
              to={
                '/endpoints?connection_id=' +
                (saved.connection?.id ?? firstEntry.connection_id) +
                '&connection_view=entries&endpoint_id=' +
                firstEntry.id
              }
              onClick={onManage}
            >
              {t('common.connections.manage')}
            </Link>
          </div>
        </div>
        {rows.map(({ row }) => (
          <ServiceModelSetup
            key={row}
            accountId={accountId}
            entry={saved.entries[row]!}
            entryKey={saved.grants[row]!}
            source={saved.sources[row]}
            autoRefresh={open && batch !== null && !batch.signal.aborted}
          />
        ))}
        {channel?.model_mappings?.length ? (
          <Fold title={t('common.connections.modelMappings')}>
            <PresetModels
              accountId={accountId}
              mappings={channel.model_mappings}
              entries={Object.fromEntries(rows.map(({ row }) => [row, saved.entries[row]!]))}
              grants={Object.fromEntries(
                rows.map(({ row }) => [saved.entries[row]!.id, saved.grants[row]!]),
              )}
            />
          </Fold>
        ) : null}
        {rows.flatMap(({ row }) =>
          extraSecrets.map((_, index) => (
            <ServiceModelSetup
              key={row + ':' + index}
              accountId={accountId}
              entry={saved.entries[row]!}
              entryKey={saved.grants[row + ':' + (index + 1)]!}
              autoRefresh
            />
          )),
        )}
      </div>
    );
  }
  return (
    <div className="nb-stack">
      <div className="nb-form service-create">
        {channels.length ? (
          <OptionCards
            legend={t('common.connections.entrySource')}
            value={mode}
            onChange={setMode}
            options={[
              {
                value: 'mainstream',
                title: t('common.connections.mainstream'),
                body: t('user.services.mainstreamBody'),
                disabled: locked || started,
              },
              {
                value: 'custom',
                title: t('common.connections.custom'),
                body: t('user.services.customBody'),
                disabled: locked || started,
              },
            ]}
          />
        ) : null}
        {mode === 'custom' ? (
          <>
            <Field
              label={t('user.services.serviceAddress')}
              error={addressError ? t('user.services.serviceAddressError') : undefined}
            >
              {(props) => (
                <input
                  {...props}
                  form={formID}
                  type="url"
                  required
                  ref={addressInput}
                  value={address}
                  disabled={locked || started}
                  placeholder="https://api.example.com/v1"
                  onChange={(event) => {
                    setAddress(event.target.value);
                    setAddressError(false);
                  }}
                />
              )}
            </Field>
            <Field label={t('common.connections.protocol')}>
              {(props) => (
                <select
                  {...props}
                  form={formID}
                  value={connector}
                  disabled={locked || started}
                  required
                  onChange={(event) => {
                    setConnector(event.target.value);
                    setFormat(null);
                    setRerankPath('');
                    setDiscoveryOverride(undefined);
                  }}
                >
                  <option value="">{t('common.connections.selectProtocol')}</option>
                  {configurations.map((row) => (
                    <option key={row.connector_type} value={row.connector_type}>
                      {coreText(CONNECTOR_COPY_KEYS[row.configuration_type as ConnectorType])}
                    </option>
                  ))}
                </select>
              )}
            </Field>

            <MainstreamMatches
              options={suggestions}
              disabled={locked || started}
              onAdopt={(snapshot, matchingChannel, entry) => {
                client.setQueryData(coreKeys.endpointCreateOptions(accountId), snapshot);
                setChannelId(matchingChannel.id);
                setSelected({ [entry.id!]: protocolServices(entry.connector_type) });
                setSkipCatalog({});
                setMode('mainstream');
              }}
            />
          </>
        ) : (
          <>
            {channels.length > 5 ? (
              <Field label={t('user.services.filterChannels')}>
                {(props) => (
                  <input
                    {...props}
                    type="search"
                    value={channelFilter}
                    disabled={locked || started}
                    placeholder={t('user.services.filterChannelsPlaceholder')}
                    onChange={(event) => setChannelFilter(event.target.value)}
                  />
                )}
              </Field>
            ) : null}
            <Field label={t('common.connections.mainstream')}>
              {(props) => (
                <select
                  {...props}
                  form={formID}
                  value={channelId}
                  disabled={locked || started}
                  required
                  onChange={(event) => {
                    const value = channels.find((row) => row.id === event.target.value);
                    setChannelId(event.target.value);
                    setSkipCatalog({});
                    setSelected(
                      Object.fromEntries(
                        (value?.entries ?? [])
                          .filter((row) => row.id && row.enabled)
                          .map((row) => [row.id!, protocolServices(row.connector_type)]),
                      ),
                    );
                  }}
                >
                  <option value="">{t('common.connections.select')}</option>
                  {visibleChannels.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {channels.length > 5 && filteredChannels.length === 0 ? (
              <p className="nb-small nb-muted">{t('user.services.noMatchingChannels')}</p>
            ) : null}
            {channel ? (
              <Fold plain title={t('common.connections.entries')}>
                {channel.entries
                  ?.filter((entry) => entry.enabled && entry.id)
                  .map((entry) => (
                    <div key={entry.id} className="nb-stack nb-stack--sm">
                      <label className="core-checkbox">
                        <input
                          type="checkbox"
                          checked={Boolean(selected[entry.id!])}
                          disabled={locked || started}
                          onChange={(event) =>
                            setSelected((previous) => {
                              const next = { ...previous };
                              if (event.target.checked)
                                next[entry.id!] = protocolServices(entry.connector_type);
                              else delete next[entry.id!];
                              return next;
                            })
                          }
                        />
                        <span>{entry.name}</span>
                      </label>
                      {selected[entry.id!] && channel.discovery_source ? (
                        <div className="nb-stack nb-stack--xs">
                          <label className="core-checkbox">
                            <input
                              type="checkbox"
                              checked={!skipCatalog[entry.id!]}
                              disabled={locked || started}
                              onChange={(event) =>
                                setSkipCatalog((previous) => ({
                                  ...previous,
                                  [entry.id!]: !event.target.checked,
                                }))
                              }
                            />
                            <span>{t('common.connections.useSuggestedCatalog')}</span>
                          </label>
                          <p className="nb-small nb-muted mono">
                            {channel.discovery_source.base_url}
                          </p>
                        </div>
                      ) : null}
                    </div>
                  ))}
              </Fold>
            ) : null}
          </>
        )}
        {(!connection || mode === 'custom') && (
          <Field label={t('user.workflows.serviceName')}>
            {(props) => (
              <input
                {...props}
                form={formID}
                value={serviceName}
                required
                maxLength={128}
                disabled={locked || started || (!connection && Boolean(saved.connection))}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
        )}
        {saved.credential ? (
          <Note>{credentialLabel(saved.credential)}</Note>
        ) : (
          <>
            {connection ? (
              <Segmented
                label={t('common.connections.credential')}
                value={credentialMode}
                options={[
                  { value: 'new', label: t('common.connections.newCredential') },
                  { value: 'existing', label: t('common.connections.existingCredential') },
                ]}
                onChange={(value) => {
                  setCredentialMode(value);
                  setSecret('');
                  setExtraSecrets([]);
                }}
                disabled={locked}
              />
            ) : null}
            {credentialMode === 'new' ? (
              <Field
                label={t('common.connections.secret')}
                help={t('common.connections.secretHelp')}
              >
                {(props) => (
                  <input
                    {...props}
                    form={formID}
                    type="password"
                    autoComplete="new-password"
                    value={secret}
                    required
                    disabled={locked}
                    onChange={(event) => setSecret(event.target.value)}
                  />
                )}
              </Field>
            ) : chosenCredential ? (
              <Note>
                {credentialLabel(chosenCredential)}
                <button
                  type="button"
                  className="nb-btn nb-btn--ghost"
                  disabled={locked}
                  onClick={() => setChosenCredential(null)}
                >
                  {t('common.connections.changeCredential')}
                </button>
              </Note>
            ) : (
              <CredentialPicker
                accountId={accountId}
                connectionId={connection?.id ?? ''}
                onPick={setChosenCredential}
              />
            )}
            <p className="nb-small nb-muted">{t('user.services.keyOwnership')}</p>
          </>
        )}
        <Fold plain title={t('user.services.keySettings')}>
          <p className="nb-small nb-muted">{t('common.keyLimits.newKeysHint')}</p>
          <KeyLimitFields
            concurrency={concurrency}
            rpm={rpm}
            queue={queue}
            onConcurrency={setConcurrency}
            onRPM={setRPM}
            onQueue={setQueue}
            form={formID}
            disabled={locked || started}
          />
        </Fold>
        {mode === 'custom' ? (
          <Fold
            plain
            title={t('user.services.advancedSetup')}
            meta={
              chosenProtocol
                ? coreText(CONNECTOR_COPY_KEYS[chosenProtocol.configuration_type as ConnectorType])
                : undefined
            }
            lazy
          >
            <ProtocolRerankField
              formats={chosenProtocol?.rerank_formats}
              value={format}
              onChange={setFormat}
              path={rerankPath}
              onPathChange={setRerankPath}
              baseURL={address}
              disabled={locked || started}
            />
            <Fold plain title={t('common.connections.discoveryOptional')}>
              <label className="core-checkbox">
                <input
                  type="checkbox"
                  checked={Boolean(customDiscovery)}
                  disabled={locked || started}
                  onChange={(event) =>
                    setDiscoveryOverride(
                      event.target.checked
                        ? (defaultDiscovery(chosenProtocol?.configuration_type, address) ??
                            defaultDiscovery('openai-compatible', address))
                        : null,
                    )
                  }
                />
                <span>{t('user.workflows.discoverModels')}</span>
              </label>
              {customDiscovery ? (
                <>
                  <Field
                    label={t('common.connections.discoveryBaseURL')}
                    help={t('common.connections.independentDiscovery')}
                  >
                    {(props) => (
                      <input
                        {...props}
                        form={formID}
                        type="url"
                        required
                        value={customDiscovery.base_url}
                        disabled={locked || started}
                        onChange={(event) =>
                          setDiscoveryOverride({
                            ...customDiscovery,
                            base_url: event.target.value,
                          })
                        }
                      />
                    )}
                  </Field>
                  <Field label={t('common.connections.listFormat')}>
                    {(props) => (
                      <select
                        {...props}
                        value={customDiscovery.list_format}
                        disabled={locked || started}
                        onChange={(event) =>
                          setDiscoveryOverride({
                            ...customDiscovery,
                            list_format: event.target.value as DiscoveryPreset['list_format'],
                          })
                        }
                      >
                        {DISCOVERY_FORMATS.map((value) => (
                          <option key={value} value={value}>
                            {t(`common.connections.discoveryFormats.${value}`)}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                </>
              ) : null}
            </Fold>
          </Fold>
        ) : null}
        {credentialMode === 'new' ? (
          <div className="nb-stack">
            {extraSecrets.map((value, index) =>
              saved.extraCredentials[String(index + 1)] ? (
                <Note key={index}>
                  {credentialLabel(saved.extraCredentials[String(index + 1)]!)}
                </Note>
              ) : (
                <div key={index} className="nb-stack nb-stack--sm">
                  <Field label={t('user.services.additionalKey', { number: index + 2 })}>
                    {(props) => (
                      <input
                        {...props}
                        type="password"
                        autoComplete="new-password"
                        form={formID}
                        value={value}
                        disabled={locked}
                        required
                        onChange={(event) =>
                          setExtraSecrets((previous) =>
                            previous.map((old, i) => (i === index ? event.target.value : old)),
                          )
                        }
                      />
                    )}
                  </Field>
                  {!started ? (
                    <button
                      type="button"
                      className="nb-btn nb-btn--ghost"
                      disabled={locked}
                      onClick={() =>
                        setExtraSecrets((previous) => previous.filter((_, i) => i !== index))
                      }
                    >
                      {t('user.services.removeAdditionalKey')}
                    </button>
                  ) : null}
                </div>
              ),
            )}
            <button
              type="button"
              className="nb-btn nb-btn--ghost"
              disabled={locked || started}
              onClick={() => setExtraSecrets((previous) => [...previous, ''])}
            >
              {t('user.services.addAnotherKey')}
            </button>
          </div>
        ) : null}
        {localError ? <CoreErrorPanel compact error={localError} /> : null}
        <ConnectionOperationNotice operation={operation} />
        {started && !complete ? <Note>{t('user.workflows.continueSetup')}</Note> : null}
        <form
          id={formID}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <button type="submit" className="nb-btn nb-btn--primary" disabled={locked || !ready}>
            {busy
              ? t('common.working')
              : started || (!connection && saved.connection)
                ? t('user.workflows.continueService')
                : t('user.services.addAndFetch')}
          </button>
        </form>
      </div>
    </div>
  );
}
