import type { TFunction } from 'i18next';
import { directionUnits, type Direction } from '@shared/lakenotes/api';
import { formatCount } from '@shared/utils/formatNumber';
import { Money, type ReviewLine } from './Review';
import { GAME_LABEL_KEYS, RPS_MODE_LABEL_KEYS, enumLabel, type ConfigGame } from './gameDraft';
import { gameLabel, modeLabel } from './copy';
import type { Edit } from './changes';

type Text = (zh: string, en: string) => string;
export const searchTerms: Record<ConfigGame, string> = {
  fishing:
    '钓鱼 鱼饵 奶蟹 蓝色大肥鱼 传奇 概率 宝物 倍率 返还 抽成 fishing bait treasure chance rake fees rtp',
  linklink: '连连看 6x8 8x8 10x10 连线 棋盘 价格 link linklink boards prices',
  rps: '三人 猜拳 石头剪刀布 快速 标准 死斗 底注 抽成 时限 匹配 时间 rps rock paper scissors queue timers fees',
  bidding: '竞标 对决 对战 场次 票价 抽成 费用 陪玩 ai bidding duel entry fees',
  likes: '回合制 对战 小游戏 票价 抽成 费用 陪玩 ai likes turn-based battle fees',
  gwent: '昆特牌 对战 票价 抽成 费用 陪玩 ai gwent fees',
  blackjack: '二十一点 21 点 快捷 投入 步长 抽成 费用 对战 blackjack stakes fees quick',
  steadycatch: '稳稳 接住 耐心 门票 首通 奖励 游戏积分 catch entry rewards',
  bluewhale:
    '贪玩 蓝鲸 夜班 门票 首通 奖励 通用积分 急速 标准 无尽 深潜 护航 首领 徽章 荣誉 殊荣 捐赠回馈 honor badges donation credit blue whale express voyage endless escort boss rewards entry ' +
    Array.from({ length: 21 }, (_, i) => 'A' + i).join(' '),
  lakenotes:
    '垂钓 手记 兑换 金币 通用积分 游戏积分 每日上限 期次 lake notes exchange coins daily cap',
};

export function configurationName(name: ConfigGame, t: TFunction, text: Text) {
  return name === 'fishing' || name === 'linklink' || name === 'rps'
    ? t(GAME_LABEL_KEYS[name])
    : gameLabel(name, text);
}

export const levelBands = [
  ['', 'A0', 1],
  ['_a1', 'A1–A3', 3],
  ['_a4', 'A4–A7', 4],
  ['_a8', 'A8–A10', 3],
  ['_a11', 'A11–A13', 3],
  ['_a14', 'A14–A16', 3],
  ['_a17', 'A17–A20', 4],
] as const;

