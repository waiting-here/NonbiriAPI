import { useState } from 'react';
import { actionLabel } from '@shared/components/actionLabel';
import { useQuery } from '@tanstack/react-query';
import { isTemporaryReadError } from '@shared/query/http';
import { CoreErrorPanel, CoreLoading } from '../components';
import { CredentialDetail } from './CredentialsPanel';
import { SourceForm } from './SourceForm';
import { connectionKeys } from './ResourceList';
import type { DiscoverySource } from './types';
import { useTranslation } from 'react-i18next';
import { Field, Fields, FormActions, Fold, Note } from '@shared/components/ui';
import { ProtocolRerankField } from '@shared/components/ProtocolRerankField';
import { coreKeys, useEndpointCreateOptions } from '../queries';
import { normalizeEndpoint, normalizeEndpointKey } from '../normalizers';
import { invalidResponse } from '@shared/operations/wire';
import { getEndpoint } from '../api';
import { readEndpointKey } from '../resourceOperation';
import type { Endpoint, EndpointKey } from '../types';
import { RERANK_FORMAT_LABEL_KEYS, type RerankFormat } from '@shared/nativeServices';
import { DraftReview } from './DraftReview';
import { draftReview, type DraftReadback } from './draftState';
import { connectionAPI, resourcePath } from './api';
import { useMetadataOperation } from './useMetadataOperation';
import { ConnectionOperationNotice } from './OperationNotice';
import { defaultDiscovery } from './discoveryDefaults';

