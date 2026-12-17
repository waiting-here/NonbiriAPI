import { screen, waitFor, within } from '@testing-library/react';
import { managedUserFixture } from '../../../test/fixtures/managedUsers';
import { UserLimitBatch } from './UserLimitBatch';
import { defaultStewardPermissions } from '@shared/operations/stewardPermissions';
import { ApiError } from '@shared/query/http';
import * as managedUsers from '@shared/operations/managedUsers';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { normalizeDeletedAccount } from '@shared/operations/managedUsers';
import { DeletedAccountCard } from './DeletedAccountCard';
import { UserManagement } from './UserManagement';

const deleted = {
  record_id: '42',
  former_user_id: '7',
  discord_id: '123456789012345678',
  snapshot_version: 1,
  registered_at: null,
  deleted_at: 1800000000,
  effective_level: null,
  ban: { state: 'unknown', active_at_deletion: null, reason: null, until: null },
  charity_pause: { state: 'unknown', active_at_deletion: null, reason: null, until: null },
  source: 'unknown',
  actor_user_id: null,
  blacklist_action: 'unknown',
  blacklist_reason_codes: [],
  general_balance: '-2',
  game_balance: null,
  donation_credit: null,
  sketch_paper: null,
  sketch_brush: null,
};

afterEach(() => vi.unstubAllGlobals());

it.each(['admin', 'steward'] as const)(
  'preserves a twenty-digit Discord lookup for %s and rejects a longer paste without dropping the filter',
  async (role) => {
    const fullID = '18446744073709551615';
    const seen: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        );
        seen.push(url);
        return Response.json({
          data: [],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
        });
      }),
    );
    const admin = role === 'admin';
    const view = await renderWithProviders(
      <UserManagement role={role} account="9" scopeReady sessionError={null} />,
      {
        station: admin ? 'admin' : 'user',
        role: admin ? 'admin' : 'level6',
        route: (admin ? '/users?' : '/steward?tab=users&') + 'discord_id=' + fullID,
        locale: 'en',
      },
    );
    await waitFor(() => expect(seen.at(-1)?.searchParams.get('discord_id')).toBe(fullID));
    await view.user.click(screen.getByText(/More filters/));
    const lookup = screen.getByLabelText('Discord ID');
    expect(lookup).toHaveValue(fullID);
    await view.user.type(lookup, '6{Enter}');
    expect(lookup).toHaveValue(fullID + '6');
    expect(lookup).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    expect(seen).toHaveLength(1);
    await view.user.clear(lookup);
    await view.user.type(lookup, '18446744073709551616');
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    await view.user.clear(lookup);
    await view.user.type(lookup, '7{Enter}');
    await waitFor(() => expect(seen.at(-1)?.searchParams.get('discord_id')).toBe('7'));
  },
);

it('shows a former account to a steward without management actions or administrator abort data', async () => {
  const paths: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      paths.push(url.pathname);
      if (url.pathname === '/api/steward/users') {
        expect(url.searchParams.get('account_state')).toBe('all');
        return Response.json({
          data: [{ account_state: 'deleted', deleted }],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
        });
      }
      if (url.pathname === '/api/steward/users/deleted/42') return Response.json(deleted);
      throw new Error(`Unexpected request: ${url.pathname}`);
    }),
  );
  const view = await renderWithProviders(
    <UserManagement role="steward" account="9" scopeReady sessionError={null} />,
    { station: 'user', role: 'level6', route: '/steward?tab=users', locale: 'en' },
  );
  await screen.findByRole('button', { name: 'View' });
  expect(screen.queryByRole('checkbox', { name: 'Select eligible users on this page' })).toBeNull();
  expect(screen.queryByText('Edit selected users’ inference limits')).toBeNull();
  await view.user.click(screen.getByRole('button', { name: 'View' }));
  await screen.findByRole('heading', { name: 'Deleted account' });
  expect(screen.getByText('Former user ID').nextElementSibling).toHaveTextContent('7');
  expect(screen.getAllByText('Unknown').length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: 'Ban' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Unban' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  await waitFor(() => expect(paths).toContain('/api/steward/users/deleted/42'));
  expect(paths).not.toContain('/admin/api/users/deletion-duel-aborts');
});

