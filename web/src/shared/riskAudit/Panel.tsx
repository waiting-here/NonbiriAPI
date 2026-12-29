import { useEffect, useMemo, useRef, useState } from 'react';
import { revealAfterLayout } from '@shared/operations/useDetailNavigation';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigationType } from 'react-router';
import { queryPath } from '@shared/operations/api';
import { useSearchState } from '@shared/operations/useSearchState';
import { ErrorState, LoadingState, PageHeader, SectionHead } from '@shared/components/States';
import { Fold, Tabs, Note } from '@shared/components/ui';
import { Field } from '@shared/components/ui/Field';
import { isForbidden, isUnauthorized, isStewardPermissionDenied } from '@shared/query/http';
import type { RiskRole } from './api';
import { riskCopy } from './copy';
import { type Scope } from './reviewScope';
import {
  type ReviewWindow,
  taskPrefix,
  clearAccount,
  clearSelection,
  initialWindow,
  validAccount,
} from './auditWindow';
import { Users } from './UsageReview';
import { SharedBrowsers } from './SharedBrowsers';
import { Clients, IPs, UserIPWindows } from './AssociationReview';
import { UserDetail } from './AccountReview';
import { Rules, Configuration, type BanRights } from './RuleWorkspace';
import { Access } from './AccessReview';
import { LivePages } from './LiveResults';
import { reviewReturnPath } from './browserNavigation';
import '@shared/operations/operations.css';
import './audit.css';

type Tab = 'users' | 'ips' | 'user_ips' | 'browsers' | 'clients' | 'rules' | 'config' | 'access';
type PrimaryTab = Exclude<Tab, 'ips' | 'user_ips' | 'browsers'> | 'associations';
function useAuditAuthority(role: RiskRole, scopeKey: string) {
  const client = useQueryClient(),
    [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let revoked = false;
    const matches = (key: readonly unknown[] | undefined) =>
      key?.[0] === 'risk' && key[1] === role && key[2] === scopeKey;
    const inspect = (value: unknown, key: readonly unknown[] | undefined) => {
      if (
        revoked ||
        !matches(key) ||
        (!isForbidden(value) && !isUnauthorized(value) && !isStewardPermissionDenied(value))
      )
        return;
      revoked = true;
      setError(value);
      client.removeQueries({ queryKey: ['risk', role, scopeKey] });
      for (const mutation of client.getMutationCache().getAll())
        if (matches(mutation.options.mutationKey)) client.getMutationCache().remove(mutation);
    };
    const stopQueries = client.getQueryCache().subscribe((event) => {
      if (event.type === 'updated') inspect(event.query.state.error, event.query.queryKey);
    });
    const stopMutations = client.getMutationCache().subscribe((event) => {
      if (event.type === 'updated')
        inspect(event.mutation.state.error, event.mutation.options.mutationKey);
    });
    return () => {
      stopQueries();
      stopMutations();
    };
  }, [client, role, scopeKey]);
  return error;
}
function Lookup({ inspect, c }: { inspect: (id: string) => void; c: Scope['c'] }) {
  const { t } = useTranslation();
  const [id, setId] = useState('');
  const [invalid, setInvalid] = useState(false);
  return (
    <form
      className="review-lookup"
      onSubmit={(e) => {
        e.preventDefault();
        if (!validAccount(id.trim())) {
          setInvalid(true);
          return;
        }
        inspect(id.trim());
      }}
    >
      <Field label={c.user} size="short">
        {(field) => (
          <input
            {...field}
            inputMode="numeric"
            placeholder={c.accessUserPlaceholder}
            value={id}
            required
            aria-invalid={invalid}
            onChange={(e) => {
              setId(e.target.value);
              setInvalid(false);
            }}
          />
        )}
      </Field>
      <button type="submit" className="nb-btn nb-btn--secondary">
        {c.inspect}
      </button>
      {invalid && <small role="alert">{t('common.audit.invalidTargetUser')}</small>}
    </form>
  );
}
type ReviewProps = Omit<Scope, 'c' | 'filters'> & {
  embedded: boolean;
  canConfigure: boolean;
  rights: BanRights;
};

