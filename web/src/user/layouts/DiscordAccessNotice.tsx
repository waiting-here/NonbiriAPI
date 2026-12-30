import { useTranslation } from 'react-i18next';
import { ErrorState, PageHeader } from '@shared/components/States';
import { AccountLifecyclePanel } from '../features/core/AccountWorkspace';
import { productionAccountLifecycleAdapter } from '../features/core/adapters';
import '../features/core/core.css';

interface Props {
  accountId: string;
  name: string;
  state: 'frozen' | 'unavailable';
  refreshing: boolean;
  error: unknown;
  onRefresh: () => void;
  onSignOut: () => void;
}

export default function DiscordAccessNotice({
  accountId,
  name,
  state,
  refreshing,
  error,
  onRefresh,
  onSignOut,
}: Props) {
  const { t } = useTranslation();
  const denied = state === 'frozen';
  return (
    <div className="nb-page nb-page--readable core-page core-stack account-workspace">
      <PageHeader
        icon="account"
        eyebrow={name}
        title={denied ? t('user.discordAccess.frozen') : t('user.discordAccess.unavailable')}
        description={denied ? t('user.discordAccess.denied') : t('user.discordAccess.retryLater')}
        actions={
          <button type="button" className="nb-btn nb-btn--secondary" onClick={onSignOut}>
            {t('common.signOut')}
          </button>
        }
      />
      <section className="core-card">
        <h2>{t('user.discordAccess.recover')}</h2>
        <p>{t('user.discordAccess.retained')}</p>
        <div className="nb-inline">
          <a href="/api/auth/discord/start" className="nb-btn nb-btn--primary">
            {t('user.discordAccess.verify')}
          </a>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            aria-disabled={refreshing}
            aria-busy={refreshing}
            onClick={refreshing ? undefined : onRefresh}
          >
            {refreshing ? t('user.discordAccess.checking') : t('user.discordAccess.refresh')}
          </button>
        </div>
        <p>
          {t('user.discordAccess.appeal')}{' '}
          <a href="/terms#contact" rel="noreferrer">
            {t('user.discordAccess.contact')}
          </a>
        </p>
        {error ? <ErrorState error={error} onRetry={onRefresh} /> : null}
      </section>
      <AccountLifecyclePanel accountId={accountId} adapter={productionAccountLifecycleAdapter} />
    </div>
  );
}
