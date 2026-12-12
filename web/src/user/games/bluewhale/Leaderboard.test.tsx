import { focusManager } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { BluewhalePage } from './BluewhalePage';
import { HarborLeaderboard } from './Leaderboard';
import {
  formatElapsedSeconds,
  type BoardRow,
  type BoardResponse,
  type BoardWindow,
  type Voyage,
} from './platform';
import type { Mode } from './harbor/content';

const api = vi.hoisted(() => ({ gameRequest: vi.fn() }));

vi.mock('../common/request', async (original) => ({
  ...(await original<typeof import('../common/request')>()),
  gameRequest: api.gameRequest,
}));

vi.mock('../../data', () => ({
  useUserSession: () => ({ data: { user: { id: '7', game_profile_public: false } } }),
  userKeys: { session: ['user', 'session'], me: ['user', 'me'] },
}));

vi.mock('../common/GamePrivacyControl', () => ({
  GamePrivacyControl: () => null,
}));

vi.mock('../common/snapshot', async (original) => ({
  ...(await original<typeof import('../common/snapshot')>()),
  useGamesSnapshot: () => ({
    data: {
      balance: '100',
      gameBalance: '50',
      gamesEnabled: true,
      bluewhale: {
        enabled: true,
        available: true,
        price: '5',
        express_first_cleared: false,
        express_first_clear_reward: '1000',
        express_first_clear_reward_a1: '200',
        express_first_clear_reward_a4: '600',
        express_first_clear_reward_a8: '1000',
        express_first_clear_reward_a11: '1000',
        express_first_clear_reward_a14: '1000',
        express_first_clear_reward_a17: '1000',
        voyage_first_clear_reward: '5000',
        voyage_first_clear_reward_a1: '1000',
        voyage_first_clear_reward_a4: '3000',
        voyage_first_clear_reward_a8: '5000',
        voyage_first_clear_reward_a11: '5000',
        voyage_first_clear_reward_a14: '5000',
        voyage_first_clear_reward_a17: '5000',
        endless_first_clear_reward: '1000',
        endless_first_clear_reward_a1: '200',
        endless_first_clear_reward_a4: '600',
        endless_first_clear_reward_a8: '1000',
        endless_first_clear_reward_a11: '1000',
        endless_first_clear_reward_a14: '1000',
        endless_first_clear_reward_a17: '1000',
        bossrush_first_clear_reward: '500',
        escort_first_clear_reward: '1500',
        voyage_first_cleared: false,
      },
    },
    error: null,
    refetch: vi.fn(),
  }),
}));

