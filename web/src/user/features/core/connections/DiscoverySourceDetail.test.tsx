import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../test/unit/support';
import { DiscoverySourceDetail } from './DiscoverySourceDetail';
import { connectionKeys } from './ResourceList';

const source = {
  id: '51',
  connection_id: '1',
  name: 'Test catalog',
  base_url: 'https://catalog.example/v1/models',
  models_url: 'https://catalog.example/v1/models',
  list_format: 'openai',
  credential_id: '31',
  credential_version: '1',
  revision: '1',
  discovery_source_revision: '1',
  enabled: true,
  checked_at: 1700000000,
  safe_class: 'none',
  safe_diag: '',
  created_at: 1700000000,
  updated_at: 1700000001,
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function showPending(status: number, code: string, beforeFailure?: () => void) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const reads: number[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, options) => {
      const url = new URL(String(input), 'https://app.example');
      if (options?.method && options.method !== 'GET') throw Error('Unexpected write');
      if (url.pathname === '/api/discovery-sources/51/models') {
        return Response.json({
          data: [],
          next_cursor: null,
          pagination: {
            page: '1',
            page_size: Number(url.searchParams.get('page_size')),
            total_items: '0',
            total_pages: '1',
          },
        });
      }
      if (url.pathname !== '/api/discovery-sources/51') throw Error('Unexpected read');
      if (reads.length === 1) {
        reads.push(status);
        return Response.json({ error: { code, message: 'Read failed' } }, { status });
      }
      reads.push(200);
      return Response.json({ ...source, state: reads.length === 1 ? 'checking' : 'succeeded' });
    }),
  );
  const view = await renderWithProviders(
    <DiscoverySourceDetail accountId="1" id="51" onBack={vi.fn()} />,
    { station: 'user', role: 'user' },
  );
  await screen.findByText('Refreshing');
  beforeFailure?.();
  await act(() => vi.advanceTimersByTimeAsync(1500));
  await screen.findByRole('alert');
  return { reads, view };
}

it.each([
  [401, 'unauthorized'],
  [403, 'forbidden'],
  [404, 'not_found'],
  [429, 'rate_limited'],
] as const)('stops automatic source reads after %i', async (status, code) => {
  const { reads, view } = await showPending(status, code);
  await act(() => vi.advanceTimersByTimeAsync(4500));
  expect(reads).toEqual([200, status]);
  if (status !== 401) {
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(source.name);
    expect(reads).toEqual([200, status, 200]);
  }
  view.unmount();
});

it.each([
  [429, 'rate_limited', true],
  [403, 'forbidden', false],
  [404, 'not_found', false],
] as const)(
  'only restores the manual model after a temporary read failure (%i)',
  async (status, code, keep) => {
    const manual = () => screen.getByText('Add a model manually');
    const input = () => screen.getByRole('textbox', { name: 'Provider model name' });
    const { view } = await showPending(status, code, () => {
      fireEvent.click(manual());
      fireEvent.change(input(), { target: { value: 'draft-model' } });
    });
    expect(screen.queryByRole('textbox', { name: 'Provider model name' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(source.name);
    if (!keep) fireEvent.click(manual());
    expect(input()).toHaveValue(keep ? 'draft-model' : '');
    view.unmount();
  },
);

it('continues to check a pending catalog through a transient outage', async () => {
  const { reads, view } = await showPending(503, 'service_unavailable');
  await act(() => vi.advanceTimersByTimeAsync(1500));
  await screen.findByText(source.name);
  await act(() => vi.advanceTimersByTimeAsync(4500));
  expect(reads).toEqual([200, 503, 200]);
  view.unmount();
});

async function showEmptyCatalog() {
  const paths: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'https://app.example');
      paths.push(url.pathname);
      if (url.pathname === '/api/discovery-sources/51')
        return Response.json({ ...source, state: 'succeeded' });
      return Response.json({
        data: [],
        next_cursor: null,
        pagination: {
          page: '1',
          page_size: Number(url.searchParams.get('page_size')),
          total_items: '0',
          total_pages: '1',
        },
      });
    }),
  );
  const view = await renderWithProviders(
    <DiscoverySourceDetail accountId="1" id="51" onBack={vi.fn()} />,
    { station: 'user', role: 'user' },
  );
  await screen.findByText(source.name);
  return { view, paths };
}

