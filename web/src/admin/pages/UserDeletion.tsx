import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { UserActionDescription } from '@shared/components/UserActionDescription';
import { ErrorState } from '@shared/components/States';
import { Button, Field } from '@shared/components/ui';
import { elevateAdmin } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { ApiError } from '@shared/query/http';
import type { AdminUser } from '@shared/operations/managedUsers';
import { deleteAdminUser } from '../features/operations/core';

export function UserDeletion({
  user,
  refresh,
}: {
  user: AdminUser;
  refresh: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [elevating, setElevating] = useState(false);
  const [elevationError, setElevationError] = useState<unknown>(null);
  const token = useRef<string | null>(null);
  const revision = useRef(user.revision);
  const deletion = useRetainedOperation(async (input: { revision: string }, key) => {
    const value = token.current;
    token.current = null;
    if (!value)
      throw new ApiError('elevated_required', t('management.users.deletePasswordRequired'), 403);
    await deleteAdminUser(user.id, input.revision, key, value);
  }, refresh);
  useEffect(() => {
    revision.current = user.revision;
    token.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpen(false);
    setElevating(false);
    setPassword('');
    setElevationError(null);
    return () => {
      revision.current = '';
      token.current = null;
    };
  }, [user.revision]);
  const submit = async () => {
    if (!password || elevating || deletion.isPending) return;
    const expected = user.revision;
    const submitted = password;
    setPassword('');
    setElevationError(null);
    setElevating(true);
    try {
      const elevation = await elevateAdmin(submitted);
      if (revision.current !== expected) return;
      token.current = elevation.token;
      await deletion.mutateAsync({ revision: expected });
      if (revision.current === expected) setOpen(false);
    } catch (error) {
      if (revision.current === expected) setElevationError(error);
    } finally {
      if (revision.current === expected) setElevating(false);
    }
  };
  return (
    <>
      <Button
        variant="danger-outline"
        disabled={elevating || deletion.isPending}
        onClick={() => setOpen(true)}
      >
        {t('management.users.delete')}
      </Button>
      {open ? (
        <ConfirmDialog
          open
          title={t('management.users.deleteTitle')}
          description={
            <UserActionDescription user={user}>
              {t('management.users.deleteRefreshOnlyBody')}
            </UserActionDescription>
          }
          confirmLabel={t('management.users.deleteConfirm')}
          confirmDisabled={!password}
          danger
          busy={elevating || deletion.isPending}
          onCancel={() => {
            setOpen(false);
            setPassword('');
            setElevationError(null);
          }}
          onConfirm={() => void submit()}
        >
          <Field
            label={t('management.users.elevatedPassword')}
            help={t('management.users.elevatedPasswordHint')}
          >
            {(props) => (
              <input
                {...props}
                type="password"
                autoComplete="current-password"
                value={password}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void submit();
                  }
                }}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setElevationError(null);
                }}
              />
            )}
          </Field>
          {elevationError ? <ErrorState error={elevationError} /> : null}
        </ConfirmDialog>
      ) : null}
      {!open && deletion.error ? <ErrorState error={deletion.error} /> : null}
    </>
  );
}
