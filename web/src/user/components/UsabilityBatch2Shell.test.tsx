import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultStewardPermissions } from '@shared/operations/stewardPermissions';
import { renderWithProviders } from '../../../test/unit/support';
import userEn from '../i18n/en.json';
import { ActiveDebugBanner } from './ActiveDebugBanner';
import { OwnIssuesBanner } from './OwnIssuesBanner';
import { StewardWorkspaceNav } from './StewardWorkspaceNav';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('v1.5.0 usability batch 2 shell components', () => {
  it('shows active debug warning off /debug and confirms before stopping in-flight requests', async () => {
    const stopCalls: { body: unknown }[] = [];
    const accounts: (string | null)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), window.location.origin);
        if (url.pathname.startsWith('/api/debug/'))
          accounts.push(new Headers(init?.headers).get('X-Expected-User-ID'));
        if (url.pathname === '/api/debug/session' && (init?.method ?? 'GET') === 'GET') {
          return new Response(
            JSON.stringify({
              active: true,
              id: 'dbs_' + 'A'.repeat(22),
              generation: '1',
              revision: '4',
              mode: 'live',
              created_at: 1700000000,
              idle_expires_at: 1700000900,
              expires_at: 1700001800,
              inflight_count: 2,
              connected_subscribers: 0,
              last_event_id: null,
              limits: {
                session_bytes: 4_194_304,
                traces: 32,
                events: 128,
                subscribers: 2,
                event_bytes: 524_288,
                trace_bytes: 786_432,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.pathname === '/api/debug/session/stop' && init?.method === 'POST') {
          stopCalls.push({ body: init.body ? JSON.parse(String(init.body)) : null });
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected request: ${url.pathname}`);
      }),
    );

    const view = await renderWithProviders(<ActiveDebugBanner accountId="7" />, {
      station: 'user',
      role: 'user',
      route: '/models',
    });
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '7', username: 'alice', effective_level: 1 },
    });
    expect(await screen.findByText(userEn.user.debug.banner.activeLive)).toBeVisible();
    expect(screen.getByRole('link', { name: userEn.user.debug.banner.openDebug })).toHaveAttribute(
      'href',
      '/debug',
    );
    await view.user.click(screen.getByRole('button', { name: userEn.user.debug.banner.stopNow }));
    expect(screen.getByText(userEn.user.debug.confirm.stopInflightBody)).toBeVisible();
    await view.user.click(
      screen.getByRole('button', { name: userEn.user.debug.confirm.stopAction }),
    );
    await waitFor(() => expect(stopCalls).toHaveLength(1));
    expect(accounts).toEqual(['7', '7']);
    expect(stopCalls[0]?.body).toEqual({
      expected_revision: '4',
      expected_session_id: 'dbs_' + 'A'.repeat(22),
      confirm_inflight: true,
    });
    expect(screen.queryByText(userEn.user.debug.banner.activeLive)).not.toBeInTheDocument();
  });

  it('shows readable single-issue resource label in OwnIssuesBanner', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), window.location.origin);
        if (url.pathname === '/api/issues') {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'iss_' + 'A'.repeat(22),
                  state: 'current',
                  source: 'resource_validator',
                  resource_kind: 'endpoint_key',
                  resource_label: 'OpenRouter · Primary (sk-a…9999)',
                  summary_code: 'credential_invalid',
                  safe_detail: 'auth',
                  deep_link: {
                    route_id: 'endpoint-detail',
                    resource_id: '11',
                    key_id: '21',
                  },
                  first_seen_at: 1700000000,
                  last_seen_at: 1700000100,
                  count: '3',
                  closed_at: null,
                },
              ],
              next_cursor: null,
              projection_incomplete: false,
              pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected request: ${url.pathname}`);
      }),
    );

    await renderWithProviders(<OwnIssuesBanner accountId="7" />, {
      station: 'user',
      role: 'user',
      route: '/endpoints',
    });
    expect(await screen.findByText(/OpenRouter · Primary \(sk-a…9999\)/)).toBeVisible();
    expect(screen.getByRole('link', { name: userEn.user.issues.openResource })).toHaveAttribute(
      'href',
      '/endpoints/11?focus_key_id=21',
    );
  });

  it('filters StewardWorkspaceNav links by live steward permissions', async () => {
    const restricted = defaultStewardPermissions(5);
    restricted.permissions['ai.chat'] = false;
    restricted.permissions['ai.review.read'] = false;
    restricted.permissions['charity.presets'] = true;
    restricted.permissions['endpoints.read'] = false;
    restricted.permissions['charity.backoff'] = true;

    const view = await renderWithProviders(
      <StewardWorkspaceNav user={{ effective_level: 5, steward_permissions: restricted }} />,
      { station: 'user', role: 'user', route: '/endpoint-policies' },
    );
    const nav = screen.getByRole('navigation', { name: userEn.user.steward.workspaceNav.label });
    expect(nav).toBeVisible();
    expect(screen.getByRole('link', { name: userEn.user.steward.title })).toBeVisible();
    expect(
      screen.getByRole('link', { name: userEn.user.steward.workspaceNav.bindingPresets }),
    ).toHaveAttribute('href', '/charity/channel-presets');
    expect(
      screen.getByRole('link', { name: userEn.user.steward.workspaceNav.endpointPolicies }),
    ).toHaveAttribute('aria-current', 'page');
    expect(
      screen.queryByRole('link', { name: userEn.user.steward.workspaceNav.endpoints }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: userEn.user.steward.workspaceNav.ai }),
    ).not.toBeInTheDocument();

    view.unmount();
    await renderWithProviders(<StewardWorkspaceNav user={{ effective_level: 6 }} />, {
      station: 'user',
      role: 'user',
      route: '/steward',
    });
    expect(screen.getAllByRole('link')).toHaveLength(5);
  });
});
