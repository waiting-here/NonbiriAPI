import { StationReadState } from '@shared/components/StationReadState';
import { DraftLeaveScope } from '@shared/components/charity/DraftLeaveScope';
import { FocusScope } from 'react-aria';
import { DrawerHeader } from '@shared/components/DrawerHeader';
import { useStationDrawer } from '@shared/components/overlayBehavior';
import { MfaChallenge } from '../features/mfa/MfaChallenge';
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { gameAccount } from '@shared/query/gameAccount';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Link,
  NavLink,
  Outlet,
  useLocation,
  useMatch,
  useNavigate,
  useNavigationType,
} from 'react-router';
import { useTranslation } from 'react-i18next';
import { AccountMenu } from '@shared/components/AccountMenu';
import { DonationPendingBadge } from '@shared/components/DonationPendingBadge';
import { Brand, useBrandFavicon } from '@shared/components/Brand';
import { LanguageSwitcher } from '@shared/components/LanguageSwitcher';
import { PublicShell } from '@shared/components/PublicShell';
import { SignOutWarning } from '@shared/components/SignOutWarning';
import { AuthRequired, LoadingState, NoticePage, PageFooter } from '@shared/components/States';
import { Icon } from '@shared/components/Icon';
import { useOptionalToast } from '@shared/components/Toast';
import {
  apiSignOut,
  isApiError,
  isMfaRequired,
  isNotFoundError,
  isUnauthorized,
} from '@shared/query/http';
import { ThemeToggle } from '@shared/theme/ThemeToggle';
import { usePublicConfig } from '@shared/query/publicConfig';
import { routePath } from '@shared/routing/routeRegistry';
import { observeStationHeader } from '@shared/components/stationHeader';
import { useStationTitle } from '@shared/routing/useStationTitle';

import { useUserSession } from '../data';
import { useVisibilitySettings, VisibilitySettings } from '../games/common/useProfileVisibility';
import {
  captureStationSession,
  clearManagementSession,
  stationSessionMatches,
} from '@shared/charityManagement';
import {
  USER_PRIMARY_NAV,
  USER_SECTION_LINKS,
  activeUserNavGroup,
  userRouteLayout,
} from '../navigation';
import { ActiveAppearanceBackdrop } from '../appearance/AppearanceBackdrop';
import { AccountAppearance } from '../appearance/AppearanceProvider';
import { BackgroundViewButton } from '../appearance/BackgroundViewButton';
import { AppearanceButton } from '../appearance/AppearanceButton';
import { ActiveDebugBanner } from '../components/ActiveDebugBanner';
import { OwnIssuesBanner } from '../components/OwnIssuesBanner';
import '../components/shell-banners.css';
import type { SupportedLanguage } from '@shared/i18n';
import { getMe, patchLanguage } from '../features/core/api';
import { coreKeys, coreSessionLanguage, updateCoreSessionLanguage } from '../features/core/queries';
import { useForegroundLanguage } from './useForegroundLanguage';
import { createOperationIdentity, isOutcomeUnknown } from '../features/core/request';

const DiscordAccessNotice = lazy(() => import('./DiscordAccessNotice'));
const SignedOutHome = lazy(async () => ({
  default: (await import('../pages/HomePage')).SignedOutHome,
}));

function SignedInLanguageControl({
  accountId,
  savedLanguage,
}: {
  accountId: string;
  savedLanguage: SupportedLanguage | '';
}) {
  const queryClient = useQueryClient();
  const pending = useRef<{
    code: SupportedLanguage;
    operation: ReturnType<typeof createOperationIdentity>;
  } | null>(null);
  const save = async (code: SupportedLanguage) => {
    if (coreSessionLanguage(queryClient, accountId) === code) return true;
    const session = captureStationSession(queryClient, 'steward');
    const intent =
      pending.current?.code === code
        ? pending.current
        : { code, operation: createOperationIdentity() };
    pending.current = intent;
    let envelope;
    try {
      envelope = await patchLanguage(accountId, code, intent.operation);
    } catch (error) {
      if (!isOutcomeUnknown(error)) {
        pending.current = null;
        throw error;
      }
      if (!stationSessionMatches(queryClient, 'steward', session)) return false;
      envelope = await getMe();
      if (envelope.user.lang !== code) throw error;
    }
    pending.current = null;
    if (
      !stationSessionMatches(queryClient, 'steward', session) ||
      envelope.user.id !== accountId ||
      envelope.user.lang !== code
    )
      return false;
    if (!updateCoreSessionLanguage(queryClient, accountId, code)) return false;
    queryClient.setQueryData(coreKeys.me(accountId), envelope);
    void queryClient.invalidateQueries({ queryKey: ['user', 'operations'] });
    return true;
  };
  return <LanguageSwitcher save={save} savedLanguage={savedLanguage} />;
}

