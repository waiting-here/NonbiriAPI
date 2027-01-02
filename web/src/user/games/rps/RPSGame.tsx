import { CreditText } from '@shared/components/CreditText';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { DuelDialog } from '../common/duel/Dialog';
import { useRankingDestination } from '../common/rankingNavigation';
import { OverlayPortal } from '@shared/components/OverlayPortal';
import { Fold } from '@shared/components/ui/Fold';
import { GameActionBar } from '../common/GameActionBar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GamePrivacyLink } from '../common/GamePrivacyControl';
import { useQueryClient } from '@tanstack/react-query';
import { Card, ErrorState, LoadingState } from '@shared/components/States';
import { StatusBadge } from '@shared/components/ui/StatusBadge';
import { Trans } from 'react-i18next';
import { gameCopyKeys, useGameCopy } from '../copy';
import { RankingText } from '../common/RankingText';
import { GameRulesDialog, type GameRulesSection } from '../common/GameRulesDialog';
import {
  createIdempotencyKey,
  isConflict,
  isMaintenance,
  isResponseUnknown,
  isServiceStopped,
} from '../common/request';
import { creditsToMilli, formatCredits, multiplyCredits } from '../common/strict';
import { RPS_MODES, type RPSMode, type RPSModeConfig } from '../common/types';
import { gameKeys, useGamesSnapshot } from '../common/snapshot';
import { useQueryCountdown } from '../common/countdown';
import { useGameVisibility } from '../common/visibility';
import { useGameSound } from '../common/useGameSound';
import { GameHeader } from '../common/GameHeader';
import { GameHero } from '../assets/GameHero';
import { RandomnessProof } from '../common/RandomnessProof';
import { GameMoney } from '../common/GameMoney';
import { PublicGameIdentity } from '../common/PublicGameIdentity';
import { GamePayment } from '../common/GamePayment';
import { spendableGameCredits } from '../common/spendable';
import { keepGameLease, type GameLeaseState } from '../common/lease';
import { useGameSettlement } from '../common/useGameSettlement';
import {
  acknowledgeRPSResult,
  cancelRPSQueue,
  enqueueRPS,
  markRPSTutorialSeen,
  renewRPSLease,
  rpsKeys,
  sendRPSAction,
  useRPSLeaderboard,
  useRPSState,
} from './api';
import { rpsDeviceToken } from './device';
import { shouldApplyRPSReplacement } from './normalize';
import { supportsAccountStream } from '@shared/query/accountStream';
import { useUserSession } from '../../data';
import { connectRPSStream } from './stream';
import { GestureArt } from './GestureArt';
import { ActionControls } from './ActionControls';
import { Atmosphere } from './Atmosphere';
import { rpsReplacementCue } from './sound';
import {
  GESTURES,
  type Gesture,
  type RPSActionIntent,
  type RPSActionPayload,
  type RPSHomeState,
  type RPSLeaderboard,
  type RPSPendingResult,
  type RPSSeat,
  type RPSState,
} from './types';
import './rps.css';
import './rps-effects.css';

type Operation =
  | {
      readonly kind: 'queue';
      readonly mode: RPSMode;
      readonly token: string;
      readonly confirmed: boolean;
      readonly key: string;
    }
  | {
      readonly kind: 'cancel';
      readonly queueID: string;
      readonly revision: string;
      readonly key: string;
    }
  | { readonly kind: 'action'; readonly intent: RPSActionIntent };

function operationResolved(intent: Operation, home: RPSHomeState) {
  if (intent.kind === 'queue') return home.kind !== 'idle';
  if (intent.kind === 'cancel') return home.kind !== 'queue' || home.queue.id !== intent.queueID;
  return (
    home.kind !== 'session' ||
    home.session.sessionID !== intent.intent.sessionID ||
    home.session.phaseSeq !== intent.intent.phaseSeq ||
    home.session.currentActorOptions.length === 0
  );
}

function modeDetails(
  text: ReturnType<typeof useGameCopy>['text'],
  mode: RPSMode,
  rules: RPSModeConfig['rules'],
) {
  if (!rules) return null;
  const name = text(`rps.mode.${mode}`);
  return {
    times: text(mode === 'quick' ? 'rps.rules.quickTime' : 'rps.rules.roundTimes', {
      mode: name,
      gesture: rules.gestureSeconds,
      dealer: rules.dealerSeconds,
      follower: rules.followerSeconds,
    }),
    fees: text('rps.rules.rates', {
      mode: name,
      platform: rules.pumpsBP.platform / 100,
      welfare: rules.pumpsBP.welfare / 100,
      thursday: rules.pumpsBP.thursday / 100,
    }),
  };
}

function RPSRules({
  open,
  onClose,
  details,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly details: ReturnType<typeof modeDetails>;
}) {
  const { text } = useGameCopy();
  const sections: readonly GameRulesSection[] = [
    {
      title: text('rps.rules.goalTitle'),
      paragraphs: [text('rps.rules.goalBody')],
    },
    {
      title: text('rps.rules.roundTitle'),
      paragraphs: [text('rps.rules.roundBody'), ...(details ? [details.times] : [])],
    },
    {
      title: text('rps.rules.scoreTitle'),
      items: [
        text('rps.rules.score.same'),
        text('rps.rules.score.oneWinner'),
        text('rps.rules.score.twoWinners'),
      ],
    },
    {
      title: text('rps.rules.modesTitle'),
      items: [
        text('rps.rules.mode.quick'),
        text('rps.rules.mode.standard'),
        text('rps.rules.mode.deathmatch'),
      ],
    },
    {
      title: text('rps.rules.feesTitle'),
      paragraphs: [text('rps.rules.feesBody'), ...(details ? [details.fees] : [])],
    },
    {
      title: text('rps.rules.dealerTitle'),
      paragraphs: [text('rps.rules.dealerBody'), text('rps.rules.surrenderBody')],
    },
    {
      title: text('rps.rules.poolTitle'),
      paragraphs: [text('rps.rules.poolBody')],
    },
    {
      title: text('rps.rules.ultimateTitle'),
      paragraphs: [text('rps.rules.ultimateBody')],
    },
    {
      title: text('rps.rules.queueTitle'),
      paragraphs: [text('rps.rules.queueBody')],
    },
    {
      title: text('rps.rules.statsTitle'),
      paragraphs: [text('rps.rules.statsBody')],
    },
    {
      title: text('rps.rules.resultTitle'),
      paragraphs: [text('rps.rules.resultBody')],
    },
  ];
  return (
    <GameRulesDialog
      open={open}
      title={text('rps.rules.title')}
      closeLabel={text('common.closeRules')}
      sections={sections}
      onClose={onClose}
    />
  );
}

const lobbyTerm = <span className="rps-lobby-term" />;

function LobbyText({
  name,
  seconds,
}: {
  name:
    | `rps.mode.${RPSMode}Help`
    | 'rps.base'
    | 'rps.entry'
    | 'rps.queueTime'
    | 'rps.pendingQueue'
    | 'rps.pendingQueuePrivacy'
    | 'rps.queuePayment'
    | 'rps.cancelQueue';
  seconds?: number;
}) {
  return (
    <Trans i18nKey={gameCopyKeys[name]} values={{ seconds }} components={{ term: lobbyTerm }} />
  );
}

function LobbyModeName({ mode }: { mode: RPSMode }) {
  const { text } = useGameCopy();
  const name = text(`rps.mode.${mode}`);
  return <span className="rps-lobby-term rps-mode-name">{name}</span>;
}

function queueCommitment(mode: RPSMode, base: string, balance: string): string {
  if (mode === 'standard') return multiplyCredits(base, 5);
  return mode === 'deathmatch' ? balance : base;
}

