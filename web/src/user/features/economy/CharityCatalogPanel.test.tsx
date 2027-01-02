import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useNavigate, useSearchParams } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installJsonFetchFixtures, renderWithProviders } from '../../../../test/unit/support';
import { CharityCatalogPanel } from './CharityCatalogPanel';
import { charityCatalogKeys } from './catalog';

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem('nonbiri:user:charity-catalog-page-size:v1');
  window.sessionStorage.removeItem('nb.fold.charity-catalog-filters');
});

const SERVER_NOW = 1_800_000_000;

function catalogModel(
  id: string,
  modelName = `model-${id}`,
  overrides: Record<string, unknown> = {},
) {
  return {
    recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
    effective_discount: { source: 'fixed', percent: 80, next_change_at: null },

    model_types: ['chat_completions', 'embeddings'],
    id,
    provider: 'provider',
    model: modelName,
    full_name: `[公益]provider/${modelName}`,
    pricing: {
      current_user_price_milli: '2400',
      current_user_prices_milli: null,

      mode: 'per_request',
      user_price_milli: '3000',
      discounted_user_price_milli: '2400',
      user_prices_milli: null,
      discounted_user_prices_milli: null,
    },
    discount: {
      enabled: true,
      percent: 80,
      start_at: SERVER_NOW - 10,
      end_at: SERVER_NOW + 100,
    },
    public_description: `Description for ${modelName}`,
    enabled: true,
    allowed_levels: [1, 3, 5],
    level_allowed: true,
    currently_available: true,
    availability: 'available',
    available_types:
      overrides.currently_available === false
        ? []
        : (overrides.model_types ?? ['chat_completions', 'embeddings']),
    available_for_me: (overrides.availability ?? 'available') === 'available',
    usable_types:
      (overrides.availability ?? 'available') === 'available'
        ? (overrides.model_types ?? ['chat_completions', 'embeddings'])
        : [],
    ...overrides,
  };
}

function catalogPage(
  models: unknown[],
  pagination: Record<string, unknown> = {
    page: '1',
    page_size: 20,
    total_items: String(models.length),
    total_pages: '1',
  },
) {
  return {
    models,
    pagination,
    donation_intake: 'open',
    server_now: SERVER_NOW,
  };
}

function catalogPath(
  page = '1',
  pageSize = 20,
  query = '',
  allowedForMe = 'true',
  allowedLevel = '',
  currentlyAvailable = 'true',
  modelType = '',
): string {
  const params = new URLSearchParams({ view: 'catalog', page, page_size: String(pageSize) });
  if (query) params.set('q', query);
  if (allowedForMe && allowedForMe !== 'all') params.set('allowed_for_me', allowedForMe);
  if (allowedLevel && allowedLevel !== 'all') params.set('allowed_level', allowedLevel);
  if (currentlyAvailable && currentlyAvailable !== 'all') {
    params.set('currently_available', currentlyAvailable);
  }
  if (modelType && modelType !== 'all') params.set('model_type', modelType);
  return `/api/charity/models?${params.toString()}`;
}

function SearchProbe() {
  const [params] = useSearchParams();
  return <output aria-label="Current catalog URL">{params.toString()}</output>;
}

function HistoryProbe() {
  const navigate = useNavigate();
  return (
    <div>
      <button
        type="button"
        onClick={() =>
          navigate(
            '/charity?tab=models&page=1&page_size=50&q=alternate&allowed_for_me=false&allowed_level=3&currently_available=true',
          )
        }
      >
        Open alternate filter view
      </button>
      <button type="button" onClick={() => navigate(-1)}>
        Back to saved catalog
      </button>
    </div>
  );
}

