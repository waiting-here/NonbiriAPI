import { useState } from 'react';
import { actionLabel } from '@shared/components/actionLabel';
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
import { isConflict, isOutcomeUnknown } from '../request';
import { useRemovalReview } from '../useRemovalReview';
import type { EndpointKey, EndpointKeyCreateInput } from '../types';
import { connectionAPI, normalizeCredential, resourcePath } from './api';
import { ConnectionResourceList, connectionKeys } from './ResourceList';
import { CredentialCreateForm } from './CredentialForm';
import { credentialLabel } from './CredentialPicker';
import { CredentialImpactPanel } from './CredentialImpactPanel';
import { CredentialVersions } from './CredentialVersions';
import { ConnectionOperationNotice } from './OperationNotice';
import { DraftReview } from './DraftReview';
import { draftReview, type DraftReadback } from './draftState';
import { isTemporaryReadError } from '@shared/query/http';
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

type MatrixRemoval =
  | {
      kind: 'detach';
      grant: EndpointKey;
      credential?: ServiceCredentialMatrixRow;
      endpoint: string;
    }
  | { kind: 'purge'; credential: ServiceCredentialMatrixRow };

function KeySummary({
  value,
}: {
  value: Pick<Credential, 'note' | 'display_head' | 'display_tail'>;
}) {
  return (
    <strong>
      {value.note && (
        <>
          <bdi>{value.note}</bdi> ·{' '}
        </>
      )}
      <bdi>
        {value.display_head}••••{value.display_tail}
      </bdi>
    </strong>
  );
}

