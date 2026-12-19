import { act, fireEvent, screen } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { useResourceListScroll } from './useResourceFilters';

function List({ ready }: { ready: boolean }) {
  useResourceListScroll('account', ready);
  return (
    <>
      <input type="search" aria-label="Find" />
      <p>Resource list</p>
    </>
  );
}

function Harness({ ready = true, reorder = false, shrink = false }) {
  const location = useLocation();
  const navigate = useNavigate();
  useLayoutEffect(() => {
    if (location.pathname === '/detail' && shrink) {
      window.scrollTo({ top: 0 });
      window.dispatchEvent(new Event('scroll'));
    }
  }, [location.pathname, shrink]);
  return (
    <>
      <button onClick={() => navigate('/detail')}>Open detail</button>
      <button
        onClick={() =>
          navigate(reorder ? '/endpoints?q=Needle&page=2' : '/endpoints?page=2&q=Needle')
        }
      >
        Return to list
      </button>
      {location.pathname === '/endpoints' ? <List ready={ready} /> : null}
    </>
  );
}

afterEach(() => vi.restoreAllMocks());

function scrolling() {
  let top = 0;
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => top);
  vi.spyOn(window, 'scrollTo').mockImplementation((options: number | ScrollToOptions) => {
    if (typeof options === 'object') top = options.top ?? top;
  });
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++next, callback);
    return next;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id);
  });
  return {
    top: () => top,
    scroll(value: number) {
      top = value;
      fireEvent.scroll(window);
    },
    flush() {
      act(() => {
        const pending = [...frames.values()];
        frames.clear();
        for (const callback of pending) callback(0);
      });
    },
  };
}

it('keeps the restored position through a background refetch', async () => {
  const scroll = scrolling();
  const view = await renderWithProviders(<Harness />, {
    station: 'user',
    route: '/endpoints?page=2&q=Needle',
  });
  scroll.scroll(5400);
  fireEvent.click(screen.getByRole('button', { name: 'Open detail' }));
  scroll.scroll(0);
  fireEvent.click(screen.getByRole('button', { name: 'Return to list' }));
  view.rerender(<Harness ready={false} />);
  view.rerender(<Harness ready />);
  scroll.flush();
  expect(scroll.top()).toBe(5400);
});

it('keeps the result start on a page turn but restores a row when going back', async () => {
  const scroll = scrolling();
  function Browser() {
    const navigate = useNavigate();
    const turn = (page: number) => {
      window.scrollTo({ top: 80 });
      navigate('/models?page=' + page);
    };
    useResourceListScroll('account', true);
    return (
      <>
        <button onClick={() => turn(1)}>First</button>
        <button onClick={() => turn(2)}>Next</button>
        <button onClick={() => navigate(-1)}>Back</button>
      </>
    );
  }
  const view = await renderWithProviders(<Browser />, { station: 'user', route: '/models?page=1' });
  scroll.scroll(5600);
  await view.user.click(screen.getByText('Next'));
  expect(scroll.top()).toBe(80);
  scroll.scroll(2200);
  await view.user.click(screen.getByText('First'));
  expect(scroll.top()).toBe(80);
  await view.user.click(screen.getByText('Back'));
  expect(scroll.top()).toBe(2200);
  await view.user.click(screen.getByText('Back'));
  expect(scroll.top()).toBe(5600);
});

it('does not replace the last read position when leaving a list before it can load', async () => {
  const scroll = scrolling();
  const view = await renderWithProviders(<Harness shrink />, {
    station: 'user',
    route: '/endpoints?page=2&q=Needle',
  });
  scroll.scroll(5400);
  fireEvent.click(screen.getByRole('button', { name: 'Open detail' }));
  view.rerender(<Harness shrink ready={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Return to list' }));
  scroll.flush();
  expect(scroll.top()).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Open detail' }));
  view.rerender(<Harness shrink />);
  fireEvent.click(screen.getByRole('button', { name: 'Return to list' }));
  scroll.flush();
  expect(scroll.top()).toBe(5400);
});

it('leaves the search in view if the reader starts typing before the list returns', async () => {
  const scroll = scrolling();
  const view = await renderWithProviders(<Harness shrink />, {
    station: 'user',
    route: '/endpoints?page=2&q=Needle',
  });
  scroll.scroll(2100);
  fireEvent.click(screen.getByText('Open detail'));
  view.rerender(<Harness shrink ready={false} />);
  fireEvent.click(screen.getByText('Return to list'));
  const search = screen.getByRole('searchbox');
  await view.user.type(search, 'new');
  view.rerender(<Harness shrink />);
  expect(search).toHaveFocus();
  expect(search).toHaveValue('new');
  expect(scroll.top()).toBe(0);
});

it('does not restore over a wheel gesture during the pending return', async () => {
  const scroll = scrolling();
  const view = await renderWithProviders(<Harness shrink />, {
    station: 'user',
    route: '/endpoints?page=2&q=Needle',
  });
  scroll.scroll(2600);
  fireEvent.click(screen.getByText('Open detail'));
  view.rerender(<Harness shrink ready={false} />);
  fireEvent.click(screen.getByText('Return to list'));
  fireEvent.wheel(window, { deltaY: 120 });
  scroll.scroll(120);
  view.rerender(<Harness shrink />);
  expect(scroll.top()).toBe(120);
});

it('does not undo a scroll made as soon as the rows appear again', async () => {
  const scroll = scrolling();
  await renderWithProviders(<Harness shrink />, {
    station: 'user',
    route: '/endpoints?page=2&q=Needle',
  });
  scroll.scroll(3300);
  fireEvent.click(screen.getByRole('button', { name: 'Open detail' }));
  fireEvent.click(screen.getByRole('button', { name: 'Return to list' }));
  scroll.scroll(3600);
  scroll.flush();
  expect(scroll.top()).toBe(3600);
});

it('remembers the list before the detail layout shrinks and restores reordered filters', async () => {
  const scroll = scrolling();
  await renderWithProviders(<Harness reorder shrink />, {
    station: 'user',
    route: '/endpoints?page=2&q=Needle',
  });
  scroll.scroll(5400);
  fireEvent.click(screen.getByRole('button', { name: 'Open detail' }));
  expect(scroll.top()).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Return to list' }));
  scroll.flush();
  expect(scroll.top()).toBe(5400);
});
