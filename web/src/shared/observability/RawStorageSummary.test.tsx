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
  const headers = await screen.findByText(/剩余 38 B/);
  expect(headers).toBeVisible();
  expect(headers.textContent).toContain('1024.0\u00a0KiB / 1\u00a0MiB，剩余 38\u00a0B');
  expect(screen.getByText(/已用至少 90%/)).toBeVisible();
  expect(screen.queryByText('查看容量设置')).toBeNull();
  expect(fetcher.mock.calls[0][0]).toContain('/api/steward/logs/diagnostic-capacity');
  await view.user.click(screen.getByRole('button', { name: '刷新用量' }));
  expect(await screen.findByText(/部分存储用量/)).toBeVisible();
  const storage = screen.getByText(/历史累计 0 条未保存/);
  expect(storage).toBeVisible();
  expect(storage.textContent).toContain('2\u00a0MiB · 历史累计 0\u00a0条');
});

it('keeps fractional header sizes and their units together before the warning threshold', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(
    Response.json({
      budget_bytes: 2097152,
      used_bytes: 0,
      capacity_omissions: 0,
      unavailable: 0,
      current_missing: 0,
      headers: {
        budget_bytes: 2097152,
        used_bytes: 1280,
        remaining_bytes: 2095872,
        near_limit: false,
      },
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  await renderWithProviders(<RawStorageSummary role="admin" accountID="admin" />, {
    station: 'admin',
    role: 'admin',
    locale: 'en',
  });
  const headers = await screen.findByText(/Request and response headers use/);
  expect(headers.textContent).toBe(
    'Request and response headers use 1.3\u00a0KiB of 2\u00a0MiB · 2\u00a0MiB left',
  );
  expect(screen.getByText(/bodies omitted/).textContent).toContain('2\u00a0MiB used');
  expect(screen.queryByRole('link', { name: 'View storage settings' })).toBeNull();
});

it('reads missing records only when opened and filters them to the available period', async () => {
  const fetcher = vi.fn().mockImplementation(async (path: string) => {
    if (path.includes('/diagnostic-capacity'))
      return Response.json({
        budget_bytes: 2097152,
        used_bytes: 1000,
        capacity_omissions: 2,
        unavailable: 0,
        current_missing: 1,
      });
    return Response.json({
      data: [],
      next_before: null,
      from: 1800000001 - 30 * 86400,
      to: 1800000001,
    });
  });
  vi.stubGlobal('fetch', fetcher);
  const view = await renderWithProviders(<RawStorageSummary role="steward" accountID="member" />, {
    station: 'user',
    role: 'level5',
    locale: 'zh',
  });
  await view.user.click(await screen.findByText('错误原文存储'));
  expect(fetcher).toHaveBeenCalledTimes(1);
  await view.user.click(screen.getByRole('button', { name: '查看未保存记录' }));
  await screen.findByText('没有符合条件的诊断。', {}, { timeout: 4000 });
  const query = new URL(fetcher.mock.calls[1][0], 'https://example.test');
  expect(query.pathname).toBe('/api/steward/diagnostics');
  expect(query.searchParams.get('lookback_hours')).toBe('720');
  expect(query.searchParams.get('storage')).toBe('missing');
  await view.user.click(screen.getByRole('button', { name: '收起未保存记录' }));
  expect(screen.queryByText('未保存的错误原文')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
