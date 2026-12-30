import { DraftLeaveScope } from '@shared/components/charity/DraftLeaveScope';
import { FocusScope } from 'react-aria';
import { DrawerHeader } from '@shared/components/DrawerHeader';
import { useStationDrawer } from '@shared/components/overlayBehavior';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Brand, useBrandFavicon } from '@shared/components/Brand';
import { withWordBreaks } from '@shared/components/messageText';
import { AccountMenu } from '@shared/components/AccountMenu';
import { LanguageSwitcher } from '@shared/components/LanguageSwitcher';
import { PublicShell } from '@shared/components/PublicShell';
import { TimeContextProvider } from '@shared/components/TimeContext';
import { usePublicConfig } from '@shared/query/publicConfig';
import { ErrorState, LoadingState, PageFooter } from '@shared/components/States';
import { Field } from '@shared/components/ui';
import { Icon } from '@shared/components/Icon';
import { useOptionalToast } from '@shared/components/Toast';
import { apiFetch, isApiError, isNotFoundError, isUnauthorized } from '@shared/query/http';
import { ThemeToggle, DisplayPreferences } from '@shared/theme/ThemeToggle';

import { useAdminSession } from '../data';
import { useAdminBranding } from '../branding';
import { observeStationHeader } from '@shared/components/stationHeader';
import { useStationTitle } from '@shared/routing/useStationTitle';
import { clearManagementSession } from '@shared/charityManagement';
import { AdminNavigation } from './AdminNavigation';

function AdminBrand({ siteName, siteLogoURL }: { siteName: string; siteLogoURL?: string }) {
  const { t } = useTranslation();
  const label = t('admin.shell.brandSuffix');
  const compact = t('admin.shell.shortBrandSuffix');
  return (
    <Brand
      siteName={siteName}
      siteLogoURL={siteLogoURL}
      className="brand nb-admin-header__brand"
      suffix={
        <span className="brand-suffix nb-admin-header__suffix">
          {compact === label ? (
            label
          ) : (
            <>
              <span className="nb-admin-header__full">{label}</span>
              <abbr className="nb-admin-header__short" title={label}>
                {compact}
              </abbr>
            </>
          )}
        </span>
      }
    />
  );
}

function observeLoginFields(form: HTMLFormElement | null) {
  const view = form?.ownerDocument.defaultView;
  if (!form || !view) return;
  let frame: number | undefined;
  const reveal = () => {
    if (frame !== undefined) return;
    // WebKit can scroll only the caret into view. Let that scroll finish,
    // then reveal the current field within the space below the header.
    frame = view.requestAnimationFrame(() => {
      frame = undefined;
      const field = form.ownerDocument.activeElement;
      if (field instanceof HTMLInputElement && form.contains(field)) {
        field.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      }
    });
  };
  form.addEventListener('focusin', reveal);
  view.addEventListener('resize', reveal);
  view.visualViewport?.addEventListener('resize', reveal);
  return () => {
    form.removeEventListener('focusin', reveal);
    view.removeEventListener('resize', reveal);
    view.visualViewport?.removeEventListener('resize', reveal);
    if (frame !== undefined) view.cancelAnimationFrame(frame);
  };
}

