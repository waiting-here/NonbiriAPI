import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { blueWhaleRules } from '@shared/games/bluewhale';
import { GameBackLink } from '../common/GameBackLink';
import { useRankingDestination } from '../common/rankingNavigation';
import { GameToolbar } from '../common/GameToolbar';
import { GameWallets } from '../common/GameWallets';
import { gameKeys, useGamesSnapshot } from '../common/snapshot';
import { userKeys, useUserSession } from '../../data';
import { GameMoney } from '../common/GameMoney';
import { formatCentis, getBoard } from './boardModel';
import { forgetSavedVoyage } from './savedVoyage';
import { ClosureDetails, RuleClosureHistory } from './RuleClosureHistory';
import { HarborLeaderboard } from './Leaderboard';
import {
  boardKey,
  formatElapsedSeconds,
  harborState,
  markBadgeClaimed,
  type HarborState,
  type BoardTarget,
  sessionKey,
  VoyageRequests,
  type HarborFrame,
  type HarborPhase,
  type HarborWindow,
  type HarborHost,
  type Voyage,
} from './platform';
import '../games.css';
import './host.css';

export function BluewhalePage() {
  const userID = useUserSession().data?.user.id;
  return userID ? <HarborPage key={userID} userID={userID} /> : <LoadingState />;
}

