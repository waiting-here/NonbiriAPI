import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import copy from '../i18n/common/en.json';
import { renderWithProviders } from '../../../test/unit/support';
import { ApiError } from '@shared/query/http';
import { RiskAuditPanel } from './Panel';

const fetchBrowsers = vi.hoisted(() => vi.fn());
const fetchAccounts = vi.hoisted(() => vi.fn());
vi.mock('./browserAPI', () => ({
  getSharedBrowsers: fetchBrowsers,
  getBrowserAccounts: fetchAccounts,
}));

const group = {
  browser_id: 'a'.repeat(52) + 'fe0eaf179ab0',
  users: 103,
  last_added: 1800000300,
  preview: [{ user_id: '42', username: 'Harbor', first_seen: 1800000300, last_seen: 1800003600 }],
  first_seen: 1800000000,
  last_seen: 1800003600,
};

beforeEach(() => {
  fetchBrowsers.mockReset();
  fetchAccounts.mockReset();
  fetchAccounts.mockImplementation((_role: string, _id: string, page: string, size: number) =>
    Promise.resolve({
      can_read_users: true,
      last_added: 1800000300,
      associations:
        page === '6'
          ? [{ user_id: '101', first_seen: 1800000000, last_seen: 1800003600 }]
          : [
              { user_id: '9007199254740993', first_seen: 1800000000, last_seen: 1800003600 },
              { user_id: '7', first_seen: 1800000300, last_seen: 1800003000 },
            ],
      page,
      page_size: size,
      total_items: '103',
      total_pages: String(Math.ceil(103 / size)),
    }),
  );
  fetchBrowsers.mockImplementation((_role: string, page: string, size: number) =>
    Promise.resolve({
      can_read_users: true,
      items: [group],
      page,
      page_size: size,
      total_items: '120',
      total_pages: String(Math.ceil(120 / size)),
    }),
  );
});

it('shows an evidence caveat, preserves account IDs and navigates pages without request-log filters', async () => {
  const view = await renderWithProviders(<RiskAuditPanel role="steward" canRead scopeKey="6" />, {
    station: 'user',
    role: 'level6',
    route: '/steward?tab=risk&audit_tab=browsers&audit_lookback_hours=1&audit_kind=charity',
  });
  expect(await screen.findByRole('heading', { name: 'Browser group fe0eaf179ab0' })).toBeVisible();
  expect(screen.getByText(/does not establish that accounts belong to one person/)).toBeVisible();
  expect(screen.queryByLabelText('Time range')).not.toBeInTheDocument();
  expect(screen.queryByText(group.browser_id)).not.toBeInTheDocument();
  expect(fetchAccounts).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'User 42' })).toBeVisible();
  expect(screen.getByText('Harbor')).toBeVisible();
  expect(screen.getByLabelText('Sort by')).toHaveValue('added');
  await view.user.click(screen.getByText('View linked accounts'));
  const link = await screen.findByRole('link', { name: 'User 9007199254740993' });
  expect(link).toHaveAttribute('href', '/steward?tab=users&user=9007199254740993');
  const accounts = within(screen.getByRole('group', { name: 'Account pages' }));
  await view.user.click(accounts.getByRole('button', { name: '6' }));
  expect(await screen.findByRole('link', { name: 'User 101' })).toBeVisible();
  expect(screen.getByRole('group', { name: 'View linked accounts' })).toHaveFocus();
  expect(fetchAccounts).toHaveBeenLastCalledWith(
    'steward',
    group.browser_id,
    '6',
    20,
    expect.any(AbortSignal),
  );
  await view.user.click(
    within(screen.getByRole('group', { name: 'Browser group pages' })).getByRole('button', {
      name: 'Next',
    }),
  );
  await waitFor(() =>
    expect(fetchBrowsers).toHaveBeenLastCalledWith(
      'steward',
      '2',
      20,
      expect.any(AbortSignal),
      expect.any(Object),
    ),
  );
  expect(await screen.findByRole('heading', { name: 'Browser group fe0eaf179ab0' })).toBeVisible();
  expect(screen.getByRole('group', { name: 'Accounts sharing a browser' })).toHaveFocus();
  expect(screen.queryByRole('link', { name: 'User 9007199254740993' })).not.toBeInTheDocument();
  await view.user.selectOptions(screen.getByLabelText('Items per page'), '50');
  await waitFor(() =>
    expect(fetchBrowsers).toHaveBeenLastCalledWith(
      'steward',
      '1',
      50,
      expect.any(AbortSignal),
      expect.any(Object),
    ),
  );
});

