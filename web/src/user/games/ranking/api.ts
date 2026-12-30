import { decoded, queryPath } from '@shared/operations/api';
import { normalizePageMetadata, validatePageResponse } from '@shared/operations/pageNumbers';
import {
  booleanValue,
  creditsValue,
  decimalValue,
  enumValue,
  responseRecord,
  invalidResponse,
  publicIdentity,
  unixTime,
} from '../common/strict';

// Games that contribute settlements to both rolling overall boards.
// A game can have a lobby card without contributing (for example Lake Notes).
export const overallRankGames = [
  'fishing',
  'linklink',
  'rps',
  'bidding',
  'likes',
  'blackjack',
  'gwent',
  'steadycatch',
  'bluewhale',
] as const;

export type RankBoard =
  | 'charity'
  | 'game_charity'
  | 'bidding'
  | 'blackjack'
  | 'game_net_profit'
  | 'fishing_net_profit'
  | 'blackjack_net_profit'
  | 'bidding_net_profit';
export type RankWindow = '7d' | '30d' | 'history';

export function isNetProfitBoard(board: RankBoard) {
  return (
    board === 'game_net_profit' ||
    board === 'fishing_net_profit' ||
    board === 'blackjack_net_profit' ||
    board === 'bidding_net_profit'
  );
}

function row(value: unknown) {
  const v = responseRecord(value, ['rank', 'amount', 'is_me', 'identity']);
  return {
    rank: decimalValue(v.rank, { bits: 128, positive: true }, 'rank'),
    amount: creditsValue(v.amount, { positive: true }, 'rank amount'),
    isMe: booleanValue(v.is_me, 'rank owner'),
    identity: publicIdentity(v.identity, 'rank identity'),
  };
}

export function normalizeRanking(value: unknown, board: RankBoard, window: RankWindow, page = '1') {
  if (isNetProfitBoard(board) && window !== '7d') invalidResponse('rank window');
  const bidding = board === 'bidding_net_profit';
  const v = responseRecord(
    value,
    [
      'as_of',
      'statistics_start',
      'window',
      'rows',
      'me',
      ...(bidding ? ['rebuild_status', 'missing_events'] : []),
    ],
    [
      ...(board === 'charity' ? ['pagination'] : []),
      ...(bidding ? ['history_coverage_start'] : []),
    ],
  );
  const asOf = unixTime(v.as_of, 'rank as of');
  const statisticsStart = unixTime(v.statistics_start, 'statistics start');
  if (
    enumValue(v.window, ['7d', '30d', 'history'], 'rank window') !== window ||
    statisticsStart > asOf
  )
    invalidResponse('rank window');
  if (!Array.isArray(v.rows) || v.rows.length > 20) invalidResponse('rank rows');
  const rows = v.rows.map(row);
  const me = v.me === null ? null : row(v.me);
  const pagination = board === 'charity' ? normalizePageMetadata(v.pagination) : null;
  const rebuildStatus = bidding
    ? enumValue(
        v.rebuild_status,
        ['pending', 'scanning', 'publishing', 'completed'] as const,
        'bidding rebuild',
      )
    : null;
  const missingEvents = bidding
    ? decimalValue(v.missing_events, { bits: 128 }, 'missing events')
    : null;
  const historyCoverageStart =
    bidding && v.history_coverage_start !== undefined
      ? unixTime(v.history_coverage_start, 'history coverage')
      : null;
  if (bidding && rebuildStatus !== 'completed' && (rows.length !== 0 || me !== null))
    invalidResponse('unpublished bidding board');
  if (pagination) {
    validatePageResponse(pagination, page, 20);
    if (me !== null) invalidResponse('charity extra row');
  }
  if (new Set(rows.map((row) => row.rank)).size !== rows.length) invalidResponse('duplicate rank');
  if (me && !me.isMe) invalidResponse('rank owner');
  return {
    asOf,
    statisticsStart,
    window,
    rows,
    me,
    pagination,
    rebuildStatus,
    missingEvents,
    historyCoverageStart,
  };
}

export function loadRanking(
  board: RankBoard,
  window: RankWindow,
  page: string,
  signal: AbortSignal,
) {
  const netPaths = {
    game_net_profit: '/api/games/leaderboards/net-profit',
    fishing_net_profit: '/api/games/fishing/net-profit',
    blackjack_net_profit: '/api/games/blackjack/net-profit',
    bidding_net_profit: '/api/games/bidding/net-profit',
  };
  const path =
    board === 'charity'
      ? '/api/charity/leaderboard'
      : board === 'game_charity'
        ? '/api/games/leaderboards/charity'
        : board in netPaths
          ? netPaths[board as keyof typeof netPaths]
          : `/api/games/${board}/leaderboard`;
  return decoded(
    queryPath(path, board === 'charity' ? { page } : board === 'game_charity' ? {} : { window }),
    (value) => normalizeRanking(value, board, window, page),
    { signal },
  );
}
