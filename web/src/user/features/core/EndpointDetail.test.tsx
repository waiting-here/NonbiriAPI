import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, type ReactNode, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { EndpointDetail } from './EndpointDetail';
import * as coreQueries from './queries';

vi.mock('./queries', async () => {
  const actual = await vi.importActual<typeof import('./queries')>('./queries');
  return {
    ...actual,
    useEndpoint: vi.fn(),
  };
});

const modal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value() {
      this.setAttribute('open', '');
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value() {
      this.removeAttribute('open');
    },
  });
});
afterAll(() => {
  if (modal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', modal);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  if (close) Object.defineProperty(HTMLDialogElement.prototype, 'close', close);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});

function fixture(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), '..', path), 'utf8')) as Record<
    string,
    unknown
  >;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function catalogPage(
  manualEntries: readonly unknown[],
  page = '1',
  pageSize = 20,
  totalItems = manualEntries.length,
  state: 'unknown' | 'checking' = 'unknown',
) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  return {
    evidence: {
      state,
      revision: '1',
      result: null,
      safe_class: 'none',
      observed_at: state === 'checking' ? 1_700_000_000 : null,
      count: null,
    },
    automatic_entries: [],
    manual_entries: manualEntries,
    next_cursor: null,
    pagination: {
      page,
      page_size: pageSize,
      total_items: String(totalItems),
      total_pages: String(totalPages),
    },
  };
}