it('opens the selected member page directly and checks the actual ID on every page', async () => {
  fetchBrowsers.mockResolvedValue({
    can_read_users: true,
    items: [{ ...group, member_position: 103 }],
    page: '1',
    page_size: 20,
    total_items: '1',
    total_pages: '1',
  });
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: '/abuse-audit?audit_tab=browsers&audit_browser_user=101',
  });
  expect(await screen.findByText('Harbor')).toBeVisible();
  await view.user.click(screen.getByText('View linked accounts'));
  const selected = await screen.findByText('Selected account');
  expect(selected.parentElement).toHaveTextContent('User 101');
  expect(screen.queryByText('Harbor')).toBeNull();
  expect(fetchAccounts).toHaveBeenCalledTimes(1);
  expect(fetchAccounts).toHaveBeenCalledWith(
    'admin',
    group.browser_id,
    '6',
    20,
    expect.any(AbortSignal),
  );
  await view.user.click(
    within(screen.getByRole('group', { name: 'Account pages' })).getByRole('button', { name: '1' }),
  );
  await screen.findByText('User 7');
  expect(screen.getByText('Latest member').parentElement).toHaveTextContent('User 7');
  expect(screen.queryByText('Selected account')).toBeNull();
  fetchAccounts.mockResolvedValueOnce({
    can_read_users: true,
    last_added: 1800003600,
    associations: [{ user_id: '333', first_seen: 1800000300, last_seen: 1800003600 }],
    page: '6',
    page_size: 20,
    total_items: '103',
    total_pages: '6',
  });
  await view.user.click(screen.getByRole('button', { name: 'Find account #101' }));
  expect(await screen.findByText(/Account #101 is no longer on this page/)).toBeVisible();
  expect(screen.queryByText('Selected account')).toBeNull();
  expect(screen.queryByText('Latest member')).toBeNull();
});

it('separates an account link from name searches, including IDs above 2^53', async () => {
  const user = '9007199254740993';
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: '/abuse-audit?audit_tab=browsers&audit_browser_user=' + user,
  });
  const applied = () => fetchBrowsers.mock.lastCall?.[4];
  expect(await screen.findByText('Only groups with site user #' + user)).toBeVisible();
  await waitFor(() => expect(applied()?.user_id).toBe(user));
  expect(applied()?.q).toBeUndefined();
  const input = screen.getByRole('searchbox');
  await view.user.type(input, 'Harbor{Enter}');
  await waitFor(() => expect(applied()).toMatchObject({ user_id: user, q: 'Harbor' }));
  await view.user.click(screen.getByRole('button', { name: 'Remove account filter' }));
  await waitFor(() => expect(applied()?.user_id).toBeUndefined());
  expect(applied()?.q).toBe('Harbor');
  const next = screen.getByRole('searchbox');
  await view.user.clear(next);
  await view.user.type(next, user + '{Enter}');
  await view.user.click(
    await screen.findByRole('button', { name: 'Limit to groups with site user #' + user }),
  );
  await waitFor(() => expect(applied()?.user_id).toBe(user));
  expect(applied()?.q).toBeUndefined();
  expect(screen.getByRole('searchbox')).toHaveValue('');
});

