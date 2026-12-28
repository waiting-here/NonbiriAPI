import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installNativeDialog } from '../../../../../test/unit/nativeDialog';
import { renderWithProviders } from '../../../../../test/unit/support';
import type { UserProfile } from '../types';
import { ConnectionsWorkspace } from './ConnectionsWorkspace';
import { CredentialPicker } from './CredentialPicker';

installNativeDialog();

const account: UserProfile = {
  id: '1',
  username: 'model-page-user',
  avatar: null,
  avatar_url: null,
  guild_nick: null,
  guild_avatar_url: null,
  lang: '',
  is_banned: false,
  banned_until: null,
  charity_suspended_until: null,
  endpoint_limit: null,
  effective_endpoint_limit: '20',
  rpm_limit: null,
  effective_rpm_limit: '60',
  concurrency_limit: null,
  effective_concurrency_limit: '10',
  global_rpm_limit: null,
  effective_global_rpm_limit: '60',
  light_rpm_limit: null,
  effective_light_rpm_limit: '30',
  light_concurrency_limit: null,
  effective_light_concurrency_limit: '15',
  balance: '1000',
  game_balance: '0',
  donation_credit: '0',
  effective_level: 2,
  level_display_name: 'Member',
  game_profile_public: false,
  charity_profile_public: false,
  automatic_restrictions: [],
  created_at: 1_700_000_000,
  updated_at: 1_700_000_001,
  usage: {
    total_requests: '0',
    total_uncached_input_tokens: '0',
    total_cache_write_input_tokens: '0',
    total_cache_read_input_tokens: '0',
    total_output_tokens: '0',
    total_prompt_tokens: '0',
    total_completion_tokens: '0',
    total_unknown_usage_requests: '0',
  },
};

const connection = {
  id: '2',
  name: 'Connection 2',
  display_name: 'My API provider',
  note: 'For personal projects',
  primary_entry: { id: '11', base_url: 'https://api.example/v1', note: 'Primary service' },
  revision: '1',
  entry_count: '2',
  credential_count: '1',
  created_at: 1700000000,
  updated_at: 1700000001,
};
const page = (data: unknown[]) => ({
  data,
  next_cursor: null,
  pagination: { page: '1', page_size: 20, total_items: String(data.length), total_pages: '1' },
});
const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const credential = {
  id: '7',
  connection_id: connection.id,
  note: 'Project credential',
  enabled: true,
  revision: '1',
  credential_version: '1',
  display_head: 'head',
  display_tail: 'tail',
  created_at: 1700000000,
  updated_at: 1700000000,
};

