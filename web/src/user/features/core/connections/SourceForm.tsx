import { connectionKeys } from './ResourceList';
import { useState } from 'react';
import { actionLabel } from '@shared/components/actionLabel';
import { useTranslation } from 'react-i18next';
import { DISCOVERY_FORMATS, discoveryAddressHelp, type DiscoveryPreset } from '@shared/connections';
import { Field, Fields, FormActions, Note } from '@shared/components/ui';
import { credentialLabel, CredentialPicker } from './CredentialPicker';
import { DiscoveryFormatField } from '@shared/components/DiscoveryFormatField';
import { DraftReview } from './DraftReview';
import { draftReview, type DraftReadback } from './draftState';
import { connectionAPI, normalizeDiscoverySource, resourcePath } from './api';
import { useConnectionOperation } from './useConnectionOperation';
import { useMetadataOperation } from './useMetadataOperation';
import type { Credential, DiscoverySource } from './types';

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
  readback?: DraftReadback;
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
  const [baseline, setBaseline] = useState(source);
  const expectedRevision = baseline?.revision ?? '';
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
      setBaseline(saved);
      setName(saved.name);
      setBaseURL(saved.base_url);
      setFormat(saved.list_format);
    },
    source && {
      key: [...connectionKeys.root(accountId), 'source', source.id],
      id: source.id,
      decode: normalizeDiscoverySource,
      refetchConflict: readback?.refetch,
    },
  );
  const operation = source ? edit : create;
  const review = draftReview(operation, source?.revision, expectedRevision, readback);
  const { locked } = review;
  const cannotSave =
    review.blocked || !baseURL.trim() || (!credential && !source && !fixedCredentialId);
  return (
    <form
      className="nb-form connection-draft-form"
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
          help={t(discoveryAddressHelp(baseURL, format))}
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
      <DraftReview
        state={review}
        onReview={() => {
          if (!source) return;
          if (name === baseline?.name) setName(source.name);
          if (baseURL === baseline?.base_url) setBaseURL(source.base_url);
          if (format === baseline?.list_format) setFormat(source.list_format);
          setBaseline(source);
        }}
      >
        {source ? (
          <>
            {!pairSettings && source.name ? <bdi>{source.name}</bdi> : null}
            <bdi className="nb-mono">{source.base_url}</bdi>
            <span>{t(`common.connections.discoveryFormats.${source.list_format}`)}</span>
            <span>
              {t('common.connections.listCredentialVersion', {
                version: source.credential_version,
              })}
            </span>
          </>
        ) : null}
      </DraftReview>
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
