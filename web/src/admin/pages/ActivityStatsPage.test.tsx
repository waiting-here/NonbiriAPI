import { screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import type { Period, Report } from '../features/audience/report';
import { ActivityStatsPage } from './ActivityStatsPage';

const day: Period = {
  from: '2026-12-02',
  through: '2026-12-02',
  days: 1,
  observed: 1,
  active: 15,
  current: 14,
};
const earlier = { ...day, from: '2026-12-01', through: '2026-12-01', active: 1 };
const action = {
  key: 'bluewhale',
  group: 'games',
  day: 15,
  week: 15,
  month: 16,
  period: 15,
  matching: 15,
};
const runs = { decay: 2, protection: 0, no_charge: 1 };
const sample: Report = {
  now: Date.parse('2026-12-03T00:00:00Z') / 1000,
  started_at: Date.parse('2026-12-01T23:55:00Z') / 1000,
  offset_minutes: 0,
  registered: 24576,
  today: '2026-12-03',
  earliest: '2025-10-30',
  grain: 'day',
  day,
  period: day,
  previous: earlier,
  week: { ...day, days: 7, observed: 2, from: '2026-11-26' },
  month: { ...day, days: 30, observed: 2, from: '2026-11-03' },
  trend: [day],
  categories: [action, { ...action, key: 'personal', group: 'api' }],
  groups: [{ ...action, key: 'games' }],
  filter: { any: [['bluewhale']], without: [] },
  cleanup: {
    ...runs,
    people: 2,
    protected_now: 0,
    general_milli: '0',
    game_milli: '3000',
    trend: [runs],
  },
};

it('never compares against a five-minute opening day or follows stale links after a failed filter', async () => {
  const reads: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (u.pathname.endsWith('/session'))
        return Response.json({ admin: { username: 'stats-admin' } });
      if (!u.pathname.endsWith('/activity-stats')) throw Error(u.pathname);
      reads.push(u);
      if (u.searchParams.get('any') === 'personal')
        return Response.json(
          { error: { code: 'service_unavailable', message: 'Timed out' } },
          { status: 503 },
        );
      return Response.json(sample);
    }),
  );
  const view = await renderWithProviders(<ActivityStatsPage />, {
    station: 'admin',
    locale: 'zh',
    route: '/activity-stats?any=bluewhale&from=2026-12-02&through=2026-12-02',
  });
  expect(await screen.findByText('上期记录不全')).toBeVisible();
  expect(screen.getByText(/从 2026-12-01 23:55 开始记录/)).toBeVisible();
  expect(screen.queryByText('+14')).toBeNull();
  expect(screen.getByRole('link', { name: /扣减游戏悠哉积分/ })).toHaveAttribute(
    'href',
    expect.stringContaining('asset=game'),
  );
  await view.user.click(screen.getByRole('button', { name: '调用过接口' }));
  await screen.findByText(/这里显示上次查询的清理记录/);
  expect(screen.queryByRole('link', { name: /扣减游戏悠哉积分/ })).toBeNull();
  await view.user.click(screen.getByRole('button', { name: '今天' }));
  await waitFor(() => expect(reads.at(-1)?.searchParams.get('through')).toBe('2026-12-03'));
  expect(reads.at(-1)?.searchParams.get('any')).toBe('bluewhale');
});
