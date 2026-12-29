import { useTranslation } from 'react-i18next';
import { Note } from './ui';

export function StewardPermissionNotice(props: { permission?: string }) {
  return (
    <Note tone="warn">
      <StewardPermissionText {...props} />
    </Note>
  );
}

export function StewardPermissionText({ permission }: { permission?: string }) {
  const { t } = useTranslation();
  return (
    <>
      <span>{t('management.permissions.denied')}</span>
      {permission && (
        <>
          {' '}
          · {t('common.governance.needed')} ·{' '}
          {t(`management.permissions.labels.${permission.replaceAll('.', '_')}`)}
        </>
      )}
    </>
  );
}