it.each(['forbidden', 'steward_permission_denied'])(
  'removes browser associations after %s',
  async (code) => {
    const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
      station: 'admin',
      role: 'admin',
      route: '/abuse-audit?audit_tab=browsers',
    });
    await screen.findByRole('heading', { name: 'Browser group fe0eaf179ab0' });
    await view.user.click(screen.getByText('View linked accounts'));
    expect(await screen.findByRole('link', { name: 'User 7' })).toBeVisible();
    fetchBrowsers.mockRejectedValueOnce(new ApiError(code, 'Audit permission revoked.', 403));
    await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'User 7' })).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByRole('heading', { name: 'Browser group fe0eaf179ab0' }),
    ).not.toBeInTheDocument();
    expect(view.queryClient.getQueriesData({ queryKey: ['risk', 'admin', 'operator'] })).toEqual(
      [],
    );
  },
);

it('keeps an MFA failure recoverable by the active-query refresh after verification', async () => {
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: '/risk-audit?audit_tab=browsers',
  });
  await screen.findByRole('heading', { name: 'Browser group fe0eaf179ab0' });
  await view.user.click(screen.getByText('View linked accounts'));
  await screen.findByRole('link', { name: 'User 7' });
  fetchBrowsers.mockRejectedValueOnce(new ApiError('mfa_required', 'Verify your account.', 403));
  await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: 'User 7' })).not.toBeInTheDocument(),
  );
  expect(
    view.queryClient
      .getQueryCache()
      .findAll({ queryKey: ['risk', 'admin', 'operator'], type: 'active' }),
  ).toHaveLength(1);
  await view.queryClient.refetchQueries({
    queryKey: ['risk', 'admin', 'operator'],
    type: 'active',
  });
  expect(await screen.findByRole('link', { name: 'User 7' })).toBeVisible();
});

it.each(['accounts', 'groups'] as const)(
  'hides previous %s when the next page is still loading',
  async (kind) => {
    const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
      station: 'admin',
      role: 'admin',
      route: '/abuse-audit?audit_tab=browsers',
    });
    await screen.findByRole('heading', { name: 'Browser group fe0eaf179ab0' });
    const inner = kind === 'accounts';
    if (inner) {
      await view.user.click(screen.getByText('View linked accounts'));
      await screen.findByRole('link', { name: 'User 7' });
    }
    const loader = inner ? fetchAccounts : fetchBrowsers;
    loader.mockReturnValueOnce(new Promise(() => {}));
    const controls = within(
      screen.getByRole('group', { name: inner ? 'Account pages' : 'Browser group pages' }),
    );
    await view.user.click(controls.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(loader.mock.calls).toHaveLength(2));
    const region = screen.getByRole('group', {
      name: inner ? 'View linked accounts' : 'Accounts sharing a browser',
    });
    expect(region).toHaveFocus();
    expect(within(region).queryByRole('link')).not.toBeInTheDocument();
    expect(within(region).getByRole('status')).toBeVisible();
    expect(within(region).queryByRole('heading', { name: /Browser group / })).toBeNull();
  },
);

it('refreshes the currently expanded account page together with its group summary', async () => {
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: '/risk-audit?audit_tab=browsers',
  });
  await screen.findByRole('heading', { name: 'Browser group fe0eaf179ab0' });
  await view.user.click(screen.getByText('View linked accounts'));
  await screen.findByRole('link', { name: 'User 7' });
  fetchAccounts.mockResolvedValueOnce({
    can_read_users: true,
    associations: [{ user_id: '99', first_seen: 1800000000, last_seen: 1800003600 }],
    page: '1',
    page_size: 20,
    total_items: '2',
    total_pages: '1',
  });
  await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByRole('link', { name: 'User 99' })).toBeVisible();
  expect(screen.queryByRole('link', { name: 'User 7' })).not.toBeInTheDocument();
});

