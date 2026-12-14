import { Link, useLocation } from 'react-router';
import { reviewReturnPath } from '@shared/riskAudit/browserNavigation';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@shared/components/States';
import { OperatorLogWorkspace } from '@shared/observability/OperatorLogWorkspace';
import { useAdminSession } from '../data';

export function LogsPage() {
  const { t } = useTranslation();
  const session = useAdminSession();
  const returnTo = reviewReturnPath(useLocation().state, 'admin');
  return (
    <div className="page">
      <PageHeader
        back={
          returnTo ? <Link to={returnTo}>{t('common.auditReview.backEvidence')}</Link> : undefined
        }
        eyebrow={t('admin.navigation.records')}
        title={t('admin.logs.logsTitle')}
        description={t('admin.logs.description')}
      />
      <OperatorLogWorkspace
        role="admin"
        accountId={session.data?.admin.username}
        scopeReady={!session.isPending && !session.error && Boolean(session.data?.admin.username)}
        canReadRequests
        canReadActivity
      />
    </div>
  );
}