describe('charity catalog panel', () => {
  it('retains a just-selected availability filter when page size changes immediately', async () => {
    const rows = Array.from({ length: 20 }, (_, index) => catalogModel(String(index + 1)));
    const result = (size: number, total: number) =>
      catalogPage(rows.slice(0, size), {
        page: '1',
        page_size: size,
        total_items: String(total),
        total_pages: String(Math.ceil(total / size)),
      });
    installJsonFetchFixtures([
      { method: 'GET', path: catalogPath('1', 20, '', 'all', 'all', 'true'), body: result(20, 22) },
      { method: 'GET', path: catalogPath('1', 20, '', 'all', 'all', 'all'), body: result(20, 26) },
      { method: 'GET', path: catalogPath('1', 10, '', 'all', 'all', 'true'), body: result(10, 22) },
      { method: 'GET', path: catalogPath('1', 10, '', 'all', 'all', 'all'), body: result(10, 26) },
    ]);
    await renderWithProviders(
      <>
        <CharityCatalogPanel accountID="7" />
        <SearchProbe />
      </>,
      {
        station: 'user',
        role: 'user',
        route:
          '/charity?allowed_for_me=all&allowed_level=all&currently_available=true&page=1&page_size=20',
      },
    );
    await screen.findByText('22 items');
    // Filters start folded; the summary counts the applied ones, which also stay as chips.
    const more = screen.getByText(/^More filters · 1$/, { selector: 'summary' });
    expect(screen.getByLabelText('Currently available')).not.toBeVisible();
    expect(screen.getByRole('button', { name: /Remove/ })).toBeVisible();
    act(() => {
      fireEvent.click(more);
    });
    await waitFor(() => expect(screen.getByLabelText('Currently available')).toBeVisible());

    act(() => {
      fireEvent.change(screen.getByLabelText('Currently available'), { target: { value: 'all' } });
      fireEvent.change(screen.getByLabelText('Items per page'), { target: { value: '10' } });
    });
    await screen.findByText('26 items');
    expect(screen.getByLabelText('Currently available')).toHaveValue('all');
    expect(screen.getByLabelText('Current catalog URL')).toHaveTextContent(
      'currently_available=all',
    );
  });

  it('renders public descriptions as text with access, availability, and exact prices', async () => {
    const model = catalogModel('1', 'plain', {
      public_description: '<b>plain</b>\nsecond line',
      donor_reward_milli: '43210987',
    });
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: catalogPath(), body: catalogPage([model]) },
    ]);
    const rendered = await renderWithProviders(<CharityCatalogPanel accountID="7" />, {
      station: 'user',
      role: 'user',
    });

    expect(await screen.findByText('[公益]provider/plain')).toBeVisible();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(catalogPath());
    expect(screen.getByRole('button', { name: 'Remove access filter' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Remove availability filter' })).toBeVisible();
    expect(screen.getByText(/<b>plain<\/b>/)).toBeVisible();
    expect(rendered.container.querySelector('.charity-catalog-summary b')).toBeNull();
    expect(screen.getByText('L1, L3, L5')).toBeVisible();
    expect(screen.getAllByText('Available now').length).toBeGreaterThanOrEqual(1);
    const toggle = screen.getByRole('button', { name: '[公益]provider/plain' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await rendered.user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const detail = screen.getByRole('region', { name: '[公益]provider/plain' });
    expect(within(detail).getByText(/Allowed for my current level/)).toBeVisible();
    expect(detail.querySelector('b')).toBeNull();
    const table = within(detail).getByRole('table', { name: 'Charity model prices' });
    expect(within(table).getByLabelText('Original price: 3')).toBeVisible();
    expect(within(table).getByLabelText('Current price: 2.4')).toBeVisible();
    expect(screen.queryByText(/Donor reward|43210987|43,210/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy Model name' })).toBeVisible();
  });

  it('shows upcoming token prices separately from what the catalog currently charges', async () => {
    const base = {
      uncached_input: '1000',
      cache_write_input: '2000',
      cache_read_input: '500',
      output: '3000',
    };
    const model = catalogModel('7', 'later', {
      effective_discount: { source: 'fixed', percent: 100, next_change_at: SERVER_NOW + 600 },
      discount: {
        enabled: true,
        percent: 50,
        start_at: SERVER_NOW + 600,
        end_at: SERVER_NOW + 1200,
      },
      pricing: {
        mode: 'per_token',
        user_price_milli: null,
        current_user_price_milli: null,
        discounted_user_price_milli: null,
        user_prices_milli: base,
        current_user_prices_milli: base,
        discounted_user_prices_milli: {
          uncached_input: '500',
          cache_write_input: '1000',
          cache_read_input: '250',
          output: '1500',
        },
        donor_reward_milli: '43210987',
      },
    });
    installJsonFetchFixtures([{ method: 'GET', path: catalogPath(), body: catalogPage([model]) }]);
    const view = await renderWithProviders(<CharityCatalogPanel accountID="7" />, {
      station: 'user',
      role: 'user',
    });
    await view.user.click(await screen.findByRole('button', { name: model.full_name }));
    const detail = within(screen.getByRole('region', { name: model.full_name }));
    expect(detail.getByText(/Upcoming offer/)).toBeVisible();
    const table = within(detail.getByRole('table', { name: 'Charity model prices' }));
    expect(table.getByLabelText('Current price: 0.5')).toBeVisible();
    expect(table.queryByLabelText('Current price: 0.25')).toBeNull();
    expect(screen.queryByText(/Donor reward|43210987|43,210/)).toBeNull();
  });

  it('keeps the search usable when its only result disappears on refresh', async () => {
    let visible = true;
    const first = catalogModel('1', 'only');
    const second = catalogModel('2', 'other');
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const q = new URL(String(input), 'https://fixture.example').searchParams.get('q') ?? '';
        calls.push(q);
        const rows = q ? (visible ? [first] : []) : visible ? [first, second] : [second];
        return new Response(JSON.stringify(catalogPage(rows)), {
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    const view = await renderWithProviders(<CharityCatalogPanel accountID="7" />, {
      station: 'user',
      role: 'user',
    });
    await screen.findByText(second.full_name);
    const box = screen.getByRole('searchbox');
    await view.user.type(box, 'only');
    await view.user.click(within(box.closest('form')!).getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(screen.queryByText(second.full_name)).toBeNull());
    expect(screen.getByText(first.full_name)).toBeVisible();
    visible = false;
    await act(async () => {
      await view.queryClient.invalidateQueries({ queryKey: charityCatalogKeys.all });
    });
    await waitFor(() => expect(screen.queryByText(first.full_name)).toBeNull());
    expect(screen.getByRole('searchbox')).toHaveValue('only');
    expect(calls.at(-1)).toBe('only');
    await view.user.click(screen.getByRole('button', { name: 'Clear all filters' }));
    await screen.findByText(second.full_name);
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(calls.at(-1)).toBe('');
  });
  it('combines each independent filter, resets only the page, and keeps explicit URL state', async () => {
    const initial = catalogModel('1', 'initial');
    const levelFiltered = catalogModel('2', 'level-3', { allowed_levels: [3] });
    const accessFiltered = catalogModel('3', 'denied-level-3', {
      allowed_levels: [3],
      level_allowed: false,
      availability: 'level_denied',
      currently_available: true,
    });
    const unavailable = catalogModel('4', 'unavailable', {
      allowed_levels: [3],
      level_allowed: false,
      availability: 'level_denied',
      currently_available: false,
    });
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: catalogPath(), body: catalogPage([initial]) },
      {
        method: 'GET',
        path: catalogPath('1', 20, '', 'all', 'all', 'all'),
        body: catalogPage([initial]),
      },
      {
        method: 'GET',
        path: catalogPath('1', 20, '', 'true', '3', 'true'),
        body: catalogPage([levelFiltered]),
      },
      {
        method: 'GET',
        path: catalogPath('1', 20, '', 'false', '3', 'true'),
        body: catalogPage([accessFiltered]),
      },
      {
        method: 'GET',
        path: catalogPath('1', 20, '', 'false', '3', 'all'),
        body: catalogPage([unavailable]),
      },
      {
        method: 'GET',
        path: catalogPath('1', 20, '', 'false', 'all', 'all'),
        body: catalogPage([unavailable]),
      },
    ]);
    const rendered = await renderWithProviders(
      <>
        <CharityCatalogPanel accountID="7" />
        <SearchProbe />
      </>,
      { station: 'user', role: 'user' },
    );
    await screen.findByText('[公益]provider/initial');

    await rendered.user.selectOptions(screen.getByLabelText('Allowed for level'), '3');
    expect(await screen.findByText('[公益]provider/level-3')).toBeVisible();
    expect(screen.getByLabelText('Your access')).toHaveValue('true');
    expect(screen.getByLabelText('Currently available')).toHaveValue('true');
    expect(screen.getByLabelText('Current catalog URL')).toHaveTextContent(
      'allowed_for_me=true&allowed_level=3&currently_available=true&model_type=all&page=1',
    );

    await rendered.user.selectOptions(screen.getByLabelText('Your access'), 'false');
    expect(await screen.findByText('[公益]provider/denied-level-3')).toBeVisible();
    expect(screen.getByLabelText('Allowed for level')).toHaveValue('3');
    expect(screen.getByLabelText('Currently available')).toHaveValue('true');
    await rendered.user.click(
      screen.getByRole('button', { name: '[公益]provider/denied-level-3' }),
    );
    expect(screen.getByText(/Resource available now/)).toBeVisible();

    await rendered.user.selectOptions(screen.getByLabelText('Currently available'), 'all');
    expect(await screen.findByText('[公益]provider/unavailable')).toBeVisible();
    expect(screen.getByLabelText('Allowed for level')).toHaveValue('3');
    expect(screen.getByLabelText('Your access')).toHaveValue('false');

    await rendered.user.selectOptions(screen.getByLabelText('Allowed for level'), 'all');
    expect(screen.getByLabelText('Currently available')).toHaveValue('all');
    await rendered.user.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(screen.getByLabelText('Allowed for level')).toHaveValue('all');
    expect(screen.getByLabelText('Your access')).toHaveValue('all');
    expect(screen.getByLabelText('Currently available')).toHaveValue('all');
    expect(screen.getByLabelText('Current catalog URL')).toHaveTextContent(
      'allowed_for_me=all&allowed_level=all&currently_available=all&model_type=all&page=1',
    );
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(catalogPath());
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
      catalogPath('1', 20, '', 'false', 'all', 'all'),
    );
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
      catalogPath('1', 20, '', 'all', 'all', 'all'),
    );
    await screen.findByText('[公益]provider/initial');
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      catalogPath(),
      catalogPath('1', 20, '', 'true', '3', 'true'),
      catalogPath('1', 20, '', 'false', '3', 'true'),
      catalogPath('1', 20, '', 'false', '3', 'all'),
      catalogPath('1', 20, '', 'false', 'all', 'all'),
      catalogPath('1', 20, '', 'all', 'all', 'all'),
    ]);
  });

  it('shows a server page clamp while retaining a requested page for review', async () => {
    const model = catalogModel('1', 'clamped');
    installJsonFetchFixtures([
      {
        method: 'GET',
        path: catalogPath('2'),
        body: catalogPage([model], {
          page: '1',
          page_size: 20,
          total_items: '1',
          total_pages: '1',
        }),
      },
    ]);
    await renderWithProviders(<CharityCatalogPanel accountID="7" />, {
      station: 'user',
      role: 'user',
      route: '/charity?tab=models&page=2',
    });
    expect(await screen.findByText('[公益]provider/clamped')).toBeVisible();
    expect(screen.getByText('That page is no longer available. Showing page 1.')).toBeVisible();
  });

  it('filters model types on the server and resets to the first page', async () => {
    const secondPageModel = catalogModel('21', 'page-two', { model_types: ['chat_completions'] });
    const multiTypeModel = catalogModel('22', 'chat-and-image', {
      model_types: ['chat_completions', 'images_generations'],
    });
    const fetchMock = installJsonFetchFixtures([
      {
        method: 'GET',
        path: catalogPath('2', 20, 'needle'),
        body: catalogPage([secondPageModel], {
          page: '2',
          page_size: 20,
          total_items: '21',
          total_pages: '2',
        }),
      },
      {
        method: 'GET',
        path: catalogPath('1', 20, 'needle', 'true', '', 'true', 'images_generations'),
        body: catalogPage([multiTypeModel]),
      },
    ]);
    const rendered = await renderWithProviders(
      <>
        <CharityCatalogPanel accountID="7" />
        <SearchProbe />
      </>,
      { station: 'user', role: 'user', route: '/charity?tab=models&page=2&q=needle' },
    );
    expect(await screen.findByText('[公益]provider/page-two')).toBeVisible();

    await rendered.user.selectOptions(screen.getByLabelText('Model type'), 'images_generations');

    expect(await screen.findByText('[公益]provider/chat-and-image')).toBeVisible();
    expect(screen.queryByText('[公益]provider/page-two')).toBeNull();
    const params = new URLSearchParams(
      screen.getByLabelText('Current catalog URL').textContent ?? '',
    );
    expect([...params.entries()].sort()).toEqual(
      Object.entries({
        tab: 'models',
        q: 'needle',
        allowed_for_me: 'true',
        allowed_level: 'all',
        currently_available: 'true',
        model_type: 'images_generations',
        page: '1',
      }).sort(),
    );
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      catalogPath('2', 20, 'needle'),
      catalogPath('1', 20, 'needle', 'true', '', 'true', 'images_generations'),
    ]);
  });

  it('keeps repeated searches and invalid options separate until each one is resolved', async () => {
    const fetchMock = installJsonFetchFixtures([
      {
        method: 'GET',
        path: catalogPath('1', 20, 'reef', 'false', '3', 'false', 'embeddings'),
        body: catalogPage([]),
      },
    ]);
    const view = await renderWithProviders(
      <>
        <CharityCatalogPanel accountID="7" />
        <SearchProbe />
        <HistoryProbe />
      </>,
      {
        station: 'user',
        role: 'user',
        route:
          '/charity?tab=models&page=3&q=reef&q=pier&allowed_for_me=true&allowed_for_me=false&currently_available=false&allowed_level=03&model_type=old',
      },
    );
    const search = screen.getByRole('searchbox');
    const value = () =>
      new URLSearchParams(screen.getByLabelText('Current catalog URL').textContent ?? '');
    const submit = within(search.closest('form')!).getByRole('button', { name: 'Search' });
    expect(search).toHaveAccessibleDescription(/more than once/);
    expect(screen.getByLabelText('Your access')).toHaveAccessibleDescription(/more than once/);
    expect(screen.getByLabelText('Allowed for level')).toHaveAccessibleDescription(
      /invalid option/,
    );
    expect(screen.getByLabelText('Model type')).toBeVisible();
    expect(screen.getByLabelText('Currently available')).toHaveValue('false');
    expect(screen.queryByRole('button', { name: 'Remove access filter' })).toBeNull();
    expect(submit).toBeDisabled();
    await view.user.type(search, 'reef');
    await view.user.selectOptions(screen.getByLabelText('Allowed for level'), '3');
    expect(submit).toBeDisabled();
    expect(value().getAll('allowed_for_me')).toEqual(['true', 'false']);
    await view.user.selectOptions(screen.getByLabelText('Your access'), 'false');
    await view.user.selectOptions(screen.getByLabelText('Model type'), 'embeddings');
    expect(search).toHaveValue('reef');
    expect(search).toHaveAccessibleDescription(/Select Search/);
    expect(value().getAll('q')).toEqual(['reef', 'pier']);
    expect(fetchMock).not.toHaveBeenCalled();
    await view.user.click(submit);
    await screen.findByRole('button', { name: 'Clear search term' });
    expect(value().getAll('q')).toEqual(['reef']);
    expect(value().get('page')).toBe('1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await view.user.click(screen.getByRole('button', { name: 'Back to saved catalog' }));
    expect(search).toHaveAccessibleDescription(/more than once/);
    expect(screen.queryByRole('button', { name: 'Remove access filter' })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('can remove only the repeated term or clear an invalid choice even without an active chip', async () => {
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: catalogPath('1', 20, '', 'all', 'all', 'all'), body: catalogPage([]) },
    ]);
    const view = await renderWithProviders(
      <>
        <CharityCatalogPanel accountID="7" />
        <SearchProbe />
      </>,
      {
        station: 'user',
        role: 'user',
        route:
          '/charity?tab=models&q=first&q=second&allowed_level=invalid&allowed_for_me=all&currently_available=all',
      },
    );
    await view.user.click(screen.getByRole('button', { name: 'Clear search term' }));
    const url = new URLSearchParams(screen.getByLabelText('Current catalog URL').textContent ?? '');
    expect(url.has('q')).toBe(false);
    expect(url.get('allowed_level')).toBe('invalid');
    expect(fetchMock).not.toHaveBeenCalled();
    await view.user.click(screen.getByRole('button', { name: 'Clear all filters' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('Allowed for level')).toHaveValue('all');
  });

  it('hides old prices while a different search is being read', async () => {
    const pending: ((response: Response) => void)[] = [];
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve)));
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(<CharityCatalogPanel accountID="7" />, {
      station: 'user',
      role: 'user',
    });
    const response = (id: string, name: string) =>
      new Response(JSON.stringify(catalogPage([catalogModel(id, name)])), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    pending[0](response('1', 'old-price'));
    await screen.findByText('[公益]provider/old-price');
    const search = screen.getByRole('searchbox');
    await view.user.type(search, 'new-price');
    expect(screen.getByText('[公益]provider/old-price')).toBeVisible();
    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('[公益]provider/old-price')).toBeNull();
    pending[1](response('2', 'new-price'));
    expect(await screen.findByText('[公益]provider/new-price')).toBeVisible();
  });

  it('clears a model type filter from the empty catalog recovery action', async () => {
    const model = catalogModel('1', 'chat model', { model_types: ['chat_completions'] });
    const fetchMock = installJsonFetchFixtures([
      {
        method: 'GET',
        path: catalogPath('1', 20, '', 'true', '', 'true', 'images_generations'),
        body: catalogPage([]),
      },
      {
        method: 'GET',
        path: catalogPath('1', 20, '', 'all', 'all', 'all'),
        body: catalogPage([model]),
      },
    ]);
    const rendered = await renderWithProviders(<CharityCatalogPanel accountID="7" />, {
      station: 'user',
      role: 'user',
      route: '/charity?model_type=images_generations',
    });

    expect(
      await screen.findByText('Active catalog filters are hiding models. Clear them to see more.'),
    ).toBeVisible();
    const search = screen.getByRole('searchbox');
    await rendered.user.type(search, 'unsubmitted');
    screen.getByRole('button', { name: 'Show all models' }).focus();
    await rendered.user.keyboard(' ');

    expect(await screen.findByText('[公益]provider/chat model')).toBeVisible();
    expect(search).toHaveFocus();
    expect(search).toHaveValue('unsubmitted');
    expect(screen.getByLabelText('Model type')).toHaveValue('all');
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      catalogPath('1', 20, '', 'true', '', 'true', 'images_generations'),
      catalogPath('1', 20, '', 'all', 'all', 'all'),
    ]);
  });

  it('clears an unmatched search while keeping the availability and access choices', async () => {
    installJsonFetchFixtures([
      { method: 'GET', path: catalogPath('1', 20, 'no-match'), body: catalogPage([]) },
      { method: 'GET', path: catalogPath(), body: catalogPage([catalogModel('1', 'visible')]) },
    ]);
    const view = await renderWithProviders(<CharityCatalogPanel accountID="7" />, {
      station: 'user',
      role: 'user',
      route: '/charity?q=no-match',
    });
    const search = await screen.findByRole('searchbox');
    await view.user.click(await screen.findByRole('button', { name: 'Clear search term' }));
    await screen.findByText('[公益]provider/visible');
    expect(search).not.toHaveFocus();
    expect(search).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Remove access filter' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Remove availability filter' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Clear all filters' })).toBeVisible();
  });

  it('keeps the three filter labels and applied state readable in Chinese', async () => {
    installJsonFetchFixtures([
      { method: 'GET', path: catalogPath(), body: catalogPage([catalogModel('1', '中文')]) },
    ]);
    await renderWithProviders(<CharityCatalogPanel accountID="7" />, {
      station: 'user',
      role: 'user',
      locale: 'zh',
    });
    expect(await screen.findByText('[公益]provider/中文')).toBeVisible();
    expect(screen.getByLabelText('模型类型')).toHaveValue('all');
    expect(screen.getByRole('option', { name: '全部类型' })).toBeInTheDocument();
    expect(screen.getByLabelText('某等级可访问')).toHaveValue('all');
    expect(screen.getByLabelText('本人访问权限')).toHaveValue('true');
    expect(screen.getByLabelText('当前是否可用')).toHaveValue('true');
    expect(screen.getByRole('button', { name: '移除访问权限筛选' })).toBeVisible();
    expect(screen.getByRole('button', { name: '移除当前状态筛选' })).toBeVisible();
  });

  it('restores submitted filters and page through POP navigation and a remount', async () => {
    const savedModel = catalogModel('10', 'saved');
    const alternateModel = catalogModel('11', 'alternate', { currently_available: true });
    const route =
      '/charity?tab=models&page=2&page_size=50&q=saved&allowed_for_me=false&allowed_level=3&currently_available=all';
    const fetchMock = installJsonFetchFixtures([
      {
        method: 'GET',
        path: catalogPath('2', 50, 'saved', 'false', '3', 'all'),
        body: catalogPage([savedModel], {
          page: '2',
          page_size: 50,
          total_items: '51',
          total_pages: '2',
        }),
      },
      {
        method: 'GET',
        path: catalogPath('1', 50, 'alternate', 'false', '3', 'true'),
        body: catalogPage([alternateModel], {
          page: '1',
          page_size: 50,
          total_items: '1',
          total_pages: '1',
        }),
      },
    ]);
    const rendered = await renderWithProviders(
      <>
        <CharityCatalogPanel accountID="7" />
        <SearchProbe />
        <HistoryProbe />
      </>,
      { station: 'user', role: 'user', route },
    );
    expect(await screen.findByText('[公益]provider/saved')).toBeVisible();
    expect(screen.getByLabelText('Allowed for level')).toHaveValue('3');
    expect(screen.getByLabelText('Your access')).toHaveValue('false');
    expect(screen.getByLabelText('Currently available')).toHaveValue('all');
    expect(screen.getByRole('button', { name: 'Previous' })).not.toBeDisabled();

    await rendered.user.click(screen.getByRole('button', { name: 'Open alternate filter view' }));
    expect(await screen.findByText('[公益]provider/alternate')).toBeVisible();
    expect(screen.getByLabelText('Current catalog URL')).toHaveTextContent('q=alternate');

    await rendered.user.click(screen.getByRole('button', { name: 'Back to saved catalog' }));
    expect(await screen.findByText('[公益]provider/saved')).toBeVisible();
    expect(screen.getByLabelText('Allowed for level')).toHaveValue('3');
    expect(screen.getByLabelText('Your access')).toHaveValue('false');
    expect(screen.getByLabelText('Currently available')).toHaveValue('all');
    expect(screen.getByLabelText('Current catalog URL')).toHaveTextContent('page=2');

    rendered.unmount();
    const remounted = await renderWithProviders(
      <>
        <CharityCatalogPanel accountID="7" />
        <SearchProbe />
      </>,
      { station: 'user', role: 'user', route },
    );
    expect(await screen.findByText('[公益]provider/saved')).toBeVisible();
    expect(screen.getByLabelText('Allowed for level')).toHaveValue('3');
    expect(screen.getByLabelText('Your access')).toHaveValue('false');
    expect(screen.getByLabelText('Currently available')).toHaveValue('all');
    expect(screen.getByLabelText('Current catalog URL')).toHaveTextContent('page=2');
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      catalogPath('2', 50, 'saved', 'false', '3', 'all'),
      catalogPath('1', 50, 'alternate', 'false', '3', 'true'),
      catalogPath('2', 50, 'saved', 'false', '3', 'all'),
    ]);
    remounted.unmount();
  });

  it('requests server pages and resets to page one for search, access, and page size', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => catalogModel(String(index + 1)));
    const searchModel = catalogModel('21', 'needle', {
      public_description: 'needle description',
      allowed_levels: [2, 4],
    });
    const deniedModel = catalogModel('22', 'denied', {
      public_description: 'denied description',
      level_allowed: false,
      availability: 'level_denied',
    });
    const fetchMock = installJsonFetchFixtures([
      {
        method: 'GET',
        path: catalogPath(),
        body: catalogPage(firstPage, {
          page: '1',
          page_size: 20,
          total_items: '21',
          total_pages: '2',
        }),
      },
      {
        method: 'GET',
        path: catalogPath('2'),
        body: catalogPage([catalogModel('21', 'page-two')], {
          page: '2',
          page_size: 20,
          total_items: '21',
          total_pages: '2',
        }),
      },
      {
        method: 'GET',
        path: catalogPath('1', 50, 'needle'),
        body: catalogPage([searchModel], {
          page: '1',
          page_size: 50,
          total_items: '1',
          total_pages: '1',
        }),
      },
      {
        method: 'GET',
        path: catalogPath('1', 50, 'needle', 'false'),
        body: catalogPage([deniedModel], {
          page: '1',
          page_size: 50,
          total_items: '1',
          total_pages: '1',
        }),
      },
      {
        method: 'GET',
        path: catalogPath('1', 50),
        body: catalogPage([...firstPage, catalogModel('21', 'page-two')], {
          page: '1',
          page_size: 50,
          total_items: '21',
          total_pages: '1',
        }),
      },
    ]);
    const rendered = await renderWithProviders(<CharityCatalogPanel accountID="7" />, {
      station: 'user',
      role: 'user',
    });
    await screen.findByText('[公益]provider/model-1');

    await rendered.user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('[公益]provider/page-two')).toBeVisible();

    await rendered.user.selectOptions(screen.getByLabelText('Items per page'), '50');
    expect(window.localStorage.getItem('nonbiri:user:charity-catalog-page-size:v1')).toBe('50');
    await screen.findByText('[公益]provider/model-1');
    const requestCountBeforeSearch = fetchMock.mock.calls.length;
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'needle' } });
    expect(fetchMock).toHaveBeenCalledTimes(requestCountBeforeSearch);
    fireEvent.submit(search.closest('form')!);
    expect(await screen.findByText('[公益]provider/needle')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Your access'), { target: { value: 'false' } });
    expect(await screen.findByText('[公益]provider/denied')).toBeVisible();
    await rendered.user.click(screen.getByRole('button', { name: '[公益]provider/denied' }));
    expect(
      within(screen.getByRole('region', { name: '[公益]provider/denied' })).getByText(
        /Not allowed for my current level/,
      ),
    ).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Items per page' })).toBeNull();
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(catalogPath('2'));
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
      catalogPath('1', 50, 'needle'),
    );
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
      catalogPath('1', 50, 'needle', 'false'),
    );
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(catalogPath('1', 50));
  });

  it('keeps the current account query key and supports a failed read retry', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({}), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(catalogPage([catalogModel('7', 'retried')])), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<CharityCatalogPanel accountID="account-7" />, {
      station: 'user',
      role: 'user',
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The service is temporarily unavailable.',
    );
    expect(
      rendered.queryClient
        .getQueryCache()
        .getAll()
        .some((query) => query.queryKey.includes('account-7')),
    ).toBe(true);
    await rendered.user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('[公益]provider/retried')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not render a previous page when the next account-scoped read is forbidden', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (input: string) => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify(catalogPage([catalogModel('1', 'old')])), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      expect(input).toContain('q=private');
      return new Response(JSON.stringify({}), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<CharityCatalogPanel accountID="7" />, {
      station: 'user',
      role: 'user',
    });
    expect(await screen.findByText('[公益]provider/old')).toBeVisible();
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'private' } });
    fireEvent.submit(search.closest('form')!);
    await waitFor(() => expect(screen.queryByText('[公益]provider/old')).toBeNull());
    expect(rendered.queryClient.getQueryData(['user', 'session'])).toBeUndefined();
  });

  it('drops a late catalog response after the account scope changes', async () => {
    const resolvers: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<CharityCatalogPanel accountID="old-account" />, {
      station: 'user',
      role: 'user',
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    rendered.rerender(<CharityCatalogPanel accountID="new-account" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    resolvers[1]?.(
      new Response(JSON.stringify(catalogPage([catalogModel('8', 'new-account')])), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(await screen.findByText('[公益]provider/new-account')).toBeVisible();

    resolvers[0]?.(
      new Response(JSON.stringify(catalogPage([catalogModel('9', 'old-account')])), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await waitFor(() => expect(screen.queryByText('[公益]provider/old-account')).toBeNull());
    rendered.unmount();
  });
});
