import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useDetailNavigation } from './useDetailNavigation';

function NavigationProbe({
  selection,
  ready,
  showTrigger = true,
}: {
  selection: string;
  ready: boolean | 'nested' | 'after-layout';
  showTrigger?: boolean;
}) {
  const { listRef, detailRef, remember } = useDetailNavigation(selection, ready);
  return (
    <div ref={listRef} tabIndex={-1} data-testid="list">
      {showTrigger ? (
        <button
          id="navigation-trigger"
          type="button"
          onClick={(event) => remember(event.currentTarget)}
        >
          Open
        </button>
      ) : null}
      <input aria-label="Other focus target" data-testid="other" />
      {selection ? (
        <div ref={detailRef} tabIndex={-1} data-testid="detail">
          Detail
        </div>
      ) : null}
    </div>
  );
}

describe('useDetailNavigation', () => {
  it.each([true, false])('reveals a form after layout only if it kept focus (%s)', async (move) => {
    const view = render(<NavigationProbe selection="new" ready={false} />);
    const target = screen.getByTestId('detail');
    const scroll = vi.fn();
    target.scrollIntoView = scroll;
    view.rerender(<NavigationProbe selection="new" ready="after-layout" />);
    expect(target).toHaveFocus();
    expect(scroll).not.toHaveBeenCalled();
    const other = screen.getByTestId('other');
    if (move) other.focus();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(move ? other : target).toHaveFocus();
    if (move) expect(scroll).not.toHaveBeenCalled();
    else expect(scroll).toHaveBeenCalledWith({ block: 'start', behavior: 'instant' });
  });

  it('leaves a later focus change alone before revealing a tall row', async () => {
    const view = render(<NavigationProbe selection="" ready />);
    const trigger = screen.getByRole('button', { name: 'Open' });
    const scroll = vi.fn();
    trigger.scrollIntoView = scroll;
    trigger.getBoundingClientRect = () => new DOMRect(0, -60, 200, window.innerHeight + 20);
    fireEvent.click(trigger);
    view.rerender(<NavigationProbe selection="selected" ready />);
    await waitFor(() => expect(screen.getByTestId('detail')).toHaveFocus());
    view.rerender(<NavigationProbe selection="" ready />);
    expect(trigger).toHaveFocus();
    const other = screen.getByTestId('other');
    other.focus();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(other).toHaveFocus();
    expect(scroll).not.toHaveBeenCalled();
  });

  it.each([
    [40, 'nearest'],
    [window.innerHeight + 20, 'start'],
  ] as const)('reveals the right part of a %i px list action on return', async (height, block) => {
    const view = render(<NavigationProbe selection="" ready />);
    const trigger = screen.getByRole('button', { name: 'Open' });
    const scroll = vi.fn();
    trigger.scrollIntoView = scroll;
    trigger.getBoundingClientRect = () => new DOMRect(0, -60, 200, height);
    fireEvent.click(trigger);
    view.rerender(<NavigationProbe selection="selected" ready />);
    await waitFor(() => expect(screen.getByTestId('detail')).toHaveFocus());
    view.rerender(<NavigationProbe selection="" ready />);
    await waitFor(() => expect(trigger).toHaveFocus());
    await waitFor(() => expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block })));
  });

  it('returns to the list when the original action is disabled', async () => {
    const view = render(<NavigationProbe selection="" ready />);
    const trigger = screen.getByRole('button', { name: 'Open' });
    fireEvent.click(trigger);
    view.rerender(<NavigationProbe selection="selected" ready />);
    await waitFor(() => expect(screen.getByTestId('detail')).toHaveFocus());
    trigger.setAttribute('disabled', '');
    view.rerender(<NavigationProbe selection="" ready />);
    await waitFor(() => expect(screen.getByTestId('list')).toHaveFocus());
  });

  it('prefers the activated row to an unrelated control that kept focus', async () => {
    const view = render(<NavigationProbe selection="" ready />);
    const trigger = screen.getByRole('button', { name: 'Open' });
    const other = screen.getByTestId('other');
    other.focus();
    fireEvent.click(trigger);
    expect(other).toHaveFocus();
    view.rerender(<NavigationProbe selection="selected" ready />);
    await waitFor(() => expect(screen.getByTestId('detail')).toHaveFocus());
    view.rerender(<NavigationProbe selection="" ready />);
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('leaves a nested selection in control, even after it is cleared by a page turn', () => {
    const view = render(<NavigationProbe selection="" ready />);
    const trigger = screen.getByRole('button', { name: 'Open' });
    trigger.focus();
    fireEvent.click(trigger);
    view.rerender(<NavigationProbe selection="item" ready={false} />);
    view.rerender(<NavigationProbe selection="item" ready="nested" />);
    expect(trigger).toHaveFocus();
    view.rerender(<NavigationProbe selection="item" ready />);
    expect(trigger).toHaveFocus();
    screen.getByTestId('detail').focus();
    view.rerender(<NavigationProbe selection="" ready />);
    expect(trigger).toHaveFocus();
  });

  it('restores the same row trigger after a separate editor unmounts and remounts the list', async () => {
    const view = render(<NavigationProbe selection="" ready />);
    const original = screen.getByRole('button', { name: 'Open' });
    original.focus();
    fireEvent.click(original);
    view.rerender(<NavigationProbe selection="selected" ready showTrigger={false} />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('detail')));
    expect(original.isConnected).toBe(false);

    view.rerender(<NavigationProbe selection="" ready />);
    const returned = screen.getByRole('button', { name: 'Open' });
    expect(returned).not.toBe(original);
    await waitFor(() => expect(document.activeElement).toBe(returned));
  });

  it('waits for a stable layout and does not recapture later renders', async () => {
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      const view = render(<NavigationProbe selection="" ready />);
      const trigger = screen.getByRole('button', { name: 'Open' });
      trigger.focus();

      view.rerender(<NavigationProbe selection="selected" ready={false} />);
      await waitFor(() => expect(document.activeElement).toBe(trigger));
      expect(scrollIntoView).not.toHaveBeenCalled();

      view.rerender(<NavigationProbe selection="selected" ready />);
      const detail = await screen.findByTestId('detail');
      await waitFor(() => expect(document.activeElement).toBe(detail));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      view.rerender(<NavigationProbe selection="selected" ready />);
      await waitFor(() => expect(document.activeElement).toBe(detail));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      const other = screen.getByRole('textbox', { name: 'Other focus target' });
      other.focus();
      view.rerender(<NavigationProbe selection="selected" ready />);
      await waitFor(() => expect(document.activeElement).toBe(other));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      view.rerender(<NavigationProbe selection="" ready />);
      await waitFor(() => expect(document.activeElement).toBe(trigger));
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('does not steal focus after the user moves elsewhere while waiting', async () => {
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      const view = render(<NavigationProbe selection="" ready />);
      screen.getByRole('button', { name: 'Open' }).focus();
      view.rerender(<NavigationProbe selection="selected" ready={false} />);

      const other = screen.getByRole('textbox', { name: 'Other focus target' });
      other.focus();
      view.rerender(<NavigationProbe selection="selected" ready />);
      await waitFor(() => expect(document.activeElement).toBe(other));
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('still navigates when disabling the connected trigger blurs it to body', async () => {
    const view = render(<NavigationProbe selection="" ready />);
    const trigger = screen.getByRole('button', { name: 'Open' });
    trigger.focus();
    view.rerender(<NavigationProbe selection="selected" ready={false} />);

    // jsdom cannot blur an already disabled button; simulate the browser's focus loss first.
    trigger.blur();
    trigger.setAttribute('disabled', '');
    expect(trigger.isConnected).toBe(true);
    expect(document.activeElement).toBe(document.body);

    view.rerender(<NavigationProbe selection="selected" ready />);
    const detail = screen.getByTestId('detail');
    await waitFor(() => expect(document.activeElement).toBe(detail));
  });

  it('still navigates when the original trigger was replaced and focus fell to body', async () => {
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      const view = render(<NavigationProbe selection="" ready />);
      screen.getByRole('button', { name: 'Open' }).focus();
      view.rerender(<NavigationProbe selection="selected" ready={false} />);
      view.rerender(<NavigationProbe selection="selected" ready={false} showTrigger={false} />);
      document.body.focus();
      expect(document.activeElement).toBe(document.body);

      view.rerender(<NavigationProbe selection="selected" ready showTrigger={false} />);
      const detail = await screen.findByTestId('detail');
      await waitFor(() => expect(document.activeElement).toBe(detail));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('respects a new focus target while the returning list is still loading', async () => {
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      const view = render(<NavigationProbe selection="" ready />);
      screen.getByRole('button', { name: 'Open' }).focus();
      view.rerender(<NavigationProbe selection="selected" ready />);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('detail')));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      view.rerender(<NavigationProbe selection="" ready={false} />);
      const other = screen.getByRole('textbox', { name: 'Other focus target' });
      other.focus();
      view.rerender(<NavigationProbe selection="" ready />);
      await waitFor(() => expect(document.activeElement).toBe(other));
      view.rerender(<NavigationProbe selection="" ready={false} />);
      view.rerender(<NavigationProbe selection="" ready />);
      expect(document.activeElement).toBe(other);
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });
});