function StateSeeder() {
  const location = useLocation();
  const navigate = useNavigate();
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: { returnTo: '/endpoints?page=3&page_size=50' },
    });
  }, [location.pathname, location.search, navigate]);
  return null;
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function Wrapper({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

const endpoint = fixture('internal/resources/testdata/endpoint.json');
const endpointReview = {
  endpoint_id: '11',
  revision: '3',
  key_count: '1',
  manual_count: '2',
  model_count: '1',
  donation_count: '0',
  scope: 'b'.repeat(64),
};
const endpointKey = {
  ...fixture('internal/resources/testdata/endpoint_key.json'),
  browse: {
    model_count: '0',
    binding_count: '0',
    donation_eligibility: 'eligible',
    available_binding_count: '0',
    preview: [],
    discovery: {
      state: 'succeeded',
      revision: '1',
      result: 'empty',
      safe_class: 'none',
      observed_at: 1_700_000_000,
      count: '0',
    },
  },
};
const endpointKeyTwo = { ...endpointKey, id: '22', note: 'second key note' };
const session = fixture('internal/auth/testdata/user_envelope.json');
const manualEntry = {
  id: '41',
  source_type: 'manual',
  upstream_model_id: 'Vendor/Manual',
  provider: 'Vendor',
  source_revision: '1',
  pair_revision: '1',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_000,
};
const manualEntryTwo = { ...manualEntry, id: '42', upstream_model_id: 'Vendor/Second' };
const manualEntriesPageOne = Array.from({ length: 20 }, (_, index) => ({
  ...manualEntry,
  id: String(41 + index),
  upstream_model_id: `Vendor/Manual-${index}`,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem('nonbiri:user:endpoint-keys-page-size:v1');
  window.localStorage.removeItem('nonbiri:user:manual-catalog-page-size:v1');
});

beforeEach(() => {
  vi.mocked(coreQueries.useEndpoint).mockReturnValue({
    data: endpoint,
    isPending: false,
    error: null,
    refetch: vi.fn().mockResolvedValue({ data: endpoint, error: null }),
  } as unknown as ReturnType<typeof coreQueries.useEndpoint>);
});

describe('endpoint detail numbered resource panels', () => {
  it('requests the key page and manual catalog page separately and carries list context back', async () => {
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const raw = input instanceof Request ? input.url : String(input);
      const url = new URL(raw, window.location.origin);
      const path = `${url.pathname}${url.search}`;
      if (url.searchParams.get('source') === 'automatic')
        return Promise.resolve(jsonResponse(catalogPage([])));
      if (path === '/api/endpoints/11/keys?page=1&page_size=20') {
        return Promise.resolve(
          jsonResponse({
            data: [endpointKey],
            next_cursor: null,
            pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
          }),
        );
      }
      if (path === '/api/endpoints/11/keys/21/models?page=1&page_size=20&source=manual') {
        return Promise.resolve(jsonResponse(catalogPage([manualEntry])));
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderWithProviders(
      <Wrapper>
        <StateSeeder />
        <LocationProbe />
        <EndpointDetail accountId="1" endpointId="11" />
      </Wrapper>,
      { station: 'user', role: 'user', route: '/endpoints/11' },
    );

    expect(await screen.findByText('key note')).toBeVisible();
    await rendered.user.click(screen.getByRole('button', { name: 'View models' }));
    await rendered.user.click(screen.getByRole('tab', { name: 'Manual models' }));
    expect(await screen.findByText('Vendor/Manual')).toBeVisible();
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
      '/api/endpoints/11/keys?page=1&page_size=20',
    );
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
      '/api/endpoints/11/keys/21/models?page=1&page_size=20&source=manual',
    );
    expect(screen.queryByRole('combobox', { name: 'Per page' })).not.toBeInTheDocument();
    expect(screen.getByText('Vendor/Manual').closest('section')).toHaveAttribute(
      'aria-busy',
      'false',
    );

    await rendered.user.click(
      within(screen.getByRole('region', { name: /^View models/ })).getByRole('button', {
        name: 'Close',
      }),
    );
    expect(screen.getByRole('heading', { name: 'Key' }).closest('section')).toHaveAttribute(
      'aria-busy',
      'false',
    );
    await rendered.user.click(screen.getByRole('link', { name: /My services/ }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/endpoints?page=3&page_size=50'),
    );
  });

  it('lazily isolates two manual catalogs and preserves each URL page', async () => {
    const requests: string[] = [];
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const raw = input instanceof Request ? input.url : String(input);
      const url = new URL(raw, window.location.origin);
      const path = `${url.pathname}${url.search}`;
      requests.push(path);
      if (path === '/api/endpoints/11/keys/21') return Promise.resolve(jsonResponse(endpointKey));
      if (path === '/api/endpoints/11/keys/22')
        return Promise.resolve(jsonResponse(endpointKeyTwo));
      if (path === '/api/endpoints/11/request-adaptation') {
        return Promise.resolve(
          jsonResponse({
            revision: '0',
            forward_headers: { mode: 'replace', values: [] },
            fixed_headers: { mode: 'replace', values: {} },
            body_defaults: { mode: 'replace', values: {} },
            body_forced: { mode: 'replace', values: {} },
            native_extension_paths: { mode: 'replace', values: [] },
          }),
        );
      }
      if (url.searchParams.get('source') === 'automatic')
        return Promise.resolve(jsonResponse(catalogPage([])));
      if (path === '/api/endpoints/11/keys?page=1&page_size=20') {
        return Promise.resolve(
          jsonResponse({
            data: [endpointKey, endpointKeyTwo],
            next_cursor: null,
            pagination: { page: '1', page_size: 20, total_items: '2', total_pages: '1' },
          }),
        );
      }
      if (path === '/api/endpoints/11/keys/21/models?page=1&page_size=20&source=manual') {
        return Promise.resolve(
          jsonResponse(catalogPage(manualEntriesPageOne, '1', 20, 21, 'checking')),
        );
      }
      if (path === '/api/endpoints/11/keys/21/models?page=2&page_size=20&source=manual') {
        return Promise.resolve(jsonResponse(catalogPage([manualEntry], '2', 20, 21, 'checking')));
      }
      if (path === '/api/endpoints/11/keys/22/models?page=3&page_size=100&source=manual') {
        return Promise.resolve(
          jsonResponse(catalogPage([manualEntryTwo], '3', 100, 201, 'checking')),
        );
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderWithProviders(
      <>
        <LocationProbe />
        <EndpointDetail accountId="1" endpointId="11" />
      </>,
      {
        station: 'user',
        role: 'user',
        route:
          '/endpoints/11?keys_page=1&keys_page_size=20&manual_21_page=1&manual_21_page_size=20&manual_22_page=3&manual_22_page_size=100',
      },
    );

    const firstKey = (await screen.findByText('key note')).closest('tr')!;
    expect(screen.getByText('second key note')).toBeVisible();
    await rendered.user.click(within(firstKey).getByRole('button', { name: 'View models' }));
    expect(requests).not.toContain(
      '/api/endpoints/11/keys/22/models?page=3&page_size=100&source=manual',
    );
    await rendered.user.click(screen.getByRole('tab', { name: 'Manual models' }));
    const first = await screen.findByText('Vendor/Manual-0');
    const panel = first.closest('section')!;
    await rendered.user.click(within(panel).getByRole('button', { name: 'Next' }));
    await screen.findByText('Vendor/Manual');
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('manual_21_page=2'),
    );
    await rendered.user.click(screen.getByRole('link', { name: 'Back to all keys' }));
    const secondKey = (await screen.findByText('second key note')).closest('tr')!;
    await rendered.user.click(within(secondKey).getByRole('button', { name: 'View models' }));
    await rendered.user.click(screen.getByRole('tab', { name: 'Manual models' }));
    expect(await screen.findByText('Vendor/Second')).toBeVisible();
    expect(requests).toContain(
      '/api/endpoints/11/keys/22/models?page=3&page_size=100&source=manual',
    );
    const search = new URL('https://example.test' + screen.getByTestId('location').textContent)
      .searchParams;
    expect(search.get('manual_21_page')).toBe('2');
    expect(search.get('manual_22_page')).toBe('3');
  });

  it.each(['timeout', 'malformed', 'wrong endpoint', 'renamed', 'changed scope'] as const)(
    'keeps an endpoint review fixed and recoverable (%s)',
    async (scenario) => {
      let reviews = 0;
      const sent: unknown[] = [];
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        );
        if (url.pathname === '/api/endpoints/11/keys')
          return jsonResponse({
            data: [],
            next_cursor: null,
            pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
          });
        if (url.pathname === '/api/endpoints/11' && url.search === '?view=deletion') {
          reviews++;
          if (scenario === 'timeout' && reviews === 1)
            return jsonResponse({ error: { code: 'internal', message: 'Unavailable' } }, 503);
          if (scenario === 'wrong endpoint' && reviews === 1)
            return jsonResponse({ ...endpointReview, endpoint_id: '12' });
          if (scenario === 'malformed' && reviews === 1)
            return jsonResponse({ ...endpointReview, scope: 'bad' });
          return jsonResponse(
            reviews > 1 && scenario === 'changed scope'
              ? { ...endpointReview, scope: 'd'.repeat(64) }
              : endpointReview,
          );
        }
        if (init?.method === 'DELETE') {
          sent.push(JSON.parse(String(init.body)));
          throw new TypeError('response lost');
        }
        throw new Error('Unexpected request ' + url.pathname);
      });
      vi.stubGlobal('fetch', fetchMock);
      const ui = () => <EndpointDetail accountId="1" endpointId="11" />;
      const view = await renderWithProviders(ui(), {
        station: 'user',
        role: 'user',
        route: '/endpoints/11',
      });
      view.queryClient.setQueryData(coreQueries.coreKeys.session, session);
      const open = await screen.findByRole('button', { name: 'Delete endpoint' });
      expect(reviews).toBe(0);
      await view.user.click(open);
      const dialog = within(screen.getByRole('alertdialog'));
      const confirm = dialog.getByRole('button', { name: 'Delete endpoint' });
      if (scenario === 'timeout' || scenario === 'malformed' || scenario === 'wrong endpoint') {
        const retry = await dialog.findByRole('button', { name: 'Retry' });
        expect(confirm).toBeDisabled();
        await view.user.click(retry);
        await waitFor(() => expect(confirm).toBeEnabled());
        expect(reviews).toBe(2);
        expect(sent).toEqual([]);
        return;
      }
      await waitFor(() => expect(confirm).toBeEnabled());
      expect(dialog.getByText('endpoint note')).toBeVisible();
      expect(dialog.getByText('Manual models to remove').nextElementSibling).toHaveTextContent('2');
      expect(dialog.queryByText('Donations affected')).toBeNull();
      if (scenario === 'renamed') {
        vi.mocked(coreQueries.useEndpoint).mockReturnValue({
          data: { ...endpoint, note: 'Different endpoint name', revision: '4' },
          isPending: false,
          error: null,
          refetch: vi.fn(),
        } as unknown as ReturnType<typeof coreQueries.useEndpoint>);
        view.rerender(ui());
        await dialog.findByText(/This item changed/);
        expect(dialog.getByText('endpoint note')).toBeVisible();
        expect(confirm).toBeDisabled();
        expect(sent).toHaveLength(0);
      } else {
        await view.user.click(confirm);
        await dialog.findByText(/This item changed/);
        expect(dialog.getByRole('button', { name: 'Retry the original action' })).toBeDisabled();
        expect(sent).toEqual([{ expected_revision: '3', expected_scope: endpointReview.scope }]);
        expect(reviews).toBe(2);
      }
    },
  );

  it('returns to the validated list context after an endpoint delete', async () => {
    const requests: Array<{ path: string; method: string; body: string | undefined }> = [];
    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const raw = input instanceof Request ? input.url : String(input);
      const url = new URL(raw, window.location.origin);
      const path = `${url.pathname}${url.search}`;
      requests.push({ path, method: init?.method ?? 'GET', body: init?.body?.toString() });
      if (url.searchParams.get('source') === 'automatic')
        return Promise.resolve(jsonResponse(catalogPage([])));
      if (path === '/api/endpoints/11/keys?page=1&page_size=20') {
        return Promise.resolve(
          jsonResponse({
            data: [],
            next_cursor: null,
            pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
          }),
        );
      }
      if (path === '/api/endpoints/11?view=deletion')
        return Promise.resolve(jsonResponse(endpointReview));
      if (path === '/api/endpoints/11' && init?.method === 'DELETE') {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderWithProviders(
      <>
        <StateSeeder />
        <LocationProbe />
        <EndpointDetail accountId="1" endpointId="11" />
      </>,
      { station: 'user', role: 'user', route: '/endpoints/11' },
    );
    rendered.queryClient.setQueryData(coreQueries.coreKeys.session, session);

    expect(await screen.findByRole('heading', { name: 'endpoint note' })).toBeVisible();
    await rendered.user.click(screen.getByRole('button', { name: 'Delete endpoint' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('endpoint note');
    expect(dialog).toHaveTextContent('https://example.com/v1');
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Delete endpoint' })).toBeEnabled(),
    );
    await rendered.user.click(within(dialog).getByRole('button', { name: 'Delete endpoint' }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/endpoints?page=3&page_size=50'),
    );
    const deletion = requests.find(
      (request) => request.path === '/api/endpoints/11' && request.method === 'DELETE',
    );
    expect(deletion).toBeDefined();
    expect(JSON.parse(deletion?.body ?? '{}')).toEqual({
      expected_revision: '3',
      expected_scope: endpointReview.scope,
    });
  });
});

function keyPage(key: object) {
  return {
    data: [key],
    next_cursor: null,
    pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
  };
}
async function renderKeyFeedback(fetchMock: typeof fetch, route = '/endpoints/11') {
  vi.stubGlobal('fetch', vi.fn(fetchMock));
  const view = await renderWithProviders(<EndpointDetail accountId="1" endpointId="11" />, {
    station: 'user',
    role: 'user',
    route,
  });
  view.queryClient.setQueryData(['user', 'session'], session);
  await screen.findAllByText('key note');
  return view;
}

describe('reviewing the key and the scope of removal', () => {
  const credential = {
    id: '7',
    connection_id: '9',
    credential_version: '2',
    enabled: true,
    revision: '12',
    note: 'Whole service name',
    display_head: 'test',
    display_tail: 'tail',
    created_at: 1,
    updated_at: 1,
  };
  const purge = 'Delete key from service';
  const detach = 'Remove key from endpoint';
  const launch = async (action: string) => {
    await screen.findByRole('button', { name: 'More actions · key note' });
    fireEvent.click(screen.getByRole('button', { name: 'More actions · key note' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: action + '…' }));
    return within(await screen.findByRole('alertdialog'));
  };
  const review = () => within(screen.getByRole('alertdialog'));
  const button = (name: string) => review().getByRole('button', { name });
  const start = async (read: () => Response, write: () => Response, available = true) => {
    const bodies: Array<{ path: string; key: string | null; revision: string }> = [];
    const row = { ...endpointKey, credential_available: available };
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://example.test');
      if (init?.method === 'POST' || init?.method === 'DELETE') {
        bodies.push({
          path: url.pathname,
          key: new Headers(init.headers).get('Idempotency-Key'),
          revision: JSON.parse(String(init.body)).expected_revision,
        });
        return write();
      }
      if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(row));
      if (url.pathname === '/api/credentials/7') return read();
      if (url.pathname === '/api/endpoints/11/keys/21') return jsonResponse(row);
      if (url.pathname.endsWith('/models')) return jsonResponse(catalogPage([]));
      throw Error('Unexpected ' + url.pathname);
    });
    return { view, bodies };
  };
  it('shows the reviewed key and sends only that revision even if the service changes', async () => {
    let value = credential;
    const { view, bodies } = await start(
      () => jsonResponse(value),
      () => jsonResponse({ error: { code: 'conflict', message: 'Updated' } }, 409),
    );
    const dialog = await launch(purge);
    await dialog.findByText(/Whole service name/);
    value = { ...credential, note: 'Second tab', revision: '13' };
    await view.user.click(button(purge));
    expect(await dialog.findByText(/This item changed/)).toBeVisible();
    expect(button(purge)).toBeDisabled();
    expect(bodies).toMatchObject([{ path: '/api/credentials/7/purge', revision: '12' }]);
    await view.user.click(button('Cancel'));
    await launch(purge);
    await review().findByText(/Second tab/);
    expect(button(purge)).toBeEnabled();
  });
  it.each(['same', 'changed', 'read failed'])(
    'checks an interrupted whole-service removal before retry (%s)',
    async (mode) => {
      let reads = 0;
      const { view, bodies } = await start(
        () => {
          reads++;
          if (reads < 3 || mode === 'same') return jsonResponse(credential);
          if (mode === 'changed') return jsonResponse({ ...credential, revision: '13' });
          return jsonResponse({ error: { code: 'internal', message: 'No connection' } }, 503);
        },
        () => {
          throw new TypeError('offline');
        },
      );
      const dialog = await launch(purge);
      await waitFor(() => expect(button(purge)).toBeEnabled());
      await view.user.click(button(purge));
      const retry = await dialog.findByRole('button', { name: 'Retry the original action' });
      await waitFor(() => expect(retry).toBeEnabled());
      expect(reads).toBe(2);
      expect(button('Check again')).toBeEnabled();
      await view.user.click(retry);
      if (mode === 'changed') expect(await dialog.findByText(/This item changed/)).toBeVisible();
      if (mode === 'read failed')
        expect(await dialog.findByText(/Nothing was resubmitted/)).toBeVisible();
      await waitFor(() => expect(button('Cancel')).toBeEnabled());
      expect(bodies).toHaveLength(mode === 'same' ? 2 : 1);
      expect(bodies[0]?.key).toBeTruthy();
      expect(bodies[0]?.revision).toBe('12');
      if (mode === 'same') expect(bodies[1]).toEqual(bodies[0]);
    },
  );
  it('makes failed lookups readable without authorizing deletion', async () => {
    let reads = 0;
    const { view, bodies } = await start(
      () =>
        ++reads === 1
          ? jsonResponse({ error: { code: 'internal', message: 'Not available' } }, 503)
          : jsonResponse(credential),
      () => new Response(null, { status: 204 }),
    );
    const dialog = await launch(purge);
    await dialog.findByRole('alert');
    expect(button(purge)).toBeDisabled();
    await view.user.click(button('Cancel'));
    await launch(purge);
    await review().findByText(/Whole service name/);
    expect(button(purge)).toBeEnabled();
    expect(bodies).toHaveLength(0);
  });
  it('cannot switch an interrupted endpoint removal to whole-service deletion', async () => {
    const { view, bodies } = await start(
      () => jsonResponse(credential),
      () => {
        throw new TypeError('offline');
      },
    );
    const dialog = await launch(detach);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('key note');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('endpoint note');
    await view.user.click(button(detach));
    const readOnly = await dialog.findByRole('button', { name: 'Check again' });
    await waitFor(() => expect(readOnly).toBeEnabled());
    expect(dialog.queryByRole('button', { name: purge })).toBeNull();
    await view.user.click(readOnly);
    await view.user.click(button('Cancel'));
    await view.user.click(screen.getByRole('button', { name: detach }));
    expect(button('Retry the original action')).toBeEnabled();
    expect(bodies).toMatchObject([{ path: '/api/endpoints/11/keys/21', revision: '4' }]);
  });
  it.each(['inactive', 'present', 'deleted', 'unreadable'])(
    'checks an unavailable key without removing it (%s)',
    async (mode) => {
      const { view, bodies } = await start(
        () =>
          mode === 'unreadable'
            ? jsonResponse({ error: { code: 'internal', message: 'Try again' } }, 503)
            : mode === 'deleted'
              ? jsonResponse({ error: { code: 'not_found', message: 'Gone' } }, 404)
              : jsonResponse({ ...credential, enabled: mode === 'present' }),
        () => new Response(null, { status: 204 }),
        false,
      );
      await view.user.click(screen.getByRole('button', { name: 'Check key' }));
      if (mode === 'inactive' || mode === 'present') {
        const link = await review().findByRole('link', { name: 'Open key settings' });
        expect(link).toHaveAttribute(
          'href',
          '/endpoints?connection_id=9&connection_view=credentials&credential_id=7',
        );
        expect(screen.getByRole('alertdialog')).toHaveTextContent('Whole service name');
        if (mode === 'inactive') expect(review().getByText(/currently disabled/)).toBeVisible();
        else expect(review().queryByText(/currently disabled/)).toBeNull();
      } else {
        if (mode === 'deleted') await review().findByText(/key is no longer in the service/);
        else await review().findByRole('alert');
        expect(review().queryByRole('link', { name: 'Open key settings' })).toBeNull();
        expect(screen.getByRole('alertdialog')).toHaveTextContent('key note');
      }
      expect(review().queryByRole('button', { name: purge })).toBeNull();
      expect(button(detach)).toBeEnabled();
      await view.user.click(button('Cancel'));
      expect(bodies).toHaveLength(0);
    },
  );
});

describe('editing an existing key while its settings change elsewhere', () => {
  const path = '/endpoints/11?focus_key_id=21&edit_key=1';
  const region = () => screen.getByRole('region', { name: 'Edit note and limits' });
  const refresh = () => within(region()).getByRole('button', { name: 'Refresh and keep input' });
  const save = () => within(region()).getByRole('button', { name: 'Save' });
  const change = (name: string, value: string) =>
    fireEvent.change(within(region()).getByLabelText(name), { target: { value } });

  it.each(['cancel', 'forbidden'])(
    'keeps a linked editor open across effect cleanup and closes it on %s',
    async (action) => {
      let patches = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input, init) => {
          if (init?.method !== 'PATCH') return jsonResponse(endpointKey);
          patches++;
          return jsonResponse({ error: { code: 'forbidden', message: 'Unavailable' } }, 403);
        }),
      );
      const view = await renderWithProviders(
        <StrictMode>
          <EndpointDetail accountId="1" endpointId="11" />
        </StrictMode>,
        { station: 'user', role: 'user', route: path },
      );
      view.queryClient.setQueryData(['user', 'session'], session);
      await screen.findAllByText('key note');
      change('Maximum RPM', '65');
      await view.user.click(
        action === 'cancel' ? within(region()).getByRole('button', { name: 'Cancel' }) : save(),
      );
      await waitFor(() => expect(screen.queryByDisplayValue('65')).not.toBeInTheDocument());
      expect(
        screen.queryByRole('region', { name: 'Edit note and limits' }),
      ).not.toBeInTheDocument();
      expect(patches).toBe(action === 'cancel' ? 0 : 1);
    },
  );

  it('loads one key after a conflict and writes only the still edited fields', async () => {
    const updates: unknown[] = [];
    let reads = 0;
    let current = { ...endpointKey, revision: '4', max_concurrency: 0, max_rpm: 0 };
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname !== '/api/endpoints/11/keys/21') throw Error('Unexpected ' + url.pathname);
      if (init?.method === 'PATCH') {
        updates.push(JSON.parse(String(init.body)));
        if (updates.length === 1) {
          current = { ...current, revision: '6', max_concurrency: 9 };
          return jsonResponse({ error: { code: 'revision_conflict', message: 'Changed' } }, 409);
        }
        current = { ...current, revision: '7', max_rpm: 73 };
      } else reads++;
      return jsonResponse(current);
    }, path);
    change('Maximum RPM', '73');
    await view.user.click(save());
    await screen.findByText(/Settings changed. Refresh to compare/);
    expect(reads).toBe(1);
    expect(save()).toBeDisabled();
    fireEvent.submit(save().closest('form')!);
    expect(updates).toEqual([{ expected_revision: '4', max_rpm: 73 }]);
    await view.user.click(refresh());
    await waitFor(() =>
      expect(within(region()).getByLabelText('Maximum concurrency')).toHaveValue('9'),
    );
    expect(within(region()).getByLabelText('Maximum RPM')).toHaveValue('73');
    expect(reads).toBe(2);
    await view.user.click(save());
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'Edit note and limits' }),
      ).not.toBeInTheDocument(),
    );
    expect(updates).toEqual([
      { expected_revision: '4', max_rpm: 73 },
      { expected_revision: '6', max_rpm: 73 },
    ]);
  });

  it.each([true, false])(
    'retains a note and a partial number after a read fails, focused=%s',
    async (focused) => {
      let reads = 0;
      const updates: unknown[] = [];
      const view = await renderKeyFeedback(
        async (input, init) => {
          const url = new URL(String(input), 'https://app.example');
          if (url.pathname.endsWith('/models')) return jsonResponse(catalogPage([]));
          if (init?.method === 'PATCH') updates.push(JSON.parse(String(init.body)));
          if (++reads === 2)
            return jsonResponse(
              { error: { code: 'unavailable', message: 'Read failed, retry later.' } },
              503,
            );
          const row =
            reads === 1
              ? endpointKey
              : { ...endpointKey, revision: '8', note: 'second tab', max_rpm: 66 };
          return jsonResponse(focused ? row : keyPage(row));
        },
        focused ? path : '/endpoints/11',
      );
      if (!focused) {
        await view.user.click(screen.getByRole('button', { name: 'More actions · key note' }));
        await view.user.click(screen.getByRole('menuitem', { name: 'Edit note and limits' }));
      }
      change('Key note', 'local note');
      change('Maximum concurrency', '1e');
      await view.user.click(refresh());
      expect(
        (await screen.findByText('Read failed, retry later.')).closest('[role=alert]'),
      ).toBeInTheDocument();
      expect(
        await within(region()).findByText(
          'The latest settings could not be loaded. Your input is still here. Refresh to try again.',
        ),
      ).toHaveFocus();
      expect(within(region()).getByLabelText('Key note')).toHaveValue('local note');
      expect(within(region()).getByLabelText('Maximum concurrency')).toHaveValue('1e');
      change('Maximum concurrency', '8');
      expect(save()).toBeDisabled();
      await view.user.click(refresh());
      const review = await screen.findByRole('group', { name: 'Choose the key note' });
      expect(review).toHaveTextContent('key note');
      expect(review).toHaveTextContent('local note');
      expect(review).toHaveTextContent('second tab');
      expect(within(region()).getByLabelText('Maximum RPM')).toHaveValue('66');
      expect(save()).toBeDisabled();
      await view.user.click(within(review).getByRole('button', { name: 'Use saved value' }));
      expect(within(region()).getByLabelText('Key note')).toHaveValue('second tab');
      expect(save()).toBeEnabled();
      await view.user.click(within(region()).getByRole('button', { name: 'Cancel' }));
      await view.user.click(screen.getByRole('button', { name: 'More actions · second tab' }));
      await view.user.click(screen.getByRole('menuitem', { name: 'Edit note and limits' }));
      expect(within(region()).getByLabelText('Maximum concurrency')).toHaveValue('0');
      expect(within(region()).getByLabelText('Key note')).toHaveValue('second tab');
      expect(save()).toBeDisabled();
      expect(updates).toEqual([]);
    },
  );

  it('shows the first difference in long notes and saves the chosen note in full', async () => {
    const prefix = 'Same 🐬'.repeat(85);
    const suffix = 'same suffix'.repeat(14);
    const mine = prefix + '🐋 MINE ' + suffix,
      saved = prefix + '🌿 SAVED ' + suffix;
    let reads = 0;
    const updates: unknown[] = [];
    const view = await renderKeyFeedback(async (_input, init) => {
      if (init?.method === 'PATCH') updates.push(JSON.parse(String(init.body)));
      if (++reads === 1) return jsonResponse(endpointKey);
      return jsonResponse({
        ...endpointKey,
        note: updates.length ? mine : saved,
        revision: updates.length ? '7' : '5',
      });
    }, path);
    change('Key note', mine);
    await view.user.click(refresh());
    const cmp = within(await screen.findByRole('group', { name: 'Choose the key note' }));
    expect(cmp.getByText(/🌿 SAVED/).textContent?.length).toBeLessThan(60);
    expect(cmp.getByText(/🐋 MINE/).textContent?.length).toBeLessThan(60);
    await view.user.click(cmp.getByRole('button', { name: 'Show full notes' }));
    expect(cmp.getByText(saved)).toBeVisible();
    expect(cmp.getByText(mine)).toBeVisible();
    await view.user.click(cmp.getByRole('button', { name: 'Show first difference' }));
    expect(cmp.queryByText(mine)).not.toBeInTheDocument();
    await view.user.click(cmp.getByRole('button', { name: 'Keep my edits' }));
    expect(within(region()).getByLabelText('Key note')).toHaveValue(mine);
    expect(updates).toHaveLength(0);
    await view.user.click(save());
    await waitFor(() => expect(updates).toEqual([{ expected_revision: '5', note: mine }]));
  });

  it('keeps editing the same key when a new note stops matching the filter', async () => {
    let listReads = 0,
      detailReads = 0;
    const view = await renderKeyFeedback(async (input) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname.endsWith('/models')) return jsonResponse(catalogPage([]));
      if (url.pathname === '/api/endpoints/11/keys') {
        listReads++;
        return jsonResponse(keyPage(endpointKey));
      }
      if (url.pathname === '/api/endpoints/11/keys/21') {
        detailReads++;
        return jsonResponse(
          detailReads === 1
            ? endpointKey
            : { ...endpointKey, note: 'changed elsewhere', revision: '5' },
        );
      }
      throw Error('Unexpected ' + url.pathname);
    }, '/endpoints/11?keys_q=key');
    await view.user.click(screen.getByRole('button', { name: 'More actions · key note' }));
    await view.user.click(screen.getByRole('menuitem', { name: 'Edit note and limits' }));
    await screen.findByRole('region', { name: 'Edit note and limits' });
    change('Maximum RPM', '54');
    await view.user.click(refresh());
    await waitFor(() =>
      expect(within(region()).getByLabelText('Key note')).toHaveValue('changed elsewhere'),
    );
    expect(within(region()).getByLabelText('Maximum RPM')).toHaveValue('54');
    expect(save()).toBeEnabled();
    expect(listReads).toBe(1);
    expect(detailReads).toBe(2);
  });

  it.each([403, 404])('removes a formerly available editor after HTTP %s', async (status) => {
    let reads = 0;
    const view = await renderKeyFeedback(async () => {
      if (++reads === 1) return jsonResponse(endpointKey);
      return jsonResponse(
        { error: { code: status === 403 ? 'forbidden' : 'not_found', message: 'Unavailable' } },
        status,
      );
    }, path);
    change('Maximum RPM', '61');
    await view.user.click(refresh());
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'Edit note and limits' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.queryByDisplayValue('61')).not.toBeInTheDocument();
  });

  it('confirms a write with a lost reply without submitting a second time', async () => {
    const updates: unknown[] = [];
    const view = await renderKeyFeedback(async (_input, init) => {
      if (init?.method === 'PATCH') {
        updates.push(JSON.parse(String(init.body)));
        throw new TypeError('Connection closed');
      }
      return jsonResponse(
        updates.length ? { ...endpointKey, revision: '7', max_rpm: 61 } : endpointKey,
      );
    }, path);
    change('Maximum RPM', '61');
    await view.user.click(save());
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'Edit note and limits' }),
      ).not.toBeInTheDocument(),
    );
    expect(updates).toEqual([{ expected_revision: '4', max_rpm: 61 }]);
  });
});

