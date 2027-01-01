import { routePath } from '@shared/routing/routeRegistry';

export const USER_PRIVACY_PATH = routePath('user', 'privacy');
export const USER_TERMS_PATH = routePath('user', 'terms');

// The public report is account-sensitive and has its own draft boundary.
const publicReadingPaths = new Set([
  USER_PRIVACY_PATH,
  USER_TERMS_PATH,
  routePath('user', 'maintenance'),
  routePath('user', 'registration-closed'),
]);

export function isPublicReadingPage(pathname: string) {
  return publicReadingPaths.has(pathname);
}
