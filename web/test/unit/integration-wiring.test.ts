import { describe, expect, test } from 'vitest';
import adminEn from '../../src/admin/i18n/en.json';
import adminZh from '../../src/admin/i18n/zh.json';
import { ADMIN_PRIMARY_NAV as adminNav } from '../../src/admin/navigation';
import { router as adminRouter } from '../../src/admin/routes';
import { USER_PRIMARY_NAV as userNav } from '../../src/user/navigation';
import { router as userRouter } from '../../src/user/routes';

function valueAt(source: unknown, path: string): unknown {
  let current = source;
  for (const segment of path.split('.')) {
    if (!current || typeof current !== 'object' || !(segment in current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function childPaths(router: typeof userRouter): string[] {
  return (router.routes[0]?.children ?? []).map(
    (route) => route.path ?? (route.index ? '(index)' : ''),
  );
}

describe('central route and navigation wiring', () => {
  test('exposes lazy user and admin feature routes in the intended order', () => {
    const userChildren = userRouter.routes[0]?.children ?? [];
    const adminChildren = adminRouter.routes[0]?.children ?? [];
    const userPaths = childPaths(userRouter);
    const adminPaths = adminChildren.map((route) => route.path ?? (route.index ? '(index)' : ''));

    expect(userPaths.indexOf('games')).toBe(userPaths.indexOf('models') + 1);
    expect(userPaths.indexOf('debug')).toBe(userPaths.indexOf('keys') + 1);
    expect(userChildren.find((route) => route.path === 'games')?.lazy).toBeTypeOf('function');
    expect(userChildren.find((route) => route.path === 'activities')?.lazy).toBeTypeOf('function');
    expect(userChildren.find((route) => route.path === 'rewards')?.lazy).toBeTypeOf('function');
    expect(userChildren.find((route) => route.path === 'activities/picture-book')?.lazy).toBeTypeOf(
      'function',
    );
    expect(
      userChildren.find((route) => route.path === 'charity/donations/:donationId')?.lazy,
    ).toBeTypeOf('function');
    expect(userChildren.find((route) => route.path === 'debug')?.lazy).toBeTypeOf('function');
    expect(adminPaths.indexOf('mainstream-channels')).toBe(adminPaths.indexOf('settings') + 1);
    expect(adminPaths.indexOf('games')).toBe(adminPaths.indexOf('mainstream-channels') + 1);
    expect(adminChildren.find((route) => route.path === 'games')?.lazy).toBeTypeOf('function');
    expect(adminChildren.find((route) => route.path === 'mainstream-channels')?.lazy).toBeTypeOf(
      'function',
    );
    for (const path of [
      'rewards',
      'credit-fund',
      'blacklist',
      'inactivity-policy',
      'limited-activities',
      'abuse-audit',
      'economy-audit',
    ]) {
      expect(adminChildren.find((route) => route.path === path)?.lazy).toBeTypeOf('function');
    }

    expect(userNav.map(({ to, key }) => `${to}:${key}`)).toEqual([
      '/:home',
      '/keys:caller-key',
      '/charity:charity',
      '/endpoints:own',
      '/logs:logs',
      '/activities:activities',
      '/games:games',
      '/rewards:rewards',
    ]);
    expect(adminNav.map(({ to, key }) => `${to}:${key}`)).toEqual([
      '/:admin-home',
      '/activity-stats:admin-activity-stats',
      '/economy-audit:admin-economy-audit',
      '/credit-fund:admin-credit-fund',
      '/charity:admin-charity',
      '/mainstream-channels:admin-mainstream-channels',
      '/endpoints:admin-endpoints',
      '/endpoint-policies:admin-endpoint-policies',
      '/users:admin-users',
      '/blacklist:admin-blacklist',
      '/reports:admin-reports',
      '/inactivity-policy:admin-inactivity-policy',
      '/logs:admin-logs',
      '/management-operations:admin-management-operations',
      '/abuse-audit:admin-risk-audit',
      '/alerts:admin-alerts',
      '/activities:admin-activities',
      '/limited-activities:admin-limited-activities',
      '/games:admin-games',
      '/rewards:admin-rewards',
      '/announcements:admin-announcements',
      '/settings:admin-settings',
      '/ai:admin-agent',
    ]);
  });
});

describe('central catalog completeness', () => {
  test('provides the admin Games navigation label in both stations', () => {
    expect(valueAt(adminEn, 'admin.games.nav')).toBe('Games');
    expect(valueAt(adminZh, 'admin.games.nav')).toBe('游戏');
  });
});
