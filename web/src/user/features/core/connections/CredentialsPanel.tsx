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
  StatusBadge,
} from '@shared/components/ui';
import { createEndpointKey, deleteEndpointKey } from '../api';
import { CoreErrorPanel, CoreLoading } from '../components';
import { coreKeys, invalidateResourceDependents } from '../queries';
import { applyConfirmedGrantChange } from './credentialProjection';
import {
  useRetainedOperation,
  type OperationContext,
} from '@shared/operations/useRetainedOperation';
import { isOutcomeUnknown } from '../request';
import type { EndpointKey, EndpointKeyCreateInput } from '../types';
import { connectionAPI, normalizeCredential, resourcePath } from './api';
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
  const entries = useQuery({
    queryKey: [...connectionKeys.root(accountId), connectionId, 'new-key-entries', '', '1', 20],
    queryFn: ({ signal }) =>
      connectionAPI.entries(connectionId, { page: '1', pageSize: 20 }, '', signal),
    enabled: creating,
  });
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
      <ExpandablePanel
        open={creating}
        unmountOnClose
        title={t('common.connections.newCredential')}
        closeLabel={t('common.connections.close')}
        onClose={() => setCreating(false)}
      >
        {entries.data ? (
          <CredentialCreateForm
            accountId={accountId}
            connectionId={connectionId}
            entries={entries.data}
            onSaved={(value) => {
              setCreating(false);
              select(value.id);
            }}
          />
        ) : entries.error ? (
          <CoreErrorPanel compact error={entries.error} onRetry={() => void entries.refetch()} />
        ) : (
          <CoreLoading compact />
        )}
      </ExpandablePanel>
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
          onOpenEndpoints={() =>
            setParams((previous) => {
              const next = new URLSearchParams(previous);
              next.set('connection_view', 'entries');
              return next;
            })
          }
        />
      </Fold>
    </div>
  );
}

type MatrixAction =
  | { kind: 'attach'; endpointId: string; input: EndpointKeyCreateInput }
  | { kind: 'detach'; endpointId: string; keyId: string; revision: string }
  | { kind: 'purge'; credentialId: string; revision: string };

async function writeMatrixAction(action: MatrixAction, key: string, signal: AbortSignal) {
  const identity = { idempotencyKey: key, actionId: key };
  switch (action.kind) {
    case 'attach':
      return createEndpointKey(action.endpointId, action.input, identity, signal);
    case 'detach':
      await deleteEndpointKey(action.endpointId, action.keyId, action.revision, identity, signal);
      break;
    case 'purge':
      await connectionAPI.purgeCredential(action.credentialId, action.revision, key, signal);
      break;
  }
}

