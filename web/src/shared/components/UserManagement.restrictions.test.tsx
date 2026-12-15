import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { managedUserFixture } from '../../../test/fixtures/managedUsers';
import { penaltyPage } from '../../../test/fixtures/penalties';
import { renderWithProviders } from '../../../test/unit/support';
import en from '../i18n/common/en.json';
import { defaultStewardPermissions } from '../operations/stewardPermissions';
import { UserManagement } from './UserManagement';

const copy = en.management.users;
const button = (name: string) => screen.getByRole('button', { name });
const field = (name: string) => screen.getByLabelText(name, { exact: true });
const edit = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const reason = 'Review ' + '𠮷'.repeat(1016) + '終';
afterEach(() => vi.unstubAllGlobals());

async function setup(
  mode:
    | 'admin'
    | 'limited'
    | 'permanent'
    | 'unban'
    | 'lost'
    | 'conflict'
    | 'refresh'
    | 'money-lost'
    | 'invalid' = 'admin',
) {
  const steward = mode === 'limited' || mode === 'permanent';
  const id = mode === 'unban' ? '8' : '7';
  const person = { ...managedUserFixture(id), username: 'Same name' };
  let profile =
    mode === 'unban'
      ? {
          ...person,
          is_banned: true,
          banned_reason: 'Existing restriction',
          banned_until: 1935648000,
        }
      : person;
  const writes: { path: string; key: string | null; body: unknown }[] = [];
  let refuseReads = false;
  const root = steward ? '/api/steward/users' : '/admin/api/users';
  const matrix = defaultStewardPermissions(5);
  matrix.limits['users.ban_duration_max_seconds'] = mode === 'permanent' ? '0' : '600';
  if (mode === 'limited') matrix.permissions['users.penalties.read'] = false;
  matrix.permissions['users.ban_permanent'] = mode === 'permanent';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.origin)
        .pathname;
      if (path === root)
        return Response.json({
          data: [profile, { ...person, id: id === '7' ? '8' : '7' }],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '2', total_pages: '1' },
        });
      if (path === root + '/' + id) {
        if (init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body));
          writes.push({ path, key: new Headers(init.headers).get('Idempotency-Key'), body });
          profile = { ...profile, revision: '2', balance: '1' };
          if (mode === 'money-lost' && writes.length === 1)
            throw new TypeError('Disconnected after saving');
        }
        if (refuseReads)
          return Response.json(
            { error: { code: 'service_unavailable', message: 'Try again' } },
            { status: 503 },
          );
        return Response.json(profile);
      }
      if (path === root + '/' + id + '/ban' || path === root + '/' + id + '/unban') {
        const body = JSON.parse(String(init?.body));
        writes.push({ path, key: new Headers(init?.headers).get('Idempotency-Key'), body });
        if (mode === 'conflict' && writes.length === 1) {
          profile = { ...person, revision: '2' };
          return Response.json(
            { error: { code: 'revision_conflict', message: 'Updated elsewhere' } },
            { status: 409 },
          );
        }
        if (mode === 'invalid')
          return Response.json(
            { error: { code: 'invalid_argument', message: 'The server rejected the change.' } },
            { status: 400 },
          );
        const banned = path.endsWith('/ban');
        profile = {
          ...person,
          revision: '2',
          is_banned: banned,
          banned_reason: banned ? body.reason : '',
        };
        if (mode === 'lost' && writes.length === 1)
          throw new TypeError('Disconnected after saving');
        if (mode === 'refresh') refuseReads = true;
        return new Response(null, { status: 204 });
      }
      if (path.endsWith('/penalties'))
        return Response.json({ ...penaltyPage([]), legacy_details_unavailable: false });
      if (path.endsWith('/caller-key'))
        return Response.json({
          user_id: id,
          generation: '0',
          active: false,
          created_at: null,
          updated_at: null,
        });
      throw new Error(path);
    }),
  );
  const view = await renderWithProviders(
    <UserManagement
      role={steward ? 'steward' : 'admin'}
      account={steward ? '9' : 'fixture-admin'}
      scopeReady
      sessionError={null}
      actorLevel={steward ? 5 : undefined}
      permissions={steward ? matrix : undefined}
    />,
    {
      station: steward ? 'user' : 'admin',
      role: steward ? 'level5' : 'admin',
      route: steward ? '/steward?tab=users&user=' + id : '/users?user=' + id,
      locale: 'en',
    },
  );
  if (!steward)
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
  await screen.findByRole('heading', { name: person.username });
  const tab = (name: string) => view.user.click(screen.getByRole('tab', { name }));
  const click = (name: string) => view.user.click(button(name));
  const review = async () => {
    await tab(copy.tabPenalties);
    edit(copy.banReason, '  Test review  ');
    edit(copy.banDurationDays, '2');
    await click(copy.ban);
    return screen.findByRole('alertdialog');
  };
  return {
    tab,
    click,
    user: view.user,
    writes,
    review,
    allowReads: () => {
      refuseReads = false;
    },
  };
}

