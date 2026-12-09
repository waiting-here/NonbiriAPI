import { act } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../test/unit/support';
import { gamesSnapshotWire } from '../testFixtures';
import { duelKeys } from './api';
import { GwentPage } from './DuelPage';

vi.mock('../../gwent/GwentGame', () => ({ GwentGame: () => null }));
vi.mock('../../companion/CompanionPage', () => ({ CompanionPage: () => null }));

it.each([false, true])(
  'pauses lobby reads for active Gwent games (companion=%s)',
  async (companion) => {
    vi.useFakeTimers();
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const fetchMock = vi.fn(async () => Response.json(gamesSnapshotWire()));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const view = await renderWithProviders(<GwentPage />, {
        station: 'user',
        route: companion ? '/games/gwent?opponent=companion' : '/games/gwent',
      });
      const key = companion ? ['user', 'games', 'gwent', 'companion', ''] : duelKeys.state('gwent');
      const setMatch = (match: object | null) => {
        view.queryClient.setQueryData(key, companion ? { active: match } : { current: match });
      };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
        setMatch({ id: 'playing' });
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(21_000);
        document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(async () => setMatch(null));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_001);
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      view.unmount();
    } finally {
      visible.mockRestore();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);
