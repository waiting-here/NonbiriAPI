import type { Asset, Condition } from './api';
export function assetName(assets: Asset[], id: string, english: boolean) {
  const a = assets.find((a) => a.id === id);
  return a
    ? english
      ? a.name_en
      : a.name
    : id.startsWith('gacha:card:')
      ? english
        ? 'Card'
        : '卡牌'
      : english
        ? 'Reward'
        : '奖励';
}
export function conditionSummary(
  c: Condition,
  assets: Asset[],
  english: boolean,
  t: (key: string) => string,
  time: (value: unknown) => string,
): string {
  function describe(node: Condition, negated = false): string {
    if (node.op === 'all')
      return negated
        ? english
          ? 'No accounts'
          : '没有符合条件的账号'
        : t('common.rewards.logicOptions.all');
    if (node.op === 'not' && node.children?.length) return describe(node.children[0], !negated);
    if (node.op === 'compare') {
      if (node.field === 'banned') {
        const banned = (node.value === 'true') !== (node.compare === 'ne');
        return t(rewardLabels[banned !== negated ? 'banned' : 'notBanned']);
      }
      const value =
        node.field === 'registered_at' && node.value ? time(Number(node.value)) : node.value;
      const label =
        node.field === 'asset' && node.asset
          ? assetName(assets, node.asset, english)
          : t(fieldLabels[node.field ?? 'level']);
      const operator = node.compare ?? 'gte';
      const opposite: Record<string, string> = {
        eq: 'ne',
        ne: 'eq',
        gt: 'lte',
        gte: 'lt',
        lt: 'gte',
        lte: 'gt',
      };
      const selected = negated ? opposite[operator] : operator;
      const symbol: Record<string, string> = {
        eq: '=',
        ne: '≠',
        gt: '>',
        gte: '≥',
        lt: '<',
        lte: '≤',
      };
      return [label, symbol[selected] ?? t(comparisonLabels[selected]), value || '…'].join(' ');
    }
    const join = node.op === 'and' ? (english ? ' and ' : ' 且 ') : english ? ' or ' : ' 或 ';
    const parts = (node.children ?? []).map((child) => {
      const nested = describe(child);
      return (child.op === 'and' || child.op === 'or') && child.op !== node.op
        ? '(' + nested + ')'
        : nested;
    });
    const group = parts.join(join);
    return negated ? (english ? 'Not (' + group + ')' : '排除（' + group + '）') : group;
  }
  return describe(c);
}

export const rewardLabels: Record<string, string> = {
  code: 'common.rewards.code',
  broadcast: 'common.rewards.broadcast',
  enabled: 'common.rewards.enabled',
  disabled: 'common.rewards.disabled',
  enable: 'common.rewards.enable',
  disable: 'common.rewards.disable',
  send: 'common.rewards.send',
  createCode: 'common.rewards.createCode',
  banned: 'common.rewards.banned',
  notBanned: 'common.rewards.notBanned',
};

export const logicLabels: Record<string, string> = {
  all: 'common.rewards.logicOptions.all',
  and: 'common.rewards.logicOptions.and',
  or: 'common.rewards.logicOptions.or',
  not: 'common.rewards.logicOptions.not',
  compare: 'common.rewards.logicOptions.compare',
};

export const fieldLabels: Record<string, string> = {
  level: 'common.rewards.fields.level',
  donation: 'common.rewards.fields.donation',
  registered_at: 'common.rewards.fields.registered_at',
  registered_days: 'common.rewards.fields.registered_days',
  banned: 'common.rewards.fields.banned',
  asset: 'common.rewards.fields.asset',
};

export const comparisonLabels: Record<string, string> = {
  gte: 'common.rewards.comparisons.gte',
  gt: 'common.rewards.comparisons.gt',
  eq: 'common.rewards.comparisons.eq',
  ne: 'common.rewards.comparisons.ne',
  lte: 'common.rewards.comparisons.lte',
  lt: 'common.rewards.comparisons.lt',
};

export const rejectionLabels: Record<string, string> = {
  unavailable: 'common.rewards.rejections.unavailable',
  conditions: 'common.rewards.rejections.conditions',
  capacity: 'common.rewards.rejections.capacity',
  delivery: 'common.rewards.rejections.delivery',
};
