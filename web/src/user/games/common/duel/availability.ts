import type { DuelLobbyContext } from './types';
export type EntryProblem = 'game-closed' | 'mode-closed' | 'unavailable';
export function entryProblem(
  context: Pick<DuelLobbyContext, 'accepting' | 'config'>,
  mode: string,
): EntryProblem | null {
  if (!context.accepting || !context.config.enabled) return 'game-closed';
  const selected = context.config.modes[mode];
  if (!selected?.enabled) return 'mode-closed';
  if (!context.config.available || !selected.available) return 'unavailable';
  return null;
}