const USER_HOME_PATH = routePath('user', 'home');
const USER_ACCOUNT_PATH = routePath('user', 'account');
const USER_PRIVACY_PATH = routePath('user', 'privacy');
const USER_TERMS_PATH = routePath('user', 'terms');
const USER_REPORT_PATH = routePath('user', 'credential-report');
const USER_ANNOUNCEMENTS_PATH = routePath('user', 'announcements');
const USER_MAINTENANCE_PATH = routePath('user', 'maintenance');
const USER_REGISTRATION_CLOSED_PATH = routePath('user', 'registration-closed');
const USER_PUBLIC_SHELL_PATHS = new Set([
  USER_PRIVACY_PATH,
  USER_TERMS_PATH,
  USER_MAINTENANCE_PATH,
  USER_REGISTRATION_CLOSED_PATH,
  USER_REPORT_PATH,
]);

// The public report can be edited while the first session request is still pending.
function CredentialReportOutlet({ account }: { account: string | null | undefined }) {
  const [draft, setDraft] = useState({ account, revision: 0 });
  if (account !== undefined && account !== draft.account) {
    setDraft({ account, revision: draft.account === undefined ? 0 : draft.revision + 1 });
  }
  return <Outlet key={draft.revision} context={draft.account} />;
}

export function UserLayout() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const toastContext = useOptionalToast();
  const clearToasts = toastContext?.clear;
  const navigate = useNavigate();
  const [logoutRequested, setLogoutRequested] = useState(false);
  const session = useUserSession(!logoutRequested);
  const visibility = useVisibilitySettings();
  const config = usePublicConfig();
  const siteName = config.data?.siteName || t('app.name');
  const siteLogoURL = config.data?.siteLogoURL;
  const { menuOpen, setMenuOpen, menuButtonRef, followNavigation, navRef, closeMenu, drawerProps } =
    useStationDrawer();
  // Logout is a local station boundary. Keep the shell closed even if the
  // server response is delayed or the request fails, so stale session data
  // cannot briefly re-open the old account.
  const logout = useMutation({
    mutationFn: () => apiSignOut('user'),
    onMutate: () => {
      setLogoutRequested(true);
      clearManagementSession(queryClient, 'steward');
      setMenuOpen(false);
    },
    onSuccess: () => {
      setMenuOpen(false);
      navigate('/');
    },
  });

  useStationTitle('user', siteName, Boolean(session.data) && !logoutRequested);

  useBrandFavicon(siteLogoURL);

  const location = useLocation();
  const navigation = useNavigationType();
  const inActivities = !!useMatch(routePath('user', 'activities') + '/*');
  const previousPath = useRef(location.pathname);
  // A new activity can inherit the directory's scroll offset even while its
  // data is loading. Leave history traversal, anchors and pool changes alone.
  useLayoutEffect(() => {
    const changed = previousPath.current !== location.pathname;
    previousPath.current = location.pathname;
    if (changed && inActivities && navigation === 'PUSH' && !location.hash) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
  }, [inActivities, location.hash, location.pathname, navigation]);
  const currentGroup = activeUserNavGroup(location.pathname);
  const showCover = ['/', '/activities', '/games'].includes(location.pathname);
  // The OAuth re-authorization callback always returns to the configured
  // redirect path (default "/"), not to the account page that requested it.
  // If an account action parked a pending intent in sessionStorage and the
  // elevated capability is now present, resume on /account where the
  // AccountPage picks the intent back up.
  useEffect(() => {
    let pending: string;
    try {
      pending = window.sessionStorage.getItem('nb.pending.elevation') ?? '';
    } catch {
      return;
    }
    if (pending !== 'export' && pending !== 'delete') return;
    // Visitors must be able to read the operator's help even while a
    // previous verification is waiting for the account page.
    if (
      location.pathname === USER_ACCOUNT_PATH ||
      location.pathname === USER_TERMS_PATH ||
      location.pathname === USER_PRIVACY_PATH
    )
      return;
    const hasElevated = document.cookie
      .split(';')
      .map((part) => part.trim())
      .some((part) => part.startsWith('nb_elevated='));
    if (hasElevated) navigate(USER_ACCOUNT_PATH, { replace: true });
  }, [location.pathname, navigate]);

  const signedIn = !logoutRequested && Boolean(session.data?.user);
  const profile = signedIn ? session.data?.user : undefined;
  const inGames = !!useMatch(routePath('user', 'games') + '/*');
  const inHaven = !!useMatch(routePath('user', 'whale-haven'));
  const reloadGames = useSyncExternalStore(gameAccount.subscribe, () =>
    gameAccount.needsReload(profile?.id),
  );
  // The outlet remounts on login changes. Keep the original visit above it
  // so a new player cannot receive welcome tickets just by replacing a cookie.
  const inGacha = !!useMatch(routePath('user', 'gacha'));
  const [gachaPlayer, setGachaPlayer] = useState(inGacha ? profile?.id : undefined);
  if (!inGacha && gachaPlayer) setGachaPlayer(undefined);
  if (inGacha && !gachaPlayer && profile) setGachaPlayer(profile.id);
  useForegroundLanguage(
    profile?.discord_access ? undefined : profile?.id,
    i18n.resolvedLanguage,
    session.data?.foregroundClock,
    location.pathname,
  );
  const accountLanguage =
    profile && !profile.discord_access ? (
      <SignedInLanguageControl
        key={profile.id}
        accountId={profile.id}
        savedLanguage={profile.lang}
      />
    ) : undefined;
  const showStewardEntry = profile?.effective_level === 5 || profile?.effective_level === 6;
  const navItems = signedIn ? USER_PRIMARY_NAV : [];
  // Server nickname / avatar win over the global Discord profile; either may
  // be absent, in which case the global value (or nothing) is shown.
  const displayName = profile ? profile.guild_nick || profile.username : '';
  const profileAvatar = profile ? profile.guild_avatar_url || profile.avatar_url || '' : '';
  const showSignIn =
    !logout.isPending &&
    (logoutRequested ||
      (!signedIn && (isUnauthorized(session.error) || isNotFoundError(session.error))));
  const toastIdentity = logoutRequested
    ? 'logout'
    : signedIn && profile
      ? `user:${profile.id}`
      : 'anonymous';
  const previousToastIdentityRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (previousToastIdentityRef.current && previousToastIdentityRef.current !== toastIdentity)
      clearToasts?.();
    previousToastIdentityRef.current = toastIdentity;
  }, [clearToasts, toastIdentity]);

  // Maintenance mode replaces the whole user station with a notice page so no
  // site feature is reachable; the admin station (a separate host) is
  // unaffected and can toggle this off. The public-config query is already in
  // flight above, so this only takes effect once it resolves.
  const inMaintenance = config.data?.maintenanceMode === true;
  const isStandalonePublicRoute = USER_PUBLIC_SHELL_PATHS.has(location.pathname);
  if (isStandalonePublicRoute) {
    // Public routes stay usable while the site shell loads. Legal pages
    // independently confirm whether the instance has published its own text.
    const sessionClosed = logoutRequested || session.data === null;
    return (
      <PublicShell languageControl={accountLanguage} siteName={siteName} siteLogoURL={siteLogoURL}>
        {location.pathname === USER_REPORT_PATH ? (
          <CredentialReportOutlet account={profile?.id ?? (sessionClosed ? null : undefined)} />
        ) : (
          <Outlet />
        )}
      </PublicShell>
    );
  }
  if ((config.isPending || config.error) && !config.data) {
    return (
      <PublicShell languageControl={accountLanguage} siteName={siteName}>
        <StationReadState query={config} />
      </PublicShell>
    );
  }
  if (inMaintenance) {
    return (
      <PublicShell languageControl={accountLanguage} siteName={siteName} siteLogoURL={siteLogoURL}>
        <NoticePage
          titleKey="common.maintenanceTitle"
          bodyKey="common.maintenanceBody"
          icon="maintenance"
        />
      </PublicShell>
    );
  }

  if (!logoutRequested && !profile && isApiError(session.error) && isMfaRequired(session.error)) {
    return (
      <PublicShell
        languageControl={accountLanguage}
        siteName={siteName}
        siteLogoURL={siteLogoURL}
        className="mfa-shell"
      >
        <div className="mfa-challenge-page">
          <MfaChallenge
            key={session.error.mfaSession}
            sessionCheck={session.error.mfaSession}
            onSuccess={async () => {
              await session.refetch();
            }}
          />
          <div className="mfa-actions">
            <button
              type="button"
              className="nb-btn nb-btn--ghost"
              disabled={logout.isPending}
              onClick={() => logout.mutate()}
            >
              {t('common.signOut')}
            </button>
          </div>
        </div>
      </PublicShell>
    );
  }

  if (profile?.discord_access) {
    return (
      <PublicShell siteName={siteName} siteLogoURL={siteLogoURL}>
        <Suspense fallback={<LoadingState />}>
          <DiscordAccessNotice
            key={profile.id}
            accountId={profile.id}
            name={displayName}
            state={profile.discord_access}
            refreshing={session.isFetching}
            error={session.error}
            onRefresh={() => void session.refetch({ cancelRefetch: false })}
            onSignOut={() => logout.mutate()}
          />
        </Suspense>
      </PublicShell>
    );
  }

  return (
    <AccountAppearance account={profile?.id}>
      <div
        className="nb-user-shell"
        data-cover={showCover || undefined}
        data-layout={userRouteLayout(location.pathname)}
      >
        <a className="skip-link" href="#main">
          {t('shell.skipToContent')}
        </a>
        <header className="site-header user-header nb-user-header" ref={observeStationHeader}>
          <Brand
            href={USER_HOME_PATH}
            siteName={siteName}
            siteLogoURL={siteLogoURL}
            className="brand"
          />
          {signedIn ? (
            <button
              ref={menuButtonRef}
              onBlur={followNavigation}
              type="button"
              className="nb-btn nb-btn--secondary mobile-menu-btn nb-menu-button"
              style={menuOpen ? { visibility: 'hidden' } : undefined}
              aria-expanded={menuOpen}
              aria-controls="user-navigation"
              aria-label={t(menuOpen ? 'shell.closeMenu' : 'shell.openMenu')}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <Icon name={menuOpen ? 'close' : 'menu'} />
            </button>
          ) : null}
          <FocusScope contain={menuOpen}>
            <nav
              onBlur={followNavigation}
              {...drawerProps}
              role={menuOpen ? 'dialog' : undefined}
              aria-modal={menuOpen || undefined}
              ref={navRef}
              id="user-navigation"
              className={`site-nav nb-user-header__nav ${menuOpen ? 'is-open' : ''}`}
              aria-label={t('user.shell.navLabel')}
            >
              <ul className="nb-user-header__nav-list">
                {navItems.map((item) => (
                  <li key={item.key}>
                    <NavLink
                      className="nb-user-header__nav-link"
                      data-active={item.group && item.group === currentGroup ? 'true' : undefined}
                      to={item.to}
                      end={item.end}
                      onClick={closeMenu}
                    >
                      {item.icon ? <Icon name={item.icon} /> : null}
                      <span>
                        {item.labelKey
                          ? t(item.labelKey, {
                              defaultValue: item.fallbackLabelKey
                                ? t(item.fallbackLabelKey)
                                : item.labelKey,
                            })
                          : t(`user.${item.key}.nav`)}
                      </span>
                    </NavLink>
                    {menuOpen && item.group ? (
                      <ul className="nb-user-header__subnav">
                        {USER_SECTION_LINKS[item.group].map((link) => (
                          <li key={link.to}>
                            <NavLink
                              className="nb-user-header__subnav-link"
                              to={link.to}
                              onClick={closeMenu}
                            >
                              {t(link.labelKey)}
                            </NavLink>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
                {showStewardEntry && !profile?.is_banned && (
                  <li>
                    <NavLink className="nb-user-header__nav-link" to="/steward" onClick={closeMenu}>
                      {t('user.steward.title')}
                    </NavLink>
                  </li>
                )}
              </ul>
              {menuOpen && <DrawerHeader onClose={closeMenu} />}
            </nav>
          </FocusScope>
          {signedIn && menuOpen ? (
            <button
              type="button"
              className="nb-user-drawer-overlay"
              aria-label={t('shell.closeMenu')}
              onClick={closeMenu}
            />
          ) : null}
          <div
            className={`site-actions nb-user-header__actions ${signedIn ? 'nb-user-header__actions--signed-in' : 'nb-user-header__actions--anonymous'}`}
          >
            {signedIn && showStewardEntry && profile ? (
              <DonationPendingBadge
                key={profile.id}
                role="steward"
                accountID={profile.id}
                onNavigate={closeMenu}
              />
            ) : null}
            {signedIn ? <BackgroundViewButton key={location.key} /> : null}
            {signedIn ? <AppearanceButton /> : null}
            {signedIn ? (
              <AccountMenu
                displayName={displayName}
                avatarURL={profileAvatar}
                signOutLabel={t('common.signOut')}
                working={logout.isPending}
                steward={showStewardEntry}
                languageControl={accountLanguage}
                onSignOut={() => logout.mutate()}
              />
            ) : null}
            {!signedIn ? <LanguageSwitcher /> : null}
            {!signedIn ? <ThemeToggle /> : null}
            {!signedIn && showSignIn ? (
              <a className="nb-btn nb-btn--primary" href="/api/auth/discord/start">
                {t('common.signIn')}
              </a>
            ) : null}
          </div>
        </header>
        <ActiveAppearanceBackdrop />
        {signedIn && showCover && <BackgroundViewButton key={'cover-' + location.key} cover />}
        {logout.error ? <SignOutWarning error={logout.error} /> : null}
        {signedIn && profile && !profile.is_banned ? (
          <ActiveDebugBanner key={profile.id} accountId={profile.id} />
        ) : null}
        <main id="main" className="user-main nb-user-shell__main" tabIndex={-1}>
          {signedIn && profile && !profile.is_banned && currentGroup === 'own' ? (
            <OwnIssuesBanner key={profile.id} accountId={profile.id} />
          ) : null}
          {/* A same-tab account switch must remount every route-local form,
            mutation observer, and transient secret/result state. */}
          <DraftLeaveScope>
            <VisibilitySettings.Provider value={visibility}>
              {/* Route components subscribe to the session independently. After
                  sign-out even a reconnect or Back must not reopen an account. */}
              {logoutRequested ? (
                logout.isPending ? (
                  <LoadingState />
                ) : location.pathname === USER_HOME_PATH ? (
                  <Suspense fallback={<LoadingState />}>
                    <SignedOutHome />
                  </Suspense>
                ) : (
                  <AuthRequired station="user" />
                )
              ) : (inGames || inHaven) && profile && reloadGames ? (
                <NoticePage
                  titleKey="common.gachaAccountChanged"
                  bodyKey="common.gameCheckAccount"
                  icon="account"
                  actions={
                    <button
                      type="button"
                      className="nb-btn nb-btn--primary"
                      onClick={() => window.location.reload()}
                    >
                      {t('common.reload')}
                    </button>
                  }
                />
              ) : inGacha && profile && gachaPlayer && gachaPlayer !== profile.id ? (
                <NoticePage
                  titleKey="common.gachaAccountChanged"
                  bodyKey="common.gachaCheckAccount"
                  icon="account"
                  actions={
                    <>
                      <button
                        type="button"
                        className="nb-btn nb-btn--primary"
                        onClick={() => setGachaPlayer(profile.id)}
                      >
                        {t('common.gachaOpenCollection')}
                      </button>
                      <Link className="nb-btn nb-btn--ghost" to={routePath('user', 'activities')}>
                        {t('common.gachaBackToActivities')}
                      </Link>
                    </>
                  }
                />
              ) : (
                <Outlet key={profile?.id ?? 'signed-out'} />
              )}
            </VisibilitySettings.Provider>
          </DraftLeaveScope>
        </main>
        <div className="site-footer nb-user-shell__footer">
          <PageFooter
            copyright={t('common.copyright', { year: new Date().getFullYear() })}
            links={
              <>
                {signedIn ? (
                  <Link to={USER_ANNOUNCEMENTS_PATH}>
                    <span className="footer-news-long">{t('user.announcements.nav')}</span>
                    <span className="footer-news-short">{t('user.announcements.eyebrow')}</span>
                  </Link>
                ) : null}
                <Link to={USER_REPORT_PATH}>{t('user.report.nav')}</Link>
                <Link to={USER_PRIVACY_PATH}>{t('user.legal.privacy.nav')}</Link>
                <Link to={USER_TERMS_PATH}>{t('user.legal.terms.nav')}</Link>
              </>
            }
          />
        </div>
      </div>
    </AccountAppearance>
  );
}
