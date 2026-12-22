import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { installJsonFetchFixtures, renderWithProviders } from '../../../test/unit/support';
import { charityKeys } from '@shared/operations/charity';
import { adminAlertPageKeys } from '../features/operations/alertPage';
import { reportPageKeys } from '../features/operations/reportPages';
import { AdminLayout } from './AdminLayout';

describe('anonymous administrator branding', () => {
  it.each([true, false])(
    'keeps login available with public branding success=%s',
    async (available) => {
      const icon = document.createElement('link');
      icon.rel = 'icon';
      document.head.append(icon);
      const requests: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          requests.push(url);
          const branding = url.endsWith('/admin/api/branding');
          return new Response(
            JSON.stringify(
              branding && available
                ? {
                    site_name: 'Custom public name',
                    site_logo_url: 'https://cdn.example.test/icon.svg',
                  }
                : { error: { code: 'unauthorized', message: 'Sign in required' } },
            ),
            {
              status: branding && available ? 200 : 401,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }),
      );
      try {
        await renderWithProviders(<AdminLayout />, { station: 'admin', role: 'anonymous' });
        expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
        if (available) {
          await waitFor(() =>
            expect(icon).toHaveAttribute('href', 'https://cdn.example.test/icon.svg'),
          );
          expect(screen.getAllByText('Custom public name').length).toBeGreaterThan(0);
        }
        expect(requests).toContain('/admin/api/branding');
        expect(requests).not.toContain('/admin/api/config');
      } finally {
        icon.remove();
      }
    },
  );
});

describe('administrator navigation counts', () => {
  it('refreshes alerts, reports and donations with the same account keys as their pages', async () => {
    const account = 'operator';
    const alerts = { page: '1', page_size: 20, total_items: '1', total_pages: '1' };
    const reports = {
      total: '2',
      by_status: { pending_indexing: '0', pending_review: '2', approved_processing: '0' },
    };
    const donations = { pending_count: '3', server_now: 1_800_000_000 };
    const branding = { site_name: 'Test site', site_logo_url: '' };
    installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: { admin: { username: account } } },
      { method: 'GET', path: '/admin/api/branding', body: branding },
      {
        method: 'GET',
        path: '/admin/api/config',
        body: {
          ...branding,
          charity_donation_notice_zh: '',
          charity_donation_notice_en: '',
          legal_privacy_override_zh: '',
          legal_privacy_override_en: '',
          legal_terms_override_zh: '',
          legal_terms_override_en: '',
          legal_authoritative_locale: '',
          maintenance_mode: false,
          registration_open: true,
          artwork_r18_disabled: true,
          announcement_epoch: 'b1e_AAAAAAAAAAAAAAAAAAAAAA',
        },
      },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
        body: { data: [], next_cursor: null, pagination: alerts },
      },
      { method: 'GET', path: '/admin/api/reports/badge', body: reports },
      { method: 'GET', path: '/admin/api/donations/badge', body: donations },
    ]);
    const { queryClient } = await renderWithProviders(<AdminLayout />, {
      station: 'admin',
      role: 'admin',
    });
    const menu = within(await screen.findByRole('navigation'));
    const counts = () =>
      [
        menu.getByRole('link', { name: /Unresolved alerts ·/ }).textContent,
        menu.getByRole('link', { name: /Open reports ·/ }).textContent,
        menu.getByRole('link', { name: /Donations awaiting shared follow-up/ }).textContent,
      ].map((text) => text?.match(/\d+$/)?.[0]);
    await waitFor(() => expect(counts()).toEqual(['1', '2', '3']));

    alerts.total_items = '4';
    reports.total = '5';
    reports.by_status.pending_review = '5';
    donations.pending_count = '6';
    const refresh = async (username: string) => {
      const keys = [
        adminAlertPageKeys.page('admin:' + username, 'false', '1', 20),
        reportPageKeys.badge(username),
        charityKeys.badge('admin', 'admin:' + username),
      ];
      await Promise.all(
        keys.map((queryKey) => queryClient.invalidateQueries({ queryKey, exact: true })),
      );
    };
    await refresh('different-account');
    expect(counts()).toEqual(['1', '2', '3']);
    await refresh(account);
    await waitFor(() => expect(counts()).toEqual(['4', '5', '6']));
  });
});