function AdminLogin({
  onSignedIn,
  notice,
  siteName,
  siteLogoURL,
}: {
  onSignedIn: () => Promise<void>;
  notice?: unknown;
  siteName: string;
  siteLogoURL?: string;
}) {
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const feedback = {
    missing: t('admin.shell.loginMissing'),
    denied: t('admin.shell.loginDenied'),
    limited: t('admin.shell.loginLimited'),
    unavailable: t('admin.shell.loginUnavailable'),
    session: t('admin.shell.loginSession'),
  };
  const [issue, setIssue] = useState<keyof typeof feedback | null>(null);
  const [error, setError] = useState<unknown>(null);
  const feedbackRef = useRef<HTMLParagraphElement>(null);
  const editedSinceSubmit = useRef(false);
  const submittedFromMain = useRef(false);

  const edit = (name: string, secret: string) => {
    editedSinceSubmit.current = true;
    setUsername(name);
    setPassword(secret);
    if (issue === 'denied' || (issue === 'missing' && name.trim() && secret)) {
      setIssue(null);
    }
  };

  useEffect(() => {
    const message = feedbackRef.current;
    if (!message || busy) return;
    // A disabled submit button can leave focus on the body. A WebKit pointer
    // submission can stay on main. Leave focus moved elsewhere alone.
    const active = document.activeElement;
    if (
      active === document.body ||
      message.closest('form')?.contains(active) ||
      (submittedFromMain.current && active === message.closest('main'))
    ) {
      const options = { block: 'nearest', inline: 'nearest', behavior: 'instant' } as const;
      message.scrollIntoView?.(options);
      if (active instanceof HTMLButtonElement) active.scrollIntoView?.(options);
    }
  }, [issue, busy]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setIssue(null);
    submittedFromMain.current = document.activeElement === event.currentTarget.closest('main');
    if (!username.trim() || !password) {
      setIssue('missing');
      return;
    }
    editedSinceSubmit.current = false;
    const submittedPassword = password;
    setPassword('');
    setBusy(true);
    let accepted = false;
    try {
      await apiFetch<unknown>('/admin/api/login', {
        method: 'POST',
        json: { username: username.trim(), password: submittedPassword },
      });
      accepted = true;
      await onSignedIn();
    } catch (requestError) {
      if (accepted) {
        if (isUnauthorized(requestError) || isNotFoundError(requestError)) setIssue('session');
        else setError(requestError);
      } else if (isUnauthorized(requestError)) {
        // A late rejection describes the submitted values, not the next draft.
        if (!editedSinceSubmit.current) setIssue('denied');
      } else if (isApiError(requestError) && requestError.status === 429) {
        setIssue('limited');
      } else if (isApiError(requestError) && requestError.status === 503) {
        setIssue('unavailable');
      } else {
        setError(requestError);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <a className="skip-link" href="#main">
        {t('shell.skipToContent')}
      </a>
      <header className="site-header nb-admin-header" ref={observeStationHeader}>
        <AdminBrand siteName={siteName} siteLogoURL={siteLogoURL} />
        <div className="site-actions">
          <LanguageSwitcher />
          <ThemeToggle />
        </div>
      </header>
      <main id="main" className="auth-main" tabIndex={-1}>
        <section className="card login-card" aria-labelledby="admin-login-title">
          <p className="eyebrow">{siteName}</p>
          <h1 id="admin-login-title">{t('admin.shell.loginTitle')}</h1>
          <p className="page-description">{withWordBreaks(t('admin.shell.loginBody'))}</p>
          <form ref={observeLoginFields} className="login-form" onSubmit={submit} noValidate>
            <Field label={t('admin.shell.username')}>
              {(props) => (
                <input
                  {...props}
                  className="nb-input"
                  value={username}
                  onChange={(event) => edit(event.target.value, password)}
                  autoComplete="username"
                  maxLength={128}
                  required
                />
              )}
            </Field>
            <Field label={t('admin.shell.password')}>
              {(props) => (
                <input
                  {...props}
                  className="nb-input"
                  type="password"
                  value={password}
                  onChange={(event) => edit(username, event.target.value)}
                  autoComplete="current-password"
                  maxLength={512}
                  required
                />
              )}
            </Field>
            {issue ? (
              <p ref={feedbackRef} className="field-error" role="alert">
                {withWordBreaks(feedback[issue], ['用户名', '不可用', '会话', '刷新'])}
              </p>
            ) : null}
            {notice ? (
              isApiError(notice) ? (
                <p className="field-error" role="alert">
                  {notice.message}
                </p>
              ) : (
                <ErrorState error={notice} />
              )
            ) : null}
            {error ? <ErrorState error={error} /> : null}
            <button type="submit" className="nb-btn nb-btn--primary" disabled={busy}>
              {busy ? t('common.working') : t('admin.shell.login')}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}

export function AdminLayout() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const toastContext = useOptionalToast();
  const clearToasts = toastContext?.clear;
  const [logoutRequested, setLogoutRequested] = useState(false);
  const session = useAdminSession(!logoutRequested);
  const branding = useAdminBranding();
  const config = usePublicConfig(Boolean(session.data) && !logoutRequested, '/admin/api/config');
  const siteName = (config.data?.siteName ?? branding.data?.siteName) || t('app.name');
  const siteLogoURL = config.data?.siteLogoURL ?? branding.data?.siteLogoURL;
  const {
    menuOpen,
    setMenuOpen,
    menuButtonRef,
    followNavigation,
    navRef: sidebarRef,
    closeMenu,
    openForSearch,
    drawerProps,
  } = useStationDrawer();
  const [logoutError, setLogoutError] = useState<unknown>(null);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const toastIdentity = logoutRequested
    ? 'logout'
    : session.data?.admin.username
      ? `admin:${session.data.admin.username}`
      : 'anonymous';
  const previousToastIdentityRef = useRef<string | undefined>(undefined);

  useStationTitle('admin', siteName, Boolean(session.data) && !logoutRequested);

  useEffect(() => {
    if (previousToastIdentityRef.current && previousToastIdentityRef.current !== toastIdentity)
      clearToasts?.();
    previousToastIdentityRef.current = toastIdentity;
  }, [clearToasts, toastIdentity]);

  useBrandFavicon(siteLogoURL);

  if (logoutRequested) {
    if (logoutBusy) return <LoadingState />;
    return (
      <AdminLogin
        siteName={siteName}
        siteLogoURL={siteLogoURL}
        notice={logoutError}
        onSignedIn={async () => {
          const result = await session.refetch();
          if (result.error) throw result.error;
          setLogoutRequested(false);
        }}
      />
    );
  }
  if (session.isPending) return <LoadingState />;
  if (
    session.error &&
    !session.data &&
    !isUnauthorized(session.error) &&
    !isNotFoundError(session.error)
  ) {
    return <ErrorState error={session.error} onRetry={() => void session.refetch()} />;
  }
  if (!session.data) {
    return (
      <AdminLogin
        siteName={siteName}
        siteLogoURL={siteLogoURL}
        onSignedIn={async () => {
          const result = await session.refetch();
          if (result.error) throw result.error;
        }}
      />
    );
  }

  // Only an authenticated admin may reach the protected bootstrap. Do not
  // mount the normal sidebar/content until its closed DTO has resolved.
  if (config.isPending && !config.data) {
    return (
      <PublicShell station="admin" siteName={siteName}>
        <div className="nb-page nb-page--readable">
          <LoadingState />
        </div>
      </PublicShell>
    );
  }
  if (config.error && !config.data) {
    return (
      <PublicShell station="admin" siteName={siteName}>
        <div className="nb-page nb-page--readable">
          <ErrorState error={config.error} onRetry={() => void config.refetch()} />
        </div>
      </PublicShell>
    );
  }

  const logout = async () => {
    setLogoutError(null);
    // Close the station at user intent, before the network request. A failed
    // logout must not retain the old admin's projections or shell.
    clearManagementSession(queryClient, 'admin');
    setLogoutRequested(true);
    setMenuOpen(false);
    setLogoutBusy(true);
    try {
      await apiFetch<void>('/admin/api/logout', { method: 'POST' });
      clearManagementSession(queryClient, 'admin');
      await session.refetch();
      setMenuOpen(false);
    } catch (error) {
      clearManagementSession(queryClient, 'admin');
      setLogoutError(error);
    } finally {
      setLogoutBusy(false);
    }
  };

  return (
    <div className="nb-admin-frame">
      <a className="skip-link" href="#main">
        {t('shell.skipToContent')}
      </a>
      <header className="site-header nb-admin-header" ref={observeStationHeader}>
        <AdminBrand siteName={siteName} siteLogoURL={siteLogoURL} />
        <button
          type="button"
          ref={menuButtonRef}
          onBlur={followNavigation}
          className="nb-btn nb-btn--secondary mobile-menu-btn admin-menu-btn nb-menu-button"
          style={menuOpen ? { visibility: 'hidden' } : undefined}
          aria-expanded={menuOpen}
          aria-controls="admin-navigation"
          aria-label={t(menuOpen ? 'shell.closeMenu' : 'shell.openMenu')}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <Icon name={menuOpen ? 'close' : 'menu'} />
        </button>
        <div className="site-actions nb-admin-header__actions">
          <ThemeToggle />
          <AccountMenu
            displayName={session.data.admin.username}
            signOutLabel={t('common.signOut')}
            working={logoutBusy}
            station="admin"
            languageControl={
              <>
                <LanguageSwitcher />
                <DisplayPreferences />
              </>
            }
            onSignOut={() => void logout()}
          />
        </div>
      </header>
      {menuOpen ? (
        <button
          type="button"
          className="shell-overlay"
          aria-label={t('shell.closeMenu')}
          onClick={closeMenu}
        />
      ) : null}
      <div className="nb-admin-shell">
        <FocusScope contain={menuOpen}>
          <aside
            onBlur={followNavigation}
            {...drawerProps}
            role={menuOpen ? 'dialog' : undefined}
            aria-modal={menuOpen || undefined}
            ref={sidebarRef}
            id="admin-navigation"
            className={`nb-admin-sidebar${menuOpen ? ' is-open' : ''}`}
            aria-label={t('admin.shell.navLabel')}
          >
            <AdminNavigation
              key={toastIdentity}
              accountId={session.data.admin.username}
              onNavigate={closeMenu}
              onOpenSearch={openForSearch}
            />
            {menuOpen && <DrawerHeader onClose={closeMenu} />}
          </aside>
        </FocusScope>
        <main id="main" className="nb-admin-content" tabIndex={-1}>
          {config.data?.maintenanceMode && (
            <p className="nb-note nb-note--warn" role="status">
              <Link to="/settings?group=maintenance">{t('admin.audit.stationMaintenance')}</Link>
            </p>
          )}
          {logoutError ? <ErrorState error={logoutError} /> : null}
          {/* Keep route-local mutation and form state scoped to one admin. */}
          <TimeContextProvider station="admin">
            <DraftLeaveScope>
              <Outlet key={session.data.admin.username} />
            </DraftLeaveScope>
          </TimeContextProvider>
          <PageFooter copyright={t('common.copyright', { year: new Date().getFullYear() })} />
        </main>
      </div>
    </div>
  );
}
