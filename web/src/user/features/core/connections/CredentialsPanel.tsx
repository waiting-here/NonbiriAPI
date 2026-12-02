import { useState } from 'react';
import { Link } from 'react-router';
import { useSearchState } from '@shared/operations/useSearchState';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ExpandablePanel } from '@shared/components/ui/ExpandablePanel';
import {
  ChoiceRow,
  DataTable,
  Field,
  FormActions,
  Fold,
  Note,
  Panel,
  PanelBody,
  PanelHead,
  Sheet,
  StatusBadge,
} from '@shared/components/ui';
import { createEndpointKey, deleteEndpointKey } from '../api';
import { CoreErrorPanel, CoreLoading } from '../components';
import { coreKeys, invalidateResourceDependents } from '../queries';
import { createOperationIdentity } from '../request';
import { connectionAPI, resourcePath } from './api';
import { ConnectionResourceList, connectionKeys } from './ResourceList';
import { CredentialCreateForm } from './CredentialForm';
import { credentialLabel } from './CredentialPicker';
import { CredentialImpactPanel } from './CredentialImpactPanel';
import { CredentialVersions } from './CredentialVersions';
import { ConnectionOperationNotice } from './OperationNotice';
import { useMetadataOperation } from './useMetadataOperation';
import type { Credential, ServiceCredentialMatrixRow } from './types';

export function CredentialsPanel({
  accountId,
  connectionId,
}: {
  accountId: string;
  connectionId: string;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchState();
  const [creating, setCreating] = useState(false);
  const selected = params.get('credential_id');
  const select = (value: string | null) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set('connection_view', 'credentials');
      if (value) next.set('credential_id', value);
      else next.delete('credential_id');
      return next;
    });
  if (selected)
    return (
      <CredentialDetail
        key={selected}
        accountId={accountId}
        id={selected}
        onBack={() => select(null)}
      />
    );
  return (
    <div className="nb-stack">
      {creating ? (
        <ExpandablePanel
          open
          onClose={() => setCreating(false)}
          title={t('common.connections.newCredential')}
          closeLabel={t('common.connections.close')}
        >
          <CredentialCreateForm
            accountId={accountId}
            connectionId={connectionId}
            onSaved={(value) => {
              setCreating(false);
              select(value.id);
            }}
          />
        </ExpandablePanel>
      ) : null}
      <ConnectionResourceList
        accountId={accountId}
        scope={connectionId}
        listType="connection-credentials"
        title={t('common.connections.credentials')}
        searchPlaceholder={t('common.connections.credentialSearch')}
        load={(window, q, signal) => connectionAPI.credentials(connectionId, window, q, signal)}
        rowKey={(row) => row.id}
        actions={
          <button
            type="button"
            className="nb-btn nb-btn--primary"
            onClick={() => setCreating(true)}
          >
            {t('common.connections.newCredential')}
          </button>
        }
        columns={[
          {
            key: 'name',
            header: t('common.connections.credentialName'),
            cell: 'title',
            render: (row) => (
              <div className="nb-stack nb-stack--sm">
                <strong>{credentialLabel(row)}</strong>
                <small className="nb-mono">
                  {row.display_head}••••{row.display_tail}
                </small>
              </div>
            ),
          },
          {
            key: 'enabled',
            header: t('common.connections.status'),
            cell: 'status',
            render: (row) =>
              row.enabled ? t('common.connections.enabled') : t('common.connections.disabled'),
          },
          {
            key: 'manage',
            header: t('common.connections.actions'),
            cell: 'action',
            render: (row) => (
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                onClick={() => select(row.id)}
              >
                {t('common.connections.manage')}
              </button>
            ),
          },
        ]}
      />
      <Fold
        lazy
        title={t('user.services.keyEndpointMatrix')}
        summary={t('user.services.keyEndpointMatrixHelp')}
      >
        <ServiceKeyMatrixPanel
          accountId={accountId}
          connectionId={connectionId}
          onSelectCredential={(id) => select(id)}
        />
      </Fold>
    </div>
  );
}

