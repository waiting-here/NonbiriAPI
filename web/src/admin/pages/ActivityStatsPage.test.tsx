import { act, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import type { Period, Report } from '../features/audience/report';
import { adminKeys } from '../data';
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

async function openStatistics(
  serve: (params: URLSearchParams) => Response | Promise<Response>,
  route = '/activity-stats?any=bluewhale&from=2026-12-02&through=2026-12-02',
) {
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
      return serve(u.searchParams);
    }),
  );
  const view = await renderWithProviders(<ActivityStatsPage />, {
    station: 'admin',
    locale: 'zh',
    route,
  });
  expect(await screen.findByText('上期记录不全')).toBeVisible();
  return { view, reads };
}

function withFailedChange(params: URLSearchParams) {
  if (params.get('any') === 'personal')
    return Response.json(
      { error: { code: 'service_unavailable', message: 'Timed out' } },
      { status: 503 },
    );
  return Response.json(sample);
}

it('never compares against a five-minute opening day or follows stale links after a failed filter', async () => {
  const { view, reads } = await openStatistics(withFailedChange);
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

it('keeps a date change, a group and a trend interval selected in one render', async () => {
  const { reads } = await openStatistics(() => Response.json(sample));
  const week = screen.getByRole('radio', { name: '按周' });
  const group = screen.getByRole('button', { name: '调用过接口' });
  const range = screen.getByRole('button', { name: '近 7 天' });
  act(() => {
    week.click();
    group.click();
    range.click();
  });
  await waitFor(() => expect(reads.at(-1)?.searchParams.get('through')).toBe('2026-12-03'));
  const params = reads.at(-1)!.searchParams;
  expect(params.get('from')).toBe('2026-11-27');
  expect(params.getAll('any')).toEqual(['personal']);
  expect(params.get('grain')).toBe('week');
});

it('composes follow-up edits on the visible report when replacing it failed', async () => {
  const { view, reads } = await openStatistics(withFailedChange);
  await view.user.click(screen.getByRole('button', { name: '调用过接口' }));
  await screen.findByText(/这里显示上次查询的清理记录/);
  const week = screen.getByRole('radio', { name: '按周' });
  const range = screen.getByRole('button', { name: '近 7 天' });
  act(() => {
    range.click();
    week.click();
  });
  await waitFor(() => expect(reads.at(-1)?.searchParams.get('grain')).toBe('week'));
  const params = reads.at(-1)!.searchParams;
  expect(params.getAll('any')).toEqual(['bluewhale']);
  expect(params.get('from')).toBe('2026-11-27');
  expect(params.get('through')).toBe('2026-12-03');
});

it.each(['pending', 'failed'] as const)(
  'advances the visible report across site midnight while a change is %s',
  async (phase) => {
    const base = Date.parse('2027-01-15T11:30:00Z');
    const now = vi.spyOn(Date, 'now').mockReturnValue(base);
    let finish!: (reply: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    try {
      const { view, reads } = await openStatistics((params) => {
        if (params.get('any') === 'personal') {
          if (phase === 'pending') return pending;
          return withFailedChange(params);
        }
        return Response.json({
          ...sample,
          offset_minutes: 480,
          now: Date.parse('2026-12-03T15:59:59Z') / 1000,
        });
      });
      await view.user.click(screen.getByRole('button', { name: '调用过接口' }));
      await waitFor(() => expect(reads.at(-1)?.searchParams.get('any')).toBe('personal'));
      if (phase === 'failed') await screen.findByRole('button', { name: '重试' });
      now.mockReturnValue(base + 5000);
      await view.user.click(screen.getByRole('button', { name: '今天' }));
      await waitFor(() => expect(reads.length).toBeGreaterThanOrEqual(3));
      const params = reads.at(-1)!.searchParams;
      expect(params.get('from')).toBe('2026-12-04');
      expect(params.get('through')).toBe('2026-12-04');
      expect(params.get('any')).toBe(phase === 'failed' ? 'bluewhale' : 'personal');
    } finally {
      now.mockRestore();
      finish(Response.json(sample));
    }
  },
);

it('does not carry a previous administrator report into a new session', async () => {
  let first = true;
  const { view, reads } = await openStatistics(() => {
    if (!first)
      return Response.json(
        { error: { code: 'service_unavailable', message: 'Try again' } },
        { status: 503 },
      );
    first = false;
    return Response.json(sample);
  });
  act(() => {
    view.queryClient.setQueryData(adminKeys.session, { admin: { username: 'another-admin' } });
  });
  await waitFor(() => expect(reads).toHaveLength(2));
  await screen.findByRole('button', { name: '重试' });
  expect(screen.queryByText('上期记录不全')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '今天' })).not.toBeInTheDocument();
});

it('focuses the cleanup section only once a linked report is ready', async () => {
  await openStatistics(() => Response.json(sample), '/activity-stats#cleanup');
  await waitFor(() => expect(document.getElementById('cleanup')).toHaveFocus());
});
