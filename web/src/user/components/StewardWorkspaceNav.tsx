import { useId, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { Icon } from '@shared/components/Icon';
import { routePath } from '@shared/routing/routeRegistry';
import { useTranslation } from 'react-i18next';
import {
  hasStewardPermission,
  type StewardPermissions,
} from '@shared/operations/stewardPermissions';
import './section-tabs.css';

const routes = {
  center: routePath('user', 'steward'),
  presets: routePath('user', 'channel-binding-presets'),
  endpoints: routePath('user', 'steward-endpoints'),
  policies: routePath('user', 'endpoint-policies'),
  assistant: routePath('user', 'steward-agent'),
};

export interface StewardNavUser {
  effective_level: number;
  is_banned?: boolean;
  steward_permissions?: StewardPermissions;
}

export function StewardWorkspaceNav({ user }: { user: StewardNavUser | null | undefined }) {
  const { t } = useTranslation();
  const location = useLocation();
  const navId = useId();
  const [toolsOpen, setToolsOpen] = useState(false);
  if (!user || ![5, 6].includes(user.effective_level) || user.is_banned) return null;

  const { pathname, search } = location;
  const inheritedReturn = (location.state as { returnTo?: string } | null)?.returnTo;
  const moduleState =
    pathname === routes.center
      ? { returnTo: pathname + search }
      : inheritedReturn
        ? { returnTo: inheritedReturn }
        : undefined;

  const links = [
    {
      to: routes.center,
      label: t('user.steward.title'),
      visible: true,
    },
    {
      to: routes.presets,
      label: t('user.steward.workspaceNav.bindingPresets'),
      visible: hasStewardPermission(user, 'charity.presets') || pathname === routes.presets,
    },
    {
      to: routes.endpoints,
      label: t('user.steward.workspaceNav.endpoints'),
      visible: hasStewardPermission(user, 'endpoints.read') || pathname === routes.endpoints,
    },
    {
      to: routes.policies,
      label: t('user.steward.workspaceNav.endpointPolicies'),
      visible:
        hasStewardPermission(user, 'charity.backoff') ||
        hasStewardPermission(user, 'egress.read') ||
        pathname === routes.policies,
    },
    {
      to: routes.assistant,
      label: t('user.steward.workspaceNav.ai'),
      visible:
        hasStewardPermission(user, 'ai.chat') ||
        hasStewardPermission(user, 'ai.review.read') ||
        pathname === routes.assistant,
    },
  ].filter((item) => item.visible);

  if (links.length <= 1) return null;

  const navigation = (
    <nav id={navId} className="nb-section-tabs" aria-label={t('user.steward.workspaceNav.label')}>
      {links.map((item) => {
        const current = pathname === item.to;
        return (
          <Link
            key={item.to}
            to={item.to === routes.center && inheritedReturn ? inheritedReturn : item.to}
            state={item.to === routes.center ? undefined : moduleState}
            aria-current={current ? 'page' : undefined}
          >
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
  if (pathname !== routes.center) return navigation;
  return (
    <>
      <button
        type="button"
        className="nb-btn nb-btn--secondary nb-btn--sm steward-tools-toggle"
        aria-controls={navId}
        aria-expanded={toolsOpen}
        onClick={() => setToolsOpen((open) => !open)}
      >
        {t('user.steward.workspaceNav.tools')}
        <Icon name={toolsOpen ? 'chevron-down' : 'chevron-right'} />
      </button>
      {navigation}
    </>
  );
}
