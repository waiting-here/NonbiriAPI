import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { managedUserFixture } from '../../../test/fixtures/managedUsers';
import en from '../i18n/common/en.json';
import { defaultStewardPermissions } from '../operations/stewardPermissions';
import { UserManagement } from './UserManagement';

const { users, permissions } = en.management;
afterEach(() => vi.unstubAllGlobals());

async function openUser(initialLevel: number, lostResponse = false) {
  let profile = managedUserFixture('7', initialLevel);
  const writes: { key: string | null; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.origin)
        .pathname;
      if (path === '/admin/api/users')
        return Response.json({
          data: [profile],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
        });
      if (path === '/admin/api/users/7') {
        if (init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body));
          writes.push({ key: new Headers(init.headers).get('Idempotency-Key'), body });
          profile = { ...managedUserFixture('7', body.level), revision: '2' };
          if (lostResponse && writes.length === 1) throw new TypeError('disconnected after commit');
        } else if (writes.length)
          return Response.json(
            { error: { code: 'service_unavailable', message: 'Read failed' } },
            { status: 503 },
          );
        return Response.json(profile);
      }
      if (path.endsWith('/steward-permissions')) return Response.json(defaultStewardPermissions(5));
      if (path.endsWith('/caller-key'))
        return Response.json({
          user_id: '7',
          generation: '0',
          active: false,
          created_at: null,
          updated_at: null,
        });
      throw new Error(path);
    }),
  );
  const view = await renderWithProviders(
    <UserManagement role="admin" account="fixture-admin" scopeReady sessionError={null} />,
    { station: 'admin', role: 'admin', route: '/users?user=7', locale: 'en' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
  await screen.findByRole('heading', { name: 'member-7' });
  return { user: view.user, writes };
}

it('opens grants with a level-5 receipt even if a read fails and checks a lost response with its original key', async () => {
  const { user, writes } = await openUser(1, true);
  await user.click(screen.getByRole('tab', { name: users.tabLimits }));
  await user.selectOptions(screen.getByLabelText(users.levelControl), '5');
  expect(screen.getByText(permissions.promoteAgain)).toBeVisible();
  const save = screen.getByRole('button', { name: users.saveProfile });
  await user.click(save);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(save).toBeDisabled();
  await user.click(await screen.findByRole('button', { name: en.common.outcome.recheck }));
  await user.click(await screen.findByRole('tab', { name: permissions.title }));
  expect(await screen.findByRole('navigation', { name: permissions.categories })).toBeVisible();
  expect(writes[0].key).toBeTruthy();
  expect(writes).toEqual([writes[0], writes[0]]);
});

it('warns about open grant edits and removes the editor as soon as a different level is confirmed', async () => {
  const { user, writes } = await openUser(5);
  await user.click(screen.getByRole('tab', { name: permissions.title }));
  const grants = screen.getByRole('tabpanel', { name: permissions.title });
  const presets = await within(grants).findByText(permissions.allSettings, { selector: 'summary' });
  await user.click(presets);
  await user.click(
    within(presets.closest('details')!).getByRole('button', { name: permissions.none }),
  );
  await user.click(screen.getByRole('tab', { name: users.tabLimits }));
  const limits = within(screen.getByRole('tabpanel', { name: users.tabLimits }));
  await user.selectOptions(limits.getByLabelText(users.levelControl), '3');
  expect(await limits.findByText(permissions.unsavedOnDemotion)).toBeVisible();
  expect(writes).toHaveLength(0);
  await user.click(limits.getByRole('button', { name: users.saveProfile }));
  await waitFor(() =>
    expect(screen.queryByRole('tab', { name: permissions.title })).not.toBeInTheDocument(),
  );
  expect(screen.queryByText(permissions.unsavedOnDemotion)).not.toBeInTheDocument();
  expect(grants).not.toBeInTheDocument();
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({ level: 3 });
  expect(screen.getByRole('tab', { name: users.tabLimits })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});
