import { useTranslation } from 'react-i18next';
import { actionLabel } from './actionLabel';
import { withWordBreaks } from './messageText';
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
      <span className="steward-permission-message">
        {withWordBreaks(t('management.permissions.denied'), [
          '尚无',
          '此项',
          '权限',
          '联系',
          '管理员',
          '六级协管',
          '调整',
          '授权',
        ])}
      </span>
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