function Tutorial({
  page,
  onPage,
  onSkip,
  onFinish,
}: {
  readonly page: number;
  readonly onPage: (page: number) => void;
  readonly onSkip: () => void;
  readonly onFinish: () => void;
}) {
  const { text } = useGameCopy();
  return (
    <OverlayPortal>
      <DuelDialog
        title={text('rps.tutorial.title')}
        onClose={onSkip}
        className="rps-tutorial-dialog"
      >
        <div className="rps-tutorial">
          <p className="eyebrow">{page + 1} / 3</p>
          <div className="rps-tutorial__art">
            <GestureArt gesture={GESTURES[page]} />
          </div>
          <p>{text(`rps.tutorial.${page + 1}` as 'rps.tutorial.1')}</p>
          <div className="game-state-actions">
            <button type="button" className="nb-btn nb-btn--secondary" onClick={onSkip}>
              {text('rps.tutorial.skip')}
            </button>
            {page < 2 ? (
              <button
                type="button"
                className="nb-btn nb-btn--primary"
                onClick={() => onPage(page + 1)}
              >
                {text('rps.tutorial.next')}
              </button>
            ) : (
              <button type="button" className="nb-btn nb-btn--primary" onClick={onFinish}>
                {text('rps.tutorial.finish')}
              </button>
            )}
          </div>
        </div>
      </DuelDialog>
    </OverlayPortal>
  );
}