function HarborPage({ userID }: { userID: string }) {
  const { t, i18n } = useTranslation();
  const zh = i18n.resolvedLanguage?.startsWith('zh');
  const client = useQueryClient();
  const [requests] = useState(
    () =>
      new VoyageRequests(userID, () => client.invalidateQueries({ queryKey: gameKeys.snapshot })),
  );
  const [phase, setPhase] = useState<HarborPhase>('home');
  const hasPendingSettlement = requests.pending !== null && requests.pending.action !== 'start';
  const paused = phase === 'sailing' || phase === 'settling' || hasPendingSettlement;
  const snapshot = useGamesSnapshot({ paused });
  const [recoveryID] = useState(() => requests.recoveryID());
  const queryKey = [...sessionKey, userID, recoveryID ?? ''];
  const latest = useQuery({
    queryKey,
    queryFn: ({ signal }) => harborState(signal, recoveryID),
    retry: false,
    refetchOnWindowFocus: !paused,
    refetchOnReconnect: !paused,
  });
  const closedID = latest.data?.pending_closure?.id;
  useRankingDestination(snapshot.isPending || latest.isPending);
  useEffect(() => {
    if (closedID) forgetSavedVoyage(closedID);
  }, [closedID]);
  const [target, setTarget] = useState<BoardTarget>();
  const openBoard = useCallback((selection: BoardTarget) => {
    setTarget(selection);
    requestAnimationFrame(() => {
      const board = document.getElementById('game-rankings');
      board?.scrollIntoView({ block: 'start' });
      board?.querySelector<HTMLElement>('.nb-seg input:checked')?.focus({ preventScroll: true });
    });
  }, []);
  const standing = useCallback(async ({ mode, challenge }: BoardTarget) => {
    const data = await getBoard(mode, 'all', challenge);
    return (data.rows.find((row) => row.is_me) ?? data.me)?.rank;
  }, []);
  const [sound, setSound] = useState(true);
  const frame = useRef<HarborFrame | null>(null);
  const controls = () => (frame.current?.contentWindow as HarborWindow | null)?.harborControls;
  const notifyPhase = useCallback(
    (next: HarborPhase) => {
      setPhase((prev) => {
        const updatedAt = client.getQueryState(gameKeys.snapshot)?.dataUpdatedAt ?? 0;
        if (prev === 'sailing' && next === 'home' && Date.now() - updatedAt >= 10_000) {
          void client.invalidateQueries({ queryKey: gameKeys.snapshot }, { cancelRefetch: false });
        }
        return next;
      });
    },
    [client],
  );
  const refresh = useCallback(
    (result: Voyage) => {
      const key = [...sessionKey, userID, recoveryID ?? ''];
      void client.cancelQueries({ queryKey: key });
      client.setQueryData(key, requests.state);
      void client.invalidateQueries({ queryKey: gameKeys.snapshot }, { cancelRefetch: false });
      if (result.status !== 'playing' || result.standard) {
        void client.invalidateQueries({ queryKey: boardKey }, { cancelRefetch: false });
      }
    },
    [client, userID, requests, recoveryID],
  );
  useEffect(() => {
    if (latest.data !== undefined) requests.reconcile(latest.data);
  }, [requests, latest.data]);
  useEffect(() => {
    if (!frame.current || !snapshot.data || latest.data === undefined) return;
    const config = snapshot.data.bluewhale;
    const host: HarborHost = {
      requests,
      config,
      open: snapshot.data.gamesEnabled && config.enabled && config.available,
      refresh,
      claimBadge: async (id) => {
        const result = await requests.claimBadge(id);
        // A delayed badge receipt must not replace a newer ticket, or recreate
        // a harbor cleared on sign-out. All recovery views share this honor.
        client.setQueriesData<HarborState>(
          { queryKey: [...sessionKey, userID] },
          (current) => current && markBadgeClaimed(current, id),
        );
        void client.invalidateQueries({ queryKey: userKeys.session });
        void client.invalidateQueries({ queryKey: ['user', 'games', 'rankings'] });
        return result;
      },
      openBoard,
      standing,
      notifySound: setSound,
      notifyPhase,
    };
    frame.current.harborHost = host;
    controls()?.update();
  }, [
    requests,
    snapshot.data,
    latest.data,
    refresh,
    openBoard,
    standing,
    notifyPhase,
    client,
    recoveryID,
    userID,
  ]);
  const title = t('user.games.copy.center.bluewhale.title');
  const error = snapshot.error ?? latest.error;
  if ((!snapshot.data || latest.data === undefined) && error)
    return (
      <main className="game-page">
        <GameBackLink />
        <ErrorState
          error={error}
          onRetry={() => {
            void snapshot.refetch();
            void latest.refetch();
          }}
        />
      </main>
    );
  if (!snapshot.data || latest.data === undefined) return <LoadingState />;
  const previous = (latest.data.sealed ?? []).reduce<Voyage | null>(
    (last, saved) =>
      last?.status === 'playing' ||
      (last && (last.terminal_at ?? last.sealed_at ?? 0) >= (saved.sealed_at ?? 0))
        ? last
        : saved,
    latest.data.current,
  );
  const titles = zh
    ? {
        express: '急速',
        voyage: '标准',
        endless: '无尽深潜',
        bossrush: '首领连战',
        escort: '护航救援',
      }
    : {
        express: 'Express',
        voyage: 'Standard',
        endless: 'Endless',
        bossrush: 'Boss Rush',
        escort: 'Rescue',
      };

  return (
    <main className="game-page harbor-page">
      <PageHeader
        back={<GameBackLink />}
        title={title}
        actions={
          <>
            <GameWallets wallets={snapshot.data} />
            <GameToolbar
              sound={{ enabled: sound, toggle: () => controls()?.sound() }}
              items={[
                ...(phase === 'home'
                  ? [
                      {
                        id: 'rules',
                        icon: 'help' as const,
                        label: zh ? '航行手册' : 'Voyage manual (Chinese)',
                        onClick: () => {
                          const opener = document.activeElement;
                          controls()?.rules(opener instanceof HTMLElement ? opener : null);
                        },
                      },
                    ]
                  : []),
                ...(previous
                  ? [
                      {
                        id: 'history',
                        icon: 'audit-trail' as const,
                        label: zh ? '最近航次' : 'Latest voyage',
                        href: '#harbor-last',
                      },
                    ]
                  : []),
                {
                  id: 'credits',
                  icon: 'credits',
                  label: zh ? '积分记录' : 'Credit history',
                  to: '/credits',
                },
                {
                  id: 'rankings',
                  icon: 'trophy',
                  label: zh ? '榜单' : 'Leaderboard',
                  onClick: () => openBoard({ mode: controls()?.mode() ?? 'express' }),
                },
              ]}
            />
          </>
        }
      />
      {!zh && (
        <p>
          Game in Chinese. Entry costs{' '}
          <GameMoney value={snapshot.data.bluewhale.price} wrapThousands /> per voyage. Resuming or
          continuing into Endless is free. Each mode and challenge level has a one-time reward. Open
          a badge with a red dot and press <span lang="zh">领取</span> (Claim) for 10 donation
          credits. Your wallet balances stay the same.
        </p>
      )}
      <iframe
        ref={frame}
        src={'/assets/bluewhale/harbor.html?rules=' + blueWhaleRules}
        title={zh ? '溢出港战场' : 'Overflow Harbor · Chinese game'}
        allowFullScreen
        className="harbor-frame"
      />
      {previous && (
        <section id="harbor-last" className="nb-panel">
          <h2>{zh ? '最近航次' : 'Latest voyage'}</h2>
          <p>
            {titles[previous.mode]}
            {previous.mode !== 'escort' && previous.mode !== 'bossrush'
              ? ' A' + (previous.challenge ?? 0)
              : ''}{' '}
            ·{' '}
            {
              {
                playing: zh ? '航行中' : 'In progress',
                sealed: zh ? '已封存' : 'Sealed',
                completed: zh ? '已通关' : 'Cleared',
                returned: zh ? '已返航' : 'Returned to harbor',
                failed: zh ? '航行中断' : 'Defeated',
                abandoned: zh ? '已返航' : 'Retired',
                cancelled: zh ? '航次已取消' : 'Cancelled',
              }[previous.status]
            }
            {previous.status !== 'playing' && (
              <>
                {' '}
                · {previous.score} {zh ? '分' : 'points'}
                {typeof previous.elapsed_seconds === 'number' &&
                  (previous.elapsed_seconds > 0 || previous.status === 'completed') && (
                    <>
                      {' '}
                      · {zh ? '用时 ' : 'Time '}
                      {previous.elapsed_centis === undefined
                        ? formatElapsedSeconds(previous.elapsed_seconds)
                        : formatCentis(previous.elapsed_centis)}
                    </>
                  )}{' '}
                · {zh ? '通用积分奖励' : 'General rewards'}{' '}
                <GameMoney value={previous.reward} wrapThousands />
              </>
            )}
          </p>
          {previous.closure_reason === 'rules_changed' && (
            <p>
              <ClosureDetails voyage={previous} details={false} />
            </p>
          )}
          {previous.standard && (
            <p>
              {zh ? '标准四班通关' : 'Standard cleared'} ·{' '}
              {formatCentis(previous.standard.elapsed_centis ?? 0)} · {previous.standard.score}{' '}
              {zh ? '分' : 'points'} · {zh ? '通用积分奖励' : 'General rewards'}{' '}
              <GameMoney value={previous.standard.reward} wrapThousands />
            </p>
          )}
        </section>
      )}
      <RuleClosureHistory
        userID={userID}
        titles={titles}
        recovered={
          latest.data.pending_closure?.id !== previous?.id ? latest.data.pending_closure : undefined
        }
      />
      <HarborLeaderboard paused={paused} target={target} />
    </main>
  );
}
