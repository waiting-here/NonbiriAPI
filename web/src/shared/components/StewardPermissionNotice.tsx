import { useTranslation } from 'react-i18next';
import { actionLabel } from './actionLabel';
import { Note } from './ui';
import './StewardPermissionNotice.css';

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
      <span className="steward-permission-message">{t('management.permissions.denied')}</span>
      {permission && (
        <span className="steward-permission-required">
          <b>{t('common.governance.needed')}</b>{' '}
          <span>
            {actionLabel(t(`management.permissions.labels.${permission.replaceAll('.', '_')}`))}
          </span>
        </span>
      )}
    </>
  );
}
