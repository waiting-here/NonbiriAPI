import { fireEvent, screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { NoticePage } from '@shared/components/States';
import { CredentialReportPage } from '../pages/CredentialReportPage';
import { UserLayout } from './UserLayout';

const bootstrap = vi.hoisted(() => ({
  session: undefined as
    | { user: { id: string; username?: string; discord_access?: 'frozen' | 'unavailable' } }
    | null
    | undefined,
  retry: vi.fn(),
}));
vi.mock('../data', async (original) => ({
  ...(await original<typeof import('../data')>()),
  useUserSession: () => ({ data: bootstrap.session, refetch: bootstrap.retry }),
}));
vi.mock('@shared/query/publicConfig', async (original) => ({
  ...(await original<typeof import('@shared/query/publicConfig')>()),
  usePublicConfig: () => ({
    data: { siteName: 'Fixture', siteLogoURL: '', maintenanceMode: false },
  }),
}));

function page(path: string) {
  return (
    <Routes>
      <Route element={<UserLayout />}>
        <Route
          path={path}
          element={
            path === '/report' ? (
              <CredentialReportPage />
            ) : (
              <NoticePage titleKey="common.maintenanceTitle" bodyKey="common.maintenanceBody" />
            )
          }
        />
      </Route>
    </Routes>
  );
}

describe('public pages during session resolution', () => {
  beforeEach(() => {
    bootstrap.session = undefined;
  });

  it.each(['/privacy', '/terms', '/maintenance', '/registration-closed'])(
    'keeps the public outlet at %s mounted when the account resolves',
    async (path) => {
      const view = await renderWithProviders(page(path), { station: 'user', route: path });
      const art = view.container.querySelector('.nb-state__art svg');
      expect(art).toBeInTheDocument();
      bootstrap.session = { user: { id: '1' } };
      view.rerender(page(path));
      expect(view.container.querySelector('.nb-state__art svg')).toBe(art);
    },
  );

  it.each(['frozen', 'unavailable'] as const)(
    'keeps account recovery available instead of opening the business page when %s',
    async (state) => {
      bootstrap.session = { user: { id: '1', username: 'Sample', discord_access: state } };
      const view = await renderWithProviders(page('/activities'), {
        station: 'user',
        route: '/activities',
      });
      expect(
        await screen.findByRole('heading', {
          level: 1,
          name:
            state === 'frozen'
              ? "Your Discord account no longer meets this site's requirements"
              : 'Discord verification unavailable',
        }),
      ).toBeVisible();
      expect(screen.getByRole('link', { name: 'Sign in again with Discord' })).toHaveAttribute(
        'href',
        '/api/auth/discord/start',
      );
      expect(screen.getByRole('button', { name: 'Export…' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Delete account…' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled();
      expect(view.container.querySelector('.nb-user-shell')).not.toBeInTheDocument();
      bootstrap.retry.mockClear();
      await view.user.click(screen.getByRole('button', { name: 'Refresh status' }));
      expect(bootstrap.retry).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { account: '1', status: 409, code: 'account_changed', link: '/report' },
    { account: null, status: 409, code: 'account_changed', link: '/report' },
    { account: null, status: 401, code: 'unauthorized', link: '/api/auth/discord/start' },
  ])(
    'clears a rejected report for $account at $status without resending',
    async ({ account, status, code, link }) => {
      bootstrap.session = account ? { user: { id: account } } : null;
      const send = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { code, message: 'synthetic report error' } }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      vi.stubGlobal('fetch', send);
      const view = await renderWithProviders(page('/report'), {
        station: 'user',
        route: '/report',
      });
      fireEvent.change(screen.getByLabelText('Service address (URL)'), {
        target: { value: 'https://example.test/v1' },
      });
      fireEvent.change(screen.getByLabelText('Suspected leaked key or credential'), {
        target: { value: 'synthetic-secret' },
      });
      await view.user.click(screen.getByRole('button', { name: 'Submit report' }));
      const notice = await screen.findByRole('alert');
      expect(notice).toHaveFocus();
      expect(notice).toHaveTextContent('Report not submitted');
      expect(notice.querySelector('a')).toHaveAttribute('href', link);
      expect(view.container.querySelector('[name="secret"]')).not.toBeInTheDocument();
      expect(send).toHaveBeenCalledTimes(1);
      expect(new Headers(send.mock.calls[0][1].headers).get('X-Expected-User-ID')).toBe(
        account ?? 'anonymous',
      );
    },
  );

  it('keeps the report editable after an ordinary idempotency conflict', async () => {
    bootstrap.session = { user: { id: '1' } };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { code: 'conflict', message: 'conflict' } }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const view = await renderWithProviders(page('/report'), { station: 'user', route: '/report' });
    fireEvent.change(screen.getByLabelText('Service address (URL)'), {
      target: { value: 'https://example.test/v1' },
    });
    const secret = screen.getByLabelText('Suspected leaked key or credential');
    fireEvent.change(secret, { target: { value: 'synthetic-secret' } });
    await view.user.click(screen.getByRole('button', { name: 'Submit report' }));
    expect(await screen.findByRole('alert')).not.toHaveTextContent('Report not submitted');
    expect(secret).toHaveValue('synthetic-secret');
    expect(screen.getByRole('button', { name: 'Submit report' })).toBeEnabled();
  });

  it.each(['signed in', 'anonymous'])(
    'adopts the first %s report draft and clears it across account boundaries',
    async (initial) => {
      const view = await renderWithProviders(page('/report'), {
        station: 'user',
        route: '/report',
      });
      const secret = () =>
        view.container.querySelector<HTMLTextAreaElement>('textarea[name="secret"]')!;
      const first = secret();
      fireEvent.change(first, { target: { value: 'draft before first session' } });
      bootstrap.session = initial === 'anonymous' ? null : { user: { id: '1' } };
      view.rerender(page('/report'));
      expect(secret()).toBe(first);
      expect(secret()).toHaveValue('draft before first session');
      bootstrap.session = { user: { id: '2' } };
      view.rerender(page('/report'));
      expect(secret()).not.toBe(first);
      expect(secret()).toHaveValue('');
      fireEvent.change(secret(), { target: { value: 'second account draft' } });
      bootstrap.session = null;
      view.rerender(page('/report'));
      expect(secret()).toHaveValue('');
      expect(screen.getByRole('heading', { level: 1 })).toBeVisible();
    },
  );
});