it('explains empty coverage and retries a failed page without losing its position', async () => {
  fetchBrowsers.mockRejectedValueOnce(new ApiError('service_unavailable', 'Try again.', 503));
  fetchBrowsers.mockResolvedValueOnce({
    items: [],
    page: '1',
    page_size: 20,
    total_items: '0',
    total_pages: '1',
  });
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: '/abuse-audit?audit_tab=browsers&audit_browser_page=3',
  });
  await view.user.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No shared-browser records yet')).toBeVisible();
  expect(fetchBrowsers).toHaveBeenLastCalledWith(
    'admin',
    '3',
    20,
    expect.any(AbortSignal),
    expect.any(Object),
  );
  expect(screen.getByText(/Missing records do not rule out multiple accounts/)).toBeVisible();
});

it('keeps audit-only identifiers visible and never links them to user profiles', async () => {
  fetchBrowsers.mockResolvedValue({
    can_read_users: false,
    items: [group],
    page: '1',
    page_size: 20,
    total_items: '1',
    total_pages: '1',
  });
  const view = await renderWithProviders(<RiskAuditPanel role="steward" canRead scopeKey="5" />, {
    station: 'user',
    role: 'level5',
    route: '/steward?tab=risk&audit_tab=browsers',
  });
  expect(await screen.findByText('User 42')).toBeVisible();
  expect(screen.queryByText('Harbor')).not.toBeInTheDocument();
  expect(screen.getByRole('searchbox')).toHaveAttribute('placeholder', 'Exact site ID');
  await view.user.click(screen.getByText('View linked accounts'));
  expect(await screen.findByText('User 9007199254740993')).toBeVisible();
  expect(screen.queryByRole('link', { name: /User / })).not.toBeInTheDocument();
});

it.each([true, false])(
  'describes what the current browser search can match with profile access %s',
  async (profiles) => {
    fetchBrowsers.mockResolvedValue({
      can_read_users: profiles,
      items: [],
      page: '1',
      page_size: 20,
      total_items: '0',
      total_pages: '1',
    });
    const view = await renderWithProviders(<RiskAuditPanel role="steward" canRead scopeKey="5" />, {
      station: 'user',
      role: 'level5',
      route: '/steward?tab=risk&audit_tab=browsers&audit_browser_q=Harbor',
    });
    await screen.findByText('No matching browser groups');
    expect(!!screen.queryByText(/only supports exact site IDs/)).toBe(!profiles);
    const input = screen.getByRole('searchbox');
    await view.user.clear(input);
    const hint = screen.getByText(copy.common.searchNotApplied);
    expect(hint).toBeVisible();
    expect(hint).toHaveAttribute('role', 'status');
    await view.user.type(input, '42{Enter}');
    await waitFor(() => expect(fetchBrowsers.mock.lastCall?.[4]?.q).toBe('42'));
    expect(screen.queryByText(/only supports exact site IDs/)).toBeNull();
    expect(screen.queryByText(copy.common.searchNotApplied)).toBeNull();
  },
);

it.each(['0', '1', '2'])(
  'shows the effective two-account minimum for an old %s link',
  async (value) => {
    await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
      station: 'admin',
      role: 'admin',
      route: '/abuse-audit?audit_tab=browsers&audit_browser_min=' + value,
    });
    await waitFor(() => expect(fetchBrowsers).toHaveBeenCalled());
    expect(fetchBrowsers.mock.lastCall?.[4]?.min_users).toBeUndefined();
    expect(screen.getByLabelText('Minimum accounts')).toHaveValue('2');
  },
);

