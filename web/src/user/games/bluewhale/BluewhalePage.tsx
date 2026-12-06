import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { GameBackLink } from '../common/GameBackLink';
import { GameToolbar } from '../common/GameToolbar';
import { GameWallets } from '../common/GameWallets';
import { gameKeys, useGamesSnapshot } from '../common/snapshot';
import { useUserSession } from '../../data';
import { HarborLeaderboard } from './Leaderboard';
import {
  boardKey,
  formatElapsedSeconds,
  latestVoyage,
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
  const [requests] = useState(() => new VoyageRequests(userID));
  const [phase, setPhase] = useState<HarborPhase>('home');
  const hasPendingSettlement = requests.pending !== null && requests.pending.action !== 'start';
  const paused = phase !== 'home' || hasPendingSettlement;
  const snapshot = useGamesSnapshot({ paused });
  const queryKey = [...sessionKey, userID];
  const latest = useQuery({
    queryKey,
    queryFn: ({ signal }) => latestVoyage(signal),
    retry: false,
    refetchOnWindowFocus: !paused,
    refetchOnReconnect: !paused,
  });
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
      client.setQueryData([...sessionKey, userID], result);
      void client.invalidateQueries({ queryKey: gameKeys.snapshot }, { cancelRefetch: false });
      if (result.status !== 'playing') {
        void client.invalidateQueries({ queryKey: boardKey }, { cancelRefetch: false });
      }
    },
    [client, userID],
  );
  useEffect(() => {
    if (!frame.current || !snapshot.data || latest.data === undefined) return;
    requests.reconcile(latest.data);
    const config = snapshot.data.bluewhale;
    const host: HarborHost = {
      requests,
      config,
      open: snapshot.data.gamesEnabled && config.enabled && config.available,
      refresh,
      notifySound: setSound,
      notifyPhase,
    };
    frame.current.harborHost = host;
    controls()?.update();
  }, [requests, snapshot.data, latest.data, refresh, notifyPhase]);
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
  const previous = latest.data;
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
                {
                  id: 'rules',
                  icon: 'help',
                  label: zh ? '航行手册' : 'Voyage manual (Chinese)',
                  onClick: () => {
                    frame.current?.scrollIntoView({ block: 'center' });
                    controls()?.rules();
                  },
                },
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
                  href: '#game-rankings',
                },
              ]}
            />
          </>
        }
      />
      {!zh && (
        <p>
          Game content in Chinese. Entry {snapshot.data.bluewhale.price} credits. Express first
          clear:{' '}
          {snapshot.data.bluewhale.express_first_cleared
            ? 'already cleared'
            : snapshot.data.bluewhale.express_first_clear_reward + ' general credits'}
          . Standard first clear:{' '}
          {snapshot.data.bluewhale.voyage_first_cleared
            ? 'already cleared'
            : snapshot.data.bluewhale.voyage_first_clear_reward + ' general credits'}
          . Subsequent clears award no credits.
        </p>
      )}
      <iframe
        ref={frame}
        src="/assets/bluewhale/harbor.html"
        title={zh ? '溢出港战场' : 'Overflow Harbor · Chinese game'}
        allowFullScreen
        className="harbor-frame"
      />
      {previous && (
        <section id="harbor-last" className="nb-panel">
          <h2>{zh ? '最近航次' : 'Latest voyage'}</h2>
          <p>
            {previous.mode === 'express' ? (zh ? '急速' : 'Express') : zh ? '标准' : 'Standard'} ·{' '}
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
                      {formatElapsedSeconds(previous.elapsed_seconds)}
                    </>
                  )}{' '}
                · {previous.reward} {zh ? '通用积分奖励' : 'general credits earned'}
              </>
            )}
          </p>
        </section>
      )}
      <HarborLeaderboard paused={paused} />
    </main>
  );
}