function ServiceKeyMatrixPanel({
  accountId,
  connectionId,
  onSelectCredential,
  onOpenEndpoints,
}: {
  accountId: string;
  connectionId: string;
  onSelectCredential: (id: string) => void;
  onOpenEndpoints: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [purgeTarget, setPurgeTarget] = useState<ServiceCredentialMatrixRow | null>(null);
  const matrix = useQuery({
    queryKey: [...connectionKeys.root(accountId), connectionId, 'key-matrix'],
    queryFn: ({ signal }) => connectionAPI.keyMatrix(connectionId, signal),
  });
  const write = async (action: MatrixAction, key: string, context: OperationContext) => {
    const saved = await writeMatrixAction(action, key, context.signal);
    context.commit(() => {
      if (action.kind !== 'attach')
        applyConfirmedGrantChange(queryClient, accountId, connectionId, action);
      else if (saved)
        applyConfirmedGrantChange(queryClient, accountId, connectionId, {
          kind: 'attach',
          grant: saved,
        });
    });
  };
  const operation = useRetainedOperation<MatrixAction, void>(
    write,
    async (action, error, context) => {
      const replay = isOutcomeUnknown(error) && context.operationKey;
      if (replay) await write(action, replay, context);
      context.assertCurrent();
      void invalidateResourceDependents(queryClient, accountId, {
        ...(action.kind === 'purge' ? {} : { endpointId: action.endpointId }),
        modelIds: 'all',
        charity: true,
      });
      if (replay) return { operationConfirmed: true };
    },
    coreKeys.all,
  );
  const busy = operation.isPending || operation.outcome === 'unknown';
  const detach = (grant: EndpointKey) =>
    operation.mutate({
      kind: 'detach',
      endpointId: grant.endpoint_id,
      keyId: grant.id,
      revision: grant.revision,
    });
  if (matrix.isPending) return <CoreLoading compact />;
  if (!matrix.data || (matrix.error && !isOutcomeUnknown(matrix.error)))
    return <CoreErrorPanel compact error={matrix.error} onRetry={() => void matrix.refetch()} />;
  const readError = matrix.error && (
    <CoreErrorPanel compact error={matrix.error} onRetry={() => void matrix.refetch()} />
  );
  if (matrix.data.paged)
    return (
      <div className="nb-stack nb-stack--sm">
        {readError}
        <ConnectionOperationNotice operation={operation} showSaved={false} />
        <Note>{t('user.services.pagedGrantsHelp')}</Note>
        <button type="button" className="nb-btn nb-btn--secondary" onClick={onOpenEndpoints}>
          {t('user.services.manageEndpointGrants')}
        </button>
      </div>
    );
  const endpoints = matrix.data.endpoints;
  return (
    <div className="nb-stack">
      {readError}
      <ConnectionOperationNotice operation={operation} showSaved={false} />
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
              render: (row) => {
                if (endpoints.length === 0)
                  return (
                    <span className="nb-muted">{t('user.services.noAuthorizedEndpoints')}</span>
                  );
                const grantsByEndpoint = new Map<string, EndpointKey[]>();
                for (const grant of row.grants) {
                  const existing = grantsByEndpoint.get(grant.endpoint_id);
                  if (existing) existing.push(grant);
                  else grantsByEndpoint.set(grant.endpoint_id, [grant]);
                }
                return (
                  <div className="nb-stack nb-stack--xs">
                    {endpoints.map((ep) => {
                      const label = ep.note || ep.base_url;
                      const grants = grantsByEndpoint.get(ep.id);
                      if (grants)
                        return grants.map((grant) => (
                          <ChoiceRow
                            key={grant.id}
                            label={grants.length > 1 ? `${label} · #${grant.id}` : label}
                            description={grants.length > 1 ? grant.note : undefined}
                            checked
                            disabled={busy}
                            onChange={() => detach(grant)}
                          />
                        ));
                      return (
                        <ChoiceRow
                          key={ep.id}
                          label={label}
                          checked={false}
                          disabled={busy}
                          onChange={() =>
                            operation.mutate({
                              kind: 'attach',
                              endpointId: ep.id,
                              input: {
                                credential_id: row.id,
                                native_services: ep.native_services,
                                note: row.note,
                                enabled: true,
                                ownership_confirmed: true,
                                force_store_false: false,
                                max_concurrency: 0,
                                max_rpm: 0,
                              },
                            })
                          }
                        />
                      );
                    })}
                  </div>
                );
              },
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
                    disabled={busy}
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
                disabled={busy}
                onClick={() => detach(orphan)}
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
        onCancel={() => setPurgeTarget(null)}
        onConfirm={() => {
          if (!purgeTarget || busy) return;
          operation.mutate({
            kind: 'purge',
            credentialId: purgeTarget.id,
            revision: purgeTarget.revision,
          });
          setPurgeTarget(null);
        }}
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
  const client = useQueryClient();
  const path = '/api/credentials/' + resourcePath(credential.id);
  const read = (signal: AbortSignal) => connectionAPI.credential(credential.id, signal);
  const patch = useMetadataOperation(
    accountId,
    path,
    'PATCH',
    read,
    () => setDanger(null),
    undefined,
    {
      key: [...connectionKeys.root(accountId), 'credential', credential.id],
      id: credential.id,
      decode: normalizeCredential,
    },
  );
  const remove = useMetadataOperation(accountId, path, 'DELETE', read, () =>
    (onDeleted ?? onBack)?.(),
  );
  const purge = useMetadataOperation(accountId, path + '/purge', 'POST', read, () => {
    applyConfirmedGrantChange(client, accountId, credential.connection_id, {
      kind: 'purge',
      credentialId: credential.id,
    });
    (onDeleted ?? onBack)?.();
  });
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
    undefined,
    {
      key: [...connectionKeys.root(accountId), 'credential', credential.id],
      id: credential.id,
      decode: normalizeCredential,
    },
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
