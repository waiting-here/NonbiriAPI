import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { routePath } from '@shared/routing/routeRegistry';
import { actionLabel } from './actionLabel';
import { withWordBreaks } from './messageText';
import { Illustration } from './Illustration';

export function NotFoundPage({ station = 'user' }: { station?: 'user' | 'admin' }) {
  const { t } = useTranslation();
  // This component is mounted beneath a station shell's wildcard route. The
  // shell already owns branding/config; keeping this leaf pure prevents a
  // second Brand and an unnecessary config request on nested 404s.
  return (
    <section
      className="nb-standalone-state notice-page nb-state nb-state--warning"
      data-error-kind="404"
    >
      <span className="nb-state__icon nb-state__art" aria-hidden="true">
        <Illustration name="search" />
      </span>
      <div>
        <h1>{actionLabel(t('common.notFoundTitle'))}</h1>
        <p>{withWordBreaks(t('common.notFoundBody'))}</p>
        <div className="state-actions">
          <Link
            className="nb-btn nb-btn--secondary"
            to={routePath(station, station === 'admin' ? 'admin-home' : 'home')}
          >
            <span>{t('common.backHome')}</span>
          </Link>
        </div>
      </div>
    </section>
  );
}