function boardPayload(
  mode: Mode,
  window: BoardWindow,
  overrides: Partial<BoardResponse> = {},
): BoardResponse {
  return { as_of: 1800000000, mode, window, rows: [], me: null, ...overrides };
}
afterEach(() => {
  api.gameRequest.mockReset();
});
describe('Overflow Harbor qualifying runs', () => {
  it('keeps whole seconds for voyage summaries and hundredths for rankings', () => {
    expect(formatElapsedSeconds(0)).toBe('00:00');
    expect(formatElapsedSeconds(3665)).toBe('61:05');
  });
  it('keeps ties, the outside player and the live marker with the fields for each run', async () => {
    const urls: string[] = [];
    api.gameRequest.mockImplementation(async (url: string) => {
      urls.push(url);
      const params = new URL(url, 'http://user.test').searchParams;
      const mode = params.get('mode') as Mode;
      const window = params.get('window') as BoardWindow;
      const row: BoardRow = {
        mode,
        rank: '1',
        is_me: false,
        challenge: 6,
        progress: 9,
        overloads: 2,
        loss_tenths: 61,
        build: 'salvo',
        live: mode === 'endless' || mode === 'bossrush',
        elapsed_centis: 366514,
        score: 54321,
        identity: { kind: 'anonymous' },
      };
      return {
        data: boardPayload(mode, window, {
          rows: [
            row,
            { ...row, identity: { kind: 'public', display_name: 'Deckhand', avatar_url: null } },
          ],
          me: { ...row, is_me: true, score: 8542, rank: '21', elapsed_centis: 410044 },
        }),
      };
    });
    const { user } = await renderWithProviders(<HarborLeaderboard />, {
      station: 'user',
      locale: 'zh',
    });
    const table = await screen.findByRole('table');
    expect(urls[0]).toBe('/api/games/bluewhale/leaderboard?mode=express&window=7d');
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getAllByText('61:05.14')).toHaveLength(2);
    expect(within(table).getByText('匿名玩家 · 你')).toBeVisible();
    expect(within(table).getByText('8,542')).toBeVisible();
    expect(screen.queryByText('最高分榜')).not.toBeInTheDocument();
    await user.click(screen.getByText('无尽深潜'));
    expect(await screen.findAllByText('深潜中')).toHaveLength(3);
    expect(screen.getAllByText('第5班精英已清')).toHaveLength(3);
    await user.selectOptions(screen.getByRole('combobox', { name: '进阶等级' }), '0');
    await user.click(screen.getByText('近 30 天'));
    await waitFor(() => expect(urls.at(-1)).toMatch(/mode=endless&window=30d&challenge=0$/));
    await user.selectOptions(screen.getByRole('combobox', { name: '进阶等级' }), '20');
    await waitFor(() => expect(urls.at(-1)).toMatch(/mode=endless&window=30d&challenge=20$/));
    await user.click(screen.getByText('首领连战'));
    expect(await screen.findAllByText('连战中')).toHaveLength(3);
    expect(screen.getAllByText('弹幕')).toHaveLength(3);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    await user.click(screen.getByText('护航救援'));
    expect(await screen.findByText('过载次数')).toBeVisible();
    expect(screen.getAllByText('6.1')).toHaveLength(3);
    await user.click(screen.getByText('标准航次'));
    await user.click(screen.getByText('总榜'));
    await waitFor(() => expect(urls.at(-1)).toMatch(/mode=voyage&window=all$/));
  });
  it('opens the requested level from a result and can return to the same target', async () => {
    api.gameRequest.mockResolvedValue({ data: boardPayload('voyage', 'all') });
    const view = await renderWithProviders(
      <HarborLeaderboard target={{ mode: 'voyage', challenge: 20, window: 'all' }} />,
      { station: 'user', locale: 'en' },
    );
    expect(await screen.findByText('No qualifying runs match these filters.')).toBeVisible();
    expect(screen.getByRole('combobox')).toHaveValue('20');
    expect(api.gameRequest.mock.calls.at(-1)?.[0]).toMatch(/mode=voyage&window=all&challenge=20$/);
    await view.user.click(screen.getByText('Boss rush'));
    await view.user.click(screen.getByText('Last 7 days'));
    view.rerender(<HarborLeaderboard target={{ mode: 'voyage', challenge: 20, window: 'all' }} />);
    expect(screen.getByRole('combobox')).toHaveValue('20');
    expect(screen.getByRole('radio', { name: 'All time' })).toBeChecked();
  });
  it('suppresses focus refetches while paused and renders elapsed time and sealed status on BluewhalePage', async () => {
    let reads = 0;
    api.gameRequest.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/games/bluewhale/leaderboard')) {
        reads++;
        return { data: boardPayload('express', '7d') };
      }
      if (url === '/api/games/bluewhale/state') {
        const voyage: Voyage = {
          id: 'voyage-1',
          mode: 'express',
          seed: 42,
          status: 'sealed',
          score: 8800,
          elapsed_seconds: 190,
          sealed_at: 1_800_000_000,
          first_clear: false,
          reward: '0',
          first_clear_reward: '10',
          payment: { general: '0', game: '5' },
        };
        return {
          data: {
            current: null,
            sealed: [voyage],
            progress: { clears: {}, badges: [], claimed_badges: [] },
          },
        };
      }
      throw new Error('Unexpected gameRequest: ' + url);
    });

    const pausedView = await renderWithProviders(<HarborLeaderboard paused />, {
      station: 'user',
      locale: 'en',
    });

    expect(reads).toBe(0);
    pausedView.queryClient.invalidateQueries({
      queryKey: ['user', 'games', 'bluewhale', 'leaderboard'],
      refetchType: 'none',
    });
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(reads).toBe(0);
    await pausedView.user.selectOptions(screen.getByRole('combobox'), '20');
    expect(await screen.findByText('No qualifying runs match these filters.')).toBeVisible();
    expect(api.gameRequest.mock.calls.at(-1)?.[0]).toMatch(/mode=express&window=7d&challenge=20$/);
    await pausedView.queryClient.invalidateQueries({
      queryKey: ['user', 'games', 'bluewhale', 'leaderboard'],
      refetchType: 'none',
    });
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(reads).toBe(1);
    pausedView.unmount();

    await renderWithProviders(<BluewhalePage />, {
      station: 'user',
      locale: 'zh',
    });
    await waitFor(() =>
      expect(document.getElementById('harbor-last')).toHaveTextContent(
        '急速 A0 · 已封存 · 8800 分 · 用时 03:10 · 通用积分奖励 0 积分',
      ),
    );
  });
});