it('waits for each endpoint picker before reading its list and keeps it mounted', async () => {
  const { view, paths } = await showEmptyCatalog();
  const picker = screen.getByText('Choose model lists for endpoints');
  await waitFor(() => expect(paths).toContain('/api/discovery-sources/51/models'));
  expect(paths).toEqual(['/api/discovery-sources/51', '/api/discovery-sources/51/models']);
  await view.user.click(picker);
  await waitFor(() => expect(paths.at(-1)).toBe('/api/connections/1/entries'));
  expect(paths).not.toContain('/api/connections');
  await view.user.click(screen.getByText('Choose from another connection'));
  await waitFor(() => expect(paths.at(-1)).toBe('/api/connections'));
  await view.user.click(picker);
  await view.user.click(picker);
  expect(paths).toHaveLength(4);
  view.unmount();
});

it('keeps a repeated model name until the first selection is removed', async () => {
  const { view, paths } = await showEmptyCatalog();
  await view.user.click(screen.getByText('Add a model manually'));
  const input = screen.getByRole('textbox', { name: 'Provider model name' });
  const form = input.closest('form')!;
  const add = within(form).getByRole('button');
  await view.user.type(input, 'my-model');
  await view.user.click(add);
  expect(input).toHaveValue('');
  await view.user.type(input, 'my-model');
  expect(add).toBeDisabled();
  expect(input).toHaveAccessibleDescription('This model is already in the setup list below.');
  await view.user.click(screen.getByRole('button', { name: 'Remove my-model' }));
  expect(screen.queryByRole('group', { name: 'my-model' })).not.toBeInTheDocument();
  expect(input).toHaveValue('my-model');
  expect(add).toBeEnabled();
  await view.user.click(add);
  expect(screen.getByRole('group', { name: 'my-model' })).toBeVisible();
  expect(paths).toEqual(['/api/discovery-sources/51', '/api/discovery-sources/51/models']);
  view.unmount();
});

it('refreshes model rows again when the same source finishes another check', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  let completed = 0;
  let catalogs = 0;
  const pending = { ...source, state: 'checking', checked_at: null };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'https://app.example');
      if (url.pathname === '/api/discovery-sources/51/models') {
        catalogs++;
        return Response.json({
          data: [
            {
              id: String(10 + completed),
              upstream_model_id: 'version-' + completed,
              provider: 'test',
              native_services: [],
              service_evidence: 'unknown',
              needs_service_selection: true,
            },
            {
              id: String(20 + completed),
              upstream_model_id: 'unchanged-model',
              provider: 'test',
              native_services: [],
              service_evidence: 'unknown',
              needs_service_selection: true,
            },
          ],
          next_cursor: null,
          pagination: {
            page: '1',
            page_size: Number(url.searchParams.get('page_size')),
            total_items: '2',
            total_pages: '1',
          },
        });
      }
      if (url.pathname !== '/api/discovery-sources/51') throw Error('Unexpected read');
      if (!catalogs) return Response.json(pending);
      completed++;
      return Response.json({ ...source, state: 'succeeded' });
    }),
  );
  const view = await renderWithProviders(
    <DiscoverySourceDetail accountId="1" id="51" onBack={vi.fn()} />,
    { station: 'user', role: 'user' },
  );
  await screen.findByText('version-0');
  await act(() => vi.advanceTimersByTimeAsync(1500));
  await screen.findByText('version-1');
  expect(screen.queryByText('version-0')).not.toBeInTheDocument();
  const selectUnchanged = () =>
    within(screen.getByRole('row', { name: /unchanged-model/ })).getByRole('button');
  fireEvent.click(selectUnchanged());
  expect(selectUnchanged()).toBeDisabled();
  vi.setSystemTime(Date.now() + 32000);
  act(() => {
    view.queryClient.setQueryData([...connectionKeys.root('1'), 'source', '51'], pending);
  });
  await screen.findByText('Refreshing');
  await act(() => vi.advanceTimersByTimeAsync(1500));
  await screen.findByText('version-2');
  expect(selectUnchanged()).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Remove unchanged-model' }));
  expect(selectUnchanged()).toBeEnabled();
  expect([completed, catalogs]).toEqual([2, 3]);
  view.unmount();
});
