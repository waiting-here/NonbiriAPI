import {
  ADMIN_ROUTE_DESCRIPTORS,
  requiredRouteById,
  type RouteDescriptor,
} from '@shared/routing/routeRegistry';
import type { IconName } from '@shared/components/Icon';
import { moduleNames, searchTerms } from './features/games/directoryIndex';
import type { CopyKey } from '@shared/i18n/useRegisteredCopy';

export interface NavItem {
  to: string;
  key: string;
  end?: boolean;
  icon?: IconName;
  labelKey?: string;
  fallbackLabelKey?: string;
  group: AdminNavGroupKey;
}

/** Sidebar groups, top to bottom. */
export const ADMIN_NAV_GROUPS = [
  'overview',
  'services',
  'users',
  'records',
  'activities',
  'system',
] as const;

export type AdminNavGroupKey = (typeof ADMIN_NAV_GROUPS)[number];

/**
 * Entries per group, most frequently used first. Every navigable admin route must appear
 * exactly once; the registry still owns paths, labels and icons.
 */
const ADMIN_NAV_ORDER: Record<AdminNavGroupKey, readonly string[]> = {
  overview: ['admin-home', 'admin-activity-stats', 'admin-economy-audit', 'admin-credit-fund'],
  services: [
    'admin-charity',
    'admin-mainstream-channels',
    'admin-endpoints',
    'admin-endpoint-policies',
  ],
  users: ['admin-users', 'admin-blacklist', 'admin-reports', 'admin-inactivity-policy'],
  records: ['admin-logs', 'admin-management-operations', 'admin-risk-audit', 'admin-alerts'],
  activities: [
    'admin-activities',
    'admin-limited-activities',
    'admin-games',
    'admin-rewards',
    'admin-announcements',
  ],
  system: ['admin-settings', 'admin-agent'],
};

const toNavItem = (route: RouteDescriptor, group: AdminNavGroupKey): NavItem => ({
  to: route.path,
  key: route.id,
  end: route.end,
  icon: route.icon,
  labelKey: route.labelKey,
  fallbackLabelKey: route.fallbackLabelKey,
  group,
});

export const ADMIN_PRIMARY_NAV: NavItem[] = ADMIN_NAV_GROUPS.flatMap((group) =>
  ADMIN_NAV_ORDER[group].map((id) => toNavItem(requiredRouteById('admin', id), group)),
);

/** Routes marked for navigation that the sidebar order does not place (should stay empty). */
export const UNPLACED_ADMIN_NAV_ROUTES = ADMIN_ROUTE_DESCRIPTORS.filter(
  (route) =>
    'nav' in route && route.nav && !ADMIN_PRIMARY_NAV.some((item) => item.key === route.id),
).map((route) => route.id);

interface SearchPage {
  labelKey: CopyKey;
  routeId?: string;
  search?: string;
  hash?: string;
  keywordKeys?: readonly CopyKey[];
  settings?: boolean;
  terms?: string;
}

/** Search indexes common workspaces with stable URLs, plus terms for their parent pages. */
const SEARCH_PAGES: Partial<
  Record<string, { keywordKeys?: readonly CopyKey[]; subpages?: readonly SearchPage[] }>
