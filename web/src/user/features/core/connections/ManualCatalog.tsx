import { useState } from 'react';
import { actionLabel } from '@shared/components/actionLabel';
import { useTranslation } from 'react-i18next';
import { Field, Fields, FormActions, Note } from '@shared/components/ui';
import { listEndpointsPage, listEndpointKeysPage } from '../pageApi';
import type { Endpoint, EndpointKey } from '../types';
import { ConnectionResourceList } from './ResourceList';
import { useConnectionOperation } from './useConnectionOperation';
import { ConnectionOperationNotice } from './OperationNotice';

export function ManualCatalog({
  accountId,
  onPick,
  pickedKeys,
  disabled = false,
}: {
  accountId: string;
  disabled?: boolean;
  pickedKeys?: Readonly<Record<string, EndpointKey>>;
  onPick?: (entry: Endpoint, key: EndpointKey) => void;
}) {
  const { t } = useTranslation();
  const [entry, setEntry] = useState<Endpoint | null>(null);
  const [entryKey, setEntryKey] = useState<EndpointKey | null>(null);
  const [model, setModel] = useState('');
  const [provider, setProvider] = useState('');
  const operation = useConnectionOperation(accountId, () => {
    setModel('');
  });
  const locked = disabled || operation.isPending || operation.outcome === 'unknown';
  if (!entry)
    return (
      <ConnectionResourceList
        embedded
        accountId={accountId}
        scope="manual"
        listType="manual-entries"
        title={t('common.connections.chooseEntry')}
        searchLabel={t('common.connections.allEntrySearch')}
        load={(window, q, signal) => listEndpointsPage(window, signal, { q })}
        rowKey={(row) => row.id}
        columns={[
          {
            key: 'name',
            header: t('common.connections.entry'),
            cell: 'title',
            render: (row) => (
              <>
                <strong>{row.connection_name || row.note || row.base_url}</strong>
                {row.connection_name && row.note && row.connection_name !== row.note ? (
                  <span className="nb-sub">{row.note}</span>
                ) : null}
                {row.connection_name || row.note ? (
                  <span className="nb-sub core-mono">{row.base_url}</span>
                ) : null}
              </>
            ),
          },
          {
            key: 'select',
            header: t('common.connections.actions'),
            cell: 'action',
            render: (row) => (
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={locked}
                onClick={() => setEntry(row)}
              >
                {t('common.connections.select')}
              </button>
            ),
          },
        ]}
      />
    );
  return (
    <div className="nb-stack">
      <button
        type="button"
        className="nb-btn nb-btn--secondary"
        disabled={locked}
        onClick={() => {
          setEntry(null);
          setEntryKey(null);
        }}
      >
        {actionLabel(t('common.connections.changeEntry'))}
      </button>
      {!entryKey ? (
        <ConnectionResourceList
          embedded
          accountId={accountId}
          scope={entry.id}
          listType="manual-keys"
          title={t('common.connections.chooseCredential')}
          searchLabel={t('common.connections.keySearch')}
          load={(window, q, signal) => listEndpointKeysPage(entry.id, window, signal, q)}
          rowKey={(row) => row.id}
          columns={[
            {
              key: 'name',
              header: t('common.connections.credential'),
              cell: 'title',
              render: (row) => (
                <>
                  {row.credential_note || row.note ? (
                    <strong>{row.credential_note || row.note}</strong>
                  ) : null}
                  <bdi className="nb-sub core-mono">
                    {pickedKeys ? '#' + row.id + ' · ' : ''}
                    {row.display_head}…{row.display_tail}
                  </bdi>
                  {row.credential_available === false || !row.enabled ? (
                    <span className="nb-sub">
                      {row.credential_available === false
                        ? t('common.connections.credentialUnavailable')
                        : t('common.connections.disabled')}
                    </span>
                  ) : null}
                </>
              ),
            },
            {
              key: 'select',
              header: t('common.connections.actions'),
              cell: 'action',
              render: (row) => {
                const picked = pickedKeys?.[row.id];
                const current =
                  picked &&
                  picked.endpoint_id === row.endpoint_id &&
                  picked.revision === row.revision &&
                  picked.credential_id === row.credential_id &&
                  picked.credential_version === row.credential_version &&
                  picked.grant_revision === row.grant_revision;
                return (
                  <button
                    type="button"
                    className="nb-btn nb-btn--secondary"
                    disabled={
                      locked || current || row.credential_available === false || !row.enabled
                    }
                    onClick={() => {
                      if (onPick) onPick(entry, row);
                      else setEntryKey(row);
                    }}
                  >
                    {current ? t('common.connections.keySelected') : t('common.connections.select')}
                  </button>
                );
              },
            },
          ]}
        />
      ) : (
        <form
          className="nb-form"
          onSubmit={(event) => {
            event.preventDefault();
            void operation
              .run({
                kind: 'manual',
                endpointId: entry.id,
                keyId: entryKey.id,
                entries: [{ upstream_model_id: model.trim(), provider: provider.trim() }],
              })
              .catch(() => undefined);
          }}
        >
          <Note>{t('common.connections.manualTargetNote')}</Note>
          <Fields>
            <Field label={t('common.connections.upstreamModel')}>
              {(props) => (
                <input
                  {...props}
                  value={model}
                  required
                  disabled={locked}
                  onChange={(event) => setModel(event.target.value)}
                />
              )}
            </Field>
            <Field
              label={t('common.connections.provider')}
              optional={t('common.connections.optional')}
            >
              {(props) => (
                <input
                  {...props}
                  value={provider}
                  disabled={locked}
                  onChange={(event) => setProvider(event.target.value)}
                />
              )}
            </Field>
          </Fields>
          <ConnectionOperationNotice operation={operation} />
          <FormActions>
            <button
              type="submit"
              className="nb-btn nb-btn--primary"
              disabled={locked || !model.trim()}
            >
              {t('common.connections.saveCatalogModel')}
            </button>
          </FormActions>
        </form>
      )}
    </div>
  );
}
