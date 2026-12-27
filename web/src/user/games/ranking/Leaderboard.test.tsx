import { act, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { Leaderboard } from './Leaderboard';

const api = vi.hoisted(() => ({ loadRanking: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  ...api,
}));
vi.mock('../../data', () => ({
  useUserSession: () => ({ data: { user: { id: '1', charity_profile_public: false } } }),
  userKeys: { session: ['user', 'session'], me: ['user', 'me'] },
}));

it('keeps each refresh action tied to its own board when switching languages', async () => {
  api.loadRanking.mockResolvedValue({
    asOf: 1800000000,
    statisticsStart: 1700000000,
    window: '7d',
    rows: [],
    me: null,
    rebuildStatus: null,
  });
  const view = await renderWithProviders(
    <>
      <Leaderboard board="game_charity" />
      <Leaderboard board="game_net_profit" />
    </>,
    { station: 'user', locale: 'en' },
  );
  const charity = await screen.findByRole('button', { name: 'Refresh Game Charity' });
  const fortune = await screen.findByRole('button', { name: 'Refresh Game fortune' });
  await act(async () => {
    await view.i18n.changeLanguage('zh');
  });
  expect(charity).toHaveAccessibleName(/刷新\s*游戏\s*慈善榜/);
  expect(fortune).toHaveAccessibleName(/刷新\s*游戏\s*暴富榜/);
  await view.user.click(fortune);
  expect(api.loadRanking).toHaveBeenLastCalledWith(
    'game_net_profit',
    '7d',
    '1',
    expect.any(AbortSignal),
  );
});

it.each(['1', '2'])(
  'offers charity pagination only when another page exists (%s pages)',
  async (pages) => {
    api.loadRanking.mockResolvedValue({
      asOf: 1800000000,
      statisticsStart: 1700000000,
      window: 'history',
      rows: [],
      me: null,
      rebuildStatus: null,
      pagination: {
        page: '1',
        total_pages: pages,
        total_items: pages === '1' ? '0' : '21',
        page_size: 20,
      },
    });
    const view = await renderWithProviders(<Leaderboard board="charity" />, {
      station: 'user',
      locale: 'en',
    });
    await screen.findByText('No qualifying rankings yet.');
    if (pages === '1') {
      expect(
        screen.queryByRole('navigation', { name: 'Charity leaderboard pages' }),
      ).not.toBeInTheDocument();
    } else {
      await view.user.click(screen.getByRole('button', { name: 'Next' }));
      expect(api.loadRanking).toHaveBeenLastCalledWith(
        'charity',
        'history',
        '2',
        expect.any(AbortSignal),
      );
    }
  },
);