it('links the exact deletion alert with the administrator list state but hides it from a steward', async () => {
  const account = normalizeDeletedAccount({ ...deleted, discord_id: null, alert_id: '77' });
  const admin = await renderWithProviders(
    <DeletedAccountCard account={account} role="admin" onClose={() => undefined} />,
    {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route: '/users?account_state=deleted&page=3&page_size=50&deleted=42',
    },
  );
  const target = screen.getByRole('link', { name: 'Related alert' });
  const destination = new URL(target.getAttribute('href')!, window.location.origin);
  expect(destination.pathname).toBe('/alerts');
  expect(destination.searchParams.get('alert_id')).toBe('77');
  expect(destination.searchParams.get('return_to')).toBe(
    '/users?account_state=deleted&page=3&page_size=50&deleted=42',
  );
  admin.unmount();
  await renderWithProviders(
    <DeletedAccountCard account={account} role="steward" onClose={() => undefined} />,
    {
      station: 'user',
      role: 'level6',
      locale: 'en',
      route: '/steward?tab=users&deleted=42',
    },
  );
  expect(screen.queryByRole('link', { name: 'Related alert' })).toBeNull();
});

it('distinguishes an incomplete numeric limit from inheritance and applies each steward ceiling', async () => {
  const { limits } = defaultStewardPermissions(5);
  const view = await renderWithProviders(
    <UserLimitBatch
      role="steward"
      users={[managedUserFixture('7')]}
      selected={['7']}
      onSelected={vi.fn()}
      refresh={async () => {}}
      onBusy={vi.fn()}
      loading={false}
      limits={{ ...limits, 'users.rpm_limit_max': '27', 'users.concurrency_limit_max': '0' }}
      blockedInheritedLimits={['global_rpm_limit']}
    />,
    { station: 'user', role: 'level5', locale: 'en' },
  );
  await view.user.click(screen.getByText('Edit selected users’ inference limits'));
  const mode = screen.getByRole('combobox', { name: 'Global RPM per user action' });
  const save = screen.getByRole('button', { name: 'Apply to selected users' });
  expect(within(mode).getByRole('option', { name: 'Inherit default' })).toBeDisabled();
  await view.user.selectOptions(mode, 'set');
  const field = screen.getByRole('textbox', { name: 'Global RPM per user' });
  expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(field).toHaveAccessibleDescription(/whole number from 1 to 27/);
  expect(screen.queryByText(/leave blank for defaults/)).toBeNull();
  expect(save).toBeDisabled();
  await view.user.type(field, '28');
  expect(field).toHaveAttribute('aria-invalid', 'true');
  await view.user.clear(field);
  await view.user.type(field, '27');
  expect(save).toBeEnabled();
  expect(field).not.toHaveAttribute('aria-invalid', 'true');
  const [concurrency] = screen.getAllByRole('combobox', { name: /concurrency.*action/i });
  expect(within(concurrency!).getByRole('option', { name: 'Set a value' })).toBeDisabled();
  await view.user.selectOptions(mode, 'keep');
  const other = screen.getAllByRole('combobox', { name: /RPM.*action/i })[1]!;
  await view.user.selectOptions(other, 'inherit');
  expect(save).toBeEnabled();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('confirms the selected users and limit, then retries only uncertain items with the original key', async () => {
  const users = [managedUserFixture('7'), managedUserFixture('8')];
  const writes = vi
    .spyOn(managedUsers, 'mutateManagedUser')
    .mockResolvedValueOnce(users[0]!)
    .mockRejectedValueOnce(new ApiError('network_error', 'The response was lost.', 0))
    .mockResolvedValueOnce(users[1]!);
  const view = await renderWithProviders(
    <UserLimitBatch
      role="admin"
      users={users}
      selected={['7', '8']}
      onSelected={vi.fn()}
      refresh={async () => {}}
      onBusy={vi.fn()}
      loading={false}
    />,
    { station: 'admin', locale: 'en' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
  await view.user.click(screen.getByText('Edit selected users’ inference limits'));
  await view.user.selectOptions(
    screen.getByRole('combobox', { name: 'Global RPM per user action' }),
    'set',
  );
  await view.user.type(screen.getByRole('textbox', { name: 'Global RPM per user' }), '30');
  await view.user.click(screen.getByRole('button', { name: 'Apply to selected users' }));
  const preview = await screen.findByRole('alertdialog');
  expect(preview).toHaveTextContent('member-7');
  expect(preview).toHaveTextContent('member-8');
  expect(preview).toHaveTextContent('30');
  expect(writes).not.toHaveBeenCalled();
  await view.user.click(within(preview).getByRole('button', { name: 'Apply to selected users' }));
  await screen.findByText(/The result is uncertain/);
  expect(writes.mock.calls.map((call) => call[1])).toEqual(['7', '8']);
  const retry = screen.getByRole('button', { name: /Retry .*users/ });
  await view.user.click(retry);
  await waitFor(() => expect(screen.getAllByText(/Saved/, { selector: 'li' })).toHaveLength(2));
  expect(writes.mock.calls.map((call) => call[1])).toEqual(['7', '8', '8']);
  expect(writes.mock.calls[2]?.slice(0, 4)).toEqual(writes.mock.calls[1]?.slice(0, 4));
});
