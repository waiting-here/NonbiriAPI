import { chatProjection } from '../../../test/fixtures/resourceScopes';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import {
  beginManagementSessionRequest,
  charityManagementKeys,
  noteManagementSessionSuccess,
} from '@shared/charityManagement';
import { charityKeys } from '@shared/operations/charity';
import {
  normalizeKeySummary,
  type ManagedDonationKeySummary,
} from '@shared/operations/donationPages';
import type { CharityPickerKeyManagerProps, CharitySelection } from './CharityBindingPicker';
import { CharityBindingPicker } from './CharityBindingPicker';
import { disposeTestProviders, renderWithProviders } from '../../../test/unit/support';

const SOURCE_KEY = `dsg_${'_'.repeat(42)}8`;

function sourceKey(index: number): string {
  return `dsg_${index.toString(36).padStart(42, 'A')}A`;
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function sourcePage(data: unknown[], pageNumber = '1', totalItems = data.length, pageSize = 20) {
  const totalPages = totalItems === 0 ? 1 : Math.ceil(totalItems / pageSize);
  return {
    data,
    next_cursor: null,
    pagination: {
      page: pageNumber,
      page_size: pageSize,
      total_items: String(totalItems),
      total_pages: String(totalPages),
    },
  };
}

function source({ sourceKey = SOURCE_KEY, baseURL = 'https://safe.example/v1' } = {}) {
  return {
    source_key: sourceKey,
    safe_source: {
      kind: 'custom',
      connector_type: 'openai-compatible',
      base_url: baseURL,
    },
    donation_count: '1',
    key_count: '1',
    usable_key_count: '1',
    pending_donation_count: '0',
  };
}

function key({
  keyID = '21',
  donationID = '7',
  safeNote = 'safe key note',
  charityState = 'available',
  endedReason = null,
  baseURL = 'https://safe.example/v1',
} = {}) {
  return {
    id: keyID,
    key_id: keyID,
    donation_id: donationID,
    donation_revision: '1',
    endpoint_key_id: keyID,
    display_head: 'head',
    display_tail: 'tail',
    safe_source: {
      kind: 'custom',
      connector_type: 'openai-compatible',
      base_url: baseURL,
    },
    physical_enabled: true,
    charity_state: charityState,
    limits: { price: null, calls: null, tokens: null },
    usage: {
      price_used: '0',
      price_inflight: '0',
      calls_used: '0',
      calls_inflight: '0',
      tokens_used: '0',
      tokens_inflight: '0',
    },
    token_reserve: 0,
    expires_at: null,
    authorized_expires_at: null,
    failure_disable_threshold: '10',
    smart_backoff: null,
    streak: { generation: '1', count: '0', failure_disabled: false },
    ended_reason: endedReason,
    safe_note: safeNote,
    max_concurrency: 2,
    max_rpm: 60,
    binding_count: '0',
    idle: true,
    rule_count: '0',
    rules: [],
    handling: {
      state: 'pending',
      revision: '1',
      processed_at: null,
      processed_by_role: null,
      closed_at: null,
      closed_reason: null,
    },
  };
}

function candidate({
  keyID = '21',
  donationID = '7',
  modelID = 'model-a',
  sourceTypes = ['automatic'],
} = {}) {
  return {
    ...chatProjection,
    donation_key_id: keyID,
    donation_id: donationID,
    source: {
      connector_type: 'openai-compatible',
      canonical_base_url: 'https://safe.example/v1',
      display_head: 'head',
      display_tail: 'tail',
    },
    upstream_model_id: modelID,
    source_types: sourceTypes,
    current_binding_id: null,
    other_binding_count: '0',
    other_bindings: [],
  };
}

function authorize(
  queryClient: Parameters<typeof beginManagementSessionRequest>[0],
  username = 'root',
) {
  const generation = beginManagementSessionRequest(queryClient, 'admin');
  expect(
    noteManagementSessionSuccess(queryClient, 'admin', { admin: { username } }, generation),
  ).toBe(true);
  queryClient.setQueryData(['admin', 'session'], { admin: { username } });
  queryClient.setQueryData(charityManagementKeys.capability('admin'), false);
}

function PickerHarness({
  onReadStateChange,
  locked = false,
  modelId = '31',
  renderKeyManager,
  onInspectBindings,
  fixedKey,
  capacity,
}: {
  onReadStateChange?: (blocked: boolean) => void;
  locked?: boolean;
  modelId?: string;
  renderKeyManager?: (props: CharityPickerKeyManagerProps) => ReactNode;
  onInspectBindings?: () => void;
  fixedKey?: ManagedDonationKeySummary;
  capacity?: number;
} = {}) {
  const [selected, setSelected] = useState<Record<string, CharitySelection>>({});
  return (
    <CharityBindingPicker
      role="admin"
      modelId={modelId}
      fixedKey={fixedKey}
      capacity={capacity}
      selected={selected}
      onChange={setSelected}
      locked={locked}
      onReadStateChange={onReadStateChange}
      renderKeyManager={renderKeyManager}
      onInspectBindings={onInspectBindings}
    />
  );
}

function modelCheckbox(modelID: string): HTMLElement {
  const checkbox = screen
    .getAllByRole('checkbox')
    .find(
      (entry) => entry.parentElement?.textContent?.replace(/\s+/g, '') === `${modelID}Automatic`,
    );
  if (!checkbox) throw new Error(`Missing checkbox for ${modelID}`);
  return checkbox;
}

afterEach(async () => {
  await disposeTestProviders();
  vi.unstubAllGlobals();
});

describe('CharityBindingPicker numbered source flow', () => {
  it('shows exact current and other bindings and never bulk-selects an existing tuple', async () => {
    const inspect = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          sourcePage([
            {
              ...candidate(),
              current_binding_id: '9',
              other_binding_count: '4',
              other_bindings: [
                { charity_model_id: '32', full_name: 'Other charity model', binding_id: '10' },
              ],
            },
            candidate({ modelID: 'model-b' }),
          ]),
        ),
      ),
    );
    const view = await renderWithProviders(
      <PickerHarness fixedKey={normalizeKeySummary(key(), 0)} onInspectBindings={inspect} />,
      { station: 'admin' },
    );
    authorize(view.queryClient);
    expect(await screen.findByRole('checkbox', { name: /model-a/ })).toBeDisabled();
    expect(screen.getByText('Already bound to this model')).toBeVisible();
    expect(screen.getByText('Also bound to: Other charity model')).toBeVisible();
    expect(screen.getByText(/3 more/)).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Related charity models' }));
    expect(inspect).toHaveBeenCalledOnce();
    await view.user.click(screen.getByRole('button', { name: 'Select this page (1)' }));
    expect(modelCheckbox('model-b')).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /model-a/ })).not.toBeChecked();
  });
  it('drops an invisible filter when the last selection leaves through the candidate list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sourcePage([candidate(), candidate({ modelID: 'model-b' })]))),
    );
    const view = await renderWithProviders(
      <PickerHarness fixedKey={normalizeKeySummary(key(), 0)} />,
      { station: 'admin' },
    );
    authorize(view.queryClient);
    const first = await screen.findByRole('checkbox', { name: 'model-a' });
    const second = screen.getByRole('checkbox', { name: 'model-b' });
    const search = () => screen.getByRole('searchbox', { name: 'Search selected upstream IDs' });
    await view.user.click(first);
    await view.user.type(search(), 'model-a');
    await view.user.click(first);
    expect(screen.queryByRole('searchbox', { name: 'Search selected upstream IDs' })).toBeNull();
    await view.user.click(second);
    expect(search()).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Remove selected model-b' })).toBeVisible();
    await view.user.type(search(), 'model-b');
    const actions = () => screen.getByRole('group', { name: 'Model selection on this page' });
    const clear = screen.getByRole('button', { name: 'Clear this page' });
    clear.focus();
    await view.user.keyboard('{Enter}');
    expect(actions()).toHaveFocus();
    expect(clear).toBeDisabled();
    await view.user.tab();
    expect(screen.getByRole('button', { name: 'Select this page (2)' })).toHaveFocus();
    await view.user.keyboard(' ');
    expect(actions()).toHaveFocus();
    expect(first).toBeChecked();
    expect(second).toBeChecked();
    await view.user.tab();
    expect(clear).toHaveFocus();
    await view.user.click(clear);
    expect(actions()).toHaveFocus();
    await view.user.click(first);
    expect(search()).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Remove selected model-a' })).toBeVisible();
  });

  it('keeps 144 fixed-key selections across candidate pages and searches and renders only each page', async () => {
    const catalog = Array.from({ length: 144 }, (_, index) =>
      candidate({ modelID: `provider/model-${String(index).padStart(3, '0')}-2026-10` }),
    );
    const requests: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'https://example.test');
        requests.push(url);
        if (!url.pathname.endsWith('/binding-candidates'))
          throw new Error(`Unexpected fixed-key read: ${url.pathname}`);
        expect(url.searchParams.get('donation_id')).toBe('7');
        expect(url.searchParams.get('donation_key_id')).toBe('21');
        expect(url.searchParams.get('key_state')).toBe('all');
        const filtered = catalog.filter((row) =>
          row.upstream_model_id.includes(url.searchParams.get('q') ?? ''),
        );
        const page = Number(url.searchParams.get('page') ?? '1');
        const size = Number(url.searchParams.get('page_size') ?? '20');
        return jsonResponse(
          sourcePage(
            filtered.slice((page - 1) * size, page * size),
            String(page),
            filtered.length,
            size,
          ),
        );
      }),
    );
    const view = await renderWithProviders(
      <PickerHarness fixedKey={normalizeKeySummary(key(), 0)} />,
      { station: 'admin' },
    );
    authorize(view.queryClient);
    const firstCandidate = async () => {
      const list = await screen.findByRole('region', { name: '3 · Choose models' });
      const name = catalog[0].upstream_model_id;
      const label = (await within(list).findByText(name)).closest('label');
      expect(label).not.toBeNull();
      return within(label!).getByRole('checkbox', { name });
    };
    await firstCandidate();
    const candidatePager = () => screen.getAllByRole('navigation', { name: 'Pagination' })[0];
    await view.user.selectOptions(within(candidatePager()).getByRole('combobox'), '100');
    const firstPage = await screen.findByRole('button', { name: 'Select this page (100)' });
    expect(screen.getAllByRole('checkbox', { name: /provider\/model-/ })).toHaveLength(100);
    await view.user.click(firstPage);
    await view.user.click(within(candidatePager()).getByRole('button', { name: 'Next' }));
    await view.user.click(await screen.findByRole('button', { name: 'Select this page (44)' }));
    expect(screen.getByRole('heading', { name: 'Selected connections (144)' })).toBeVisible();
    expect(screen.getAllByRole('checkbox', { name: /provider\/model-/ })).toHaveLength(44);
    await view.user.click(within(candidatePager()).getByRole('button', { name: 'Previous' }));
    expect(await firstCandidate()).toBeChecked();
    const selected = within(screen.getByRole('region', { name: 'Selected models' }));
    const search = selected.getByRole('searchbox', { name: 'Search selected upstream IDs' });
    await view.user.click(search);
    await view.user.paste('model-143');
    await view.user.click(
      selected.getByRole('button', { name: 'Remove selected provider/model-143-2026-10' }),
    );
    expect(selected.getByRole('heading', { name: 'Selected connections (143)' })).toBeVisible();
    expect(search).toHaveFocus();
    expect(selected.getByText('No selected connections match')).toBeVisible();
    await view.user.click(selected.getByRole('button', { name: 'Show all selected' }));
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(
      selected.getByRole('button', { name: 'Remove selected provider/model-000-2026-10' }),
    ).toBeVisible();
    expect(selected.getByRole('heading', { name: 'Selected connections (143)' })).toBeVisible();
    await view.user.click(selected.getByRole('button', { name: 'Clear all selections' }));
    const empty = selected.getByRole('heading', { name: 'Selected connections (0)' });
    expect(empty).toBeVisible();
    expect(
      screen.queryByRole('searchbox', { name: 'Search selected upstream IDs' }),
    ).not.toBeInTheDocument();
    expect(empty).toHaveFocus();
    expect(requests.every((url) => url.pathname.endsWith('/binding-candidates'))).toBe(true);
  });

  it('does not silently select part of a page when the remaining capacity is smaller', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sourcePage([candidate(), candidate({ modelID: 'model-b' })]))),
    );
    const view = await renderWithProviders(
      <PickerHarness fixedKey={normalizeKeySummary(key(), 0)} capacity={1} />,
      { station: 'admin' },
    );
    authorize(view.queryClient);
    expect(await screen.findByRole('button', { name: 'Select this page (2)' })).toBeDisabled();
    await view.user.click(modelCheckbox('model-a'));
    expect(modelCheckbox('model-b')).toBeDisabled();
    expect(modelCheckbox('model-a')).toBeChecked();
  });

  it('reads source, key, and candidate pages only after an administrator session is authorized', async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'https://example.test');
        requests.push(`${url.pathname}${url.search}`);
        if (url.pathname === '/admin/api/donation-sources')
          return jsonResponse(sourcePage([source()]));
        if (url.pathname === `/admin/api/donation-sources/${encodeURIComponent(SOURCE_KEY)}/keys`) {
          return jsonResponse(sourcePage([key()]));
        }
        if (url.pathname === '/admin/api/charity-models/31/binding-candidates') {
          return jsonResponse(sourcePage([candidate()]));
        }
        throw new Error(`Unexpected request: ${url.pathname}`);
      }),
    );
    const view = await renderWithProviders(<PickerHarness />, {
      station: 'admin',
      role: 'admin',
    });
    expect(requests).toEqual([]);
    authorize(view.queryClient);

    await screen.findByRole('button', { name: /Custom endpoint/ });
    expect(requests[0]).toBe(
      '/admin/api/donation-sources?scope=all&key_state=all&page=1&page_size=20',
    );
    await view.user.click(screen.getByRole('button', { name: /Custom endpoint/ }));
    await view.user.click(await screen.findByRole('button', { name: /safe key note/ }));
    await view.user.click(await screen.findByRole('checkbox', { name: /model-a/ }));

    expect(requests).toContain(
      `/admin/api/donation-sources/${encodeURIComponent(SOURCE_KEY)}/keys?scope=all&key_state=all&page=1&page_size=20`,
    );
    expect(requests).toContain(
      '/admin/api/charity-models/31/binding-candidates?donation_id=7&donation_key_id=21&key_state=all&include_bound=true&page=1&page_size=20',
    );
    expect(screen.getByRole('heading', { name: 'Selected connections (1)' })).toBeVisible();
  });

  it('shows and refreshes a service wait even while a different service keeps the key available', async () => {
    let reads = 0;
    const now = 1_800_000_000;
    const common = { failure_streak: '0', failure_disabled: false, smart_backoff: null };
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const { pathname } = new URL(String(input), 'https://example.test');
        if (pathname === '/admin/api/donation-sources') return jsonResponse(sourcePage([source()]));
        if (pathname !== `/admin/api/donation-sources/${SOURCE_KEY}/keys`)
          throw new Error(pathname);
        const waiting = ++reads === 1;
        const response = jsonResponse(
          sourcePage([
            {
              ...key(),
              service_statuses: [
                {
                  ...common,
                  use_id: '1',
                  native_service: 'chat_completions',
                  state: 'available',
                  retry_after_until: null,
                },
                {
                  ...common,
                  use_id: '2',
                  native_service: 'embeddings',
                  state: waiting ? 'rate_limited' : 'available',
                  retry_after_until: waiting ? now + 1 : null,
                },
              ],
            },
          ]),
        );
        response.headers.set('Date', new Date((waiting ? now : now + 1) * 1000).toUTCString());
        return response;
      }),
    );
    const view = await renderWithProviders(<PickerHarness />, { station: 'admin', role: 'admin' });
    authorize(view.queryClient);
    await view.user.click(await screen.findByRole('button', { name: /Custom endpoint/ }));
    const choice = await screen.findByRole('button', { name: /safe key note/ });
    expect(choice).toBeEnabled();
    expect(choice).not.toHaveAccessibleName(/Healthy services/);
    const status = screen.getByRole('region', { name: 'Service health' });
    expect(status).toHaveTextContent('Healthy services (1 of 2)');
    expect(status).toHaveTextContent(/Embedding/i);
    expect(status).toHaveTextContent(/Waiting for rate limit recovery/i);
    await waitFor(() => expect(status).not.toBeInTheDocument(), { timeout: 3000 });
    expect(choice).toBeEnabled();
    expect(reads).toBe(2);
  });

  it('keeps every source choice disabled while the parent operation is locked', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => jsonResponse(sourcePage([source()]))),
    );
    const view = await renderWithProviders(
      <CharityBindingPicker role="admin" modelId="31" selected={{}} onChange={vi.fn()} locked />,
      { station: 'admin', role: 'admin' },
    );
    authorize(view.queryClient);
    const sourceButton = await screen.findByRole('button', { name: /Custom endpoint/ });
    expect(sourceButton).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Source scope' })).toBeDisabled();
  });

  it('fails closed and notifies the owner when a page is forbidden', async () => {
    const onCapabilityLoss = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => new Response('', { status: 403 })),
    );
    const view = await renderWithProviders(
      <CharityBindingPicker
        role="admin"
        modelId="31"
        selected={{}}
        onChange={vi.fn()}
        locked={false}
        onCapabilityLoss={onCapabilityLoss}
      />,
      { station: 'admin', role: 'admin' },
    );
    authorize(view.queryClient);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Charity management access is no longer available.',
    );
    await waitFor(() => expect(onCapabilityLoss).toHaveBeenCalledTimes(1));
  });

  it('clears selected rows when the administrator session subject changes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'https://example.test');
        if (url.pathname === '/admin/api/donation-sources')
          return jsonResponse(sourcePage([source()]));
        if (url.pathname === `/admin/api/donation-sources/${encodeURIComponent(SOURCE_KEY)}/keys`) {
          return jsonResponse(sourcePage([key()]));
        }
        if (url.pathname === '/admin/api/charity-models/31/binding-candidates') {
          return jsonResponse(sourcePage([candidate()]));
        }
        throw new Error(`Unexpected request: ${url.pathname}`);
      }),
    );
    const view = await renderWithProviders(<PickerHarness />, {
      station: 'admin',
      role: 'admin',
    });
    authorize(view.queryClient);
    await view.user.click(await screen.findByRole('button', { name: /Custom endpoint/ }));
    await view.user.click(await screen.findByRole('button', { name: /safe key note/ }));
    await view.user.click(await screen.findByRole('checkbox', { name: /model-a/ }));
    expect(screen.getByRole('heading', { name: 'Selected connections (1)' })).toBeVisible();

    authorize(view.queryClient, 'next-admin');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Selected connections (0)' })).toBeVisible(),
    );
  });

  it('keeps source, key, candidate, and selected context across real second pages', async () => {
    const sourcesPageOne = Array.from({ length: 20 }, (_, index) =>
      source({ sourceKey: sourceKey(index), baseURL: `https://safe.example/source-${index + 1}` }),
    );
    const sourcesPageTwo = [
      source({ sourceKey: sourceKey(20), baseURL: 'https://safe.example/source-21' }),
    ];
    const keysPageOne = Array.from({ length: 20 }, (_, index) =>
      key({
        keyID: String(index + 1),
        donationID: String(index + 1),
        safeNote: `safe key ${index + 1}`,
        baseURL: 'https://safe.example/source-21',
      }),
    );
    const keysPageTwo = [
      key({
        keyID: '22',
        donationID: '22',
        safeNote: 'safe key 22',
        baseURL: 'https://safe.example/source-21',
      }),
    ];
    const candidatesPageOne = Array.from({ length: 20 }, (_, index) =>
      candidate({ keyID: '22', donationID: '22', modelID: `model-${index + 1}` }),
    );
    const candidatesPageTwo = [candidate({ keyID: '22', donationID: '22', modelID: 'model-21' })];
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'https://example.test');
        requests.push(`${url.pathname}${url.search}`);
        const pageNumber = url.searchParams.get('page');
        if (url.pathname === '/admin/api/donation-sources') {
          return jsonResponse(
            sourcePage(pageNumber === '2' ? sourcesPageTwo : sourcesPageOne, pageNumber ?? '1', 21),
          );
        }
        if (
          url.pathname === `/admin/api/donation-sources/${encodeURIComponent(sourceKey(20))}/keys`
        ) {
          return jsonResponse(
            sourcePage(pageNumber === '2' ? keysPageTwo : keysPageOne, pageNumber ?? '1', 21),
          );
        }
        if (url.pathname === '/admin/api/charity-models/31/binding-candidates') {
          return jsonResponse(
            sourcePage(
              pageNumber === '2' ? candidatesPageTwo : candidatesPageOne,
              pageNumber ?? '1',
              21,
            ),
          );
        }
        throw new Error(`Unexpected request: ${url.pathname}${url.search}`);
      }),
    );
    const view = await renderWithProviders(<PickerHarness />, {
      station: 'admin',
      role: 'admin',
    });
    authorize(view.queryClient);

    await screen.findByText('https://safe.example/source-1');
    let pager = screen.getAllByRole('navigation', { name: 'Pagination' })[0];
    await view.user.click(within(pager).getByRole('button', { name: 'Next' }));
    const sourceChoice = await screen.findByRole('button', { name: /source-21/ });
    expect(sourceChoice.closest('[role="group"]')).toHaveFocus();
    await view.user.click(screen.getByRole('button', { name: /source-21/ }));

    await screen.findByText('safe key 1', { selector: 'strong' });
    pager = screen.getAllByRole('navigation', { name: 'Pagination' })[0];
    await view.user.click(within(pager).getByRole('button', { name: 'Next' }));
    const keyChoice = await screen.findByRole('button', { name: /safe key 22/ });
    expect(keyChoice.closest('[role="group"]')).toHaveFocus();
    await view.user.click(screen.getByText('safe key 22', { selector: 'strong' }));

    await waitFor(() => expect(modelCheckbox('model-1')).toBeVisible());
    await view.user.click(modelCheckbox('model-1'));
    pager = screen.getAllByRole('navigation', { name: 'Pagination' })[0];
    await view.user.click(within(pager).getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(modelCheckbox('model-21')).toBeVisible());
    expect(document.activeElement).toContainElement(modelCheckbox('model-21'));
    expect(document.activeElement).toHaveAttribute('id', pager.getAttribute('aria-controls'));
    await view.user.click(modelCheckbox('model-21'));
    expect(screen.getByRole('heading', { name: 'Selected connections (2)' })).toBeVisible();

    await view.user.click(screen.getByRole('button', { name: /Choose key/ }));
    expect(await screen.findByRole('button', { name: /safe key 22/ })).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: /Choose source/ }));
    expect(await screen.findByRole('button', { name: /source-21/ })).toBeVisible();
    expect(requests).toContain(
      '/admin/api/charity-models/31/binding-candidates?donation_id=22&donation_key_id=22&key_state=all&include_bound=true&page=2&page_size=20',
    );
  });

  it('does not reuse old source rows after a committed filter change', async () => {
    const nextPage = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'https://example.test');
      if (url.pathname === '/admin/api/donation-sources' && url.searchParams.get('q') === 'new') {
        return nextPage.promise;
      }
      if (url.pathname === '/admin/api/donation-sources') {
        return jsonResponse(sourcePage([source({ baseURL: 'https://safe.example/old' })]));
      }
      throw new Error(`Unexpected request: ${url.pathname}${url.search}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(<PickerHarness />, {
      station: 'admin',
      role: 'admin',
    });
    authorize(view.queryClient);
    await screen.findByRole('button', { name: /https:\/\/safe\.example\/old/ });
    const search = screen.getByRole('searchbox', { name: 'Search sources' });
    await view.user.type(search, 'new');
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByRole('button', { name: /https:\/\/safe\.example\/old/ }),
    ).not.toBeInTheDocument();
    nextPage.resolve(jsonResponse(sourcePage([source({ baseURL: 'https://safe.example/new' })])));
    await screen.findByRole('button', { name: /https:\/\/safe\.example\/new/ });
  });

  it('rejects invalid source search input without issuing a request', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'https://example.test');
      if (url.pathname === '/admin/api/donation-sources')
        return jsonResponse(sourcePage([source()]));
      throw new Error(`Unexpected request: ${url.pathname}${url.search}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(<PickerHarness />, {
      station: 'admin',
      role: 'admin',
    });
    authorize(view.queryClient);
    await screen.findByRole('button', { name: /Custom endpoint/ });
    const search = screen.getByRole('searchbox', { name: 'Search sources' });
    fireEvent.change(search, { target: { value: '\u0001' } });
    expect(search).toHaveAttribute('aria-invalid', 'true');
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('accepts a non-BMP source search at the 128-scalar and 512-byte boundary', async () => {
    const query = '😀'.repeat(128);
    const requests: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'https://example.test');
      requests.push(`${url.pathname}${url.search}`);
      return jsonResponse(sourcePage([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(<PickerHarness />, {
      station: 'admin',
      role: 'admin',
    });
    authorize(view.queryClient);
    const search = await screen.findByRole('searchbox', { name: 'Search sources' });
    fireEvent.change(search, { target: { value: query } });
    expect(search).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByRole('button', { name: 'Search' })).not.toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(requests).toContain(
        `/admin/api/donation-sources?q=${encodeURIComponent(query)}&scope=all&key_state=all&page=1&page_size=20`,
      ),
    );
  });

  it('offers source retry while the key pane is open after a background source failure', async () => {
    let sourceReads = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'https://example.test');
      if (url.pathname === '/admin/api/donation-sources') {
        sourceReads += 1;
        return sourceReads === 2
          ? new Response('', { status: 503 })
          : jsonResponse(sourcePage([source()]));
      }
      if (url.pathname.endsWith('/keys')) return jsonResponse(sourcePage([key()]));
      throw new Error(`Unexpected request: ${url.pathname}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(<PickerHarness />, { station: 'admin', role: 'admin' });
    authorize(view.queryClient);
    await view.user.click(await screen.findByRole('button', { name: /Custom endpoint/ }));
    await screen.findByRole('button', { name: /safe key note/ });
    const sourceQuery = view.queryClient.getQueryCache().findAll({
      queryKey: [...charityKeys.root('admin'), 'binding-picker', 'root', '31', 'sources'],
    })[0];
    expect(sourceQuery).toBeDefined();
    await view.queryClient.refetchQueries({ queryKey: sourceQuery!.queryKey, exact: true });
    expect(await screen.findByText('The service is temporarily unavailable.')).toBeVisible();
    expect(screen.getByRole('button', { name: /safe key note/ })).toBeEnabled();
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /safe key note/ })).toBeEnabled(),
    );
    expect(sourceReads).toBe(3);
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).includes('binding-candidates')),
    ).toHaveLength(0);
  });

  it.each([200, 403])(
    'ignores a late %s source response after the account changes',
    async (status) => {
      const oldRead = deferred<Response>();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async () => {
          reads += 1;
          if (reads === 1) return oldRead.promise;
          return jsonResponse(
            sourcePage([source({ baseURL: 'https://safe.example/current-account' })]),
          );
        }),
      );
      const view = await renderWithProviders(<PickerHarness />, {
        station: 'admin',
        role: 'admin',
      });
      authorize(view.queryClient);
      await waitFor(() => expect(reads).toBe(1));
      authorize(view.queryClient, 'next-admin');
      await screen.findByRole('button', { name: /current-account/ });
      await act(async () => {
        oldRead.resolve(
          status === 200
            ? jsonResponse(
                sourcePage([source({ baseURL: 'https://safe.example/previous-account' })]),
              )
            : new Response(
                JSON.stringify({ error: { code: 'forbidden', message: 'old request' } }),
                { status: 403, headers: { 'content-type': 'application/json' } },
              ),
        );
      });
      expect(view.queryClient.getQueryData(['admin', 'session'])).toEqual({
        admin: { username: 'next-admin' },
      });
      expect(screen.getByRole('button', { name: /current-account/ })).toBeEnabled();
      expect(screen.queryByRole('button', { name: /previous-account/ })).not.toBeInTheDocument();
    },
  );

  it('keeps an existing selection editable when a background key read fails', async () => {
    let sourceKeyReads = 0;
    const readStates: boolean[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'https://example.test');
      if (url.pathname === '/admin/api/donation-sources')
        return jsonResponse(sourcePage([source()]));
      if (url.pathname === `/admin/api/donation-sources/${encodeURIComponent(SOURCE_KEY)}/keys`) {
        sourceKeyReads += 1;
        if (sourceKeyReads === 2) return new Response('', { status: 503 });
        return jsonResponse(sourcePage([key()]));
      }
      if (url.pathname === '/admin/api/charity-models/31/binding-candidates') {
        return jsonResponse(sourcePage([candidate()]));
      }
      throw new Error(`Unexpected request: ${url.pathname}${url.search}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(
      <PickerHarness onReadStateChange={(blocked) => readStates.push(blocked)} />,
      { station: 'admin', role: 'admin' },
    );
    authorize(view.queryClient);
    await view.user.click(await screen.findByRole('button', { name: /Custom endpoint/ }));
    await view.user.click(await screen.findByRole('button', { name: /safe key note/ }));
    await view.user.click(await screen.findByRole('checkbox', { name: /model-a/ }));
    const sourceKeyQuery = view.queryClient
      .getQueryCache()
      .findAll({
        queryKey: [...charityKeys.root('admin'), 'binding-picker', 'root', '31', 'source-keys'],
        exact: false,
      })
      .find((query) => query.queryKey[7] === SOURCE_KEY);
    expect(sourceKeyQuery).toBeDefined();
    await view.queryClient.refetchQueries({ queryKey: sourceKeyQuery!.queryKey, exact: true });
    expect(await screen.findByText('The service is temporarily unavailable.')).toBeVisible();
    expect(readStates.at(-1)).toBe(false);
    expect(screen.getByRole('checkbox', { name: /model-a/ })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: /model-a/ })).toBeChecked();
    await view.user.click(screen.getByRole('button', { name: 'Clear all selections' }));
    expect(screen.getByRole('checkbox', { name: /model-a/ })).not.toBeChecked();
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(readStates.at(-1)).toBe(false));
    expect(screen.getByRole('checkbox', { name: /model-a/ })).not.toBeDisabled();
  });

  it('keeps terminal keys in the all-scope view but never opens candidates', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'https://example.test');
      if (url.pathname === '/admin/api/donation-sources')
        return jsonResponse(sourcePage([source()]));
      if (url.pathname === `/admin/api/donation-sources/${encodeURIComponent(SOURCE_KEY)}/keys`) {
        return jsonResponse(
          sourcePage([{ ...key(), charity_state: 'ended', ended_reason: 'withdrawn' }]),
        );
      }
      if (url.pathname === '/admin/api/charity-models/31/binding-candidates') {
        return jsonResponse(sourcePage([candidate()]));
      }
      throw new Error(`Unexpected request: ${url.pathname}${url.search}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(<PickerHarness />, {
      station: 'admin',
      role: 'admin',
    });
    authorize(view.queryClient);
    await screen.findByRole('button', { name: /Custom endpoint/ });
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Source scope' }), 'all');
    await view.user.click(await screen.findByRole('button', { name: /Custom endpoint/ }));
    const terminal = await screen.findByRole('button', { name: /safe key note/ });
    expect(terminal).toBeDisabled();
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes('binding-candidates')),
    ).toBe(false);
  });
});

function discoveryEvidence(state: 'checking' | 'succeeded' | 'failed') {
  return {
    state,
    revision: '2',
    result: state === 'succeeded' ? 'nonempty' : null,
    safe_class: state === 'failed' ? 'auth' : 'none',
    observed_at: 1_800_000_000,
    count: state === 'succeeded' ? '1' : null,
  };
}

describe('CharityBindingPicker key shortcuts', () => {
  it.each([
    ['available', false, true],
    ['pending', undefined, true],
    ['expired', true, false],
    ['ended', true, false],
  ] as const)(
    'uses key lifecycle for discovery on a fixed %s key',
    async (charityState, canManage, enabled) => {
      const raw = {
        ...key({ charityState }),
        ended_reason: charityState === 'ended' ? 'withdrawn' : null,
      };
      const fixedKey = normalizeKeySummary(
        canManage === undefined ? raw : { ...raw, can_manage: canManage },
        0,
      );
      const calls = vi.fn<typeof fetch>(async () => jsonResponse(sourcePage([])));
      vi.stubGlobal('fetch', calls);
      const view = await renderWithProviders(<PickerHarness fixedKey={fixedKey} />, {
        station: 'admin',
        role: 'admin',
      });
      authorize(view.queryClient);
      const action = await screen.findByRole('button', { name: 'Fetch model list again' });
      if (enabled) expect(action).toBeEnabled();
      else expect(action).toBeDisabled();
      expect(calls.mock.calls.some(([input]) => String(input).includes('/models/refresh'))).toBe(
        false,
      );
    },
  );

  it('starts discovery for the selected key, prevents duplicate sends, and updates candidates after completion', async () => {
    const completed = deferred<Response>();
    let modelID = 'model-before';
    let posts = 0;
    let candidateReads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input), 'https://example.test');
        if (url.pathname.endsWith('/models/refresh')) {
          expect(url.pathname).toBe('/admin/api/donations/7/keys/21/models/refresh');
          expect(init?.method).toBe('POST');
          expect(new Headers(init?.headers).get('Idempotency-Key')).toMatch(/^[A-Za-z0-9_-]{22}$/);
          posts++;
          return jsonResponse({
            operation_id: 'op_' + 'A'.repeat(22),
            evidence: discoveryEvidence('checking'),
          });
        }
        if (url.pathname.endsWith('/models/discovery')) return completed.promise;
        if (url.pathname === '/admin/api/donation-sources')
          return jsonResponse(sourcePage([source()]));
        if (url.pathname.endsWith('/keys')) return jsonResponse(sourcePage([key()]));
        if (url.pathname.endsWith('/binding-candidates')) {
          candidateReads++;
          return jsonResponse(sourcePage([candidate({ modelID })]));
        }
        throw new Error('Unexpected request: ' + url.pathname);
      }),
    );
    const view = await renderWithProviders(<PickerHarness />, { station: 'admin', role: 'admin' });
    authorize(view.queryClient);
    await view.user.click(await screen.findByRole('button', { name: /Custom endpoint/ }));
    await view.user.click(await screen.findByRole('button', { name: /safe key note/ }));
    await screen.findByRole('checkbox', { name: /model-before/ });
    const refresh = screen.getByRole('button', { name: 'Fetch model list again' });
    await view.user.click(refresh);
    expect(refresh).toBeDisabled();
    await view.user.click(refresh);
    expect(posts).toBe(1);
    expect(candidateReads).toBe(1);
    modelID = 'model-after';
    completed.resolve(jsonResponse(discoveryEvidence('succeeded')));
    await screen.findByRole('checkbox', { name: /model-after/ });
    expect(screen.queryByRole('checkbox', { name: /model-before/ })).not.toBeInTheDocument();
    await waitFor(() => expect(refresh).toBeEnabled());
    expect(candidateReads).toBe(2);
  });

  it('keeps a failed upstream check recoverable and starts a new check on retry', async () => {
    const submissions: (string | null)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input), 'https://example.test');
        if (url.pathname.endsWith('/models/refresh')) {
          submissions.push(new Headers(init?.headers).get('Idempotency-Key'));
          return jsonResponse({
            operation_id: 'op_' + 'A'.repeat(22),
            evidence: discoveryEvidence('checking'),
          });
        }
        if (url.pathname.endsWith('/models/discovery'))
          return jsonResponse(discoveryEvidence(submissions.length === 1 ? 'failed' : 'succeeded'));
        if (url.pathname === '/admin/api/donation-sources')
          return jsonResponse(sourcePage([source()]));
        if (url.pathname.endsWith('/keys')) return jsonResponse(sourcePage([key()]));
        if (url.pathname.endsWith('/binding-candidates'))
          return jsonResponse(sourcePage([candidate()]));
        throw new Error('Unexpected request: ' + url.pathname);
      }),
    );
    const view = await renderWithProviders(<PickerHarness />, { station: 'admin', role: 'admin' });
    authorize(view.queryClient);
    await view.user.click(await screen.findByRole('button', { name: /Custom endpoint/ }));
    await view.user.click(await screen.findByRole('button', { name: /safe key note/ }));
    await screen.findByRole('checkbox', { name: /model-a/ });
    const refresh = screen.getByRole('button', { name: 'Fetch model list again' });
    await view.user.click(refresh);
    expect(await screen.findByText(/permission to list models/i)).toBeVisible();
    expect(submissions).toHaveLength(1);
    await waitFor(() => expect(refresh).toBeEnabled());
    await view.user.click(refresh);
    expect(await screen.findByText(/Models fetched \(1\)/)).toBeVisible();
    expect(screen.queryByText(/permission to list models/i)).toBeNull();
    expect(submissions).toHaveLength(2);
    for (const id of submissions) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(submissions[1]).not.toBe(submissions[0]);
  });

  it('stops the previous control when switching keys and ignores its late forbidden response', async () => {
    const oldSend = deferred<Response>();
    const onCapabilityLoss = vi.fn();
    const paths: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'https://example.test');
        paths.push(url.pathname);
        if (url.pathname.endsWith('/models/refresh')) return oldSend.promise;
        if (url.pathname === '/admin/api/donation-sources')
          return jsonResponse(sourcePage([source()]));
        if (url.pathname.endsWith('/keys'))
          return jsonResponse(sourcePage([key(), key({ keyID: '22', safeNote: 'second key' })]));
        if (url.pathname.endsWith('/binding-candidates')) {
          const keyID = url.searchParams.get('donation_key_id')!;
          return jsonResponse(sourcePage([candidate({ keyID, modelID: 'model-' + keyID })]));
        }
        throw new Error('Unexpected request: ' + url.pathname);
      }),
    );
    const view = await renderWithProviders(
      <CharityBindingPicker
        role="admin"
        modelId="31"
        selected={{}}
        onChange={vi.fn()}
        locked={false}
        onCapabilityLoss={onCapabilityLoss}
      />,
      { station: 'admin', role: 'admin' },
    );
    authorize(view.queryClient);
    await view.user.click(await screen.findByRole('button', { name: /Custom endpoint/ }));
    await view.user.click(await screen.findByRole('button', { name: /safe key note/ }));
    await screen.findByRole('checkbox', { name: /model-21/ });
    await view.user.click(screen.getByRole('button', { name: 'Fetch model list again' }));
    await view.user.click(screen.getByRole('button', { name: /Choose key/ }));
    await view.user.click(await screen.findByRole('button', { name: /second key/ }));
    await screen.findByRole('checkbox', { name: /model-22/ });
    await act(async () => oldSend.resolve(new Response('', { status: 403 })));
    expect(screen.getByRole('checkbox', { name: /model-22/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Fetch model list again' })).toBeEnabled();
    expect(onCapabilityLoss).not.toHaveBeenCalled();
    expect(paths.some((path) => path.endsWith('/models/discovery'))).toBe(false);
    expect(screen.queryByText(/Fetching models/)).not.toBeInTheDocument();
  });
});

describe('CharityBindingPicker management return', () => {
  it('opens the exact key, pauses candidate reads, and returns to the same page and selections', async () => {
    let candidateReads = 0;
    let safeNote = 'safe key note';
    const targets: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'https://example.test');
        if (url.pathname === '/admin/api/donation-sources')
          return jsonResponse(sourcePage([source()]));
        if (url.pathname.endsWith('/keys')) return jsonResponse(sourcePage([key({ safeNote })]));
        if (url.pathname.endsWith('/binding-candidates')) {
          candidateReads++;
          const page = url.searchParams.get('page') ?? '1';
          return jsonResponse(
            sourcePage(
              page === '2'
                ? [candidate({ modelID: 'second-page-model' })]
                : Array.from({ length: 20 }, (_, index) =>
                    candidate({ modelID: 'first-page-' + index }),
                  ),
              page,
              21,
            ),
          );
        }
        throw new Error('Unexpected request: ' + url.pathname);
      }),
    );
    const view = await renderWithProviders(
      <PickerHarness
        renderKeyManager={({ modelID, donationID, keyID, onBack }) => {
          targets.push(modelID + ':' + donationID + ':' + keyID);
          return (
            <button
              type="button"
              onClick={() => {
                safeNote = 'Updated key note';
                onBack();
              }}
            >
              Return to model list
            </button>
          );
        }}
      />,
      { station: 'admin', role: 'admin' },
    );
    authorize(view.queryClient);
    await view.user.click(await screen.findByRole('button', { name: /Custom endpoint/ }));
    await view.user.click(await screen.findByRole('button', { name: /safe key note/ }));
    await screen.findByRole('checkbox', { name: /first-page-0/ });
    const pagination = screen.getAllByRole('navigation', { name: 'Pagination' })[0];
    await view.user.click(within(pagination).getByRole('button', { name: 'Next' }));
    await view.user.click(await screen.findByRole('checkbox', { name: /second-page-model/ }));
    await view.user.click(screen.getByRole('button', { name: 'Manage key' }));
    await screen.findByRole('button', { name: 'Return to model list' });
    expect(targets.every((target) => target === '31:7:21')).toBe(true);
    expect(screen.queryByRole('checkbox', { name: /second-page-model/ })).not.toBeInTheDocument();
    const readsBeforeManagement = candidateReads;
    await view.queryClient.invalidateQueries({ queryKey: charityKeys.root('admin') });
    expect(candidateReads).toBe(readsBeforeManagement);
    await view.user.click(screen.getByRole('button', { name: 'Return to model list' }));
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: /second-page-model/ })).toBeEnabled(),
    );
    expect(screen.getByRole('checkbox', { name: /second-page-model/ })).toBeChecked();
    expect(screen.getByRole('heading', { name: 'Selected connections (1)' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Manage key' })).toHaveFocus();
    expect(candidateReads).toBe(readsBeforeManagement + 1);
    expect(screen.getByText(/Updated key note/)).toBeVisible();
  });
});
