import { keyQueueDraft, keyLimitChanges } from '@shared/operations/keyQueue';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Fields, FormActions, Fold, Note, Segmented, Toggle } from '@shared/components/ui';
import type { DiscoveryPreset } from '@shared/connections';
import { supportsChatStoragePolicy } from '@shared/operations/connectorPolicy';
import { KeyLimitFields } from '@shared/components/KeyRoutingLimits';
import { validateEndpointSecret } from '../normalizers';
import { CoreErrorPanel } from '../components';
import type { Endpoint, EndpointKey } from '../types';
import { credentialLabel, CredentialPicker } from './CredentialPicker';
import { ConnectionOperationNotice } from './OperationNotice';
import { useConnectionOperation } from './useConnectionOperation';
import { ServiceModelSetup } from './ServiceModelSetup';
import type { Credential } from './types';

export function CredentialGrantForm({
  accountId,
  connectionId,
  endpoint,
  discoveryPreset,
  allowExisting = true,
  onSaved,
}: {
  accountId: string;
  connectionId: string;
  endpoint: Endpoint;
  discoveryPreset?: DiscoveryPreset;
  allowExisting?: boolean;
  onSaved?: (key: EndpointKey) => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'existing' | 'new'>('new');
  const effectiveMode = allowExisting ? mode : 'new';
  const [credential, setCredential] = useState<Credential | null>(null);
  const [secret, setSecret] = useState('');
  const [localError, setLocalError] = useState<Error>();
  const [note, setNote] = useState('');
  const [concurrency, setConcurrency] = useState('0');
  const [rpm, setRPM] = useState('0');
  const [queue, setQueue] = useState(() => keyQueueDraft());
  const limits = keyLimitChanges({ concurrency, rpm, queue });
  const [forceStoreFalse, setForceStoreFalse] = useState(false);
  const [saved, setSaved] = useState<EndpointKey | null>(null);
  const operation = useConnectionOperation(
    accountId,
    (result) => {
      if (result.kind !== 'key') return;
      setSaved(result.key);
      onSaved?.(result.key);
    },
    () => setSecret(''),
  );
  const locked =
    operation.isPending ||
    operation.outcome === 'unknown' ||
    operation.outcome === 'refresh-failed';
  if (saved && !onSaved)
    return (
      <div className="nb-stack">
        <Note tone="ok">{t('user.services.keyAdded')}</Note>
        <ServiceModelSetup accountId={accountId} entry={endpoint} entryKey={saved} autoRefresh />
      </div>
    );
  return (
    <div className="nb-stack">
      {allowExisting ? (
        <Segmented
          label={t('common.connections.credential')}
          value={effectiveMode}
          options={[
            { value: 'new', label: t('common.connections.newCredential') },
            { value: 'existing', label: t('common.connections.existingCredential') },
          ]}
          onChange={setMode}
          disabled={locked}
        />
      ) : null}
      {effectiveMode === 'existing' ? (
        credential ? (
          <Note>
            {credentialLabel(credential)}
            <button
              type="button"
              className="nb-btn nb-btn--ghost"
              disabled={locked}
              onClick={() => setCredential(null)}
            >
              {t('common.connections.changeCredential')}
            </button>
          </Note>
        ) : (
          <CredentialPicker
            accountId={accountId}
            connectionId={connectionId}
            onPick={setCredential}
          />
        )
      ) : null}
      {discoveryPreset ? (
        <dl className="nb-facts">
          <div>
            <dt>{t('common.connections.modelsURL')}</dt>
            <dd className="mono">{discoveryPreset.base_url}</dd>
          </div>
        </dl>
      ) : null}
      <form
        className="nb-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (locked || !limits) return;
          try {
            if (effectiveMode === 'new') validateEndpointSecret(secret);
          } catch (error) {
            setLocalError(error as Error);
            return;
          }
          setLocalError(undefined);
          void operation
            .run(
              {
                kind: 'key',
                endpointId: endpoint.id,
                input: {
                  ...(effectiveMode === 'existing' ? { credential_id: credential!.id } : {}),
                  native_services: endpoint.native_services,
                  note: note.trim(),
                  enabled: true,
                  ownership_confirmed: true,
                  force_store_false:
                    supportsChatStoragePolicy(endpoint.connector_type) && forceStoreFalse,
                  ...limits,
                },
              },
              effectiveMode === 'new' ? secret : undefined,
            )
            .catch(() => undefined);
        }}
      >
        <Fields>
          {effectiveMode === 'new' ? (
            <>
              <Field
                size="long"
                label={t('common.connections.secret')}
                help={t('common.connections.secretHelp')}
              >
                {(props) => (
                  <input
                    {...props}
                    type="password"
                    autoComplete="new-password"
                    required
                    value={secret}
                    disabled={locked}
                    onChange={(event) => setSecret(event.target.value)}
                  />
                )}
              </Field>
              <p className="nb-small nb-muted">{t('user.services.keyOwnership')}</p>
            </>
          ) : null}
          <Fold
            title={t('user.services.keySettings')}
            summary={limits ? undefined : t('common.keyLimits.invalid')}
          >
            <Field
              label={t('common.connections.credentialName')}
              optional={t('common.connections.optional')}
            >
              {(props) => (
                <input
                  {...props}
                  value={note}
                  disabled={locked}
                  onChange={(event) => setNote(event.target.value)}
                />
              )}
            </Field>
            <KeyLimitFields
              concurrency={concurrency}
              rpm={rpm}
              queue={queue}
              onQueue={setQueue}
              onConcurrency={setConcurrency}
              onRPM={setRPM}
              disabled={locked}
            />
            {supportsChatStoragePolicy(endpoint.connector_type) ? (
              <Toggle
                label={t('user.core.endpoints.storePolicy')}
                checked={forceStoreFalse}
                disabled={locked}
                onChange={setForceStoreFalse}
              />
            ) : null}
            {discoveryPreset ? (
              <p className="nb-small nb-muted">{t('user.services.listSettingsAfterSave')}</p>
            ) : null}
          </Fold>
        </Fields>
        {localError ? <CoreErrorPanel compact error={localError} /> : null}
        <ConnectionOperationNotice operation={operation} />
        <FormActions>
          <button
            type="submit"
            className="nb-btn nb-btn--primary"
            disabled={locked || !limits || (effectiveMode === 'new' ? !secret.trim() : !credential)}
          >
            {t('user.services.addKeyAndFetch')}
          </button>
        </FormActions>
      </form>
    </div>
  );
}