describe('key model operation feedback', () => {
  it('blocks an unfinished limit for a new key before posting', async () => {
    vi.mocked(coreQueries.useEndpoint).mockReturnValue({
      data: { ...endpoint, connection_id: null },
      isPending: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof coreQueries.useEndpoint>);
    const posts: unknown[] = [];
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      if (init?.method === 'POST') posts.push(init.body);
      if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(endpointKey));
      throw Error('Unexpected ' + url.pathname);
    });
    await view.user.click(screen.getByRole('button', { name: /＋ Add key/ }));
    const submit = screen.getByRole('button', { name: 'Add key' });
    const form = within(submit.closest('form')!);
    await view.user.type(form.getByLabelText('Key'), 'synthetic-new-key');
    await view.user.click(form.getByRole('checkbox', { name: /I own this credential/ }));
    await view.user.selectOptions(form.getByLabelText('When RPM is full'), 'queue');
    const input = form.getByLabelText('RPM queue limit');
    await view.user.clear(input);
    await view.user.type(input, '-');
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest('form')!);
    expect(input).toHaveValue('-');
    expect(posts).toHaveLength(0);
    await view.user.clear(input);
    expect(submit).toBeEnabled();
  });
  it('keeps an unfinished queue draft on an edited key until corrected', async () => {
    const patches: unknown[] = [];
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      if (init?.method === 'PATCH') patches.push(JSON.parse(String(init.body)));
      if (url.pathname === '/api/endpoints/11/keys/21')
        return jsonResponse({
          ...endpointKey,
          concurrency_overflow: 'queue',
          concurrency_queue_limit: 7,
        });
      throw Error('Unexpected ' + url.pathname);
    }, '/endpoints/11?focus_key_id=21&edit_key=1');
    const editor = within(await screen.findByRole('region', { name: 'Edit note and limits' }));
    const save = editor.getByRole('button', { name: 'Save' });
    const limit = editor.getByLabelText('Concurrency queue limit');
    await view.user.clear(limit);
    await view.user.type(limit, '1e');
    expect(save).toBeDisabled();
    fireEvent.submit(save.closest('form')!);
    expect(patches).toHaveLength(0);
    expect(limit).toHaveValue('1e');
    await view.user.clear(limit);
    await view.user.click(save);
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ concurrency_queue_limit: 0 });
  });
  it('opens the donated key editor directly with its current shared queue settings', async () => {
    await renderKeyFeedback(async (input) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname === '/api/endpoints/11/keys/21')
        return jsonResponse({
          ...endpointKey,
          concurrency_overflow: 'queue',
          concurrency_queue_limit: 7,
        });
      throw Error('Unexpected ' + url.pathname);
    }, '/endpoints/11?focus_key_id=21&edit_key=1');
    const editor = await screen.findByRole('region', { name: 'Edit note and limits' });
    expect(within(editor).getByLabelText('When concurrency is full')).toHaveValue('queue');
    expect(within(editor).getByLabelText('Concurrency queue limit')).toHaveValue('7');
    expect(within(editor).getByLabelText('When RPM is full')).toHaveValue('reject');
  });
  it.each([400, 429])(
    'preserves a concrete HTTP %s failure in a full-width row',
    async (status) => {
      const message = 'Choose the catalog for the same credential version before continuing.';
      const view = await renderKeyFeedback(async (input, init) => {
        const url = new URL(String(input), 'https://app.example');
        if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(endpointKey));
        if (url.pathname.endsWith('/models')) return jsonResponse(catalogPage([]));
        if (url.pathname.endsWith('/models/refresh') && init?.method === 'POST')
          return jsonResponse(
            { error: { code: status === 429 ? 'rate_limited' : 'invalid_request', message } },
            status,
          );
        throw Error('Unexpected ' + url.pathname);
      });
      const panel = screen.getByRole('region', { name: /^View models/ });
      await view.user.click(within(panel).getByRole('button', { name: 'Close' }));
      await view.user.click(screen.getByRole('button', { name: 'Load available models' }));
      const failure = await screen.findByRole('alert');
      expect(failure).toHaveTextContent(message);
      expect(failure.closest('td')).toHaveAttribute('colspan', '6');
      expect(failure.closest('tr')).toHaveClass('core-key-feedback');
      expect(failure.closest('td')).not.toHaveAttribute('data-cell', 'action');
    },
  );
  it('keeps an uncertain refresh and its recovery controls outside the action cell without resending', async () => {
    let writes = 0;
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(endpointKey));
      if (url.pathname.endsWith('/models/refresh') && init?.method === 'POST') {
        writes += 1;
        throw new TypeError('Response lost');
      }
      if (url.pathname === '/api/resource-operation-status')
        return jsonResponse({ status: 'not_recorded' });
      throw Error('Unexpected ' + url.pathname);
    });
    const panel = screen.getByRole('region', { name: /^View models/ });
    await view.user.click(within(panel).getByRole('button', { name: 'Close' }));
    await view.user.click(screen.getByRole('button', { name: 'Load available models' }));
    const unknown = await screen.findByText("Couldn't confirm the save");
    const feedback = unknown.closest('tr')!;
    expect(feedback).toHaveClass('core-key-feedback');
    expect(feedback.querySelector('td')).toHaveAttribute('colspan', '6');
    await waitFor(() =>
      expect(within(feedback).getByRole('button', { name: 'Check again' })).toBeEnabled(),
    );
    expect(
      within(feedback).getByRole('button', { name: 'Retry the original action' }),
    ).toBeVisible();
    expect(writes).toBe(1);
  });
  it('compares repeated catalog refreshes against the unsaved draft and never submits a choice', async () => {
    const prefix = '🐬'.repeat(511);
    let saved = { ...manualEntry };
    let writes = 0;
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      if (init?.method && init.method !== 'GET') writes++;
      if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(endpointKey));
      if (url.pathname.endsWith('/bindings'))
        return jsonResponse({
          data: [],
          next_cursor: null,
          pagination: { page: '1', page_size: 100, total_items: '0', total_pages: '1' },
        });
      if (url.pathname.endsWith('/models'))
        return jsonResponse(
          catalogPage(url.searchParams.get('source') === 'manual' ? [saved] : []),
        );
      throw Error('Unexpected ' + url.pathname);
    });
    await view.user.click(screen.getByRole('button', { name: 'View models' }));
    await view.user.click(screen.getByRole('tab', { name: 'Manual models' }));
    const row = within((await screen.findByText('Vendor/Manual')).closest('li')!);
    await view.user.click(row.getByRole('button', { name: 'Edit' }));
    const upstream = row.getByLabelText('Provider model name');
    const note = row.getByLabelText('Note (optional)');
    const save = row.getByRole('button', { name: 'Update entry' });
    const del = row.getByRole('button', { name: 'Delete entry' });
    await waitFor(() => expect(del).toBeEnabled());
    expect(save).toBeDisabled();
    fireEvent.change(upstream, { target: { value: prefix + 'AA' } });
    expect(upstream).toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeDisabled();
    fireEvent.change(upstream, { target: { value: prefix + 'A' } });
    fireEvent.change(note, { target: { value: '🌊'.repeat(129) } });
    expect(note).toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeDisabled();
    fireEvent.change(note, { target: { value: '' } });
    expect(save).toBeEnabled();
    const replace = async (letter: string, rev: string) => {
      saved = {
        ...saved,
        upstream_model_id: prefix + letter,
        provider: 'Updated ' + letter,
        source_revision: rev,
        pair_revision: rev,
      };
      await act(async () => {
        await view.queryClient.invalidateQueries({
          queryKey: coreQueries.coreKeys.catalogRoot('1', '11', '21'),
        });
      });
      await row.findByText('Updated ' + letter, { selector: '.core-muted' });
    };
    await replace('B', '2');
    expect(upstream).toHaveValue(prefix + 'A');
    expect(note).toHaveValue('');
    expect(save).toBeDisabled();
    expect(del).toBeDisabled();
    const useSaved = () =>
      row.getAllByRole('button', { name: view.i18n.t('common.keyLimits.useSaved') });
    const keep = () =>
      row.getAllByRole('button', { name: view.i18n.t('common.keyLimits.keepMine') });
    expect(useSaved()).toHaveLength(2);
    await view.user.click(useSaved()[0]);
    expect(useSaved()[0]).toHaveAttribute('aria-pressed', 'true');
    await replace('C', '3');
    expect(useSaved()[0]).toHaveAttribute('aria-pressed', 'false');
    await view.user.click(row.getByRole('button', { name: 'Show full names' }));
    expect(row.getByText(prefix + 'A', { selector: 'dd' })).toBeVisible();
    expect(row.getByText(prefix + 'C', { selector: 'dd' })).toBeVisible();
    await view.user.click(keep()[1]);
    await view.user.click(useSaved()[0]);
    expect(upstream).toHaveValue(prefix + 'C');
    expect(note).toHaveValue('');
    await waitFor(() => expect(save).toBeEnabled());
    expect(writes).toBe(0);
  });

  it('distinguishes a matching catalog row in another tab from the receipt for this edit', async () => {
    let saved = { ...manualEntry };
    let writes = 0;
    let key: string | null = null;
    const checked: string[] = [];
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(endpointKey));
      if (url.pathname.endsWith('/bindings'))
        return jsonResponse({
          data: [],
          next_cursor: null,
          pagination: { page: '1', page_size: 100, total_items: '0', total_pages: '1' },
        });
      if (url.pathname.endsWith('/models/manual/41') && init?.method === 'PATCH') {
        writes++;
        key = new Headers(init.headers).get('Idempotency-Key');
        saved = { ...saved, provider: 'Same note', pair_revision: '2', source_revision: '2' };
        throw new TypeError('Response lost');
      }
      if (url.pathname === '/api/resource-operation-status') {
        checked.push(JSON.parse(String(init?.body)).operation_key);
        if (checked.length === 1) return jsonResponse({ status: 'not_recorded' });
        return jsonResponse({
          status: 'recorded',
          stage: 'catalog_manual',
          result: {
            endpoint_id: '11',
            endpoint_key_id: '21',
            catalog_entry_ids: [checked.length === 2 ? '42' : '41'],
          },
        });
      }
      if (url.pathname.endsWith('/models'))
        return jsonResponse(
          catalogPage(url.searchParams.get('source') === 'automatic' ? [] : [saved]),
        );
      throw Error('Unexpected ' + url.pathname);
    });
    await view.user.click(screen.getByRole('button', { name: 'View models' }));
    await view.user.click(screen.getByRole('tab', { name: 'Manual models' }));
    const row = within((await screen.findByText('Vendor/Manual')).closest('li')!);
    await view.user.click(row.getByRole('button', { name: 'Edit' }));
    const note = row.getByLabelText('Note (optional)');
    fireEvent.change(note, { target: { value: 'Same note' } });
    await view.user.click(row.getByRole('button', { name: 'Update entry' }));
    await waitFor(() => expect(checked).toHaveLength(1));
    expect(key).toBeTruthy();
    expect(note).toHaveValue('Same note');
    const check = () => row.getByRole('button', { name: 'Check again' });
    await waitFor(() => expect(check()).toBeEnabled());
    expect(
      row.queryByRole('button', { name: 'Retry the original action' }),
    ).not.toBeInTheDocument();
    expect(row.getByText(view.i18n.t('user.services.manualChanged'))).toBeVisible();
    await view.user.click(check());
    await waitFor(() => expect(checked).toHaveLength(2));
    expect(note).toBeVisible();
    await view.user.click(check());
    await waitFor(() => expect(note).not.toBeInTheDocument());
    expect(writes).toBe(1);
    expect(checked).toEqual([key, key, key]);
  });

  it('keeps the original draft after a manual model was renamed elsewhere and applies only reviewed changes', async () => {
    const request: Record<string, unknown>[] = [];
    let saved = { ...manualEntry };
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(endpointKey));
      if (url.pathname.endsWith('/bindings'))
        return jsonResponse({
          data: [],
          next_cursor: null,
          pagination: { page: '1', page_size: 100, total_items: '0', total_pages: '1' },
        });
      if (url.pathname.endsWith('/models/manual/41') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        request.push(body);
        if (request.length === 1) {
          saved = {
            ...saved,
            upstream_model_id: 'New name',
            provider: 'Remote note',
            pair_revision: '2',
            source_revision: '2',
          };
          return jsonResponse({ error: { code: 'conflict', message: 'Request conflict' } }, 409);
        }
        saved = {
          ...saved,
          upstream_model_id: body.upstream_model_id,
          provider: body.provider,
          pair_revision: '3',
          source_revision: '3',
        };
        return jsonResponse({ entries: [saved], affected_models: [] });
      }
      if (url.pathname.endsWith('/models'))
        return jsonResponse(
          catalogPage(url.searchParams.get('source') === 'manual' ? [saved] : []),
        );
      throw Error('Unexpected ' + url.pathname);
    });
    await view.user.click(screen.getByRole('button', { name: 'View models' }));
    await view.user.click(screen.getByRole('tab', { name: 'Manual models' }));
    const row = within((await screen.findByText('Vendor/Manual')).closest('li')!);
    await view.user.click(row.getByRole('button', { name: 'Edit' }));
    const upstream = row.getByLabelText('Provider model name');
    const note = row.getByLabelText('Note (optional)');
    const save = row.getByRole('button', { name: 'Update entry' });
    const del = row.getByRole('button', { name: 'Delete entry' });
    await waitFor(() => expect(del).toBeEnabled());
    fireEvent.change(note, { target: { value: 'Local note' } });
    await view.user.click(save);
    await row.findByText('New name');
    await waitFor(() => expect(save).toBeDisabled());
    expect(del).toBeDisabled();
    expect(upstream).toHaveValue('Vendor/Manual');
    expect(note).toHaveValue('Local note');
    await view.user.click(
      row.getByRole('button', { name: view.i18n.t('common.keyLimits.keepMine') }),
    );
    expect(request).toHaveLength(1);
    expect(row.getByText('New name')).toHaveFocus();
    expect(upstream).toHaveValue('New name');
    expect(note).toHaveValue('Local note');
    await view.user.click(save);
    await waitFor(() => expect(request).toHaveLength(2));
    expect(request[1]).toEqual({
      upstream_model_id: 'New name',
      provider: 'Local note',
      expected_pair_revision: '2',
      replacements: [],
    });
    await waitFor(() => expect(row.queryByLabelText('Note (optional)')).not.toBeInTheDocument());
    expect(row.getByText('Local note')).toBeVisible();
  });

  it.each(['1,3', '2', '2,1', '1,4', '2,2', '01', '', '1,2,3'])(
    'maps an existing manual name to its pasted line without skipping or submitting anything (%s)',
    async (positions) => {
      const writes: { entries: { upstream_model_id: string; provider: string }[] }[] = [];
      const view = await renderKeyFeedback(async (input, init) => {
        const url = new URL(String(input), 'https://app.example');
        if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(endpointKey));
        if (url.pathname.endsWith('/models/manual') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          writes.push(body);
          if (writes.length === 1)
            return new Response(
              JSON.stringify({ error: { code: 'conflict', message: 'Conflict' } }),
              {
                status: 409,
                headers: {
                  'Content-Type': 'application/json',
                  'X-Nonbiri-Existing-Entries': positions,
                },
              },
            );
          throw Error('Unexpected repeat');
        }
        if (url.pathname.endsWith('/models')) return jsonResponse(catalogPage([]));
        throw Error('Unexpected ' + url.pathname);
      });
      await view.user.click(screen.getByRole('button', { name: 'View models' }));
      await view.user.click(screen.getByRole('tab', { name: 'Manual models' }));
      const input = await screen.findByRole('textbox', { name: 'Provider model name' });
      const note = screen.getByRole('textbox', { name: 'Note (optional)' });
      const add = screen.getByRole('button', { name: 'Add by name' });
      const pasted = '  saved 🐬 \n\n new name  \n saved 🐬\nsaved 2\n';
      fireEvent.change(input, { target: { value: pasted } });
      fireEvent.change(note, { target: { value: 'keep' } });
      await view.user.click(add);
      const alert = await screen.findByRole('alert');
      expect(input).toHaveValue(pasted);
      const action = screen.queryByRole('button', { name: 'Keep only new names in the draft' });
      if (positions === '2') {
        expect(alert).toHaveTextContent('The name on line 3 is already on this key');
        expect(action).toBeEnabled();
        return;
      }
      if (positions !== '1,3') {
        expect(action).toBeNull();
        if (positions === '1,2,3') expect(alert).toHaveTextContent('lines 1, 3, 5');
        else expect(alert).toHaveTextContent('Check for names already on this key');
        expect(writes).toHaveLength(1);
        return;
      }
      expect(alert).toHaveTextContent('lines 1, 5');
      await view.user.click(action!);
      expect(input).toHaveValue('\n new name  \n');
      expect(note).toHaveValue('keep');
      await view.user.click(screen.getByRole('button', { name: 'Restore pasted text' }));
      expect(input).toHaveValue(pasted);
      expect(writes).toHaveLength(1);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('previews exact distinct manual names and keeps invalid lines out of the request', async () => {
    const writes: { entries: { upstream_model_id: string; provider: string }[] }[] = [];
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(endpointKey));
      if (url.pathname.endsWith('/models/manual') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        return jsonResponse(
          {
            entries: body.entries.map((entry: object, i: number) => ({
              ...manualEntry,
              id: String(i + 1),
              ...entry,
            })),
          },
          201,
        );
      }
      if (url.pathname.endsWith('/models')) return jsonResponse(catalogPage([]));
      throw Error('Unexpected ' + url.pathname);
    });
    await view.user.click(screen.getByRole('button', { name: 'View models' }));
    await view.user.click(screen.getByRole('tab', { name: 'Manual models' }));
    const input = await screen.findByRole('textbox', { name: 'Provider model name' });
    const note = screen.getByRole('textbox', { name: 'Note (optional)' });
    const add = screen.getByRole('button', { name: 'Add by name' });
    const batch = (char: string) =>
      Array.from({ length: 100 }, (_, i) => char.repeat(509) + String(i).padStart(3, '0'));
    const names = batch('🐬');
    const draft = ['  ' + names[0] + '  ', '', ...names].join('\n');
    const change = (value: string) => fireEvent.change(input, { target: { value } });
    expect(input).not.toHaveAttribute('maxlength');
    expect(note).not.toHaveAttribute('maxlength');
    for (const [value, error] of [
      ['First\n\n' + 'x'.repeat(513), /Line 3.*512/],
      ['First\nsecond\tcolumn', /Line 2/],
      [names.join('\n') + '\nextra', /100/],
      [batch('&').join('\n'), /smaller batches/],
    ] as const) {
      change(value);
      expect(input).toHaveValue(value);
      expect(input).toHaveAccessibleDescription(error);
      expect(add).toBeDisabled();
      fireEvent.submit(add.closest('form')!);
    }
    change('  \n  ');
    expect(add).toBeDisabled();
    change(draft);
    expect(input).toHaveAccessibleDescription(/100.*1 duplicate/);
    const provider = '🌊'.repeat(128);
    for (const value of [provider + 'x', ' spare', 'end ', 'a\tb']) {
      fireEvent.change(note, { target: { value } });
      expect(note).toHaveAttribute('aria-invalid', 'true');
      expect(add).toBeDisabled();
    }
    expect(writes).toHaveLength(0);
    fireEvent.change(note, { target: { value: provider } });
    expect(add).toBeEnabled();
    await view.user.click(add);
    await waitFor(() => expect(input).toHaveValue(''));
    expect(await screen.findByText('Added 100 models.')).toHaveAttribute('role', 'status');
    change('Another');
    expect(screen.queryByText('Added 100 models.')).not.toBeInTheDocument();
    expect(writes).toEqual([
      { entries: names.map((upstream_model_id) => ({ upstream_model_id, provider })) },
    ]);
  });

  it('keeps the manual import and its original retry across both catalog switches', async () => {
    let writes = 0;
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(endpointKey));
      if (url.pathname.endsWith('/models/manual') && init?.method === 'POST') {
        writes++;
        throw new TypeError('Response lost');
      }
      if (url.pathname === '/api/resource-operation-status')
        return jsonResponse({ status: 'not_recorded' });
      if (url.pathname.endsWith('/models')) return jsonResponse(catalogPage([]));
      throw Error('Unexpected ' + url.pathname);
    });
    const switchView = async (name: string) => view.user.click(screen.getByRole('tab', { name }));
    const open = () => screen.getByRole('textbox', { name: 'Provider model name' });
    await switchView('Manual models');
    fireEvent.change(open(), { target: { value: 'one\ntwo' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Note (optional)' }), {
      target: { value: 'Test provider' },
    });
    await view.user.click(screen.getByRole('button', { name: 'Choose models to add' }));
    expect(screen.queryByRole('textbox', { name: 'Provider model name' })).toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'Manage manual models' }));
    expect(open()).toHaveValue('one\ntwo');
    await view.user.click(screen.getByRole('button', { name: 'Add by name' }));
    const retry = () => screen.findByRole('button', { name: 'Retry the original action' });
    await waitFor(async () => expect(await retry()).toBeEnabled());
    await switchView('Fetched models');
    expect(screen.queryByRole('button', { name: 'Retry the original action' })).toBeNull();
    await switchView('Manual models');
    expect(open()).toHaveValue('one\ntwo');
    expect(open()).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Note (optional)' })).toHaveValue('Test provider');
    expect(await retry()).toBeEnabled();
    expect(writes).toBe(1);
  });

  it('preserves a manual import draft and shows the actual rejection before a corrected save', async () => {
    let imported = false;
    let writes = 0;
    const view = await renderKeyFeedback(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname === '/api/endpoints/11/keys') return jsonResponse(keyPage(endpointKey));
      if (url.pathname === '/api/endpoints/11/keys/21/models/manual' && init?.method === 'POST') {
        writes += 1;
        if (writes === 1)
          return jsonResponse(
            {
              error: {
                code: 'invalid_request',
                message: 'The model identifier is unavailable. Choose another identifier.',
              },
            },
            400,
          );
        imported = true;
        return jsonResponse({ entries: [manualEntry] }, 201);
      }
      if (url.pathname === '/api/endpoints/11/keys/21/models')
        return jsonResponse(
          catalogPage(imported && url.searchParams.get('source') === 'manual' ? [manualEntry] : []),
        );
      throw Error('Unexpected ' + url.pathname);
    });
    await view.user.click(screen.getByRole('button', { name: 'View models' }));
    await view.user.click(screen.getByRole('tab', { name: 'Manual models' }));
    const input = await screen.findByRole('textbox', { name: 'Provider model name' });
    await view.user.type(input, 'Vendor/Manual');
    await view.user.type(screen.getByRole('textbox', { name: 'Note (optional)' }), 'Vendor');
    await view.user.click(screen.getByRole('button', { name: 'Add by name' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The model identifier is unavailable. Choose another identifier.',
    );
    expect(input).toHaveValue('Vendor/Manual');
    await view.user.click(screen.getByRole('button', { name: 'Add by name' }));
    await waitFor(() => expect(input).toHaveValue(''));
    expect(await screen.findByText('Vendor/Manual')).toBeVisible();
    expect(writes).toBe(2);
  });
});

