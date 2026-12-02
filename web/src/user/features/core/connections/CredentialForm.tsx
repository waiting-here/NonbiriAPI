import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChoiceRow, Field, Fields, FormActions, Note, Toggle } from '@shared/components/ui';
import type { Endpoint } from '../types';
import { ConnectionOperationNotice } from './OperationNotice';
import { useConnectionOperation } from './useConnectionOperation';
import type { Credential } from './types';

export function CredentialCreateForm({
  accountId,
  connectionId,
  endpoints,
  onSaved,
  replace,
}: {
  accountId: string;
  connectionId: string;
  endpoints?: Endpoint[];
  onSaved: (value: Credential) => void;
  replace?: Credential;
}) {
  const { t } = useTranslation();
  const [secret, setSecret] = useState('');
  const [note, setNote] = useState('');
  const [owned, setOwned] = useState(false);
  const hasEndpoints = Boolean(!replace && endpoints && endpoints.length > 0);
  const [attachEndpoints, setAttachEndpoints] = useState(true);
  const [selectedEndpointIds, setSelectedEndpointIds] = useState<string[]>(() =>
    endpoints?.map((ep) => ep.id) ?? [],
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
            {attachEndpoints && endpoints && endpoints.length > 1 ? (
              <div className="nb-stack nb-stack--xs">
                {endpoints.map((ep) => (
                  <ChoiceRow
                    key={ep.id}
                    label={ep.note || ep.base_url}
                    description={ep.note ? ep.base_url : undefined}
                    checked={selectedEndpointIds.includes(ep.id)}
                    disabled={locked}
                    onChange={(checked) =>
                      setSelectedEndpointIds((current) =>
                        checked ? [...current, ep.id] : current.filter((id) => id !== ep.id),
                      )
                    }
                  />
                ))}
              </div>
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
          disabled={locked || !secret || !owned}
        >
          {replace ? t('common.connections.rotate') : t('common.connections.saveCredential')}
        </button>
      </FormActions>
    </form>
  );
}
