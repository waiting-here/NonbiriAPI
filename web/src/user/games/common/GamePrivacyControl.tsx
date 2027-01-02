import { useUserSession } from '../../data';
import { ProfileVisibility } from './ProfileVisibility';
import { GameSectionLink } from './GameSectionLink';
import { useRankingDestination } from './rankingNavigation';
import { gameCopyKeys, useGameCopy } from '../copy';
import { RankingText } from './RankingText';

export function GamePrivacyControl({ layoutPending }: { layoutPending?: boolean }) {
  const session = useUserSession(false);
  useRankingDestination(session.isPending, { id: 'game-privacy', layoutPending });
  if (!session.data?.user) return null;
  return (
    <div className="game-privacy-control" id="game-privacy" tabIndex={-1}>
      <ProfileVisibility
        field="game_profile_public"
        label={<RankingText name={gameCopyKeys['common.anonymous']} />}
        description={<RankingText name={gameCopyKeys['common.anonymousHelp']} />}
      />
    </div>
  );
}

export function GamePrivacyLink({ pending }: { pending: boolean }) {
  const { text } = useGameCopy();
  return (
    <p className="game-privacy-control">
      <RankingText name={gameCopyKeys['common.sharedPrivacy']} />{' '}
      <GameSectionLink to="/games#game-privacy" restorePending={pending}>
        {text('common.anonymousSettings')}
      </GameSectionLink>
    </p>
  );
}