const catalogSource = {
  id: '17',
  connection_id: '9',
  name: 'Exact catalog',
  base_url: 'https://catalog.example/models',
  models_url: 'https://catalog.example/models',
  list_format: 'openai',
  credential_id: '7',
  credential_version: '2',
  revision: '1',
  discovery_source_revision: '1',
  enabled: true,
  credential_available: true,
  state: 'succeeded',
  checked_at: 1,
  safe_class: 'none',
  safe_diag: '',
  created_at: 1,
  updated_at: 1,
};
describe('per-pair list settings', () => {
  it('opens the current key list settings without a credential or discovery-source chooser', async () => {
    const view = await renderKeyFeedback(async (input) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname === '/api/endpoints/11/keys')
        return jsonResponse(keyPage({ ...endpointKey, discovery_source_id: '51' }));
      if (url.pathname.endsWith('/models')) return jsonResponse(catalogPage([]));
      if (url.pathname === '/api/discovery-sources/51') return jsonResponse(catalogSource);
      throw Error('Unexpected ' + url.pathname);
    });
    await view.user.click(screen.getByRole('button', { name: 'More actions · key note' }));
    await view.user.click(screen.getByRole('menuitem', { name: 'Edit note and limits' }));
    await view.user.click(screen.getByText('Model list settings', { selector: 'strong' }));
    expect(await screen.findByLabelText('Complete model list URL')).toHaveValue(
      catalogSource.base_url,
    );
    expect(screen.queryByRole('table', { name: 'Choose a service key' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Discovery sources' })).not.toBeInTheDocument();
  });
});
