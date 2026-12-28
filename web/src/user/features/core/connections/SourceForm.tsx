import { connectionKeys } from './ResourceList';
import { useState } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { actionLabel } from '@shared/components/actionLabel';
import { CoreErrorPanel } from '../components';
import { useTranslation } from 'react-i18next';
import { DISCOVERY_FORMATS, type DiscoveryPreset } from '@shared/connections';
import { Field, Fields, FormActions, Note } from '@shared/components/ui';
import { credentialLabel, CredentialPicker } from './CredentialPicker';
import { DiscoveryFormatField } from '@shared/components/DiscoveryFormatField';
import { ConnectionOperationNotice } from './OperationNotice';
import { connectionAPI, normalizeDiscoverySource, resourcePath } from './api';
import { useConnectionOperation } from './useConnectionOperation';
import { useMetadataOperation } from './useMetadataOperation';
import type { Credential, DiscoverySource } from './types';

export type SourceReadback = Pick<
  UseQueryResult<DiscoverySource>,
  'error' | 'isFetching' | 'refetch'
>;

export function SourceForm({
  accountId,
  connectionId,
  source,
  readback,
  preset,
  onSaved,
  pairSettings = false,
  fixedCredentialId,
}: {
  pairSettings?: boolean;
  fixedCredentialId?: string;
  accountId: string;
  connectionId: string;
  source?: DiscoverySource;
  readback?: SourceReadback;
  preset?: DiscoveryPreset;
  onSaved: (source: DiscoverySource) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(source?.name ?? '');
  const [baseURL, setBaseURL] = useState(source?.base_url ?? preset?.base_url ?? '');
  const [format, setFormat] = useState(
    source?.list_format ?? preset?.list_format ?? DISCOVERY_FORMATS[0],
  );
  const [credential, setCredential] = useState<Credential | null>(null);
  const [expectedRevision, setExpectedRevision] = useState(source?.revision ?? '');
  const create = useConnectionOperation(accountId, (result) => {
    if (result.kind === 'discovery_source') onSaved(result.source);
  });
  const edit = useMetadataOperation(
    accountId,
    '/api/discovery-sources/' + resourcePath(source?.id ?? ''),
    'PATCH',
    (signal) => connectionAPI.source(source!.id, signal),
    () => {
      if (source) onSaved(source);
    },
    (saved) => {
      setExpectedRevision(saved.revision);
      setName(saved.name);
      setBaseURL(saved.base_url);
      setFormat(saved.list_format);
    },
    source && {
      key: [...connectionKeys.root(accountId), 'source', source.id],
      id: source.id,
      decode: normalizeDiscoverySource,
    },
  );
  const operation = source ? edit : create;
  const locked =
    operation.isPending ||
    operation.outcome === 'unknown' ||
    operation.outcome === 'refresh-failed';
  const newer = source && BigInt(source.revision) > BigInt(expectedRevision);
  const needsReview = source && (newer || edit.outcome === 'conflict');
  const readyToReview = newer && !locked && !readback?.isFetching && !readback?.error;
  const cannotSave =
    locked ||
    Boolean(needsReview) ||
    Boolean(readback?.error) ||
    !baseURL.trim() ||
    (!credential && !source && !fixedCredentialId);
  return (
    <form
      className="nb-form model-list-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (cannotSave) return;
        const input = {
          base_url: baseURL.trim(),
          list_format: format,
        };
        const credentialId = fixedCredentialId ?? credential?.id;
        if (source)
          void edit
            .mutateAsync({
              ...input,
              ...(!pairSettings ? { name: name.trim() } : {}),
              ...(credentialId ? { credential_id: credentialId } : {}),
              expected_revision: expectedRevision,
            })
            .catch(() => undefined);
        else if (credentialId)
          void create
            .run({
              kind: 'discovery_source',
              connectionId,
              input: { ...input, name: name.trim(), enabled: true, credential_id: credentialId },
            })
            .catch(() => undefined);
      }}
    >
      <Fields>
        {!pairSettings ? (
          <Field label={t('common.connections.name')} optional={t('common.connections.optional')}>
            {(props) => (
              <input
                {...props}
                value={name}
                maxLength={128}
                disabled={locked}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
        ) : null}
        <Field
          label={t('common.connections.discoveryBaseURL')}
          size="long"
          help={t('common.connections.independentDiscovery')}
        >
          {(props) => (
            <input
              {...props}
              type="url"
              required
              value={baseURL}
              disabled={locked}
              onChange={(event) => setBaseURL(event.target.value)}
            />
          )}
        </Field>
        <DiscoveryFormatField value={format} disabled={locked} onChange={setFormat} />
      </Fields>
      {!pairSettings && credential ? (
        <Note>
          <p>
            {credentialLabel(credential)} ·{' '}
            {t('common.connections.versionNumber', { version: credential.credential_version })}
          </p>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={locked}
            onClick={() => setCredential(null)}
          >
            {t('common.connections.changeCredential')}
          </button>
        </Note>
      ) : !pairSettings && source ? (
        <Note>
          <p>{t('common.connections.versionNumber', { version: source.credential_version })}</p>
          <p>{t('common.connections.keepCredential')}</p>
        </Note>
      ) : null}
      {!pairSettings && !credential ? (
        <CredentialPicker
          accountId={accountId}
          connectionId={connectionId}
          onPick={setCredential}
        />
      ) : null}
      {edit.outcome !== 'conflict' ? (
        <ConnectionOperationNotice operation={operation} showSaved={!needsReview} />
      ) : null}
      {readback?.error ? (
        <CoreErrorPanel error={readback.error} onRetry={() => void readback.refetch()} />
      ) : null}
      {source && needsReview ? (
        <Note
          tone="warn"
          action={
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={!readyToReview}
              onClick={() => {
                if (!readyToReview) return;
                setExpectedRevision(source.revision);
                edit.reset();
              }}
            >
              {actionLabel(t('common.connections.useCurrentRevision'))}
            </button>
          }
        >
          <p>{t('common.connections.conflictDraft')}</p>
          {readyToReview ? (
            <div className="nb-stack nb-stack--sm nb-wrap-anywhere">
              <strong>
                {t('common.connections.savedListSettings', { revision: source.revision })}
              </strong>
              {!pairSettings && source.name ? <bdi>{source.name}</bdi> : null}
              <bdi className="nb-mono">{source.base_url}</bdi>
              <span>{t(`common.connections.discoveryFormats.${source.list_format}`)}</span>
              <span>
                {t('common.connections.listCredentialVersion', {
                  version: source.credential_version,
                })}
              </span>
            </div>
          ) : null}
          {!newer && edit.error && readback && !readback.isFetching && !readback.error ? (
            <CoreErrorPanel error={edit.error} onRetry={() => void readback.refetch()} />
          ) : null}
        </Note>
      ) : null}
      <FormActions>
        <button type="submit" className="nb-btn nb-btn--primary" disabled={cannotSave}>
          {actionLabel(
            t(pairSettings ? 'user.services.saveListSettings' : 'common.connections.saveSource'),
          )}
        </button>
      </FormActions>
    </form>
  );
}
