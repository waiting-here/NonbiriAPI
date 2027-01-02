import { connectionKeys } from './ResourceList';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Fields, FormActions } from '@shared/components/ui';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ConnectionOperationNotice } from './OperationNotice';
import { DraftReview } from './DraftReview';
import { draftReview, type DraftReadback } from './draftState';
import { actionLabel } from '@shared/components/actionLabel';
import { connectionAPI, normalizeConnection, resourcePath } from './api';
import { useMetadataOperation } from './useMetadataOperation';
import type { Connection } from './types';

export function ConnectionEditor({
  accountId,
  connection,
  readback,
  onSaved,
  onDeleted,
}: {
  accountId: string;
  connection: Connection;
  readback: DraftReadback;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(connection.name);
  const [note, setNote] = useState(connection.note);
  const [baseline, setBaseline] = useState(connection);
  const [deleting, setDeleting] = useState<string | null>(null);
  const path = '/api/connections/' + resourcePath(connection.id);
  const read = (signal: AbortSignal) => connectionAPI.get(connection.id, signal);
  const save = useMetadataOperation(accountId, path, 'PATCH', read, onSaved, undefined, {
    key: [...connectionKeys.root(accountId), 'connection', connection.id],
    id: connection.id,
    decode: normalizeConnection,
    refetchConflict: readback.refetch,
  });
  const remove = useMetadataOperation(accountId, path, 'DELETE', read, onDeleted);
  const review = draftReview(save, connection.revision, baseline.revision, readback);
  const { locked } = review;
  const cannotSave = review.blocked || !name.trim() || deleting !== null;
  const cannotDelete =
    review.blocked ||
    remove.isPending ||
    remove.outcome === 'unknown' ||
    remove.outcome === 'conflict' ||
    deleting !== connection.revision;
  return (
    <div className="nb-stack">
      <form
        className="nb-form connection-draft-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (cannotSave) return;
          void save
            .mutateAsync({
              name: name.trim(),
              note: note.trim(),
              expected_revision: baseline.revision,
            })
            .catch(() => undefined);
        }}
      >
        <Fields>
          <Field label={t('common.connections.name')}>
            {(props) => (
              <input
                {...props}
                value={name}
                maxLength={128}
                required
                disabled={locked}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field
            size="long"
            label={t('common.connections.note')}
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
        </Fields>
        <DraftReview
          state={review}
          onReview={() => {
            if (name === baseline.name) setName(connection.name);
            if (note === baseline.note) setNote(connection.note);
            setBaseline(connection);
          }}
        >
          <span>
            {t('common.connections.name')} · <bdi>{connection.name || '—'}</bdi>
          </span>
          <span>
            {t('common.connections.note')} · <bdi>{connection.note || '—'}</bdi>
          </span>
        </DraftReview>
        <FormActions>
          <button type="submit" className="nb-btn nb-btn--primary" disabled={cannotSave}>
            {t('common.connections.save')}
          </button>
          <button
            type="button"
            className="nb-btn nb-btn--danger-outline"
            disabled={review.blocked || remove.isPending}
            onClick={() => {
              remove.reset();
              setDeleting(connection.revision);
            }}
          >
            {actionLabel(t('common.connections.deleteConnection'))}
          </button>
        </FormActions>
      </form>
      <ConfirmDialog
        open={deleting !== null}
        title={t('common.connections.deleteConnection')}
        description={t('common.connections.deleteConnectionEffect')}
        confirmLabel={t('common.connections.delete')}
        danger
        busy={remove.isPending}
        confirmDisabled={cannotDelete}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting && !cannotDelete)
            void remove.mutateAsync({ expected_revision: deleting }).catch(() => undefined);
        }}
      >
        {deleting && deleting !== connection.revision ? (
          <p role="alert" className="core-inline-warning">
            {t('user.core.common.removeChanged')}
          </p>
        ) : null}
        <ConnectionOperationNotice operation={remove} />
      </ConfirmDialog>
    </div>
  );
}
