import { RecordsHeader } from '../components/RecordsHeader';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { logRequestID } from '@shared/components/log/data';
import { RoleLogPanel } from '@shared/components/log';
import { StationReadState } from '@shared/components/StationReadState';
import '@shared/operations/operations.css';
import { useUserSession } from '../data';

export function LogsPage() {
  const { t, i18n } = useTranslation();
  const session = useUserSession();
  const [params] = useSearchParams();
  const requestIDValues = params.getAll('request_id');
  const requested = requestIDValues[0] ?? null;
  const requestID = requestIDValues.length === 1 ? logRequestID(requested) : null;
  return (
    <div className="page nb-stack">
      <RecordsHeader description={t('user.logs.description')} />
      {requested && !requestID ? (
        <p role="alert">{t('common.operations.logs.requestUnavailable')}</p>
      ) : null}
      <RoleLogPanel
        role="user"
        language={i18n.resolvedLanguage}
        accountId={session.data?.user.id}
        scopeReady={!session.isPending && !session.error && Boolean(session.data?.user.id)}
        enabled={!session.isPending && !session.error}
        scopeFallback={<StationReadState query={session} />}
        requestID={requestID}
      />
    </div>
  );
}
