import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StrictMode } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../test/unit/support';
import userEn from '../../../i18n/en.json';
import { getCatalogSelection } from '../pageApi';
import { ServiceModelSetup } from './ServiceModelSetup';

const fixture = (name: string) =>
  JSON.parse(readFileSync(resolve('../internal/resources/testdata/' + name), 'utf8'));
const catalog = {
  evidence: {
    state: 'failed',
    revision: '3',
    result: null,
    safe_class: 'unavailable',
    observed_at: 2,
    count: null,
    last_success_at: 1,
  },
  automatic_entries: [
    { id: '42', upstream_model_id: 'another-model', provider: '', source_type: 'automatic' },
    { id: '41', upstream_model_id: 'retained-model', provider: '', source_type: 'automatic' },
  ],
  manual_entries: [],
  pagination: { page: '1', page_size: 20, total_items: '2', total_pages: '1' },
};
const run = vi.fn();
vi.mock('../pageApi', () => ({ getCatalogSelection: vi.fn() }));
vi.mock('./api', () => ({ connectionAPI: { models: vi.fn().mockResolvedValue({ data: [] }) } }));
vi.mock('../numberedQueries', () => ({
  useNumberedCatalog: () => ({ data: catalog, isPending: false, isFetching: false }),
}));
vi.mock('../EndpointDetail', () => ({ PairManualCatalog: () => <p>Manual catalog editor</p> }));
vi.mock('./DirectoryBatch', () => ({
  DirectoryBatch: () => (
    <div>
      <p>Selected model preview</p>
      <input aria-label="Draft model name" defaultValue="" />
    </div>
  ),
}));
vi.mock('./OperationNotice', () => ({ ConnectionOperationNotice: () => null }));
vi.mock('./resourceOperation', () => ({
  executeConnection: async (intent: unknown) => run(intent),
}));

it('keeps retained models and manual maintenance reachable after a failed fetch', async () => {
  const view = await renderWithProviders(
    <ServiceModelSetup
      accountId="1"
      entry={fixture('endpoint.json')}
      entryKey={fixture('endpoint_key.json')}
    />,
    { station: 'user', role: 'user', locale: 'en' },
  );
  expect(screen.getByText('Could not load the model list')).toBeVisible();
  const notice = screen.getByRole('alert');
  expect(notice).toHaveTextContent(userEn.user.core['endpoints.discoveryReasonUnavailable']);
  expect(notice).toHaveTextContent(userEn.user.services.retainedCatalog);
  expect(screen.getByRole('button', { name: 'Fetch models' })).toBeEnabled();
  await view.user.click(screen.getByLabelText('retained-model'));
  expect(screen.getByText('Selected model preview')).toBeVisible();
  await view.user.type(screen.getByLabelText('Draft model name'), 'Keep my edits');
  await view.user.click(screen.getByLabelText('another-model'));
  expect(screen.getByLabelText('Draft model name')).toHaveValue('Keep my edits');
  await view.user.click(screen.getByRole('tab', { name: 'Manual models' }));
  expect(screen.getByText('Manual catalog editor')).toBeVisible();
});

it.each(['region', 'unavailable'] as const)(
  'reports the safe %s reason and retries only catalog discovery',
  async (reason) => {
    catalog.evidence.safe_class = reason;
    try {
      run.mockClear();
      const view = await renderWithProviders(
        <ServiceModelSetup
          accountId="1"
          entry={fixture('endpoint.json')}
          entryKey={fixture('endpoint_key.json')}
        />,
        { station: 'user', role: 'user', locale: 'en' },
      );
      view.queryClient.setQueryData(['user', 'session'], {
        user: { id: '1', username: 'owner', effective_level: 1 },
      });
      expect(
        screen.getByText(
          userEn.user.core[
            reason === 'region'
              ? 'endpoints.discoveryReasonRegion'
              : 'endpoints.discoveryReasonUnavailable'
          ],
        ),
      ).toBeVisible();
      await view.user.click(screen.getByRole('button', { name: 'Fetch models' }));
      expect(run).toHaveBeenCalledExactlyOnceWith({
        kind: 'refresh',
        endpointId: '11',
        keyId: '21',
      });
    } finally {
      catalog.evidence.safe_class = 'unavailable';
    }
  },
);

it('consumes a newly focused key discovery once across effect replays', async () => {
  run.mockClear();
  const started = vi.fn();
  const props = {
    accountId: '1',
    entry: fixture('endpoint.json'),
    entryKey: fixture('endpoint_key.json'),
    autoRefresh: true,
    onAutoRefreshStarted: started,
  };
  const view = await renderWithProviders(<></>, { station: 'user', role: 'user' });
  view.queryClient.setQueryData(['user', 'session'], {
    user: { id: '1', username: 'owner', effective_level: 1 },
  });
  view.rerender(
    <StrictMode>
      <ServiceModelSetup {...props} />
    </StrictMode>,
  );
  await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  view.rerender(
    <StrictMode>
      <ServiceModelSetup {...props} />
    </StrictMode>,
  );
  expect(started).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledExactlyOnceWith({ kind: 'refresh', endpointId: '11', keyId: '21' });
});