function percentage(numerator: bigint, denominator: bigint): string {
  if (denominator === 0n) return '0';
  const basisPoints = (numerator * 10_000n) / denominator;
  const whole = basisPoints / 100n;
  const fraction = (basisPoints % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''}`;
}

function FunStats({ seat }: { readonly seat: RPSSeat }) {
  const { text } = useGameCopy();
  if (seat.deletionState !== 'active') return null;
  const fun = seat.funSnapshot;
  if (fun.state === 'none') return <p>{text('rps.fun.none')}</p>;
  const count = BigInt(fun.completedCount);
  if (count === 0n) return <p>{text('rps.fun.none')}</p>;
  if (fun.state === 'insufficient' || count < 10n)
    return <p>{text('rps.fun.insufficient', { count: fun.completedCount })}</p>;
  const profitable = BigInt(fun.profitableCount);
  const gestures = [
    ['rock', fun.rockCount],
    ['scissors', fun.scissorsCount],
    ['paper', fun.paperCount],
  ] as const;
  const gestureTotal = gestures.reduce((total, [, value]) => total + BigInt(value), 0n);
  return (
    <div className="rps-fun">
      <p>
        {text('rps.fun.full', {
          count: fun.completedCount,
          rate: percentage(profitable, count),
        })}
      </p>
      <div>
        {gestures.map(([gesture, value]) => (
          <span key={gesture}>
            {text('rps.fun.gesture', {
              gesture: text(`rps.gesture.${gesture}`),
              count: value,
              rate: percentage(BigInt(value), gestureTotal),
            })}
          </span>
        ))}
      </div>
      <p>{text('rps.fun.managed')}</p>
    </div>
  );
}

function SeatCard({ seat }: { readonly seat: RPSSeat }) {
  const { text } = useGameCopy();
  const name = seat.deletionState === 'active' ? seat.displayName : text('rps.seat.deleted');
  return (
    <Card className={`rps-seat${seat.viewer === 'self' ? ' is-self' : ''}`}>
      <div className="rps-seat__head">
        {seat.deletionState === 'active' && seat.avatarURL ? (
          <img src={seat.avatarURL} alt="" width="40" height="40" referrerPolicy="no-referrer" />
        ) : (
          <span className="rps-seat__avatar" aria-hidden="true">
            {seat.seatNo + 1}
          </span>
        )}
        <div>
          <strong>{name}</strong>
          <span>{seat.viewer === 'self' ? ` · ${text('rps.leaderboard.me')}` : ''}</span>
        </div>
      </div>
      <dl>
        <div>
          <dt>{text('rps.seat.balance')}</dt>
          <dd>
            <GameMoney value={seat.currentBalance} />
          </dd>
        </div>
        <div>
          <dt>{text('rps.seat.input')}</dt>
          <dd>
            <GameMoney value={seat.currentRoundInput} />
          </dd>
        </div>
      </dl>
      {seat.deletionState === 'active' && seat.funding ? (
        <div>
          <p>{text('rps.seat.currentFunding')}</p>
          <GamePayment
            payment={{ general: seat.funding.currentGeneral, game: seat.funding.gameRemaining }}
          />
          <Fold plain title={text('rps.result.buyIn')}>
            <GamePayment
              payment={{ general: seat.funding.buyInGeneral, game: seat.funding.buyInGame }}
            />
          </Fold>
        </div>
      ) : null}
      <div className="rps-seat__flags">
        {seat.currentAllIn ? <strong>{text('rps.seat.allIn')}</strong> : null}
        {BigInt(seat.timeoutCount) > 0n ? (
          <span>{text('rps.seat.managed', { count: seat.timeoutCount })}</span>
        ) : null}
      </div>
      <div
        className={`rps-seat__gesture${seat.deletionState === 'active' && seat.visibleGesture ? ' is-revealed' : ''}`}
        key={seat.deletionState === 'active' ? (seat.visibleGesture ?? 'hidden') : 'deleted'}
      >
        {seat.deletionState === 'active' && seat.visibleGesture ? (
          <>
            <GestureArt gesture={seat.visibleGesture} />
            <span>{text(`rps.gesture.${seat.visibleGesture}`)}</span>
          </>
        ) : (
          <>
            <span className="rps-hidden-gesture" aria-hidden="true">
              ?
            </span>
            <span>{text('rps.gesture.hidden')}</span>
          </>
        )}
      </div>
      <Fold plain className="rps-seat__stats" title={text('rps.fun.title')}>
        <FunStats seat={seat} />
      </Fold>
    </Card>
  );
}

function phaseStepIndex(phase: RPSState['phase']): number {
  if (phase === 'gesture') return 0;
  if (phase === 'dealer_raise') return 1;
  if (phase === 'followers') return 2;
  return 3;
}

function Match({
  state,
  lease,
  stream,
  busy,
  onAction,
  onRefresh,
  phaseEmphasis,
  onSelection,
}: {
  readonly state: RPSState;
  readonly lease: string;
  readonly stream: string;
  readonly busy: boolean;
  readonly onAction: (value: RPSActionPayload) => void;
  readonly onRefresh: () => void;
  readonly phaseEmphasis: string | null;
  readonly onSelection: () => void;
}) {
  const { text } = useGameCopy();
  const visible = useGameVisibility();
  const remaining = useQueryCountdown(
    rpsKeys.state,
    `${state.sessionID}:${state.phaseSeq}:${state.revision}`,
    state.deadline,
    state.serverNow,
    onRefresh,
  );
  const step = phaseStepIndex(state.phase);
  const phaseBudget =
    state.phase === 'dealer_raise'
      ? state.ruleSnapshot.dealerSeconds
      : state.phase === 'followers'
        ? state.ruleSnapshot.followerSeconds
        : state.ruleSnapshot.gestureSeconds;
  const timeRatio = Math.max(0, Math.min(1, (remaining ?? 0) / Math.max(1, phaseBudget)));
  const urgent = remaining !== null && remaining <= 5;
  return (
    <section
      className={`rps-match${state.phase === 'ultimate_gesture' ? ' is-ultimate' : ''}${visible ? '' : ' is-background'}`}
      data-phase={state.phase}
    >
      <Atmosphere count={state.roundSummary.poolTieCount} />
      <Card className="rps-match__status">
        {phaseEmphasis === `${state.sessionID}:${state.identityEpoch}:${state.phaseSeq}` ? (
          <i className="rps-phase-flash" key={phaseEmphasis} aria-hidden="true" />
        ) : null}
        <div className="rps-match__heading">
          <div>
            <p className="eyebrow">{text('rps.match.title')}</p>
            <h2>{text(`rps.phase.${state.phase}`)}</h2>
          </div>
          <div className="rps-connection">
            <StatusBadge
              tone={stream === 'connected' ? 'ok' : stream === 'disconnected' ? 'bad' : 'warn'}
            >
              <span
                className="rps-stream-label"
                data-connecting={text('rps.stream.connecting')}
                data-polling={text('rps.stream.polling')}
              >
                <span>{text(`rps.stream.${stream}` as 'rps.stream.connected')}</span>
              </span>
            </StatusBadge>
            {lease !== 'active' ? (
              <StatusBadge tone={lease === 'lost' || lease === 'stopped' ? 'bad' : 'warn'}>
                {lease === 'renewing'
                  ? text('common.leaseRenewing')
                  : lease === 'stopped'
                    ? text('common.serviceStopped')
                    : text('common.leaseLost')}
              </StatusBadge>
            ) : null}
          </div>
        </div>
        <div className="rps-phase-track" data-step={step} aria-hidden="true">
          {[0, 1, 2, 3].map((idx) => (
            <span
              key={idx}
              className={`rps-phase-track__node${idx < step ? ' is-done' : idx === step ? ' is-current' : ''}`}
            />
          ))}
        </div>
        <p className="rps-phase-instruction" role="status">
          {text(
            stream === 'disconnected' || stream === 'gap'
              ? 'rps.waitingSync'
              : state.phase === 'terminal_processing'
                ? 'rps.phase.terminal_processing'
                : state.currentActorOptions[0] === 'gesture'
                  ? 'rps.instruction.gesture'
                  : state.currentActorOptions[0] === 'dealer_decision'
                    ? 'rps.instruction.dealer'
                    : state.currentActorOptions[0] === 'follower_decision'
                      ? 'rps.instruction.follow'
                      : 'rps.waiting',
          )}
        </p>
        {state.deadline !== null ? (
          <div className={`rps-countdown-wrap${urgent ? ' is-urgent' : ''}`}>
            <p className={`rps-countdown${urgent ? ' is-urgent' : ''}`}>
              <strong>{text('rps.phaseDeadline')}:</strong>{' '}
              <b>
                {remaining ?? 0}
                <small>s</small>
              </b>
            </p>
            <div className="rps-countdown-bar" aria-hidden="true">
              <span style={{ transform: `scaleX(${timeRatio.toFixed(4)})` }} />
            </div>
          </div>
        ) : null}
        {state.roundSummary.reminderActive ? (
          <div
            className="rps-phase-banner rps-phase-banner--ties"
            key={state.roundSummary.freePoolStreak}
          >
            <strong>
              {text('rps.tieStreak', {
                count: state.roundSummary.freePoolStreak,
                limit: state.ruleSnapshot.freeTieLimit,
              })}
            </strong>
            <p>{text('rps.reminder')}</p>
            <div className="rps-tie-marks" aria-hidden="true">
              {Array.from({ length: 6 }, (_, index) => (
                <i
                  className={index < Number(state.roundSummary.freePoolStreak) ? 'is-lit' : ''}
                  key={index}
                />
              ))}
            </div>
          </div>
        ) : null}
        {state.phase === 'ultimate_gesture' ? (
          <div className="rps-phase-banner rps-phase-banner--ultimate">
            <strong>{text('rps.phase.ultimate_gesture')}</strong>
            <p>{text('rps.ultimate')}</p>
          </div>
        ) : null}
      </Card>
      <div className="rps-pool-strip">
        <div>
          <span className="rps-pool-strip__label">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <ellipse cx="10" cy="6" rx="7" ry="3" fill="currentColor" opacity=".85" />
              <path
                d="M3 6v4c0 1.7 3.1 3 7 3s7-1.3 7-3V6M3 10v4c0 1.7 3.1 3 7 3s7-1.3 7-3v-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              />
            </svg>
            {text('rps.pool')}
          </span>
          <strong key={state.economy.playerPool}>
            <GameMoney value={state.economy.playerPool} />
          </strong>
        </div>
        <div>
          <span className="rps-pool-strip__label">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M11 2 4.5 11h4.8L8.5 18l7-9.2h-4.9L11 2Z" fill="currentColor" />
            </svg>
            {text('rps.permanentMultiplier')}
          </span>
          <strong key={state.economy.permanentMultiplier}>
            {state.economy.permanentMultiplier}×
          </strong>
        </div>
      </div>
      {state.mode !== 'quick' ? (
        <p className="rps-pool-ties">
          {state.roundSummary.poolTieCount === null
            ? text('rps.poolTiesUnknown')
            : text('rps.poolTies', { count: state.roundSummary.poolTieCount })}
        </p>
      ) : null}
      <Card className="rps-action-panel">
        <h2 className="sr-only">{text(`rps.phase.${state.phase}`)}</h2>
        <ActionControls
          key={`${state.sessionID}:${state.phaseSeq}`}
          state={state}
          busy={busy}
          current={stream !== 'disconnected' && stream !== 'gap'}
          onAction={onAction}
          onSelection={onSelection}
        />
        <p className="rps-action-feedback" role="status">
          {busy ? text('rps.actionSending') : '\u00a0'}
        </p>
      </Card>
      <div className="rps-seats">
        {state.seats.map((seat) => (
          <SeatCard key={seat.seatNo} seat={seat} />
        ))}
      </div>
      <RoundReveal state={state} />
      <Fold className="rps-economy" title={text('rps.economyDetails')}>
        <dl>
          <div>
            <dt>
              <LobbyText name="rps.base" />
            </dt>
            <dd>
              <GameMoney value={state.ruleSnapshot.base} />
            </dd>
          </div>
          <div>
            <dt>{text('rps.pool')}</dt>
            <dd>
              <GameMoney value={state.economy.playerPool} />
            </dd>
          </div>
          <div>
            <dt>{text('rps.permanentMultiplier')}</dt>
            <dd>{state.economy.permanentMultiplier}×</dd>
          </div>
          {state.economy.currentPlanMultiplier ? (
            <div>
              <dt>{text('rps.planMultiplier')}</dt>
              <dd>{state.economy.currentPlanMultiplier}×</dd>
            </div>
          ) : null}
          {state.economy.poolBaseMultiplier ? (
            <div>
              <dt>{text('rps.poolMultiplier')}</dt>
              <dd>{state.economy.poolBaseMultiplier}×</dd>
            </div>
          ) : null}
          {state.economy.dealerRaise ? (
            <div>
              <dt>{text('rps.raiseAmount')}</dt>
              <dd>
                <GameMoney value={state.economy.dealerRaise} />
              </dd>
            </div>
          ) : null}
          <div>
            <dt>{text('rps.baseRounds')}</dt>
            <dd>{state.roundSummary.baseRoundCount}</dd>
          </div>
          <div>
            <dt>{text('rps.paidTies')}</dt>
            <dd>{state.roundSummary.paidTieCount}</dd>
          </div>
          <div>
            <dt>{text('rps.freeTies', { limit: state.ruleSnapshot.freeTieLimit })}</dt>
            <dd>{state.roundSummary.freeTieCount}</dd>
          </div>
          <div>
            <dt>{text('rps.poolStreaks')}</dt>
            <dd>
              {text('rps.poolStreakValues', {
                paid: state.roundSummary.paidPoolStreak,
                free: state.roundSummary.freePoolStreak,
              })}
            </dd>
          </div>
        </dl>
        <p>
          <CreditText
            i18nKey="user.games.copy.rps.cuts"
            amounts={{
              platform: formatCredits(state.economy.cuts.platform),
              welfare: formatCredits(state.economy.cuts.welfare),
              thursday: formatCredits(state.economy.cuts.thursday),
            }}
          />
        </p>
        <p>
          <CreditText
            i18nKey="user.games.copy.rps.welfareCarry"
            amounts={{
              amount: formatCredits(state.economy.welfareCarry),
            }}
          />
        </p>
      </Fold>
    </section>
  );
}

function RoundReveal({ state }: { readonly state: RPSState }) {
  const { text } = useGameCopy();
  const reveal = [...state.recentEvents].reverse().find((event) => event.kind === 'reveal');
  if (!reveal) return null;
  const gestures = reveal.safePayload.gestures as readonly { seat_no: number; gesture: Gesture }[];
  const ownSeatNo = state.seats.find((seat) => seat.viewer === 'self')?.seatNo;
  return (
    <div className="rps-round-reveal" key={`${state.identityEpoch}:${reveal.seq}`}>
      <strong>{text('rps.lastReveal')}</strong>
      <div className="rps-reveal-gestures">
        {gestures.map((value) => (
          <div
            key={value.seat_no}
            className={value.seat_no === ownSeatNo ? 'is-self-reveal' : undefined}
            style={{ '--seat-delay': `${value.seat_no * 80}ms` } as React.CSSProperties}
          >
            <GestureArt gesture={value.gesture} />
            <span>
              {value.seat_no === ownSeatNo ? text('rps.leaderboard.me') : `#${value.seat_no + 1}`} ·{' '}
              {text(`rps.gesture.${value.gesture}`)}
            </span>
          </div>
        ))}
      </div>
      <p className="rps-reveal-outcome">
        {text(`rps.reveal.${reveal.safePayload.result_code}` as 'rps.reveal.three_equal')}
      </p>
    </div>
  );
}

