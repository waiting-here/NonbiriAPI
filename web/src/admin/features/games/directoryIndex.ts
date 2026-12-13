// Shared by the game editor and the station search. Keep the editor out of the shell bundle.
export const moduleNames = [
  'fishing',
  'linklink',
  'rps',
  'bidding',
  'likes',
  'blackjack',
  'gwent',
  'steadycatch',
  'bluewhale',
  'lakenotes',
] as const;

export type ConfigGame = (typeof moduleNames)[number];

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
