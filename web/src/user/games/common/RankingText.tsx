import type { CopyParameters } from '@shared/i18n/useRegisteredCopy';
import type { gameCopyKeys } from '../copy';
import type { duelCopyKeys } from './duel/copy';
import { Trans } from 'react-i18next';

const terms = { term: <span className="game-rank-term" /> };

type RankingKey =
  | (typeof gameCopyKeys)[
      | 'common.anonymous'
      | 'common.sharedPrivacy'
      | 'common.anonymousHelp'
      | 'linklink.leaderboard.title'
      | 'linklink.scoreBoard'
      | 'rps.leaderboard.title']
  | (typeof duelCopyKeys)[
      | 'ranking.gameCharity'
      | 'ranking.gameFortuneLeaderboard'
      | 'bidding.biddingProfits'
      | 'bidding.biddingMasters'];

// Translators can keep a short name or unit together without changing its accessible text.
export function RankingText({ name, values }: { name: RankingKey; values?: CopyParameters }) {
  return <Trans i18nKey={name} values={values} components={terms} />;
}
