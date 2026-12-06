import { focusManager } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { BluewhalePage } from './BluewhalePage';
import { HarborLeaderboard } from './Leaderboard';
import {
  formatElapsedSeconds,
  type BoardKind,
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
        express_first_clear_reward: '10',
        voyage_first_cleared: false,
        voyage_first_clear_reward: '25',
      },
    },
    error: null,
    refetch: vi.fn(),
  }),
}));

function boardPayload(
  mode: Mode,
  board: BoardKind,
  window: BoardWindow,
  overrides: Partial<BoardResponse> = {},
): BoardResponse {
  return {
    as_of: 1_800_000_000,
    mode,
    board,
    window,
    rows: [],
    me: null,
    ...overrides,
  };
}

afterEach(() => {
  api.gameRequest.mockReset();
});

describe('Overflow Harbor dual leaderboards and elapsed time', () => {
  it('formats whole seconds as MM:SS including runs longer than an hour', () => {
    expect(formatElapsedSeconds(0)).toBe('00:00');
    expect(formatElapsedSeconds(190)).toBe('03:10');
    expect(formatElapsedSeconds(3665)).toBe('61:05');
  });

  it('defaults to express speedrun over 7 days, appends out-of-top self row, and switches mode/board/window', async () => {
    const urls: string[] = [];
    api.gameRequest.mockImplementation(async (url: string) => {
      urls.push(url);
      const parsed = new URL(url, 'http://user.test');
      const mode = (parsed.searchParams.get('mode') ?? 'express') as Mode;
      const board = (parsed.searchParams.get('board') ?? 'speedrun') as BoardKind;
      const window = (parsed.searchParams.get('window') ?? '7d') as BoardWindow;
      if (mode === 'express' && board === 'speedrun' && window === '7d') {
        return {
          data: boardPayload(mode, board, window, {
            rows: [
              {
                rank: '1',
                score: 12800,
                elapsed_seconds: 190,
                achieved_at: 1_800_000_000,
                is_me: false,
                identity: { kind: 'public', display_name: 'FastWhale', avatar_url: null },
              },
            ],
            me: {
              rank: '42',
              score: 9600,
              elapsed_seconds: 3665,
              achieved_at: 1_799_999_000,
              is_me: true,
              identity: { kind: 'anonymous' },
            },
          }),
        };
      }
      if (mode === 'express' && board === 'score' && window === '30d') {
        return {
          data: boardPayload(mode, board, window, {
            rows: [
              {
                rank: '1',
                score: 54321,
                elapsed_seconds: 400,
                achieved_at: 1_800_000_000,
                is_me: true,
                identity: { kind: 'anonymous' },
              },
            ],
            me: {
              rank: '1',
              score: 54321,
              elapsed_seconds: 400,
              achieved_at: 1_800_000_000,
              is_me: true,
              identity: { kind: 'anonymous' },
            },
          }),
        };
      }
      return { data: boardPayload(mode, board, window) };
    });

    const view = await renderWithProviders(<HarborLeaderboard />, {
      station: 'user',
      locale: 'zh',
    });

    expect(await screen.findByText('FastWhale')).toBeVisible();
    expect(urls[0]).toBe('/api/games/bluewhale/leaderboard?mode=express&board=speedrun&window=7d');

    const table = screen.getByRole('table', { name: '溢出港排行榜' });
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(headers).toEqual(['排名', '玩家', '通关用时', '分数']);
    expect(within(table).getByText('03:10')).toBeVisible();
    expect(within(table).getByText('12,800')).toBeVisible();
    expect(within(table).getByText('61:05')).toBeVisible();
    expect(within(table).getByText('9,600')).toBeVisible();
    expect(within(table).getAllByRole('row')).toHaveLength(3);

    await view.user.click(
      within(screen.getByRole('radiogroup', { name: '时间范围' })).getByText('最近 30 天'),
    );
    expect(await screen.findByText('该时间范围内还没有通关记录。')).toBeVisible();

    await view.user.click(
      within(screen.getByRole('radiogroup', { name: '榜单' })).getByText('最高分榜'),
    );
    const scoreTable = await screen.findByRole('table', { name: '溢出港排行榜' });
    expect(
      within(scoreTable)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['排名', '玩家', '最高分']);
    expect(within(scoreTable).getByText('54,321')).toBeVisible();
    expect(within(scoreTable).getAllByRole('row')).toHaveLength(2);

    await view.user.click(
      within(screen.getByRole('radiogroup', { name: '航次' })).getByText('标准'),
    );
    await view.user.click(
      within(screen.getByRole('radiogroup', { name: '时间范围' })).getByText('总榜'),
    );
    expect(await screen.findByText('该时间范围内还没有成绩。')).toBeVisible();
    expect(urls.at(-1)).toBe('/api/games/bluewhale/leaderboard?mode=voyage&board=score&window=all');
  });

  it('suppresses focus refetches while paused and renders elapsed time and sealed status on BluewhalePage', async () => {
    let reads = 0;
    api.gameRequest.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/games/bluewhale/leaderboard')) {
        reads++;
        return { data: boardPayload('express', 'speedrun', '7d') };
      }
      if (url === '/api/games/bluewhale/session') {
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
        return { data: voyage };
      }
      throw new Error('Unexpected gameRequest: ' + url);
    });

    const pausedView = await renderWithProviders(<HarborLeaderboard paused />, {
      station: 'user',
      locale: 'en',
    });
    expect(await screen.findByText('No clears in this time range yet.')).toBeVisible();
    expect(reads).toBe(1);
    pausedView.queryClient.invalidateQueries({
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
        '急速 · 已封存 · 8800 分 · 用时 03:10 · 0 通用积分奖励',
      ),
    );
  });
});
