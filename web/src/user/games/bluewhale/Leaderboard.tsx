import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@shared/components/States';
import { Panel, PanelBody, PanelHead, Segmented, DataTable, type DataColumn } from '@shared/components/ui';
import { GamePrivacyControl } from '../common/GamePrivacyControl';
import { PublicGameIdentity } from '../common/PublicGameIdentity';
import { publicIdentity } from '../common/strict';
import { gameRequest } from '../common/request';
import { formatCount } from '@shared/utils/formatNumber';
import {
  boardKey,
  formatElapsedSeconds,
  type BoardKind,
  type BoardResponse,
  type BoardRow,
  type BoardWindow,
} from './platform';
import type { Mode } from './harbor/content';
import './host.css';

export function HarborLeaderboard({ paused = false }: { readonly paused?: boolean } = {}) {
  const zh = useTranslation().i18n.resolvedLanguage?.startsWith('zh');
  const [mode, setMode] = useState<Mode>('express');
  const [boardKind, setBoardKind] = useState<BoardKind>('speedrun');
  const [windowRange, setWindowRange] = useState<BoardWindow>('7d');
  const params = new URLSearchParams({ mode, board: boardKind, window: windowRange });
  const board = useQuery({
    queryKey: [...boardKey, mode, boardKind, windowRange],
    queryFn: async ({ signal }) =>
      (
        await gameRequest<BoardResponse>(
          '/api/games/bluewhale/leaderboard?' + params.toString(),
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
  const columns: DataColumn<BoardRow>[] = [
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
    ...(boardKind === 'speedrun'
      ? ([
          {
            key: 'elapsed',
            header: zh ? '通关用时' : 'Clear time',
            cell: 'meta',
            align: 'num',
            render: (r) => formatElapsedSeconds(r.elapsed_seconds),
          },
          {
            key: 'score',
            header: zh ? '分数' : 'Score',
            cell: 'meta',
            align: 'num',
            render: (r) => formatCount(r.score).display,
          },
        ] satisfies DataColumn<BoardRow>[])
      : ([
          {
            key: 'score',
            header: zh ? '最高分' : 'Best score',
            cell: 'meta',
            align: 'num',
            render: (r) => formatCount(r.score).display,
          },
        ] satisfies DataColumn<BoardRow>[])),
  ];
  return (
    <section id="game-rankings">
      <Panel>
        <PanelHead title={title} actions={<GamePrivacyControl />} />
        <PanelBody>
          <div className="harbor-board-controls">
            <Segmented
              label={zh ? '航次' : 'Voyage'}
              value={mode}
              onChange={setMode}
              options={[
                { value: 'express', label: zh ? '急速' : 'Express' },
                { value: 'voyage', label: zh ? '标准' : 'Standard' },
              ]}
            />
            <Segmented
              label={zh ? '榜单' : 'Board'}
              value={boardKind}
              onChange={setBoardKind}
              options={[
                { value: 'speedrun', label: zh ? '速通榜' : 'Speedrun' },
                { value: 'score', label: zh ? '最高分榜' : 'Best score' },
              ]}
            />
            <Segmented
              label={zh ? '时间范围' : 'Time range'}
              value={windowRange}
              onChange={setWindowRange}
              options={[
                { value: '7d', label: zh ? '最近 7 天' : 'Last 7 days' },
                { value: '30d', label: zh ? '最近 30 天' : 'Last 30 days' },
                { value: 'all', label: zh ? '总榜' : 'All time' },
              ]}
            />
          </div>
          {board.isPending && <LoadingState />}
          {board.error && <ErrorState error={board.error} onRetry={() => void board.refetch()} />}
          {rows.length > 0 ? (
            <DataTable
              caption={title}
              rows={rows}
              rowKey={(r) => (r.is_me ? 'me:' : 'row:') + r.rank}
              columns={columns}
            />
          ) : (
            board.data && (
              <p>
                {boardKind === 'speedrun'
                  ? zh
                    ? '该时间范围内还没有通关记录。'
                    : 'No clears in this time range yet.'
                  : zh
                    ? '该时间范围内还没有成绩。'
                    : 'No scores in this time range yet.'}
              </p>
            )
          )}
        </PanelBody>
      </Panel>
    </section>
  );
}
