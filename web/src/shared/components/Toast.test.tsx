import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Profiler } from 'react';
import { ToastProvider, useOptionalToast, ToastViewport } from './Toast';

afterEach(() => vi.useRealTimers());
describe('toast reading time', () => {
  it('allows five seconds and preserves remaining time while hovered or focused', () => {
    vi.useFakeTimers();
    const dismiss = vi.fn();
    render(<ToastViewport toasts={[{ id: 'one', message: 'Saved' }]} onDismiss={dismiss} />);
    const toast = screen.getByRole('status');
    act(() => vi.advanceTimersByTime(4_000));
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.pointerEnter(toast);
    act(() => vi.advanceTimersByTime(10_000));
    fireEvent.focus(screen.getByRole('button'));
    fireEvent.pointerLeave(toast);
    act(() => vi.advanceTimersByTime(10_000));
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.blur(screen.getByRole('button'), { relatedTarget: document.body });
    act(() => vi.advanceTimersByTime(999));
    expect(dismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(dismiss).toHaveBeenCalledExactlyOnceWith('one');
  });
  it('keeps errors until explicit acknowledgement and avoids nested live regions', () => {
    vi.useFakeTimers();
    const dismiss = vi.fn();
    render(
      <ToastViewport
        toasts={[{ id: 'error', message: 'Failed', tone: 'error' }]}
        onDismiss={dismiss}
      />,
    );
    act(() => vi.advanceTimersByTime(60_000));
    expect(dismiss).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').parentElement).not.toHaveAttribute('aria-live');
    fireEvent.click(screen.getByRole('button'));
    expect(dismiss).toHaveBeenCalledExactlyOnceWith('error');
  });
});

it('keeps an unacknowledged error and avoids committing action-only consumers for toast updates', () => {
  const commits = vi.fn();
  function Controls() {
    const toast = useOptionalToast()!;
    return (
      <Profiler id="action-subscriber" onRender={commits}>
        <button onClick={() => toast.push({ tone: 'error', message: 'Write failed' })}>Fail</button>
        <button onClick={() => toast.push({ message: 'Info' })}>Notify</button>
      </Profiler>
    );
  }
  render(
    <ToastProvider>
      <Controls />
    </ToastProvider>,
  );
  const baseline = commits.mock.calls.length;
  fireEvent.click(screen.getByText('Fail'));
  for (let index = 0; index < 6; index++) fireEvent.click(screen.getByText('Notify'));
  expect(screen.getByRole('alert')).toHaveTextContent('Write failed');
  expect(commits.mock.calls.length).toBe(baseline);
});

it('shows new feedback before older messages without acknowledging persistent errors', () => {
  vi.useFakeTimers();
  function Controls() {
    const toast = useOptionalToast()!;
    return (
      <>
        <button onClick={() => toast.push({ tone: 'error', message: 'Failed' })}>Fail</button>
        <button onClick={() => toast.push({ tone: 'success', message: 'Saved' })}>Save</button>
        <button onClick={() => toast.push({ message: 'Another message' })}>Next</button>
      </>
    );
  }
  const view = render(
    <ToastProvider>
      <Controls />
    </ToastProvider>,
  );
  for (let i = 0; i < 4; i++) fireEvent.click(screen.getByText('Fail'));
  fireEvent.click(screen.getByText('Save'));
  expect(screen.getAllByRole('alert')).toHaveLength(4);
  expect(view.container.querySelector('.nb-toast')).toHaveTextContent('Saved');
  fireEvent.click(screen.getByText('Next'));
  expect(screen.queryByText('Saved')).not.toBeInTheDocument();
  expect(view.container.querySelector('.nb-toast')).toHaveTextContent('Another message');
  act(() => vi.advanceTimersByTime(5_000));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getAllByRole('alert')).toHaveLength(4);
});

it('moves keyboard focus within the stack without redirecting pointer clicks', () => {
  const dismiss = vi.fn();
  render(
    <ToastViewport
      toasts={[
        { id: 'newer', message: 'Ready', durationMs: null },
        { id: 'older', message: 'Keep this notice', tone: 'error' },
      ]}
      onDismiss={dismiss}
    />,
  );
  const [first, last] = screen.getAllByRole('button');
  act(() => first!.focus());
  fireEvent.click(first!, { detail: 1 });
  expect(first).toHaveFocus();
  fireEvent.click(first!, { detail: 0 });
  expect(last).toHaveFocus();
  fireEvent.click(last!, { detail: 0 });
  expect(first).toHaveFocus();
  expect(dismiss.mock.calls).toEqual([['newer'], ['newer'], ['older']]);
});
