import { act, screen, waitFor, within } from '@testing-library/react';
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
  const displayed = () => mode.parentElement?.querySelector('.nb-wrapping-select__label');
  expect(displayed()).toHaveTextContent('No change');
  expect(within(mode).getByRole('option', { name: 'Inherit default' })).toBeDisabled();
  await view.user.selectOptions(mode, 'set');
  expect(displayed()).toHaveTextContent('Set a value');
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

async function applyTwoLimits(failure: 'lost' | 'conflict' | 'refresh' | 'page') {
  const initial = ['7', '8'].map((id) => ({ ...managedUserFixture(id), username: 'Shared name' }));
  const other = [{ ...managedUserFixture('21'), username: 'Shared name' }];
  const refreshed = initial.map((u, i) => ({
    ...u,
    revision: '2',
    global_rpm_limit: failure === 'conflict' && i === 1 ? '65' : '63',
    effective_global_rpm_limit: failure === 'conflict' && i === 1 ? '65' : '63',
  }));
  const writes = vi.spyOn(managedUsers, 'mutateManagedUser').mockResolvedValueOnce(refreshed[0]!);
  if (failure === 'conflict')
    writes.mockRejectedValueOnce(new ApiError('conflict', 'Already edited', 409));
  else if (failure === 'refresh') writes.mockResolvedValueOnce(refreshed[1]!);
  else writes.mockRejectedValueOnce(new ApiError('network_error', 'The response was lost.', 0));
  writes.mockResolvedValue(refreshed[1]!);
  let failedReads = 0;
  const reads = vi
    .spyOn(managedUsers, 'getManagedAccountsPage')
    .mockImplementation(async (_role, _state, _banned, _query, _level, page, page_size) => {
      if (
        writes.mock.calls.length === 2 &&
        (failure === 'lost' || failure === 'refresh') &&
        !failedReads++
      ) {
        throw new ApiError('unavailable', 'Refresh interrupted.', 503);
      }
      const rows = page === '2' ? other : writes.mock.calls.length ? refreshed : initial;
      return {
        data: rows.map((user) => ({ account_state: 'active' as const, user })),
        pagination: { page, page_size, total_items: '21', total_pages: '2' },
        next_cursor: null,
      };
    });
  const view = await renderWithProviders(
    <UserManagement role="admin" account="fixture-admin" scopeReady sessionError={null} />,
    { station: 'admin', role: 'admin', locale: 'en', route: '/users' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
  const all = await screen.findByRole('checkbox', { name: 'Select eligible users on this page' });
  await view.user.click(all);
  await view.user.click(screen.getByText('Edit selected users’ inference limits'));
  await view.user.selectOptions(
    screen.getByRole('combobox', { name: 'Global RPM per user action' }),
    'set',
  );
  await view.user.type(screen.getByRole('textbox', { name: 'Global RPM per user' }), '63');
  await view.user.click(screen.getByRole('button', { name: 'Apply to selected users' }));
  const preview = await screen.findByRole('alertdialog');
  const names = within(preview).getAllByRole('listitem');
  expect(names).toHaveLength(2);
  for (const [n, id] of ['7', '8'].entries())
    expect(names[n]).toHaveTextContent('Shared name · ' + id);
  await view.user.click(within(preview).getByRole('button', { name: 'Apply to selected users' }));
  await waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(1));
  await waitFor(() => expect(screen.queryByText(/Saving selected users/)).toBeNull());
  return { view, writes, reads };
}

it('retains the original uncertain user after the list refresh fails', async () => {
  const { view, writes } = await applyTwoLimits('lost');
  const retry = await screen.findByRole('button', { name: /Retry .*users/ });
  expect(retry).toBeEnabled();
  const report = screen.getByRole('list', { name: 'Last bulk edit' });
  const rows = within(report).getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('Shared name · #7 · Saved');
  expect(rows[1]).toHaveTextContent('Shared name · #8');
  expect(report).toHaveTextContent(/result is uncertain/i);
  await view.user.click(retry);
  await waitFor(() =>
    expect(within(report).getAllByText(/Saved/, { selector: 'li' })).toHaveLength(2),
  );
  expect(writes.mock.calls.map((call) => call[1])).toEqual(['7', '8', '8']);
  expect(writes.mock.calls[2]!.slice(0, 4)).toEqual(writes.mock.calls[1]!.slice(0, 4));
});

it('keeps an unfinished bulk edit separate from the next page and its selection', async () => {
  const { view, writes } = await applyTwoLimits('page');
  const next = await screen.findByRole('button', { name: 'Next' });
  await waitFor(() => expect(next).toBeEnabled());
  await view.user.click(next);
  const other = await screen.findByRole('checkbox', { name: /Shared name/, description: /#21/ });
  expect(other).not.toBeChecked();
  await view.user.click(other);
  const retry = await screen.findByRole('button', { name: /Retry .*users/ });
  await view.user.click(retry);
  await waitFor(() => expect(writes).toHaveBeenCalledTimes(3));
  expect(writes.mock.calls.map((call) => call[1])).toEqual(['7', '8', '8']);
  expect(writes.mock.calls[2]!.slice(0, 4)).toEqual(writes.mock.calls[1]!.slice(0, 4));
  await view.user.click(await screen.findByRole('button', { name: 'Start a new edit' }));
  expect(other).toBeChecked();
});

it('reads after a confirmed bulk edit without repeating either write', async () => {
  const { view, writes, reads } = await applyTwoLimits('refresh');
  const report = await screen.findByRole('list', { name: 'Last bulk edit' });
  expect(within(report).getAllByText(/Saved/, { selector: 'li' })).toHaveLength(2);
  expect(screen.queryByRole('button', { name: /Retry .*users/ })).toBeNull();
  const reload = screen.getByRole('button', { name: 'Reload user list' });
  await view.user.click(reload);
  await waitFor(() => expect(reads).toHaveBeenCalledTimes(3));
  expect(writes).toHaveBeenCalledTimes(2);
  expect(
    await screen.findByRole('checkbox', { name: 'Select eligible users on this page' }),
  ).toBeVisible();
  expect(report).toBeVisible();
});

it('requires a new review when a user revision changed instead of replaying a rejected patch', async () => {
  const { view, writes } = await applyTwoLimits('conflict');
  const report = await screen.findByRole('list', { name: 'Last bulk edit' });
  expect(screen.queryByRole('button', { name: /Retry .*users/ })).toBeNull();
  expect(report).toHaveTextContent('65');
  expect(report).toHaveTextContent('63');
  await view.user.click(screen.getByRole('button', { name: 'Start a new edit' }));
  const kept = await screen.findByRole('checkbox', { name: /Shared name/, description: /#8/ });
  expect(kept).toBeChecked();
  expect(
    screen.getByRole('checkbox', { name: /Shared name/, description: /#7/ }),
  ).not.toBeChecked();
  expect(writes).toHaveBeenCalledTimes(2);
  await view.user.click(screen.getByRole('button', { name: 'Apply to selected users' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getAllByRole('listitem')).toHaveLength(1);
  await view.user.click(within(dialog).getByRole('button', { name: 'Apply to selected users' }));
  await waitFor(() => expect(writes).toHaveBeenCalledTimes(3));
  expect(writes.mock.calls[2]![1]).toBe('8');
  expect(writes.mock.calls[2]![2]).toMatchObject({
    expected_revision: '2',
    global_rpm_limit: '63',
  });
  expect(writes.mock.calls[2]![3]).not.toBe(writes.mock.calls[1]![3]);
});

it('drops a pending bulk report when the current account changes', async () => {
  const { view, writes } = await applyTwoLimits('page');
  const retry = await screen.findByRole('button', { name: 'Retry unfinished users' });
  const leave = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(leave);
  expect(leave.defaultPrevented).toBe(true);
  await view.user.click(screen.getByRole('button', { name: 'Start a new edit' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent(/results are still uncertain/);
  await view.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(retry).toBeVisible();
  await act(async () => {
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'another-fixture' } });
  });
  expect(screen.queryByRole('list', { name: 'Last bulk edit' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry unfinished users' })).toBeNull();
  expect(writes).toHaveBeenCalledTimes(2);
});

it('hides the old user rows when a new search is loading while retaining them only for page turns', async () => {
  let release!: () => void;
  const ready = new Promise<void>((done) => {
    release = done;
  });
  const reads = vi
    .spyOn(managedUsers, 'getManagedAccountsPage')
    .mockImplementation(async (_role, _state, _banned, query, _level, page, page_size) => {
      if (query) await ready;
      return {
        data: [{ account_state: 'active' as const, user: managedUserFixture(query ? '8' : '7') }],
        pagination: { page, page_size, total_items: '1', total_pages: '1' },
        next_cursor: null,
      };
    });
  const view = await renderWithProviders(
    <UserManagement role="admin" account="fixture-admin" scopeReady sessionError={null} />,
    { station: 'admin', role: 'admin', locale: 'en', route: '/users' },
  );
  const first = await screen.findByRole('checkbox', { name: 'Select member-7 for limits' });
  await view.user.click(first);
  const field = screen.getByLabelText('Search by username or Discord ID');
  await view.user.type(field, 'member-8{Enter}');
  await waitFor(() => expect(reads.mock.calls.at(-1)?.[3]).toBe('member-8'));
  try {
    expect(screen.queryByRole('checkbox', { name: 'Select member-7 for limits' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'member-7' })).toBeNull();
  } finally {
    await act(async () => release());
  }
  expect(
    await screen.findByRole('checkbox', { name: 'Select member-8 for limits' }),
  ).not.toBeChecked();
});

it.each(['admin', 'steward'] as const)(
  'applies the displayed user ID with the next %s choice, without exposing the previous selection',
  async (role) => {
    const reads: URL[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      reads.push(url);
      const id = url.searchParams.get('user_id')!;
      return Response.json({
        data: [{ account_state: 'active', ...managedUserFixture(id), discord_id: '123' }],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
      });
    });
    const admin = role === 'admin';
    const { user } = await renderWithProviders(
      <UserManagement role={role} account="9" scopeReady sessionError={null} />,
      {
        station: admin ? 'admin' : 'user',
        role: admin ? 'admin' : 'level6',
        locale: 'en',
        route: admin ? '/users?user_id=42' : '/steward?tab=users&user_id=42',
      },
    );
    await user.click(await screen.findByRole('checkbox', { name: 'Select member-42 for limits' }));
    expect(screen.getByText('#42 · 123')).toBeInTheDocument();
    await user.click(screen.getByText(/More filters/));
    const field = screen.getByLabelText('User ID');
    await user.clear(field);
    await user.type(field, '43');
    expect(screen.queryByRole('checkbox', { name: /member-42/ })).toBeNull();
    expect(screen.getByText('Edit selected users’ inference limits')).not.toBeVisible();
    expect(reads).toHaveLength(1);
    await user.clear(field);
    await user.type(field, '42');
    expect(screen.getByRole('checkbox', { name: /member-42/ })).toBeChecked();
    await user.clear(field);
    await user.type(field, '43');
    await user.type(screen.getByRole('searchbox'), ' member- ');
    await user.selectOptions(screen.getByLabelText('Level'), '1');
    expect(await screen.findByRole('checkbox', { name: /member-43/ })).not.toBeChecked();
    expect(reads).toHaveLength(2);
    expect(Object.fromEntries(reads[1]!.searchParams)).toMatchObject({
      level: '1',
      q: 'member-',
      user_id: '43',
      page: '1',
    });
  },
);

it('requires explicit corrections to ambiguous user links before querying or opening either account', async () => {
  const reads: URL[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      window.location.origin,
    );
    reads.push(url);
    return Response.json({
      data: [],
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
    });
  });
  const { user } = await renderWithProviders(
    <UserManagement role="admin" account="admin" scopeReady sessionError={null} />,
    {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route:
        '/users?user=42&deleted=43&user_id=7&user_id=8&level=9&is_banned=true&is_banned=false&account_state=active&discord_id=123',
    },
  );
  expect(await screen.findByText(/does not identify a single account/)).toBeVisible();
  const ban = screen.getByLabelText('Ban status');
  expect(ban).toHaveAttribute('aria-invalid', 'true');
  await user.selectOptions(ban, '');
  expect(ban).toHaveValue('');
  await user.selectOptions(screen.getByLabelText('Level'), '3');
  expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
  expect(reads).toHaveLength(0);
  await user.type(screen.getByLabelText('User ID'), '9{Enter}');
  await waitFor(() => expect(reads).toHaveLength(1));
  expect(reads[0]!.pathname).toBe('/admin/api/users');
  expect(Object.fromEntries(reads[0]!.searchParams)).toMatchObject({
    account_state: 'active',
    user_id: '9',
    discord_id: '123',
    level: '3',
  });
  expect(reads[0]!.searchParams.has('is_banned')).toBe(false);
  expect(screen.queryByText(/does not identify a single account/)).toBeNull();
});

it.each(['user=42&user=43', 'deleted=1&deleted=2', 'user=42&deleted=1', 'user=42&user_id=43'])(
  'does not auto-open ambiguous detail %s on an otherwise valid list',
  async (params) => {
    const reads: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      reads.push(url.pathname);
      return Response.json({
        data: [],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
      });
    });
    const { user } = await renderWithProviders(
      <UserManagement role="admin" account="admin" scopeReady sessionError={null} />,
      {
        station: 'admin',
        role: 'admin',
        locale: 'en',
        route: '/users?' + params,
      },
    );
    await user.click(await screen.findByRole('button', { name: 'Clear account selection' }));
    await waitFor(() =>
      expect(screen.queryByText(/does not identify a single account/)).toBeNull(),
    );
    expect(reads).toEqual(['/admin/api/users']);
  },
);
