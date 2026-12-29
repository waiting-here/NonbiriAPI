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
  selected,
  newest,
  browserID,
  inspect,
}: {
  account: BrowserAssociation;
  role: RiskRole;
  profiles: boolean;
  selected?: boolean;
  newest?: boolean;
  browserID: string;
  inspect?: Inspect;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const id = t('common.audit.selectedAccount', { user: account.user_id });
  return (
    <span className="review-person" data-selected={selected || undefined}>
      <span className="review-person-label">
        {profiles ? (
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
        {profiles && account.username && <bdi>{account.username}</bdi>}
        {selected && <small>{t('common.audit.browsers.selected')}</small>}
        {newest && <small>{t('common.audit.browsers.newest')}</small>}
      </span>
      {profiles && account.discord_id && (
        <small>{t('common.audit.browsers.discord', { id: account.discord_id })}</small>
      )}
      {inspect && (
        <button
          type="button"
          className="nb-btn nb-btn--secondary nb-btn--sm"
          data-review-id={account.user_id}
          onClick={(event) => inspect(account.user_id, event.currentTarget)}
        >
          {t('common.riskAudit.inspect')}
        </button>
      )}
    </span>
  );
}
