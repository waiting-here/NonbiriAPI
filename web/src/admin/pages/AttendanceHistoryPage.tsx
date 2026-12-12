import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { clearStationSession } from '@shared/charityManagement';
import { ErrorState, PageHeader } from '@shared/components/States';
import { isForbidden, isUnauthorized } from '@shared/query/http';
import { useAdminSession } from '../data';
import { AttendanceManagement } from '../features/attendance/AttendanceManagement';
import './activities.css';

export function AttendanceHistoryPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const session = useAdminSession();
  const account = session.data?.admin.username;
  const scopeReady = Boolean(account) && !session.error;

  useEffect(() => {
    if (isUnauthorized(session.error)) {
      clearStationSession(client, 'admin');
    }
  }, [client, session.error]);

  if (isUnauthorized(session.error) || isForbidden(session.error)) {
    return <ErrorState error={session.error} />;
  }

  return (
    <div className="page activities-admin-page">
      <PageHeader
        title={t('admin.attendance.historyTitle')}
        description={t('admin.attendance.historyDescription')}
        back={<Link to="/activities#attendance">{t('admin.attendance.backToActivities')}</Link>}
      />
      {session.error ? (
        <ErrorState error={session.error} onRetry={() => void session.refetch()} />
      ) : (
        <AttendanceManagement
          key={account ?? 'anonymous'}
          account={account ?? ''}
          enabled={scopeReady}
          mode="ended"
        />
      )}
    </div>
  );
}