export function EntryScope(props: {
  accountId: string;
  endpoint: Endpoint;
  readback?: DraftReadback;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Fold
      lazy
      title={t('user.services.endpointSettings')}
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      <EntryScopeEditor key={props.accountId + ':' + props.endpoint.id} {...props} />
    </Fold>
  );
}
function EntryScopeEditor({
  accountId,
  endpoint,
  readback,
}: {
  accountId: string;
  endpoint: Endpoint;
  readback?: DraftReadback;
}) {
  const { t } = useTranslation();
  const options = useEndpointCreateOptions(accountId);
  const allowed = options.data?.native_service_options?.find(
    (row) => row.connector_type === endpoint.connector_type,
  );
  const services = allowed?.native_services ?? [];
  const [note, setNote] = useState(endpoint.note);
  const [format, setFormat] = useState<RerankFormat | null>(endpoint.rerank_format || null);
  const [rerankPath, setRerankPath] = useState(endpoint.rerank_path ?? '');
  const selectedFormat = format ?? (allowed?.rerank_formats.includes('generic') ? 'generic' : '');
  const [baseline, setBaseline] = useState(endpoint);
  const operation = useMetadataOperation(
    accountId,
    '/api/endpoints/' + resourcePath(endpoint.id),
    'PATCH',
    (signal) => getEndpoint(endpoint.id, signal),
    () => undefined,
    (saved) => {
      setBaseline(saved);
      setNote(saved.note);
      setFormat(saved.rerank_format || null);
      setRerankPath(saved.rerank_path ?? '');
    },
    {
      key: coreKeys.endpoint(accountId, endpoint.id),
      id: endpoint.id,
      decode: normalizeEndpoint,
      refetchConflict: readback?.refetch,
    },
  );
  const review = draftReview(operation, endpoint.revision, baseline.revision, readback);
  const { locked } = review;
  const dirty =
    note !== baseline.note ||
    JSON.stringify(services) !== JSON.stringify(baseline.native_services ?? []) ||
    selectedFormat !== (baseline.rerank_format ?? '') ||
    rerankPath.trim() !== (baseline.rerank_path ?? '');
  const cannotSave = review.blocked || !dirty || !services.length;
  return (
    <div className="nb-stack">
      <form
        className="nb-form connection-draft-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (cannotSave) return;
          void operation
            .mutateAsync({
              ...(note !== baseline.note ? { note } : {}),
              native_services: services,
              ...(selectedFormat !== (baseline.rerank_format ?? '')
                ? { rerank_format: selectedFormat }
                : {}),
              ...(rerankPath.trim() !== (baseline.rerank_path ?? '')
                ? { rerank_path: rerankPath.trim() }
                : {}),
              expected_revision: baseline.revision,
            })
            .catch(() => undefined);
        }}
      >
        <Fields>
          <Field label={t('user.services.endpointName')}>
            {(props) => (
              <input
                {...props}
                value={note}
                maxLength={2048}
                disabled={locked}
                onChange={(event) => setNote(event.target.value)}
              />
            )}
          </Field>
        </Fields>
        <ProtocolRerankField
          formats={allowed?.rerank_formats}
          value={format}
          onChange={setFormat}
          path={rerankPath}
          onPathChange={setRerankPath}
          baseURL={endpoint.base_url}
          pathConfigurable={endpoint.rerank_path_configurable}
          disabled={locked}
        />
        <DraftReview
          state={review}
          onReview={() => {
            if (note === baseline.note) setNote(endpoint.note);
            if (format === (baseline.rerank_format || null))
              setFormat(endpoint.rerank_format || null);
            if (rerankPath.trim() === (baseline.rerank_path ?? ''))
              setRerankPath(endpoint.rerank_path ?? '');
            setBaseline(endpoint);
          }}
        >
          <span>
            {t('user.services.endpointName')} · <bdi>{endpoint.note || '—'}</bdi>
          </span>
          {endpoint.rerank_format ? (
            <span>
              {t('common.nativeServices.rerankFormat')} ·{' '}
              {t(RERANK_FORMAT_LABEL_KEYS[endpoint.rerank_format])}
            </span>
          ) : null}
          {endpoint.rerank_path_configurable || endpoint.rerank_path ? (
            <span>
              {t('common.nativeServices.rerankPath')} · <bdi>{endpoint.rerank_path || '—'}</bdi>
            </span>
          ) : null}
        </DraftReview>
        <FormActions>
          <button type="submit" className="nb-btn nb-btn--primary" disabled={cannotSave}>
            {t('common.connections.save')}
          </button>
        </FormActions>
      </form>
    </div>
  );
}
export function KeyCredentialScope({
  accountId,
  endpoint,
  entryKey,
  defaultOpen = false,
  onBack,
  onDeleted,
  revealCatalog = 0,
}: {
  accountId: string;
  endpoint: Endpoint;
  entryKey: EndpointKey;
  defaultOpen?: boolean;
  onBack?: () => void;
  onDeleted?: () => void;
  revealCatalog?: number;
}) {
  const { t } = useTranslation();
  return (
    <div className="nb-stack connection-key-settings">
      <Fold lazy title={actionLabel(t('user.services.manageServiceKey'))}>
        <Note>{t('user.services.serviceKeyImpact')}</Note>
        {entryKey.credential_id ? (
          <CredentialDetail
            accountId={accountId}
            id={entryKey.credential_id}
            onBack={onBack}
            onDeleted={onDeleted}
          />
        ) : null}
      </Fold>

      <Fold
        key={revealCatalog}
        lazy
        title={actionLabel(t('user.services.modelListSettings'))}
        defaultOpen={defaultOpen || revealCatalog > 0}
      >
        <Note>{t('user.services.pairListSettings')}</Note>
        <PairListSettings accountId={accountId} endpoint={endpoint} entryKey={entryKey} />
      </Fold>
    </div>
  );
}
export function PairListSettings({
  accountId,
  endpoint,
  entryKey,
}: {
  accountId: string;
  endpoint: Endpoint;
  entryKey: EndpointKey;
}) {
  const { t } = useTranslation();
  const [created, setCreated] = useState<DiscoverySource | null>(null);
  const [expected, setExpected] = useState(entryKey.revision);
  const sourceId = entryKey.discovery_source_id;
  const source = useQuery({
    queryKey: [...connectionKeys.root(accountId), 'pair-list-settings', entryKey.id, sourceId],
    queryFn: async ({ signal }) => {
      const value = await connectionAPI.source(sourceId!, signal);
      if (value.endpoint_key_id && value.endpoint_key_id !== entryKey.id)
        invalidResponse('paired discovery source');
      return value;
    },
    enabled: Boolean(sourceId),
  });
  const link = useMetadataOperation(
    accountId,
    '/api/endpoints/' + resourcePath(endpoint.id) + '/keys/' + resourcePath(entryKey.id),
    'PATCH',
    (signal) => readEndpointKey(endpoint.id, entryKey.id, signal),
    () => {
      setCreated(null);
    },
    (saved) => setExpected(saved.revision),
    {
      key: coreKeys.focusedEndpointKey(accountId, endpoint.id, entryKey.id),
      id: entryKey.id,
      decode: (value) => {
        const saved = normalizeEndpointKey(value);
        if (saved.endpoint_id !== endpoint.id) invalidResponse('saved endpoint key');
        return saved;
      },
    },
  );
  const attach = (saved: DiscoverySource) => {
    setCreated(saved);
    void link
      .mutateAsync({ discovery_source_id: saved.id, expected_revision: expected })
      .catch(() => undefined);
  };
  if (created)
    return (
      <div className="nb-stack">
        <ConnectionOperationNotice operation={link} />
        {link.outcome === 'conflict' ? (
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            onClick={() => {
              setExpected(entryKey.revision);
              link.reset();
            }}
          >
            {t('common.connections.useCurrentRevision')}
          </button>
        ) : null}
        <button
          type="button"
          className="nb-btn nb-btn--primary"
          disabled={
            link.isPending ||
            link.outcome === 'unknown' ||
            link.outcome === 'refresh-failed' ||
            link.outcome === 'conflict'
          }
          onClick={() => attach(created)}
        >
          {t('user.services.saveListSettings')}
        </button>
      </div>
    );
  return sourceId && source.isPending ? (
    <CoreLoading />
  ) : sourceId && (!source.data || (source.error && !isTemporaryReadError(source.error))) ? (
    <CoreErrorPanel error={source.error} onRetry={() => void source.refetch()} />
  ) : (
    <SourceForm
      key={[accountId, endpoint.id, entryKey.id, entryKey.credential_id, sourceId].join(':')}
      readback={sourceId ? source : undefined}
      accountId={accountId}
      connectionId={endpoint.connection_id ?? ''}
      source={source.data}
      preset={
        defaultDiscovery(endpoint.connector_type, endpoint.base_url) ??
        defaultDiscovery('openai-compatible', endpoint.base_url) ??
        undefined
      }
      pairSettings
      fixedCredentialId={entryKey.credential_id ?? undefined}
      onSaved={(saved) => {
        if (!sourceId) attach(saved);
      }}
    />
  );
}
