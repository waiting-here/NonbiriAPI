import { Trans } from 'react-i18next';
import { CreditNumber } from '@shared/components/CreditNumber';
import { Fold } from '@shared/components/ui/Fold';
import { GameActionBar } from '../common/GameActionBar';
import { useRankingDestination } from '../common/rankingNavigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { Card, ErrorState, LoadingState } from '@shared/components/States';
import { StatusBadge } from '@shared/components/ui/StatusBadge';
import { gameCopyKeys, useGameCopy } from '../copy';
import { RankingText } from '../common/RankingText';
import { GameRulesDialog, type GameRulesSection } from '../common/GameRulesDialog';
import {
  createIdempotencyKey,
  isConflict,
  isMaintenance,
  isResponseUnknown,
} from '../common/request';
import { creditsToMilli, formatCredits } from '../common/strict';
import { useQueryCountdown } from '../common/countdown';
import { useGameSound } from '../common/useGameSound';
import { GameHeader } from '../common/GameHeader';
import { RandomnessProof } from '../common/RandomnessProof';
import { keepGameLease, type GameLeaseState } from '../common/lease';
import { useGameSettlement } from '../common/useGameSettlement';
import { GameMoney } from '../common/GameMoney';
import { GamePayment } from '../common/GamePayment';
import { spendableGameCredits } from '../common/spendable';
import { LinkLinkLeaderboard } from './LinkLinkLeaderboard';
import { LINKLINK_SPECS, type LinkLinkSpec } from '../common/types';
import { gameKeys, useGamesSnapshot } from '../common/snapshot';
import {
  abandonLinkLink,
  linkLinkKeys,
  matchLinkLink,
  hintLinkLink,
  renewLinkLinkLease,
  startLinkLink,
  useLinkLinkCurrent,
} from './api';
import { boardWasRearranged, shouldApplyLinkLinkReplacement } from './normalize';
import { LinkBoard } from './LinkBoard';
import type { MatchAnimation } from './MatchEffect';
import type {
  LinkLinkCoordinate,
  LinkLinkCurrent,
  LinkLinkMatchIntent,
  LinkLinkHintIntent,
  LinkLinkHint,
  LinkLinkState,
  LinkLinkSummary,
} from './types';
import './linklink.css';

type MutationIntent =
  | { readonly kind: 'start'; readonly spec: LinkLinkSpec; readonly key: string }
  | { readonly kind: 'match'; readonly value: LinkLinkMatchIntent }
  | { readonly kind: 'hint'; readonly value: LinkLinkHintIntent }
  | {
      readonly kind: 'abandon';
      readonly sessionID: string;
      readonly revision: string;
      readonly key: string;
    };
type LinkFeedback = 'accepted' | 'rejected' | 'rearranged' | 'hint' | 'refreshed';

function isActiveLinkLink(value: LinkLinkCurrent | undefined): value is LinkLinkState {
  return value?.kind === 'active';
}

function isLinkLinkSummary(value: LinkLinkCurrent | undefined): value is LinkLinkSummary {
  return value?.kind === 'summary';
}

function LinkLinkRules({
  open,
  onClose,
  legacy,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly legacy: boolean;
}) {
  const { text } = useGameCopy();
  const sections: readonly GameRulesSection[] = (
    ['goal', 'board', 'path', 'score', 'shuffle', 'clock', 'recovery', 'abandon'] as const
  ).map((section) => ({
    title: text(`linklink.rules.${section}Title`),
    paragraphs: [
      legacy && (section === 'score' || section === 'shuffle')
        ? text(`linklink.rules.${section}LegacyBody`)
        : text(`linklink.rules.${section}Body`),
    ],
  }));
  return (
    <GameRulesDialog
      open={open}
      title={text('linklink.rules.title')}
      closeLabel={text('common.closeRules')}
      sections={sections}
      onClose={onClose}
    />
  );
}

