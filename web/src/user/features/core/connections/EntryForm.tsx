import { useQueryClient } from '@tanstack/react-query';
import { PresetModels } from './PresetModels';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ProtocolRerankField } from '@shared/components/ProtocolRerankField';
import { ChoiceRow, Field, Fields, FormActions, Note, Segmented } from '@shared/components/ui';
import type { NativeService, RerankFormat } from '@shared/nativeServices';
import {
  chatPathInBase,
  configurationOptions,
  type DiscoveryPreset,
  type NativeServiceOption,
} from '@shared/connections';
import { ConnectorLabel, CoreErrorPanel, CoreLoading } from '../components';
import { CONNECTOR_COPY_KEYS, useCoreCopy } from '../copy';
import { useEndpointCreateOptions } from '../queries';
import { coreKeys } from '../queries';
import type { ConnectorType, Endpoint, EndpointKey, EndpointCreateInput } from '../types';
import { ConnectionOperationNotice } from './OperationNotice';
import { useConnectionOperation } from './useConnectionOperation';
import { CredentialGrantForm } from './CredentialGrantForm';
import { MainstreamMatches } from './MainstreamMatches';
import { useMainstreamMatches } from './useMainstreamMatches';

export function EntryForm({
  accountId,
  connectionId,
  onChanged,
}: {
  accountId: string;
  connectionId: string;
  onChanged?: () => void;
}) {
  const { t } = useTranslation();
  const { t: coreText } = useCoreCopy();
  const client = useQueryClient();
  const options = useEndpointCreateOptions(accountId);
  const [mode, setMode] = useState<'custom' | 'mainstream'>('custom');
  const [chosenConnector, setConnector] = useState<string>();
  const [baseURL, setBaseURL] = useState('');
  const [note, setNote] = useState('');
  const [format, setFormat] = useState<RerankFormat | null>(null);
  const [rerankPath, setRerankPath] = useState('');
  const [channelId, setChannelId] = useState('');
  const [selected, setSelected] = useState<Record<string, NativeService[]>>({});
  const [saved, setSaved] = useState<Record<string, Endpoint>>({});
  const [grants, setGrants] = useState<Record<string, EndpointKey>>({});
  const [discoveryPresets, setDiscoveryPresets] = useState<Record<string, DiscoveryPreset>>({});
  const activeDiscoveryPreset = useRef<DiscoveryPreset | null>(null);
  const active = useRef('custom');
  const nativeOptions = options.data?.native_service_options ?? [];
  const configurations = configurationOptions(nativeOptions);
  const connector =
    chosenConnector ??
    (
      configurations.find((row) => row.configuration_type === 'openai-compatible') ??
      configurations[0]
    )?.connector_type ??
    '';
  const selectedOption = nativeOptions.find((item) => item.connector_type === connector);
  const services = selectedOption?.native_services ?? [];
  const protocolServices = (type: string) =>
    nativeOptions.find((row) => row.connector_type === type)?.native_services.slice() ?? [];
  const channel = options.data?.mainstream_channels.find((item) => item.id === channelId);
  const pendingEntries = (channel?.entries ?? []).filter(
    (entry) => entry.enabled && entry.id && selected[entry.id] && !saved[entry.id],
  );
  const operation = useConnectionOperation(accountId, (result) => {
    if (result.kind === 'endpoint') {
      const row = active.current;
      setSaved((current) => ({ ...current, [row]: result.endpoint }));
      if (activeDiscoveryPreset.current) {
        const preset = activeDiscoveryPreset.current;
        setDiscoveryPresets((current) => ({ ...current, [result.endpoint.id]: preset }));
      }
      onChanged?.();
    }
  });
  const locked = operation.isPending || operation.outcome === 'unknown';
  const suggestions = useMainstreamMatches(
    accountId,
    baseURL,
    mode === 'custom' && !saved.custom && !locked,
  );
  const chooseConnector = (item: NativeServiceOption | undefined) => {
    setConnector(item?.connector_type ?? '');
    setFormat(null);
    setRerankPath('');
  };
  const save = async () => {
    const inputs: { row: string; input: EndpointCreateInput }[] =
      mode === 'custom'
        ? [
            {
              row: 'custom',
              input: {
                source: 'custom',
                connector_type: connector as ConnectorType,
                base_url: baseURL.trim(),
                note: note.trim(),
                enabled: true,
                connection_id: connectionId,
                native_services: services,
                rerank_format:
                  format ?? (selectedOption?.rerank_formats.includes('generic') ? 'generic' : ''),
                ...(selectedOption?.rerank_formats.length
                  ? { rerank_path: rerankPath.trim() }
                  : {}),
              },
            },
          ]
        : pendingEntries.map((entry) => ({
            row: entry.id!,
            input: {
              source: 'mainstream',
              channel_id: channel!.id,
              channel_entry_id: entry.id,
              channel_revision: channel!.revision,
              note: entry.name,
              enabled: true,
              connection_id: connectionId,
              native_services: protocolServices(entry.connector_type),
              rerank_format:
                entry.rerank_format ||
                (nativeOptions
                  .find((row) => row.connector_type === entry.connector_type)
                  ?.rerank_formats.includes('generic')
                  ? 'generic'
                  : ''),
            },
          }));
    for (const item of inputs) {
      active.current = item.row;
      activeDiscoveryPreset.current =
        mode === 'mainstream' && channel?.discovery_source ? { ...channel.discovery_source } : null;
      try {
        await operation.run({ kind: 'endpoint', input: item.input });
      } catch {
        break;
      }
    }
  };
  if (options.isPending) return <CoreLoading />;
  if (options.error)
    return <CoreErrorPanel error={options.error} onRetry={() => void options.refetch()} />;
  const ready =
    mode === 'custom'
      ? Boolean(selectedOption && baseURL.trim() && services.length && !saved.custom)
      : Boolean(
          channel?.revision &&
          pendingEntries.length &&
          pendingEntries.every((entry) => selected[entry.id!]?.length),
        );
  return (
    <div className="nb-stack">
      <Segmented
        label={t('common.connections.entrySource')}
        value={mode}
        options={[
          { value: 'custom', label: t('common.connections.custom') },
          { value: 'mainstream', label: t('common.connections.mainstream') },
        ]}
        onChange={setMode}
        disabled={locked}
      />
      <form
        className="nb-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Fields>
          {mode === 'custom' ? (
            <>
              <Field
                label={t('common.connections.protocol')}
                help={t('common.connections.protocolHelp')}
              >
                {(props) => (
                  <select
                    {...props}
                    value={connector}
                    disabled={locked || Boolean(saved.custom)}
                    required
                    onChange={(event) =>
                      chooseConnector(
                        nativeOptions.find((item) => item.connector_type === event.target.value),
                      )
                    }
                  >
                    <option value="">{t('common.connections.selectProtocol')}</option>
                    {configurations.map((item) => (
                      <option value={item.connector_type} key={item.configuration_type}>
                        {coreText(CONNECTOR_COPY_KEYS[item.configuration_type as ConnectorType])}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field
                size="long"
                label={t('common.connections.entryURL')}
                help={
                  chatPathInBase(baseURL, selectedOption?.configuration_type)
                    ? t('common.connections.chatPathInBase')
                    : undefined
                }
              >
                {(props) => (
                  <input
                    {...props}
                    type="url"
                    value={baseURL}
                    placeholder="https://api.example.com/v1"
                    required
                    disabled={locked || Boolean(saved.custom)}
                    onChange={(event) => setBaseURL(event.target.value)}
                  />
                )}
              </Field>
              <Field
                size="long"
                label={t('common.connections.note')}
                optional={t('common.connections.optional')}
              >
                {(props) => (
                  <input
                    {...props}
                    value={note}
                    maxLength={1024}
                    disabled={locked || Boolean(saved.custom)}
                    onChange={(event) => setNote(event.target.value)}
                  />
                )}
              </Field>
              {selectedOption ? (
                <ProtocolRerankField
                  formats={selectedOption.rerank_formats}
                  value={format}
                  onChange={setFormat}
                  path={rerankPath}
                  onPathChange={setRerankPath}
                  baseURL={baseURL}
                  disabled={locked || Boolean(saved.custom)}
                />
              ) : null}
              <MainstreamMatches
                options={suggestions}
                disabled={locked}
                onAdopt={(snapshot, matchingChannel, entry) => {
                  client.setQueryData(coreKeys.endpointCreateOptions(accountId), snapshot);
                  setChannelId(matchingChannel.id);
                  setSelected({
                    [entry.id!]: protocolServices(entry.connector_type),
                  });
                  setMode('mainstream');
                }}
              />
            </>
          ) : (
            <>
              <Field label={t('common.connections.mainstream')}>
                {(props) => (
                  <select
                    {...props}
                    value={channelId}
                    disabled={locked}
                    onChange={(event) => {
                      setChannelId(event.target.value);
                      setSelected({});
                    }}
                  >
                    <option value="">{t('common.connections.selectPreset')}</option>
                    {options.data?.mainstream_channels.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              {channel?.entries?.map((entry) =>
                entry.id && entry.enabled ? (
                  <ChoiceRow
                    key={entry.id}
                    label={entry.name || entry.base_url}
                    description={entry.name ? entry.base_url : undefined}
                    disabled={locked || Boolean(saved[entry.id])}
                    checked={Boolean(selected[entry.id])}
                    onChange={(checked) =>
                      setSelected((current) => {
                        const next = { ...current };
                        if (checked) next[entry.id!] = protocolServices(entry.connector_type);
                        else delete next[entry.id!];
                        return next;
                      })
                    }
                  />
                ) : null,
              )}
              {channel?.discovery_source ? (
                <dl className="nb-facts">
                  <div>
                    <dt>{t('common.connections.modelsURL')}</dt>
                    <dd className="mono">{channel.discovery_source.base_url}</dd>
                  </div>
                </dl>
              ) : null}
              <Note>{t('common.connections.presetAuthorization')}</Note>
            </>
          )}
        </Fields>
        <ConnectionOperationNotice operation={operation} />
        <FormActions>
          <button type="submit" className="nb-btn nb-btn--primary" disabled={locked || !ready}>
            {t('common.connections.saveEntries')}
          </button>
        </FormActions>
      </form>
      {Object.entries(saved).map(([key, endpoint]) => (
        <section className="nb-stack" key={endpoint.id}>
          <h3>{endpoint.note || endpoint.base_url}</h3>
          <p className="nb-sub">
            <ConnectorLabel value={endpoint.configuration_type ?? endpoint.connector_type} /> ·{' '}
            {t('common.connections.entrySaved')}
          </p>
          <CredentialGrantForm
            accountId={accountId}
            connectionId={connectionId}
            endpoint={endpoint}
            discoveryPreset={discoveryPresets[endpoint.id]}
            onSaved={(key) => setGrants((previous) => ({ ...previous, [endpoint.id]: key }))}
          />
          {key === 'custom' ? (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              onClick={() => {
                setSaved((current) => {
                  const next = { ...current };
                  delete next.custom;
                  return next;
                });
                setBaseURL('');
                setNote('');
              }}
            >
              {t('common.connections.addAnotherEntry')}
            </button>
          ) : null}
        </section>
      ))}
      {mode === 'mainstream' && channel?.model_mappings?.length ? (
        <PresetModels
          accountId={accountId}
          mappings={channel.model_mappings}
          entries={saved}
          grants={grants}
        />
      ) : null}
    </div>
  );
}
