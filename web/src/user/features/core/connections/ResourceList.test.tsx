import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import copy from '@shared/i18n/common/en.json';
import { useLocation, useNavigate } from 'react-router';
import { renderWithProviders } from '../../../../../test/unit/support';
import type { PageWindow } from '../pageTypes';
import { ConnectionResourceList } from './ResourceList';

const loadPage = async ({ page, pageSize }: PageWindow, name: string) => ({
  data: [{ name: name || 'Everything' }],
  next_cursor: null,
  pagination: { page, page_size: pageSize, total_items: '26', total_pages: '2' },
});
function Harness({ load, scope = '2' }: { load: typeof loadPage; scope?: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <ConnectionResourceList
        embedded
        accountId="1"
        scope={scope}
        listType="manual-entries"
        title="Entries"
        searchLabel="Service or address"
        load={load}
        rowKey={(item) => item.name}
        columns={[
          {
            key: 'source',
            cell: 'action',
            header: 'Source',
            render: (item) => <button type="button">Use {item.name}</button>,
          },
        ]}
      />
      <output data-testid="url">{location.search}</output>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
    </>
  );
}
describe('connection list filters', () => {
  it('forgets an unapplied search when the same picker moves to another service', async () => {
    const load = vi.fn(loadPage);
    const view = await renderWithProviders(<Harness load={load} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?manual-entries_q=common',
    });
    await screen.findByRole('button', { name: 'Use common' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'only-service-2' } });
    expect(screen.queryByRole('button', { name: 'Use common' })).toBeNull();
    view.rerender(<Harness load={load} scope="3" />);
    expect(screen.getByRole('searchbox')).toHaveValue('common');
    expect(await screen.findByRole('button', { name: 'Use common' })).toBeVisible();
    expect(load.mock.calls.map((call) => call[1])).toEqual(['common', 'common']);
  });

  it('keeps newer input out of the results and restores the committed query on Back', async () => {
    const load = vi.fn(loadPage);
    await renderWithProviders(<Harness load={load} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?manual-entries_q=old&manual-entries_page=2',
    });
    await screen.findByRole('button', { name: 'Use old' });
    const field = screen.getByRole('searchbox');
    const search = screen.getByRole('button', { name: 'Search' });
    fireEvent.change(field, { target: { value: '  next  ' } });
    act(() => {
      fireEvent.click(search);
      fireEvent.change(field, { target: { value: 'later' } });
    });
    await waitFor(() =>
      expect(screen.getByTestId('url')).toHaveTextContent('manual-entries_q=next'),
    );
    expect(screen.getByTestId('url')).toHaveTextContent('manual-entries_page=1');
    expect(screen.getByRole('searchbox')).toHaveValue('later');
    expect(screen.queryByRole('button', { name: 'Use next' })).toBeNull();
    expect(load.mock.calls.map((call) => call[1])).toEqual(['old', 'next']);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('button', { name: 'Use later' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('button', { name: 'Use next' })).toBeVisible();
    expect(screen.getByRole('searchbox')).toHaveValue('next');
  });

  it('requires a single explicit query before fetching a repeated link, even after Back', async () => {
    const load = vi.fn(loadPage);
    const view = await renderWithProviders(<Harness load={load} />, {
      station: 'user',
      role: 'user',
      route:
        '/endpoints?manual-entries_q=first&manual-entries_q=second&manual-entries_page=2&pane=keep',
    });
    const field = screen.getByRole('searchbox', { name: 'Service or address' });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveValue('');
    expect(field).toHaveAccessibleDescription(/more than once/);
    const submit = screen.getByRole('button', { name: 'Search' });
    expect(submit).toBeDisabled();
    expect(load).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'first' } });
    await view.user.click(submit);
    expect(await screen.findByRole('button', { name: 'Use first' })).toBeVisible();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]![0].page).toBe('1');
    expect(screen.getByTestId('url')).toHaveTextContent('pane=keep');
    await view.user.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Use first' })).toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(await screen.findByRole('button', { name: 'Use Everything' })).toBeVisible();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('blocks old choices while editing and checks Unicode before changing the URL', async () => {
    const load = vi.fn(loadPage);
    const view = await renderWithProviders(<Harness load={load} />, {
      station: 'user',
      role: 'user',
      route: '/endpoints?manual-entries_q=old',
    });
    expect(await screen.findByRole('button', { name: 'Use old' })).toBeVisible();
    const field = screen.getByRole('searchbox');
    const name = '🐋'.repeat(128);
    for (const pasted of [name + 'a', 'col\ttwo']) {
      fireEvent.change(field, { target: { value: pasted } });
      expect(field).toHaveValue(pasted);
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(load).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('url')).toHaveTextContent('manual-entries_q=old');
      expect(screen.queryByRole('button', { name: 'Use old' })).toBeNull();
    }
    fireEvent.change(field, { target: { value: '  ' + name + ' ' } });
    expect(screen.queryByRole('button', { name: 'Use old' })).toBeNull();
    expect(screen.getByText(copy.common.searchNotApplied)).toBeVisible();
    expect(field).toHaveAccessibleDescription(copy.common.searchNotApplied);
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(load.mock.calls[1]![1]).toBe(name);
    expect(screen.queryByText(copy.common.searchNotApplied)).toBeNull();
  });
});
