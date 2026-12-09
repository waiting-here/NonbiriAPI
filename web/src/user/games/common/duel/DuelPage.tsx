import { lazy, Suspense, useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { ErrorState, LoadingState } from '@shared/components/States';
import { useGamesSnapshot } from '../snapshot';
import { duelKeys } from './api';
import { isMaintenance } from '../request';
import { GameBackLink } from '../GameBackLink';
import type { DuelGame, DuelConfig, DuelLobbyContext } from './types';
import '../../games.css';

const Bidding = lazy(async () => ({
  default: (await import('../../bidding/BiddingGame')).BiddingGame,
}));
const Likes = lazy(async () => ({ default: (await import('../../likes/LikesGame')).LikesGame }));
const Gwent = lazy(async () => ({ default: (await import('../../gwent/GwentGame')).GwentGame }));
const Companion = lazy(async () => ({
  default: (await import('../../companion/CompanionPage')).CompanionPage,
}));
const unavailable: DuelConfig = { enabled: false, available: false, modes: {} };

function DuelPage({ game }: { readonly game: DuelGame }) {
  const [params] = useSearchParams();
  const client = useQueryClient();
  const isCompanion = params.get('opponent') === 'companion';
  const checkPlaying = useCallback(() => {
    if (isCompanion) {
      const home = client.getQueryData<{ active?: unknown | null }>([
        'user',
        'games',
        game,
        'companion',
        '',
      ]);
      return Boolean(home?.active);
    }
    const home = client.getQueryData<{ current?: unknown }>(duelKeys.state(game));
    return Boolean(home?.current);
  }, [client, game, isCompanion]);
  const subscribe = useCallback(
    (changed: () => void) => client.getQueryCache().subscribe(changed),
    [client],
  );
  const playing = useSyncExternalStore(subscribe, checkPlaying);
  const snapshot = useGamesSnapshot({ paused: playing });
  const { refetch } = snapshot;
  const refreshWallets = useCallback(() => refetch(), [refetch]);
  const wasPlaying = useRef(playing);
  useEffect(() => {
    // Join a settlement or reconnect read, and keep network side effects out of render.
    if (wasPlaying.current && !playing) void refetch({ cancelRefetch: false });
    wasPlaying.current = playing;
  }, [playing, refetch]);
  if (snapshot.isPending)
    return (
      <main className="game-page">
        <GameBackLink />
        <LoadingState />
      </main>
    );
  if (snapshot.error && !snapshot.data && !isMaintenance(snapshot.error))
    return (
      <main className="game-page">
        <GameBackLink />
        <ErrorState error={snapshot.error} onRetry={refreshWallets} />
      </main>
    );
  const context: DuelLobbyContext = {
    config: snapshot.data?.[game] ?? unavailable,
    wallets: snapshot.data ?? { balance: '0', gameBalance: '0' },
    onboarding: game === 'gwent' ? undefined : snapshot.data?.onboarding[game],
    accepting: !!snapshot.data?.gamesEnabled && !snapshot.error,
    refreshWallets,
  };
  return (
    <main className="game-page">
      <Suspense
        fallback={
          <>
            <GameBackLink />
            <LoadingState />
          </>
        }
      >
        {params.get('opponent') === 'companion' ? (
          <Companion key={game} game={game} context={context} />
        ) : game === 'gwent' ? (
          <Gwent {...context} />
        ) : game === 'bidding' ? (
          <Bidding {...context} />
        ) : (
          <Likes {...context} />
        )}
      </Suspense>
    </main>
  );
}
export function BiddingPage() {
  return <DuelPage game="bidding" />;
}
export function LikesPage() {
  return <DuelPage game="likes" />;
}

export function GwentPage() {
  return <DuelPage game="gwent" />;
}