it('finds both retired slots on demand and recovers an old local recording beside the current A4 voyage', async () => {
  sessionStorage.setItem(
    'nb.bluewhale.voyage',
    JSON.stringify({ id: 'bw_' + 'A'.repeat(22), segment: 2, body: {} }),
  );
  const current = { id: 'live-voyage', mode: 'voyage', challenge: 4, status: 'playing' };
  const paid = {
    id: 'bw_' + 'A'.repeat(22),
    mode: 'express',
    challenge: 6,
    status: 'cancelled',
    created_at: 1799999000,
    terminal_at: 1800000000,
    closure_reason: 'rules_changed',
    payment: { game: '3', general: '2' },
  };
  const free = {
    ...paid,
    id: 'old-standard',
    mode: 'voyage',
    challenge: 9,
    payment: { game: '0', general: '0' },
  };
  const returned = {
    ...paid,
    mode: 'endless',
    status: 'returned',
    elapsed_centis: 64251,
    score: 3192,
    id: 'deep-return',
    standard: { score: 2400, reward: '7' },
  };
  let reads = 0;
  api.gameRequest.mockImplementation(async (url: string) => {
    if (url === '/api/games/bluewhale/state?pending_id=' + paid.id)
      return {
        data: {
          current,
          progress: { clears: {}, badges: [], claimed_badges: [] },
          sealed: [],
          pending_closure: { ...paid, status: 'cancelled' },
        },
      };
    if (url === '/api/games/bluewhale/rule-closures') {
      reads++;
      return { data: { items: [free, paid], next_cursor: 'later/page' } };
    }
    if (url === '/api/games/bluewhale/rule-closures?cursor=later%2Fpage') {
      reads++;
      return { data: { items: [returned], next_cursor: null } };
    }
    if (url.startsWith('/api/games/bluewhale/leaderboard'))
      return { data: boardPayload('express', '7d') };
    throw new Error('Unexpected gameRequest: ' + url);
  });
  const view = await renderWithProviders(<BluewhalePage />, { station: 'user', locale: 'zh' });
  try {
    const panel = await screen.findByRole('region', { name: '航次结案' });
    expect(document.getElementById('harbor-last')).toHaveTextContent('标准 A4 · 航行中');
    expect(within(panel).getByRole('status')).toHaveTextContent('急速 A6');
    expect(within(panel).getByRole('status')).toHaveTextContent(
      '游戏积分 3 积分 · 通用积分 2 积分',
    );
    expect(reads).toBe(0);
    await view.user.click(within(panel).getByText('规则更新记录'));
    const rows = await within(panel).findAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('标准 A9');
    expect(rows[0]).toHaveTextContent('免费门票，无需退款');
    expect(rows[1]).toHaveTextContent('急速 A6');
    expect(rows[1]).toHaveTextContent(
      '航行规则已更新。已退还门票 · 游戏积分 3 积分 · 通用积分 2 积分',
    );
    expect(reads).toBe(1);
    await view.user.click(within(panel).getByRole('button', { name: '查看更多' }));
    const last = await within(panel).findByText('无尽深潜 A6');
    expect(last.closest('li')).toHaveTextContent('10:42.51 · 3192 分');
    expect(last.closest('li')).not.toHaveTextContent('退款');
    expect(reads).toBe(2);
    expect(sessionStorage.getItem('nb.bluewhale.voyage')).toBeNull();
  } finally {
    sessionStorage.removeItem('nb.bluewhale.voyage');
  }
});