> = {
  'admin-activity-stats': { keywordKeys: ['admin.activityStats.keywords'] },
  'admin-users': { keywordKeys: ['admin.navigation.keywords.stewards'] },
  'admin-inactivity-policy': { keywordKeys: ['admin.navigation.keywords.inactivity'] },
  'admin-alerts': {
    keywordKeys: ['admin.navigation.keywords.cleanup'],
    subpages: [
      {
        labelKey: 'admin.navigation.databaseSpace',
        search: 'resolved=false&storage=1',
        keywordKeys: ['admin.navigation.keywords.storage'],
      },
    ],
  },
  'admin-economy-audit': { keywordKeys: ['admin.navigation.keywords.circulation'] },
  'admin-charity': {
    subpages: [
      {
        labelKey: 'admin.charity.donationsTitle',
        search: 'charity_section=donations',
      },
      {
        labelKey: 'admin.charity.modelsTitle',
        search: 'charity_section=models',
        keywordKeys: ['admin.navigation.keywords.modelBindings'],
      },
      {
        labelKey: 'common.operations.charity.sourceGroups',
        search: 'charity_section=sources',
      },
      {
        labelKey: 'common.workflow.templates',
        search: 'charity_section=templates',
        keywordKeys: ['admin.navigation.keywords.priceTemplates'],
      },
      {
        labelKey: 'common.bindingPresets.title',
        routeId: 'admin-channel-binding-presets',
      },
    ],
  },
  'admin-logs': {
    keywordKeys: ['admin.logs.logsTitle', 'logs.workspaceRequests'],
    subpages: [
      {
        labelKey: 'logs.workspaceActivity',
        search: 'log_view=activity',
        keywordKeys: ['admin.navigation.keywords.activityLogs'],
      },
    ],
  },
  'admin-rewards': {
    keywordKeys: ['common.rewards.broadcast', 'admin.navigation.keywords.rewards'],
    subpages: [
      {
        labelKey: 'common.rewards.code',
        search: 'form=code',
        keywordKeys: ['admin.navigation.keywords.codes'],
      },
    ],
  },
  'admin-credit-fund': {
    keywordKeys: ['admin.creditFund.keywords'],
  },
  'admin-settings': {
    subpages: [
      ...(
        [
          'identity',
          'legal',
          'limits',
          'access',
          'economy',
          'charity',
          'abuse',
          'connector',
          'reports',
        ] as const
      ).map((group) => ({
        labelKey: `admin.settings.groups.${group}` as const,
        search: 'group=' + group,
        settings: true,
        keywordKeys:
          group === 'access' ? (['admin.navigation.keywords.access'] as const) : undefined,
      })),
      {
        labelKey: 'admin.settings.groups.activities',
        search: 'group=activities',
        keywordKeys: ['admin.navigation.keywords.artwork'],
      },
      { labelKey: 'admin.settings.maintenanceGroup', search: 'group=maintenance' },
      { labelKey: 'admin.settings.legalHoldGroup', search: 'group=legal-hold' },
    ],
  },
  'admin-activities': {
    keywordKeys: ['admin.navigation.keywords.activities'],
    subpages: [
      { labelKey: 'admin.attendance.title', hash: 'attendance' },
      { labelKey: 'admin.attendance.historyTitle', routeId: 'admin-attendance-history' },
      {
        labelKey: 'admin.audit.gachaStatistics',
        routeId: 'admin-gacha',
        search: 'gacha_view=statistics',
      },
      {
        labelKey: 'admin.audit.gachaShopStatistics',
        routeId: 'admin-gacha',
        search: 'gacha_view=shop-statistics',
      },
      {
        labelKey: 'admin.activities.gacha',
        routeId: 'admin-gacha',
      },
      {
        labelKey: 'admin.navigation.gachaTemplates',
        routeId: 'admin-gacha',
        search: 'gacha_view=presets',
        keywordKeys: ['admin.navigation.keywords.gachaTemplates'],
      },
    ],
  },
  'admin-limited-activities': {
    subpages: [
      {
        labelKey: 'common.limitedActivities.common.pictureBook',
        search: 'activity=picture-book',
      },
      {
        labelKey: 'common.limitedActivities.common.fatFish',
        routeId: 'admin-fat-fish',
      },
    ],
  },
  'admin-games': {
    keywordKeys: ['admin.navigation.keywords.games'],
    subpages: [
      ...moduleNames.map((game) => ({
        labelKey: `admin.activityStats.source_${game}` as const,
        search: 'game=' + game,
        settings: true,
        terms: searchTerms[game],
      })),
      {
        labelKey: 'admin.audit.gameHistory',
        routeId: 'admin-game-history',
        keywordKeys: ['admin.navigation.keywords.gameHistory'],
      },
      {
        labelKey: 'admin.navigation.whaleHaven',
        routeId: 'admin-whale-haven',
        keywordKeys: ['admin.navigation.keywords.whaleHaven'],
      },
      { labelKey: 'common.companion.adminTitle', routeId: 'admin-game-companions' },
      { labelKey: 'admin.lakeNotes.title', routeId: 'admin-lake-notes' },
      { labelKey: 'admin.navigation.blackjackHistory', routeId: 'admin-blackjack-history' },
    ],
  },
};

export interface SearchNavItem extends NavItem {
  parentLabelKey?: string;
  keywordKeys?: readonly CopyKey[];
  settings?: boolean;
  terms?: string;
}

export const ADMIN_SEARCH_NAV: SearchNavItem[] = ADMIN_PRIMARY_NAV.flatMap((parent) => {
  const page = SEARCH_PAGES[parent.key];
  const subpages = (page?.subpages ?? []).map<SearchNavItem>((subpage) => {
    const path = subpage.routeId ? requiredRouteById('admin', subpage.routeId).path : parent.to;
    const to =
      path +
      (subpage.search ? `?${subpage.search}` : '') +
      (subpage.hash ? `#${subpage.hash}` : '');
    return {
      key: to,
      to,
      end: true,
      group: parent.group,
      icon: parent.icon,
      labelKey: subpage.labelKey,
      parentLabelKey: parent.labelKey,
      keywordKeys: subpage.keywordKeys,
      settings: subpage.settings,
      terms: subpage.terms,
    };
  });
  return [{ ...parent, keywordKeys: page?.keywordKeys }, ...subpages];
});
