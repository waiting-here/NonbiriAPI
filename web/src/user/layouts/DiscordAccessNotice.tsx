import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { withWordBreaks } from '@shared/components/messageText';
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
  const refresh = useRef<HTMLButtonElement>(null);
  const retryRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      // A successful refresh removes the error panel and its retry button.
      if (button === document.activeElement) refresh.current?.focus();
    };
  }, []);
  const denied = state === 'frozen';
  const title = denied ? t('user.discordAccess.frozen') : t('user.discordAccess.unavailable');
  const description = denied ? t('user.discordAccess.denied') : t('user.discordAccess.retryLater');
  return (
    <div className="nb-page nb-page--readable core-page core-stack account-workspace discord-access">
      <PageHeader
        icon="account"
        eyebrow={name}
        title={<>{withWordBreaks(title, ['本站', '资格'])}</>}
        description={<>{withWordBreaks(description, ['身份组', '刷新', '重新'])}</>}
        actions={
          <button type="button" className="nb-btn nb-btn--secondary" onClick={onSignOut}>
            {t('common.signOut')}
          </button>
        }
      />
      <section className="core-card">
        <h2>{withWordBreaks(t('user.discordAccess.recover'))}</h2>
        <p>{withWordBreaks(t('user.discordAccess.retained'), ['密钥', '核验', '复查', '刷新'])}</p>
        <div className="nb-inline">
          <a href="/api/auth/discord/start" className="nb-btn nb-btn--primary">
            {withWordBreaks(t('user.discordAccess.verify'))}
          </a>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            ref={refresh}
            aria-disabled={refreshing}
            aria-busy={refreshing}
            onClick={refreshing ? undefined : onRefresh}
          >
            {refreshing ? t('user.discordAccess.checking') : t('user.discordAccess.refresh')}
          </button>
        </div>
        <p>
          {withWordBreaks(t('user.discordAccess.appeal'), ['申诉'])}{' '}
          <a href="/terms#contact" rel="noreferrer">
            {withWordBreaks(t('user.discordAccess.contact'), ['申诉'])}
          </a>
        </p>
        {error ? (
          <ErrorState
            error={error}
            onRetry={onRefresh}
            retryRef={retryRef}
            retryPending={refreshing}
          />
        ) : null}
      </section>
      <AccountLifecyclePanel accountId={accountId} adapter={productionAccountLifecycleAdapter} />
    </div>
  );
}
