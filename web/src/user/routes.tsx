import { MfaRecovery } from './features/mfa/MfaRecovery';
import { createBrowserRouter } from 'react-router';
import { useTranslation } from 'react-i18next';
import { NotFoundPage } from '@shared/components/NotFoundPage';
import { LoadingState, NoticePage } from '@shared/components/States';
import { RouteErrorPage } from '@shared/components/RouteErrorPage';
import { relativeRoutePath } from '@shared/routing/routeRegistry';
import { ApiError } from '@shared/query/http';
import { UserLayout } from './layouts/UserLayout';
import { NavigationProgress } from '@shared/components/NavigationProgress';

const pathFor = (id: string) => relativeRoutePath('user', id);

function RegistrationClosedSignIn() {
  const { t } = useTranslation();
  return (
    <a className="nb-btn nb-btn--primary" href="/api/auth/discord/start">
      {t('common.signIn')}
    </a>
  );
}

export const router = createBrowserRouter([
  {
    path: '/',
    element: (
      <>
        <NavigationProgress />
        <MfaRecovery>
          <UserLayout />
        </MfaRecovery>
      </>
    ),
    hydrateFallbackElement: <LoadingState />,
    errorElement: <RouteErrorPage station="user" />,
    children: [
      {
        path: pathFor('rewards'),
        lazy: async () => ({ Component: (await import('./pages/RewardsPage')).RewardsPage }),
      },
      {
        path: pathFor('access-denied'),
        loader: () => {
          throw new ApiError('forbidden', 'Access forbidden.', 403);
        },
      },
      {
        index: true,
        lazy: async () => ({ Component: (await import('./pages/HomePage')).HomePage }),
      },
      {
        path: pathFor('endpoints'),
        lazy: async () => ({ Component: (await import('./pages/EndpointsPage')).EndpointsPage }),
      },
      {
        path: pathFor('endpoint-detail'),
        lazy: async () => ({ Component: (await import('./pages/EndpointsPage')).EndpointsPage }),
      },
      {
        path: pathFor('models'),
        lazy: async () => ({ Component: (await import('./pages/ModelsPage')).ModelsPage }),
      },
      {
        path: pathFor('games'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('game-fishing'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('game-linklink'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('game-rps'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('game-bidding'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('game-steady-catch'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('game-bluewhale'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('game-gwent'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('game-blackjack'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('game-likes'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('charity'),
        lazy: async () => ({ Component: (await import('./pages/CharityPage')).CharityPage }),
      },
      {
        path: pathFor('steward-endpoints'),
        lazy: async () => ({
          Component: (await import('./pages/StewardEndpointsPage')).StewardEndpointsPage,
        }),
      },
      {
        path: pathFor('steward-agent'),
        lazy: async () => ({ Component: (await import('./pages/AgentPage')).AgentPage }),
      },
      {
        path: pathFor('endpoint-policies'),
        lazy: async () => ({
          Component: (await import('./pages/EndpointPoliciesPage')).EndpointPoliciesPage,
        }),
      },
      {
        path: pathFor('channel-binding-presets'),
        lazy: async () => ({
          Component: (await import('./pages/ChannelBindingPresetsPage')).ChannelBindingPresetsPage,
        }),
      },
      {
        path: pathFor('donation-detail'),
        lazy: async () => ({ Component: (await import('./pages/CharityPage')).CharityPage }),
      },
      {
        path: pathFor('activities'),
        lazy: async () => ({ Component: (await import('./pages/ActivitiesPage')).ActivitiesPage }),
      },
      {
        path: pathFor('gacha'),
        lazy: async () => ({ Component: (await import('./activities/gacha/GachaPage')).GachaPage }),
      },
      {
        path: pathFor('picture-book'),
        lazy: async () => ({
          Component: (await import('./pages/PictureBookActivityPage')).PictureBookActivityPage,
        }),
      },
      ...['game-whale-haven', 'whale-haven'].map((id) => ({
        path: pathFor(id),
        lazy: async () => ({
          Component: (await import('./games/whale-haven/WhaleHavenPage')).WhaleHavenPage,
        }),
      })),
      {
        path: pathFor('game-lake-notes'),
        lazy: async () => ({
          Component: (await import('./activities/lake-notes/LakeNotesPage')).LakeNotesPage,
        }),
      },
      {
        path: pathFor('fat-fish'),
        lazy: async () => ({
          Component: (await import('./features/fatfish/FatFishActivity')).FatFishActivityPage,
        }),
      },
      {
        path: pathFor('caller-key'),
        lazy: async () => ({ Component: (await import('./pages/KeysPage')).KeysPage }),
      },
      {
        path: pathFor('debug'),
        lazy: async () => ({ Component: (await import('./pages/DebugPage')).DebugPage }),
      },
      {
        path: pathFor('logs'),
        lazy: async () => ({ Component: (await import('./pages/LogsPage')).LogsPage }),
      },
      {
        path: pathFor('credits'),
        lazy: async () => ({ Component: (await import('./pages/CreditsPage')).CreditsPage }),
      },
      {
        path: pathFor('issues'),
        lazy: async () => ({ Component: (await import('./pages/IssuesPage')).IssuesPage }),
      },
      {
        path: pathFor('credential-report'),
        lazy: async () => ({
          Component: (await import('./pages/CredentialReportPage')).CredentialReportPage,
        }),
      },
      {
        path: pathFor('announcements'),
        lazy: async () => ({
          Component: (await import('./pages/AnnouncementsPage')).AnnouncementsPage,
        }),
      },
      {
        path: pathFor('announcement-detail'),
        lazy: async () => ({
          Component: (await import('./pages/AnnouncementDetailPage')).AnnouncementDetailPage,
        }),
      },
      {
        path: pathFor('account'),
        lazy: async () => ({ Component: (await import('./pages/AccountPage')).AccountPage }),
      },
      {
        path: pathFor('steward'),
        lazy: async () => ({ Component: (await import('./pages/StewardPage')).StewardPage }),
      },
      {
        path: pathFor('privacy'),
        lazy: async () => ({ Component: (await import('./pages/PrivacyPage')).PrivacyPage }),
      },
      {
        path: pathFor('terms'),
        lazy: async () => ({ Component: (await import('./pages/TermsPage')).TermsPage }),
      },
      {
        path: pathFor('maintenance'),
        element: <NoticePage titleKey="common.maintenanceTitle" bodyKey="common.maintenanceBody" />,
      },
      {
        path: pathFor('registration-closed'),
        element: (
          <NoticePage
            titleKey="common.registrationClosedTitle"
            bodyKey="common.registrationClosedBody"
            icon="info"
            actions={<RegistrationClosedSignIn />}
          />
        ),
      },
      { path: '*', element: <NotFoundPage station="user" /> },
    ],
  },
]);