function reviewButtons(root: HTMLElement | null, id: string): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>('[data-review-id]')).filter(
    (el) => el.dataset.reviewId === id,
  );
}
function RiskBody({ canConfigure, rights, embedded, ...permissions }: ReviewProps) {
  const { role, scopeKey, canRead, canManage, canReadAccess, canReadUsers } = permissions;
  const authorityError = useAuditAuthority(role, scopeKey);
  const { t } = useTranslation();
  const c = riskCopy(t);
  const [params, setParams] = useSearchState();
  const location = useLocation();
  const returnTo = reviewReturnPath(location.state, role);
  const filters = useMemo(() => initialWindow(params), [params]);
  const scope: Scope = { ...permissions, c, filters };
  const tabs: PrimaryTab[] = [];
  if (canRead) tabs.push('users', 'associations', 'clients');
  if (canReadAccess) tabs.push('access');
  if (canRead) tabs.push('rules');
  if (canRead || canConfigure) tabs.push('config');
  const associationTabs: Tab[] = canManage ? ['browsers', 'ips', 'user_ips'] : ['browsers', 'ips'];
  const requested = params.get('audit_tab') ?? '';
  const tab: Tab =
    canRead && associationTabs.includes(requested as Tab)
      ? (requested as Tab)
      : requested !== 'associations' && tabs.includes(requested as PrimaryTab)
        ? (requested as Tab)
        : canRead
          ? 'users'
          : canReadAccess
            ? 'access'
            : 'config';
  const associationTab = associationTabs.includes(tab);
  const selectedUser = canRead ? params.get('audit_user') : null;
  const ipUser = tab === 'user_ips' ? (params.get('audit_ip_user') ?? undefined) : undefined;
  const panel = useRef<HTMLDivElement>(null);
  const entry = useRef<HTMLDivElement>(null);
  const navigation = useNavigationType();
  const focus = useRef<{
    id: string;
    tab: Tab;
    offset: number | 'lookup';
    returning?: boolean;
  } | null>(null);
  function selectTab(value: Tab) {
    focus.current = null;
    setParams(
      (previous) => {
        const p = new URLSearchParams(previous);
        clearAccount(p);
        p.set('audit_tab', value);
        if (value !== 'clients') p.delete('audit_model');
        if (value === 'user_ips' && p.has('audit_ip_user')) {
          p.delete('audit_ip_user');
          clearSelection(p, 'user_ips');
        }
        return p;
      },
      { state: null },
    );
  }
  const inspect = (id: string, trigger: HTMLButtonElement | 'lookup', period?: ReviewWindow) => {
    focus.current = {
      id,
      tab,
      // A pointer activation may leave focus on another occurrence of this account.
      offset:
        trigger === 'lookup'
          ? 'lookup'
          : Math.max(0, reviewButtons(panel.current, id).indexOf(trigger)),
    };
    setParams((previous) => {
      const p = new URLSearchParams(previous);
      clearAccount(p);
      if (period?.saved) p.set(taskPrefix[period.saved.kind] + 'scan', period.saved.id);
      p.set('audit_user', id);
      p.set('audit_user_page', '1');
      const range = period ?? (tab === 'browsers' ? initialWindow() : filters);
      if (range.from && range.to) {
        p.set('audit_user_from', String(range.from));
        p.set('audit_user_to', String(range.to));
      } else if (!period && tab !== 'browsers' && filters.lookback_hours) {
        p.set('audit_user_hours', String(filters.lookback_hours));
      }
      p.set('audit_user_kind', String(range.kind ?? 'total'));
      if (range.model) p.set('audit_user_model', String(range.model));
      return p;
    });
  };
  function back() {
    // A link back from a profile or log can remount the panel with only the account URL.
    if (selectedUser && validAccount(selectedUser)) {
      const source = focus.current;
      const offset = source?.id === selectedUser && source.tab === tab ? source.offset : 0;
      focus.current = { id: selectedUser, tab, offset, returning: true };
    }
    setParams((previous) => {
      const p = new URLSearchParams(previous);
      clearAccount(p);
      return p;
    });
  }
  useEffect(() => {
    const root = panel.current;
    const position = focus.current;
    if (!root || selectedUser !== null || !position) return;
    focus.current = null;
    // A related list can contain the same person. Only restore when leaving the detail by Back.
    if (position.tab !== tab || (!position.returning && navigation !== 'POP')) return;
    const offset = position.offset;
    if (offset === 'lookup') {
      const input = entry.current?.querySelector('input');
      if (input) {
        input.focus({ preventScroll: true });
        input.select();
        revealAfterLayout(input, 'center');
      }
      return;
    }
    const restore = () => {
      const buttons = reviewButtons(root, position.id);
      const target = buttons[offset] ?? buttons[0];
      if (!target) return false;
      target.focus({ preventScroll: true });
      revealAfterLayout(target, 'center');
      return true;
    };
    if (restore()) return;
    const observer = new MutationObserver(() => {
      if (restore()) observer.disconnect();
    });
    observer.observe(root, { subtree: true, childList: true });
    const stop = () => observer.disconnect();
    document.addEventListener('focusin', stop, { once: true });
    return () => {
      observer.disconnect();
      document.removeEventListener('focusin', stop);
    };
  }, [selectedUser, tab, navigation]);
  if (authorityError) return <ErrorState error={authorityError} />;
  if (!tabs.length) return null;
  const profileBack =
    ipUser && validAccount(ipUser) && canReadUsers ? (
      <Link
        to={queryPath(role === 'admin' ? '/users' : '/steward', {
          tab: role === 'steward' ? 'users' : undefined,
          user: ipUser,
        })}
      >
        {t('common.audit.backToProfile')}
      </Link>
    ) : null;
  const previous =
    !selectedUser && returnTo && returnTo !== location.pathname + location.search ? (
      <Link to={returnTo}>{t('common.auditReview.backEvidence')}</Link>
    ) : (
      profileBack
    );
  return (
    <div className="page nb-page-stack audit-page">
      {embedded ? (
        <>
          {previous}
          <SectionHead title={c.title} />
        </>
      ) : (
        <PageHeader title={c.title} description={c.description} back={previous ?? undefined} />
      )}
      <Tabs<PrimaryTab>
        className="nb-tabs review-tabs"
        label={c.title}
        value={associationTab ? 'associations' : (tab as PrimaryTab)}
        tabs={tabs.map((value) => ({
          value,
          id: 'risk-audit-tab-' + value,
          label: value === 'associations' ? t('common.audit.associations') : c[value],
        }))}
        onChange={(value) => selectTab(value === 'associations' ? 'browsers' : value)}
        panelId="risk-audit-results"
      />
      {associationTab && !selectedUser && (
        <Tabs<Tab>
          className="nb-tabs review-tabs"
          label={t('common.audit.associations')}
          value={tab}
          tabs={associationTabs.map((value) => ({
            value,
            id: 'risk-audit-tab-' + value,
            label:
              value === 'browsers'
                ? t('common.audit.browsers.tab')
                : value === 'ips'
                  ? c.ips
                  : t('common.audit.userIPsTab'),
          }))}
          onChange={selectTab}
          panelId="risk-audit-results"
        />
      )}
      {tab === 'users' && (
        <div className="review-entry" ref={entry} hidden={selectedUser !== null}>
          <Lookup inspect={(id) => inspect(id, 'lookup')} c={c} />
          <Fold plain className="nb-fold--inline" title={t('common.audit.presentation.basis')}>
            <p>{c.caveat}</p>
            <p>{c.configHelp}</p>
            <p>{c.autoBanHelp}</p>
          </Fold>
        </div>
      )}
      <div
        ref={panel}
        role="tabpanel"
        id="risk-audit-results"
        aria-labelledby={
          'risk-audit-tab-' + (associationTab && selectedUser ? 'associations' : tab)
        }
        tabIndex={0}
      >
        {selectedUser !== null ? (
          validAccount(selectedUser) ? (
            <UserDetail key={selectedUser} {...scope} userID={selectedUser} back={back} />
          ) : (
            <Note tone="bad">
              {t('common.audit.invalidTargetUser')}{' '}
              <button className="nb-btn nb-btn--secondary" onClick={back}>
                {c.back}
              </button>
            </Note>
          )
        ) : tab === 'users' ? (
          <Users {...scope} inspect={inspect} />
        ) : tab === 'ips' ? (
          <IPs {...scope} inspect={inspect} />
        ) : tab === 'user_ips' ? (
          <>
            {ipUser !== undefined && (
              <button
                type="button"
                className="nb-btn nb-btn--secondary nb-btn--sm review-show-site"
                onClick={() => selectTab('user_ips')}
              >
                {t('common.auditReview.wholeSite')}
              </button>
            )}
            <UserIPWindows key={ipUser ?? 'all'} {...scope} userID={ipUser} inspect={inspect} />
          </>
        ) : tab === 'browsers' ? (
          <SharedBrowsers role={role} scopeKey={scopeKey} inspect={inspect} />
        ) : tab === 'clients' ? (
          <Clients {...scope} inspect={inspect} />
        ) : tab === 'rules' ? (
          <Rules {...scope} rights={rights} />
        ) : tab === 'config' ? (
          <Configuration {...scope} canConfigure={canConfigure} />
        ) : (
          <Access {...scope} inspect={inspect} />
        )}
      </div>
    </div>
  );
}
export function RiskAuditPanel({
  role,
  scopeKey,
  enabled = true,
  embedded = false,
  canRead = role === 'admin',
  canManage = role === 'admin',
  canConfigure = role === 'admin',
  canReadUsers = role === 'admin',
  canReadLogs = role === 'admin',
  canReadAccess = role === 'admin',
  rights = {
    allowed: role === 'admin',
    permanent: role === 'admin',
    maxSeconds: role === 'admin' ? 315360000 : 0,
  },
}: Pick<ReviewProps, 'role' | 'scopeKey'> & Partial<ReviewProps> & { enabled?: boolean }) {
  if (!enabled || !scopeKey) return <LoadingState />;
  return (
    <LivePages key={role + '/' + scopeKey}>
      <RiskBody
        role={role}
        scopeKey={scopeKey}
        embedded={embedded}
        canRead={canRead}
        canConfigure={canConfigure}
        canManage={canRead && canManage}
        canReadAccess={canReadAccess}
        canReadUsers={canReadUsers}
        canReadLogs={canReadLogs}
        rights={rights}
      />
    </LivePages>
  );
}
