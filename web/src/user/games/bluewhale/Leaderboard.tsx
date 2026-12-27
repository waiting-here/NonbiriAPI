import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@shared/components/States';
import {
  Panel,
  PanelBody,
  PanelHead,
  Segmented,
  DataTable,
  type DataColumn,
} from '@shared/components/ui';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { maxBlueWhaleChallenge } from '@shared/games/bluewhale';
import { formatCount } from '@shared/utils/formatNumber';
import { GamePrivacyControl } from '../common/GamePrivacyControl';
import { PublicGameIdentity } from '../common/PublicGameIdentity';
import { publicIdentity } from '../common/strict';
import {
  boardQueryKey,
  formatCentis,
  getBoard,
  hasChallenge,
  type BoardRow,
  type BoardWindow,
} from './boardModel';
import type { BoardTarget } from './platform';
import type { Mode } from './harbor/content';
import './host.css';

function depth(progress: number, zh: boolean) {
  const watch = Math.ceil(progress / 2);
  if (progress % 2) return zh ? `第${watch}班精英已清` : `Watch ${watch} · elites cleared`;
  return zh ? `已通${watch}班` : `${watch} watches cleared`;
}
function build(id: string, zh: boolean) {
  const names: Record<string, string> = zh
    ? { salvo: '弹幕', circuit: '环链', wake: '冲刺' }
    : { salvo: 'Barrage', circuit: 'Circuit', wake: 'Dash' };
  return names[id] ?? '—';
}
function initialSelection(target?: BoardTarget) {
  return {
    target,
    mode: target?.mode ?? 'express',
    challenge: target?.challenge,
    window: target?.window ?? '7d',
    requested: !!target,
  };
}

type Props = { readonly paused?: boolean; readonly target?: BoardTarget };
export function HarborLeaderboard({ paused = false, target }: Props = {}) {
  const zh = !!useTranslation().i18n.resolvedLanguage?.startsWith('zh');
  const [selection, setSelection] = useState(() => initialSelection(target));
  if (selection.target !== target) setSelection(initialSelection(target));
  const { mode, challenge, window } = selection;
  const board = useQuery({
    queryKey: boardQueryKey(mode, window, challenge),
    queryFn: ({ signal }) => getBoard(mode, window, challenge, signal),
    staleTime: 30_000,
    // A paused voyage can still leave fullscreen and open a particular ranking.
    enabled: !paused || selection.requested,
    refetchOnWindowFocus: paused ? false : undefined,
    refetchOnReconnect: paused ? false : undefined,
  });
  const entries = [...(board.data?.rows ?? [])];
  if (board.data?.me && !entries.some((r) => r.is_me)) entries.push(board.data.me);
  const rows = entries.map((entry, index) => ({ ...entry, position: index }));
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
        <div className="harbor-contender">
          <PublicGameIdentity
            identity={publicIdentity(r.identity, 'ranking identity')}
            isMe={r.is_me}
            anonymousLabel={zh ? '匿名玩家' : 'Anonymous player'}
            meLabel={zh ? '你' : 'you'}
          />
          {r.live && (
            <span className="harbor-live">
              {mode === 'endless' ? (zh ? '深潜中' : 'Diving') : zh ? '连战中' : 'On a streak'}
            </span>
          )}
        </div>
      ),
    },
  ];
  function metric(key: string, header: string, render: (r: BoardRow) => string) {
    columns.push({ key, header, render, cell: 'meta', align: 'num' });
  }
  if (hasChallenge(mode)) metric('challenge', zh ? '进阶' : 'Challenge', (r) => 'A' + r.challenge);
  if (mode === 'endless')
    metric('progress', zh ? '深潜进度' : 'Depth', (r) => depth(r.progress, zh));
  if (mode === 'bossrush')
    metric('progress', zh ? '首领击破' : 'Bosses defeated', (r) => String(r.progress));
  if (mode === 'escort') {
    metric('progress', zh ? '获救批次' : 'Groups rescued', (r) => String(r.progress));
    metric('overloads', zh ? '过载次数' : 'Overloads', (r) => String(r.overloads));
    metric('damage', zh ? '船体损血' : 'Hull damage', (r) => (r.loss_tenths / 10).toFixed(1));
  }
  metric(
    'time',
    mode === 'express' || mode === 'voyage'
      ? zh
        ? '通关用时'
        : 'Clear time'
      : zh
        ? '达成用时'
        : 'Time',
    (r) => formatCentis(r.elapsed_centis),
  );
  metric('score', zh ? '分数' : 'Score', (r) => formatCount(r.score).display);
  if (mode === 'bossrush') metric('build', zh ? '开局流派' : 'Build', (r) => build(r.build, zh));
  return (
    <section id="game-rankings" tabIndex={-1}>
      <Panel>
        <PanelHead title={title} actions={<GamePrivacyControl />} />
        <PanelBody>
          <div className="harbor-board-controls">
            <Segmented<Mode>
              label={zh ? '玩法' : 'Mode'}
              value={mode}
              onChange={(next) =>
                setSelection({ ...selection, requested: true, mode: next, challenge: undefined })
              }
              options={[
                { value: 'express', label: zh ? '急速航次' : 'Express' },
                { value: 'voyage', label: zh ? '标准航次' : 'Standard' },
                { value: 'endless', label: zh ? '无尽深潜' : 'Endless' },
                { value: 'bossrush', label: zh ? '首领连战' : 'Boss rush' },
                { value: 'escort', label: zh ? '护航救援' : 'Escort' },
              ]}
            />
            <div className="harbor-board-filters">
              <Segmented<BoardWindow>
                label={zh ? '时间范围' : 'Time range'}
                value={window}
                onChange={(next) => setSelection({ ...selection, requested: true, window: next })}
                options={[
                  { value: '7d', label: zh ? '近 7 天' : 'Last 7 days' },
                  { value: '30d', label: zh ? '近 30 天' : 'Last 30 days' },
                  { value: 'all', label: zh ? '总榜' : 'All time' },
                ]}
              />
              {hasChallenge(mode) && (
                <WrappingSelect
                  aria-label={zh ? '进阶等级' : 'Challenge level'}
                  value={challenge === undefined ? '' : String(challenge)}
                  options={[
                    { value: '', label: zh ? '全部进阶' : 'All levels' },
                    ...Array.from({ length: maxBlueWhaleChallenge + 1 }, (_, a) => ({
                      value: String(a),
                      label: 'A' + a,
                    })),
                  ]}
                  onChange={(e) =>
                    setSelection({
                      ...selection,
                      requested: true,
                      challenge: e.target.value === '' ? undefined : Number(e.target.value),
                    })
                  }
                />
              )}
            </div>
          </div>
          {board.isLoading && <LoadingState />}
          {board.error && <ErrorState error={board.error} onRetry={() => void board.refetch()} />}
          {rows.length > 0 ? (
            <DataTable
              caption={title}
              rows={rows}
              rowKey={(r) => String(r.position)}
              columns={columns}
            />
          ) : (
            board.data && (
              <p>
                {zh ? '当前筛选范围内还没有达标记录。' : 'No qualifying runs match these filters.'}
              </p>
            )
          )}
        </PanelBody>
      </Panel>
    </section>
  );
}
