import { act, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { ApiError, apiFetch } from '@shared/query/http';
import { QueryFeedback } from './QueryFeedback';
import { ErrorState, LoadingState } from './States';

afterEach(() => vi.useRealTimers());

it('announces retained results immediately and remains explicit during a long query', async () => {
  const view = await renderWithProviders(
    <QueryFeedback query={{ isFetching: false, data: [] }} />,
    { station: 'admin' },
  );
  vi.useFakeTimers();
  view.rerender(<QueryFeedback query={{ isFetching: true, data: [] }} />);
  expect(screen.getByRole('status')).toHaveTextContent('Updating results');
  expect(screen.getByRole('status')).toHaveTextContent('previous results');
  act(() => vi.advanceTimersByTime(8_000));
  expect(screen.getByRole('status')).toHaveTextContent('still running');
  view.rerender(<QueryFeedback query={{ isFetching: false, data: [] }} />);
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(<QueryFeedback query={{ isFetching: true, data: [] }} />);
  expect(screen.getByRole('status')).toHaveTextContent('Updating results');
});

it('keeps polling quiet while announcing changed-page placeholders', async () => {
  const view = await renderWithProviders(
    <QueryFeedback query={{ isFetching: true, data: [] }} quietRefetch />,
    { station: 'user' },
  );
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(
    <QueryFeedback query={{ isFetching: true, data: [], isPlaceholderData: true }} quietRefetch />,
  );
  expect(screen.getByRole('status')).toHaveTextContent('Updating results');
});

it('continues to explain an initial long load', async () => {
  const view = await renderWithProviders(<span />, { station: 'user' });
  vi.useFakeTimers();
  view.rerender(<LoadingState />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading');
  act(() => vi.advanceTimersByTime(8_000));
  expect(screen.getByRole('status')).toHaveTextContent('still running');
});

it.each(['user', 'admin'] as const)(
  'localizes missing HTTP details on the %s station and follows the language switch',
  async (station) => {
    const call = async (status: number) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response('<html>private-marker</html>', { status })),
      );
      try {
        return await apiFetch('/api/test').catch((error: unknown) => error);
      } finally {
        vi.unstubAllGlobals();
      }
    };
    const conflict = await call(409);
    const view = await renderWithProviders(<ErrorState error={conflict} />, {
      station,
      locale: 'zh',
    });
    const alert = () => screen.getByRole('alert');
    expect(alert()).toHaveTextContent('请求失败（HTTP 409）');
    expect(alert().textContent).toContain('HTTP\u00a0409');
    expect(alert()).not.toHaveTextContent('private-marker');
    view.rerender(<ErrorState error={await call(405)} />);
    expect(alert()).toHaveTextContent('不支持此请求方式（HTTP 405）');
    view.rerender(<ErrorState error={new ApiError('http_error', '此筛选项目已变更。', 409)} />);
    expect(alert()).toHaveTextContent('此筛选项目已变更。');
    view.rerender(<ErrorState error={conflict} />);
    await act(async () => {
      await view.i18n.changeLanguage('en');
    });
    expect(alert()).toHaveTextContent('Request failed (HTTP 409).');
    expect(alert().textContent).toContain('HTTP\u00a0409');
  },
);

it('localizes insufficient funds without replacing genuine permission errors', async () => {
  const view = await renderWithProviders(
    <ErrorState error={new ApiError('insufficient_credits', 'opaque server message', 403)} />,
    { station: 'user' },
  );
  expect(screen.getByRole('alert')).toHaveTextContent('not enough available balance');
  expect(screen.getByRole('alert')).not.toHaveTextContent('not allowed');
  view.rerender(<ErrorState error={new ApiError('forbidden', 'opaque server message', 403)} />);
  expect(screen.getByRole('alert')).toHaveTextContent('not allowed');
});

it('identifies the previous result after a failed replacement query', async () => {
  await renderWithProviders(
    <QueryFeedback
      query={{
        isFetching: false,
        data: ['saved result'],
        error: new ApiError('service_unavailable', 'Timed out', 503),
        retained: true,
      }}
    />,
    { station: 'user' },
  );
  expect(screen.getByRole('status')).toHaveTextContent('query failed');
  expect(screen.getByRole('status')).toHaveTextContent('previous results');
});