function connectionReads() {
  const paths: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const path = new URL(String(input), 'https://fixture.example').pathname;
    paths.push(path);
    if (path === '/api/connections/2') return json(connection);
    if (path === '/api/connections/2/entries') return json(page([]));
    if (path === '/api/connections/2/credentials') return json(page([credential]));
    if (path === '/api/connections/2/key-matrix')
      return json({ connection, endpoints: [], credentials: [], orphaned_endpoint_keys: [] });
    if (path === '/api/credentials/7') return json(credential);
    if (path === '/api/credentials/7/impact')
      return json({
        ...page([]),
        kind: 'personal',
        summary: { endpoint_keys: '0', donation_keys: '0', discovery_sources: '0' },
      });
    throw new Error('Unexpected request: ' + path);
  });
  vi.stubGlobal('fetch', fetch);
  return { paths, fetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('connection identification', () => {
  it('shows entry context without per-row reads, searches entry text, and preserves the edit name', async () => {
    const requests: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'https://fixture.example');
        requests.push(url);
        if (url.pathname === '/api/connections') return json(page([connection]));
        if (url.pathname === '/api/connections/2') return json(connection);
        if (url.pathname === '/api/connections/2/entries') return json(page([]));
        throw new Error('Unexpected request: ' + url.pathname);
      }),
    );
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?endpoint_id=99&key_id=88&focus_key_id=88&entry_id=99&credential_id=77',
    });
    const serviceLink = await screen.findByRole('link', { name: 'My API provider' });
    for (const field of ['endpoint_id', 'entry_id', 'key_id', 'focus_key_id', 'credential_id'])
      expect(
        new URL(serviceLink.getAttribute('href')!, 'https://fixture.example').searchParams.has(
          field,
        ),
      ).toBe(false);
    expect(screen.getByText(connection.primary_entry.base_url)).toHaveAttribute(
      'title',
      connection.primary_entry.base_url,
    );
    expect(screen.getByText(connection.primary_entry.note)).toBeVisible();
    expect(screen.getByText(connection.note)).toBeVisible();
    expect(screen.queryByText(connection.name)).not.toBeInTheDocument();
    expect(requests.map((request) => request.pathname)).toEqual(['/api/connections']);
    fireEvent.change(
      screen.getByRole('searchbox', {
        name: 'Search service names, endpoint URLs or notes',
        exact: true,
      }),
      {
        target: { value: 'api.example' },
      },
    );
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(requests.some((request) => request.searchParams.get('q') === 'api.example')).toBe(
        true,
      ),
    );
    await view.user.click(await screen.findByRole('link', { name: 'My API provider' }));
    await screen.findByRole('heading', { level: 1, name: 'My API provider' });
    await view.user.click(screen.getByRole('tab', { name: 'Service settings' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(connection.name);
    const back = screen.getByRole('link', { name: 'Back to my services' });
    expect(back.getAttribute('href')).toContain('connections_q=api.example');
  });

  it('lists only the current service keys and offers no cross-service navigation', async () => {
    const paths: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'https://fixture.example');
        paths.push(url.pathname);
        if (url.pathname === '/api/connections/2/credentials') return json(page([]));
        throw new Error('Unexpected request: ' + url.pathname);
      }),
    );
    await renderWithProviders(
      <CredentialPicker accountId={account.id} connectionId="2" onPick={vi.fn()} />,
      { station: 'user', role: 'user' },
    );
    await screen.findByRole('heading', { name: 'Choose a service key' });
    await waitFor(() => expect(paths).toEqual(['/api/connections/2/credentials']));
    expect(screen.queryByText('Choose from another connection')).not.toBeInTheDocument();
  });

  it('loads tabs on demand and preserves settings and new-key drafts when switching', async () => {
    const { paths } = connectionReads();
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?connection_id=2',
    });
    await screen.findByText('Add an endpoint, then choose the key and models to use.');
    expect(paths).toEqual(['/api/connections/2', '/api/connections/2/entries']);
    await view.user.click(screen.getByRole('tab', { name: 'Service settings' }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    await view.user.clear(name);
    await view.user.type(name, 'Unfinished name');
    await view.user.click(screen.getByRole('tab', { name: 'Keys' }));
    await view.user.click(await screen.findByRole('button', { name: 'Add new key' }));
    await view.user.type(
      await screen.findByLabelText('API key', { exact: true }),
      'synthetic-tab-draft',
    );
    await view.user.click(screen.getByRole('tab', { name: 'Endpoints' }));
    await view.user.click(screen.getByRole('tab', { name: 'Service settings' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Unfinished name');
    await view.user.click(screen.getByRole('tab', { name: 'Keys' }));
    expect(screen.getByLabelText('API key', { exact: true })).toHaveValue('synthetic-tab-draft');
  });

  it('keeps a legacy credential detail selected across tabs and returns to the key list', async () => {
    const { paths } = connectionReads();
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?connection_id=2&credential_id=7',
    });
    await screen.findByRole('heading', { name: credential.note });
    const back = screen.getByRole('button', { name: 'Back to service keys' });
    expect(screen.getByRole('tab', { name: 'Keys' })).toHaveAttribute('aria-selected', 'true');
    expect(paths).not.toContain('/api/connections/2/entries');
    await view.user.click(screen.getByRole('tab', { name: 'Endpoints' }));
    expect(back).not.toBeVisible();
    expect(screen.getByRole('tab', { name: 'Endpoints' })).toHaveAttribute('aria-selected', 'true');
    await view.user.click(screen.getByRole('tab', { name: 'Keys' }));
    expect(back).toBeVisible();
    expect(screen.getByRole('heading', { name: credential.note })).toBeVisible();
    await view.user.click(back);
    await screen.findByRole('table', { name: 'Keys' });
    expect(screen.getByRole('tab', { name: 'Keys' })).toHaveAttribute('aria-selected', 'true');
  });

  it.each(['disable', 'delete', 'purge'])(
    'keeps the reviewed credential after two lost replies (%s)',
    async (mode) => {
      const { fetch } = connectionReads();
      const normal = fetch.getMockImplementation()!;
      const calls: Array<{ key: string | null; body: string; method: string; path: string }> = [];
      let done = false;
      fetch.mockImplementation(async (input, init) => {
        const url = new URL(String(input), 'https://fixture.example');
        if (
          init?.method &&
          init.method !== 'GET' &&
          url.pathname.startsWith('/api/credentials/7')
        ) {
          calls.push({
            key: new Headers(init.headers).get('Idempotency-Key'),
            body: String(init.body),
            method: init.method,
            path: url.pathname,
          });
          if (calls.length < 3) throw new TypeError('offline');
          done = true;
          if (mode === 'disable') return json({ ...credential, revision: '2', enabled: false });
          return new Response(null, { status: 204 });
        }
        if (done && url.pathname === '/api/credentials/7') {
          if (mode === 'disable') return json({ ...credential, revision: '2', enabled: false });
          return Response.json({ error: { code: 'not_found', message: 'Gone' } }, { status: 404 });
        }
        if (done && url.pathname === '/api/connections/2/credentials' && mode !== 'disable')
          return json(page([]));
        return normal(input, init);
      });
      const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
        station: 'user',
        role: 'user',
        route: '/endpoints?connection_id=2&credential_id=7',
      });
      view.queryClient.setQueryData(['user', 'session'], { user: account });
      const label =
        mode === 'disable'
          ? 'Disable service key'
          : mode === 'purge'
            ? 'Delete key and entries'
            : 'Delete key, keep entries';
      await view.user.click(await screen.findByRole('button', { name: label }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent(credential.note);
      expect(dialog).toHaveTextContent('head••••tail');
      await view.user.click(
        within(dialog).getByRole('button', { name: mode === 'disable' ? 'Disable' : label }),
      );
      const retry = await within(dialog).findByRole('button', {
        name: 'Retry the original action',
      });
      await waitFor(() => expect(retry).toBeEnabled());
      expect(calls).toHaveLength(2);
      expect(screen.queryByRole('button', { name: 'Check saved result' })).toBeNull();
      await view.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await view.user.click(screen.getByRole('button', { name: label }));
      expect(calls).toHaveLength(2);
      await view.user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Retry the original action',
        }),
      );
      expect(
        await screen.findByRole('button', { name: mode === 'disable' ? 'Enable' : 'Add new key' }),
      ).toBeVisible();
      expect(calls).toHaveLength(3);
      expect(calls[0]?.key).toBeTruthy();
      expect(calls).toEqual(Array(3).fill(calls[0]));
    },
  );
  it('keeps a pending key decision tied to its original name on background refresh', async () => {
    const { fetch } = connectionReads();
    const normal = fetch.getMockImplementation()!;
    let current = credential;
    fetch.mockImplementation(async (input, init) => {
      if (new URL(String(input), 'https://fixture.example').pathname === '/api/credentials/7')
        return json(current);
      return normal(input, init);
    });
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?connection_id=2&credential_id=7',
    });
    view.queryClient.setQueryData(['user', 'session'], { user: account });
    const label = 'Delete key and entries';
    await view.user.click(await screen.findByRole('button', { name: label }));
    const dialog = screen.getByRole('alertdialog');
    current = { ...credential, revision: '2', note: 'New name' };
    await act(() =>
      view.queryClient.refetchQueries({ predicate: (q) => q.queryKey.includes('credential') }),
    );
    await within(dialog).findByText(/This item changed/);
    expect(dialog).toHaveTextContent(credential.note);
    expect(dialog).not.toHaveTextContent('New name');
    expect(within(dialog).getByRole('button', { name: label })).toBeDisabled();
    await view.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await view.user.click(screen.getByRole('button', { name: label }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('New name');
  });

  it('closes a deleted credential and refreshes its service list even when its detail now returns 404', async () => {
    const { fetch } = connectionReads();
    const normal = fetch.getMockImplementation()!;
    let deleted = false;
    const writes: unknown[] = [];
    fetch.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://fixture.example').pathname;
      if (path === '/api/credentials/7' && init?.method === 'DELETE') {
        writes.push(JSON.parse(String(init.body)));
        deleted = true;
        return new Response(null, { status: 204 });
      }
      if (deleted && path === '/api/credentials/7')
        return Response.json({ error: { code: 'not_found', message: 'Removed' } }, { status: 404 });
      if (deleted && path === '/api/connections/2/credentials') return json(page([]));
      return normal(input, init);
    });
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?connection_id=2&credential_id=7',
    });
    view.queryClient.setQueryData(['user', 'session'], { user: account });
    await view.user.click(await screen.findByRole('button', { name: 'Delete key, keep entries' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('manual model lists stay');
    await view.user.click(within(dialog).getByRole('button', { name: 'Delete key, keep entries' }));
    await screen.findByRole('button', { name: 'Add new key' });
    expect(screen.queryByRole('heading', { name: credential.note })).not.toBeInTheDocument();
    expect(writes).toEqual([{ expected_revision: '1' }]);
  });

  it('lets a pending rotation assessment fail, retry and adopt a newer credential revision before entering a new secret', async () => {
    const { fetch } = connectionReads();
    const normal = fetch.getMockImplementation()!;
    let finish!: (result: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    let assessments = 0;
    let waitingForRetry = true;
    fetch.mockImplementation(async (input, init) => {
      if (
        new URL(String(input), 'https://fixture.example').pathname === '/api/credentials/7/impact'
      ) {
        assessments++;
        if (waitingForRetry) return pending;
      }
      return normal(input, init);
    });
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?connection_id=2&credential_id=7',
    });
    await view.user.click(await screen.findByRole('button', { name: 'Replace key secret' }));
    const rotation = await screen.findByRole('region', { name: 'Replace key secret' });
    const secretLabel = view.i18n.t('common.connections.newSecret');
    expect(within(rotation).queryByLabelText(secretLabel)).not.toBeInTheDocument();
    await act(async () => {
      finish(
        Response.json(
          { error: { code: 'invalid_request', message: 'Assessment unavailable' } },
          { status: 400 },
        ),
      );
      await pending;
    });
    const retry = await within(rotation).findByRole('button', { name: /retry|try again/i });
    expect(within(rotation).queryByLabelText(secretLabel)).not.toBeInTheDocument();
    waitingForRetry = false;
    await view.user.click(retry);
    await within(rotation).findByLabelText(secretLabel);
    act(() =>
      view.queryClient.setQueryData(
        ['user', 'core', 'account', '1', 'connections', 'credential', '7'],
        { ...credential, revision: '2' },
      ),
    );
    await within(rotation).findByText(view.i18n.t('user.services.rotationRevisionChanged'));
    expect(within(rotation).queryByLabelText(secretLabel)).not.toBeInTheDocument();
    const proceed = within(rotation).getByRole('button', {
      name: 'Continue with current revision',
    });
    await waitFor(() => expect(proceed).toBeEnabled());
    await view.user.click(proceed);
    await within(rotation).findByLabelText(secretLabel);
    expect(assessments).toBeGreaterThanOrEqual(3);
  });

  it.each([false, true])(
    'finishes loading keys and preserves a rejected settings draft across tabs (read failed: %s)',
    async (failRead) => {
      const { fetch } = connectionReads();
      const read = fetch.getMockImplementation()!;
      let rejectSave!: () => void;
      let releaseKeys!: () => void;
      let writes = 0;
      let updated = false;
      let unavailable = failRead;
      const keys: (AbortSignal | null | undefined)[] = [];
      const rejected = (status: number) =>
        new Response(
          JSON.stringify({
            error: {
              code: status === 409 ? 'conflict' : 'unavailable',
              message: 'Reload the service',
            },
          }),
          { status, headers: { 'content-type': 'application/json' } },
        );
      fetch.mockImplementation(async (input, init) => {
        const path = new URL(String(input), 'https://fixture.example').pathname;
        if (path === '/api/connections/2/credentials') {
          keys.push(init?.signal);
          await new Promise<void>((resolve) => {
            releaseKeys = resolve;
          });
        }
        if (path === '/api/connections/2') {
          if (init?.method === 'PATCH') {
            writes++;
            await new Promise<void>((resolve) => {
              rejectSave = resolve;
            });
            updated = true;
            return rejected(409);
          }
          if (updated)
            return unavailable
              ? rejected(503)
              : json({ ...connection, name: 'Other tab', revision: '2' });
        }
        return read(input, init);
      });
      const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
        station: 'user',
        role: 'user',
        route: '/endpoints?connection_id=2&connection_view=settings',
      });
      view.queryClient.setQueryData(['user', 'session'], { user: account });
      const draft = await screen.findByRole('textbox', { name: 'Name' });
      await view.user.clear(draft);
      await view.user.type(draft, 'Local draft');
      await view.user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(writes).toBe(1));
      await view.user.click(screen.getByRole('tab', { name: 'Keys' }));
      await waitFor(() => expect(keys).toHaveLength(1));
      await act(async () => rejectSave());
      if (failRead) await screen.findByRole('button', { name: 'Retry' });
      else await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
      await act(async () => releaseKeys());
      expect(keys[0]?.aborted).toBe(false);
      if (failRead) {
        expect(screen.queryByRole('button', { name: 'Add new key' })).toBeNull();
        unavailable = false;
        await view.user.click(screen.getByRole('button', { name: 'Retry' }));
      }
      await screen.findAllByText(credential.note);
      await view.user.click(screen.getByRole('tab', { name: 'Service settings' }));
      expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Local draft');
      expect(screen.getByText('Other tab')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Continue with current revision' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(writes).toBe(1);
      expect(keys).toHaveLength(1);
    },
  );

  it('finishes an in-flight settings save after switching tabs without losing the request', async () => {
    const reads = connectionReads();
    const originalRead = reads.fetch.getMockImplementation()!;
    let finish!: () => void;
    const signals: (AbortSignal | null | undefined)[] = [];
    const expectedRevisions: unknown[] = [];
    let revision = 1;
    reads.fetch.mockImplementation(async (input, init) => {
      if (init?.method === 'PATCH') {
        signals.push(init.signal);
        expectedRevisions.push(JSON.parse(String(init.body)).expected_revision);
        if (expectedRevisions.length === 1)
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        revision++;
        return json({
          ...connection,
          name: JSON.parse(String(init.body)).name,
          revision: String(revision),
        });
      }
      if (
        revision > 1 &&
        new URL(String(input), 'https://fixture.example').pathname === '/api/connections/2'
      )
        return json({ ...connection, name: 'Saved name', revision: String(revision) });
      return originalRead(input, init);
    });
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?connection_id=2&connection_view=settings',
    });
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: account.id, username: account.username, effective_level: 2 },
    });
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await view.user.clear(name);
    await view.user.type(name, 'Saved name');
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(signals).toHaveLength(1));
    await view.user.click(screen.getByRole('tab', { name: 'Keys' }));
    expect(signals[0]?.aborted).toBe(false);
    await act(async () => finish());
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(screen.getByRole('tab', { name: 'Keys' })).toHaveAttribute('aria-selected', 'true');
    await view.user.click(screen.getByRole('tab', { name: 'Service settings' }));
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Saved name'),
    );
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(expectedRevisions).toEqual(['1', '2']));
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
  });

  it('creates a usable key for the only endpoint from the main add button', async () => {
    const reads = connectionReads();
    const originalRead = reads.fetch.getMockImplementation()!;
    const endpoint = JSON.parse(
      readFileSync(resolve(process.cwd(), '../internal/resources/testdata/endpoint.json'), 'utf8'),
    );
    const writes: string[][] = [];
    reads.fetch.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://fixture.example').pathname;
      if (path === '/api/connections/2/entries') {
        return json(page([{ ...endpoint, connection_id: '2' }]));
      }
      if (init?.method === 'POST' && path === '/api/connections/2/keys') {
        writes.push(JSON.parse(String(init.body)).endpoint_ids);
        return json({ ...credential, grants: [] });
      }
      return originalRead(input, init);
    });
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?connection_id=2&connection_view=credentials',
    });
    view.queryClient.setQueryData(['user', 'session'], { user: account });
    await view.user.click(await screen.findByRole('button', { name: 'Add new key' }));
    const sheet = within(await screen.findByRole('region', { name: 'Add new key' }));
    await view.user.type(await sheet.findByLabelText('API key'), 'fixture-credential');
    await view.user.click(sheet.getByLabelText('I am authorized to use and grant this credential'));
    await view.user.click(sheet.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(writes).toEqual([[endpoint.id]]));
    expect(await screen.findByRole('heading', { name: credential.note })).toBeVisible();
  });

  it('keeps endpoint choices across searches and pages without loading the grant grid', async () => {
    const reads = connectionReads();
    const originalRead = reads.fetch.getMockImplementation()!;
    const base = JSON.parse(
      readFileSync(resolve(process.cwd(), '../internal/resources/testdata/endpoint.json'), 'utf8'),
    );
    const endpoints = Array.from({ length: 140 }, (_, index) => ({
      ...base,
      id: String(index + 1),
      note: 'Endpoint ' + (index + 1),
      connection_id: connection.id,
    }));
    const writes: string[][] = [];
    reads.fetch.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://fixture.example');
      if (url.pathname === '/api/connections/2/entries') {
        const query = url.searchParams.get('q') || '';
        const items = endpoints.filter((e) => e.note.includes(query));
        const size = Number(url.searchParams.get('page_size'));
        const num = Number(url.searchParams.get('page'));
        return json({
          data: items.slice((num - 1) * size, num * size),
          next_cursor: null,
          pagination: {
            page: String(num),
            page_size: size,
            total_items: String(items.length),
            total_pages: String(Math.max(1, Math.ceil(items.length / size))),
          },
        });
      }
      if (init?.method === 'POST' && url.pathname === '/api/connections/2/keys') {
        writes.push(JSON.parse(String(init.body)).endpoint_ids);
        return json({ ...credential, grants: [] });
      }
      return originalRead(input, init);
    });
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?connection_id=2&connection_view=credentials',
    });
    view.queryClient.setQueryData(['user', 'session'], { user: account });
    await view.user.click(await screen.findByRole('button', { name: 'Add new key' }));
    const form = within(await screen.findByRole('region', { name: 'Add new key' }));
    const search = await form.findByRole('searchbox');
    const bulk = () => form.getByRole('button', { name: 'Select all endpoints on this page' });
    await view.user.click(form.getByRole('checkbox', { name: 'Endpoint 1' }));
    await view.user.click(within(form.getByRole('navigation')).getByRole('button', { name: '2' }));
    await form.findByRole('checkbox', { name: 'Endpoint 21' });
    await view.user.click(bulk());
    await view.user.type(search, 'Endpoint 140{Enter}');
    await view.user.click(await form.findByRole('checkbox', { name: 'Endpoint 140' }));
    await view.user.clear(search);
    await view.user.type(search, '{Enter}');
    expect(await form.findByRole('checkbox', { name: 'Endpoint 1' })).toBeChecked();
    expect(form.getByRole('checkbox', { name: 'Endpoint 2' })).not.toBeChecked();
    const size = () => form.getByRole('combobox', { name: 'Items per page' });
    await view.user.selectOptions(size(), '100');
    await form.findByRole('checkbox', { name: 'Endpoint 100' });
    await view.user.click(bulk());
    await view.user.selectOptions(size(), '20');
    await view.user.click(await form.findByRole('button', { name: '6' }));
    await form.findByRole('checkbox', { name: 'Endpoint 101' });
    await view.user.click(bulk());
    await view.user.click(form.getByRole('button', { name: '7' }));
    await form.findByRole('checkbox', { name: 'Endpoint 121' });
    expect(bulk()).toBeDisabled();
    for (let id = 121; id <= 127; id++) {
      await view.user.click(form.getByRole('checkbox', { name: 'Endpoint ' + id }));
    }
    expect(form.getByRole('checkbox', { name: 'Endpoint 128' })).toBeDisabled();
    expect(form.getByRole('checkbox', { name: 'Endpoint 140' })).toBeEnabled();
    await view.user.type(form.getByLabelText('API key'), 'synthetic-many-endpoints');
    await view.user.click(form.getByLabelText('I am authorized to use and grant this credential'));
    await view.user.click(form.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].map(Number).sort((a, b) => a - b)).toEqual([
      ...Array.from({ length: 127 }, (_, i) => i + 1),
      140,
    ]);
    expect(reads.paths).not.toContain('/api/connections/2/key-matrix');
  }, 10000);

  it('opens endpoint management from the large service matrix and preserves the key list filter', async () => {
    const reads = connectionReads();
    const originalRead = reads.fetch.getMockImplementation()!;
    reads.fetch.mockImplementation(async (input, init) =>
      new URL(String(input), 'https://fixture.example').pathname === '/api/connections/2/key-matrix'
        ? json({ paged: true })
        : originalRead(input, init),
    );
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route:
        '/endpoints?connection_id=2&connection_view=credentials&connection-credentials_q=Project',
    });
    await view.user.click(await screen.findByText('Key access by endpoint'));
    await view.user.click(await screen.findByRole('button', { name: 'Manage grants by endpoint' }));
    expect(screen.getByRole('tab', { name: 'Endpoints' })).toHaveAttribute('aria-selected', 'true');
    await view.user.click(screen.getByRole('tab', { name: 'Keys' }));
    expect(
      screen.getByRole('searchbox', {
        name: 'Search by key name, visible prefix or suffix',
        exact: true,
      }),
    ).toHaveValue('Project');
  });

  it('resumes the committed matrix grant and removes only the selected existing grant', async () => {
    const { fetch } = connectionReads();
    const originalRead = fetch.getMockImplementation()!;
    const resourceFixture = (name: string) =>
      JSON.parse(
        readFileSync(resolve(process.cwd(), '../internal/resources/testdata', name), 'utf8'),
      );
    const endpoint = { ...resourceFixture('endpoint.json'), connection_id: connection.id };
    const grant = { ...resourceFixture('endpoint_key.json'), credential_id: credential.id };
    const sibling = { ...grant, id: '22', note: 'Streaming only' };
    const grants = new Map<string, typeof grant>();
    const requests: { key: string | null; body: string }[] = [];
    let detached = false;
    let releaseMatrix!: () => void;
    const matrixGate = new Promise<void>((resolve) => {
      releaseMatrix = resolve;
    });
    fetch.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://fixture.example').pathname;
      if (path === '/api/connections/2/key-matrix' && !detached && requests.length >= 3)
        await matrixGate;
      if (path === '/api/connections/2/key-matrix' && detached)
        throw new TypeError('Matrix refresh unavailable');
      if (path === '/api/connections/2/key-matrix')
        return json({
          connection,
          endpoints: [endpoint],
          credentials: [{ ...credential, grants: [...grants.values()] }],
          orphaned_endpoint_keys: [],
        });
      if (init?.method === 'POST' && path === '/api/endpoints/11/keys') {
        const key = new Headers(init.headers).get('Idempotency-Key');
        requests.push({ key, body: String(init.body) });
        if (requests.length === 1) {
          grants.set(grant.id, grant);
          // Another valid authorization already exists when the matrix is refreshed.
          grants.set(sibling.id, sibling);
        }
        if (requests.length <= 2) throw new TypeError('Response lost');
        if (key !== requests[0].key) throw new Error('Unexpected new write');
        return new Response(JSON.stringify(grant), { status: 201 });
      }
      if (init?.method === 'DELETE' && path === '/api/endpoints/11/keys/22') {
        grants.delete(sibling.id);
        detached = true;
        return new Response(null, { status: 204 });
      }
      return originalRead(input, init);
    });
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?connection_id=2&connection_view=credentials',
    });
    view.queryClient.setQueryData(['user', 'session'], { user: account });
    await view.user.click(await screen.findByText('Key access by endpoint'));
    await view.user.click(await screen.findByRole('checkbox', { name: endpoint.note }));
    const retryRequest = await screen.findByRole('button', { name: 'Retry the original action' });
    expect(screen.queryByRole('button', { name: 'Check saved result' })).toBeNull();
    expect(requests).toHaveLength(2);
    await view.user.click(retryRequest);
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: endpoint.note })).toBeChecked(),
    );
    expect(screen.getByRole('checkbox', { name: endpoint.note })).toBeEnabled();
    releaseMatrix();
    expect(await screen.findByRole('checkbox', { name: endpoint.note + ' · #21' })).toBeChecked();
    const remove = screen.getByRole('checkbox', { name: endpoint.note + ' · #22' });
    expect(remove).toHaveAccessibleDescription(sibling.note);
    expect(requests[0].key).toBeTruthy();
    expect(requests).toEqual(Array(3).fill(requests[0]));
    await view.user.click(remove);
    const prompt = await screen.findByRole('alertdialog');
    expect(prompt).toHaveTextContent(credential.note);
    expect(prompt).toHaveTextContent(sibling.note);
    expect(prompt).toHaveTextContent('#22');
    expect(prompt).toHaveTextContent('manual model list');
    expect(grants.size).toBe(2);
    await view.user.click(within(prompt).getByRole('button', { name: 'Cancel' }));
    expect(remove).toBeChecked();
    expect(grants.size).toBe(2);
    await view.user.click(remove);
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Remove key from endpoint',
      }),
    );

    expect(await screen.findByRole('checkbox', { name: endpoint.note })).toBeChecked();
    expect([...grants.keys()]).toEqual(['21']);
  });

  it.each(['orphan', 'changed', 'purge'] as const)(
    'checks the exact matrix entry before removal (%s)',
    async (mode) => {
      const { fetch } = connectionReads();
      const normal = fetch.getMockImplementation()!;
      const fixture = (name: string) =>
        JSON.parse(
          readFileSync(resolve(process.cwd(), '../internal/resources/testdata', name), 'utf8'),
        );
      const endpoint = { ...fixture('endpoint.json'), connection_id: connection.id };
      const grant = { ...fixture('endpoint_key.json'), credential_id: credential.id };
      let grants = [grant];
      const actions: string[] = [];
      fetch.mockImplementation(async (input, init) => {
        const path = new URL(String(input), 'https://fixture.example').pathname;
        if (path === '/api/connections/2/key-matrix')
          return json({
            connection,
            endpoints: [endpoint],
            credentials: mode === 'orphan' ? [] : [{ ...credential, grants }],
            orphaned_endpoint_keys: mode === 'orphan' ? grants : [],
          });
        if (init?.method === 'DELETE' || init?.method === 'POST') {
          actions.push(path);
          grants = [];
          return new Response(null, { status: 204 });
        }
        return normal(input, init);
      });
      const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
        station: 'user',
        role: 'user',
        route: '/endpoints?connection_id=2&connection_view=credentials',
      });
      view.queryClient.setQueryData(['user', 'session'], { user: account });
      await view.user.click(await screen.findByText('Key access by endpoint'));
      await view.user.click(
        mode === 'orphan'
          ? await screen.findByRole('button', { name: 'Clean stale entry' })
          : mode === 'purge'
            ? await screen.findByRole('button', { name: 'Delete key from service' })
            : await screen.findByRole('checkbox', { name: endpoint.note }),
      );
      const modal = await screen.findByRole('alertdialog');
      expect(actions).toHaveLength(0);
      const confirm = within(modal).getByRole('button', {
        name: mode === 'purge' ? 'Delete key from service' : 'Remove key from endpoint',
      });
      if (mode === 'orphan') {
        expect(modal).toHaveTextContent(endpoint.note);
        expect(modal).toHaveTextContent(grant.note);
        await view.user.click(confirm);
        await waitFor(() => expect(actions).toEqual(['/api/endpoints/11/keys/21']));
        return;
      }
      grants = [{ ...grant, revision: '8' }];
      await act(() =>
        view.queryClient.refetchQueries({ predicate: (q) => q.queryKey.includes('key-matrix') }),
      );
      await waitFor(() => expect(confirm).toBeDisabled());
      expect(modal).toHaveTextContent('This item changed');
      expect(actions).toHaveLength(0);
    },
  );

  it('recovers the original purge after its committed response is lost', async () => {
    const reads = connectionReads();
    const originalRead = reads.fetch.getMockImplementation()!;
    let purged = false;
    const survivor = { ...credential, id: '9', note: 'Unrelated credential' };
    const purges: { key: string | null; data: unknown }[] = [];
    reads.fetch.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://fixture.example').pathname;
      if (path === '/api/connections/2/key-matrix') {
        if (purged) throw new TypeError('Matrix refresh failed after purge');
        return json({
          connection,
          endpoints: [],
          credentials: [
            { ...credential, grants: [] },
            { ...survivor, grants: [] },
          ],
          orphaned_endpoint_keys: [],
        });
      }
      if (path === '/api/credentials/7/purge' && init?.method === 'POST') {
        purges.push({
          key: new Headers(init.headers).get('Idempotency-Key'),
          data: JSON.parse(String(init.body)),
        });
        if (!purged) {
          purged = true;
          throw new TypeError('Response lost');
        }
        if (purges.at(-1)?.key !== purges[0].key) return new Response(null, { status: 404 });
        return new Response(null, { status: 204 });
      }
      if (purged && path === '/api/connections/2/credentials') return json(page([]));
      return originalRead(input, init);
    });
    const view = await renderWithProviders(<ConnectionsWorkspace user={account} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?connection_id=2&connection_view=credentials',
    });
    view.queryClient.setQueryData(['user', 'session'], { user: account });
    await view.user.click(await screen.findByText('Key access by endpoint'));
    const matrix = screen.getByRole('table', { name: 'Key access by endpoint' });
    const targetRow = (
      await within(matrix).findByText(credential.note, { selector: 'strong' })
    ).closest('tr')!;
    const purgeButton = within(targetRow).getByRole('button', {
      name: 'Delete key from service',
    });
    await view.user.click(purgeButton);
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Delete this key from every endpoint in this service?',
    });
    expect(dialog).toHaveTextContent(credential.note);
    expect(dialog).toHaveTextContent('head••••tail');
    await view.user.click(within(dialog).getByRole('button', { name: 'Delete key from service' }));
    await waitFor(() => expect(purgeButton).not.toBeInTheDocument());
    expect(within(matrix).getByText(survivor.note, { selector: 'strong' })).toBeVisible();
    expect(purges[0].key).toBeTruthy();
    expect(purges).toEqual(Array(2).fill({ key: purges[0].key, data: { expected_revision: '1' } }));
  });
});
