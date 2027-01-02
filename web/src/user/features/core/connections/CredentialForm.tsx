import { useState } from 'react';
import { actionLabel } from '@shared/components/actionLabel';
import { useTranslation } from 'react-i18next';
import { Field, Fields, FormActions, Note, Toggle } from '@shared/components/ui';
import { CredentialEndpointPicker } from './CredentialEndpointPicker';
import type { NumberedPage } from '../pageTypes';
import type { Endpoint } from '../types';
import { ConnectionOperationNotice } from './OperationNotice';
import { useConnectionOperation } from './useConnectionOperation';
import type { Credential } from './types';

export function CredentialCreateForm({
  accountId,
  connectionId,
  entries,
  onSaved,
  replace,
}: {
  accountId: string;
  connectionId: string;
  entries?: NumberedPage<Endpoint>;
  onSaved: (value: Credential) => void;
  replace?: Credential;
}) {
  const { t } = useTranslation();
  const [secret, setSecret] = useState('');
  const [note, setNote] = useState('');
  const [owned, setOwned] = useState(false);
  const hasEndpoints = Boolean(!replace && entries?.data.length);
  const [attachEndpoints, setAttachEndpoints] = useState(true);
  const [selectedEndpointIds, setSelectedEndpointIds] = useState<string[]>(() =>
    entries?.pagination.total_pages === '1' ? entries.data.map((ep) => ep.id) : [],
  );
  const operation = useConnectionOperation(
    accountId,
    (result) => {
      if (
        result.kind === 'credential' ||
        result.kind === 'credential_version' ||
        result.kind === 'service_key'
      )
        onSaved(result.credential);
    },
    () => {
      setSecret('');
      setOwned(false);
    },
  );
  const locked = operation.isPending || operation.outcome === 'unknown';
  return (
    <form
      className="nb-form"
      onSubmit={(event) => {
        event.preventDefault();
        const intent = replace
          ? {
              kind: 'credential_version' as const,
              credentialId: replace.id,
              expectedRevision: replace.revision,
            }
          : hasEndpoints && attachEndpoints && selectedEndpointIds.length > 0
            ? {
                kind: 'service_key' as const,
                connectionId,
                input: {
                  note: note.trim(),
                  endpoint_ids: selectedEndpointIds,
                  enabled: true,
                  ownership_confirmed: true as const,
                },
              }
            : {
                kind: 'credential' as const,
                connectionId,
                input: { note: note.trim(), ownership_confirmed: true as const },
              };
        void operation.run(intent, secret).catch(() => undefined);
      }}
    >
      <Fields>
        {!replace ? (
          <Field
            label={t('common.connections.credentialName')}
            optional={t('common.connections.optional')}
          >
            {(props) => (
              <input
                {...props}
                value={note}
                maxLength={1024}
                disabled={locked}
                onChange={(event) => setNote(event.target.value)}
              />
            )}
          </Field>
        ) : (
          <Note>{t('common.connections.rotationEffect')}</Note>
        )}
        <Field
          label={replace ? t('common.connections.newSecret') : t('common.connections.secret')}
          help={t('common.connections.secretHelp')}
          size="long"
        >
          {(props) => (
            <input
              {...props}
              type="password"
              autoComplete="new-password"
              value={secret}
              required
              disabled={locked}
              onChange={(event) => setSecret(event.target.value)}
            />
          )}
        </Field>
        {hasEndpoints ? (
          <div className="nb-stack nb-stack--sm">
            <Toggle
              label={t('user.services.attachAllEndpoints')}
              checked={attachEndpoints}
              disabled={locked}
              onChange={setAttachEndpoints}
            />
            {attachEndpoints && entries ? (
              <CredentialEndpointPicker
                accountId={accountId}
                connectionId={connectionId}
                firstPage={entries}
                selected={selectedEndpointIds}
                onChange={setSelectedEndpointIds}
                disabled={locked}
              />
            ) : null}
          </div>
        ) : null}
        <Field label={t('common.connections.ownership')}>
          {(props) => (
            <input
              {...props}
              type="checkbox"
              checked={owned}
              disabled={locked}
              required
              onChange={(event) => setOwned(event.target.checked)}
            />
          )}
        </Field>
      </Fields>
      <ConnectionOperationNotice operation={operation} />
      <FormActions>
        <button
          type="submit"
          className="nb-btn nb-btn--primary"
          disabled={
            locked ||
            !secret ||
            !owned ||
            (hasEndpoints && attachEndpoints && selectedEndpointIds.length === 0)
          }
        >
          {actionLabel(
            replace ? t('common.connections.rotate') : t('common.connections.saveCredential'),
          )}
        </button>
      </FormActions>
    </form>
  );
}
