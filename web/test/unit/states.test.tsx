import { describe, expect, test } from 'vitest';
import { ApiError } from '../../src/shared/query/http';
import { ErrorState } from '../../src/shared/components/States';
import { renderWithProviders } from './support';

describe('shared error state', () => {
  test('preserves a specific rate limit and localizes an uninformative 429', async () => {
    const view = await renderWithProviders(
      <ErrorState
        error={new ApiError('rate_limited', '这个服务每分钟只能刷新一次，请在 20 秒后再试。', 429)}
      />,
      { station: 'user', locale: 'zh' },
    );
    expect(view.getByRole('alert')).toHaveTextContent('每分钟只能刷新一次，请在 20 秒后再试');
    view.rerender(
      <ErrorState
        error={
          new ApiError('rate_limited', 'Too many requests. Try again later.', 429, {
            diag: 'raw diagnostic',
          })
        }
      />,
    );
    expect(view.getByRole('alert')).toHaveTextContent('请求过于频繁，请稍后重试。');
    expect(view.queryByText(/raw diagnostic/)).not.toBeInTheDocument();
  });
  test('does not expose diagnostic wire fields unless an authorized detail is supplied', async () => {
    const diagnostic = 'upstream-internal-diagnostic-marker';
    const rendered = await renderWithProviders(
      <ErrorState
        error={new ApiError('internal', 'Safe public message.', 500, { diag: diagnostic })}
      />,
      { station: 'user' },
    );

    expect(rendered.queryByText(diagnostic)).not.toBeInTheDocument();
    expect(rendered.queryByText('Safe public message.')).toBeInTheDocument();
  });
});
