import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import type { AdminUser } from '@shared/operations/managedUsers';

export function UserActionDescription({
  user,
  children,
}: {
  user: Pick<AdminUser, 'id' | 'username'>;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      <strong className="user-action-identity">
        {t('management.users.userId')} #{user.id} · <bdi>{user.username}</bdi>
      </strong>
      {children}
    </>
  );
}
