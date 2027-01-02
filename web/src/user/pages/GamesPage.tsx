import { GameNavigation, useGameNavigation } from '../games/common/rankingNavigation';
import { UserPageGate } from '../components/UserPageGate';
import { GameCenter } from '../games/GameCenter';
import { gameRegistry, resolveGameRegistration } from '../games/registry';

/** User games shell. */
export function GamesPage() {
  const visit = useGameNavigation();
  const { location } = visit;
  const path = location.pathname.replace(/\/+$/, '') || '/';
  const id =
    gameRegistry.find((entry) => path === (entry.path ?? `/games/${entry.id}`))?.id ?? null;
  const registration = id ? resolveGameRegistration(gameRegistry, id, 1) : null;
  if (id && !registration) throw new Error('Game registration is unavailable.');
  const Game = registration?.page;
  return (
    <GameNavigation.Provider value={visit}>
      <UserPageGate>{Game ? <Game /> : <GameCenter />}</UserPageGate>
    </GameNavigation.Provider>
  );
}