function ResultCrest({
  tone,
}: {
  readonly tone: 'win' | 'loss' | 'tie' | 'ascension' | 'neutral';
}) {
  return (
    <svg className="rps-result-crest" viewBox="0 0 56 56" aria-hidden="true" focusable="false">
      <circle cx="28" cy="28" r="24" fill="currentColor" opacity=".15" />
      {tone === 'win' || tone === 'ascension' ? (
        <path
          d="m28 9 5.2 10.6 11.8 1.7-8.5 8.3 2 11.7L28 35.8 17.5 41.3l2-11.7-8.5-8.3 11.8-1.7L28 9Z"
          fill="currentColor"
        />
      ) : tone === 'tie' ? (
        <>
          <circle cx="22" cy="28" r="9" fill="none" stroke="currentColor" strokeWidth="2.8" />
          <circle cx="34" cy="28" r="9" fill="none" stroke="currentColor" strokeWidth="2.8" />
        </>
      ) : (
        <path
          d="M28 11 43 18v11c0 9.5-6.4 15.8-15 18-8.6-2.2-15-8.5-15-18V18l15-7Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function PendingResult({
  result,
  ack,
  onACK,
  resultRef,
  onDismiss,
}: {
  readonly result: RPSPendingResult;
  readonly ack: 'idle' | 'sending' | 'failed' | 'viewed';
  readonly onACK: () => void;
  readonly resultRef: React.RefObject<HTMLElement | null>;
  readonly onDismiss: () => void;
}) {
  const { text } = useGameCopy();
  const netMilli = BigInt(creditsToMilli(result.ownWalletNet, true));
  const tone =
    result.terminalReason === 'free_tie_limit'
      ? 'ascension'
      : result.terminalReason === 'server_restart'
        ? 'neutral'
        : netMilli > 0n
          ? 'win'
          : netMilli < 0n
            ? 'loss'
            : 'tie';
  const resultClass =
    tone === 'ascension'
      ? ' rps-result--ascension'
      : tone === 'win'
        ? ' rps-result--win'
        : tone === 'loss'
          ? ' rps-result--loss'
          : tone === 'tie'
            ? ' rps-result--tie'
            : '';
  return (
    <Card className={`rps-result${resultClass}`}>
      <section ref={resultRef} data-session-id={result.sessionID}>
        <div className="rps-result__top">
          <p className="eyebrow">{text('rps.result.title')}</p>
          <h2>{text(`rps.mode.${result.mode}`)}</h2>
        </div>
        <div className="rps-result-hero" key={result.sessionID}>
          <ResultCrest tone={tone} />
          <h2>
            {text(
              result.terminalReason === 'server_restart'
                ? 'rps.result.reason.server_restart'
                : result.terminalReason === 'free_tie_limit'
                  ? 'rps.result.ascension'
                  : netMilli > 0n
                    ? 'rps.result.win'
                    : netMilli < 0n
                      ? 'rps.result.loss'
                      : 'rps.result.tie',
            )}
          </h2>
          {result.terminalReason === 'free_tie_limit' ? (
            <p>{text('rps.result.ascensionBody')}</p>
          ) : null}
        </div>
        <div className="rps-result__seats" role="list" aria-label={text('rps.result.seats')}>
          {result.seats.map((seat) => (
            <div
              role="listitem"
              data-result-seat={seat.seatNo}
              data-seat-outcome={seat.result}
              className={seat.seatNo === result.ownSeatNo ? 'is-own-seat' : undefined}
              key={seat.seatNo}
            >
              <strong>
                {seat.seatNo === result.ownSeatNo
                  ? text('rps.leaderboard.me')
                  : `#${seat.seatNo + 1}`}
              </strong>
              {result.mode === 'quick' ? (
                seat.gesture !== null ? (
                  <>
                    <GestureArt gesture={seat.gesture} />
                    <span>{text(`rps.gesture.${seat.gesture}`)}</span>
                  </>
                ) : (
                  <span>{text('rps.result.unrecorded')}</span>
                )
              ) : null}
              <span className="rps-result__seat-tag">
                {seat.result === 'deidentified'
                  ? text('rps.result.deidentified')
                  : text(`rps.result.${seat.result}`)}
              </span>
            </div>
          ))}
        </div>
        <dl className="rps-result__ledger">
          <div
            className="rps-result__net-row"
            data-sign={netMilli > 0n ? 'pos' : netMilli < 0n ? 'neg' : 'zero'}
          >
            <dt>{text('rps.result.net')}</dt>
            <dd>
              <GameMoney value={result.ownWalletNet} />
            </dd>
          </div>
          <div>
            <dt>{text('rps.result.reason')}</dt>
            <dd>{text(`rps.result.reason.${result.terminalReason}`)}</dd>
          </div>
          <div>
            <dt>{text('rps.result.buyIn')}</dt>
            <dd>
              {result.ownBuyInGeneral !== null && result.ownBuyInGame !== null ? (
                <GamePayment
                  payment={{ general: result.ownBuyInGeneral, game: result.ownBuyInGame }}
                />
              ) : result.ownBuyIn === null ? (
                text('rps.result.unrecorded')
              ) : (
                <GameMoney value={result.ownBuyIn} />
              )}
            </dd>
          </div>
          <div>
            <dt>{text('rps.result.cashOut')}</dt>
            <dd>
              {result.ownReturnedGeneral !== null ? (
                <span>
                  {text('common.generalBalance')} <GameMoney value={result.ownReturnedGeneral} />
                </span>
              ) : result.ownCashOut === null ? (
                text('rps.result.unrecorded')
              ) : (
                <GameMoney value={result.ownCashOut} />
              )}
            </dd>
          </div>
          <div>
            <dt>{text('rps.result.input')}</dt>
            <dd>
              <GameMoney value={result.ownInput} />
            </dd>
          </div>
          <div>
            <dt>{text('rps.result.returned')}</dt>
            <dd>
              <GameMoney value={result.ownReturned} />
            </dd>
          </div>
        </dl>
        {ack === 'sending' ? <p role="status">{text('rps.result.ackWaiting')}</p> : null}
        {ack === 'failed' ? (
          <div className="game-inline-notice game-inline-notice--warning" role="alert">
            <p>{text('rps.result.ackFailed')}</p>
            <button type="button" className="nb-btn nb-btn--primary" onClick={onACK}>
              {text('rps.result.ackRetry')}
            </button>
          </div>
        ) : null}
        {ack === 'viewed' ? (
          <button
            type="button"
            className="nb-btn nb-btn--primary rps-result__cta"
            onClick={onDismiss}
          >
            {text('rps.result.close')}
          </button>
        ) : null}
      </section>
    </Card>
  );
}

function Leaderboard({
  data,
  board,
}: {
  readonly data: RPSLeaderboard | undefined;
  readonly board: 'profit_rate' | 'net_profit';
}) {
  const { text } = useGameCopy();
  const rows = data
    ? [...data.rows, ...(data.me && !data.rows.some((r) => r.isMe) ? [data.me] : [])]
    : [];
  return (
    <Card className="rps-board">
      <h3>{text(`rps.leaderboard.${board}`)}</h3>
      {rows.length === 0 ? (
        <p>{text('rps.leaderboard.empty')}</p>
      ) : (
        <div className="rps-table-wrap nb-table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>{text('rps.leaderboard.player')}</th>
                <th>{text(`rps.leaderboard.${board}`)}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={`${row.rank}-${row.isMe ? 'me' : 'row'}`}
                  className={row.isMe ? 'is-me' : undefined}
                >
                  <td>{row.rank}</td>
                  <td>
                    <PublicGameIdentity
                      identity={row.identity}
                      anonymousLabel={text('rps.leaderboard.anonymous')}
                      isMe={row.isMe}
                      meLabel={text('rps.leaderboard.me')}
                    />
                  </td>
                  <td>
                    {row.board === 'profit_rate' ? (
                      `${row.profitRate}% · ${text('rps.leaderboard.sessions', { count: row.sessionCount })}`
                    ) : (
                      <>
                        <GameMoney value={row.netProfit} /> ·{' '}
                        {text('rps.leaderboard.sessions', { count: row.sessionCount })}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function RPSRankings({ mode }: { readonly mode: RPSMode }) {
  const { text } = useGameCopy();
  const profit = useRPSLeaderboard(mode, 'profit_rate', true);
  const net = useRPSLeaderboard(mode, 'net_profit', true);
  const busy = profit.isFetching || net.isFetching;
  return (
    <section className="rps-leaderboards">
      <div className="rps-board-heading">
        <h2 className="sr-only">
          <RankingText name={gameCopyKeys['rps.leaderboard.title']} />
        </h2>
        <div className="rps-board-heading__actions">
          <span>{text(`rps.mode.${mode}`)}</span>
          <button
            type="button"
            className="nb-btn nb-btn--secondary nb-btn--sm"
            disabled={busy}
            onClick={() => {
              void profit.refetch();
              void net.refetch();
            }}
          >
            {text(busy ? 'fishing.leaderboard.refreshing' : 'fishing.leaderboard.refresh')}
          </button>
        </div>
      </div>
      {profit.isPending || net.isPending ? <LoadingState label={text('common.loading')} /> : null}
      {profit.error ? (
        <ErrorState error={profit.error} onRetry={() => void profit.refetch()} />
      ) : null}
      {net.error ? <ErrorState error={net.error} onRetry={() => void net.refetch()} /> : null}
      {(!profit.isPending && !profit.error) || (!net.isPending && !net.error) ? (
        <div className="rps-board-grid">
          {!profit.isPending && !profit.error ? (
            <Leaderboard data={profit.data} board="profit_rate" />
          ) : null}
          {!net.isPending && !net.error ? <Leaderboard data={net.data} board="net_profit" /> : null}
        </div>
      ) : null}
    </section>
  );
}

export function RPSGame() {
  const { text } = useGameCopy();
  const sound = useGameSound('rps');
  const playSound = sound.play;
  const queryClient = useQueryClient();
  const [playing, setPlaying] = useState(false);
  const snapshot = useGamesSnapshot({ paused: playing });
  const maintenance = isMaintenance(snapshot.error);
  const homeQuery = useRPSState(Boolean(snapshot.data || (snapshot.error && !maintenance)));
  const home = homeQuery.data;
  const session = home?.kind === 'session' ? home.session : null;
  const activeRound = home?.kind === 'session';
  if (activeRound !== playing) setPlaying(activeRound);
  const authoritativeMode =
    home?.kind === 'session' ? home.session.mode : home?.kind === 'queue' ? home.queue.mode : null;
  const [selectedMode, setSelectedMode] = useState<RPSMode>('quick');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rankingsOpen, setRankingsOpen] = useState(false);
  useRankingDestination(snapshot.isPending || (!maintenance && homeQuery.isPending), {
    show: setRankingsOpen,
  });
  const displayedMode = authoritativeMode ?? selectedMode;
  const [tutorialPage, setTutorialPage] = useState(0);
  const [tutorialVisibility, setTutorialVisibility] = useState<'auto' | 'open' | 'closed'>('auto');
  const [tutorialSaveFailed, setTutorialSaveFailed] = useState(false);
  const queueButton = useRef<HTMLButtonElement>(null);
  const [deathmatchReview, setDeathmatchReview] = useState(false);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [operationState, setOperationState] = useState<'idle' | 'sending' | 'unknown'>('idle');
  const [operationError, setOperationError] = useState<unknown>(null);
  if (operationState === 'unknown' && operation && home && operationResolved(operation, home)) {
    setOperation(null);
    setOperationState('idle');
    setOperationError(null);
  }
  const [leaseState, setLeaseState] = useState<GameLeaseState | null>(null);
  const login = useUserSession(false).data;
  const account = login?.user.id;
  const canStream = supportsAccountStream();
  const [stream, setStream] = useState<
    'connecting' | 'connected' | 'disconnected' | 'gap' | 'polling'
  >(canStream && account ? 'connecting' : 'polling');
  const [phaseEmphasis, setPhaseEmphasis] = useState<string | null>(null);
  const streamPhase = useRef<'opening' | 'live' | 'gap'>('opening');
  const transport = useRef({ healthy: false });
  const [ackStatus, setAckStatus] = useState<{
    readonly sessionID: string;
    readonly value: 'sending' | 'failed';
  } | null>(null);
  const [viewedResult, setViewedResult] = useState<RPSPendingResult | null>(null);
  const resultRef = useRef<HTMLElement | null>(null);
  const acked = useRef<string | null>(null);
  const cancelledQueue = useRef<string | null>(null);
  const pending = home?.kind === 'pending_result' ? home.result : null;
  useGameSettlement(pending?.sessionID);
  const continuingPending = Boolean(
    pending && leaseState?.sessionID === pending.sessionID && leaseState.value === 'active',
  );
  const showPendingResult = Boolean(pending && (!maintenance || continuingPending));
  const shownResult = showPendingResult
    ? pending
    : home?.kind === 'idle' && !maintenance && !homeQuery.error
      ? viewedResult
      : null;
  const tutorialSeen = home?.kind === 'idle' ? home.tutorialSeen : snapshot.data?.tutorialRPSSeen;
  const rpsOpen = Boolean(
    snapshot.data?.gamesEnabled &&
    snapshot.data.rps.enabled &&
    Object.values(snapshot.data.rps.modes).some((m) => m.enabled),
  );
  const tutorialOpen =
    home?.kind === 'idle' &&
    !shownResult &&
    (tutorialVisibility === 'open' || (tutorialVisibility === 'auto' && rpsOpen && !tutorialSeen));
  const activeSessionID = session?.sessionID ?? null;
  const leaseSessionID =
    activeSessionID ?? (continuingPending ? (pending?.sessionID ?? null) : null);
  const lease = activeSessionID
    ? leaseState?.sessionID === activeSessionID
      ? leaseState.value
      : 'renewing'
    : 'none';
  const ack =
    home?.kind === 'pending_result' && ackStatus?.sessionID === home.result.sessionID
      ? ackStatus.value
      : ('idle' as const);
  const refetchHome = homeQuery.refetch;
  const reconcile = useCallback(() => {
    void refetchHome();
  }, [refetchHome]);
  const replaceHome = useCallback(
    (next: RPSHomeState, live: boolean) => {
      const current = queryClient.getQueryData<RPSHomeState>(rpsKeys.state);
      if (!shouldApplyRPSReplacement(current, next)) return false;
      if (live) {
        const cue = rpsReplacementCue(current, next);
        if (cue) playSound(cue);
      }
      if (
        live &&
        document.visibilityState === 'visible' &&
        current?.kind === 'session' &&
        next.kind === 'session' &&
        current.session.sessionID === next.session.sessionID &&
        current.session.identityEpoch === next.session.identityEpoch &&
        BigInt(next.session.phaseSeq) > BigInt(current.session.phaseSeq)
      ) {
        setPhaseEmphasis(
          `${next.session.sessionID}:${next.session.identityEpoch}:${next.session.phaseSeq}`,
        );
      } else if (!live) setPhaseEmphasis(null);
      queryClient.setQueryData(rpsKeys.state, next);
      return true;
    },
    [playSound, queryClient],
  );
  useEffect(() => {
    const changed = () => {
      if (document.visibilityState !== 'visible') setPhaseEmphasis(null);
    };
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);
  const streamEnabled = Boolean(
    (snapshot.data && !maintenance) ||
    session ||
    showPendingResult ||
    (home?.kind === 'queue' && !maintenance),
  );
  useEffect(() => {
    transport.current = { healthy: false };
    if (!streamEnabled || !canStream || !account) return undefined;
    return connectRPSStream({
      account,
      onConnection: (state) => {
        // A valid replay or stable heartbeat proves transport health only.
        // Later heartbeats on this connection must not invalidate a slow read.
        if (state === 'connected' && transport.current.healthy) return;
        transport.current = { healthy: state === 'connected' };
        if (state !== 'connected') {
          if (streamPhase.current !== 'gap') streamPhase.current = 'opening';
          setStream(state);
        }
      },
      onResync: (reason) => {
        transport.current = { healthy: false };
        if (reason !== 'disconnect') streamPhase.current = 'gap';
        setPhaseEmphasis(null);
        setStream(reason === 'gap' || reason === 'malformed' ? 'gap' : 'disconnected');
        reconcile();
      },
      onReplace: (next, isDelta, occurredAt) => {
        if (next.kind === 'queue' && next.queue.id === cancelledQueue.current) return;
        if (
          acked.current &&
          ((next.kind === 'session' && next.session.sessionID === acked.current) ||
            (next.kind === 'pending_result' && next.result.sessionID === acked.current))
        )
          return;
        // A normal Last-Event-ID replay can start with a complete projection
        // in a delta. A declared gap needs a fresh full state before replay.
        if (isDelta && streamPhase.current === 'gap') return;
        // An older idle snapshot must not remove the current queue's
        // revision and clock guard before its earlier entries replay.
        if (next.kind === 'idle') {
          const current = queryClient.getQueryData<RPSHomeState>(rpsKeys.state);
          if (current?.kind === 'queue' && occurredAt < current.queue.serverNow) {
            setStream((state) => (state === 'connected' ? 'polling' : state));
            return;
          }
        }
        if (!replaceHome(next, isDelta && streamPhase.current === 'live')) return;
        if (!isDelta) streamPhase.current = 'live';
        setStream('connected');
      },
    });
  }, [account, login?.mfaSession, canStream, queryClient, replaceHome, reconcile, streamEnabled]);
  useEffect(() => {
    if (
      !streamEnabled ||
      stream === 'connected' ||
      (home?.kind !== 'queue' && home?.kind !== 'session')
    )
      return;
    let stopped = false;
    const poll = async () => {
      const previous = queryClient.getQueryState<RPSHomeState>(rpsKeys.state);
      if (previous && previous.fetchStatus !== 'idle') return;
      const started = transport.current;
      const refreshed = await refetchHome({ cancelRefetch: false });
      if (stopped || started !== transport.current) return;
      // Replayed data can predate the disconnect read. Only a new full state
      // from this connection's lifetime can end polling without a replacement.
      if (refreshed.isError) setStream('disconnected');
      else if (refreshed.data && refreshed.data !== previous?.data) {
        streamPhase.current = 'opening';
        setStream(started.healthy ? 'connected' : 'polling');
      }
    };
    const timer = window.setInterval(() => void poll(), 1_250);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [home?.kind, queryClient, refetchHome, stream, streamEnabled]);
  useEffect(() => {
    if (!leaseSessionID) return undefined;
    return keepGameLease(leaseSessionID, renewRPSLease, setLeaseState, reconcile);
  }, [leaseSessionID, reconcile]);
  const refreshAll = useCallback(async () => {
    await refetchHome();
    await queryClient.invalidateQueries({ queryKey: gameKeys.snapshot });
  }, [queryClient, refetchHome]);
  const execute = useCallback(
    async (intent: Operation) => {
      setOperation(intent);
      setOperationState('sending');
      setOperationError(null);
      try {
        if (intent.kind === 'queue') {
          await enqueueRPS(intent.mode, intent.token, intent.confirmed, intent.key);
          setViewedResult(null);
          await refetchHome();
        } else if (intent.kind === 'cancel') {
          await cancelRPSQueue(intent.queueID, intent.revision, intent.key);
          cancelledQueue.current = intent.queueID;
          await refreshAll();
        } else {
          const next = await sendRPSAction(intent.intent);
          if (!replaceHome(next, true)) await refetchHome();
        }
        setOperation(null);
        setOperationState('idle');
        setDeathmatchReview(false);
      } catch (error) {
        setOperationError(error);
        if (isResponseUnknown(error)) {
          setOperationState('unknown');
          setDeathmatchReview(false);
          void refetchHome();
        } else {
          setOperation(null);
          setOperationState('idle');
          if (isConflict(error)) await refetchHome();
        }
      }
    },
    [replaceHome, refetchHome, refreshAll],
  );
  const action = (value: RPSActionPayload) => {
    if (
      !session ||
      operationState !== 'idle' ||
      lease !== 'active' ||
      stream === 'gap' ||
      stream === 'disconnected'
    )
      return;
    playSound('select');
    void execute({
      kind: 'action',
      intent: {
        sessionID: session.sessionID,
        phaseSeq: session.phaseSeq,
        expectedRevision: session.revision,
        identityEpoch: session.identityEpoch,
        idempotencyKey: createIdempotencyKey(),
        value,
      },
    });
  };
  const sendACK = useCallback(async () => {
    if (home?.kind !== 'pending_result') return;
    const sessionID = home.result.sessionID;
    // The server may remove this private projection even when its ACK response is lost.
    setViewedResult(home.result);
    setAckStatus({ sessionID, value: 'sending' });
    try {
      await acknowledgeRPSResult(sessionID);
      const refreshed = await refetchHome();
      setAckStatus(refreshed.isError ? { sessionID, value: 'failed' } : null);
      void queryClient.invalidateQueries({ queryKey: gameKeys.snapshot });
    } catch {
      setAckStatus({ sessionID, value: 'failed' });
      await refetchHome();
    }
  }, [home, queryClient, refetchHome]);
  useEffect(() => {
    if (
      home?.kind !== 'pending_result' ||
      !showPendingResult ||
      acked.current === home.result.sessionID ||
      resultRef.current?.querySelectorAll('[data-result-seat]').length !== 3
    )
      return;
    // On a short screen the full three-seat report can exceed two viewport heights.
    const resultElement = resultRef.current.querySelector('.rps-result__net-row');
    if (!resultElement || rulesOpen) return;
    let visible = false;
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!visible || document.visibilityState !== 'visible') return;
      timer = window.setTimeout(() => {
        acked.current = home.result.sessionID;
        void sendACK();
      }, 800);
    };
    const measure = () => {
      const box = resultElement.getBoundingClientRect();
      const height = Math.max(0, Math.min(window.innerHeight, box.bottom) - Math.max(0, box.top));
      const width = Math.max(0, Math.min(window.innerWidth, box.right) - Math.max(0, box.left));
      visible = width * height > 0 && width * height >= box.width * box.height * 0.5;
      schedule();
    };
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(
            (entries) => {
              visible = entries.some(
                (entry) => entry.isIntersecting && entry.intersectionRatio >= 0.5,
              );
              schedule();
            },
            { threshold: [0, 0.5] },
          );
    if (observer) observer.observe(resultElement);
    else {
      measure();
      window.addEventListener('scroll', measure, true);
      window.addEventListener('resize', measure);
    }
    document.addEventListener('visibilitychange', schedule);
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [home, rulesOpen, sendACK, showPendingResult]);
  const finishTutorial = async () => {
    setTutorialVisibility('closed');
    try {
      await markRPSTutorialSeen();
      setTutorialSaveFailed(false);
      await queryClient.invalidateQueries({ queryKey: gameKeys.snapshot });
    } catch {
      setTutorialSaveFailed(true);
    }
  };
  const queue = home?.kind === 'queue' ? home.queue : null;
  const queueRemaining = useQueryCountdown(
    rpsKeys.state,
    queue ? `${queue.id}:${queue.revision}` : 'none',
    queue?.deadline ?? null,
    queue?.serverNow ?? 0,
    reconcile,
  );
  const modes = home?.kind === 'idle' ? home.modes : snapshot.data?.rps.modes;
  const selectedConfig = modes?.[displayedMode];
  const gateOpen = Boolean(
    snapshot.data?.gamesEnabled && snapshot.data.rps.enabled && selectedConfig?.enabled,
  );
  const minimumRequired = selectedConfig
    ? displayedMode === 'standard'
      ? multiplyCredits(selectedConfig.base, 5)
      : selectedConfig.base
    : null;
  const available = snapshot.data ? spendableGameCredits(snapshot.data) : null;
  const affordable = Boolean(
    snapshot.data &&
    minimumRequired &&
    available &&
    creditsToMilli(available.total) >= creditsToMilli(minimumRequired),
  );
  const canQueue =
    gateOpen && affordable && homeQuery.isSuccess && !homeQuery.error && !snapshot.error;
  const deathmatchConfig = modes?.deathmatch;
  const deathmatchCommitment =
    deathmatchConfig && available
      ? queueCommitment('deathmatch', deathmatchConfig.base, available.total)
      : null;
  const deathmatchGateOpen = Boolean(
    snapshot.data?.gamesEnabled && snapshot.data.rps.enabled && deathmatchConfig?.enabled,
  );
  const deathmatchAffordable = Boolean(
    snapshot.data &&
    deathmatchConfig &&
    available &&
    creditsToMilli(available.total) >= creditsToMilli(deathmatchConfig.base),
  );
  const canQueueDeathmatch =
    deathmatchGateOpen &&
    deathmatchAffordable &&
    homeQuery.isSuccess &&
    !homeQuery.error &&
    !snapshot.error;
  const closeRules = useCallback(() => setRulesOpen(false), []);
  const header = (
    <GameHeader
      wallets={snapshot.data}
      game="rps"
      sound={sound}
      onRules={() => setRulesOpen(true)}
    />
  );
  const details = modeDetails(text, displayedMode, session?.ruleSnapshot ?? selectedConfig?.rules);
  const rulesDialog = <RPSRules open={rulesOpen} onClose={closeRules} details={details} />;
  const continuing = session || showPendingResult || home?.kind === 'queue';
  if (snapshot.isPending && !continuing)
    return (
      <div className="game-page rps-page">
        {header}
        <LoadingState label={text('common.loading')} />
        {rulesDialog}
      </div>
    );
  if (snapshot.error && !maintenance && !snapshot.data && !continuing)
    return (
      <div className="game-page rps-page">
        {header}
        <ErrorState error={snapshot.error} onRetry={() => void snapshot.refetch()} />
        {rulesDialog}
      </div>
    );
  if (
    (!snapshot.data || maintenance) &&
    !session &&
    !showPendingResult &&
    (maintenance || home?.kind !== 'queue')
  )
    return (
      <div className="game-page rps-page">
        {header}
        <p className="game-inline-notice game-inline-notice--warning">
          {text('common.maintenance')}
        </p>
        {rulesDialog}
      </div>
    );
  return (
    <div className={`game-page rps-page${session ? ' is-playing' : ''}`}>
      <GameHeader
        wallets={snapshot.data}
        game="rps"
        sound={sound}
        onRules={() => setRulesOpen(true)}
        onRankings={() => setRankingsOpen(true)}
        rankingsAvailable={Boolean(snapshot.data) && home?.kind !== 'pending_result'}
        tools={
          home?.kind === 'idle' && !shownResult
            ? [
                {
                  id: 'tutorial',
                  label: text('rps.tutorial.replay'),
                  icon: 'play',
                  onClick: () => {
                    setTutorialPage(0);
                    setTutorialVisibility('open');
                  },
                },
              ]
            : []
        }
      />
      <RandomnessProof
        game="rps"
        id={session?.sessionID ?? pending?.sessionID}
        terminal={!!pending && !session}
      />
      {maintenance ? (
        <p className="game-inline-notice game-inline-notice--warning">
          {text('common.maintenanceContinuation')}
        </p>
      ) : null}
      {snapshot.error && !maintenance ? (
        <ErrorState error={snapshot.error} onRetry={() => void snapshot.refetch()} />
      ) : null}
      {tutorialSaveFailed ? (
        <p className="game-inline-notice game-inline-notice--warning">
          {text('rps.tutorial.saveFailed')}
        </p>
      ) : null}
      {homeQuery.isPending ? <LoadingState label={text('common.loading')} /> : null}
      {homeQuery.error ? (
        isServiceStopped(homeQuery.error) ? (
          <p className="game-inline-notice game-inline-notice--warning">
            {text('common.serviceStopped')}
          </p>
        ) : (
          <ErrorState error={homeQuery.error} onRetry={() => void homeQuery.refetch()} />
        )
      ) : null}
      {shownResult ? (
        <PendingResult
          result={shownResult}
          ack={showPendingResult ? ack : 'viewed'}
          onACK={() => {
            acked.current = shownResult.sessionID;
            void sendACK();
          }}
          resultRef={resultRef}
          onDismiss={() => setViewedResult(null)}
        />
      ) : null}
      {queue ? (
        <Card className="rps-queue">
          <h2>
            <LobbyText name="rps.pendingQueue" />
          </h2>
          <p>
            <LobbyText name="rps.pendingQueuePrivacy" />
          </p>
          {queue.payment ? (
            <div>
              <p>
                <LobbyText name="rps.queuePayment" />
              </p>
              <GamePayment payment={queue.payment} />
            </div>
          ) : null}
          <p className="rps-queue-time">
            <LobbyModeName mode={queue.mode} /> <strong>{queueRemaining ?? 0}s</strong>
          </p>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={operationState !== 'idle'}
            onClick={() =>
              void execute({
                kind: 'cancel',
                queueID: queue.id,
                revision: queue.revision,
                key: createIdempotencyKey(),
              })
            }
          >
            <span>
              <LobbyText name="rps.cancelQueue" />
            </span>
          </button>
          {/* A reconnect notice can change height while the user is leaving. */}
          <StatusBadge
            tone={stream === 'connected' ? 'ok' : stream === 'disconnected' ? 'bad' : 'warn'}
          >
            {text(`rps.stream.${stream}` as 'rps.stream.connected')}
          </StatusBadge>
        </Card>
      ) : null}
      {session ? (
        <Match
          state={session}
          lease={lease}
          stream={stream}
          busy={operationState !== 'idle' || lease !== 'active'}
          onAction={action}
          onRefresh={reconcile}
          phaseEmphasis={phaseEmphasis}
          onSelection={() => playSound('select')}
        />
      ) : null}
      {home?.kind === 'idle' ? (
        <Card className="rps-lobby">
          <h2>{text('center.rps.title')}</h2>
          <p>{text('common.gamePaymentOrder')}</p>
          <div className="rps-modes">
            {RPS_MODES.map((mode) => {
              const config = modes?.[mode];
              const commitment =
                config && available ? queueCommitment(mode, config.base, available.total) : null;
              const open = Boolean(
                snapshot.data?.gamesEnabled && snapshot.data.rps.enabled && config?.enabled,
              );
              return (
                <button
                  type="button"
                  key={mode}
                  data-mode={mode}
                  className={displayedMode === mode ? 'is-selected' : ''}
                  aria-pressed={displayedMode === mode}
                  onClick={() => setSelectedMode(mode)}
                >
                  <GameHero kind="rps" />
                  <strong>
                    <LobbyModeName mode={mode} />
                  </strong>
                  <span>
                    <LobbyText name={`rps.mode.${mode}Help`} />
                  </span>
                  {config ? (
                    <>
                      <span>
                        <span>
                          <LobbyText name="rps.base" />:
                        </span>{' '}
                        <GameMoney wrapThousands value={config.base} />
                      </span>
                      <span>
                        <span>
                          <LobbyText name="rps.entry" />:
                        </span>{' '}
                        <GameMoney wrapThousands value={commitment!} />
                      </span>
                      <span>
                        <LobbyText name="rps.queueTime" seconds={config.queueSeconds} />
                      </span>
                    </>
                  ) : null}
                  <StatusBadge tone={open ? 'ok' : 'bad'}>
                    {text(open ? 'common.open' : 'common.closed')}
                  </StatusBadge>
                </button>
              );
            })}
          </div>
          {details ? (
            <p>
              {details.times} {details.fees}
            </p>
          ) : null}
          {gateOpen && !affordable ? (
            <p className="game-inline-notice game-inline-notice--danger">
              {text('rps.insufficient')}
            </p>
          ) : null}
          <GameActionBar
            cost={
              <GameMoney
                wrapThousands
                value={
                  selectedConfig && available
                    ? queueCommitment(displayedMode, selectedConfig.base, available.total)
                    : '0'
                }
              />
            }
          >
            <button
              type="button"
              className="nb-btn nb-btn--primary"
              ref={queueButton}
              disabled={!canQueue || operationState !== 'idle'}
              onClick={() => {
                if (displayedMode === 'deathmatch') setDeathmatchReview(true);
                else
                  void execute({
                    kind: 'queue',
                    mode: displayedMode,
                    token: rpsDeviceToken(),
                    confirmed: false,
                    key: createIdempotencyKey(),
                  });
              }}
            >
              <span>
                <Trans
                  i18nKey={gameCopyKeys['rps.queue']}
                  components={{
                    term: lobbyTerm,
                    mode: <LobbyModeName mode={displayedMode} />,
                  }}
                />
              </span>
            </button>
          </GameActionBar>
        </Card>
      ) : null}
      {snapshot.data && home?.kind !== 'pending_result' ? (
        <div id="game-rankings" tabIndex={-1}>
          <Fold
            title={<RankingText name={gameCopyKeys['rps.leaderboard.title']} />}
            open={rankingsOpen}
            onOpenChange={setRankingsOpen}
            lazy
          >
            <RPSRankings mode={displayedMode} />
          </Fold>
          <GamePrivacyLink pending={homeQuery.isPending} />
        </div>
      ) : null}
      <ConfirmDialog
        open={deathmatchReview && home?.kind === 'idle' && operationState !== 'unknown'}
        triggerRef={queueButton}
        title={<LobbyModeName mode="deathmatch" />}
        description={
          <Trans
            i18nKey={gameCopyKeys['rps.deathmatchReview']}
            components={{ term: lobbyTerm, mode: <LobbyModeName mode="deathmatch" /> }}
          />
        }
        confirmLabel={
          <span className="rps-confirm-action">
            <Trans
              i18nKey={gameCopyKeys['rps.deathmatchConfirm']}
              components={{ term: lobbyTerm, mode: <LobbyModeName mode="deathmatch" /> }}
            />
          </span>
        }
        danger
        confirmDisabled={!canQueueDeathmatch || operationState !== 'idle'}
        onCancel={() => setDeathmatchReview(false)}
        onConfirm={() =>
          void execute({
            kind: 'queue',
            mode: 'deathmatch',
            token: rpsDeviceToken(),
            confirmed: true,
            key: createIdempotencyKey(),
          })
        }
      >
        {available ? <GamePayment payment={available} /> : null}
        {deathmatchCommitment ? (
          <p>
            <strong>
              <LobbyText name="rps.entry" />:
            </strong>{' '}
            <GameMoney wrapThousands value={deathmatchCommitment} />
          </p>
        ) : null}
      </ConfirmDialog>
      {tutorialOpen ? (
        <Tutorial
          page={tutorialPage}
          onPage={setTutorialPage}
          onSkip={() => {
            setTutorialVisibility('closed');
          }}
          onFinish={() => void finishTutorial()}
        />
      ) : null}
      {operationState === 'unknown' ? (
        <div className="game-inline-notice game-inline-notice--warning" role="alert">
          <p>{text('common.responseUnknown')}</p>
          <div className="game-state-actions">
            <button type="button" className="nb-btn nb-btn--secondary" onClick={reconcile}>
              {text('common.retry')}
            </button>
            {operation ? (
              <button
                type="button"
                className="nb-btn nb-btn--primary"
                onClick={() => void execute(operation)}
              >
                {text('fishing.unknown.replay')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {operationError && operationState !== 'unknown' && !isConflict(operationError) ? (
        <ErrorState error={operationError} onRetry={reconcile} />
      ) : null}
      {rulesDialog}
    </div>
  );
}
