import { gameRequest } from '../common/request';
import type { Mode } from './harbor/content';

export const boardKey = ['user', 'games', 'bluewhale', 'leaderboard'] as const;
export type BoardWindow = '7d' | '30d' | 'all';
export interface BoardRow {
  mode: Mode;
  rank: string;
  challenge: number;
  progress: number;
  elapsed_centis: number;
  score: number;
  overloads: number;
  loss_tenths: number;
  build: string;
  live: boolean;
  is_me: boolean;
  identity: unknown;
}
export interface BoardResponse {
  as_of: number;
  mode: Mode;
  challenge?: number;
  window: BoardWindow;
  rows: BoardRow[];
  me: BoardRow | null;
}
export function hasChallenge(mode: Mode) {
  return mode === 'express' || mode === 'voyage' || mode === 'endless';
}
export function boardQueryKey(mode: Mode, window: BoardWindow, challenge?: number) {
  return [...boardKey, mode, window, hasChallenge(mode) ? challenge : undefined] as const;
}
export async function getBoard(
  mode: Mode,
  window: BoardWindow,
  challenge?: number,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({ mode, window });
  if (hasChallenge(mode) && challenge !== undefined) params.set('challenge', String(challenge));
  return (
    await gameRequest<BoardResponse>('/api/games/bluewhale/leaderboard?' + params.toString(), {
      signal,
    })
  ).data;
}
export function formatElapsedSeconds(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  return (
    String(Math.floor(whole / 60)).padStart(2, '0') + ':' + String(whole % 60).padStart(2, '0')
  );
}
export function formatCentis(centis: number) {
  return formatElapsedSeconds(centis / 100) + '.' + String(centis % 100).padStart(2, '0');
}