function SpecGridEmblem({ spec }: { readonly spec: LinkLinkSpec }) {
  const cells = spec === '6x8' ? 6 : spec === '8x8' ? 9 : 16;
  const side = spec === '6x8' ? 3 : spec === '8x8' ? 3 : 4;
  const size = side === 4 ? 4.2 : 5.6;
  const gap = side === 4 ? 1.8 : 2.2;
  const offset = side === 4 ? 3.8 : 4.4;
  return (
    <svg className="linklink-spec-icon" viewBox="0 0 30 30" aria-hidden="true" focusable="false">
      <rect x="1.5" y="1.5" width="27" height="27" rx="6" className="linklink-spec-icon__frame" />
      {Array.from({ length: cells }, (_, index) => {
        const r = Math.floor(index / side);
        const c = index % side;
        if (spec === '6x8' && r >= 2) return null;
        const yShift = spec === '6x8' ? 3.5 : 0;
        return (
          <rect
            key={index}
            x={offset + c * (size + gap)}
            y={offset + yShift + r * (size + gap)}
            width={size}
            height={size}
            rx="1.4"
            className={
              index === 0 || index === cells - 1
                ? 'linklink-spec-icon__pair'
                : 'linklink-spec-icon__cell'
            }
          />
        );
      })}
    </svg>
  );
}

function SummaryCrest({ completed }: { readonly completed: boolean }) {
  return (
    <svg
      className="linklink-summary__crest"
      viewBox="0 0 56 56"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="28" cy="28" r="25" className="linklink-summary__crest-halo" />
      {completed ? (
        <>
          <path
            d="m28 10 4.6 9.8 10.8 1.4-7.9 7.5 2 10.7L28 34.2l-9.5 5.2 2-10.7-7.9-7.5 10.8-1.4L28 10Z"
            className="linklink-summary__crest-star"
          />
          <circle cx="28" cy="26" r="4" className="linklink-summary__crest-core" />
        </>
      ) : (
        <>
          <circle cx="28" cy="28" r="14" className="linklink-summary__crest-ring" />
          <path d="M28 20v9l6 4" className="linklink-summary__crest-hand" />
        </>
      )}
    </svg>
  );
}

function SummaryCard({
  summary,
  newGameRef,
  onNew,
}: {
  readonly summary: LinkLinkSummary;
  readonly newGameRef: Ref<HTMLButtonElement>;
  readonly onNew: () => void;
}) {
  const { text } = useGameCopy();
  const elapsed = Math.max(0, Math.min(summary.terminalAt, summary.deadline) - summary.startedAt);
  const remaining = Math.max(0, summary.deadline - summary.terminalAt);
  const completed = summary.terminalReason === 'completed';
  return (
    <Card className={`linklink-summary linklink-summary--${summary.terminalReason}`}>
      <div className="linklink-summary__hero">
        {completed ? (
          <div className="linklink-summary__sparks" aria-hidden="true">
            {Array.from({ length: 8 }, (_, idx) => (
              <i key={idx} style={{ '--spark-idx': idx } as React.CSSProperties} />
            ))}
          </div>
        ) : null}
        <SummaryCrest completed={completed} />
        <p className="eyebrow">{text(`linklink.summary.${summary.terminalReason}`)}</p>
        <h2 className="linklink-spec-name">{text(`linklink.spec`, { spec: summary.spec })}</h2>
      </div>
      <dl className="linklink-facts">
        <div className="linklink-facts__score">
          <dt>{text('linklink.summary.score')}</dt>
          <dd>
            {summary.score === null ? (
              text('linklink.summary.none')
            ) : (
              <CreditNumber value={formatCredits(summary.score)} />
            )}
          </dd>
        </div>
        <div>
          <dt>
            {text('linklink.progress', {
              removed: summary.pairsRemoved,
              total: summary.totalPairs,
            })}
          </dt>
          <dd>
            {summary.pairsRemoved}/{summary.totalPairs}
          </dd>
        </div>
        <div>
          <dt>{text('linklink.summary.elapsed')}</dt>
          <dd>{text('linklink.summary.seconds', { seconds: elapsed })}</dd>
        </div>
        <div>
          <dt>{text('linklink.summary.remaining')}</dt>
          <dd>{text('linklink.summary.seconds', { seconds: remaining })}</dd>
        </div>
      </dl>
      <button
        type="button"
        ref={newGameRef}
        className="nb-btn nb-btn--primary linklink-summary__cta"
        onClick={onNew}
      >
        {text('linklink.summary.new')}
      </button>
      <div className="linklink-summary__payment">
        <p>{text('common.entryPayment')}</p>
        <GamePayment payment={summary.payment} />
      </div>
    </Card>
  );
}

