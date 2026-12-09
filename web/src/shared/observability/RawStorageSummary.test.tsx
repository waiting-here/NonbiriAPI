import { screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { RawStorageSummary } from './RawStorageSummary';

afterEach(() => vi.unstubAllGlobals());

it('separates raw errors and headers, keeps sub-KiB space visible, and hides settings from stewards', async () => {
  const raw = {
    budget_bytes: 2097152,
    used_bytes: 0,
    capacity_omissions: 0,
    unavailable: 0,
    current_missing: 0,
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        ...raw,
        headers: {
          budget_bytes: 1048576,
          used_bytes: 1048538,
          remaining_bytes: 38,
          near_limit: true,
        },
      }),
    )
    .mockResolvedValueOnce(Response.json({ ...raw, headers_unavailable: true }));
  vi.stubGlobal('fetch', fetcher);
  const view = await renderWithProviders(<RawStorageSummary role="steward" accountID="member" />, {
    station: 'user',
    role: 'level5',
    locale: 'zh',
  });
  expect(await screen.findByText(/剩余 38 B/)).toBeVisible();
  expect(screen.getByText(/已用至少 90%/)).toBeVisible();
  expect(screen.queryByText('查看容量设置')).toBeNull();
  expect(fetcher.mock.calls[0][0]).toContain('/api/steward/logs/diagnostic-capacity');
  await view.user.click(screen.getByRole('button', { name: '刷新用量' }));
  expect(await screen.findByText(/部分存储用量/)).toBeVisible();
  expect(screen.getByText(/历史累计 0 条未保存/)).toBeVisible();
});
