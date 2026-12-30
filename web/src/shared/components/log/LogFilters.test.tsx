import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { createRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installJsonFetchFixtures, renderWithProviders } from '../../../../test/unit/support';
import { LogFilters, type LogFilterActions, type LogFilterField } from './LogFilters';
import type { LogUrlState } from './useLogUrlState';

const nativeOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
const fields: readonly LogFilterField[] = [
  { name: 'model', label: 'Model', ariaLabel: 'Model' },
  { name: 'status', label: 'Status', ariaLabel: 'Status', inputMode: 'numeric' },
  {
    name: 'category',
    label: 'Category',
    ariaLabel: 'Category',
    options: [
      { value: '', label: 'All' },
      { value: 'network', label: 'Network' },
    ],
  },
];
beforeEach(() => {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...nativeOptions.call(this), timeZone: 'UTC' };
  });
  fireEvent.focus(window);
  installJsonFetchFixtures([
    {
      method: 'GET',
      path: '/api/time-zones',
      body: { version: 'go1.26.6-zoneinfo', zones: ['UTC'] },
    },
  ]);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('shared log filters', () => {
  it('keeps epoch zero and original seconds when applying a seeded range', async () => {
    const onApply = vi.fn();
    const view = await renderWithProviders(
      <LogFilters
        station="user"
        fields={fields}
        state={{ filters: { model: 'seeded' }, fromUnix: 0, toUnix: 75 }}
        onApply={onApply}
      />,
      { station: 'user' },
    );
    expect(screen.getByLabelText('Filter by start time')).toHaveValue('1970-01-01T00:00');
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    expect(onApply).toHaveBeenCalledWith({ filters: { model: 'seeded' }, fromUnix: 0, toUnix: 75 });
    fireEvent.change(screen.getByLabelText('Filter by start time'), { target: { value: '' } });
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    expect(onApply).toHaveBeenLastCalledWith({
      filters: { model: 'seeded' },
      fromUnix: undefined,
      toUnix: 75,
    });
  });

  it('keeps applied bounds in UTC when the browser zone is missing from the registry', async () => {
    vi.mocked(Intl.DateTimeFormat.prototype.resolvedOptions).mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return { ...nativeOptions.call(this), timeZone: 'Asia/Kathmandu' };
    });
    fireEvent.focus(window);
    const onApply = vi.fn();
    const start = Date.parse('2027-01-15T08:00:35Z') / 1000;
    const view = await renderWithProviders(
      <LogFilters
        station="user"
        fields={fields}
        state={{ filters: {}, fromUnix: start, toUnix: start + 18 }}
        onApply={onApply}
      />,
      { station: 'user' },
    );
    const from = screen.getByLabelText('Filter by start time');
    const confirm = await screen.findAllByRole('button', { name: 'Use UTC' });
    await waitFor(() => expect(from).toHaveDisplayValue(/^2027-01-15T08:00:35(?:\.000)?$/));
    expect(screen.getByText(/From: .*08:00:35/)).toBeVisible();
    expect(screen.getByText(/To: .*08:00:53/)).toBeVisible();
    expect(screen.queryByText(/browser time zone changed/i)).not.toBeInTheDocument();
    await view.user.click(confirm[0]);
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    expect(onApply).toHaveBeenCalledWith({ filters: {}, fromUnix: start, toUnix: start + 18 });
    expect(view.container.querySelector('.time-context-notice')).toHaveTextContent(
      'Filter times use UTC. Records use Asia/Kathmandu.',
    );
    fireEvent.change(from, { target: { value: '' } });
    expect(screen.getByText(/From: .*08:00:35/)).toBeVisible();
  });

  it('distinguishes linked bounds in the same minute and restores minute-only entry', async () => {
    const onApply = vi.fn();
    const start = Date.parse('2026-09-08T12:34:35Z') / 1000;
    const render = (fromUnix: number, toUnix: number) => (
      <LogFilters
        station="user"
        fields={fields}
        state={{ filters: {}, fromUnix, toUnix }}
        onApply={onApply}
      />
    );
    const view = await renderWithProviders(render(start, start + 18), { station: 'user' });
    const from = screen.getByLabelText('Filter by start time');
    const to = screen.getByLabelText('Filter by end time');
    expect(screen.getByText(/From: .*12:34:35/)).toBeVisible();
    expect(screen.getByText(/To: .*12:34:53/)).toBeVisible();
    expect(from).toHaveAttribute('step', '1');
    expect(from).toHaveDisplayValue(/^2026-09-08T12:34:35(?:\.000)?$/);
    expect(to).toHaveDisplayValue(/^2026-09-08T12:34:53(?:\.000)?$/);
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    expect(onApply).toHaveBeenCalledWith({ filters: {}, fromUnix: start, toUnix: start + 18 });

    view.rerender(render(start - 35, start + 25));
    expect(screen.queryByText(/12:34:35/)).toBeNull();
    expect(from).toHaveAttribute('step', '60');
    expect(from).toHaveValue('2026-09-08T12:34');
    expect(to).toHaveValue('2026-09-08T12:35');
  });

  it('preserves a reversed time draft and keeps the current search', async () => {
    const onApply = vi.fn();
    const view = await renderWithProviders(
      <LogFilters
        station="user"
        fields={fields}
        state={{ filters: {}, fromUnix: 75, toUnix: 0 }}
        onApply={onApply}
      />,
      { station: 'user' },
    );
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    expect(onApply).not.toHaveBeenCalled();
    const end = screen.getByLabelText('Filter by end time');
    expect(end).toHaveAccessibleDescription('Choose an end time later than the start time.');
    expect(end).toHaveFocus();
    expect(end).toBeVisible();
    expect(screen.getByLabelText('Filter by start time')).toHaveDisplayValue(
      /^1970-01-01T00:01:15(?:\.000)?$/,
    );
  });

  it('does not disable search for an unresolved time or send an invalid status', async () => {
    const onApply = vi.fn();
    const view = await renderWithProviders(
      <LogFilters station="user" fields={fields} state={{ filters: {} }} onApply={onApply} />,
      { station: 'user' },
    );
    await view.user.click(screen.getByText('More filters', { exact: true }));
    fireEvent.change(screen.getByLabelText('Filter by start time'), {
      target: { value: '2026-09-08T12:34' },
    });
    const status = screen.getByLabelText('Status');
    await view.user.click(status);
    await view.user.paste('2000');
    expect(status).toHaveValue('2000');
    await view.user.click(screen.getByText('More filters', { exact: true }));
    expect(status).not.toBeVisible();
    const search = screen.getByRole('button', { name: 'Search' });
    expect(search).toBeEnabled();
    await view.user.click(search);
    expect(onApply).not.toHaveBeenCalled();
    expect(status).toBeVisible();
    expect(status).toHaveFocus();
    expect(status).toHaveAttribute('aria-invalid', 'true');
    expect(status).toHaveAccessibleDescription(
      'Enter a three-digit HTTP status code from 100 to 599.',
    );
  });

  it('applies selects immediately without submitting or discarding unfinished text', async () => {
    const onApply = vi.fn();
    function Harness() {
      const [state, setState] = useState<Pick<LogUrlState, 'filters' | 'fromUnix' | 'toUnix'>>({
        filters: {},
      });
      return (
        <LogFilters
          station="user"
          fields={fields}
          state={state}
          onApply={(value) => {
            onApply(value);
            setState(value);
          }}
        />
      );
    }
    const view = await renderWithProviders(<Harness />, { station: 'user' });
    await view.user.type(screen.getByLabelText('Model'), 'draft');
    expect(onApply).not.toHaveBeenCalled();
    await view.user.click(screen.getByText('More filters', { exact: true }));
    await view.user.selectOptions(screen.getByLabelText('Category'), 'network');
    expect(onApply).toHaveBeenLastCalledWith({ filters: { category: 'network' } });
    expect(screen.getByLabelText('Model')).toHaveValue('draft');
    const applied = screen.getByRole('group', { name: 'Applied filters' });
    expect(applied).toHaveTextContent('Category: Network');
    expect(applied).not.toHaveTextContent('draft');
    expect(screen.getByText('Select Search to apply changes to Model.')).toBeVisible();
    await view.user.type(screen.getByLabelText('Model'), '{Enter}');
    expect(onApply).toHaveBeenLastCalledWith({
      filters: { category: 'network', model: 'draft' },
      fromUnix: undefined,
      toUnix: undefined,
    });
    expect(screen.queryByText('Select Search to apply changes to Model.')).toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByLabelText('Model')).toHaveValue('');
    expect(onApply).toHaveBeenLastCalledWith({
      filters: {},
      fromUnix: undefined,
      toUnix: undefined,
    });
  });

  it('composes edits made before navigation renders without submitting text drafts', async () => {
    const onApply = vi.fn();
    const actions = createRef<LogFilterActions>();
    const state = { filters: { model: 'applied' }, fromUnix: 45, toUnix: 75 };
    const choices: readonly LogFilterField[] = [
      ...fields,
      {
        name: 'operation',
        label: 'Service',
        ariaLabel: 'Service',
        options: [
          { value: '', label: 'All' },
          { value: 'chat_completions', label: 'Chat' },
        ],
      },
      {
        name: 'outcome',
        label: 'Result',
        ariaLabel: 'Result',
        options: [
          { value: '', label: 'All' },
          { value: 'failed', label: 'Failed' },
        ],
      },
    ];
    const render = (next: Pick<LogUrlState, 'filters' | 'range' | 'fromUnix' | 'toUnix'>) => (
      <LogFilters ref={actions} station="user" fields={choices} state={next} onApply={onApply} />
    );
    const view = await renderWithProviders(render(state), { station: 'user' });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Last hour' }));
    fireEvent.change(screen.getByLabelText('Service'), { target: { value: 'chat_completions' } });
    fireEvent.change(screen.getByLabelText('Result'), { target: { value: 'failed' } });
    const combined = {
      filters: { model: 'applied', operation: 'chat_completions', outcome: 'failed' },
      range: '1h' as const,
      fromUnix: undefined,
      toUnix: undefined,
    };
    expect(onApply).toHaveBeenLastCalledWith(combined);
    view.rerender(render(combined));
    expect(screen.getByLabelText('Model')).toHaveValue('draft');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Last hour filter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Service filter' }));
    act(() => actions.current!.fromDetail('status', '503'));
    expect(onApply).toHaveBeenLastCalledWith({
      filters: { model: 'applied', outcome: 'failed', status: '503' },
      range: undefined,
      fromUnix: undefined,
      toUnix: undefined,
    });

    // History changes invalidate the pending shortcut, even for a private field.
    view.rerender(render({ filters: { model: 'other' } }));
    fireEvent.change(screen.getByLabelText('Result'), { target: { value: 'failed' } });
    expect(onApply).toHaveBeenLastCalledWith({ filters: { model: 'other', outcome: 'failed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.change(screen.getByLabelText('Service'), { target: { value: 'chat_completions' } });
    expect(onApply).toHaveBeenLastCalledWith({
      filters: { operation: 'chat_completions' },
      fromUnix: undefined,
      toUnix: undefined,
      range: undefined,
    });
  });

  it('shows linked, unknown and rejected choices without losing the native form value', async () => {
    const render = (state: LogUrlState['filters'], rejected?: Record<string, string>) => (
      <LogFilters
        station="user"
        fields={fields}
        state={{ filters: state, rejected }}
        onApply={vi.fn()}
      />
    );
    const view = await renderWithProviders(render({ category: 'future_reason' }), {
      station: 'user',
    });
    const select = screen.getByLabelText('Category') as HTMLSelectElement;
    function check(value: string) {
      expect(select).toHaveValue(value);
      expect(select.nextElementSibling).toHaveAttribute('aria-hidden', 'true');
      expect(select.nextElementSibling).toHaveTextContent(select.selectedOptions[0]!.text);
    }
    check('future_reason');
    expect(new FormData(select.form!).get('category')).toBe('future_reason');
    view.rerender(render({}, { category: 'bad value' }));
    check('__invalid');
    expect(select.selectedOptions[0]!.disabled).toBe(true);
    expect(select).toHaveAttribute('aria-invalid', 'true');
    view.rerender(render({ category: 'network' }));
    check('network');
    expect(new FormData(select.form!).get('category')).toBe('network');
  });

  it('retains only the unresolved link errors across pending corrections', async () => {
    const onApply = vi.fn();
    const state = { filters: {}, rejected: { category: 'unknown', status: '40', range: 'wrong' } };
    await renderWithProviders(
      <LogFilters station="user" fields={fields} state={state} onApply={onApply} />,
      { station: 'user' },
    );
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'network' } });
    fireEvent.click(screen.getByRole('button', { name: 'Last hour' }));
    expect(onApply).toHaveBeenLastCalledWith(
      expect.objectContaining({ filters: { category: 'network' }, range: '1h' }),
      ['status'],
    );
    expect(state.rejected).toEqual({ category: 'unknown', status: '40', range: 'wrong' });
  });

  it('rebuilds drafts when navigation changes the applied URL', async () => {
    const onApply = vi.fn();
    const view = await renderWithProviders(
      <LogFilters station="user" fields={fields} state={{ filters: {} }} onApply={onApply} />,
      { station: 'user' },
    );
    const from = screen.getByLabelText('Filter by start time');
    const epoch = Date.parse('2026-09-08T12:00:45Z') / 1000;
    view.rerender(
      <LogFilters
        station="user"
        fields={fields}
        state={{ filters: { model: 'seeded' }, fromUnix: epoch, toUnix: epoch + 60 }}
        onApply={onApply}
      />,
    );
    await waitFor(() => expect(from).toHaveDisplayValue(/^2026-09-08T12:00:45(?:\.000)?$/));
    expect(screen.getByLabelText('Model')).toHaveValue('seeded');
  });

  it('keeps quick ranges exact and leaves an unfinished text search alone', async () => {
    const now = 1800000000;
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);
    const onApply = vi.fn();
    function Harness() {
      const [state, setState] = useState<Pick<LogUrlState, 'filters' | 'fromUnix' | 'toUnix'>>({
        filters: { model: 'applied' },
      });
      return (
        <LogFilters
          station="user"
          fields={fields}
          state={state}
          onApply={(value) => {
            onApply(value);
            setState(value);
          }}
        />
      );
    }
    const view = await renderWithProviders(<Harness />, { station: 'user' });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'draft' } });
    await view.user.click(screen.getByRole('button', { name: 'Last hour' }));
    expect(onApply).toHaveBeenCalledWith({
      filters: { model: 'applied' },
      range: '1h',
      fromUnix: undefined,
      toUnix: undefined,
    });
    expect(screen.getByRole('button', { name: 'Last hour' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByLabelText('Model')).toHaveValue('draft');
    expect(screen.getByText('Select Search to apply changes to Model.')).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Remove Last hour filter' }));
    expect(onApply).toHaveBeenLastCalledWith({
      filters: { model: 'applied' },
      range: undefined,
      fromUnix: undefined,
      toUnix: undefined,
    });
    expect(screen.getByLabelText('Model')).toHaveValue('draft');
  });

  it('keeps a pasted request ID editable and opens its record on Enter', async () => {
    const open = vi.fn();
    const apply = vi.fn();
    const view = await renderWithProviders(
      <LogFilters
        station="user"
        fields={fields}
        state={{ filters: {} }}
        onApply={apply}
        onOpenRequest={open}
      />,
      { station: 'user' },
    );
    const id = screen.getByRole('textbox', { name: 'Request ID' });
    await view.user.click(id);
    await view.user.paste('req_partial');
    await view.user.click(screen.getByRole('button', { name: 'Open request' }));
    expect(id).toHaveFocus();
    expect(id).toHaveAccessibleDescription('Paste the complete request ID, starting with req_.');
    const requestID = `req_${'A'.repeat(21)}Q`;
    await view.user.clear(id);
    await view.user.paste(`  ${requestID}  `);
    expect(open).not.toHaveBeenCalled();
    await view.user.keyboard('{Enter}');
    expect(open).toHaveBeenCalledExactlyOnceWith(requestID);
    expect(apply).not.toHaveBeenCalled();
    await view.user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByRole('textbox', { name: 'Request ID' })).toHaveValue('');
  });
});
