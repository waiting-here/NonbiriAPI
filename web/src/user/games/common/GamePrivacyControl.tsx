import { useProfileVisibility } from './useProfileVisibility';
import { Toggle } from '@shared/components/ui/Toggle';
import { GameSectionLink } from './GameSectionLink';
import { useRankingDestination } from './rankingNavigation';
import { ErrorState } from '@shared/components/States';
import { useGameCopy } from '../copy';

export function GamePrivacyControl({ layoutPending }: { layoutPending?: boolean }) {
  const { session, save, visible } = useProfileVisibility('game_profile_public');
  const { text } = useGameCopy();
  useRankingDestination(session.isPending, { id: 'game-privacy', layoutPending });
  if (!session.data?.user || session.error) return null;
  return (
    <div className="game-privacy-control" id="game-privacy" tabIndex={-1}>
      <Toggle
        label={text('common.anonymous')}
        description={text('common.anonymousHelp')}
        checked={!visible}
        disabled={save.isPending}
        onChange={(checked) => save.mutate(!checked)}
      />
      {save.error ? <ErrorState error={save.error} /> : null}
    </div>
  );
}

export function GamePrivacyLink({ pending }: { pending: boolean }) {
  const { text } = useGameCopy();
  return (
    <p className="game-privacy-control">
      {text('common.sharedPrivacy')}{' '}
      <GameSectionLink to="/games#game-privacy" restorePending={pending}>
        {text('common.anonymousSettings')}
      </GameSectionLink>
    </p>
  );
}