it('keeps the original text and distinguishes an incomplete number from an explicit permanent ban', async () => {
  const { click, user, writes } = await setup();
  await click(copy.banAction);
  await waitFor(() => expect(field(copy.banReason)).toHaveFocus());
  expect(screen.queryByRole('button', { name: copy.banAction })).toBeNull();
  edit(copy.banReason, reason);
  for (const value of ['', '-', '1e', '+', '0', '-2', '1.5', '3661']) {
    edit(copy.banDurationDays, value);
    expect(field(copy.banDurationDays)).toHaveValue(value);
    expect(button(copy.ban)).toBeDisabled();
  }
  edit(copy.banDurationDays, '2');
  expect(button(copy.ban)).toBeEnabled();
  for (const value of [reason + '字', 'invalid\u0085reason', '   ']) {
    edit(copy.banReason, value);
    expect(field(copy.banReason)).toHaveValue(value);
    expect(button(copy.ban)).toBeDisabled();
  }
  edit(copy.banReason, reason);
  await click(copy.ban);
  const dialog = await screen.findByRole('alertdialog');
  for (const part of ['Same name', '#7', '2 days', reason]) expect(dialog).toHaveTextContent(part);
  expect(dialog).not.toHaveTextContent('#8');
  await click(en.common.cancel);
  expect(field(copy.banReason)).toHaveValue(reason);
  expect(field(copy.banDurationDays)).toHaveValue('2');
  await user.selectOptions(field(copy.banDurationUnit), 'permanent');
  expect(screen.queryByLabelText(copy.banDurationDays)).not.toBeInTheDocument();
  await click(copy.ban);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent(copy.banPermanent);
  expect(writes).toHaveLength(0);
  await click(copy.banPermanent);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toEqual({ reason, duration_seconds: null, expected_revision: '1' });
});

it('honors a seconds-only limit without offering days or a permanent ban', async () => {
  const { tab, click, writes } = await setup('limited');
  await tab(copy.tabPenalties);
  edit(copy.banReason, 'Review');
  const panel = screen.getByRole('tabpanel', { name: copy.tabPenalties });
  expect(within(panel).getByText(en.management.permissions.denied)).toBeVisible();
  expect(panel).toHaveTextContent(en.management.permissions.labels.users_penalties_read);
  expect(screen.queryByRole('option', { name: copy.banPermanent })).not.toBeInTheDocument();
  expect(screen.queryByRole('option', { name: copy.durationUnitDays })).not.toBeInTheDocument();
  for (const input of ['601', '', '0', '1e']) {
    edit(copy.banDurationSeconds, input);
    expect(button(copy.ban)).toBeDisabled();
  }
  edit(copy.banDurationSeconds, '600');
  await click(copy.ban);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('600 seconds');
  await click(en.common.cancel);
  expect(writes).toHaveLength(0);
});

it('requires an explicit choice even when only permanent bans are allowed', async () => {
  const { tab, user, click } = await setup('permanent');
  await tab(copy.tabPenalties);
  edit(copy.banReason, 'Review');
  expect(button(copy.ban)).toBeDisabled();
  await user.selectOptions(field(copy.banDurationUnit), 'permanent');
  await click(copy.ban);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent(copy.banPermanent);
});

it('shows the existing restriction and the other account number before unbanning', async () => {
  const { click, writes } = await setup('unban');
  await click(copy.unbanAction);
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('Same name');
  expect(dialog).toHaveTextContent('#8');
  expect(dialog).toHaveTextContent('Existing restriction');
  expect(dialog).not.toHaveTextContent('#7');
  await click(copy.unbanConfirm);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    path: '/admin/api/users/8/unban',
    body: { expected_revision: '1' },
  });
});

