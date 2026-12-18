import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CopyValue } from './CopyValue';
import { LogDetailPanel } from './log/LogDetailPanel';
import { RawErrorViewer } from '@shared/observability/RequestDiagnostics';
import type { ErrorBody } from '@shared/observability/api';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
function clipboard() {
  const write = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
  const fallback = vi.fn(() => false);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: write },
  });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: fallback });
  return { write, fallback };
}
afterEach(() => {
  vi.useRealTimers();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (originalCommand) Object.defineProperty(document, 'execCommand', originalCommand);
  else Reflect.deleteProperty(document, 'execCommand');
});
function pending() {
  let resolve!: () => void;
  let reject!: () => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = () => fail(new Error('denied'));
  });
  return { promise, resolve, reject };
}
const click = async (button: HTMLElement) =>
  act(async () => {
    fireEvent.click(button);
  });

it('keeps only the newest outcome and restarts the reading time on a repeat copy', async () => {
  vi.useFakeTimers();
  const { write, fallback } = clipboard();
  const first = pending();
  write.mockReturnValueOnce(first.promise);
  render(<CopyValue value="model" label="Model" />);
  const button = screen.getByRole('button');
  fireEvent.click(button);
  await click(button);
  await act(async () => first.reject());
  expect(fallback).not.toHaveBeenCalled();
  expect(button).toHaveTextContent('common.copied');
  act(() => vi.advanceTimersByTime(2400));
  await click(button);
  act(() => vi.advanceTimersByTime(2499));
  expect(button).toHaveTextContent('common.copied');
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('never runs a late fallback over the copy from a different control', async () => {
  const { write, fallback } = clipboard();
  const first = pending();
  write.mockReturnValueOnce(first.promise);
  render(
    <>
      <CopyValue value="old" label="A" />
      <CopyValue value="new" label="B" />
    </>,
  );
  const [a, b] = screen.getAllByRole('button');
  fireEvent.click(a);
  await click(b);
  await act(async () => first.reject());
  expect(fallback).not.toHaveBeenCalled();
  expect(b).toHaveTextContent('common.copied');
});

it('offers the same summary on failure, keeps keyboard focus and retires it on success', async () => {
  const { write, fallback } = clipboard();
  write.mockRejectedValueOnce(new Error('denied'));
  const text = 'request 1\nattempt 20';
  render(<LogDetailPanel fields={[]} diagnostics={{ label: 'Request', text }} />);
  const button = screen.getByRole('button', { name: 'logs.copyVisibleSummary' });
  button.focus();
  await click(button);
  expect(button).toHaveFocus();
  expect(fallback).toHaveBeenCalledWith('copy');
  expect(screen.getByRole('status')).toHaveTextContent('common.copyFailed');
  const manual = screen.getByRole('textbox', { name: 'logs.copyVisibleSummary' });
  expect(manual).toHaveAttribute('readonly');
  expect(manual).toHaveValue(text);
  await click(button);
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(button).toHaveTextContent('common.copied');
  expect(write.mock.calls).toEqual([[text], [text]]);
});

it('does not report success after switching away and back to an attempts page', async () => {
  const { write } = clipboard();
  const first = pending();
  write.mockReturnValueOnce(first.promise);
  const page = (text: string) => (
    <LogDetailPanel fields={[]} diagnostics={{ label: 'Request', text }} />
  );
  const view = render(page('first'));
  fireEvent.click(screen.getByRole('button', { name: 'logs.copyVisibleSummary' }));
  view.rerender(page('second'));
  view.rerender(page('first'));
  await act(async () => first.resolve());
  expect(screen.getByRole('button', { name: 'logs.copyVisibleSummary' })).toBeVisible();
  expect(screen.queryByText('common.copied')).toBeNull();
});

it('retains a failed summary for manual copying only while that page is current', async () => {
  vi.useFakeTimers();
  const { write } = clipboard();
  write.mockRejectedValueOnce(new Error('denied'));
  const page = (text: string) => (
    <LogDetailPanel fields={[]} diagnostics={{ label: 'Request', text }} />
  );
  const view = render(page('first'));
  await click(screen.getByRole('button', { name: 'logs.copyVisibleSummary' }));
  act(() => vi.advanceTimersByTime(10_000));
  expect(screen.getByRole('textbox')).toHaveValue('first');
  view.rerender(page('second'));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByText('common.copyFailed')).toBeNull();
});

it('ignores delayed responses after changing the diagnostic text or leaving the viewer', async () => {
  const { write, fallback } = clipboard();
  const first = pending(),
    second = pending();
  write.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const body = (raw: string) => (
    <RawErrorViewer
      body={
        { body: raw, encoding: 'utf-8', bytes_saved: raw.length, truncated: false } as ErrorBody
      }
    />
  );
  const view = render(body('first'));
  fireEvent.click(screen.getByRole('button', { name: 'common.diagnostics.copyText' }));
  view.rerender(body('second'));
  await act(async () => first.resolve());
  expect(screen.queryByText('common.diagnostics.copied')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'common.diagnostics.copyText' }));
  expect(write.mock.calls).toEqual([['first'], ['second']]);
  view.unmount();
  await act(async () => second.reject());
  expect(fallback).not.toHaveBeenCalled();
});
