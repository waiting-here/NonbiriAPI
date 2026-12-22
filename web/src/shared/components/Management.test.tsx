vi.mock('@shared/components/AsyncLeaveDialog', () => ({ AsyncLeaveDialog: () => null }));
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { UsersPage } from '../../admin/pages/UsersPage';
import { UserDeletion } from '../../admin/pages/UserDeletion';
import { AnnouncementDetailPage } from '../../admin/pages/AnnouncementDetailPage';
import { StewardPage } from '../../user/pages/StewardPage';
import { AnnouncementEditor } from './AnnouncementEditor';
import type { AdminUser } from '../operations/managedUsers';
import { defaultStewardPermissions } from '../operations/stewardPermissions';
import { managedUserFixture as userFixture } from '../../../test/fixtures/managedUsers';

function session(level = 6) {
  const user = userFixture('9', level);
  const fields = Object.fromEntries(
    Object.entries(user).filter(
      ([key]) =>
        ![
          'discord_id',
          'discord_gate_policy',
          'is_admin',
          'banned_reason',
          'level',
          'revision',
        ].includes(key),
    ),
  );
  return {
    user: {
      ...fields,
      avatar: null,
      effective_level: level,
      level_display_name: 'Lv' + level,
      charity_profile_public: false,
      automatic_restrictions: [],
    },
  };
}
const page = (data: unknown[]) => ({
  data,
  next_cursor: null,
  pagination: { page: '1', page_size: 20, total_items: String(data.length), total_pages: '1' },
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
interface Call {
  path: string;
  method: string;
  body: Record<string, unknown>;
  headers: Headers;
}
function install(handler: (call: Call) => unknown | Promise<unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), window.location.origin);
      const call = {
        path: url.pathname + url.search,
        method: init?.method ?? 'GET',
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
        headers: new Headers(init?.headers),
      };
      calls.push(call);
      let body: unknown;
      if (call.path.endsWith('/time-zones'))
        body = { version: 'go1.26.6-zoneinfo', zones: ['UTC'] };
      else if (call.path === '/admin/api/time-context' || call.path === '/api/steward/time-context')
        body = { mode: 'site', offset_minutes: 330 };
      else if (call.method === 'GET' && url.pathname.endsWith('/caller-key'))
        body = {
          user_id: url.pathname.split('/').at(-2),
          generation: '0',
          active: false,
          created_at: null,
          updated_at: 1_800_000_000,
        };
      else body = await handler(call);
      return body instanceof Response ? body : json(body);
    }),
  );
  return calls;
}
function LocationProbe() {
  return <output data-testid="location">{useLocation().search}</output>;
}
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('shared account management', () => {
  it.each([
    { level: 6, read: true, configure: true },
    { level: 5, read: false, configure: true },
    { level: 5, read: true, configure: false },
    { level: 5, read: false, configure: false },
  ])(
    'limits audit threshold access to live grants: $level / $read / $configure',
    async ({ level, read, configure }) => {
      const policy = defaultStewardPermissions(level);
      policy.permissions['risk.read'] = read;
      policy.permissions['risk.configure'] = configure;
      let config = {
        threshold_percent: 80,
        consecutive_minutes: 5,
        shared_ip_hours: 24,
        shared_ip_users: 5,
        user_ip_window_hours: 24,
        user_ip_min_ips: 3,
        revision: 1,
        updated_at: 0,
      };
      const calls = install((call) => {
        if (call.path === '/api/session') {
          const identity = session(level);
          return { user: { ...identity.user, steward_permissions: policy } };
        }
        if (call.path === '/api/steward/abuse-audit/config') {
          if (call.method === 'PUT')
            config = { ...config, ...call.body, revision: config.revision + 1 };
          return config;
        }
        throw new Error('Unexpected request ' + call.path);
      });
      const view = await renderWithProviders(<StewardPage />, {
        station: 'user',
        role: 'user',
        locale: 'en',
        route: '/steward?tab=risk&audit_tab=config' + (!read ? '&audit_user=7' : ''),
      });
      if (!read && !configure) {
        expect(await screen.findByText(view.i18n.t('management.permissions.denied'))).toBeVisible();
        expect(calls.some((call) => call.path.includes('/abuse-audit/'))).toBe(false);
        return;
      }
      const threshold = await screen.findByLabelText('Shared IP identity threshold');
      if (configure) {
        expect(threshold).toBeEnabled();
        fireEvent.change(threshold, { target: { value: '2' } });
        await view.user.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1));
        expect(calls.find((call) => call.method === 'PUT')!.body).toMatchObject({
          revision: 1,
          shared_ip_users: 2,
        });
        if (level === 5) {
          const reads = () =>
            calls.filter(
              (call) => call.path.endsWith('/abuse-audit/config') && call.method === 'GET',
            ).length;
          const beforeRevisionChange = reads();
          policy.revision = '2';
          await act(async () => {
            view.queryClient.setQueryData(['user', 'session'], {
              user: { ...session(level).user, steward_permissions: policy },
            });
          });
          await waitFor(() => expect(reads()).toBeGreaterThan(beforeRevisionChange));
          expect(await screen.findByLabelText('Shared IP identity threshold')).toBeEnabled();
        }
      } else {
        expect(threshold).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
      }
      expect(
        calls
          .filter((call) => call.path.includes('/abuse-audit/'))
          .every((call) => call.path.endsWith('/config')),
      ).toBe(true);
      if (!read)
        expect(screen.queryByRole('tab', { name: 'Account links' })).not.toBeInTheDocument();
    },
  );

  it('clears limit selections when paging and returning to the original page', async () => {
    const first = userFixture('7'),
      second = userFixture('8');
    let releasePage: () => void = () => undefined;
    const nextPage = new Promise<void>((resolve) => {
      releasePage = resolve;
    });
    install(async (call) => {
      if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
      if (call.path.startsWith('/admin/api/users?')) {
        const current = new URL(call.path, 'https://fixture.test').searchParams.get('page') ?? '1';
        if (current === '2') await nextPage;
        return {
          data: current === '1' ? [first] : [second],
          next_cursor: null,
          pagination: { page: current, page_size: 20, total_items: '21', total_pages: '2' },
        };
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<UsersPage />, {
      station: 'admin',
      role: 'admin',
      route: '/users',
      locale: 'en',
    });
    await view.user.click(
      await screen.findByRole('checkbox', { name: 'Select member-7 for limits' }),
    );
    await view.user.click(screen.getByRole('button', { name: 'Next' }));
    await view.user.click(
      screen
        .getByText('Edit selected users’ inference limits', { selector: 'strong' })
        .closest('summary')!,
    );
    expect(
      screen.getByRole('button', { name: 'Select eligible users on this page' }),
    ).toBeDisabled();
    await act(async () => releasePage());
    expect(
      await screen.findByRole('checkbox', { name: 'Select member-8 for limits' }),
    ).not.toBeChecked();
    await view.user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(
      await screen.findByRole('checkbox', { name: 'Select member-7 for limits' }),
    ).not.toBeChecked();
  });

  it('shows read-only profile fields for default level five and saves only the permitted inference limits', async () => {
    let target = {
      ...userFixture('7', 4),
      global_rpm_limit: '80',
      effective_global_rpm_limit: '80',
    };
    const calls = install((call) => {
      if (call.path === '/api/session') return session(5);
      if (call.path.startsWith('/api/steward/users?')) return page([target]);
      if (call.path === '/api/steward/users/7' && call.method === 'GET') return target;
      if (call.path === '/api/steward/users/7' && call.method === 'PATCH') {
        target = {
          ...target,
          ...call.body,
          revision: String(BigInt(target.revision) + 1n),
        } as typeof target;
        return target;
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'level5',
      route: '/steward?tab=users&user=7',
      locale: 'en',
    });
    await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
    expect(screen.getByLabelText('Endpoint limit')).toBeDisabled();
    expect(screen.getByLabelText('Set level')).toBeDisabled();
    expect(screen.getByLabelText('Language')).toBeDisabled();
    expect(screen.getByText(/Current limit: 80/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Global RPM per user'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Light charity RPM'), { target: { value: '40' } });
    fireEvent.change(screen.getByLabelText('Light concurrency'), { target: { value: '20' } });
    await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({
      mode: 'profile',
      expected_revision: '1',
      global_rpm_limit: null,
      light_rpm_limit: '40',
      light_concurrency_limit: '20',
    });
  });

  it.each([
    { id: '7', level: 5, admin: false },
    { id: '7', level: 6, admin: false },
    { id: '9', level: 4, admin: false },
    { id: '7', level: 1, admin: true },
  ])(
    'keeps inference limits read-only for protected target $id/$level/$admin',
    async ({ id, level, admin }) => {
      const target = { ...userFixture(id, level), is_admin: admin };
      install((call) => {
        if (call.path === '/api/session') return session(5);
        if (call.path.startsWith('/api/steward/users?')) return page([target]);
        if (call.path === '/api/steward/users/' + id) return target;
        throw new Error('Unexpected request ' + call.path);
      });
      const view = await renderWithProviders(<StewardPage />, {
        station: 'user',
        role: 'level5',
        route: '/steward?tab=users&user=' + id,
        locale: 'en',
      });
      await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
      expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull();
      expect(screen.queryByLabelText('Light charity RPM')).toBeNull();
      expect(
        screen.queryByRole('checkbox', { name: 'Select member-' + id + ' for limits' }),
      ).toBeNull();
    },
  );

  it('batches only selected users and retries failures with the original request identity', async () => {
    const targets = [userFixture('7'), userFixture('8'), userFixture('10', 6)];
    let failed = true;
    let finishRefresh!: () => void;
    const refresh = new Promise<void>((resolve) => {
      finishRefresh = resolve;
    });
    const calls = install(async (call) => {
      if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
      if (call.path.startsWith('/admin/api/users?')) {
        if (!failed) await refresh;
        return page(targets);
      }
      if (call.path === '/admin/api/users/7' && call.method === 'PATCH')
        return { ...targets[0], revision: '2' };
      if (call.path === '/admin/api/users/8' && call.method === 'PATCH') {
        if (failed) {
          failed = false;
          return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
        }
        return { ...targets[1], revision: '2' };
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<UsersPage />, {
      station: 'admin',
      role: 'admin',
      route: '/users',
      locale: 'en',
    });
    await view.user.click(
      await screen.findByRole('checkbox', { name: 'Select member-7 for limits' }),
    );
    await view.user.click(screen.getByRole('checkbox', { name: 'Select member-8 for limits' }));
    await view.user.click(
      screen
        .getByText('Edit selected users’ inference limits', { selector: 'strong' })
        .closest('summary')!,
    );
    await view.user.selectOptions(screen.getByLabelText('Light charity RPM action'), 'set');
    await view.user.type(screen.getByLabelText('Light charity RPM'), '45');
    await view.user.selectOptions(screen.getByLabelText('Global RPM per user action'), 'inherit');
    await view.user.click(screen.getByRole('button', { name: 'Apply to selected users' }));
    const preview = await screen.findByRole('alertdialog');
    expect(preview).toHaveTextContent('member-7');
    expect(preview).toHaveTextContent('member-8');
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
    await view.user.click(within(preview).getByRole('button', { name: 'Apply to selected users' }));
    await screen.findByRole('button', { name: 'Retry unfinished users' });
    await waitFor(() =>
      expect(calls.filter((c) => c.path.startsWith('/admin/api/users?'))).toHaveLength(2),
    );
    expect(screen.queryByText('Saving selected users…')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry unfinished users' })).toBeDisabled();
    await act(async () => finishRefresh());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retry unfinished users' })).toBeEnabled(),
    );
    await view.user.click(screen.getByRole('button', { name: 'Retry unfinished users' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(3));
    const writes = calls.filter((c) => c.method === 'PATCH');
    expect(writes.map((c) => c.path)).toEqual([
      '/admin/api/users/7',
      '/admin/api/users/8',
      '/admin/api/users/8',
    ]);
    expect(writes[0].body).toEqual({
      mode: 'profile',
      expected_revision: '1',
      global_rpm_limit: null,
      light_rpm_limit: '45',
    });
    expect(writes[2].body).toEqual(writes[1].body);
    expect(writes[2].headers.get('Idempotency-Key')).toBe(writes[1].headers.get('Idempotency-Key'));
  });

  it('validates inherited limits in the single-user and batch forms against the current steward grants', async () => {
    const policy = defaultStewardPermissions(5);
    policy.permissions['users.profile'] = true;
    policy.limits['users.endpoint_limit_max'] = '3';
    policy.limits['users.rpm_limit_max'] = '40';
    const target = {
      ...userFixture(),
      endpoint_limit: '2',
      effective_endpoint_limit: '2',
      light_rpm_limit: '5',
      effective_light_rpm_limit: '5',
    };
    const calls = install((call) => {
      if (call.path === '/api/session')
        return {
          user: {
            ...session(5).user,
            steward_permissions: policy,
            blocked_inherited_limits: ['endpoint_limit', 'rpm_limit', 'light_rpm_limit'],
          },
        };
      if (call.path.startsWith('/api/steward/users?')) return page([target]);
      if (call.path === '/api/steward/users/7' && call.method === 'GET') return target;
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'level5',
      route: '/steward?tab=users',
      locale: 'en',
    });
    await view.user.click(
      (
        await screen.findByText('Edit selected users’ inference limits', { selector: 'strong' })
      ).closest('summary')!,
    );
    const inheritTitle = view.i18n.t('management.users.batchLimitInherit');
    expect(
      within(screen.getByLabelText('Light charity RPM action')).getByRole('option', {
        name: inheritTitle,
      }),
    ).toBeDisabled();
    expect(
      within(screen.getByLabelText('Global RPM per user action')).getByRole('option', {
        name: inheritTitle,
      }),
    ).toBeEnabled();
    await view.user.click(screen.getByRole('button', { name: 'member-7' }));
    await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
    const save = screen.getByRole('button', { name: 'Save settings' });
    const endpoint = screen.getByLabelText('Endpoint limit');
    const light = screen.getByLabelText('Light charity RPM');
    await view.user.clear(endpoint);
    expect(save).toBeDisabled();
    expect(endpoint).toHaveAccessibleDescription(/site default exceeds/);
    await view.user.type(endpoint, '3');
    expect(save).toBeEnabled();
    await view.user.clear(light);
    expect(save).toBeDisabled();
    await view.user.type(light, '40');
    expect(save).toBeEnabled();
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('supports a steward ban with an exact sub-day permission ceiling', async () => {
    const policy = defaultStewardPermissions(5);
    policy.permissions['users.ban_permanent'] = false;
    policy.limits['users.ban_duration_max_seconds'] = '45';
    let target = userFixture();
    const calls = install((call) => {
      if (call.path === '/api/session')
        return { user: { ...session(5).user, steward_permissions: policy } };
      if (call.path.startsWith('/api/steward/users?')) return page([target]);
      if (call.path === '/api/steward/users/7' && call.method === 'GET') return target;
      if (call.path.startsWith('/api/steward/users/7/penalties')) return page([]);
      if (call.path === '/api/steward/users/7/ban' && call.method === 'POST') {
        target = {
          ...target,
          is_banned: true,
          banned_reason: String(call.body.reason),
          revision: '2',
        };
        return new Response(null, { status: 204 });
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'level5',
      route: '/steward?tab=users&user=7',
      locale: 'en',
    });
    await view.user.click(await screen.findByRole('tab', { name: 'Penalties' }));
    await view.user.type(screen.getByLabelText('Reason'), 'Account review');
    const ban = screen.getByRole('button', { name: 'Ban' });
    expect(ban).toBeDisabled();
    const duration = screen.getByRole('textbox', { name: 'Ban duration (seconds)' });
    expect(duration).toHaveAccessibleDescription('Your maximum is 45.');
    expect(screen.queryByRole('option', { name: 'Permanent ban' })).not.toBeInTheDocument();
    await view.user.type(duration, '46');
    expect(duration).toHaveAccessibleDescription('Enter a whole number from 1 to 45.');
    expect(ban).toBeDisabled();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await view.user.clear(duration);
    await view.user.type(duration, '45');
    await view.user.click(ban);
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('45 seconds');
    await view.user.click(within(confirm).getByRole('button', { name: 'Ban user' }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
        duration_seconds: 45,
        reason: 'Account review',
      }),
    );
  });

  it('keeps level-five controls and drafts after permission denials while allowing an authorized ban', async () => {
    const policy = defaultStewardPermissions(5);
    policy.permissions['users.profile'] = true;
    policy.permissions['users.unban'] = true;
    policy.permissions['risk.read'] = true;
    policy.limits['users.endpoint_limit_max'] = '100';
    let target = userFixture('7', 4);
    const calls = install((call) => {
      if (call.path === '/api/session')
        return { user: { ...session(5).user, steward_permissions: policy } };
      if (call.path.startsWith('/api/steward/users?')) return page([target]);
      if (call.path === '/api/steward/users/7' && call.method === 'GET') return target;
      if (
        (call.path === '/api/steward/users/7' && call.method === 'PATCH') ||
        (call.path === '/api/steward/users/7/unban' && call.method === 'POST')
      )
        return json(
          { error: { code: 'steward_permission_denied', message: 'Permission is not granted.' } },
          403,
        );
      if (call.path.startsWith('/api/steward/users/7/penalties')) return page([]);
      if (call.path === '/api/steward/users/7/ban' && call.method === 'POST') {
        target = {
          ...target,
          is_banned: true,
          banned_reason: String(call.body.reason),
          revision: '2',
        };
        return new Response(null, { status: 204 });
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'level5',
      route: '/steward?tab=users&user=7',
      locale: 'en',
    });
    await screen.findByRole('heading', { name: 'member-7' });
    expect(screen.getByRole('tab', { name: 'Users' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Credit adjustment' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Audit IPs for this user' })).toBeVisible();
    await view.user.click(screen.getByRole('tab', { name: 'Limits and level' }));
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    expect(screen.getByLabelText('Light charity RPM')).toBeEnabled();
    const endpointLimit = screen.getByLabelText('Endpoint limit');
    fireEvent.change(endpointLimit, { target: { value: '99' } });
    await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
    await within(screen.getByRole('tabpanel', { name: 'Limits and level' })).findByText(
      view.i18n.t('management.permissions.denied'),
    );
    expect(screen.getByRole('heading', { name: 'member-7' })).toBeVisible();
    expect(endpointLimit).toHaveValue('99');
    expect(target.endpoint_limit).toBeNull();
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
      mode: 'profile',
      expected_revision: '1',
      endpoint_limit: '99',
    });
    await view.user.click(screen.getByRole('tab', { name: 'Penalties' }));
    await view.user.type(screen.getByLabelText('Reason'), 'Account review');
    const ban = screen.getByRole('button', { name: 'Ban' });
    expect(ban).toBeDisabled();
    await view.user.selectOptions(
      screen.getByRole('combobox', { name: 'Ban period' }),
      'permanent',
    );
    await view.user.click(ban);
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('Account review');
    await view.user.click(within(confirm).getByRole('button', { name: 'Permanent ban' }));
    await waitFor(() => expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1));
    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      expected_revision: '1',
      reason: 'Account review',
      duration_seconds: null,
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ban' })).toBeNull());
    await view.user.click(screen.getByRole('button', { name: 'Unban' }));
    await view.user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Unban user' }),
    );
    await waitFor(() =>
      expect(calls.filter((call) => call.path === '/api/steward/users/7/unban')).toHaveLength(1),
    );
    expect(
      await screen.findAllByText(view.i18n.t('management.permissions.denied')),
    ).not.toHaveLength(0);
    await waitFor(() =>
      expect(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Unban user' }),
      ).toBeEnabled(),
    );
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
    );
    expect(calls.find((call) => call.path === '/api/steward/users/7/unban')?.body).toEqual({
      expected_revision: '2',
    });
    expect(target.is_banned).toBe(true);
    expect(screen.getByRole('heading', { name: 'member-7' })).toBeVisible();
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    await view.user.click(screen.getByRole('button', { name: 'Back to list' }));
    await screen.findByRole('button', { name: 'member-7' });
  });

  it.each([
    { id: '7', level: 5, banned: false },
    { id: '7', level: 6, banned: false },
    { id: '9', level: 5, banned: false },
  ])(
    'hides ban writes for a protected trainee target $id/$level/$banned',
    async ({ id, level, banned }) => {
      const target = { ...userFixture(id, level), is_banned: banned };
      install((call) => {
        if (call.path === '/api/session') return session(5);
        if (call.path.startsWith('/api/steward/users?')) return page([target]);
        if (call.path === `/api/steward/users/${id}`) return target;
        if (call.path.startsWith(`/api/steward/users/${id}/penalties`)) return page([]);
        throw new Error('Unexpected request ' + call.path);
      });
      const view = await renderWithProviders(<StewardPage />, {
        station: 'user',
        role: 'level5',
        route: `/steward?tab=users&user=${id}`,
        locale: 'en',
      });
      await view.user.click(await screen.findByRole('tab', { name: 'Penalties' }));
      expect(screen.queryByRole('button', { name: 'Ban' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Unban' })).toBeNull();
      expect(screen.queryByLabelText('Reason')).toBeNull();
    },
  );

  it('saves each administrator Discord access policy and restores it after reopening', async () => {
    let target = userFixture();
    const calls = install((call) => {
      if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
      if (call.path.startsWith('/admin/api/users?')) return page([target]);
      if (call.path === '/admin/api/users/7' && call.method === 'GET') return target;
      if (call.path === '/admin/api/users/7' && call.method === 'PATCH') {
        target = {
          ...target,
          discord_gate_policy: call.body.discord_gate_policy as AdminUser['discord_gate_policy'],
          revision: String(BigInt(target.revision) + 1n),
        };
        return target;
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<UsersPage />, {
      station: 'admin',
      role: 'admin',
      route: '/users?user=7',
    });
    await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
    expect(screen.getByLabelText('Discord access rules')).toHaveValue('inherit');
    expect(
      screen.getByText(
        /next request when ongoing restrictions are enforced, or at the next sign-in/,
      ),
    ).toBeVisible();
    for (const [index, policy] of (['require', 'exempt', 'inherit'] as const).entries()) {
      await view.user.selectOptions(screen.getByLabelText('Discord access rules'), policy);
      await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
      await waitFor(() =>
        expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(index + 1),
      );
      const write = calls.filter((call) => call.method === 'PATCH')[index];
      expect(write.body).toMatchObject({
        mode: 'profile',
        discord_gate_policy: policy,
        expected_revision: String(index + 1),
      });
      expect(write.headers.get('Idempotency-Key')).toBeTruthy();
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled(),
      );
      await view.user.click(screen.getByRole('button', { name: 'Back to list' }));
      await view.user.click(await screen.findByRole('button', { name: 'member-7' }));
      await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
      expect(screen.getByLabelText('Discord access rules')).toHaveValue(policy);
    }
  });

  it.each(['admin', 'steward'] as const)(
    'confirms one credit adjustment and sends nothing on cancel for %s',
    async (role) => {
      const base = role === 'admin' ? '/admin/api/users' : '/api/steward/users';
      let target = userFixture();
      const calls = install((call) => {
        if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
        if (call.path === '/api/session') return session();
        if (call.path.startsWith(base + '?')) return page([target]);
        if (call.path === base + '/7' && call.method === 'GET') return target;
        if (call.path === base + '/7' && call.method === 'PATCH') {
          target = { ...target, balance: '-1.5', revision: '2' };
          return target;
        }
        throw new Error('Unexpected request ' + call.path);
      });
      const view = await renderWithProviders(role === 'admin' ? <UsersPage /> : <StewardPage />, {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'user',
        route: role === 'admin' ? '/users?user=7' : '/steward?tab=users&user=7',
      });
      view.queryClient.setQueryData(
        role === 'admin' ? ['admin', 'session'] : ['user', 'session'],
        role === 'admin' ? { admin: { username: 'fixture-admin' } } : session(),
      );
      await view.user.click(await screen.findByRole('tab', { name: 'Credit adjustment' }));
      const amount = await screen.findByLabelText('Positive amount');
      await view.user.click(
        within(screen.getByRole('radiogroup', { name: 'Direction' })).getByRole('radio', {
          name: 'Decrease',
        }),
      );
      await view.user.type(amount, '1.5');
      await view.user.type(screen.getByLabelText('Reason (required)'), 'Correct duplicate reward');
      await view.user.click(screen.getByRole('button', { name: 'Apply adjustment' }));
      let dialog = screen.getByRole('alertdialog');
      expect(dialog).toHaveTextContent('member-7');
      expect(dialog).toHaveTextContent('General credits');
      expect(dialog).toHaveTextContent('Decrease');
      expect(dialog).toHaveTextContent('1.5');
      expect(dialog).toHaveTextContent('Correct duplicate reward');
      expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
      await view.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
      expect(amount).toHaveValue('1.5');
      await view.user.click(screen.getByRole('button', { name: 'Apply adjustment' }));
      dialog = screen.getByRole('alertdialog');
      await view.user.click(within(dialog).getByRole('button', { name: 'Apply adjustment' }));
      await waitFor(() => expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1));
      const write = calls.find((call) => call.method === 'PATCH')!;
      expect(write.body).toEqual({
        mode: 'economy',
        target: 'balance',
        direction: 'decrease',
        amount: '1.5',
        reason: 'Correct duplicate reward',
        expected_revision: '1',
      });
      expect(write.headers.get('Idempotency-Key')).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(screen.getByText('Saved.')).toBeVisible();
    },
  );
  it.each(['admin', 'steward'] as const)(
    'keeps a credit conflict visible after refreshing the account for %s',
    async (role) => {
      const base = role === 'admin' ? '/admin/api/users' : '/api/steward/users';
      let target = userFixture();
      const calls = install((call) => {
        if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
        if (call.path === '/api/session') return session();
        if (call.path.startsWith(base + '?')) return page([target]);
        if (call.path === base + '/7' && call.method === 'GET') return target;
        if (call.path === base + '/7' && call.method === 'PATCH') {
          if (call.body.expected_revision === '1') {
            target = { ...target, revision: '2' };
            return json({ error: { code: 'conflict', message: 'Current state conflicts.' } }, 409);
          }
          target = { ...target, balance: '1.5', revision: '3' };
          return target;
        }
        throw new Error('Unexpected request ' + call.path);
      });
      const view = await renderWithProviders(role === 'admin' ? <UsersPage /> : <StewardPage />, {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'user',
        route: role === 'admin' ? '/users?user=7' : '/steward?tab=users&user=7',
      });
      await view.user.click(await screen.findByRole('tab', { name: 'Credit adjustment' }));
      await view.user.type(screen.getByLabelText('Positive amount'), '1.5');
      await view.user.type(screen.getByLabelText('Reason (required)'), 'Reward correction');
      await view.user.click(screen.getByRole('button', { name: 'Apply adjustment' }));
      await view.user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Apply adjustment',
        }),
      );
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(screen.getByText(/This adjustment was not applied/)).toBeVisible();
      expect(screen.getByLabelText('Positive amount')).toHaveValue('1.5');
      expect(screen.getByLabelText('Reason (required)')).toHaveValue('Reward correction');
      expect(target.balance).toBe('0');
      expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);

      await view.user.click(screen.getByRole('button', { name: 'Apply adjustment' }));
      await view.user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Apply adjustment',
        }),
      );
      await waitFor(() => expect(screen.getByText('Saved.')).toBeVisible());
      const writes = calls.filter((call) => call.method === 'PATCH');
      expect(writes.map((call) => call.body.expected_revision)).toEqual(['1', '2']);
      expect(writes[1].headers.get('Idempotency-Key')).not.toBe(
        writes[0].headers.get('Idempotency-Key'),
      );
      expect(target.balance).toBe('1.5');
    },
  );

  it('keeps a confirmed adjustment visible when its detail refresh fails', async () => {
    let saved = false;
    const target = userFixture();
    const calls = install((call) => {
      if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
      if (call.path.startsWith('/admin/api/users?')) return page([target]);
      if (call.path === '/admin/api/users/7' && call.method === 'GET')
        return saved
          ? json({ error: { code: 'unavailable', message: 'Refresh unavailable.' } }, 503)
          : target;
      if (call.path === '/admin/api/users/7' && call.method === 'PATCH') {
        saved = true;
        return { ...target, balance: '1', revision: '2' };
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<UsersPage />, {
      station: 'admin',
      role: 'admin',
      route: '/users?user=7',
    });
    await view.user.click(await screen.findByRole('tab', { name: 'Credit adjustment' }));
    await view.user.type(screen.getByLabelText('Positive amount'), '1');
    await view.user.type(screen.getByLabelText('Reason (required)'), 'Reward correction');
    await view.user.click(screen.getByRole('button', { name: 'Apply adjustment' }));
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Apply adjustment',
      }),
    );
    await waitFor(() =>
      expect(screen.getByText('Saved, but the latest version could not be loaded.')).toBeVisible(),
    );
    expect(screen.getByLabelText('Positive amount')).toHaveValue('');
    expect(screen.getAllByRole('button', { name: 'Back to list' })).toHaveLength(1);
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    await view.user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
  });

  it('retries an unknown credit result with its original intent and key after a refreshed revision', async () => {
    let target = userFixture();
    let lostResponse = false;
    const calls = install((call) => {
      if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
      if (call.path.startsWith('/admin/api/users?')) return page([target]);
      if (call.path === '/admin/api/users/7' && call.method === 'GET') return target;
      if (call.path === '/admin/api/users/7' && call.method === 'PATCH') {
        if (!lostResponse) {
          lostResponse = true;
          target = { ...target, balance: '1.5', revision: '2' };
          throw new TypeError('Synthetic lost response');
        }
        return target;
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<UsersPage />, {
      station: 'admin',
      role: 'admin',
      route: '/users?user=7',
    });
    await view.user.click(await screen.findByRole('tab', { name: 'Credit adjustment' }));
    await view.user.type(screen.getByLabelText('Positive amount'), '1.5');
    await view.user.type(screen.getByLabelText('Reason (required)'), 'Reward correction');
    await view.user.click(screen.getByRole('button', { name: 'Apply adjustment' }));
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Apply adjustment',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByText("Couldn't confirm the save")).toBeVisible();
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    await view.user.click(screen.getByRole('button', { name: 'Retry original adjustment' }));
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Retry original adjustment',
      }),
    );
    await waitFor(() => expect(screen.getByText('Saved.')).toBeVisible());
    const writes = calls.filter((call) => call.method === 'PATCH');
    expect(writes).toHaveLength(2);
    expect(writes[1].body).toEqual(writes[0].body);
    expect(writes[1].headers.get('Idempotency-Key')).toBe(writes[0].headers.get('Idempotency-Key'));
    expect(target.balance).toBe('1.5');
  });

  it.each([
    ['admin', 1],
    ['steward', 1],
    ['steward', 5],
  ] as const)(
    'submits canonical nullable limits and rejects invalid input for %s managing level %i',
    async (role, targetLevel) => {
      const base = role === 'admin' ? '/admin/api/users' : '/api/steward/users';
      let target = userFixture('7', targetLevel);
      const calls = install((call) => {
        if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
        if (call.path === '/api/session') return session();
        if (call.path.startsWith(base + '?')) return page([target]);
        if (call.path === base + '/7' && call.method === 'GET') return target;
        if (call.path === base + '/7' && call.method === 'PATCH') {
          target = { ...target, endpoint_limit: call.body.endpoint_limit as string, revision: '2' };
          return target;
        }
        throw new Error('Unexpected request ' + call.path);
      });
      const view = await renderWithProviders(role === 'admin' ? <UsersPage /> : <StewardPage />, {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'user',
        route: role === 'admin' ? '/users?user=7' : '/steward?tab=users&user=7',
      });
      view.queryClient.setQueryData(
        role === 'admin' ? ['admin', 'session'] : ['user', 'session'],
        role === 'admin' ? { admin: { username: 'fixture-admin' } } : session(),
      );
      await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
      const endpoint = await screen.findByLabelText('Endpoint limit');
      const rpm = screen.getByLabelText('Heavy charity RPM');
      const concurrency = screen.getByLabelText('Heavy concurrency');
      const save = screen.getByRole('button', { name: 'Save settings' });
      fireEvent.change(endpoint, { target: { value: '99' } });
      fireEvent.change(concurrency, { target: { value: '999' } });
      for (const value of ['0', '4097', '1.5', '01']) {
        fireEvent.change(rpm, { target: { value } });
        expect(save).toBeDisabled();
      }
      fireEvent.change(rpm, { target: { value: '' } });
      await view.user.click(save);
      await waitFor(() => expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1));
      const write = calls.find((call) => call.method === 'PATCH')!;
      expect(write.body).toEqual({
        mode: 'profile',
        expected_revision: '1',
        endpoint_limit: '99',
        concurrency_limit: '999',
      });
      expect(write.headers.get('Idempotency-Key')).toBeTruthy();
      if (role === 'steward') {
        expect(screen.queryByLabelText('Discord access rules')).not.toBeInTheDocument();
        expect(write.body).not.toHaveProperty('discord_gate_policy');
        expect(
          within(screen.getByLabelText('Set level')).getByRole('option', { name: '5' }),
        ).toBeEnabled();
        expect(
          within(screen.getByLabelText('Set level')).queryByRole('option', { name: '6' }),
        ).toBeNull();
        expect(
          within(screen.getByRole('radiogroup', { name: 'Target', hidden: true })).queryByRole(
            'radio',
            { name: 'Donor reward', hidden: true },
          ),
        ).toBeNull();
        expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
        expect(calls.every((call) => !call.path.startsWith('/admin/'))).toBe(true);
      }
    },
  );

  it.each([
    ['9', 6],
    ['7', 6],
  ] as const)('keeps steward target %s read only', async (id, level) => {
    const target = userFixture(id, level);
    install((call) => {
      if (call.path === '/api/session') return session();
      if (call.path.startsWith('/api/steward/users?')) return page([target]);
      if (call.path === '/api/steward/users/' + id) return target;
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'user',
      route: '/steward?tab=users&user=' + id,
    });
    await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
    expect(
      await within(screen.getByRole('tabpanel', { name: 'Limits and level' })).findByText(
        /You can view your own and other stewards' accounts here/,
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ban' })).toBeNull();
  });

  it.each(['admin', 'steward'] as const)(
    'keeps separate save results and retries only the failed level request for %s',
    async (role) => {
      const base = role === 'admin' ? '/admin/api/users' : '/api/steward/users';
      let target = userFixture();
      let levelAttempts = 0;
      const calls = install((call) => {
        if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
        if (call.path === '/api/session') return session();
        if (call.path.startsWith(base + '?')) return page([target]);
        if (call.path === base + '/7' && call.method === 'GET') return target;
        if (call.path === base + '/7' && call.method === 'PATCH') {
          if ('level' in call.body) {
            levelAttempts++;
            if (levelAttempts === 1)
              return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
            target = {
              ...target,
              revision: '3',
              level: { ...target.level, manual: 3, effective: 3 },
            };
          } else target = { ...target, endpoint_limit: '99', revision: '2' };
          return target;
        }
        throw new Error('Unexpected request ' + call.path);
      });
      const view = await renderWithProviders(role === 'admin' ? <UsersPage /> : <StewardPage />, {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'user',
        route: role === 'admin' ? '/users?user=7' : '/steward?tab=users&user=7',
      });
      view.queryClient.setQueryData(
        role === 'admin' ? ['admin', 'session'] : ['user', 'session'],
        role === 'admin' ? { admin: { username: 'fixture-admin' } } : session(),
      );
      await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
      fireEvent.change(screen.getByLabelText('Endpoint limit'), { target: { value: '99' } });
      await view.user.selectOptions(screen.getByLabelText('Set level'), '3');
      await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
      await waitFor(() => expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(2));
      const writes = calls.filter((call) => call.method === 'PATCH');
      expect(writes[0].body).toMatchObject({
        mode: 'profile',
        expected_revision: '1',
        endpoint_limit: '99',
      });
      expect(writes[1].body).toEqual({ mode: 'profile', expected_revision: '2', level: 3 });
      expect(writes[0].headers.get('Idempotency-Key')).not.toBe(
        writes[1].headers.get('Idempotency-Key'),
      );
      expect(
        await within(screen.getByRole('region', { name: 'Account settings' })).findByText('Saved.'),
      ).toBeVisible();
      expect(
        await within(screen.getByRole('region', { name: 'Manual level' })).findByText(
          /Couldn't confirm the save/,
        ),
      ).toBeVisible();
      expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
      await view.user.click(
        within(screen.getByRole('region', { name: 'Manual level' })).getByRole('button', {
          name: 'Check again',
        }),
      );
      await waitFor(() => expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(3));
      const retry = calls.filter((call) => call.method === 'PATCH')[2];
      expect(retry.body).toEqual(writes[1].body);
      expect(retry.headers.get('Idempotency-Key')).toBe(writes[1].headers.get('Idempotency-Key'));
      expect(
        calls.filter((call) => call.method === 'PATCH' && 'endpoint_limit' in call.body),
      ).toHaveLength(1);
      await waitFor(() =>
        expect(
          within(screen.getByRole('region', { name: 'Manual level' })).getByText('Saved.'),
        ).toBeVisible(),
      );
    },
  );

  it('keeps both confirmed changes when refreshing the directory fails and retries reads only', async () => {
    let target = userFixture();
    let refreshFails = false;
    let readsCurrent = false;
    const calls = install((call) => {
      if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
      if (call.path.startsWith('/admin/api/users?'))
        return refreshFails
          ? json({ error: { code: 'unavailable', message: 'Directory unavailable' } }, 503)
          : page([target]);
      if (call.path === '/admin/api/users/7' && call.method === 'GET')
        return readsCurrent ? target : userFixture();
      if (call.path === '/admin/api/users/7' && call.method === 'PATCH') {
        refreshFails = true;
        target =
          'level' in call.body
            ? { ...target, revision: '3', level: { ...target.level, manual: 3, effective: 3 } }
            : { ...target, endpoint_limit: '99', revision: '2' };
        return target;
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<UsersPage />, {
      station: 'admin',
      role: 'admin',
      route: '/users?user=7',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
    fireEvent.change(screen.getByLabelText('Endpoint limit'), { target: { value: '99' } });
    await view.user.selectOptions(screen.getByLabelText('Set level'), '3');
    const save = screen.getByRole('button', { name: 'Save settings' });
    await view.user.click(save);
    await waitFor(() => expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(2));
    await waitFor(() => expect(save).toBeDisabled());
    for (const name of ['Account settings', 'Manual level'])
      expect(within(screen.getByRole('region', { name })).getByText(/Saved, but/)).toBeVisible();
    refreshFails = false;
    readsCurrent = true;
    const level = screen.getByRole('region', { name: 'Manual level' });
    await view.user.click(within(level).getAllByRole('button')[0]);
    await waitFor(() => expect(within(level).getByText('Saved.')).toBeVisible());
    expect(save).toBeDisabled();
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(2);
  });

  it('stops the coordinated save before level mutation when the administrator account changes', async () => {
    let resolveProfile!: (value: AdminUser) => void;
    const calls = install(async (call) => {
      if (call.path === '/admin/api/session') return { admin: { username: 'fixture-admin' } };
      if (call.path.startsWith('/admin/api/users?')) return page([userFixture()]);
      if (call.path === '/admin/api/users/7' && call.method === 'GET') return userFixture();
      if (call.method === 'PATCH')
        return new Promise<AdminUser>((resolve) => {
          resolveProfile = resolve;
        });
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<UsersPage />, {
      station: 'admin',
      role: 'admin',
      route: '/users?user=7',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
    fireEvent.change(screen.getByLabelText('Endpoint limit'), { target: { value: '99' } });
    await view.user.selectOptions(screen.getByLabelText('Set level'), '3');
    await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1));
    await act(async () => {
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'second-admin' } });
    });
    await act(async () =>
      resolveProfile({ ...userFixture(), endpoint_limit: '99', revision: '2' }),
    );
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    expect(screen.queryByRole('region', { name: 'Account settings' })).toBeNull();
  });

  it('resets page and selection when effective level changes', async () => {
    const calls = install((call) => {
      if (call.path === '/api/session') return session();
      if (call.path.startsWith('/api/steward/users?')) return page([]);
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(
      <>
        <StewardPage />
        <LocationProbe />
      </>,
      {
        station: 'user',
        role: 'user',
        route: '/steward?tab=users&page=2',
      },
    );
    const level = await screen.findByRole('combobox', { name: 'Level' });
    await view.user.selectOptions(level, '4');
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.path === '/api/steward/users?account_state=all&level=4&page=1&page_size=20',
        ),
      ).toBe(true),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('level=4');
    expect(screen.getByTestId('location')).toHaveTextContent('page=1');
  });

  it('discards the editing view when a mutation discovers demotion', async () => {
    let currentLevel = 6;
    let resume!: () => void;
    const waiting = new Promise<void>((resolve) => {
      resume = resolve;
    });
    install(async (call) => {
      if (call.path === '/api/session') {
        if (currentLevel === 5) await waiting;
        return session(currentLevel);
      }
      if (call.path.startsWith('/api/steward/users?')) return page([userFixture()]);
      if (call.path === '/api/steward/users/7' && call.method === 'GET') return userFixture();
      if (call.method === 'PATCH') {
        currentLevel = 5;
        return json({ error: { code: 'forbidden', message: 'Forbidden' } }, 403);
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'user',
      route: '/steward?tab=users&user=7',
    });
    view.queryClient.setQueryData(['user', 'session'], session());
    await view.user.click(await screen.findByRole('tab', { name: 'Limits and level' }));
    const service = ['user', 'donation-uses', '9', '2', 'steward', ['3']];
    const own = ['user', 'donation-uses', '9', '2', 'owner', ['3']];
    const capacity = ['user', 'diagnostic-capacity', '9'];
    for (const key of [own, service, capacity]) view.queryClient.setQueryData(key, 'cached');
    fireEvent.change(await screen.findByLabelText('Endpoint limit'), { target: { value: '99' } });
    await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull());
    expect(screen.queryByDisplayValue('99')).toBeNull();
    try {
      expect(view.queryClient.getQueryData(service)).toBeUndefined();
      expect(view.queryClient.getQueryData(capacity)).toBeUndefined();
      expect(view.queryClient.getQueryData(own)).toBe('cached');
    } finally {
      await act(async () => resume());
    }
    await waitFor(() =>
      expect(view.queryClient.getQueryData(['user', 'session'])).toMatchObject({
        user: { id: '9', effective_level: 5 },
      }),
    );
  });
});

describe('shared announcement editor', () => {
  it('keeps read-only announcements browsable and follows permission changes on focus', async () => {
    const id = 'ann_' + 'A'.repeat(22);
    const entry = {
      id,
      state: 'draft',
      revision: '1',
      draft: { zh: null, en: { title: 'Fixture notice', body: '<b>Private body</b>' } },
      published: null,
      severity: 'info',
      pinned: false,
      dismissible: true,
      expires_at: null,
      withdrawn_at: null,
      created_at: 1800000000,
      updated_at: 1800000000,
    };
    let manage = false;
    let revision = 1;
    const calls = install((call) => {
      if (call.path === '/api/session') {
        const policy = defaultStewardPermissions(5);
        policy.revision = String(revision);
        policy.permissions['announcements.read'] = true;
        policy.permissions['announcements.manage'] = manage;
        return { user: { ...session(5).user, steward_permissions: policy } };
      }
      if (call.path.startsWith('/api/steward/announcements?')) return page([entry]);
      if (call.path === '/api/steward/announcements/' + id) return entry;
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'user',
      locale: 'en',
      route: '/steward?tab=announcements&state=draft',
    });
    const read = await screen.findByRole('button', { name: 'View' });
    expect(screen.queryByRole('button', { name: 'Create draft' })).toBeNull();
    await view.user.click(read);
    expect(await screen.findByText('<b>Private body</b>')).toBeVisible();
    expect(screen.queryByLabelText('English body')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
    manage = true;
    revision++;
    fireEvent.focus(window);
    await screen.findByLabelText('English body');
    manage = false;
    revision++;
    fireEvent.focus(window);
    expect(await screen.findByText('<b>Private body</b>', { selector: 'dd' })).toBeVisible();
    expect(screen.queryByLabelText('English body')).toBeNull();
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    'checks the separate maintenance grant (%s) and current maintenance state (%s)',
    async (granted, enabled) => {
      const policy = defaultStewardPermissions(5);
      policy.permissions['maintenance.read'] = true;
      policy.permissions['maintenance.enable'] = granted;
      const calls = install((call) => {
        if (call.path === '/api/session')
          return { user: { ...session(5).user, steward_permissions: policy } };
        if (call.path === '/api/steward/maintenance') return { enabled, revision: '1' };
        throw new Error('Unexpected request ' + call.path);
      });
      await renderWithProviders(<StewardPage />, {
        station: 'user',
        role: 'user',
        locale: 'en',
        route: '/steward?tab=maintenance',
      });
      await screen.findByText(enabled ? 'Maintenance on' : 'Maintenance off');
      expect(!!screen.queryByRole('button', { name: 'Enable maintenance' })).toBe(
        granted && !enabled,
      );
      expect(!!screen.queryByLabelText('Reason')).toBe(granted && !enabled);
      expect(screen.queryByRole('button', { name: 'Disable maintenance' })).toBeNull();
      expect(calls.every((call) => call.method === 'GET')).toBe(true);
    },
  );

  it('closes a private announcement draft when a steward is demoted', async () => {
    let currentLevel = 6;
    install((call) => {
      if (call.path === '/api/session') return session(currentLevel);
      if (call.path.startsWith('/api/steward/announcements?')) return page([]);
      if (call.path === '/api/steward/announcements' && call.method === 'POST') {
        currentLevel = 5;
        return json({ error: { code: 'forbidden', message: 'Forbidden' } }, 403);
      }
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'user',
      route: '/steward?tab=announcements',
    });
    view.queryClient.setQueryData(['user', 'session'], session());
    await view.user.click(await screen.findByRole('button', { name: 'Create draft' }));
    await view.user.type(screen.getByRole('textbox', { name: 'English title' }), 'Private update');
    await view.user.type(
      screen.getByRole('textbox', { name: 'English body' }),
      'Draft content for review.',
    );
    await view.user.click(screen.getByRole('button', { name: 'Create private draft' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Create private draft' })).toBeNull(),
    );
    await waitFor(() =>
      expect(view.queryClient.getQueryData(['user', 'session'])).toMatchObject({
        user: { id: '9', effective_level: 5 },
      }),
    );
  });

  it('shows an administrator session error without a disabled-query spinner', async () => {
    const calls = install(() =>
      json({ error: { code: 'unauthorized', message: 'Unauthorized' } }, 401),
    );
    await renderWithProviders(<AnnouncementDetailPage />, { station: 'admin', role: 'admin' });
    expect(await screen.findByRole('heading', { name: 'Sign-in required' })).toBeVisible();
    expect(calls).toHaveLength(1);
  });

  it('uses steward preview, publish and confirmed delete routes', async () => {
    const id = 'ann_' + 'A'.repeat(22);
    const item = {
      id,
      state: 'draft',
      revision: '1',
      draft: { zh: null, en: { title: 'Fixture notice', body: 'Body' } },
      published: null,
      severity: 'info',
      pinned: false,
      dismissible: true,
      expires_at: null,
      withdrawn_at: null,
      created_at: 1_800_000_000,
      updated_at: 1_800_000_000,
    };
    const base = '/api/steward/announcements/' + id;
    const calls = install((call) => {
      if (call.path === base && call.method === 'GET') return item;
      if (call.path === base + '/preview')
        return { rendered_zh: null, rendered_en: '<p>Body</p>', render_profile_version: '1' };
      if (call.path === base + '/publish' || call.method === 'DELETE')
        return new Response(null, { status: 204 });
      throw new Error('Unexpected request ' + call.path);
    });
    const view = await renderWithProviders(
      <AnnouncementEditor
        role="steward"
        canManage
        account="9"
        announcementId={id}
        backTo="/steward?tab=announcements"
      />,
      { station: 'user', role: 'user' },
    );
    view.queryClient.setQueryData(['user', 'session'], session());
    await screen.findByLabelText('English title');
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('heading', { name: 'Publication preview' })).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Publish' }));
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Publish' }),
    );
    await waitFor(() => expect(calls.some((call) => call.path === base + '/publish')).toBe(true));
    await view.user.type(
      screen.getByLabelText('Reason (required for withdraw/delete)'),
      'Retire fixture',
    );
    await view.user.click(screen.getByRole('button', { name: 'Permanently delete' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'DELETE permanently' }),
    );
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'DELETE')?.body).toEqual({
        expected_revision: '1',
        confirmation: 'DELETE',
        reason: 'Retire fixture',
      }),
    );
    expect(calls.every((call) => !call.path.startsWith('/admin/'))).toBe(true);
  });
});

describe('administrator account deletion', () => {
  it('keeps password confirmation inside the dialog and stops after a revision change during elevation', async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const calls = install((call) => {
      if (call.path === '/admin/api/auth/elevate') return pending;
      throw new Error('Unexpected request ' + call.path);
    });
    const refresh = vi.fn(async () => undefined);
    const view = await renderWithProviders(
      <UserDeletion user={userFixture()} refresh={refresh} />,
      { station: 'admin', role: 'admin' },
    );
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = within(screen.getByRole('alertdialog'));
    await view.user.type(dialog.getByLabelText('Administrator password'), 'synthetic-password');
    expect(dialog.queryByRole('textbox')).toBeNull();
    await view.user.click(dialog.getByRole('button', { name: 'Delete user permanently' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    view.rerender(<UserDeletion user={{ ...userFixture(), revision: '2' }} refresh={refresh} />);
    await act(async () => {
      finish(json({ token: 'synthetic-elevation-token', expires_at: 1_900_000_000 }));
      await pending;
    });
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(0);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });
});
