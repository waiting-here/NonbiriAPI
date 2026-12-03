import { Link, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  hasStewardPermission,
  type StewardPermissions,
} from '@shared/operations/stewardPermissions';
import './section-tabs.css';

export interface StewardNavUser {
  effective_level: number;
  is_banned?: boolean;
  steward_permissions?: StewardPermissions;
}

export function StewardWorkspaceNav({ user }: { user: StewardNavUser | null | undefined }) {
  const { t } = useTranslation();
  const location = useLocation();
  if (!user || ![5, 6].includes(user.effective_level) || user.is_banned) return null;

  const { pathname, search } = location;
  const inheritedReturn = (location.state as { returnTo?: string } | null)?.returnTo;
  const moduleState =
    pathname === '/steward'
      ? { returnTo: pathname + search }
      : inheritedReturn
        ? { returnTo: inheritedReturn }
        : undefined;

  const links = [
    {
      to: '/steward',
      label: t('user.steward.title'),
      visible: true,
    },
    {
      to: '/channel-binding-presets',
      label: t('user.steward.workspaceNav.bindingPresets'),
      visible:
        hasStewardPermission(user, 'charity.presets') || pathname === '/channel-binding-presets',
    },
    {
      to: '/steward/endpoints',
      label: t('user.steward.workspaceNav.endpoints'),
      visible: hasStewardPermission(user, 'endpoints.read') || pathname === '/steward/endpoints',
    },
    {
      to: '/endpoint-policies',
      label: t('user.steward.workspaceNav.endpointPolicies'),
      visible:
        hasStewardPermission(user, 'charity.backoff') ||
        hasStewardPermission(user, 'egress.read') ||
        pathname === '/endpoint-policies',
    },
    {
      to: '/steward/ai',
      label: t('user.steward.workspaceNav.ai'),
      visible:
        hasStewardPermission(user, 'ai.chat') ||
        hasStewardPermission(user, 'ai.review.read') ||
        pathname === '/steward/ai',
    },
  ].filter((item) => item.visible);

  if (links.length <= 1) return null;

  return (
    <nav className="nb-section-tabs" aria-label={t('user.steward.workspaceNav.label')}>
      {links.map((item) => {
        const current = pathname === item.to;
        return (
          <Link
            key={item.to}
            to={item.to === '/steward' && inheritedReturn ? inheritedReturn : item.to}
            state={item.to === '/steward' ? undefined : moduleState}
            aria-current={current ? 'page' : undefined}
          >
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