it('retries the exact reviewed action if the response was lost after the state changed', async () => {
  const { review, click, writes } = await setup('lost');
  await review();
  await click(copy.banConfirm);
  const retry = await screen.findByRole('button', { name: copy.restrictionRetry });
  expect(writes).toHaveLength(1);
  expect(writes[0].key).toBeTruthy();
  expect(writes[0].body).toEqual({
    reason: 'Test review',
    duration_seconds: 172800,
    expected_revision: '1',
  });
  await click(en.common.outcome.recheck);
  await waitFor(() => expect(retry).toBeEnabled());
  expect(writes).toHaveLength(1);
  await click(copy.restrictionRetry);
  const again = await screen.findByRole('alertdialog');
  expect(again).toHaveAccessibleName(copy.banRetryTitle);
  expect(again).toHaveTextContent('#7');
  expect(again).toHaveTextContent('Test review');
  expect(again).toHaveTextContent('2 days');
  fireEvent.click(within(again).getByRole('button', { name: copy.restrictionRetry }));
  await waitFor(() => expect(writes).toEqual([writes[0], writes[0]]));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(button(copy.unban)).toBeEnabled();
});

it('keeps a conflict draft until the operator reviews it against the new version', async () => {
  const { review, click, writes } = await setup('conflict');
  await review();
  await click(copy.banConfirm);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(field(copy.banReason)).toHaveValue('  Test review  ');
  expect(field(copy.banDurationDays)).toHaveValue('2');
  expect(writes).toHaveLength(1);
  await click(copy.ban);
  await click(copy.banConfirm);
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1].key).not.toBe(writes[0].key);
  expect(writes[1].body).toMatchObject({ expected_revision: '2', duration_seconds: 172800 });
});

it('only reloads after a confirmed ban when the first read fails', async () => {
  const { review, allowReads, click, writes } = await setup('refresh');
  await review();
  await click(copy.banConfirm);
  const check = await screen.findByRole('button', { name: en.common.outcome.recheck });
  expect(writes).toHaveLength(1);
  allowReads();
  fireEvent.click(check);
  await waitFor(() => expect(button(copy.unban)).toBeEnabled());
  expect(writes).toHaveLength(1);
});

it('checks the whole adjustment reason against the same account number', async () => {
  const { tab, click, writes } = await setup();
  await tab(copy.tabEconomy);
  edit(copy.economyPositiveAmount, '1');
  edit(copy.economyReason, reason + 'x');
  expect(button(copy.economySubmit)).toBeDisabled();
  edit(copy.economyReason, reason);
  await click(copy.economySubmit);
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('#7');
  expect(dialog).toHaveTextContent('Same name');
  expect(dialog).toHaveTextContent(reason);
  fireEvent.click(within(dialog).getByRole('button', { name: copy.economySubmit }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toMatchObject({ amount: '1', reason, expected_revision: '1' });
});

it('keeps a rejected ban visible for correction without clearing the form', async () => {
  const { review, click, user, writes } = await setup('invalid');
  const dialog = await review();
  await click(copy.banConfirm);
  await within(dialog).findByRole('alert');
  await user.keyboard('{Escape}');
  expect(field(copy.banReason)).toHaveValue('  Test review  ');
  expect(field(copy.banDurationDays)).toHaveValue('2');
  expect(writes).toHaveLength(1);
});

it('reviews the original balance change when the saved adjustment reply goes missing', async () => {
  const { tab, click, writes } = await setup('money-lost');
  await tab(copy.tabEconomy);
  edit(copy.economyPositiveAmount, '1');
  edit(copy.economyReason, 'Apply once');
  await click(copy.economySubmit);
  const first = await screen.findByRole('alertdialog');
  expect(first).toHaveTextContent('0 → 1');
  fireEvent.click(within(first).getByRole('button', { name: copy.economySubmit }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  await click(copy.economyRetry);
  const retry = await screen.findByRole('alertdialog');
  expect(retry).toHaveAccessibleName(copy.economyRetryTitle);
  expect(retry).toHaveTextContent(copy.economyRetryBody);
  expect(retry).toHaveTextContent('0 → 1');
  expect(retry).not.toHaveTextContent('1 → 2');
  fireEvent.click(within(retry).getByRole('button', { name: copy.economyRetry }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[0].key).toBeTruthy();
  expect(writes[1]).toEqual(writes[0]);
});
