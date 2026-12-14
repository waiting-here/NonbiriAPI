import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { ApiError } from '@shared/query/http';
import { CoreErrorPanel } from './components';

it('preserves a query-unavailable reason and only uses maintenance copy for the maintenance code', async () => {
  const view = await renderWithProviders(
    <CoreErrorPanel
      error={new ApiError('service_unavailable', 'The query timed out. Retry the search.', 503)}
    />,
    { station: 'user' },
  );
  expect(screen.getByRole('alert')).toHaveTextContent('The query timed out. Retry the search.');
  view.rerender(
    <CoreErrorPanel error={new ApiError('maintenance', 'Opaque server message', 503)} />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('This operation is temporarily unavailable.');
  expect(screen.getByRole('alert')).not.toHaveTextContent('Opaque server message');
});

it.each(['en', 'zh'] as const)(
  'distinguishes expired sessions, verification and access restrictions in %s',
  async (locale) => {
    const zh = locale === 'zh';
    const view = await renderWithProviders(
      <CoreErrorPanel error={new ApiError('unauthorized', 'Expired', 401)} />,
      { station: 'user', locale },
    );
    expect(screen.getByRole('link', { name: zh ? '登录' : 'Sign in' })).toHaveAttribute(
      'href',
      '/api/auth/discord/start',
    );
    const check = (code: string, status: number, message: string) => {
      view.rerender(<CoreErrorPanel error={new ApiError(code, 'Opaque reason', status)} />);
      expect(screen.getByRole('alert')).toHaveTextContent(message);
      expect(screen.queryByRole('link')).toBeNull();
    };
    check('elevated_required', 403, zh ? '请重新验证身份' : 'Verify your identity again');
    check('mfa_required', 403, zh ? '已保留你的输入' : 'Verify your authenticator');
    check(
      'discord_access_frozen',
      403,
      zh ? '不符合站点的 Discord 准入条件' : 'no longer meets the Discord access rules',
    );
    check(
      'discord_access_unavailable',
      503,
      zh ? '暂时无法确认 Discord 资格' : 'Discord verification is unavailable',
    );
    check('forbidden', 403, zh ? '当前账号已无权' : 'no longer has permission');
  },
);

it('distinguishes a business 403 from a forbidden operation', async () => {
  const view = await renderWithProviders(
    <CoreErrorPanel error={new ApiError('insufficient_credits', 'Opaque server message', 403)} />,
    { station: 'user' },
  );
  expect(screen.getByRole('alert')).toHaveTextContent('not enough available balance');
  view.rerender(<CoreErrorPanel error={new ApiError('forbidden', 'Opaque server message', 403)} />);
  expect(screen.getByRole('alert')).toHaveTextContent(
    'This account no longer has permission for that action.',
  );
});