function ServiceKeyMatrixPanel({
  accountId,
  connectionId,
  onSelectCredential,
}: {
  accountId: string;
  connectionId: string;
  onSelectCredential: (id: string) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [purgeTarget, setPurgeTarget] = useState<ServiceCredentialMatrixRow | null>(null);
  const matrix = useQuery({
    queryKey: [...connectionKeys.root(accountId), connectionId, 'key-matrix'],
    queryFn: ({ signal }) => connectionAPI.keyMatrix(connectionId, signal),
  });
  const refreshAll = async (endpointId?: string) => {
    await invalidateResourceDependents(queryClient, accountId, {
      ...(endpointId ? { endpointId } : {}),
      queryKeys: [connectionKeys.root(accountId), coreKeys.endpointsRoot(accountId)],
      modelIds: 'all',
      charity: true,
    });
    await matrix.refetch();
  };
  const toggleEndpointGrant = async (
    cred: ServiceCredentialMatrixRow,
    endpointId: string,
    checked: boolean,
  ) => {
    const endpoint = matrix.data?.endpoints.find((ep) => ep.id === endpointId);
    if (!endpoint || busyKey) return;
    const existing = cred.grants.find((grant) => grant.endpoint_id === endpointId);
    const lockId = `${cred.id}:${endpointId}`;
    setBusyKey(lockId);
    setActionError(null);
    try {
      const identity = createOperationIdentity();
      if (checked && !existing) {
        await createEndpointKey(endpoint.id, {
          credential_id: cred.id,
          native_services: endpoint.native_services,
          note: cred.note,
          enabled: true,
          ownership_confirmed: true,
          force_store_false: false,
          max_concurrency: 0,
          max_rpm: 0,
        }, identity);
      } else if (!checked && existing) {
        await deleteEndpointKey(endpoint.id, existing.id, existing.revision, identity);
      }
      await refreshAll(endpoint.id);
    } catch (caught) {
      setActionError(caught);
    } finally {
      setBusyKey(null);
    }
  };
  const confirmPurge = async () => {
    if (!purgeTarget || busyKey) return;
    setBusyKey(`purge:${purgeTarget.id}`);
    setActionError(null);
    try {
      const opKey = createOperationIdentity().idempotencyKey;
      await connectionAPI.purgeCredential(purgeTarget.id, purgeTarget.revision, opKey);
      setPurgeTarget(null);
      await refreshAll();
    } catch (caught) {
      setActionError(caught);
    } finally {
      setBusyKey(null);
    }
  };
  const cleanOrphan = async (endpointId: string, keyId: string, revision: string) => {
    if (busyKey) return;
    setBusyKey(`orphan:${keyId}`);
    setActionError(null);
    try {
      await deleteEndpointKey(endpointId, keyId, revision, createOperationIdentity());
      await refreshAll(endpointId);
    } catch (caught) {
      setActionError(caught);
    } finally {
      setBusyKey(null);
    }
  };
  if (matrix.isPending) return <CoreLoading compact />;
  if (matrix.error || !matrix.data)
    return <CoreErrorPanel compact error={matrix.error} onRetry={() => void matrix.refetch()} />;
  const endpoints = matrix.data.endpoints;
  return (
    <div className="nb-stack">
      <div className="nb-actions">
        <button
          type="button"
          className="nb-btn nb-btn--primary nb-btn--sm"
          onClick={() => setAdding(true)}
        >
          {t('common.connections.newCredential')}
        </button>
      </div>
      <Sheet
        open={adding}
        size="md"
        title={t('common.connections.newCredential')}
        closeLabel={t('common.connections.close')}
        onClose={() => setAdding(false)}
      >
        {adding ? (
          <CredentialCreateForm
            accountId={accountId}
            connectionId={connectionId}
            endpoints={endpoints}
            onSaved={() => {
              setAdding(false);
              void refreshAll();
            }}
          />
        ) : null}
      </Sheet>
      {actionError ? <CoreErrorPanel compact error={actionError} /> : null}
      {matrix.data.credentials.length === 0 ? (
        <Note>{t('common.connections.emptyBody')}</Note>
      ) : (
        <DataTable<ServiceCredentialMatrixRow>
          caption={t('user.services.keyEndpointMatrix')}
          columns={[
            {
              key: 'name',
              header: t('common.connections.credentialName'),
              cell: 'title',
              render: (row) => (
                <div className="nb-stack nb-stack--xs">
                  <strong>{credentialLabel(row)}</strong>
                  <small className="nb-mono">
                    {row.display_head}••••{row.display_tail}
                  </small>
                </div>
              ),
            },
            {
              key: 'status',
              header: t('common.connections.status'),
              cell: 'status',
              render: (row) => (
                <StatusBadge tone={row.enabled ? 'ok' : 'warn'}>
                  {row.enabled ? t('common.connections.enabled') : t('common.connections.disabled')}
                </StatusBadge>
              ),
            },
            {
              key: 'endpoints',
              header: t('user.services.authorizedEndpoints'),
              cell: 'meta',
              render: (row) =>
                endpoints.length === 0 ? (
                  <span className="nb-muted">{t('user.services.noAuthorizedEndpoints')}</span>
                ) : (
                  <div className="nb-stack nb-stack--xs">
                    {endpoints.map((ep) => {
                      const attached = row.grants.some((grant) => grant.endpoint_id === ep.id);
                      return (
                        <ChoiceRow
                          key={ep.id}
                          label={ep.note || ep.base_url}
                          checked={attached}
                          disabled={Boolean(busyKey)}
                          onChange={(checked) => void toggleEndpointGrant(row, ep.id, checked)}
                        />
                      );
                    })}
                  </div>
                ),
            },
            {
              key: 'actions',
              header: t('common.connections.actions'),
              cell: 'action',
              render: (row) => (
                <div className="nb-inline">
                  <button
                    type="button"
                    className="nb-btn nb-btn--secondary nb-btn--sm"
                    onClick={() => onSelectCredential(row.id)}
                  >
                    {t('common.connections.manage')}
                  </button>
                  {row.enabled && row.grants[0] ? (
                    <Link
                      className="nb-btn nb-btn--secondary nb-btn--sm"
                      to={`/charity?tab=donate&preselect_endpoint_id=${encodeURIComponent(row.grants[0].endpoint_id)}&preselect_key_id=${encodeURIComponent(row.grants[0].id)}`}
                    >
                      {t('user.services.donateThisKey')}
                    </Link>
                  ) : null}
                  <button
                    type="button"
                    className="nb-btn nb-btn--danger-outline nb-btn--sm"
                    disabled={Boolean(busyKey)}
                    onClick={() => setPurgeTarget(row)}
                  >
                    {t('user.services.purgeKey')}
                  </button>
                </div>
              ),
            },
          ]}
          rows={matrix.data.credentials}
          rowKey={(row) => row.id}
        />
      )}
      {matrix.data.orphaned_endpoint_keys.length > 0 ? (
        <div className="nb-stack nb-stack--xs">
          {matrix.data.orphaned_endpoint_keys.map((orphan) => (
            <div key={orphan.id} className="nb-inline">
              <span className="nb-mono nb-small">
                {orphan.note || `${orphan.display_head}…${orphan.display_tail}`}
              </span>
              <StatusBadge tone="warn">{t('common.connections.credentialUnavailable')}</StatusBadge>
              <button
                type="button"
                className="nb-btn nb-btn--danger-outline nb-btn--sm"
                disabled={Boolean(busyKey)}
                onClick={() => void cleanOrphan(orphan.endpoint_id, orphan.id, orphan.revision)}
              >
                {t('user.services.cleanUnavailableKey')}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <ConfirmDialog
        open={purgeTarget !== null}
        title={t('user.services.purgeKeyTitle')}
        description={t('user.services.purgeKeyBody')}
        confirmLabel={t('user.services.purgeKey')}
        danger
        busy={busyKey?.startsWith('purge:') ?? false}
        onCancel={() => {
          if (!busyKey) setPurgeTarget(null);
        }}
        onConfirm={() => void confirmPurge()}
      />
    </div>
  );
}
export function CredentialDetail({
  accountId,
  id,
  onBack,
  onDeleted,
}: {
  accountId: string;
  id: string;
  onBack?: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const back = onBack && (
    <button type="button" className="nb-btn nb-btn--secondary" onClick={onBack}>
      {t('common.connections.backToCredentials')}
    </button>
  );
  const query = useQuery({
    queryKey: [...connectionKeys.root(accountId), 'credential', id],
    queryFn: ({ signal }) => connectionAPI.credential(id, signal),
  });
  if (query.isPending)
    return (
      <div className="nb-stack">
        {back}
        <CoreLoading />
      </div>
    );
  if (query.error || !query.data)
    return (
      <div className="nb-stack">
        {back}
        <CoreErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  return (
    <CredentialDetails
      key={id}
      accountId={accountId}
      credential={query.data}
      onBack={onBack}
      onDeleted={onDeleted}
    />
  );
}

function CredentialDetails({
  accountId,
  credential,
  onBack,
  onDeleted,
}: {
  accountId: string;
  credential: Credential;
  onBack?: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const [rotating, setRotating] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [readyRevision, setReadyRevision] = useState('');
  const [danger, setDanger] = useState<{
    kind: 'disable' | 'delete' | 'purge';
    revision: string;
  } | null>(null);
  const path = '/api/credentials/' + resourcePath(credential.id);
  const read = (signal: AbortSignal) => connectionAPI.credential(credential.id, signal);
  const patch = useMetadataOperation(accountId, path, 'PATCH', read, () => setDanger(null));
  const remove = useMetadataOperation(accountId, path, 'DELETE', read, () =>
    (onDeleted ?? onBack)?.(),
  );
  const purge = useMetadataOperation(accountId, path + '/purge', 'POST', read, () =>
    (onDeleted ?? onBack)?.(),
  );
  const action = danger?.kind === 'purge' ? purge : danger?.kind === 'delete' ? remove : patch;
  return (
    <div className="nb-stack">
      {onBack && (
        <button type="button" className="nb-btn nb-btn--ghost" onClick={onBack}>
          {t('common.connections.backToCredentials')}
        </button>
      )}
      <Panel>
        <PanelHead
          title={credentialLabel(credential)}
          actions={
            <>
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                onClick={() => setEditing((value) => !value)}
              >
                {t('common.connections.editName')}
              </button>
              <button
                type="button"
                className="nb-btn nb-btn--primary"
                onClick={() => setRotating((value) => (value ? null : credential.revision))}
              >
                {t('common.connections.rotate')}
              </button>
            </>
          }
        />
        <PanelBody>
          <p className="nb-mono">
            {credential.display_head}••••{credential.display_tail}
          </p>
          <p>
            {credential.enabled
              ? t('common.connections.enabled')
              : t('common.connections.disabled')}
          </p>
          <div className="nb-actions">
            <button
              type="button"
              className={
                'nb-btn ' + (credential.enabled ? 'nb-btn--danger-outline' : 'nb-btn--secondary')
              }
              disabled={patch.isPending}
              onClick={() => {
                if (credential.enabled) {
                  patch.reset();
                  setDanger({ kind: 'disable', revision: credential.revision });
                } else
                  void patch
                    .mutateAsync({ enabled: true, expected_revision: credential.revision })
                    .catch(() => undefined);
              }}
            >
              {credential.enabled
                ? t('common.connections.disableCredential')
                : t('common.connections.enable')}
            </button>
            <button
              type="button"
              className="nb-btn nb-btn--danger-outline"
              onClick={() => {
                remove.reset();
                setDanger({ kind: 'delete', revision: credential.revision });
              }}
            >
              {t('common.connections.deleteCredential')}
            </button>
            <button
              type="button"
              className="nb-btn nb-btn--danger-outline"
              onClick={() => {
                purge.reset();
                setDanger({ kind: 'purge', revision: credential.revision });
              }}
            >
              {t('user.services.purgeKey')}
            </button>
          </div>
          <ConnectionOperationNotice operation={patch} />
        </PanelBody>
      </Panel>
      {editing ? (
        <ExpandablePanel
          open
          onClose={() => setEditing(false)}
          title={t('common.connections.editName')}
          closeLabel={t('common.connections.close')}
        >
          <CredentialNoteForm
            accountId={accountId}
            credential={credential}
            onSaved={() => setEditing(false)}
          />
        </ExpandablePanel>
      ) : null}
      {!rotating && (
        <CredentialImpactPanel
          accountId={accountId}
          credentialId={credential.id}
          revision={credential.revision}
          onReady={setReadyRevision}
        />
      )}
      {rotating ? (
        <ExpandablePanel
          open
          onClose={() => setRotating(null)}
          title={t('common.connections.rotate')}
          closeLabel={t('common.connections.close')}
        >
          <CredentialImpactPanel
            accountId={accountId}
            credentialId={credential.id}
            revision={credential.revision}
            onReady={setReadyRevision}
          />
          {rotating !== credential.revision ? (
            <div role="status" className="nb-stack nb-stack--sm">
              <p>{t('user.services.rotationRevisionChanged')}</p>
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={readyRevision !== credential.revision}
                onClick={() => setRotating(credential.revision)}
              >
                {t('common.connections.useCurrentRevision')}
              </button>
            </div>
          ) : null}
          {rotating === credential.revision && readyRevision === credential.revision ? (
            <CredentialCreateForm
              accountId={accountId}
              connectionId={credential.connection_id ?? ''}
              replace={credential}
              onSaved={() => setRotating(null)}
            />
          ) : null}
        </ExpandablePanel>
      ) : null}
      <Fold lazy title={t('common.connections.versionHistory')}>
        <CredentialVersions accountId={accountId} credentialId={credential.id} />
      </Fold>
      <ConfirmDialog
        open={danger !== null}
        title={
          danger?.kind === 'purge'
            ? t('user.services.purgeKeyTitle')
            : danger?.kind === 'delete'
              ? t('common.connections.deleteCredential')
              : t('common.connections.disableCredential')
        }
        description={
          danger?.kind === 'purge'
            ? t('user.services.purgeKeyBody')
            : t('common.connections.allCredentialUsesEffect')
        }
        confirmLabel={
          danger?.kind === 'purge'
            ? t('user.services.purgeKey')
            : danger?.kind === 'delete'
              ? t('common.connections.delete')
              : t('common.connections.disable')
        }
        danger
        busy={action.isPending}
        confirmDisabled={action.outcome === 'unknown' || action.outcome === 'conflict'}
        onCancel={() => setDanger(null)}
        onConfirm={() => {
          if (danger)
            void action
              .mutateAsync({
                expected_revision: danger.revision,
                ...(danger.kind === 'disable' ? { enabled: false } : {}),
              })
              .catch(() => undefined);
        }}
      >
        <ConnectionOperationNotice operation={action} />
      </ConfirmDialog>
    </div>
  );
}
function CredentialNoteForm({
  accountId,
  credential,
  onSaved,
}: {
  accountId: string;
  credential: Credential;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [note, setNote] = useState(credential.note);
  const [expected, setExpected] = useState(credential.revision);
  const operation = useMetadataOperation(
    accountId,
    '/api/credentials/' + resourcePath(credential.id),
    'PATCH',
    (signal) => connectionAPI.credential(credential.id, signal),
    onSaved,
  );
  const locked = operation.isPending || operation.outcome === 'unknown';
  return (
    <form
      className="nb-form"
      onSubmit={(event) => {
        event.preventDefault();
        void operation
          .mutateAsync({ note: note.trim(), expected_revision: expected })
          .catch(() => undefined);
      }}
    >
      <Field label={t('common.connections.credentialName')}>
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
      <ConnectionOperationNotice operation={operation} />
      {operation.outcome === 'conflict' ? (
        <Note tone="warn">
          <p>{t('common.connections.conflictDraft')}</p>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            onClick={() => {
              setExpected(credential.revision);
              operation.reset();
            }}
          >
            {t('common.connections.useCurrentRevision')}
          </button>
        </Note>
      ) : null}
      <FormActions>
        <button type="submit" className="nb-btn nb-btn--primary" disabled={locked}>
          {t('common.connections.save')}
        </button>
      </FormActions>
    </form>
  );
}