it.each(['1e', '1e2', '3.5', '-1', '9223372036854775808'])(
  'keeps invalid account minimum %s editable without searching',
  async (value) => {
    const view = await renderWithProviders(<RiskAuditPanel role="steward" canRead scopeKey="5" />, {
      station: 'user',
      role: 'level5',
      route:
        '/steward?tab=risk&audit_tab=browsers&audit_browser_q=Harbor&audit_browser_min=' + value,
    });
    const input = await screen.findByLabelText('Minimum accounts');
    const form = input.closest('form')!;
    expect(input).toHaveValue(value);
    expect(input).toHaveAccessibleDescription(
      value.length === 19 ? /9,223,372,036,854,775,807/ : /whole number/,
    );
    expect(within(form).getByRole('button', { name: 'Search' })).toBeDisabled();
    fireEvent.submit(form);
    expect(fetchBrowsers).not.toHaveBeenCalled();
    await view.user.clear(input);
    await view.user.paste('0003.000');
    await view.user.keyboard('{Enter}');
    await waitFor(() =>
      expect(fetchBrowsers.mock.lastCall?.[4]).toMatchObject({ q: 'Harbor', min_users: '3' }),
    );
    expect(screen.getByLabelText('Minimum accounts')).toHaveValue('3');
  },
);
it('keeps the exact account count, rejects fractions and only resets the minimum when cleared', async () => {
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route:
      '/abuse-audit?audit_tab=browsers&audit_browser_min=009007199254740993.00&audit_browser_q=Harbor',
  });
  await waitFor(() =>
    expect(fetchBrowsers.mock.lastCall?.[4]).toMatchObject({
      q: 'Harbor',
      min_users: '9007199254740993',
    }),
  );
  const input = screen.getByLabelText('Minimum accounts');
  const calls = fetchBrowsers.mock.calls.length;
  await view.user.clear(input);
  await view.user.paste('3.000000000000000000000000000001');
  await view.user.keyboard('{Enter}');
  expect(input).toHaveAccessibleDescription(/whole number/);
  expect(fetchBrowsers).toHaveBeenCalledTimes(calls);
  await view.user.clear(input);
  await view.user.paste('9223372036854775807');
  await view.user.keyboard('{Enter}');
  await waitFor(() =>
    expect(fetchBrowsers.mock.lastCall?.[4]?.min_users).toBe('9223372036854775807'),
  );
  await view.user.clear(screen.getByLabelText('Minimum accounts'));
  await view.user.keyboard('{Enter}');
  await waitFor(() => expect(fetchBrowsers.mock.lastCall?.[4]?.min_users).toBeUndefined());
  expect(fetchBrowsers.mock.lastCall?.[4]?.q).toBe('Harbor');
  expect(screen.getByLabelText('Minimum accounts')).toHaveValue('2');
});

it('applies group filters before paging and restores the applied controls from the URL', async () => {
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route:
      '/abuse-audit?audit_tab=browsers&audit_browser_page=4&audit_browser_q=Harbor&audit_browser_hours=168&audit_browser_min=3',
  });
  expect(await screen.findByRole('searchbox')).toHaveValue('Harbor');
  expect(screen.getByLabelText('Member added within')).toHaveValue('168');
  expect(screen.getByLabelText('Minimum accounts')).toHaveValue('3');
  await view.user.selectOptions(screen.getByLabelText('Sort by'), 'active');
  await waitFor(() =>
    expect(fetchBrowsers).toHaveBeenLastCalledWith(
      'admin',
      '1',
      20,
      expect.any(AbortSignal),
      expect.objectContaining({
        q: 'Harbor',
        sort: 'active',
        min_users: '3',
        lookback_hours: '168',
      }),
    ),
  );
  await view.user.clear(screen.getByRole('searchbox'));
  const search = screen.getByRole('searchbox');
  await view.user.type(search, '9007199254740993');
  act(() => {
    fireEvent.submit(search.closest('form')!);
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'users' } });
    fireEvent.change(screen.getByLabelText('Member added within'), { target: { value: '24' } });
  });
  await waitFor(() =>
    expect(fetchBrowsers).toHaveBeenLastCalledWith(
      'admin',
      '1',
      20,
      expect.any(AbortSignal),
      expect.objectContaining({
        q: '9007199254740993',
        sort: 'users',
        lookback_hours: '24',
        min_users: '3',
      }),
    ),
  );
});
