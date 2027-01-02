import { fireEvent, screen, within } from '@testing-library/react';
import type { ComponentProps, FormEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { PagePagination } from './PagePagination';
import { usePagePager } from './usePagePager';
import { usePageResults, usePageTurnOnMount } from './usePageResults';
import { CursorPagination } from './CursorPagination';
import { SimplePager } from './SimplePager';
import { normalizePageMetadata, PAGE_SIZES, type PageMetadata } from './pageNumbers';

function StandalonePager(props: Omit<ComponentProps<typeof PagePagination>, 'resultsId'>) {
  const results = usePageResults('Results');
  return (
    <>
      <div {...results} />
      <PagePagination {...props} resultsId={results.id} />
    </>
  );
}

function metadata(overrides: Partial<PageMetadata> = {}): PageMetadata {
  return {
    page: '2',
    page_size: 20,
    total_items: '200',
    total_pages: '10',
    ...overrides,
  };
}

describe('PagePagination', () => {
  it('waits for remounted results unless focus has moved elsewhere', async () => {
    function Panel({ pending }: { pending: boolean }) {
      const { reveal, request } = usePageTurnOnMount();
      const results = usePageResults('Actions');
      return (
        <>
          <input aria-label="Filter" />
          {pending ? (
            <span>Loading</span>
          ) : (
            <div {...results} ref={reveal}>
              <PagePagination
                resultsId={results.id}
                metadata={metadata()}
                onTurn={request}
                onPageChange={vi.fn()}
                onPageSizeChange={vi.fn()}
              />
            </div>
          )}
        </>
      );
    }
    const view = await renderWithProviders(<Panel pending={false} />, {
      station: 'admin',
      role: 'admin',
    });
    const next = () => screen.getByRole('button', { name: 'Next' });
    const actions = () => screen.getByRole('group', { name: 'Actions' });
    expect(actions()).not.toHaveFocus();
    await view.user.click(next());
    expect(next()).toHaveFocus();
    view.rerender(<Panel pending />);
    view.rerender(<Panel pending={false} />);
    expect(actions()).toHaveFocus();
    await view.user.click(next());
    view.rerender(<Panel pending />);
    const input = screen.getByRole('textbox', { name: 'Filter' });
    await view.user.type(input, 'kept');
    view.rerender(<Panel pending={false} />);
    expect(input).toHaveFocus();
    expect(input).toHaveValue('kept');
    view.rerender(<Panel pending />);
    view.rerender(<Panel pending={false} />);
    expect(input).toHaveFocus();
  });

  it('keeps the same result group across local page turns, page sizes and resets', async () => {
    function Results() {
      const pager = usePagePager({
        station: 'user',
        listType: 'pagination-results-test',
        scopeKey: 'one',
      });
      return (
        <>
          <button type="button" onClick={pager.reset}>
            Clear
          </button>
          <div {...pager.results('Services')}>
            {pager.page} / {pager.pageSize}
          </div>
          <PagePagination
            {...pager.controls}
            metadata={metadata({ page: pager.page, page_size: pager.pageSize })}
          />
        </>
      );
    }
    const view = await renderWithProviders(<Results />, { station: 'user' });
    const group = screen.getByRole('group', { name: 'Services' });
    expect(screen.getByRole('navigation')).toHaveAttribute('aria-controls', group.id);
    await view.user.click(screen.getByRole('button', { name: 'Next' }));
    expect(group).toHaveFocus();
    expect(group).toHaveTextContent('2 / 20');
    const clear = screen.getByRole('button', { name: 'Clear' });
    await view.user.click(clear);
    expect(clear).toHaveFocus();
    expect(group).toHaveTextContent('1 / 20');
    await view.user.selectOptions(screen.getByRole('combobox'), '50');
    expect(group).toHaveFocus();
    expect(group).toHaveTextContent('1 / 50');
    expect(screen.getByRole('navigation')).toHaveAttribute('aria-controls', group.id);
  });

  it('moves focus only to the requested list and scrolls only if its start is offscreen', async () => {
    function List({ name }: { name: string }) {
      const results = usePageResults(name);
      return (
        <section aria-label={name}>
          <div {...results}>{name}</div>
          <PagePagination
            metadata={metadata()}
            resultsId={results.id}
            onPageChange={vi.fn()}
            onPageSizeChange={vi.fn()}
          />
        </section>
      );
    }
    const view = await renderWithProviders(
      <>
        <List name="Matches" />
        <List name="Events" />
      </>,
      { station: 'admin', role: 'admin' },
    );
    const list = screen.getByRole('group', { name: 'Matches' });
    const events = screen.getByRole('group', { name: 'Events' });
    const second = within(screen.getByRole('region', { name: 'Events' }));
    expect(second.getByRole('navigation')).toHaveAttribute('aria-controls', events.id);
    list.scrollIntoView = vi.fn();
    events.scrollIntoView = vi.fn();
    const box = vi
      .spyOn(events, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, -300, 240, 1200));
    const jump = second.getByRole('textbox', { name: 'Go to page' });
    await view.user.clear(jump);
    await view.user.type(jump, '0{Enter}');
    expect(jump).toHaveFocus();
    await view.user.click(second.getByRole('button', { name: '2' }));
    expect(events.scrollIntoView).not.toHaveBeenCalled();
    await view.user.click(second.getByRole('button', { name: 'Next' }));
    expect(events).toHaveFocus();
    expect(events.scrollIntoView).toHaveBeenCalledOnce();
    box.mockReturnValue(new DOMRect(0, 130, 240, 260));
    await view.user.selectOptions(second.getByRole('combobox'), '50');
    expect(events).toHaveFocus();
    expect(events.scrollIntoView).toHaveBeenCalledOnce();
    expect(list.scrollIntoView).not.toHaveBeenCalled();

    // The list can be within the window but above the visible part of a sheet.
    const sheet = screen.getByRole('region', { name: 'Events' });
    sheet.style.overflowY = 'auto';
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 170, 260, 290));
    await view.user.click(second.getByRole('button', { name: 'Next' }));
    expect(events.scrollIntoView).toHaveBeenCalledTimes(2);
    box.mockReturnValue(new DOMRect(0, 210, 240, 260));
    await view.user.click(second.getByRole('button', { name: 'Previous' }));
    expect(events.scrollIntoView).toHaveBeenCalledTimes(2);
    expect(events).toHaveFocus();
    expect(list.scrollIntoView).not.toHaveBeenCalled();
  });

  it('corrects a layout shift once without overriding later scrolls, focus or history', async () => {
    function Delayed({ page }: { page: string }) {
      const results = usePageResults('Attempts');
      return (
        <section style={{ overflowY: 'auto' }} aria-label="Dialog">
          <input aria-label="New search" />
          <div {...results}>Page {page}</div>
          <PagePagination
            resultsId={results.id}
            metadata={metadata({ page })}
            onPageChange={vi.fn()}
            onPageSizeChange={vi.fn()}
          />
        </section>
      );
    }
    const view = await renderWithProviders(<Delayed page="1" />, {
      station: 'admin',
      role: 'admin',
    });
    const list = screen.getByRole('group', { name: 'Attempts' });
    const sheet = screen.getByRole('region', { name: 'Dialog' });
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 110, 300, 410));
    const bounds = vi.spyOn(list, 'getBoundingClientRect');
    list.scrollIntoView = vi.fn();
    const start = async () => {
      bounds.mockReturnValue(new DOMRect(0, 156, 290, 660));
      await view.user.click(screen.getByRole('button', { name: 'Next' }));
      expect(list).toHaveFocus();
      bounds.mockReturnValue(new DOMRect(0, 48, 290, 440));
    };
    await start();
    view.rerender(<Delayed page="2" />);
    expect(list.scrollIntoView).toHaveBeenCalledOnce();
    view.rerender(<Delayed page="1" />);
    expect(list.scrollIntoView).toHaveBeenCalledOnce();
    await start();
    sheet.scrollTop = 470;
    view.rerender(<Delayed page="2" />);
    expect(list.scrollIntoView).toHaveBeenCalledOnce();
    await start();
    const input = screen.getByRole('textbox', { name: 'New search' });
    input.focus();
    view.rerender(<Delayed page="3" />);
    expect(input).toHaveFocus();
    expect(list.scrollIntoView).toHaveBeenCalledOnce();
  });

  it('hides a single cursor/simple page and preserves their callbacks on later pages', async () => {
    const previous = vi.fn();
    const next = vi.fn();
    const view = await renderWithProviders(
      <CursorPagination page={1} nextCursor={null} onPrevious={previous} onNext={next} />,
      { station: 'user' },
    );
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    view.rerender(
      <CursorPagination page={2} nextCursor="cursor-next" onPrevious={previous} onNext={next} />,
    );
    await view.user.click(screen.getByRole('button', { name: 'Previous' }));
    await view.user.click(screen.getByRole('button', { name: 'Next' }));
    expect(previous).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledWith('cursor-next');
    const onChange = vi.fn();
    view.rerender(
      <SimplePager
        page={1}
        hasMore={false}
        onPrev={() => onChange(0)}
        onNext={() => onChange(2)}
      />,
    );
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    view.rerender(
      <SimplePager page={2} hasMore onPrev={() => onChange(1)} onNext={() => onChange(3)} />,
    );
    await view.user.click(screen.getByRole('button', { name: 'Previous' }));
    await view.user.click(screen.getByRole('button', { name: 'Next' }));
    expect(onChange.mock.calls).toEqual([[1], [3]]);
  });

  it('keeps large decimal values as exact strings instead of rounding through Number', () => {
    expect(
      normalizePageMetadata({
        page: '2147483647',
        page_size: 10,
        total_items: '9007199254740993',
        total_pages: '900719925474100',
      }),
    ).toEqual({
      page: '2147483647',
      page_size: 10,
      total_items: '9007199254740993',
      total_pages: '900719925474100',
    });
  });

  it('hides an empty pager and shows only the total for a small single page', async () => {
    const props = { onPageChange: vi.fn(), onPageSizeChange: vi.fn() };
    const view = await renderWithProviders(
      <StandalonePager
        metadata={metadata({ page: '1', total_items: '0', total_pages: '1' })}
        {...props}
      />,
      { station: 'admin' },
    );
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    view.rerender(
      <StandalonePager
        metadata={metadata({ page: '1', total_items: '1', total_pages: '1' })}
        {...props}
      />,
    );
    expect(screen.getByRole('navigation')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('retains the complete page-size options on a single page above the minimum size', async () => {
    const onPageSizeChange = vi.fn();
    const view = await renderWithProviders(
      <StandalonePager
        metadata={metadata({ page: '1', page_size: 100, total_items: '30', total_pages: '1' })}
        onPageChange={vi.fn()}
        onPageSizeChange={onPageSizeChange}
      />,
      { station: 'admin' },
    );
    const select = screen.getByRole('combobox', { name: 'Items per page' });
    expect([...select.querySelectorAll('option')].map((option) => option.value)).toEqual(
      PAGE_SIZES.map(String),
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    await view.user.selectOptions(select, '100');
    expect(onPageSizeChange).toHaveBeenCalledWith(100);
  });

  it('shows every page for a short list and a compact window for a long list', async () => {
    const onPageChange = vi.fn();
    const props = { onPageChange, onPageSizeChange: vi.fn() };
    const view = await renderWithProviders(
      <StandalonePager
        metadata={metadata({ page: '2', total_items: '60', total_pages: '3' })}
        {...props}
      />,
      { station: 'admin' },
    );
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(
      [...view.container.querySelectorAll('button[aria-current="page"]')].map(
        (button) => button.textContent,
      ),
    ).toEqual(['2']);
    await view.user.click(screen.getByRole('button', { name: '3' }));
    expect(onPageChange).toHaveBeenLastCalledWith('3');
    view.rerender(
      <StandalonePager
        metadata={metadata({ page: '6', total_items: '240', total_pages: '12' })}
        {...props}
      />,
    );
    expect(
      [...view.container.querySelectorAll('button.nb-pager__number')].map(
        (button) => button.textContent,
      ),
    ).toEqual(['1', '5', '6', '7', '12']);
    expect(view.container.querySelectorAll('span.nb-pager__number')).toHaveLength(2);
    expect(screen.getByRole('textbox', { name: 'Go to page' })).toHaveValue('6');
    await view.user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Previous' }));
    await view.user.keyboard('{Enter}');
    expect(onPageChange).toHaveBeenLastCalledWith('5');
  });

  it('keeps clamping feedback for a server-selected single page and suppresses it while busy', async () => {
    const props = {
      metadata: metadata({ page: '1', total_items: '1', total_pages: '1' }),
      requestedPage: '5',
      onPageChange: vi.fn(),
      onPageSizeChange: vi.fn(),
    };
    const view = await renderWithProviders(<StandalonePager {...props} />, { station: 'admin' });
    expect(screen.getByRole('status')).toHaveTextContent('Showing page 1.');
    view.rerender(<StandalonePager {...props} busy />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('limits audit page sizes to 20, 50, and 100 without changing the shared defaults', async () => {
    const onPageSizeChange = vi.fn();
    const view = await renderWithProviders(
      <StandalonePager
        metadata={metadata()}
        pageSizes={[20, 50, 100]}
        onPageChange={vi.fn()}
        onPageSizeChange={onPageSizeChange}
      />,
      { station: 'admin', role: 'admin' },
    );
    const select = screen.getByRole('combobox', { name: 'Items per page' });
    expect([...select.querySelectorAll('option')].map((option) => option.value)).toEqual([
      '20',
      '50',
      '100',
    ]);
    fireEvent.change(select, { target: { value: '10' } });
    expect(onPageSizeChange).not.toHaveBeenCalled();
    await view.user.selectOptions(select, '50');
    expect(onPageSizeChange).toHaveBeenCalledWith(50);
  });

  it('navigates, clamps an oversized jump, and keeps an invalid jump local', async () => {
    const onPageChange = vi.fn();
    const view = await renderWithProviders(
      <StandalonePager
        metadata={metadata()}
        onPageChange={onPageChange}
        onPageSizeChange={vi.fn()}
      />,
      { station: 'admin', role: 'admin' },
    );

    await view.user.click(screen.getByRole('button', { name: 'Previous' }));
    await view.user.click(screen.getByRole('button', { name: 'Next' }));
    expect(onPageChange).toHaveBeenNthCalledWith(1, '1');
    expect(onPageChange).toHaveBeenNthCalledWith(2, '3');

    const input = screen.getByRole('textbox', { name: 'Go to page' });
    await view.user.clear(input);
    await view.user.type(input, '0');
    await view.user.keyboard('{Enter}');
    expect(onPageChange).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a whole page number from 1 to 2147483647.',
    );

    await view.user.clear(input);
    await view.user.type(input, '999');
    await view.user.keyboard('{Enter}');
    expect(onPageChange).toHaveBeenNthCalledWith(3, '10');
    expect(input).toHaveValue('10');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('disables navigation and page-size changes while loading', async () => {
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();
    await renderWithProviders(
      <StandalonePager
        metadata={metadata()}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        busy
      />,
      { station: 'admin', role: 'admin' },
    );

    const previous = screen.getByRole('button', { name: 'Previous' });
    const next = screen.getByRole('button', { name: 'Next' });
    const select = screen.getByRole('combobox', { name: 'Items per page' });
    const input = screen.getByRole('textbox', { name: 'Go to page' });
    expect(previous).toBeDisabled();
    expect(next).toBeDisabled();
    expect(select).toBeDisabled();
    expect(input).toBeDisabled();
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled();

    fireEvent.click(next);
    fireEvent.click(next);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onPageChange).not.toHaveBeenCalled();
    expect(onPageSizeChange).not.toHaveBeenCalled();
  });

  it('ignores a forged page-size value outside the shared allowlist', async () => {
    const onPageSizeChange = vi.fn();
    await renderWithProviders(
      <StandalonePager
        metadata={metadata()}
        onPageChange={vi.fn()}
        onPageSizeChange={onPageSizeChange}
      />,
      { station: 'admin', role: 'admin' },
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Items per page' }), {
      target: { value: '30' },
    });
    expect(onPageSizeChange).not.toHaveBeenCalled();
  });

  it.each([
    [1000n, '10001'],
    [2147483647n, '10000000001'],
    [9223372036854775807n, '10000000000000000001'],
  ] as const)('keeps the whole pasted page number for a maximum of %s', async (maxPage, raw) => {
    const onPageChange = vi.fn();
    const view = await renderWithProviders(
      <StandalonePager
        maxPage={maxPage}
        metadata={metadata()}
        onPageChange={onPageChange}
        onPageSizeChange={vi.fn()}
      />,
      { station: 'admin', role: 'admin' },
    );
    const input = screen.getByRole('textbox', { name: 'Go to page' });
    await view.user.clear(input);
    await view.user.paste(raw);
    expect(input).toHaveValue(raw);
    await view.user.keyboard('{Enter}');
    expect(onPageChange).not.toHaveBeenCalled();
    expect(input).toHaveAccessibleDescription(`Enter a whole page number from 1 to ${maxPage}.`);
    await view.user.clear(input);
    await view.user.type(input, '7');
    await view.user.click(screen.getByRole('button', { name: 'Go' }));
    expect(onPageChange).toHaveBeenCalledWith('7');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps a long page visible without rounding or editing the draft on a narrow screen', async () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const onPageChange = vi.fn();
    const view = await renderWithProviders(
      <StandalonePager
        metadata={metadata()}
        maxPage={9223372036854775807n}
        onPageChange={onPageChange}
        onPageSizeChange={vi.fn()}
      />,
      { station: 'admin', role: 'admin' },
    );
    const input = screen.getByRole('textbox', { name: 'Go to page' });
    await view.user.clear(input);
    await view.user.paste('9223372036854775807');
    expect(input).toHaveFocus();
    expect(input).toHaveValue('9223372036854775807');
    const reading = view.container.querySelector('.nb-number-entry__reading');
    expect(reading).toHaveAttribute('aria-hidden', 'true');
    expect(reading).toHaveTextContent('9,223,372,036,854,775,807');
    await view.user.keyboard('{Enter}');
    expect(onPageChange).toHaveBeenCalledWith('10');
    expect(input).toHaveValue('10');
    expect(reading).not.toHaveTextContent('9,223,372,036,854,775,807');
  });

  it('preserves full integer page identifiers for existing domain protocols', async () => {
    const onPageChange = vi.fn();
    const view = await renderWithProviders(
      <StandalonePager
        metadata={{
          page: '1',
          page_size: 10,
          total_items: '9223372036854775807',
          total_pages: '922337203685477581',
        }}
        maxPage={9223372036854775807n}
        onPageChange={onPageChange}
        onPageSizeChange={vi.fn()}
      />,
      { station: 'user', role: 'user' },
    );
    const input = screen.getByRole('textbox', { name: 'Go to page' });
    await view.user.clear(input);
    await view.user.type(input, '9007199254740993');
    await view.user.keyboard('{Enter}');
    expect(onPageChange).toHaveBeenLastCalledWith('9007199254740993');
    await view.user.clear(input);
    await view.user.type(input, '9223372036854775808');
    await view.user.keyboard('{Enter}');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(onPageChange).toHaveBeenCalledTimes(1);
  });

  it('handles Enter without submitting an outer form', async () => {
    const onSubmit = vi.fn((event: FormEvent) => event.preventDefault());
    const onPageChange = vi.fn();
    const view = await renderWithProviders(
      <form onSubmit={onSubmit}>
        <StandalonePager
          metadata={metadata()}
          onPageChange={onPageChange}
          onPageSizeChange={vi.fn()}
        />
      </form>,
      { station: 'admin', role: 'admin' },
    );

    const input = screen.getByRole('textbox', { name: 'Go to page' });
    await view.user.clear(input);
    await view.user.type(input, '4');
    await view.user.keyboard('{Enter}');

    expect(onPageChange).toHaveBeenCalledWith('4');
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