it('opens manual entry for a new key without an automatic catalog', async () => {
  await renderWithProviders(
    <ServiceModelSetup
      accountId="1"
      entry={fixture('endpoint.json')}
      entryKey={{ ...fixture('endpoint_key.json'), discovery_source_id: null }}
      autoRefresh
    />,
    { station: 'user', role: 'user', locale: 'en' },
  );
  expect(screen.getByRole('tab', { name: 'Manual models' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(screen.getByText('Manual catalog editor')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Fetch models' })).not.toBeInTheDocument();
});

it('keeps the unsubmitted search when returning from manual list maintenance', async () => {
  const view = await renderWithProviders(
    <ServiceModelSetup
      accountId="1"
      entry={fixture('endpoint.json')}
      entryKey={fixture('endpoint_key.json')}
    />,
    { station: 'user', role: 'user', locale: 'en' },
  );
  const query = screen.getByRole('searchbox');
  await view.user.type(query, 'same-prefix-target-b');
  await view.user.click(screen.getByRole('tab', { name: 'Manual models' }));
  expect(screen.getByText('Manual catalog editor')).toBeVisible();
  expect(screen.queryByRole('searchbox')).toBeNull();
  await view.user.click(screen.getByRole('tab', { name: userEn.user.services.pulledModels }));
  expect(screen.getByRole('searchbox')).toHaveValue('same-prefix-target-b');
});

it('keeps selected models but stops selecting old search results while typing', async () => {
  const view = await renderWithProviders(
    <ServiceModelSetup
      accountId="1"
      entry={fixture('endpoint.json')}
      entryKey={fixture('endpoint_key.json')}
    />,
    { station: 'user', role: 'user', locale: 'en' },
  );
  const query = screen.getByRole('searchbox');
  const selected = screen.getByLabelText('retained-model');
  const choice = screen.getByLabelText('another-model');
  const page = screen.getByRole('button', { name: /Select this page/ });
  const search = screen.getByRole('button', { name: 'Search' });
  await view.user.click(selected);
  expect(query).not.toHaveAttribute('maxlength');
  const valid = '🐋'.repeat(512);
  fireEvent.change(query, { target: { value: valid + 'A' } });
  expect(query).toHaveValue(valid + 'A');
  expect(query).toHaveAttribute('aria-invalid', 'true');
  expect(search).toBeDisabled();
  fireEvent.submit(query.closest('form')!);
  expect(page).toBeDisabled();
  expect(choice).toBeDisabled();
  expect(selected).toBeChecked();
  fireEvent.change(query, { target: { value: valid } });
  expect(page).toBeDisabled();
  expect(search).toBeEnabled();
  expect(screen.getByText(/search to update/i)).toBeVisible();
  await view.user.click(search);
  expect(choice).toBeEnabled();
  expect(page).toBeEnabled();
  expect(selected).toBeChecked();
  fireEvent.change(query, { target: { value: 'unsubmitted' } });
  expect(choice).toBeDisabled();
  fireEvent.change(query, { target: { value: valid } });
  expect(choice).toBeEnabled();
});

it('ignores a late all-matches selection after the search draft changes', async () => {
  const before = catalog.pagination;
  Object.assign(catalog, {
    selection_revision: 'v1',
    pagination: { ...before, total_items: '24', total_pages: '2' },
  });
  try {
    type Selection = Awaited<ReturnType<typeof getCatalogSelection>>;
    let finish!: (rows: Selection) => void;
    const response = new Promise<Selection>((resolve) => {
      finish = resolve;
    });
    vi.mocked(getCatalogSelection).mockReturnValueOnce(response);
    const view = await renderWithProviders(
      <ServiceModelSetup
        accountId="1"
        entry={fixture('endpoint.json')}
        entryKey={fixture('endpoint_key.json')}
      />,
      { station: 'user', role: 'user', locale: 'en' },
    );
    const all = screen.getByRole('button', { name: /Select all matches/ });
    await view.user.click(all);
    expect(all).toBeDisabled();
    const signal = vi.mocked(getCatalogSelection).mock.calls.at(-1)!.at(-1) as AbortSignal;
    expect(signal.aborted).toBe(false);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'new search' } });
    expect(signal.aborted).toBe(true);
    await act(async () => {
      finish(catalog.automatic_entries as Selection);
      await response;
    });
    expect(all).toBeDisabled();
    expect(screen.queryByText('Selected model preview')).toBeNull();
    expect(screen.getByLabelText('retained-model')).not.toBeChecked();
  } finally {
    catalog.pagination = before;
    Reflect.deleteProperty(catalog, 'selection_revision');
  }
});