export function describeEdit(change: Edit, t: TFunction, text: Text): ReviewLine {
  const parts = change.path.split('.');
  const name = parts[0] as ConfigGame;
  const key = parts[parts.length - 1];
  const block = parts[parts.length - 2];
  const label = [
    parts[0] === 'master_enabled'
      ? t('admin.games.masterEnabled')
      : configurationName(name, t, text),
  ];
  let unit = text('积分', 'credits');
  let scale: 'bp' | 'amount' | 'whole' = 'amount';
  if (parts[1] === 'modes')
    label.push(
      name === 'rps' ? enumLabel(t, RPS_MODE_LABEL_KEYS, parts[2]) : modeLabel(parts[2], text),
    );
  if (parts[1] === 'specs') label.push(parts[2].replace('x', '×'));
  if (parts[1] === 'exchanges') {
    label.push(t(`common.lakeNotes.${parts[2]}`));
    const direction = parts[2] as Direction;
    const asset = directionUnits[direction][key === 'target_amount' ? 1 : 0];
    if (asset === 'coins') scale = 'whole';
    unit = t(`common.lakeNotes.${asset}`);
  }
  const labels: Record<string, string> = {
    worm: t('admin.games.worm'),
    lure: t('admin.games.lure'),
    premium: t(block === 'rtp_percent' ? 'admin.games.premiumRTP' : 'admin.games.premium'),
    standard: t('admin.games.standardRTP'),
    bottle: t('admin.games.bottle'),
    clover: t('admin.games.clover'),
    shell: t('admin.games.shell'),
    blue_fish_chance_bps: text('蓝色大肥鱼概率', 'Blue-fish probability'),
    milk_crab_chance_bps: text('奶蟹概率', 'Milk-crab probability'),
    queue_seconds: t('admin.games.rps.deadlines.queue'),
    gesture_seconds: t('admin.games.rps.deadlines.gesture'),
    dealer_seconds: t('admin.games.rps.deadlines.dealer'),
    follower_seconds: t('admin.games.rps.deadlines.follower'),
    base: text('底注', 'Base stake'),
    price: text('门票', 'Entry'),
    ticket: text('每人票价', 'Entry per player'),
    min_stake: text('最小投入', 'Minimum stake'),
    max_stake: text('最大投入', 'Maximum stake'),
    default_stake: text('默认投入', 'Default stake'),
    stake_step: text('步长', 'Step'),
    quick_stakes: text('快捷金额', 'Quick amounts'),
    source_amount: t('admin.lakeNotes.source'),
    target_amount: t('admin.lakeNotes.target'),
    daily_source_limit: t('admin.lakeNotes.dailySourceLimit'),
    first_clear_reward: text('首通奖励', 'First-clear reward'),
  };
  if (block === 'rake_bp' || block === 'pumps_bp') {
    label.push(t(`admin.games.rps.pumps.${key}`) + text('抽成', ' fee'));
    scale = 'bp';
  } else if (key.includes('_first_clear_reward')) {
    const [mode, suffix] = key.split('_first_clear_reward');
    label.push(
      mode === 'bossrush'
        ? text('首领连战', 'Boss rush')
        : mode === 'escort'
          ? text('护航救援', 'Escort')
          : [
              modeLabel(mode, text),
              levelBands.find(([s]) => s === suffix)?.[1],
              text('每级', 'per level'),
            ].join(' '),
    );
    unit = text('通用积分', 'general credits');
  } else if (labels[key]) {
    label.push(labels[key]);
    if (key === 'first_clear_reward') unit = text('游戏积分', 'game credits');
    if (key.endsWith('_bps')) scale = 'bp';
    if (block === 'treasure_multipliers') {
      scale = 'whole';
      unit = text('倍', '×');
    }
    if (block === 'rtp_percent') {
      scale = 'whole';
      unit = '%';
    }
    if (key.endsWith('_seconds')) {
      scale = 'whole';
      unit = text('秒', 's');
    }
  }
  function value(v: Edit['before']): React.ReactNode {
    if (typeof v === 'boolean') return v ? text('开启', 'On') : text('关闭', 'Off');
    if (Array.isArray(v))
      return v.length ? (
        <>
          {v.map((amount, i) => (
            <span key={i}>
              {i ? ' / ' : ''}
              {value(amount)}
            </span>
          ))}
        </>
      ) : (
        text('无快捷按钮', 'No quick buttons')
      );
    if (typeof v === 'number')
      return Number.isFinite(v)
        ? scale === 'bp'
          ? v / 100 + '%'
          : formatCount(v).display + ' ' + unit
        : text('请检查', 'Check value');
    if (!v) return key === 'daily_source_limit' ? text('不限', 'Unlimited') : text('留空', 'Empty');
    if (!/^\d+(\.\d+)?$/.test(v)) return v;
    return scale === 'whole' ? (
      formatCount(v).display + ' ' + unit
    ) : (
      <Money value={v} unit={unit} />
    );
  }
  return {
    path: change.path,
    label: label.join(' · '),
    before: value(change.before),
    after: value(change.after),
    latest: value(change.latest),
    conflict: change.conflict,
  };
}
