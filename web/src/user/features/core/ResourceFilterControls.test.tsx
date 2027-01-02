import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { clearResourceNavigation } from '@shared/operations/resourceNavigation';
import { ResourceFilterBar } from './ResourceFilterControls';
import { useResourceFilters } from './useResourceFilters';

function Harness({ account }: { account: string }) {
  const filter = useResourceFilters('models', account);
  const pager = useUrlPagePager({
    station: 'user',
    listType: 'models',
    scopeKey: account,
    resetKey: filter.identity,
  });
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <ResourceFilterBar control={filter} />
      <output data-testid="blocked">{String(filter.blocked)}</output>
      <output data-testid="filters">{filter.identity}</output>
      <output data-testid="page">{pager.page}</output>
      <output data-testid="url">{location.search}</output>
      <button onClick={() => pager.setPage('2')}>Second page</button>
      <button onClick={() => navigate(-1)}>Back</button>
    </>
  );
}

describe('resource search navigation', () => {
  it('retains a draft typed while the previous resource filters are being submitted', async () => {
    await renderWithProviders(<Harness account="first" />, {
      station: 'user',
      route: '/models?page=2&page_size=10&q=original',
    });
    const field = screen.getByRole('searchbox');
    const form = screen.getByRole('form', { name: 'Resource filters' });
    fireEvent.change(field, { target: { value: 'requested' } });
    act(() => {
      fireEvent.submit(form);
      fireEvent.change(field, { target: { value: 'later' } });
    });
    await waitFor(() => expect(screen.getByTestId('filters')).toHaveTextContent('q=requested'));
    expect(screen.getByRole('searchbox')).toHaveValue('later');
    expect(screen.getByTestId('page')).toHaveTextContent('1');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'from reset' } });
    });
    await waitFor(() => expect(screen.getByTestId('filters')).toBeEmptyDOMElement());
    expect(screen.getByRole('searchbox')).toHaveValue('from reset');
  });

  it('keeps a submitted search when a select changes before the route renders', async () => {
    await renderWithProviders(<Harness account="first" />, {
      station: 'user',
      route: '/models?page=2&page_size=10',
    });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Needle' } });
    act(() => {
      fireEvent.submit(screen.getByRole('form', { name: 'Resource filters' }));
      fireEvent.change(screen.getByRole('combobox', { name: 'Sources' }), {
        target: { value: 'available' },
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId('filters')).toHaveTextContent(
        'q=Needle&connection_state=available',
      ),
    );
    expect(screen.getByTestId('page')).toHaveTextContent('1');
  });

  it('combines committed filters, resets pages, restores POP, and drops old-account filters', async () => {
    const view = await renderWithProviders(<Harness account="first" />, {
      station: 'user',
      route: '/models?page=3&page_size=10&q=Needle&provider=Vendor',
    });
    expect(screen.getByTestId('page')).toHaveTextContent('3');
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Sources' }), 'available');
    expect(screen.getByTestId('filters')).toHaveTextContent(
      'q=Needle&provider=Vendor&connection_state=available',
    );
    expect(screen.getByTestId('page')).toHaveTextContent('1');
    await view.user.click(screen.getByRole('button', { name: 'Second page' }));
    expect(screen.getByTestId('page')).toHaveTextContent('2');
    await view.user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByTestId('filters')).toBeEmptyDOMElement();
    await view.user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('filters')).toHaveTextContent('q=Needle');
    expect(screen.getByTestId('page')).toHaveTextContent('2');
    view.rerender(<Harness account="second" />);
    expect(screen.getByTestId('filters')).toBeEmptyDOMElement();
    await waitFor(() => expect(screen.getByTestId('url')).not.toHaveTextContent('Needle'));
    expect(screen.getByTestId('page')).toHaveTextContent('1');
    await view.user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('filters')).toBeEmptyDOMElement();
  });

  it('clears the same account after logout and rejects overlong or control-character searches', async () => {
    const view = await renderWithProviders(<Harness account="same" />, {
      station: 'user',
      route: '/models?page=2&q=PrivateFilter',
    });
    await waitFor(() => expect(screen.getByTestId('filters')).toHaveTextContent('PrivateFilter'));
    act(() => clearResourceNavigation(view.queryClient));
    view.rerender(<Harness account="same" />);
    expect(screen.getByTestId('filters')).toBeEmptyDOMElement();
    const input = screen.getByRole('searchbox', {
      name: 'Search call names or upstream model IDs',
    });
    fireEvent.change(input, { target: { value: 'a'.repeat(513) } });
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Use at most 512 characters');
    expect(input).toHaveAccessibleDescription(/512 characters/);
    expect(screen.getByTestId('filters')).toBeEmptyDOMElement();

    const provider = screen.getByRole('textbox', {
      name: view.i18n.t('user.core.models.provider'),
    });
    fireEvent.change(input, { target: { value: 'Needle' } });
    fireEvent.change(provider, { target: { value: '[公益]invalid' } });
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(provider).toHaveAccessibleDescription(/prefix cannot start/);
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('filters')).toBeEmptyDOMElement();
    fireEvent.change(provider, { target: { value: 'Vendor' } });
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(screen.getByTestId('filters')).toHaveTextContent('q=Needle&provider=Vendor'),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

it('keeps invalid fields visible and never drops an unrelated filter while correcting the link', async () => {
  const view = await renderWithProviders(<Harness account="first" />, {
    station: 'user',
    route:
      '/models?provider=A&provider=B&route_strategy=ordered&connection_state=unknown&q=old&page=3',
  });
  const state = screen.getByRole('combobox', { name: 'Sources' });
  const provider = screen.getByRole('textbox', { name: 'Prefix' });
  expect(screen.getByTestId('blocked')).toHaveTextContent('true');
  expect(provider).toHaveValue('');
  expect(provider).toHaveAccessibleDescription(/more than once/);
  expect(state).toHaveAccessibleDescription(/invalid option/);
  expect(screen.getByTestId('url')).toHaveTextContent('provider=A&provider=B');
  const search = screen.getByRole('searchbox');
  expect(search).toHaveValue('old');
  fireEvent.change(search, { target: { value: 'pending' } });
  fireEvent.change(provider, { target: { value: 'exact' } });
  expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
  await view.user.selectOptions(state, 'available');
  expect(search).toHaveValue('pending');
  expect(provider).toHaveValue('exact');
  expect(screen.getByTestId('blocked')).toHaveTextContent('true');
  expect(screen.getByTestId('url')).toHaveTextContent('provider=A&provider=B');
  expect(screen.getByTestId('url')).toHaveTextContent('q=old');
  await view.user.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(screen.getByTestId('blocked')).toHaveTextContent('false'));
  expect(screen.getByTestId('filters')).toHaveTextContent(
    'q=pending&provider=exact&route_strategy=ordered&connection_state=available',
  );
  expect(screen.getByTestId('page')).toHaveTextContent('1');
  await view.user.click(screen.getByRole('button', { name: 'Back' }));
  await waitFor(() => expect(screen.getByTestId('blocked')).toHaveTextContent('true'));
  expect(screen.getByRole('textbox', { name: 'Prefix' })).toHaveAccessibleDescription(
    /more than once/,
  );
  await view.user.click(screen.getByRole('button', { name: 'Reset' }));
  expect(screen.getByTestId('blocked')).toHaveTextContent('false');
  expect(screen.getByTestId('filters')).toBeEmptyDOMElement();
});

it('shows search text literally even when it matches a translated option', async () => {
  const view = await renderWithProviders(<Harness account="first" />, {
    station: 'user',
    route: '/models?q=ordered&provider=available',
  });
  expect(screen.getByText('Search: ordered')).toBeVisible();
  expect(screen.getByText('Prefix: available')).toBeVisible();
  const query = screen.getByRole('searchbox');
  fireEvent.change(query, { target: { value: 'x\ty' } });
  expect(query).toHaveAccessibleDescription(/contains a tab/);
  expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
  fireEvent.change(query, { target: { value: '  ' + '🐋'.repeat(512) + '  ' } });
  await view.user.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() =>
    expect(new URLSearchParams(screen.getByTestId('url').textContent!).get('q')).toBe(
      '🐋'.repeat(512),
    ),
  );
  expect(screen.getByRole('searchbox')).toHaveValue('🐋'.repeat(512));
});
