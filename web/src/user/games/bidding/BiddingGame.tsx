import { lastJokerRound } from './labels';
import { AIActionLog } from './AIPlayers';
import { Link } from 'react-router';
import { useAIText } from '@shared/aiPlayers';
import { GameToolbar } from '../common/GameToolbar';
import { useRankingDestination } from '../common/rankingNavigation';
import { GameMoney } from '../common/GameMoney';
import { GameBackLink } from '../common/GameBackLink';
import { GameActionBar } from '../common/GameActionBar';
import { useCallback, useState } from 'react';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { Fold } from '@shared/components/ui/Fold';
import { GameWallets } from '../common/GameWallets';
import { Leaderboard } from '../ranking/Leaderboard';
import { LeaderboardTabs } from '../ranking/LeaderboardTabs';
import { OnboardingCard } from '../common/OnboardingCard';
import { RandomnessProof } from '../common/RandomnessProof';
import { GamePayment } from '../common/GamePayment';
import { useQueryCountdown } from '../common/countdown';
import { duelKeys, useDuel } from '../common/duel/api';
import { duelCopyKeys, useDuelText } from '../common/duel/copy';
import { RankingText } from '../common/RankingText';
import { useGameCopy } from '../copy';
import { DuelDialog } from '../common/duel/Dialog';
import { DuelFeedback, DuelProfile } from '../common/duel/Feedback';
import { entryMessage, entryProblem } from '../common/duel/availability';
import { DuelFinance, DuelTerms } from '../common/duel/Finance';
import { DuelHistory } from '../common/duel/History';
import type { DuelLobbyContext } from '../common/duel/types';
import { creditsToMilli } from '../common/strict';
import { spendableGameCredits } from '../common/spendable';
import { BIDDING_MODES, biddingCodec } from './normalize';
import { BiddingControls, PublicCards, RewardCard, RewardDeck } from './Cards';
import { BiddingRoundView, PlayedHistory } from './HistoryView';
import { biddingAudioFacts } from './audioFacts';
import { useArcadeAudio } from '../common/audio/useArcadeAudio';
import { useSnapshotAudioFacts } from '../common/audio/useSnapshotAudioFacts';
import { BiddingPresentation } from './BiddingPresentation';
import '../games.css';
import '../common/duel/duel.css';
import './bidding.css';
function BiddingRules({ onClose }: { readonly onClose: () => void }) {
  const text = useDuelText();
  return (
    <DuelDialog title={text('bidding.biddingDuelRules')} onClose={onClose}>
      <h3>{text('bidding.thirteenRoundsMakeEveryCardCount')}</h3>
      <p>{text('bidding.theRedSideBidsWithHeartsAnd')}</p>
      <h3>{text('bidding.tiesAndCarry')}</h3>
      <p>{text('bidding.aTiedBidCarriesTheRewardsInto')}</p>
      <h3>{text('bidding.whenToUseYourJoker')}</h3>
      <p>{text('bidding.duringTheFirstTwelveRoundsJokerDecisions')}</p>
      <h3>{text('bidding.matchingAndSettlement')}</h3>
      <p>{text('bidding.queueForUpTo120SecondsAnd')}</p>
    </DuelDialog>
  );
}
export function BiddingGame({
  config,
  wallets,
  onboarding,
  accepting,
  refreshWallets,
}: DuelLobbyContext) {
  const text = useDuelText();
  const { text: gameCopy } = useGameCopy();
  const aiText = useAIText();
  const duel = useDuel(biddingCodec, refreshWallets);
  useRankingDestination(duel.query.isPending);
  const [mode, setMode] = useState<string>(
    BIDDING_MODES.find((key) => !entryProblem({ config, accepting }, key)) ?? 'tier1',
  );
  const [rules, setRules] = useState(false),
    [history, setHistory] = useState(false),
    [surrender, setSurrender] = useState(false);
  const closeRules = useCallback(() => setRules(false), []),
    closeHistory = useCallback(() => setHistory(false), []);
  const home = duel.query.data,
    current = home?.current,
    queue = home?.queue;
  const audioFacts = useSnapshotAudioFacts(home, biddingAudioFacts);
  const audio = useArcadeAudio('bidding', {
    facts: audioFacts.filter(
      (fact) => !['bidding_reveal', 'bidding_pot_add', 'bidding_pot_collect'].includes(fact.cue),
    ),
    now: (home?.serverNow ?? 0) * 1000,
    ready: !!home,
  });
  const remaining = useQueryCountdown(
    duelKeys.state(biddingCodec.game),
    current ? `${current.id}:${current.phaseSeq}` : (queue?.id ?? 'idle'),
    current?.deadline ?? queue?.deadline ?? null,
    home?.serverNow ?? 0,
    duel.refresh,
  );
  const selected = config.modes[mode];
  const enough =
    selected &&
    creditsToMilli(spendableGameCredits(wallets).total) >= creditsToMilli(selected.ticket);
  const unavailable = entryProblem({ config, accepting }, mode);
  return (
    <div className="bidding-game">
      <header className="bid-heading">
        <div>
          <GameBackLink />
          <h1>{text('bidding.biddingDuel')}</h1>
          <p>{text('bidding.holdYourNerveTakeTheWholePool')}</p>
        </div>
        <div className="duel-actions">
          <GameWallets wallets={wallets} />
          <GameToolbar
            sound={audio.sound}
            audioUnavailable={audio.unavailable}
            items={[
              {
                id: 'rules',
                label: text('bidding.rules'),
                icon: 'help',
                onClick: () => setRules(true),
              },
              {
                id: 'history',
                label: text('bidding.gameHistory'),
                icon: 'history',
                onClick: () => setHistory(true),
              },
              {
                id: 'credits',
                label: gameCopy('presentation.creditHistory'),
                icon: 'credits',
                to: '/credits',
              },
              {
                id: 'rankings',
                label: text('ranking.leaderboards'),
                icon: 'trophy',
                href: '#game-rankings',
              },
            ]}
          />
        </div>
      </header>
      {onboarding && <OnboardingCard game="bidding" progress={onboarding} />}
      <RandomnessProof
        game="bidding"
        id={current?.id ?? home?.latestResult?.id}
        terminal={!current && !!home?.latestResult}
      />
      <DuelFeedback
        queueAttempt={duel.intentKind === 'queue'}
        entryProblem={unavailable}
        error={duel.error ?? duel.query.error}
        pending={duel.pending || duel.query.isPending}
        refreshing={duel.query.isFetching}
        uncertain={duel.uncertain}
        onRetry={duel.uncertain ? duel.retry : duel.retryRead}
      />
      <BiddingPresentation home={home} onCue={audio.sound.play} />
      {current ? (
        <div className="bid-play">
          <div className="bid-phase">
            <strong>
              {text('bidding.round')} {current.round} / 13 {text('bidding.message')}
            </strong>
            <div className="bid-round-track" aria-hidden="true">
              {Array.from({ length: 13 }, (_, index) => {
                const step = index + 1;
                return (
                  <i
                    key={step}
                    className={
                      step < current.round
                        ? 'is-done'
                        : step === current.round
                          ? 'is-active'
                          : undefined
                    }
                  />
                );
              })}
            </div>
            <span className={`bid-phase__tag ${current.phase === 'joker' ? 'is-joker' : ''}`}>
              {current.phase === 'joker'
                ? text('bidding.jokerDecision')
                : text('bidding.simultaneousBidding')}
            </span>
            <span
              className={`bid-clock ${(remaining ?? 0) <= 5 ? 'is-urgent' : ''}`}
              aria-label={text('bidding.secondsRemaining')}
            >
              {remaining ?? '—'}
              <small>s</small>
            </span>
          </div>
          <div className="bid-scoreboard">
            {[current.you, (1 - current.you) as 0 | 1].map((seat) => {
              const other = (1 - seat) as 0 | 1;
              const last = lastJokerRound(seat);
              const hasTurn =
                current.round < last || (current.round === last && current.phase === 'joker');
              const jokerReady = current.view.jokers[seat] && hasTurn;
              const leading = current.view.scores[seat] > current.view.scores[other];
              return (
                <section
                  key={seat}
                  className={`bid-pod ${seat === current.you ? 'is-you' : 'is-opponent'} ${current.locked[seat] ? 'is-locked' : 'is-choosing'} ${leading ? 'is-leading' : ''}`}
                >
                  <div className="bid-pod__identity">
                    <span className={`bid-pod__suit bid-suit--${seat}`} aria-hidden="true">
                      {seat === 0 ? '♥' : '♠'}
                    </span>
                    <DuelProfile profile={current.profiles[seat]} you={seat === current.you} />
                  </div>
                  <strong key={`${current.round}:${current.view.scores[seat]}`}>
                    {current.view.scores[seat]}
                    <small>{text('bidding.pts')}</small>
                  </strong>
                  <div className="bid-pod__meta">
                    <span className={`bid-joker-tag ${jokerReady ? 'is-ready' : 'is-spent'}`}>
                      ♛{' '}
                      {jokerReady
                        ? text('bidding.jokerAvailable')
                        : current.view.jokers[seat]
                          ? text('bidding.jokerExpired')
                          : text('bidding.jokerUsed')}
                    </span>
                    <span
                      className={`bid-lock ${current.locked[seat] ? 'is-locked' : 'is-choosing'}`}
                    >
                      {current.locked[seat] ? text('bidding.locked') : text('bidding.choosing')}
                    </span>
                  </div>
                </section>
              );
            })}
          </div>
          {current.round === 1 && (
            <p className="bid-matched">
              {text('bidding.matchFoundChooseIndependentlyRevealTogether')}
            </p>
          )}
          <section className="bid-table" aria-label={text('bidding.roundRewardsAndPool')}>
            <RewardDeck
              view={current.view}
              side={current.you}
              round={current.round}
              you={current.you}
            />
            <div className="bid-rewards">
              {current.view.rewards
                .filter((card) => card.round === current.round)
                .sort((a, b) => (a.side === current.you ? -1 : b.side === current.you ? 1 : 0))
                .map((card) => (
                  <RewardCard key={`${card.round}:${card.side}`} card={card} />
                ))}
            </div>
            <RewardDeck
              view={current.view}
              side={(1 - current.you) as 0 | 1}
              round={current.round}
              you={current.you}
            />
            <div className="bid-pool">
              <span>{text('bidding.cURRENTPOOL')}</span>
              <strong key={`${current.round}:${current.view.pool}`}>{current.view.pool}</strong>
              <small>{text('bidding.pointsWinnerTakesAll')}</small>
              {current.view.rewards.some(
                (card) => card.round < current.round && card.status === 'pool',
              ) && (
                <p className="bid-carry">{text('bidding.includesRewardsCarriedFromEarlierTies')}</p>
              )}
            </div>
          </section>
          <BiddingControls
            onSelect={() => audio.sound.play('common_select')}
            key={`${current.id}:${current.phaseSeq}`}
            state={current}
            blocked={duel.blocked || remaining === 0}
            onAction={(action) =>
              duel.run({ kind: 'action', id: current.id, phaseSeq: current.phaseSeq, action })
            }
          />
          <PublicCards view={current.view} you={current.you} />
          <PlayedHistory view={current.view} you={current.you} />
          <div className="duel-actions">
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={duel.blocked}
              onClick={() => setSurrender(true)}
            >
              {text('bidding.surrender')}
            </button>
            <div>
              <span>{text('bidding.yourEntry')}</span>
              <GamePayment payment={current.payment} />
            </div>
          </div>
        </div>
      ) : queue ? (
        <section className="bid-lobby">
          <span className="bid-eyebrow">{text('bidding.fINDINGAMATCH')}</span>
          <h2>{text('bidding.yourSeatIsReady')}</h2>
          <p>
            {text('bidding.queueTimeLeft')}: <strong>{remaining ?? '—'}s</strong>
          </p>
          <GamePayment payment={queue.payment} />
          <div className="duel-actions">
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={duel.blocked}
              onClick={() => duel.run({ kind: 'cancel', id: queue.id, revision: queue.revision })}
            >
              {text('bidding.cancelQueueAndRefund')}
            </button>
          </div>
        </section>
      ) : (
        <>
          <div className="bid-companion-bar">
            <Link className="nb-btn nb-btn--secondary" to="?opponent=companion">
              {aiText('免费 AI 陪玩', 'Free AI companion')}
            </Link>
          </div>
          <section className="bid-lobby">
            <span className="bid-eyebrow">{text('bidding.cHOOSEYOURTABLE')}</span>
            <h2>{text('bidding.thirteenCardsOneDuel')}</h2>
            <div className="bid-modes" role="group" aria-label={text('bidding.entryTier')}>
              {BIDDING_MODES.map((key, index) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={mode === key}
                  disabled={
                    duel.pending || duel.uncertain || !!entryProblem({ config, accepting }, key)
                  }
                  onClick={() => setMode(key)}
                >
                  <span className="bid-modes__tier">
                    {text('bidding.tier')} {index + 1} {text('bidding.message2')}
                  </span>
                  <strong>
                    <GameMoney value={config.modes[key]?.ticket ?? '0'} wrapThousands />
                  </strong>
                  <small>
                    {!entryProblem({ config, accepting }, key)
                      ? text('bidding.open')
                      : text('bidding.unavailable')}
                  </small>
                </button>
              ))}
            </div>
            {selected && <DuelTerms mode={selected} />}
            <GameActionBar cost={<GameMoney value={selected?.ticket ?? '0'} wrapThousands />}>
              <button
                type="button"
                className="nb-btn nb-btn--primary"
                disabled={duel.blocked || !!unavailable || !enough}
                onClick={() => duel.run({ kind: 'queue', mode, termsHash: selected.termsHash })}
              >
                {unavailable
                  ? entryMessage(unavailable, text)
                  : !enough
                    ? text('bidding.insufficientCredits')
                    : text('bidding.payEntryAndFindAMatch')}
              </button>
            </GameActionBar>
          </section>
          {home?.latestResult && (
            <section className="bid-result" data-outcome={home.latestResult.outcome}>
              <DuelFinance result={home.latestResult} />
              {home.latestResult.view && (
                <Fold title={text('bidding.viewPlayedHistory')}>
                  <PlayedHistory view={home.latestResult.view} you={home.latestResult.you} />
                  {home.latestResult.view.rewards.some((card) => card.status === 'discarded') && (
                    <p className="bid-carry">{text('bidding.theFinalRoundTiedTheRemainingPool')}</p>
                  )}
                </Fold>
              )}
            </section>
          )}
        </>
      )}
      {rules && <BiddingRules onClose={closeRules} />}
      <div id="game-rankings" tabIndex={-1}>
        <LeaderboardTabs
          items={[
            {
              id: 'net-profit',
              label: <RankingText name={duelCopyKeys['bidding.biddingMasters']} />,
              content: <Leaderboard board="bidding_net_profit" />,
            },
            {
              id: 'profit',
              label: <RankingText name={duelCopyKeys['bidding.biddingProfits']} />,
              content: <Leaderboard board="bidding" />,
            },
          ]}
        />
      </div>
      {history && (
        <DuelHistory
          codec={biddingCodec}
          onClose={closeHistory}
          renderDetail={(detail) => <AIActionLog sources={detail.sources} />}
          renderRound={(round, you) => <BiddingRoundView round={round} you={you} />}
        />
      )}
      <ConfirmDialog
        open={surrender && !!current}
        title={text('bidding.confirmSurrender')}
        description={text('bidding.surrenderImmediatelyConcedesTheGameYourEntry')}
        confirmLabel={text('bidding.surrender2')}
        cancelLabel={text('bidding.keepPlaying')}
        danger
        busy={duel.pending}
        onCancel={() => setSurrender(false)}
        onConfirm={() => {
          if (current) duel.run({ kind: 'surrender', id: current.id, phaseSeq: current.phaseSeq });
          setSurrender(false);
        }}
      />
    </div>
  );
}
