import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { queryPath } from '@shared/operations/api';
import type { RiskRole } from './api';
import type { Inspect } from './auditWindow';
import type { BrowserAssociation } from './browserAPI';

export function AccountIdentity({
  account,
  role,
  profiles,
  linked = true,
  browserID,
  inspect,
}: {
  account: BrowserAssociation;
  role: RiskRole;
  profiles: boolean;
  linked?: boolean;
  browserID: string;
  inspect?: Inspect;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const id = t('common.audit.selectedAccount', { user: account.user_id });
  return (
    <span className="nb-stack nb-stack--sm">
      {profiles && linked ? (
        <Link
          to={queryPath(role === 'admin' ? '/users' : '/steward', {
            tab: role === 'steward' ? 'users' : undefined,
            user: account.user_id,
          })}
          state={{ returnTo: location.pathname + location.search, auditBrowser: browserID }}
        >
          {id}
        </Link>
      ) : (
        <span>{id}</span>
      )}
      {profiles && account.username && <span>{account.username}</span>}
      {profiles && account.discord_id && (
        <small>{t('common.audit.browsers.discord', { id: account.discord_id })}</small>
      )}
      {linked && inspect && (
        <button
          type="button"
          className="nb-btn nb-btn--secondary nb-btn--sm"
          data-review-id={account.user_id}
          onClick={() => inspect(account.user_id)}
        >
          {t('common.riskAudit.inspect')}
        </button>
      )}
    </span>
  );
}
