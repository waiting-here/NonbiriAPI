import { createRef, useState } from 'react';
import { NumberEntry } from './NumberEntry';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Affix,
  DataTable,
  Field,
  FilterBar,
  Fold,
  MoreMenu,
  Note,
  OptionCards,
  Panel,
  PanelBody,
  PanelFoot,
  PanelHead,
  SaveBar,
  Segmented,
  Tabs,
  Toggle,
  WrappingSelect,
} from './index';

afterEach(() => sessionStorage.clear());

describe('shared UI patterns', () => {
  it('keeps a single native selection when the displayed choice wraps or becomes unavailable', async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    const source = (value: string, disabled = false) => (
      <form aria-label="Settings">
        <Field label="Source" help="Save after choosing a source">
          {(props) => (
            <WrappingSelect
              {...props}
              name="source"
              value={value}
              disabled={disabled}
              onChange={(event) => changed(event.target.value)}
              options={[
                { value: '', label: 'Use default' },
                {
                  label: 'Pool',
                  options: [
                    { value: '7', label: 'Pool <7>', disabled: true },
                    { value: '8', label: 'Pool <8>' },
                  ],
                },
              ]}
            />
          )}
        </Field>
      </form>
    );
    const view = render(source('7'));
    const select = screen.getByRole('combobox', { name: 'Source' });
    const mirror = select.nextElementSibling!;
    expect(select).toHaveAccessibleDescription('Save after choosing a source');
    expect(mirror).toHaveAttribute('aria-hidden', 'true');
    expect(mirror.textContent).toBe('Pool <7>');
    expect(screen.getByRole('option', { selected: true })).toBeDisabled();
    await user.selectOptions(select, '8');
    expect(changed).toHaveBeenCalledExactlyOnceWith('8');
    view.rerender(source('8'));
    const data = () => new FormData(select.closest('form')!).getAll('source');
    expect(data()).toEqual(['8']);
    expect(mirror.textContent).toBe('Pool <8>');
    view.rerender(source('', true));
    expect(select).toBeDisabled();
    expect(mirror.textContent).toBe('Use default');
    expect(data()).toEqual([]);
  });
  it('keeps a focused radio draft locked for visible-label and arrow-key attempts', async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    const options = [
      { value: 'add', label: 'Add' },
      { value: 'clear', label: 'Clear' },
    ];
    const view = render(
      <Segmented label="Rule action" value="add" options={options} onChange={changed} />,
    );
    await user.click(screen.getByRole('radio', { name: 'Clear' }).closest('label')!);
    expect(changed).toHaveBeenLastCalledWith('clear');
    changed.mockClear();
    view.rerender(
      <Segmented disabled label="Rule action" value="clear" options={options} onChange={changed} />,
    );
    await user.keyboard('{ArrowLeft}{ArrowRight}');
    await user.click(screen.getByRole('radio', { name: 'Add' }).closest('label')!);
    expect(screen.getByRole('radio', { name: 'Clear' })).toBeChecked();
    expect(changed).not.toHaveBeenCalled();
  });

  it('gives panels a named region, heading, body controls and footer actions', () => {
    render(
      <Panel aria-label="Account" tone="danger">
        <PanelHead
          title="Delete account"
          description="Review before continuing"
          level={3}
          actions={<button>History</button>}
        />
        <PanelBody>
          <label>
            Email
            <input />
          </label>
        </PanelBody>
        <PanelFoot>
          <button>Delete</button>
        </PanelFoot>
      </Panel>,
    );
    const panel = screen.getByRole('region', { name: 'Account' });
    expect(within(panel).getByRole('heading', { name: 'Delete account', level: 3 })).toBeVisible();
    expect(within(panel).getByRole('textbox', { name: 'Email' })).toBeVisible();
    expect(
      within(panel).getByRole('button', { name: 'Delete' }).closest('.nb-panel__foot'),
    ).not.toBeNull();
    expect(within(panel).getByRole('button', { name: 'History' })).toBeVisible();
  });

  it('preserves drafts across folding and stores only the boolean open state', async () => {
    const user = userEvent.setup();
    const view = render(
      <Fold title="Advanced" summary="Optional settings" meta="2 fields" persistKey="advanced">
        <label>
          Retry
          <input />
        </label>
      </Fold>,
    );
    expect(screen.getByRole('textbox', { name: 'Retry' })).not.toBeVisible();
    await user.click(screen.getByText('Advanced'));
    const draft = await screen.findByRole('textbox', { name: 'Retry' });
    expect(draft).toBeVisible();
    await user.type(draft, '3 attempts');
    await user.click(screen.getByText('Advanced'));
    await waitFor(() => expect(sessionStorage.getItem('nb.fold.advanced')).toBe('0'));
    await user.click(screen.getByText('Advanced'));
    expect(await screen.findByRole('textbox', { name: 'Retry' })).toHaveValue('3 attempts');
    await waitFor(() => expect(sessionStorage.getItem('nb.fold.advanced')).toBe('1'));
    expect(sessionStorage.length).toBe(1);
    view.unmount();
    render(
      <Fold title="Advanced" persistKey="advanced">
        <label>
          Retry
          <input />
        </label>
      </Fold>,
    );
    expect(screen.getByRole('textbox', { name: 'Retry' })).toBeVisible();
    await user.click(screen.getByText('Advanced'));
    await waitFor(() => expect(sessionStorage.getItem('nb.fold.advanced')).toBe('0'));
    expect(screen.getByRole('textbox', { name: 'Retry' })).not.toBeVisible();
  });

  it('keeps the editable price, input ref and grouped reading separate', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    try {
      const ref = createRef<HTMLInputElement>();
      const field = (value: string, grouped = false, unit: string | null = 'credits') => (
        <NumberEntry
          ref={ref}
          value={value}
          grouped={grouped}
          unit={unit}
          aria-label="Price"
          readOnly
        />
      );
      const { container, rerender, unmount } = render(field('8,999,999,999,999.090', true));
      const input = screen.getByRole('textbox', { name: 'Price' });
      expect(ref.current).toBe(input);
      expect(input).toHaveAccessibleDescription('credits');
      const reading = () => container.querySelector('.nb-number-groups');
      expect(reading()).toHaveTextContent('8,999,999,999,999.090');
      rerender(field('8999999999999.090'));
      expect(ref.current).toBe(input);
      expect(input).toHaveValue('8999999999999.090');
      expect(reading()).toHaveTextContent('8,999,999,999,999.090');
      for (const draft of ['', '0.', '1,230', '8z', '2'.repeat(41)]) {
        rerender(field(draft));
        expect(input).toHaveValue(draft);
        expect(reading()).toBeNull();
      }
      rerender(field('45', false, null));
      expect(ref.current).toBe(screen.getByRole('textbox', { name: 'Price' }));
      expect(ref.current).not.toBe(input);
      unmount();
      expect(ref.current).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('links labels, help, errors and input units', () => {
    render(
      <Field
        label="Timeout"
        optional="Optional"
        help="Choose a duration"
        error="Enter a positive value"
      >
        {(props) => <Affix {...props} unit="seconds" type="number" className="duration" />}
      </Field>,
    );
    const input = screen.getByRole('spinbutton', { name: 'Timeout Optional' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Enter a positive value Choose a duration seconds');
    expect(input).toHaveClass('nb-input', 'duration');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a positive value');
    for (const id of input.getAttribute('aria-describedby')!.split(' '))
      expect(document.getElementById(id)).not.toBeNull();
  });

  it('announces toggle state and keeps description separate from its name', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(
      <Toggle label="Enabled" description="Accept calls" checked={false} onChange={onChange} />,
    );
    const toggle = screen.getByRole('switch', { name: 'Enabled' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription('Accept calls');
    await user.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('uses native radio groups for segmented choices', async () => {
    const user = userEvent.setup();
    function Choices() {
      const [value, setValue] = useState('light');
      return (
        <Segmented
          label="Theme"
          value={value}
          onChange={setValue}
          options={[
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
      );
    }
    render(<Choices />);
    const group = screen.getByRole('radiogroup', { name: 'Theme' });
    const light = within(group).getByRole('radio', { name: 'Light' });
    expect(light).toBeChecked();
    light.focus();
    await user.keyboard('{ArrowRight}');
    expect(within(group).getByRole('radio', { name: 'Dark' })).toBeChecked();
  });

  it('names option cards and announces their descriptions and disabled state', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <OptionCards
        legend="Source"
        value="a"
        onChange={onChange}
        options={[
          { value: 'a', title: 'Existing', body: 'Use a saved service' },
          { value: 'b', title: 'New', body: 'Add a service' },
          { value: 'c', title: 'Unavailable', disabled: true },
        ]}
      />,
    );
    const group = screen.getByRole('group', { name: 'Source' });
    expect(within(group).getByRole('radio', { name: 'Existing' })).toHaveAccessibleDescription(
      'Use a saved service',
    );
    expect(within(group).getByRole('radio', { name: 'Unavailable' })).toBeDisabled();
    await user.click(within(group).getByRole('radio', { name: 'New' }));
    expect(onChange).toHaveBeenCalledWith('b');
  });

  it('moves menu focus, skips disabled actions, wraps and restores the trigger on Escape', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(
      <MoreMenu
        onOpen={onOpen}
        label="More service actions"
        items={[
          { label: 'Edit', onSelect: vi.fn() },
          { label: 'Disabled', disabled: true, onSelect: vi.fn() },
          'separator',
          { label: 'Delete', danger: true, onSelect: vi.fn() },
        ]}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'More service actions' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'true');
    await user.click(trigger);
    const edit = screen.getByRole('menuitem', { name: 'Edit' });
    await waitFor(() => expect(edit).toHaveFocus());
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(edit).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(trigger);
  });

  it('opens a menu by keyboard and closes after selection or an outside pointer', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <>
        <MoreMenu label="More" items={[{ label: 'Edit', onSelect }]} />
        <button>Outside</button>
      </>,
    );
    const trigger = screen.getByRole('button', { name: 'More' });
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus());
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(trigger).toHaveFocus());
    await user.click(trigger);
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Outside' }));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('leaves centered fields visible when the actions grow or the editor loses height', () => {
    const view = render(
      <div style={{ overflowY: 'auto' }}>
        <SaveBar
          dirtyCount={1}
          saveLabel="Save"
          discardLabel="Discard"
          dirtyLabel={() => 'Changed'}
          onSave={vi.fn()}
          onDiscard={vi.fn()}
        />
      </div>,
    );
    const bar = screen.getByRole('region', { name: 'Changed' });
    const panel = bar.parentElement!;
    const height = vi.spyOn(bar, 'getBoundingClientRect');
    let available = 600;
    Object.defineProperty(bar, 'offsetHeight', { get: () => bar.getBoundingClientRect().height });
    const margin = () => panel.style.getPropertyValue('--nb-savebar-height');
    Object.defineProperty(panel, 'clientHeight', { get: () => available });
    const fit = (pixels: number) => {
      height.mockReturnValue({ height: pixels } as DOMRect);
      window.dispatchEvent(new Event('resize'));
    };
    fit(100);
    expect(bar).not.toHaveAttribute('data-inline');
    expect(margin()).toBe('100px');
    fit(240);
    expect(bar).toHaveAttribute('data-inline');
    expect(margin()).toBe('');
    fit(180);
    expect(bar).not.toHaveAttribute('data-inline');
    available = 320;
    fit(180);
    expect(bar).toHaveAttribute('data-inline');
    available = 600;
    fit(180);
    expect(bar).not.toHaveAttribute('data-inline');
    expect(margin()).toBe('180px');
    view.unmount();
    expect(margin()).toBe('');
    height.mockClear();
    window.dispatchEvent(new Event('resize'));
    expect(height).not.toHaveBeenCalled();
  });

  it('renders the save region only for changes and disables actions while busy', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    const props = {
      onSave,
      onDiscard,
      saveLabel: 'Save',
      discardLabel: 'Discard',
      dirtyLabel: (count: number) => `${count} changes`,
    };
    const view = render(<SaveBar {...props} dirtyCount={0} />);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    view.rerender(<SaveBar {...props} dirtyCount={2} />);
    expect(screen.getByRole('region', { name: '2 changes' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    view.rerender(<SaveBar {...props} dirtyCount={2} saveDisabled />);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeEnabled();
    view.rerender(<SaveBar {...props} dirtyCount={2} busy />);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
  });

  it.each(['info', 'warn', 'bad', 'ok'] as const)(
    'announces a %s notice with its action',
    (tone) => {
      render(
        <Note tone={tone} title="Result" action={<button>Retry</button>}>
          Next step
        </Note>,
      );
      const note = screen.getByRole(tone === 'warn' || tone === 'bad' ? 'alert' : 'status');
      expect(note).toHaveTextContent('Result');
      expect(note).toHaveTextContent('Next step');
      expect(within(note).getByRole('button', { name: 'Retry' })).toBeVisible();
    },
  );

  it('navigates tabs with wrapping arrows and Home/End and links panels', async () => {
    const user = userEvent.setup();
    function Sections() {
      const [value, setValue] = useState('one');
      return (
        <Tabs
          label="Records"
          value={value}
          onChange={setValue}
          tabs={[
            { value: 'one', label: 'Calls', panelId: 'calls', id: 'calls-tab', count: 0 },
            { value: 'two', label: 'Credits' },
            { value: 'three', label: 'Errors' },
          ]}
        />
      );
    }
    render(<Sections />);
    const tabs = within(screen.getByRole('tablist', { name: 'Records' })).getAllByRole('tab');
    expect(tabs[0]).toHaveAttribute('aria-controls', 'calls');
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    tabs[0]!.focus();
    await user.keyboard('{ArrowRight}');
    expect(tabs[1]).toHaveFocus();
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveAttribute('tabindex', '-1');
    await user.keyboard('{End}');
    expect(tabs[2]).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(tabs[0]).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(tabs[2]).toHaveFocus();
    await user.keyboard('{Home}');
    expect(tabs[0]).toHaveFocus();
  });

  it('renders a named table with column headings and mobile cell roles', () => {
    render(
      <DataTable
        caption="Services"
        rows={[{ id: '1', name: 'Example', count: 12 }]}
        rowKey={(row) => row.id}
        selectedKey="1"
        columns={[
          {
            key: 'name',
            header: 'Name',
            cell: 'title',
            mobileLabel: 'Service',
            render: (row) => row.name,
          },
          {
            key: 'count',
            header: 'Calls',
            cell: 'meta',
            align: 'num',
            mobileLabel: 'Calls',
            render: (row) => row.count,
          },
        ]}
      />,
    );
    const table = screen.getByRole('table', { name: 'Services' });
    expect(within(table).getByRole('columnheader', { name: 'Calls' })).toHaveAttribute(
      'scope',
      'col',
    );
    expect(within(table).getByRole('cell', { name: 'Example' })).toHaveAttribute(
      'data-cell',
      'title',
    );
    const count = within(table).getByRole('cell', { name: '12' });
    expect(count).toHaveAttribute('data-cell', 'meta');
    expect(count).toHaveAttribute('data-label', 'Calls');
    expect(count.closest('tr')).toHaveAttribute('aria-current', 'true');
  });

  it('submits search and provides named filter removal actions', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onRemove = vi.fn();
    const onClearAll = vi.fn();
    render(
      <FilterBar
        search={
          <>
            <label>
              Search
              <input />
            </label>
            <button>Search</button>
          </>
        }
        secondary={
          <label>
            State
            <select>
              <option>All</option>
            </select>
          </label>
        }
        secondaryLabel="Filters"
        activeCount={1}
        onSubmit={onSubmit}
        chips={[{ key: 'state', label: 'Active', onRemove, removeLabel: 'Remove active filter' }]}
        onClearAll={onClearAll}
        clearAllLabel="Clear filters"
      />,
    );
    await user.type(screen.getByRole('textbox', { name: 'Search' }), 'example{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await user.click(screen.getByText('Filters · 1'));
    expect(screen.getByRole('combobox', { name: 'State' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Remove active filter' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onClearAll).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it.each(['form', 'div'] as const)('renders shared search and reset actions as %s', async (as) => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onReset = vi.fn();
    render(
      <FilterBar
        as={as}
        search={<Field label="Name">{(props) => <input {...props} />}</Field>}
        secondary={
          <Field label="State">
            {(props) => (
              <select {...props}>
                <option>All</option>
              </select>
            )}
          </Field>
        }
        activeCount={0}
        onSubmit={onSubmit}
        onReset={onReset}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'common.search' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'common.resetFilter' }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.getByText('common.moreFilters')).toBeInTheDocument();
  });

  it.each([false, true])(
    'keeps search help, errors and submission with an action wrapper: %s',
    async (wrapped) => {
      const user = userEvent.setup();
      const onSubmit = vi.fn();
      const search = (
        <>
          <Field label="Search sources" help="Name or address" error="Shorten the search">
            {(props) => <input {...props} />}
          </Field>
          <button type="submit">Apply</button>
          <button type="button">Reset</button>
        </>
      );
      render(
        <FilterBar
          search={wrapped ? <div className="nb-actions">{search}</div> : search}
          secondaryAlwaysVisible
          secondary={
            <>
              <Field label="User ID" help="Exact match">
                {(props) => <input {...props} />}
              </Field>
              <Field label="Status">
                {(props) => (
                  <select {...props}>
                    <option>All</option>
                  </select>
                )}
              </Field>
            </>
          }
          secondaryLabel="Filters"
          activeCount={0}
          onSubmit={onSubmit}
        />,
      );
      const input = screen.getByRole('textbox', { name: 'Search sources' });
      expect(input).toHaveAccessibleDescription('Shorten the search Name or address');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByRole('textbox', { name: 'User ID' })).toHaveAccessibleDescription(
        'Exact match',
      );
      expect(screen.getByRole('combobox', { name: 'Status' })).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Apply' }));
      expect(onSubmit).toHaveBeenCalledTimes(1);
      await user.click(screen.getByRole('button', { name: 'Reset' }));
      expect(onSubmit).toHaveBeenCalledTimes(1);
    },
  );
});

it('isolates nested tab selection and preserves mounted panel drafts', async () => {
  const user = userEvent.setup();
  function NestedTabs() {
    const [outer, setOuter] = useState('users');
    const [inner, setInner] = useState('overview');
    return (
      <Tabs
        label="Sections"
        value={outer}
        onChange={setOuter}
        tabs={[
          { value: 'users', label: 'Users' },
          { value: 'logs', label: 'Logs' },
        ]}
      >
        <input aria-label="Draft" defaultValue="retained" />
        <Tabs
          label="User details"
          value={inner}
          onChange={setInner}
          tabs={[
            { value: 'overview', label: 'Overview' },
            { value: 'penalties', label: 'Penalties' },
          ]}
        >
          <p>{inner}</p>
        </Tabs>
      </Tabs>
    );
  }
  render(<NestedTabs />);
  const draft = screen.getByLabelText('Draft');
  await user.type(draft, '-edited');
  await user.click(screen.getByRole('tab', { name: 'Penalties' }));
  expect(screen.getByRole('tab', { name: 'Users' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tab', { name: 'Penalties' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByLabelText('Draft')).toBe(draft);
  expect(draft).toHaveValue('retained-edited');
});