function LinkCountdown({ state, onElapsed }: { state: LinkLinkState; onElapsed: () => void }) {
  const { text } = useGameCopy();
  const remaining = useQueryCountdown(
    linkLinkKeys.current,
    state.sessionID + ':' + state.revision,
    state.deadline,
    state.serverNow,
    onElapsed,
  );
  const seconds = remaining ?? 0;
  const totalSeconds = Math.max(1, state.deadline - state.startedAt);
  const ratio = Math.max(0, Math.min(1, seconds / totalSeconds));
  const tone = seconds <= 10 ? 'danger' : seconds <= 30 ? 'warn' : 'normal';
  return (
    <div className="linklink-timer" data-tone={tone}>
      <p className="linklink-countdown">{text('linklink.remaining', { seconds })}</p>
      <div className="linklink-timer-bar" aria-hidden="true">
        <span
          className="linklink-timer-bar__fill"
          style={{ transform: `scaleX(${ratio.toFixed(4)})` }}
        />
      </div>
    </div>
  );
}

export function LinkLinkGame() {
  const { text, language } = useGameCopy();
  const sound = useGameSound('linklink');
  const playSound = sound.play;
  const queryClient = useQueryClient();
  const [playing, setPlaying] = useState(false);
  const snapshot = useGamesSnapshot({ paused: playing });
  const maintenance = isMaintenance(snapshot.error);
  const current = useLinkLinkCurrent(Boolean(snapshot.data || (snapshot.error && !maintenance)));
  const activeSession = isActiveLinkLink(current.data);
  if (activeSession !== playing) setPlaying(activeSession);
  const matchSequence = useRef({ id: '', at: -Infinity, count: 0 });
  const [comboDisplay, setComboDisplay] = useState<{
    readonly sessionID: string;
    readonly count: number;
    readonly pulse: number;
  } | null>(null);
  const previousSoundState = useRef<{
    readonly value: LinkLinkCurrent | undefined;
    readonly fetched: boolean;
  } | null>(null);
  useEffect(() => {
    const previous = previousSoundState.current;
    previousSoundState.current = { value: current.data, fetched: current.isFetchedAfterMount };
    const before = previous?.value;
    const next = current.data;
    if (
      !previous?.fetched ||
      !current.isFetchedAfterMount ||
      before?.kind !== 'active' ||
      !next ||
      before.sessionID !== next.sessionID
    )
      return;
    if (next.kind === 'summary') {
      playSound(next.terminalReason === 'completed' ? 'win' : 'end');
    } else if (
      BigInt(next.revision) > BigInt(before.revision) &&
      next.pairsRemoved > before.pairsRemoved
    ) {
      const at = performance.now();
      const previousMatch = matchSequence.current;
      const count =
        previousMatch.id === next.sessionID && at - previousMatch.at < 2200
          ? previousMatch.count + 1
          : 1;
      matchSequence.current = { id: next.sessionID, at, count };
      setComboDisplay((prev) => ({
        sessionID: next.sessionID,
        count,
        pulse: (prev?.pulse ?? 0) + 1,
      }));
      if (boardWasRearranged(before, next)) playSound('link_shuffle');
      else playSound('link_match', { chain: count });
    }
  }, [current.data, current.isFetchedAfterMount, playSound]);
  useEffect(() => {
    if (!comboDisplay || comboDisplay.count < 2) return undefined;
    const timer = window.setTimeout(() => setComboDisplay(null), 2400);
    return () => window.clearTimeout(timer);
  }, [comboDisplay]);
  const [selectedSpec, setSelectedSpec] = useState<LinkLinkSpec>('6x8');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rankingsOpen, setRankingsOpen] = useState(false);
  useRankingDestination(snapshot.isPending || (!maintenance && current.isPending), {
    show: setRankingsOpen,
  });
  const startButton = useRef<HTMLButtonElement>(null);
  const newGameButton = useRef<HTMLButtonElement>(null);
  const [review, setReview] = useState<'lobby' | 'summary' | null>(null);
  const [abandonReview, setAbandonReview] = useState(false);
  const [selection, setSelection] = useState<{
    readonly identity: string;
    readonly coordinate: LinkLinkCoordinate;
  } | null>(null);
  const [mutation, setMutation] = useState<MutationIntent | null>(null);
  const [mutationState, setMutationState] = useState<'idle' | 'sending' | 'unknown'>('idle');
  const [mutationError, setMutationError] = useState<unknown>(null);
  const [animation, setAnimation] = useState<MatchAnimation | null>(null);
  const [hintState, setHintState] = useState<{
    readonly identity: string;
    readonly hint: LinkLinkHint;
  } | null>(null);
  useEffect(() => {
    if (!animation) return;
    const timer = window.setTimeout(() => setAnimation(null), 650);
    return () => window.clearTimeout(timer);
  }, [animation]);
  const [feedbackState, setFeedbackState] = useState<{
    readonly identity: string;
    readonly value: LinkFeedback;
  } | null>(null);
  const [leaseState, setLeaseState] = useState<GameLeaseState | null>(null);
  const state: LinkLinkState | null = isActiveLinkLink(current.data) ? current.data : null;
  const summary: LinkLinkSummary | null = isLinkLinkSummary(current.data) ? current.data : null;
  useGameSettlement(summary?.sessionID);
  const refetchCurrent = current.refetch;
  const stateIdentity = state ? `${state.sessionID}:${state.revision}` : null;
  const selected = selection?.identity === stateIdentity ? selection.coordinate : null;
  const hint = hintState?.identity === stateIdentity ? hintState.hint : null;
  const feedback = feedbackState?.identity === stateIdentity ? feedbackState.value : null;
  const sessionID = state?.sessionID ?? null;
  const playArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sessionID) return;
    const frame = requestAnimationFrame(() => {
      playArea.current?.scrollIntoView?.({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [sessionID]);
  const lease = sessionID
    ? leaseState?.sessionID === sessionID
      ? leaseState.value
      : 'renewing'
    : 'none';

  const reconcile = useCallback(async () => {
    await refetchCurrent();
    await queryClient.invalidateQueries({ queryKey: gameKeys.snapshot });
  }, [queryClient, refetchCurrent]);
  const reconcileElapsed = useCallback(() => void reconcile(), [reconcile]);

  useEffect(() => {
    if (!sessionID) return undefined;
    return keepGameLease(sessionID, renewLinkLinkLease, setLeaseState, refetchCurrent);
  }, [refetchCurrent, sessionID]);

  const adopt = useCallback(
    (value: LinkLinkState | LinkLinkSummary) => {
      let applied = false;
      queryClient.setQueryData<LinkLinkCurrent>(linkLinkKeys.current, (cached) => {
        if (!shouldApplyLinkLinkReplacement(cached, value)) return cached;
        applied = true;
        return value;
      });
      return applied;
    },
    [queryClient],
  );

  const sending = useRef(false);
  const execute = useCallback(
    async (intent: MutationIntent) => {
      if (sending.current) return;
      sending.current = true;
      setMutation(intent);
      setMutationState('sending');
      setMutationError(null);
      setFeedbackState(null);
      try {
        if (intent.kind === 'start') {
          if (!adopt(await startLinkLink(intent.spec, intent.key))) await refetchCurrent();
          setReview(null);
        } else if (intent.kind === 'match') {
          const before = isActiveLinkLink(current.data) ? current.data : null;
          const { result: next, path } = await matchLinkLink(intent.value);
          const applied = adopt(next);
          if (!applied) await refetchCurrent();
          if (
            applied &&
            before &&
            before.sessionID === intent.value.sessionID &&
            before.revision === intent.value.expectedRevision
          ) {
            setAnimation({
              key: intent.value.idempotencyKey,
              before,
              pair: [intent.value.first, intent.value.second],
              path,
            });
          }
          setFeedbackState(
            applied && isActiveLinkLink(next)
              ? {
                  identity: `${next.sessionID}:${next.revision}`,
                  value: before && boardWasRearranged(before, next) ? 'rearranged' : 'accepted',
                }
              : null,
          );
        } else if (intent.kind === 'hint') {
          const { result: next, hint: nextHint, reshuffled } = await hintLinkLink(intent.value);
          const applied = adopt(next);
          const cached = queryClient.getQueryData<LinkLinkCurrent>(linkLinkKeys.current);
          const currentReply =
            applied ||
            (cached?.kind === 'active' &&
              cached.sessionID === next.sessionID &&
              cached.revision === next.revision);
          if (!currentReply) await refetchCurrent();
          if (currentReply) {
            setHintState(
              nextHint ? { identity: `${next.sessionID}:${next.revision}`, hint: nextHint } : null,
            );
            setFeedbackState({
              identity: `${next.sessionID}:${next.revision}`,
              value: reshuffled ? 'refreshed' : 'hint',
            });
          }
        } else {
          if (!adopt(await abandonLinkLink(intent.sessionID, intent.revision, intent.key)))
            await refetchCurrent();
          setAbandonReview(false);
        }
        setMutation(null);
        setMutationState('idle');
        setSelection(null);
        // Matching and hinting do not change wallets or game availability.
        if (intent.kind === 'start')
          void queryClient.invalidateQueries({ queryKey: gameKeys.snapshot });
      } catch (error) {
        setMutationError(error);
        if (intent.kind === 'start') setReview(null);
        if (intent.kind === 'abandon') setAbandonReview(false);
        if (isResponseUnknown(error)) setMutationState('unknown');
        else {
          setMutation(null);
          setMutationState('idle');
          setSelection(null);
          if (intent.kind === 'match')
            setFeedbackState({
              identity: `${intent.value.sessionID}:${intent.value.expectedRevision}`,
              value: 'rejected',
            });
          if (isConflict(error)) await reconcile();
        }
      } finally {
        sending.current = false;
      }
    },
    [adopt, current.data, queryClient, reconcile, refetchCurrent],
  );

  const chooseTile = useCallback(
    (coordinate: LinkLinkCoordinate) => {
      if (!state || sending.current || mutationState !== 'idle' || lease !== 'active') return;
      playSound('select');
      if (!selected) {
        setSelection({ identity: `${state.sessionID}:${state.revision}`, coordinate });
        return;
      }
      if (selected.row === coordinate.row && selected.col === coordinate.col) {
        setSelection(null);
        return;
      }
      void execute({
        kind: 'match',
        value: {
          sessionID: state.sessionID,
          expectedRevision: state.revision,
          first: selected,
          second: coordinate,
          idempotencyKey: createIdempotencyKey(),
        },
      });
    },
    [state, mutationState, lease, playSound, selected, execute],
  );
  const selectRef = useRef(chooseTile);
  useLayoutEffect(() => {
    selectRef.current = chooseTile;
  }, [chooseTile]);
  const selectTile = useCallback(
    (coordinate: LinkLinkCoordinate) => selectRef.current(coordinate),
    [],
  );
  const pendingPair =
    mutation?.kind === 'match' && mutationState !== 'idle'
      ? [mutation.value.first, mutation.value.second]
      : null;

  const spec = snapshot.data?.linklink.specs[selectedSpec];
  const freeSpec = creditsToMilli(spec?.price ?? '0') === 0n;
  const gateOpen = Boolean(
    snapshot.data?.gamesEnabled && snapshot.data.linklink.enabled && spec?.enabled,
  );
  const affordable = Boolean(
    snapshot.data &&
    spec &&
    creditsToMilli(spendableGameCredits(snapshot.data).total) >= creditsToMilli(spec.price),
  );
  const canStart = current.isSuccess && gateOpen && affordable;
  const closeRules = useCallback(() => setRulesOpen(false), []);
  const header = (
    <GameHeader
      wallets={snapshot.data}
      game="linklink"
      sound={sound}
      onRules={() => setRulesOpen(true)}
    />
  );
  const rulesDialog = (
    <LinkLinkRules open={rulesOpen} onClose={closeRules} legacy={state?.rulesVersion === 1} />
  );

  if (snapshot.isPending && !state)
    return (
      <div className="game-page linklink-page">
        {header}
        <LoadingState label={text('common.loading')} />
        {rulesDialog}
      </div>
    );
  if (snapshot.error && !maintenance && !state)
    return (
      <div className="game-page linklink-page">
        {header}
        <ErrorState error={snapshot.error} onRetry={() => void snapshot.refetch()} />
        {rulesDialog}
      </div>
    );
  if ((!snapshot.data || maintenance) && !state)
    return (
      <div className="game-page linklink-page">
        {header}
        <p className="game-inline-notice game-inline-notice--warning">
          {text('common.maintenance')}
        </p>
        {rulesDialog}
      </div>
    );

  return (
    <div className={`game-page linklink-page${state ? ' is-playing' : ''}`}>
      <GameHeader
        wallets={snapshot.data}
        game="linklink"
        sound={sound}
        onRules={() => setRulesOpen(true)}
        onRankings={() => setRankingsOpen(true)}
        rankingsAvailable={current.isSuccess && !state && !maintenance}
      />
      <RandomnessProof
        game="linklink"
        id={state?.sessionID ?? summary?.sessionID}
        terminal={!!summary && !state}
      />
      {maintenance ? (
        <p className="game-inline-notice game-inline-notice--warning">
          {text('common.maintenanceContinuation')}
        </p>
      ) : null}
      {state && snapshot.error && !maintenance ? (
        <ErrorState error={snapshot.error} onRetry={() => void snapshot.refetch()} />
      ) : null}
      {current.isPending ? <LoadingState label={text('common.loading')} /> : null}
      {current.error && !state ? (
        <ErrorState error={current.error} onRetry={() => void current.refetch()} />
      ) : null}
      {state ? (
        <div ref={playArea} className="linklink-active">
          <Card className="linklink-status">
            <div className="linklink-heading">
              <div className="linklink-heading__main">
                <div className="linklink-heading__title-row">
                  <h2 className="linklink-spec-name">
                    {text('linklink.spec', { spec: state.spec })}
                  </h2>
                  {comboDisplay &&
                  comboDisplay.sessionID === state.sessionID &&
                  comboDisplay.count >= 2 ? (
                    <span
                      key={comboDisplay.pulse}
                      className="linklink-combo-badge"
                      aria-hidden="true"
                    >
                      {language === 'zh'
                        ? `连击 ×${comboDisplay.count}`
                        : `Combo ×${comboDisplay.count}`}
                    </span>
                  ) : null}
                </div>
                <LinkCountdown state={state} onElapsed={reconcileElapsed} />
              </div>
              <StatusBadge
                tone={
                  lease === 'active'
                    ? 'ok'
                    : lease === 'lost' || lease === 'stopped'
                      ? 'bad'
                      : 'warn'
                }
              >
                {lease === 'active'
                  ? text('linklink.playing')
                  : lease === 'renewing'
                    ? text('common.leaseRenewing')
                    : lease === 'stopped'
                      ? text('common.serviceStopped')
                      : text('common.leaseLost')}
              </StatusBadge>
            </div>
            <Fold title={text('common.entryPayment')} plain>
              <GamePayment payment={state.payment} />
            </Fold>
            <div className="linklink-progress">
              <progress max={state.totalPairs} value={state.pairsRemoved} />
              <span>
                {text('linklink.progress', {
                  removed: state.pairsRemoved,
                  total: state.totalPairs,
                })}
              </span>
            </div>
            <p
              className={`linklink-feedback${feedback === 'rejected' ? ' is-warning' : ''}`}
              role="status"
            >
              {selected && !pendingPair
                ? text('linklink.choosePartner')
                : feedback === 'rejected'
                  ? text('linklink.matchRejected')
                  : feedback === 'rearranged'
                    ? text('linklink.rearranged')
                    : feedback === 'hint'
                      ? text('linklink.hintHelp')
                      : feedback === 'refreshed'
                        ? text('linklink.refreshed')
                        : text('linklink.selectFirst')}
            </p>
          </Card>
          <LinkBoard
            state={state}
            selected={selected}
            busy={mutationState !== 'idle' || lease !== 'active'}
            animation={animation?.before.sessionID === state.sessionID ? animation : null}
            hint={hint}
            pending={pendingPair}
            onSelect={selectTile}
          />
          <div className="linklink-controls-bar">
            {state.rulesVersion === 2 ? (
              <button
                type="button"
                className="nb-btn nb-btn--primary linklink-hint"
                disabled={
                  mutationState !== 'idle' ||
                  lease !== 'active' ||
                  state.opportunitiesRemaining === 0
                }
                onClick={() =>
                  void execute({
                    kind: 'hint',
                    value: {
                      sessionID: state.sessionID,
                      expectedRevision: state.revision,
                      idempotencyKey: createIdempotencyKey(),
                    },
                  })
                }
              >
                {text('linklink.hintButton', { count: state.opportunitiesRemaining })}
              </button>
            ) : null}
            <button
              type="button"
              className="nb-btn nb-btn--secondary linklink-abandon"
              disabled={mutationState !== 'idle' || lease !== 'active'}
              onClick={() => setAbandonReview(true)}
            >
              {text('linklink.abandon')}
            </button>
          </div>
        </div>
      ) : summary ? (
        <>
          {animation?.before.sessionID === summary.sessionID ? (
            <LinkBoard
              state={animation.before}
              selected={null}
              pending={null}
              busy
              animation={animation}
              hint={null}
              onSelect={() => undefined}
            />
          ) : null}
          <SummaryCard
            summary={summary}
            newGameRef={newGameButton}
            onNew={() => {
              setSelectedSpec(summary.spec);
              setAnimation(null);
              setReview('summary');
            }}
          />
        </>
      ) : null}
      {!state ? (
        <Card className="linklink-lobby">
          <h2>{text(freeSpec ? 'linklink.startReviewFree' : 'linklink.startReview')}</h2>
          <p className="game-inline-notice game-inline-notice--warning">
            {text('linklink.noRegularReward')}
          </p>
          <div className="linklink-specs">
            {LINKLINK_SPECS.map((value) => {
              const valueSpec = snapshot.data?.linklink.specs[value];
              const open = Boolean(
                snapshot.data?.gamesEnabled && snapshot.data.linklink.enabled && valueSpec?.enabled,
              );
              return (
                <button
                  type="button"
                  key={value}
                  data-spec={value}
                  className={selectedSpec === value ? 'is-selected' : ''}
                  aria-pressed={selectedSpec === value}
                  onClick={() => setSelectedSpec(value)}
                >
                  <div className="linklink-spec-card__head">
                    <SpecGridEmblem spec={value} />
                    <strong className="linklink-spec-name">
                      {text('linklink.spec', { spec: value })}
                    </strong>
                  </div>
                  <div className="linklink-spec-card__meta">
                    <span>
                      {valueSpec ? <GameMoney wrapThousands value={valueSpec.price} /> : '—'}
                    </span>
                    <span>
                      {valueSpec ? text('linklink.seconds', { seconds: valueSpec.seconds }) : '—'}
                    </span>
                  </div>
                  <StatusBadge tone={open ? 'ok' : 'bad'}>
                    {open ? text('common.open') : text('linklink.specClosed')}
                  </StatusBadge>
                </button>
              );
            })}
          </div>
          {gateOpen && !affordable ? (
            <p className="game-inline-notice game-inline-notice--danger">
              {text('linklink.lowBalance')}
            </p>
          ) : null}
          <GameActionBar cost={<GameMoney wrapThousands value={spec?.price ?? '0'} />}>
            <button
              type="button"
              className="nb-btn nb-btn--primary"
              ref={startButton}
              disabled={!canStart || mutationState !== 'idle'}
              onClick={() => setReview('lobby')}
            >
              {text('linklink.start', { spec: selectedSpec })}
            </button>
          </GameActionBar>
        </Card>
      ) : null}
      {current.isSuccess && !state && !maintenance ? (
        <div id="game-rankings" tabIndex={-1}>
          <Fold
            title={<RankingText name={gameCopyKeys['linklink.scoreBoard']} />}
            open={rankingsOpen}
            onOpenChange={setRankingsOpen}
            lazy
          >
            <LinkLinkLeaderboard spec={selectedSpec} onSpecChange={setSelectedSpec} />
          </Fold>
        </div>
      ) : null}
      <ConfirmDialog
        open={review !== null}
        triggerRef={review === 'summary' ? newGameButton : startButton}
        title={text(freeSpec ? 'linklink.startReviewFree' : 'linklink.startReview')}
        description={
          <Trans
            i18nKey={gameCopyKeys['linklink.startConsequences']}
            components={{ term: <span className="game-review-term" /> }}
          />
        }
        confirmLabel={text('linklink.start', { spec: selectedSpec })}
        busy={mutationState === 'sending'}
        confirmDisabled={!canStart || mutationState !== 'idle'}
        showClose
        onCancel={() => setReview(null)}
        onConfirm={() =>
          void execute({ kind: 'start', spec: selectedSpec, key: createIdempotencyKey() })
        }
      >
        <p>
          <strong className="linklink-spec-name">
            {text('linklink.spec', { spec: selectedSpec })}
          </strong>{' '}
          · {spec ? <GameMoney wrapThousands value={spec.price} /> : null}
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={abandonReview && Boolean(state)}
        title={text('linklink.abandonTitle')}
        description={text('linklink.abandonBody')}
        confirmLabel={text('linklink.confirmAbandon')}
        cancelLabel={text('linklink.keep')}
        danger
        confirmDisabled={mutationState !== 'idle' || lease !== 'active'}
        onCancel={() => setAbandonReview(false)}
        onConfirm={() => {
          if (state)
            void execute({
              kind: 'abandon',
              sessionID: state.sessionID,
              revision: state.revision,
              key: createIdempotencyKey(),
            });
        }}
      />
      {mutationState === 'unknown' ? (
        <div className="game-inline-notice game-inline-notice--warning" role="alert">
          <p>{text('common.responseUnknown')}</p>
          <div className="game-state-actions">
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              onClick={() => void reconcile()}
            >
              {text('common.retry')}
            </button>
            {mutation ? (
              <button
                type="button"
                className="nb-btn nb-btn--primary"
                onClick={() => void execute(mutation)}
              >
                {text('fishing.unknown.replay')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {mutationError && mutationState !== 'unknown' && !isConflict(mutationError) ? (
        <ErrorState error={mutationError} onRetry={() => void reconcile()} />
      ) : null}
      {rulesDialog}
    </div>
  );
}
