import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { installNativeDialog } from '../../../test/unit/nativeDialog';
import { BlacklistManagement, BlacklistPage } from './BlacklistPage';
import { validDiscordID } from '@shared/utils/identifiers';

installNativeDialog();
afterEach(() => vi.unstubAllGlobals());

it('validates Discord IDs without losing numeric precision', () => {
  for (const id of ['123456789012345678', '18446744073709551615'])
    expect(validDiscordID(id)).toBe(true);
  for (const id of ['0', '01', '1e18', '18446744073709551616', '123 456'])
    expect(validDiscordID(id)).toBe(false);
});

it.each([false, true])(
  'adds and removes an identity with idempotency keys (lost remove response: %s)',
  async (loseRemoveResponse) => {
    let listed = false;
    let removeAttempts = 0;
    const writes: { path: string; body: unknown; key: string | null }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        );
        if (url.pathname === '/admin/api/session')
          return Response.json({ admin: { username: 'root' } });
        if (init?.method === 'POST') {
          writes.push({
            path: url.pathname,
            body: init.body ? JSON.parse(String(init.body)) : null,
            key: new Headers(init.headers).get('Idempotency-Key'),
          });
          if (url.pathname.endsWith('/remove') && loseRemoveResponse && removeAttempts++ === 0)
            return Response.json(
              { error: { code: 'unavailable', message: 'Response unavailable' } },
              { status: 503 },
            );
          listed = !url.pathname.endsWith('/remove');
          return new Response(null, { status: 204 });
        }
        if (url.pathname === '/admin/api/blacklist')
          return Response.json({
            data: listed
              ? [
                  {
                    discord_id: '123456789012345678',
                    reason: 'Policy violation',
                    version: 'a'.repeat(64),
                    event_count: '1',
                    created_at: 1800000000,
                    user_id: '42',
                  },
                ]
              : [],
            next_cursor: null,
            pagination: {
              page: '1',
              page_size: 20,
              total_items: listed ? '1' : '0',
              total_pages: '1',
            },
          });
        throw new Error('Unexpected request');
      }),
    );
    const rendered = await renderWithProviders(<BlacklistPage />, {
      station: 'admin',
      role: 'admin',
      route: '/blacklist',
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add to blacklist' })).toBeEnabled(),
    );
    await rendered.user.click(screen.getByRole('button', { name: 'Add to blacklist' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add and permanently ban' })).toBeEnabled(),
    );
    await rendered.user.type(screen.getByLabelText('Discord ID'), '123456789012345678');
    await rendered.user.type(screen.getByLabelText('Reason'), 'Policy violation');
    await rendered.user.click(screen.getByRole('button', { name: 'Add and permanently ban' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('123456789012345678');
    expect(dialog).toHaveTextContent('Policy violation');
    expect(writes).toHaveLength(0);
    await rendered.user.click(
      within(dialog).getByRole('button', { name: 'Add and permanently ban' }),
    );
    expect(await screen.findByRole('link', { name: /#42/ })).toBeVisible();
    await rendered.user.click(screen.getByRole('button', { name: /123456789012345678/ }));
    await rendered.user.click(screen.getByRole('menuitem', { name: 'Remove from blacklist' }));
    const removal = await screen.findByRole('alertdialog');
    expect(removal).toHaveTextContent('123456789012345678');
    expect(removal).toHaveTextContent('Policy violation');
    expect(removal).toHaveTextContent('This also deletes one recorded reason.');
    expect(writes).toHaveLength(1);
    await rendered.user.click(
      within(removal).getByRole('button', { name: 'Remove from blacklist' }),
    );
    if (loseRemoveResponse) {
      const retry = await screen.findByRole('button', { name: 'Retry this removal' });
      expect(retry).toBeVisible();
      expect(document.querySelector('.nb-expandable-panel:not([hidden])')).not.toBeInTheDocument();
      await rendered.user.click(retry);
    }
    expect(await screen.findByText(/Removed from the blacklist/)).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: /#42/ })).not.toBeInTheDocument(),
    );
    expect(writes.map((entry) => entry.path)).toEqual([
      '/admin/api/blacklist',
      '/admin/api/blacklist/123456789012345678/remove',
      ...(loseRemoveResponse ? ['/admin/api/blacklist/123456789012345678/remove'] : []),
    ]);
    expect(writes[0]?.body).toEqual({
      discord_id: '123456789012345678',
      reason: 'Policy violation',
    });
    expect(writes.every((entry) => /^[A-Za-z0-9_-]{22}$/.test(entry.key ?? ''))).toBe(true);
    expect(writes[1]?.body).toEqual({ expected_version: 'a'.repeat(64) });
    expect(writes[1]?.body).toEqual({ expected_version: 'a'.repeat(64) });
    expect(writes[0]?.key).not.toBe(writes[1]?.key);
    if (loseRemoveResponse) expect(writes[2]).toEqual(writes[1]);
  },
);

it.each(['admin', 'steward'] as const)(
  'keeps the %s event page and list page independent',
  async (role) => {
    const id = '123456789012345678';
    const base = role === 'admin' ? '/admin/api/blacklist' : '/api/steward/blacklist';
    const reads: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        );
        const page = url.searchParams.get('page')!;
        const size = Number(url.searchParams.get('page_size'));
        reads.push(url.pathname + '?' + url.searchParams);
        if (url.pathname === base)
          return Response.json({
            data: [
              { discord_id: id, reason: 'Policy violation', created_at: 1800000000, user_id: null },
            ],
            next_cursor: null,
            pagination: { page, page_size: size, total_items: '21', total_pages: '2' },
          });
        expect(url.pathname).toBe(base + '/' + id + '/events');
        const length = Math.min(size, 75 - (Number(page) - 1) * size);
        return Response.json({
          data: Array.from({ length }, (_, i) => {
            const seq = (Number(page) - 1) * size + i + 1;
            return {
              id: String(seq),
              actor_kind: 'automatic',
              actor_user_id: null,
              safe_note: 'Event ' + seq,
              reason_codes: [],
              created_at: 1800000000,
            };
          }),
          next_cursor: null,
          pagination: {
            page,
            page_size: size,
            total_items: '75',
            total_pages: String(Math.ceil(75 / size)),
          },
        });
      }),
    );
    const rendered = await renderWithProviders(
      <BlacklistManagement
        role={role}
        accountID="reader"
        sessionError={null}
        sessionFetching={false}
        refreshSession={() => {}}
      />,
      {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'level5',
        route:
          '/blacklist?q=Policy&page=2&page_size=20&event_account=' +
          id +
          '&event_page=3&event_page_size=10',
      },
    );
    const heading = await screen.findByRole('heading', { name: 'Events: ' + id });
    const events = within(heading.closest('.card') as HTMLElement);
    expect(await events.findByText('Event 21')).toBeVisible();
    await rendered.user.selectOptions(
      events.getByRole('combobox', { name: 'Items per page' }),
      '50',
    );
    expect(await events.findByText('Event 50')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Events: ' + id })).toHaveFocus();
    await rendered.user.click(events.getByRole('button', { name: 'Next' }));
    expect(await events.findByText('Event 75')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Events: ' + id })).toHaveFocus();
    expect(reads.filter((read) => read.startsWith(base + '?'))).toHaveLength(1);
    expect(reads[0]).toContain('page=2');
    expect(reads[0]).toContain('q=Policy');
  },
);

const identity = '123456789012345678';
const other = '123456789012345679';
function directoryPage(id = identity, checked = true) {
  return Response.json({
    data: [
      {
        discord_id: id,
        reason: 'Initial note',
        created_at: 1800000000,
        user_id: '42',
        ...(checked ? { event_count: '2', version: 'a'.repeat(64) } : {}),
      },
    ],
    next_cursor: null,
    pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
  });
}

async function showList(route: string, steward = false) {
  const view = await renderWithProviders(
    <BlacklistManagement
      role={steward ? 'steward' : 'admin'}
      accountID="reader"
      sessionError={null}
      sessionFetching={false}
      refreshSession={() => {}}
    />,
    {
      station: steward ? 'user' : 'admin',
      role: steward ? 'level5' : 'admin',
      locale: 'en',
      route,
    },
  );
  if (!steward)
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'reader' } });
  return view;
}

it('allows a read-only steward to inspect notes without offering unavailable user and write actions', async () => {
  const reads: URL[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      window.location.origin,
    );
    reads.push(url);
    return directoryPage(url.searchParams.get('discord_id') ?? identity, false);
  });
  const { user } = await showList(
    '/steward?tab=blacklist&event_account=1&event_account=2&discord_id=' + identity,
    true,
  );
  expect(await screen.findByText('Account #42')).toBeVisible();
  expect(screen.queryByRole('link', { name: /#42/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Add to blacklist' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Clear event selection' }));
  await user.click(screen.getByText(/More filters/));
  const id = screen.getByLabelText('Exact Discord ID');
  await user.clear(id);
  await user.type(id, other);
  expect(screen.queryByText('Initial note')).toBeNull();
  await user.selectOptions(screen.getByLabelText('First actor type'), 'admin');
  await user.click(await screen.findByRole('button', { name: 'Action: ' + other }));
  expect(screen.getByRole('menuitem', { name: 'Events' })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  expect(screen.queryByRole('menuitem', { name: 'Remove from blacklist' })).toBeNull();
  expect(reads.map((x) => x.pathname)).toEqual([
    '/api/steward/blacklist',
    '/api/steward/blacklist',
  ]);
  expect(Object.fromEntries(reads[1]!.searchParams)).toMatchObject({
    actor_kind: 'admin',
    discord_id: other,
  });
});

it('keeps the other filters when removing a repeated one, and waits for a valid actor and ID', async () => {
  const reads: URL[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      window.location.origin,
    );
    reads.push(url);
    return directoryPage();
  });
  const { user } = await showList(
    '/blacklist?q=one&q=two&actor_kind=obsolete&discord_id=%20&actor_user_id=7',
  );
  const id = screen.getByLabelText('Exact Discord ID');
  expect(id).toHaveAttribute('aria-invalid', 'true');
  await user.click(screen.getByRole('button', { name: 'Clear this filter' }));
  await user.selectOptions(screen.getByLabelText('First actor type'), 'admin');
  expect(reads).toHaveLength(0);
  await user.clear(id);
  await user.type(id, identity + '{Enter}');
  await screen.findByText('Initial note');
  expect(reads).toHaveLength(1);
  expect(Object.fromEntries(reads[0]!.searchParams)).toMatchObject({
    actor_kind: 'admin',
    actor_user_id: '7',
    discord_id: identity,
  });
  expect(reads[0]!.searchParams.has('q')).toBe(false);
});

it('keeps old lists readable until the server can check a removal', async () => {
  let reads = 0;
  vi.stubGlobal('fetch', async () => directoryPage(identity, ++reads > 1));
  const { user } = await showList('/blacklist');
  const reload = await screen.findByRole('button', { name: 'Reload blacklist' });
  const menu = () => screen.getByRole('button', { name: 'Action: ' + identity });
  await user.click(menu());
  expect(screen.getByRole('menuitem', { name: 'Remove from blacklist' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  expect(screen.getByRole('menuitem', { name: 'Events' })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await user.keyboard('{Escape}');
  await user.click(reload);
  await waitFor(() => expect(reload).not.toBeInTheDocument());
  await user.click(menu());
  await user.click(screen.getByRole('menuitem', { name: 'Remove from blacklist' }));
  expect(await screen.findByRole('alertdialog')).toHaveTextContent(
    'This also deletes 2 recorded reasons.',
  );
  expect(reads).toBe(2);
});

it('requires fresh confirmation after a rejection, but retries an uncertain addition with its original identity', async () => {
  const writes: { body: unknown; key: string | null }[] = [];
  vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'POST') return directoryPage();
    writes.push({
      body: JSON.parse(String(init.body)),
      key: new Headers(init.headers).get('Idempotency-Key'),
    });
    if (writes.length === 1)
      return Response.json(
        { error: { code: 'invalid_request', message: 'Invalid input' } },
        { status: 400 },
      );
    if (writes.length === 2)
      return Response.json(
        { error: { code: 'unavailable', message: 'Unavailable' } },
        { status: 503 },
      );
    return new Response(null, { status: 204 });
  });
  const { user } = await showList('/blacklist');
  await screen.findByText('Initial note');
  await user.click(screen.getByRole('button', { name: 'Add to blacklist' }));
  const target = screen.getByLabelText('Discord ID');
  const note = screen.getByLabelText('Reason');
  const submit = async (id: string, reason: string) => {
    await user.clear(target);
    await user.type(target, id);
    await user.clear(note);
    await user.type(note, reason);
    await user.click(screen.getByRole('button', { name: 'Add and permanently ban' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(id);
    expect(dialog).toHaveTextContent(reason);
    await user.click(within(dialog).getByRole('button', { name: 'Add and permanently ban' }));
  };
  await submit(identity, 'First input');
  await waitFor(() => expect(target).toBeEnabled());
  expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  await submit(other, 'Second input');
  expect(writes).toHaveLength(2);
  const retry = await screen.findByRole('button', { name: 'Retry this addition' });
  expect(target).toBeDisabled();
  expect(note).toBeDisabled();
  expect(writes[1]!.body).toEqual({ discord_id: other, reason: 'Second input' });
  expect(writes[1]!.key).not.toBe(writes[0]!.key);
  await user.click(retry);
  await screen.findByText(/Added to the blacklist/);
  expect(writes[2]).toEqual(writes[1]);
});
