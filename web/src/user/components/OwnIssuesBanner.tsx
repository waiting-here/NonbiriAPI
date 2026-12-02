import { Link, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { DEFAULT_PAGE_SIZE } from '@shared/operations/usePagePager';
import { useIssuePage } from '../features/operations/issuePage';
import type { Issue } from '../features/operations/data';

const SUMMARY_LABEL_KEYS: Record<Issue['summary_code'], string> = {
  discovery_failed: 'user.issues.summary.discoveryFailed',
  no_routable_binding: 'user.issues.summary.noRoutableBinding',
  credential_invalid: 'user.issues.summary.credentialInvalid',
  configuration_invalid: 'user.issues.summary.configurationInvalid',
};

function issueTargetHref(issue: Issue): string | null {
  if (!issue.deep_link) return null;
  if (issue.deep_link.route_id === 'endpoint-detail') {
    const query = issue.deep_link.key_id
      ? `?${new URLSearchParams({ focus_key_id: issue.deep_link.key_id }).toString()}`
      : '';
    return `/endpoints/${encodeURIComponent(issue.deep_link.resource_id)}${query}`;
  }
  return `/models?model_id=${encodeURIComponent(issue.deep_link.resource_id)}`;
}

export function OwnIssuesBanner({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const location = useLocation();
  const current = useIssuePage(accountId, 'current', '1', DEFAULT_PAGE_SIZE, Boolean(accountId));
  if (
    current.error ||
    current.isPending ||
    current.isPlaceholderData ||
    !current.data ||
    current.data.pagination.total_items === '0'
  ) {
    return null;
  }
  const total = current.data.pagination.total_items;
  const first = current.data.data[0];
  const singleSummary = first
    ? [first.resource_label, t(SUMMARY_LABEL_KEYS[first.summary_code])].filter(Boolean).join(' · ')
    : '';
  const firstHref = total === '1' && first ? issueTargetHref(first) : null;

  const isDetail =
    location.pathname.startsWith('/endpoints/') ||
    (location.pathname === '/models' && new URLSearchParams(location.search).has('model_id'));

  return (
    <div
      className={`user-own-issues-banner${isDetail ? ' user-own-issues-banner--detail' : ''}`}
      role="status"
    >
      <div className="nb-note nb-note--warn user-own-issues-banner__inner">
        <span>
          {total === '1' && singleSummary
            ? t('user.issues.banner.single', { summary: singleSummary })
            : t('user.issues.banner.multiple', { count: total })}
        </span>
        <div className="nb-actions">
          {firstHref ? (
            <Link
              className="nb-btn nb-btn--secondary nb-btn--sm"
              to={firstHref}
              state={{ returnTo: location.pathname + location.search }}
            >
              {t('user.issues.openResource')}
            </Link>
          ) : null}
          <Link className="nb-btn nb-btn--ghost nb-btn--sm" to="/issues">
            {t('user.issues.banner.viewAll')}
          </Link>
        </div>
      </div>
    </div>
  );
}
