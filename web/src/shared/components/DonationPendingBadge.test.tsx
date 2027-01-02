import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { charityKeys, getDonationBadge } from '@shared/operations/charity';
import { DonationPendingBadge } from './DonationPendingBadge';
import { defaultStewardPermissions } from '@shared/operations/stewardPermissions';
import * as donationPages from '@shared/operations/donationPages';

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function badge(count: string) {
  return { pending_count: count, server_now: 1 };
}

const exactBadgeCount = '9007199254740993';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('DonationPendingBadge', () => {
  it.each([401, 403])(
    'clears access when another view refreshes the shared count and gets %i',
    async (status) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(async () => jsonResponse(badge('3')))
        .mockImplementation(async () =>
          jsonResponse(
            { error: { code: status === 401 ? 'unauthorized' : 'forbidden', message: 'denied' } },
            status,
          ),
        );
      vi.stubGlobal('fetch', fetchMock);
      const account = 'admin:operator';
      const { queryClient } = await renderWithProviders(
        <DonationPendingBadge role="admin" accountID={account} />,
        { station: 'admin', role: 'admin' },
      );
      expect(await screen.findByRole('link', { name: /follow-up \(3\)/ })).toBeVisible();
      const sentinel = [...charityKeys.root('admin'), 'sentinel'];
      queryClient.setQueryData(sentinel, { private: 'marker' });
      const ordinary = ['admin', 'ordinary-page'];
      queryClient.setQueryData(ordinary, { available: true });
      await expect(
        queryClient.fetchQuery({
          queryKey: charityKeys.badge('admin', account),
          queryFn: ({ signal }) => getDonationBadge('admin', signal),
          staleTime: 0,
        }),
      ).rejects.toMatchObject({ status });
      await waitFor(() => expect(screen.queryByRole('link')).not.toBeInTheDocument());
      expect(queryClient.getQueryData(sentinel)).toBeUndefined();
      expect(queryClient.getQueryData(ordinary)).toEqual(
        status === 401 ? undefined : { available: true },
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('uses the same combined pending-review filter for the count and its destination after a grant revision', async () => {
    const page = vi.spyOn(donationPages, 'getManagedDonationsPage').mockResolvedValue({
      data: [],
      next_cursor: null,
      pagination: { page: '1', page_size: 10, total_items: '2', total_pages: '1' },
    });
    const view = await renderWithProviders(<></>, { station: 'user', role: 'level5' });
    const policy = defaultStewardPermissions(5);
    policy.permissions['donations.handle'] = false;
    policy.permissions['donations.review'] = true;
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '17', effective_level: 5, steward_permissions: policy },
    });
    view.rerender(<DonationPendingBadge role="steward" accountID="17" />);
    const link = await screen.findByRole('link', { name: 'Donations awaiting review (2)' });
    expect(link).toHaveAttribute(
      'href',
      '/steward?tab=charity&charity_section=donations&donation_status=any_pending',
    );
    expect(page).toHaveBeenCalledWith(
      'steward',
      { review_status: 'any_pending' },
      '1',
      10,
      expect.anything(),
    );
    act(() =>
      view.queryClient.setQueryData(['user', 'session'], {
        user: {
          id: '17',
          effective_level: 5,
          steward_permissions: { ...policy, revision: '1', donation_scope: 'none' },
        },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('link')).not.toBeInTheDocument());
  });
  it.each([
    {
      role: 'admin' as const,
      station: 'admin' as const,
      endpoint: '/admin/api/donations/badge',
      href: '/charity?handling=pending',
    },
    {
      role: 'steward' as const,
      station: 'user' as const,
      endpoint: '/api/steward/donations/badge',
      href: '/steward?tab=charity&charity_section=donations&handling=pending',
    },
  ])(
    'shows the exact count and role-specific pending link for $role',
    async ({ role, station, endpoint, href }) => {
      const fetchMock = vi.fn<typeof fetch>(async (input) => {
        expect(String(input)).toBe(endpoint);
        return jsonResponse(badge(exactBadgeCount));
      });
      vi.stubGlobal('fetch', fetchMock);

      const view = await renderWithProviders(<></>, {
        station,
        role: role === 'admin' ? 'admin' : 'level5',
      });
      if (role === 'steward')
        view.queryClient.setQueryData(['user', 'session'], {
          user: { id: 'account-a', effective_level: 5 },
        });
      view.rerender(<DonationPendingBadge role={role} accountID="account-a" />);

      const link = await screen.findByRole('link', {
        name: `Donations awaiting shared follow-up (${exactBadgeCount})`,
      });
      expect(link).toHaveAttribute('href', href);
      expect(within(link).getByText('Pending')).toBeVisible();
      expect(within(link).getByText('99+')).toBeVisible();
      expect(
        view.queryClient.getQueryData(
          role === 'admin'
            ? charityKeys.badge(role, 'account-a')
            : [...charityKeys.badge(role, 'account-a'), '5:0'],
        ),
      ).toEqual(badge(exactBadgeCount));
    },
  );

  it('hides a confirmed zero and reacts when pending work arrives and is cleared', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(badge('0'))),
    );
    const view = await renderWithProviders(
      <DonationPendingBadge role="admin" accountID="account-a" />,
      {
        station: 'admin',
        role: 'admin',
      },
    );
    const key = charityKeys.badge('admin', 'account-a');
    await waitFor(() => expect(view.queryClient.getQueryData(key)).toEqual(badge('0')));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    act(() => {
      view.queryClient.setQueryData(key, badge('3'));
    });
    expect(
      await screen.findByRole('link', { name: 'Donations awaiting shared follow-up (3)' }),
    ).toBeVisible();
    act(() => {
      view.queryClient.setQueryData(key, badge('0'));
    });
    await waitFor(() => expect(screen.queryByRole('link')).not.toBeInTheDocument());
  });

  it('shows an unknown count after a failed read and recovers through retry', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock
      .mockImplementationOnce(async () =>
        jsonResponse({ error: { code: 'service_unavailable', message: 'try later' } }, 503),
      )
      .mockImplementationOnce(async () => jsonResponse(badge('2')));
    vi.stubGlobal('fetch', fetchMock);

    const view = await renderWithProviders(
      <DonationPendingBadge role="admin" accountID="account-a" />,
      { station: 'admin', role: 'admin' },
    );

    expect(
      await screen.findByRole('link', { name: 'Pending donation count is unavailable' }),
    ).toBeVisible();
    expect(screen.getByText('?')).toBeVisible();
    const retry = await screen.findByRole('button', { name: 'Retry pending donation count' });
    await view.user.click(retry);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByRole('link', { name: 'Donations awaiting shared follow-up (2)' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Retry pending donation count' }),
    ).not.toBeInTheDocument();
  });

  it('refreshes after 30 seconds and when the document becomes visible', async () => {
    vi.useFakeTimers();
    let responseIndex = 0;
    const counts = ['1', '2', '3'];
    const fetchMock = vi.fn<typeof fetch>(async () => {
      const count = counts[Math.min(responseIndex++, counts.length - 1)];
      return jsonResponse(badge(count));
    });
    vi.stubGlobal('fetch', fetchMock);

    await renderWithProviders(<DonationPendingBadge role="admin" accountID="account-a" />, {
      station: 'admin',
      role: 'admin',
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(
      screen.getByRole('link', { name: 'Donations awaiting shared follow-up (1)' }),
    ).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole('link', { name: 'Donations awaiting shared follow-up (2)' }),
    ).toBeVisible();

    await act(async () => {
      window.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(
      screen.getByRole('link', { name: 'Donations awaiting shared follow-up (3)' }),
    ).toBeVisible();
  });

  it('uses a separate query key when the account identity changes', async () => {
    let nextCount = 1;
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(badge(String(nextCount++))));
    vi.stubGlobal('fetch', fetchMock);

    const view = await renderWithProviders(
      <DonationPendingBadge role="admin" accountID="account-a" />,
      { station: 'admin', role: 'admin' },
    );
    const firstKey = charityKeys.badge('admin', 'account-a');
    const secondKey = charityKeys.badge('admin', 'account-b');
    expect(
      await screen.findByRole('link', { name: 'Donations awaiting shared follow-up (1)' }),
    ).toBeVisible();
    expect(view.queryClient.getQueryData(firstKey)).toEqual(badge('1'));

    view.rerender(<DonationPendingBadge role="admin" accountID="account-b" />);
    expect(
      await screen.findByRole('link', { name: 'Donations awaiting shared follow-up (2)' }),
    ).toBeVisible();
    expect(firstKey).not.toEqual(secondKey);
    expect(view.queryClient.getQueryData(firstKey)).toEqual(badge('1'));
    expect(view.queryClient.getQueryData(secondKey)).toEqual(badge('2'));
  });

  it.each([
    {
      status: 401,
      role: 'admin' as const,
      station: 'admin' as const,
      endpoint: '/admin/api/donations/badge',
      sentinel: [...charityKeys.root('admin'), 'sentinel'] as const,
    },
    {
      status: 403,
      role: 'admin' as const,
      station: 'admin' as const,
      endpoint: '/admin/api/donations/badge',
      sentinel: [...charityKeys.root('admin'), 'sentinel'] as const,
    },
    {
      status: 401,
      role: 'steward' as const,
      station: 'user' as const,
      endpoint: '/api/steward/donations/badge',
      sentinel: [...charityKeys.root('steward'), 'sentinel'] as const,
    },
    {
      status: 403,
      role: 'steward' as const,
      station: 'user' as const,
      endpoint: '/api/steward/donations/badge',
      sentinel: [...charityKeys.root('steward'), 'sentinel'] as const,
    },
  ])(
    'hides the badge and evicts its capability cache after HTTP $status for $role',
    async ({ status, role, station, endpoint, sentinel }) => {
      const fetchMock = vi.fn<typeof fetch>(async (input) => {
        expect(String(input)).toBe(endpoint);
        return jsonResponse(
          { error: { code: status === 401 ? 'unauthorized' : 'forbidden', message: 'denied' } },
          status,
        );
      });
      vi.stubGlobal('fetch', fetchMock);

      const view = await renderWithProviders(<></>, {
        station,
        role: role === 'admin' ? 'admin' : 'level5',
      });
      if (role === 'steward')
        view.queryClient.setQueryData(['user', 'session'], {
          user: { id: 'account-a', effective_level: 5 },
        });
      view.queryClient.setQueryData(sentinel, { private: 'marker' });
      const ordinary = [station, 'ordinary-page'];
      view.queryClient.setQueryData(ordinary, { available: true });
      view.rerender(<DonationPendingBadge role={role} accountID="account-a" />);

      await waitFor(() => expect(screen.queryByRole('link')).not.toBeInTheDocument());
      expect(screen.queryByText('Pending')).not.toBeInTheDocument();
      expect(view.queryClient.getQueryData(sentinel)).toBeUndefined();
      expect(view.queryClient.getQueryData(ordinary)).toEqual(
        status === 401 ? undefined : { available: true },
      );
      expect(view.queryClient.getQueryData(charityKeys.badge(role, 'account-a'))).toBeUndefined();
    },
  );

  it('pauses 30s and focus polling while occluded by immersive Harbor or background viewer and refetches on exit', async () => {
    vi.useFakeTimers();
    let count = 1;
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(badge(String(count++))));
    vi.stubGlobal('fetch', fetchMock);
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    try {
      await renderWithProviders(<DonationPendingBadge role="admin" accountID="account-a" />, {
        station: 'admin',
        role: 'admin',
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        frame.setAttribute('data-harbor-immersive', '');
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
        window.dispatchEvent(new Event('focus'));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        frame.removeAttribute('data-harbor-immersive');
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      await act(async () => {
        document.documentElement.dataset.backgroundView = 'true';
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      await act(async () => {
        delete document.documentElement.dataset.backgroundView;
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      frame.remove();
      delete document.documentElement.dataset.backgroundView;
      vi.useRealTimers();
    }
  });
});
