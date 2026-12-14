import { createBrowserRouter } from 'react-router';
import { NavigationProgress } from '@shared/components/NavigationProgress';
import { NotFoundPage } from '@shared/components/NotFoundPage';
import { LoadingState } from '@shared/components/States';
import { RouteErrorPage } from '@shared/components/RouteErrorPage';
import { relativeRoutePath } from '@shared/routing/routeRegistry';
import { AdminLayout } from './layouts/AdminLayout';

const pathFor = (id: string) => relativeRoutePath('admin', id);

export const router = createBrowserRouter([
  {
    path: '/',
    element: (
      <>
        <NavigationProgress />
        <AdminLayout />
      </>
    ),
    hydrateFallbackElement: <LoadingState />,
    errorElement: <RouteErrorPage station="admin" />,
    children: [
      {
        path: pathFor('admin-management-operations'),
        lazy: async () => ({
          Component: (await import('./pages/ManagementOperationsPage')).ManagementOperationsPage,
        }),
      },
      {
        path: pathFor('admin-agent'),
        lazy: async () => ({ Component: (await import('./pages/AgentPage')).AgentPage }),
      },
      {
        path: pathFor('admin-rewards'),
        lazy: async () => ({ Component: (await import('./pages/RewardsPage')).RewardsPage }),
      },
      {
        path: pathFor('admin-credit-fund'),
        lazy: async () => ({ Component: (await import('./pages/CreditFundPage')).CreditFundPage }),
      },
      {
        path: pathFor('admin-blacklist'),
        lazy: async () => ({ Component: (await import('./pages/BlacklistPage')).BlacklistPage }),
      },
      {
        index: true,
        lazy: async () => ({ Component: (await import('./pages/DashboardPage')).DashboardPage }),
      },
      {
        path: pathFor('admin-users'),
        lazy: async () => ({ Component: (await import('./pages/UsersPage')).UsersPage }),
      },
      {
        path: pathFor('admin-activity-stats'),
        lazy: async () => ({
          Component: (await import('./pages/ActivityStatsPage')).ActivityStatsPage,
        }),
      },
      {
        path: pathFor('admin-inactivity-policy'),
        lazy: async () => ({
          Component: (await import('@shared/inactivity/InactivityPolicyPage')).InactivityPolicyPage,
        }),
      },
      {
        path: pathFor('admin-limited-activities'),
        lazy: async () => ({
          Component: (await import('./pages/PictureBookSettingsPage')).PictureBookSettingsPage,
        }),
      },
      {
        path: pathFor('admin-gacha'),
        lazy: async () => ({
          Component: (await import('./pages/GachaSettingsPage')).GachaSettingsPage,
        }),
      },
      {
        path: pathFor('admin-lake-notes'),
        lazy: async () => ({
          Component: (await import('./features/lakenotes/LakePeriodsPage')).LakePeriodsPage,
        }),
      },
      {
        path: pathFor('admin-fat-fish'),
        lazy: async () => ({ Component: (await import('./pages/FatFishPage')).FatFishPage }),
      },
      {
        path: pathFor('admin-logs'),
        lazy: async () => ({ Component: (await import('./pages/LogsPage')).LogsPage }),
      },
      {
        path: pathFor('admin-risk-audit'),
        lazy: async () => ({ Component: (await import('./pages/RiskAuditPage')).RiskAuditPage }),
      },
      {
        path: pathFor('admin-economy-audit'),
        lazy: async () => ({
          Component: (await import('./pages/EconomyAuditPage')).EconomyAuditPage,
        }),
      },
      {
        path: pathFor('admin-endpoints'),
        lazy: async () => ({ Component: (await import('./pages/EndpointsPage')).EndpointsPage }),
      },
      {
        path: pathFor('admin-alerts'),
        lazy: async () => ({ Component: (await import('./pages/AlertsPage')).AlertsPage }),
      },
      {
        path: pathFor('admin-settings'),
        lazy: async () => ({ Component: (await import('./pages/SettingsPage')).SettingsPage }),
      },
      {
        path: pathFor('admin-mainstream-channels'),
        lazy: async () => ({
          Component: (await import('./features/operations/MainstreamChannels'))
            .MainstreamChannelsPage,
        }),
      },
      {
        path: pathFor('admin-games'),
        lazy: async () => ({ Component: (await import('./pages/GamesPage')).GamesPage }),
      },
      {
        path: pathFor('admin-whale-haven'),
        lazy: async () => ({ Component: (await import('./pages/WhaleHavenPage')).WhaleHavenPage }),
      },
      {
        path: pathFor('admin-game-companions'),
        lazy: async () => ({ Component: (await import('./pages/CompanionsPage')).CompanionsPage }),
      },
      {
        path: pathFor('admin-game-history'),
        lazy: async () => ({
          Component: (await import('./pages/DuelHistoryPage')).DuelHistoryPage,
        }),
      },
      {
        path: pathFor('admin-blackjack-history'),
        lazy: async () => ({
          Component: (await import('./pages/BlackjackHistoryPage')).BlackjackHistoryPage,
        }),
      },
      {
        path: pathFor('admin-charity'),
        lazy: async () => ({ Component: (await import('./pages/CharityPage')).CharityPage }),
      },
      {
        path: pathFor('admin-endpoint-policies'),
        lazy: async () => ({
          Component: (await import('./pages/EndpointPoliciesPage')).EndpointPoliciesPage,
        }),
      },
      {
        path: pathFor('admin-channel-binding-presets'),
        lazy: async () => ({
          Component: (await import('./pages/ChannelBindingPresetsPage')).ChannelBindingPresetsPage,
        }),
      },
      {
        path: pathFor('admin-activities'),
        lazy: async () => ({ Component: (await import('./pages/ActivitiesPage')).ActivitiesPage }),
      },
      {
        path: pathFor('admin-attendance-history'),
        lazy: async () => ({
          Component: (await import('./pages/AttendanceHistoryPage')).AttendanceHistoryPage,
        }),
      },
      {
        path: pathFor('admin-reports'),
        lazy: async () => ({ Component: (await import('./pages/ReportsPage')).ReportsPage }),
      },
      {
        path: pathFor('admin-report-detail'),
        lazy: async () => ({
          Component: (await import('./pages/ReportDetailPage')).ReportDetailPage,
        }),
      },
      {
        path: pathFor('admin-announcements'),
        lazy: async () => ({
          Component: (await import('./pages/AnnouncementsPage')).AnnouncementsPage,
        }),
      },
      {
        path: pathFor('admin-announcement-detail'),
        lazy: async () => ({
          Component: (await import('./pages/AnnouncementDetailPage')).AnnouncementDetailPage,
        }),
      },
      { path: '*', element: <NotFoundPage station="admin" /> },
    ],
  },
]);