function sameEntries(before: EndpointKey[], after: EndpointKey[]) {
  if (before.length !== after.length) return false;
  const current = new Map(after.map((item) => [item.id, item.revision]));
  return before.every((item) => current.get(item.id) === item.revision);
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
  const [removal, setRemoval] = useState<MatrixRemoval | null>(null);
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
  const mutation = useRetainedOperation<MatrixAction, void>(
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
  const operation = { ...mutation, repeatsRequest: true };
  const busy = operation.isPending || operation.isChecking || operation.outcome === 'unknown';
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
  const { credentials, orphaned_endpoint_keys: orphans } = matrix.data;
  const currentKey =
    removal?.credential && credentials.find((row) => row.id === removal.credential?.id);
  const entryLabel = (grant: EndpointKey) => {
    const endpoint = endpoints.find((row) => row.id === grant.endpoint_id);
    return endpoint?.note || endpoint?.base_url || '#' + grant.endpoint_id;
  };
  const detached = removal?.kind === 'detach' ? removal : null;
  const currentGrant =
    detached &&
    (detached.credential ? currentKey?.grants : orphans)?.find(
      (grant) => grant.id === detached.grant.id && grant.endpoint_id === detached.grant.endpoint_id,
    );
  const changed = Boolean(
    (removal?.credential && removal.credential.revision !== currentKey?.revision) ||
    (removal?.kind === 'purge' &&
      currentKey &&
      !sameEntries(removal.credential.grants, currentKey.grants)) ||
    (detached &&
      (detached.grant.revision !== currentGrant?.revision ||
        detached.endpoint !== entryLabel(detached.grant))),
  );
  const confirmRemoval = () => {
    if (!removal || busy || changed) return;
    if (removal.kind === 'detach') {
      const { grant } = removal;
      operation.mutate({
        kind: 'detach',
        endpointId: grant.endpoint_id,
        keyId: grant.id,
        revision: grant.revision,
      });
    } else {
      const { credential } = removal;
      operation.mutate({
        kind: 'purge',
        credentialId: credential.id,
        revision: credential.revision,
      });
    }
    setRemoval(null);
  };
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
                            onChange={() =>
                              setRemoval({
                                kind: 'detach',
                                grant,
                                credential: row,
                                endpoint: label,
                              })
                            }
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
                    onClick={() => setRemoval({ kind: 'purge', credential: row })}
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
              <span>{entryLabel(orphan)}</span>
              <KeySummary value={orphan} />
              <StatusBadge tone="warn">{t('common.connections.credentialUnavailable')}</StatusBadge>
              <button
                type="button"
                className="nb-btn nb-btn--danger-outline nb-btn--sm"
                disabled={busy}
                onClick={() =>
                  setRemoval({ kind: 'detach', grant: orphan, endpoint: entryLabel(orphan) })
                }
              >
                {t('user.services.cleanUnavailableKey')}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {removal && (
        <ConfirmDialog
          open
          title={
            detached ? t('user.core.endpoints.deleteKeyTitle') : t('user.services.purgeKeyTitle')
          }
          description={
            <div className="nb-stack nb-stack--sm">
              <KeySummary
                value={
                  removal.kind === 'purge'
                    ? removal.credential
                    : (removal.credential ?? removal.grant)
                }
              />
              {detached && (
                <span>
                  {detached.endpoint} · #{detached.grant.id}
                  {detached.credential &&
                  detached.grant.note &&
                  detached.grant.note !== detached.endpoint &&
                  detached.grant.note !== detached.credential.note
                    ? ' · ' + detached.grant.note
                    : ''}
                </span>
              )}
              <span>
                {!detached
                  ? t('user.services.purgeKeyBody')
                  : detached.credential
                    ? t('user.core.endpoints.deleteKeyBody')
                    : t('user.services.cleanUnavailableBody')}
              </span>
            </div>
          }
          confirmLabel={detached ? t('user.core.endpoints.deleteKey') : t('user.services.purgeKey')}
          danger
          confirmDisabled={busy || changed}
          onCancel={() => setRemoval(null)}
          onConfirm={confirmRemoval}
        >
          {changed && (
            <p className="core-inline-warning" role="alert">
              {t('user.core.common.removeChanged')}
            </p>
          )}
        </ConfirmDialog>
      )}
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
      {actionLabel(t('common.connections.backToCredentials'))}
    </button>
  );
  const query = useQuery({
    queryKey: [...connectionKeys.root(accountId), 'credential', id],
    queryFn: ({ signal }) => connectionAPI.credential(id, signal),
  });
  if (query.isPending)
    return (
      <div className="nb-stack connection-resource-detail">
        {back}
        <CoreLoading />
      </div>
    );
  if (!query.data || (query.error && !isTemporaryReadError(query.error)))
    return (
      <div className="nb-stack connection-resource-detail">
        {back}
        <CoreErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  return (
    <CredentialDetails
      key={accountId + ':' + id}
      readback={query}
      accountId={accountId}
      credential={query.data}
      onBack={onBack}
      onDeleted={onDeleted}
    />
  );
}

function CredentialDetails({
  readback,
  accountId,
  credential,
  onBack,
  onDeleted,
}: {
  accountId: string;
  credential: Credential;
  readback: DraftReadback;
  onBack?: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const [rotating, setRotating] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [readyRevision, setReadyRevision] = useState('');
  type RiskAction = 'disable' | 'delete' | 'purge';
  const review = useRemovalReview<{ kind: RiskAction; key: Credential }>();
  const danger = review.target;
  const client = useQueryClient();
  const path = '/api/credentials/' + resourcePath(credential.id);
  const read = (signal: AbortSignal) => connectionAPI.credential(credential.id, signal);
  const patch = useMetadataOperation(
    accountId,
    path,
    'PATCH',
    read,
    () => review.close(),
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
  const actionFor = (kind?: RiskAction) =>
    kind === 'purge' ? purge : kind === 'delete' ? remove : patch;
  const action = actionFor(danger?.kind);
  const working = [patch, remove, purge].some((op) => op.isPending || op.isChecking);
  const waiting = action.outcome === 'unknown';
  const changed = Boolean(
    danger &&
    (credential.revision !== danger.key.revision ||
      action.outcome === 'conflict' ||
      isConflict(action.refreshError)),
  );
  const beginReview = (kind: RiskAction) => {
    if (working || waiting) return;
    actionFor(kind).reset();
    review.begin({ kind, key: credential });
  };
  const dangerLabel =
    danger?.kind === 'purge'
      ? t('user.services.deleteKeyAndEntries')
      : danger?.kind === 'delete'
        ? t('common.connections.deleteCredential')
        : t('common.connections.disableCredential');
  const back = onBack && (
    <button type="button" className="nb-btn nb-btn--ghost" onClick={onBack}>
      {actionLabel(t('common.connections.backToCredentials'))}
    </button>
  );
  const editor = editing ? (
    <ExpandablePanel
      key="note"
      open
      onClose={() => setEditing(false)}
      title={t('common.connections.editName')}
      closeLabel={t('common.connections.close')}
    >
      <CredentialNoteForm
        readback={readback}
        accountId={accountId}
        credential={credential}
        onSaved={() => setEditing(false)}
      />
    </ExpandablePanel>
  ) : null;
  if (readback.error)
    return (
      <div className="nb-stack connection-resource-detail">
        {back}
        {editor ?? (
          <CoreErrorPanel error={readback.error} onRetry={() => void readback.refetch()} />
        )}
      </div>
    );
  return (
    <div className="nb-stack connection-resource-detail">
      {back}
      <Panel>
        <PanelHead
          title={credentialLabel(credential)}
          actions={
            <>
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={working || waiting}
                onClick={() => setEditing((value) => !value)}
              >
                {t('common.connections.editName')}
              </button>
              <button
                type="button"
                className="nb-btn nb-btn--primary"
                disabled={working || waiting}
                onClick={() => setRotating((value) => (value ? null : credential.revision))}
              >
                {actionLabel(t('common.connections.rotate'))}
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
          {danger && waiting ? (
            !review.open && (
              <Note tone="warn">
                <p>{t('common.connections.repeatRequest')}</p>
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary"
                  disabled={working}
                  onClick={review.reopen}
                >
                  {actionLabel(dangerLabel)}
                </button>
              </Note>
            )
          ) : (
            <div className="nb-actions">
              <button
                type="button"
                className={
                  'nb-btn ' + (credential.enabled ? 'nb-btn--danger-outline' : 'nb-btn--secondary')
                }
                disabled={working || waiting}
                onClick={() => {
                  if (credential.enabled) beginReview('disable');
                  else
                    void patch
                      .mutateAsync({ enabled: true, expected_revision: credential.revision })
                      .catch(() => undefined);
                }}
              >
                {credential.enabled
                  ? actionLabel(t('common.connections.disableCredential'))
                  : t('common.connections.enable')}
              </button>
              <button
                type="button"
                className="nb-btn nb-btn--danger-outline"
                disabled={working || waiting}
                onClick={() => beginReview('delete')}
              >
                {actionLabel(t('common.connections.deleteCredential'))}
              </button>
              <button
                type="button"
                className="nb-btn nb-btn--danger-outline"
                disabled={working || waiting}
                onClick={() => beginReview('purge')}
              >
                {actionLabel(t('user.services.deleteKeyAndEntries'))}
              </button>
            </div>
          )}
          {!danger && <ConnectionOperationNotice operation={patch} />}
        </PanelBody>
      </Panel>
      {editor}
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
          title={actionLabel(t('common.connections.rotate'))}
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
                {actionLabel(t('common.connections.useCurrentRevision'))}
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
        open={review.open}
        title={
          danger?.kind === 'purge' ? (
            t('user.services.purgeKeyTitle')
          ) : (
            <span className="connection-review-title">{actionLabel(dangerLabel)}</span>
          )
        }
        description={
          danger && (
            <div className="nb-stack nb-stack--sm">
              <KeySummary value={danger.key} />
              <span>
                {danger.kind === 'purge'
                  ? t('user.services.purgeKeyBody')
                  : danger.kind === 'delete'
                    ? t('user.services.deleteOnlyBody')
                    : t('common.connections.allCredentialUsesEffect')}
              </span>
            </div>
          )
        }
        confirmLabel={
          waiting
            ? t('user.core.common.retrySame')
            : danger?.kind === 'disable'
              ? t('common.connections.disable')
              : dangerLabel
        }
        danger
        busy={working}
        confirmDisabled={changed}
        onCancel={() => {
          if (working) return;
          const keep = waiting && !changed;
          if (!keep) action.reset();
          review.close(keep);
        }}
        onConfirm={() => {
          if (!danger || changed || working) return;
          if (waiting) {
            void action.check();
            return;
          }
          void action
            .mutateAsync({
              expected_revision: danger.key.revision,
              ...(danger.kind === 'disable' ? { enabled: false } : {}),
            })
            .catch(() => undefined);
        }}
      >
        {changed ? (
          <p role="alert" className="core-inline-warning">
            {t('user.core.common.removeChanged')}
          </p>
        ) : waiting ? (
          <Note tone="warn">{t('common.connections.repeatRequest')}</Note>
        ) : (
          <ConnectionOperationNotice operation={action} />
        )}
      </ConfirmDialog>
    </div>
  );
}
function CredentialNoteForm({
  readback,
  accountId,
  credential,
  onSaved,
}: {
  accountId: string;
  credential: Credential;
  readback: DraftReadback;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [note, setNote] = useState(credential.note);
  const [baseline, setBaseline] = useState(credential);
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
      refetchConflict: readback.refetch,
    },
  );
  const review = draftReview(operation, credential.revision, baseline.revision, readback);
  return (
    <form
      className="nb-form connection-draft-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (review.blocked) return;
        void operation
          .mutateAsync({ note: note.trim(), expected_revision: baseline.revision })
          .catch(() => undefined);
      }}
    >
      <Field label={t('common.connections.credentialName')}>
        {(props) => (
          <input
            {...props}
            value={note}
            maxLength={1024}
            disabled={review.locked}
            onChange={(event) => setNote(event.target.value)}
          />
        )}
      </Field>
      <DraftReview
        state={review}
        onReview={() => {
          if (note === baseline.note) setNote(credential.note);
          setBaseline(credential);
        }}
      >
        <span>
          {t('common.connections.credentialName')} · <bdi>{credential.note || '—'}</bdi>
        </span>
        <span>
          {t('common.connections.listCredentialVersion', {
            version: credential.credential_version,
          })}{' '}
          · {t(credential.enabled ? 'common.connections.enabled' : 'common.connections.disabled')}
        </span>
      </DraftReview>
      <FormActions>
        <button type="submit" className="nb-btn nb-btn--primary" disabled={review.blocked}>
          {t('common.connections.save')}
        </button>
      </FormActions>
    </form>
  );
}
