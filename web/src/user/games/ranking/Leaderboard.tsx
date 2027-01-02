import { ProfileVisibility } from '../common/ProfileVisibility';
import { CreditNumber } from '@shared/components/CreditNumber';
import { withWordBreaks } from '@shared/components/messageText';
import { Illustration } from '@shared/components/Illustration';
import { useTranslation } from 'react-i18next';
import { Fold, Field } from '@shared/components/ui';
import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, ErrorState, LoadingState } from '@shared/components/States';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useUserSession } from '../../data';
import { duelCopyKeys, useDuelText } from '../common/duel/copy';
import { RankingText } from '../common/RankingText';
import { formatCredits } from '../common/strict';
import { PublicGameIdentity } from '../common/PublicGameIdentity';
import { useGameCopy } from '../copy';
import {
  isNetProfitBoard,
  loadRanking,
  overallRankGames,
  type RankBoard,
  type RankWindow,
} from './api';
import './ranking.css';
function CharityPrivacy() {
  const text = useDuelText();
  return (
    <div className="rank-privacy">
      <ProfileVisibility
        field="charity_profile_public"
        label={text('ranking.stayAnonymousOnTheTrueCharityLeaderboard')}
        description={text('ranking.thisChoiceAppliesOnlyToTrueCharity')}
      />
    </div>
  );
}
function IncludedGames() {
  const { t } = useTranslation();
  const { text } = useGameCopy();
  const heading = useId();
  return (
    <div className="rank-games">
      <h3 id={heading}>
        {withWordBreaks(t('user.games.presentation.includedGames'), ['计入', '排行', '游戏'])}
      </h3>
      <ul aria-labelledby={heading}>
        {overallRankGames.map((id) => (
          <li key={id}>
            {withWordBreaks(text(`center.${id}.title`), [
              '连连看',
              '蓝鲸',
              '昆特牌',
              '回合制',
              '小游戏',
              '稳稳地',
              '接住你',
            ])}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Leaderboard({
  board,
  enabled = true,
  foldHelp = false,
}: {
  readonly board: RankBoard;
  readonly enabled?: boolean;
  readonly foldHelp?: boolean;
}) {
  const session = useUserSession(false);
  const owner = session.error ? undefined : session.data?.user.id;
  return (
    <RankingPanel
      key={`${owner ?? 'none'}:${board}`}
      owner={owner}
      board={board}
      enabled={enabled}
      foldHelp={foldHelp}
    />
  );
}
function RankingPanel({
  board,
  owner,
  enabled,
  foldHelp,
}: {
  readonly board: RankBoard;
  readonly owner?: string;
  readonly enabled: boolean;
  readonly foldHelp: boolean;
}) {
  const titleId = useId();
  const refreshId = useId();
  const { t } = useTranslation();
  const formatDateTime = useDateTimeFormatter();
  const text = useDuelText();
  const [selectedWindow, setWindow] = useState<RankWindow>('7d');
  const [page, setPage] = useState('1');
  const window =
    board === 'charity'
      ? 'history'
      : board === 'game_charity' || isNetProfitBoard(board)
        ? '7d'
        : selectedWindow;
  const query = useQuery({
    queryKey: ['user', 'games', 'rankings', owner, board, window, page],
    queryFn: ({ signal }) => loadRanking(board, window, page, signal),
    enabled: enabled && !!owner,
    staleTime: 10000,
  });
  const names = {
    charity: [text('ranking.trueCharity'), text('ranking.anonymousTruePhilanthropist')],
    game_charity: [
      <RankingText name={duelCopyKeys['ranking.gameCharity']} />,
      text('ranking.anonymousPhilanthropist'),
    ],
    bidding: [
      <RankingText name={duelCopyKeys['bidding.biddingProfits']} />,
      text('ranking.anonymousBidder'),
    ],
    blackjack: [text('blackjack.profitLeaderboard'), text('blackjack.anonymousCardPlayer')],
    game_net_profit: [
      <RankingText name={duelCopyKeys['ranking.gameFortuneLeaderboard']} />,
      text('ranking.anonymousTycoon'),
    ],
    fishing_net_profit: [text('ranking.luckyCatchLeaderboard'), text('ranking.anonymousAngler')],
    blackjack_net_profit: [
      text('blackjack.cardMasterLeaderboard'),
      text('blackjack.anonymousCardPlayer'),
    ],
    bidding_net_profit: [
      <RankingText name={duelCopyKeys['bidding.biddingMasters']} />,
      text('ranking.anonymousBidder'),
    ],
  } as const;
  const help =
    board === 'charity'
      ? text('ranking.allTimeDonationCreditsIncludingAdministratorAdjustments')
      : isNetProfitBoard(board)
        ? text('ranking.overTheLast724HoursReturns', {
            value:
              board === 'game_net_profit'
                ? text('ranking.acrossRankedGames')
                : board === 'fishing_net_profit'
                  ? text('ranking.inPondFishing')
                  : board === 'bidding_net_profit'
                    ? text('ranking.inBiddingDuel')
                    : text('ranking.inBlackjack'),
          })
        : board === 'game_charity'
          ? text('ranking.overTheLast724HoursSpending')
          : board === 'bidding'
            ? text('ranking.positiveProfitsBeforeFeesAcrossAllThree')
            : text('ranking.positiveProfitsBeforeFeesAreAddedSeparately');
  const explanation = withWordBreaks(help, [
    '返还',
    '输赢',
    '入场费',
    '调账',
    '对局',
    '入榜',
    '净盈利',
    '净亏损',
    '积分',
  ]);
  const data = !query.error && owner ? query.data : undefined;
  const rows = [...(data?.rows ?? []), ...(data?.me ? [data.me] : [])];
  const hasPeriodSelect = board === 'bidding' || board === 'blackjack';
  return (
    <Card className="progression-ranking">
      <div className="rank-heading">
        <div className="rank-heading__top">
          <h2 id={titleId}>{names[board][0]}</h2>
          <button
            id={refreshId}
            aria-labelledby={`${refreshId} ${titleId}`}
            type="button"
            className="nb-btn nb-btn--secondary nb-btn--sm"
            disabled={!owner || query.isFetching}
            onClick={() => void query.refetch()}
          >
            {text('ranking.refreshLeaderboard')}
          </button>
        </div>
        {board === 'charity' ? <CharityPrivacy /> : null}
      </div>
      {foldHelp ? (
        <Fold
          plain
          title={
            <>
              {t('user.games.presentation.calculation')}
              <span className="sr-only"> {names[board][0]}</span>
            </>
          }
        >
          <p>{explanation}</p>
          {board === 'game_charity' || board === 'game_net_profit' ? <IncludedGames /> : null}
        </Fold>
      ) : (
        <p className="nb-small nb-muted">{explanation}</p>
      )}
      {hasPeriodSelect ? (
        <div className="rank-actions">
          <Field label={text('ranking.period')}>
            {(props) => (
              <select
                {...props}
                value={window}
                onChange={(event) => setWindow(event.target.value as RankWindow)}
              >
                <option value="7d">{text('ranking.rolling7Days')}</option>
                <option value="30d">{text('ranking.rolling30Days')}</option>
                <option value="history">{text('ranking.allTime')}</option>
              </select>
            )}
          </Field>
        </div>
      ) : null}
      {enabled && query.isPending && <LoadingState />}
      {query.error && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {data && board === 'bidding_net_profit' && data.rebuildStatus !== 'completed' && (
        <p role="status" className="table-note">
          {text('ranking.rebuildingTheBiddingMastersBoardHistoricalResults')}
        </p>
      )}
      {data && board === 'bidding_net_profit' && data.rebuildStatus === 'completed' && (
        <p className="table-note">
          {text('ranking.verifiableHistoryStarts')}:{' '}
          {data.historyCoverageStart === null
            ? text('ranking.unknown')
            : formatDateTime(new Date(data.historyCoverageStart * 1000).toISOString())}
          {data.missingEvents !== '0'
            ? ` · ${text('ranking.knownMissingEvents')}: ${data.missingEvents}`
            : ''}
        </p>
      )}
      {data && window === 'history' && board !== 'charity' && (
        <p className="table-note">
          {text('ranking.statisticsStarted')}
          <time dateTime={new Date(data.statisticsStart * 1000).toISOString()}>
            {formatDateTime(new Date(data.statisticsStart * 1000).toISOString())}
          </time>
        </p>
      )}
      {data &&
        rows.length === 0 &&
        data.rebuildStatus !== 'scanning' &&
        data.rebuildStatus !== 'publishing' &&
        data.rebuildStatus !== 'pending' && (
          <div className="rank-empty">
            <Illustration name="empty" className="rank-empty__art" />
            <p className="rank-empty__title">{text('ranking.noQualifyingRankingsYet')}</p>
            <p className="nb-small nb-muted">
              {withWordBreaks(
                t(
                  board === 'charity'
                    ? 'user.games.ranking.charityEmptyHint'
                    : 'user.games.ranking.emptyHint',
                ),
              )}
            </p>
          </div>
        )}
      {rows.length > 0 && (
        <div className="rank-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>{text('ranking.rank')}</th>
                <th>{text('ranking.player')}</th>
                <th>{text('ranking.credits')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.rank}
                  className={row.isMe ? 'is-me' : undefined}
                  data-own-rank={row.isMe || undefined}
                >
                  <td>{row.rank}</td>
                  <td>
                    <PublicGameIdentity
                      identity={row.identity}
                      anonymousLabel={names[board][1]}
                      isMe={row.isMe}
                      meLabel={text('ranking.me')}
                    />
                  </td>
                  <td data-unit={text('ranking.credits')}>
                    <CreditNumber value={formatCredits(row.amount)} wrapThousands />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data?.pagination && data.pagination.total_pages !== '1' && (
        <nav className="rank-actions" aria-label={text('ranking.charityLeaderboardPages')}>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={data.pagination.page === '1' || query.isFetching}
            onClick={() => setPage((BigInt(data.pagination!.page) - 1n).toString())}
          >
            {text('blackjack.previous')}
          </button>
          <span>
            {data.pagination.page} / {data.pagination.total_pages}
          </span>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={data.pagination.page === data.pagination.total_pages || query.isFetching}
            onClick={() => setPage((BigInt(data.pagination!.page) + 1n).toString())}
          >
            {text('blackjack.next')}
          </button>
        </nav>
      )}
      {board !== 'charity' && !foldHelp ? (
        <p className="table-note">{text('ranking.allGameLeaderboardsShareYourGamePrivacy')}</p>
      ) : null}
    </Card>
  );
}
