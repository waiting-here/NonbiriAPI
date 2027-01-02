import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { GameBackLink, GameNavigationText } from '../common/GameBackLink';
import { ApiError } from '@shared/query/http';
import type { Match } from '../companion/api';
import { useUserSession } from '../../data';
import { useGameCenterReturn } from '../../components/directoryNavigation';
import { useQueryCountdown } from '../common/countdown';
import {
  duelKeys,
  useDuel,
  readHistory,
  readDetail,
  readRounds,
  type DuelIntent,
} from '../common/duel/api';
import { DuelDialog } from '../common/duel/Dialog';
import type { DuelLobbyContext, Page, DuelRound } from '../common/duel/types';
import { useDuelText } from '../common/duel/copy';
import { spendableGameCredits } from '../common/spendable';
import { formatCredits } from '../common/strict';
import { RandomnessProof } from '../common/RandomnessProof';
import { GwentLeaderboard } from './Leaderboard';
import { gwentCodec, type Deck, type Action, type View, type Round } from './types';
import { useGwentText } from './copy';
import '../common/duel/duel.css';
import './gwent.css';

export interface GwentCompanion {
  match?: Match;
  busy: boolean;
  readOnly?: boolean;
  opponent: string;
  onStart?: (deck: Deck) => void;
  onAction?: (action: Action) => void;
  onAbandon?: () => void;
  onRefresh?: () => void;
}
const channel = 'nonbiri.gwent';
export function GwentGame({
  config,
  wallets,
  accepting,
  refreshWallets,
  companion,
}: DuelLobbyContext & { companion?: GwentCompanion }) {
  const t = useGwentText(),
    text = useDuelText(),
    navigate = useNavigate();
  const returnState = useGameCenterReturn();
  const account = useUserSession(false);
  const duel = useDuel(gwentCodec, refreshWallets, !companion);
  const frame = useRef<HTMLIFrameElement>(null);
  const fallback = useRef<HTMLDivElement>(null);
  const focusOnMount = useRef<HTMLIFrameElement>(null);
  const activeRead = useRef<AbortController | null>(null);
  const lastIntent = useRef<Extract<DuelIntent, { kind: 'queue' }> | null>(null);
  const [frameVersion, setFrameVersion] = useState(0);
  const [frameStatus, setFrameStatus] = useState<{
    accountID: string | null;
    status: 'mounted' | 'failed';
  } | null>(null);
  const [rematchFor, setRematchFor] = useState<{ accountID: string | null } | null>(null);
  const [height, setHeight] = useState(1),
    [rankings, setRankings] = useState(false),
    [bridgeError, setBridgeError] = useState<string | null>(null),
    [proof, setProof] = useState<{
      id: string;
      terminal: boolean;
      accountID: string | null;
    } | null>(null);
  const home = companion ? undefined : duel.query.data,
    current = home?.current,
    queue = home?.queue;
  const remaining = useQueryCountdown(
    duelKeys.state(gwentCodec.game),
    current ? `${current.id}:${current.phaseSeq}` : (queue?.id ?? 'idle'),
    current?.deadline ?? queue?.deadline ?? null,
    home?.serverNow ?? 0,
    duel.refresh,
  );
  const error = companion ? null : (duel.error ?? duel.query.error);
  const feedback = duel.uncertain
    ? text('common.theResponseIsUnconfirmedRetryTheSame')
    : error instanceof ApiError && error.code === 'insufficient_credits'
      ? text('common.insufficientAvailableCreditsCheckYourWallets')
      : error
        ? text('common.aValidResponseCouldNotBeObtained')
        : null;
  const snapshot = {
    accountID: account.data?.user.id ?? null,
    config,
    home: companion
      ? {
          current:
            companion.match && 'self' in companion.match.view
              ? {
                  id: companion.match.id,
                  phase: companion.match.phase,
                  phaseSeq: companion.match.decision_id,
                  decisionID: companion.match.decision_id,
                  you: companion.match.seat,
                  profiles: [0, 1].map((seat) =>
                    seat === companion.match!.seat
                      ? { kind: 'anonymous' }
                      : { kind: 'ai', displayName: companion.opponent },
                  ),
                  view: {
                    ...companion.match.view,
                    ...(!companion.readOnly && companion.match.decision_id
                      ? {}
                      : { legal_actions: [], choice: null }),
                  },
                }
              : null,
          queue: null,
          latestResult: null,
        }
      : (home ?? null),
    companion: !!companion,
    readOnly: companion?.readOnly,
    accepting,
    blocked: companion?.busy ?? duel.blocked,
    retryPending: companion?.busy ?? (duel.pending || (!duel.uncertain && duel.retryingRead)),
    uncertain: duel.uncertain,
    hostDialog: rankings || (!!proof && proof.accountID === (account.data?.user.id ?? null)),
    canRematch: rematchFor?.accountID === (account.data?.user.id ?? null),
    remaining,
    error: feedback ?? bridgeError,
    availableCredits: formatCredits(spendableGameCredits(wallets).total),
  };
  const mounted = frameStatus?.accountID === snapshot.accountID && frameStatus.status === 'mounted';
  useLayoutEffect(() => {
    const target = focusOnMount.current;
    focusOnMount.current = null;
    // Wait until the frame is interactive and the loading controls have left the DOM.
    if (mounted && target && target === frame.current && document.activeElement === document.body)
      target.focus({ preventScroll: true });
  }, [mounted]);
  // Avoid tail calls to postMessage in both directions (see platform.js).
  const send = (message: Record<string, unknown>) => {
    frame.current?.contentWindow?.postMessage({ channel, ...message }, location.origin);
  };
  const viewport = () => {
    const node = frame.current;
    const rect = node?.getBoundingClientRect();
    // Client rects include the outer page's scaling. The child positions
    // dialogs in its own CSS pixels, even after the parent scrolls.
    const scale = (rect && node?.offsetHeight && rect.height / node.offsetHeight) || 1;
    const headerBottom =
      document.querySelector('.nb-user-header')?.getBoundingClientRect().bottom ?? 0;
    const visibleTop = Math.max(0, headerBottom, rect?.top ?? 0);
    const visibleBottom = Math.min(innerHeight, rect?.bottom ?? innerHeight);
    return {
      top: Math.max(0, (visibleTop - (rect?.top ?? 0)) / scale),
      height: Math.max(1, (visibleBottom - visibleTop) / scale),
      screenHeight: innerHeight / scale,
      width: node?.clientWidth || innerWidth / scale,
    };
  };
  const publish = useEffectEvent(() =>
    send({ type: 'snapshot', snapshot: { ...snapshot, viewport: viewport() } }),
  );
  useEffect(() => {
    publish();
  });
  const onMessage = useEffectEvent((event: MessageEvent) => {
    if (
      event.origin !== location.origin ||
      event.source !== frame.current?.contentWindow ||
      event.data?.channel !== channel
    )
      return;
    const message = event.data;
    if (message.type === 'failed') {
      setFrameStatus({ accountID: snapshot.accountID, status: 'failed' });
      return;
    }
    if (message.type === 'ready' || message.type === 'mounted') {
      if (message.type === 'mounted') {
        if (fallback.current?.contains(document.activeElement))
          focusOnMount.current = frame.current;
        setFrameStatus({ accountID: snapshot.accountID, status: 'mounted' });
      }
      publish();
      return;
    }
    if (message.type === 'height') {
      if (Number.isFinite(message.height) && message.height > 0 && message.height < 100000)
        setHeight(message.height);
      return;
    }
    if (message.type === 'back') {
      navigate('/games', { state: returnState });
      return;
    }
    if (message.type === 'cancel-read') {
      activeRead.current?.abort();
      activeRead.current = null;
      return;
    }
    if (message.type === 'proof') {
      setProof({ id: message.id, terminal: message.terminal, accountID: snapshot.accountID });
      return;
    }
    if (message.type === 'rankings') {
      setRankings(true);
      return;
    }
    if (message.type === 'companion-entry' && !companion) {
      navigate('?opponent=companion');
      return;
    }
    if (companion) {
      if (message.type === 'retry' && !companion.busy) companion.onRefresh?.();
      if (!companion.busy && !companion.readOnly) {
        if (message.type === 'companion-start') companion.onStart?.(message.deck);
        if (companion.match && message.id === companion.match.id) {
          if (
            message.type === 'action' &&
            companion.match.decision_id &&
            message.decisionID === companion.match.decision_id
          )
            companion.onAction?.(message.action);
          if (message.type === 'surrender') companion.onAbandon?.();
        }
      }
      return;
    }
    if (message.type === 'retry') {
      // A delayed refresh must never retry an operation submitted after the click.
      if (snapshot.retryPending || (message.uncertain ?? false) !== duel.uncertain) return;
      if (duel.uncertain) duel.retry();
      else duel.retryRead();
      return;
    }
    if (message.type === 'queue') {
      if (message.mode !== 'standard') return;
      const displayedHash = config.modes.standard?.termsHash;
      if (!displayedHash || message.termsHash !== displayedHash) {
        setBridgeError(
          t(
            '开局条件变了，请看一眼最新门票再试。',
            'Match settings changed. Check the ticket price and try again.',
          ),
        );
        duel.refresh();
        return;
      }
      setBridgeError(null);
      setRematchFor({ accountID: snapshot.accountID });
      lastIntent.current = {
        kind: 'queue',
        mode: 'standard',
        termsHash: displayedHash,
        loadout: message.deck as Deck,
      };
      duel.run(lastIntent.current);
      return;
    }
    if (message.type === 'rematch' && lastIntent.current) {
      duel.run(lastIntent.current);
      return;
    }
    if (message.type === 'cancel' && queue) {
      duel.run({ kind: 'cancel', id: queue.id, revision: queue.revision });
      return;
    }
    if (
      message.type === 'action' &&
      current &&
      message.id === current.id &&
      (current.decisionID
        ? message.decisionID === current.decisionID
        : !message.decisionID && message.phaseSeq === current.phaseSeq)
    ) {
      duel.run({
        kind: 'action',
        id: current.id,
        phaseSeq: current.phaseSeq,
        decisionID: current.decisionID,
        action: message.action as Action,
      });
      return;
    }
    if (
      message.type === 'surrender' &&
      current &&
      message.id === current.id &&
      message.phaseSeq === current.phaseSeq
    ) {
      duel.run({ kind: 'surrender', id: current.id, phaseSeq: current.phaseSeq });
      return;
    }
    if (message.type !== 'history' && message.type !== 'replay') return;
    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    const { signal } = controller;
    const requestID: number = message.requestID;
    void (async () => {
      try {
        if (message.type === 'history') {
          const page = await readHistory(gwentCodec, message.cursor ?? null, signal);
          if (!signal.aborted) send({ type: 'history', requestID, page });
          return;
        }
        const detail = await readDetail(gwentCodec, message.id, signal);
        if (signal.aborted) return;
        const rounds: DuelRound<View, Round, never>[] = [];
        let cursor: string | null = null;
        do {
          const page: Page<DuelRound<View, Round, never>> = await readRounds(
            gwentCodec,
            message.id,
            false,
            cursor,
            signal,
          );
          if (signal.aborted) return;
          rounds.push(...page.items);
          cursor = page.nextCursor;
        } while (cursor);
        send({
          type: 'replay',
          requestID,
          replay: { result: detail.result, initial: detail.initial, rounds },
        });
      } catch {
        if (!signal.aborted)
          send({
            type: 'read-error',
            requestID,
            message:
              message.type === 'history'
                ? t('对局记录未能加载，请重试。', 'Could not load match history. Try again.')
                : t('回放未能加载，请重试。', 'Could not load the replay. Try again.'),
          });
      } finally {
        if (activeRead.current === controller) activeRead.current = null;
      }
    })();
  });
  useEffect(() => {
    lastIntent.current = null;
    const listener = (event: MessageEvent) => onMessage(event);
    window.addEventListener('message', listener);
    return () => {
      activeRead.current?.abort();
      activeRead.current = null;
      window.removeEventListener('message', listener);
    };
  }, [snapshot.accountID]);
  useEffect(() => {
    const update = () => send({ type: 'viewport', viewport: viewport() });
    const visibility = () =>
      send({ type: 'visibility', visible: document.visibilityState === 'visible' });
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, { passive: true, capture: true });
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, { capture: true });
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  return (
    <div className="gwent-original">
      {!mounted && (
        <div ref={fallback} className="gwent-frame-fallback">
          <GameBackLink
            className="gwent-back-link"
            label={t('← 返回游戏中心', '← Back to game center')}
          />
          <p role="status">
            <GameNavigationText>
              {frameStatus?.accountID === snapshot.accountID && frameStatus.status === 'failed'
                ? t('卡牌界面未能加载。', 'Could not load the card game.')
                : t('正在加载卡牌界面…', 'Loading the card game…')}
            </GameNavigationText>
          </p>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            onClick={() => {
              setFrameStatus(null);
              setFrameVersion((value) => value + 1);
            }}
          >
            <GameNavigationText>{t('重新加载', 'Reload')}</GameNavigationText>
          </button>
        </div>
      )}
      <iframe
        key={`${snapshot.accountID ?? 'guest'}:${frameVersion}`}
        ref={frame}
        className="gwent-original-frame"
        src="/assets/gwent/interface/index.html"
        title={t('AI昆特牌竞技场', 'AI Gwent Arena')}
        inert={!mounted}
        style={{ height: mounted ? height : 1 }}
        sandbox="allow-scripts allow-same-origin allow-downloads allow-popups allow-top-navigation-by-user-activation"
        onError={() => setFrameStatus({ accountID: snapshot.accountID, status: 'failed' })}
        onLoad={() => send({ type: 'snapshot', snapshot: { ...snapshot, viewport: viewport() } })}
      />
      {proof && proof.accountID === snapshot.accountID && (
        <DuelDialog
          className="gwent-host-dialog"
          title={text('common.verifyRandomness')}
          onClose={() => setProof(null)}
        >
          <RandomnessProof game="gwent" id={proof.id} terminal={proof.terminal} />
        </DuelDialog>
      )}
      {rankings && (
        <DuelDialog
          className="gwent-host-dialog"
          title={t('胜场榜', 'Wins leaderboard')}
          onClose={() => setRankings(false)}
        >
          <GwentLeaderboard />
        </DuelDialog>
      )}
    </div>
  );
}
