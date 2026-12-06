import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@shared/components/States';
import { Panel, PanelBody, PanelHead, Segmented, DataTable } from '@shared/components/ui';
import { GamePrivacyControl } from '../common/GamePrivacyControl';
import { PublicGameIdentity } from '../common/PublicGameIdentity';
import { publicIdentity } from '../common/strict';
import { gameRequest } from '../common/request';
import { formatCount } from '@shared/utils/formatNumber';
import { boardKey } from './platform';
import type { Mode } from './harbor/content';

interface Row {
  rank: string;
  score: number;
  is_me: boolean;
  identity: unknown;
}
export function HarborLeaderboard({ paused = false }: { readonly paused?: boolean } = {}) {
  const zh = useTranslation().i18n.resolvedLanguage?.startsWith('zh');
  const [mode, setMode] = useState<Mode>('express');
  const board = useQuery({
    queryKey: [...boardKey, mode],
    queryFn: async ({ signal }) =>
      (
        await gameRequest<{ rows: Row[]; me: Row | null }>(
          '/api/games/bluewhale/leaderboard?mode=' + mode,
          { signal },
        )
      ).data,
    staleTime: 30_000,
    refetchOnWindowFocus: !paused,
    refetchOnReconnect: !paused,
  });
  const rows = [...(board.data?.rows ?? [])];
  if (board.data?.me && !rows.some((r) => r.is_me)) rows.push(board.data.me);
  const title = zh ? '溢出港排行榜' : 'Overflow Harbor leaderboard';
  return (
    <section id="game-rankings">
      <Panel>
        <PanelHead title={title} actions={<GamePrivacyControl />} />
        <PanelBody>
          <Segmented
            label={zh ? '航次' : 'Voyage'}
            value={mode}
            onChange={setMode}
            options={[
              { value: 'express', label: zh ? '急速' : 'Express' },
              { value: 'voyage', label: zh ? '标准' : 'Standard' },
            ]}
          />
          {board.isPending && <LoadingState />}
          {board.error && <ErrorState error={board.error} onRetry={() => void board.refetch()} />}
          {rows.length > 0 ? (
            <DataTable
              caption={title}
              rows={rows}
              rowKey={(r) => r.rank}
              columns={[
                {
                  key: 'rank',
                  header: zh ? '排名' : 'Rank',
                  cell: 'meta',
                  render: (r) => formatCount(r.rank).display,
                },
                {
                  key: 'player',
                  header: zh ? '玩家' : 'Player',
                  cell: 'title',
                  render: (r) => (
                    <PublicGameIdentity
                      identity={publicIdentity(r.identity, 'ranking identity')}
                      isMe={r.is_me}
                      anonymousLabel={zh ? '匿名玩家' : 'Anonymous player'}
                      meLabel={zh ? '你' : 'you'}
                    />
                  ),
                },
                {
                  key: 'score',
                  header: zh ? '最高分' : 'Best score',
                  cell: 'meta',
                  align: 'num',
                  render: (r) => formatCount(r.score).display,
                },
              ]}
            />
          ) : (
            board.data && <p>{zh ? '这个模式还没有成绩。' : 'No scores in this mode yet.'}</p>
          )}
        </PanelBody>
      </Panel>
    </section>
  );
}
