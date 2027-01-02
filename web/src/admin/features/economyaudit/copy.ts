import { hasOwn } from '@shared/utils/hasOwn';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useRegisteredCopy } from '@shared/i18n/useRegisteredCopy';
import type { Asset } from './api';
const keys = { lakeTitle: 'common.lakeNotes.title' } as const;
export function useEconomyText() {
  const { t } = useRegisteredCopy(keys);
  const { i18n } = useTranslation();
  const isChinese = i18n.resolvedLanguage?.startsWith('zh') ?? false;
  return Object.assign(
    useCallback((zh: string, en: string) => (isChinese ? zh : en), [isChinese]),
    { lakeTitle: t('lakeTitle') },
  );
}
export type Text = ReturnType<typeof useEconomyText>;
export function assetLabel(asset: Asset, t: Text) {
  return {
    general: t('通用悠哉积分', 'General credits'),
    game: t('游戏悠哉积分', 'Game credits'),
    sketch_paper: t('草稿纸', 'Sketch paper'),
    sketch_brush: t('画笔', 'Paint brushes'),
  }[asset];
}
const channels: Record<string, readonly [zh: string, en: string]> = {
  admin: ['后台调账与早期奖励', 'Adjustments and earlier rewards'],
  site_reward: ['站内派发', 'Site rewards'],
  redemption_code: ['兑换码', 'Redemption codes'],
  attendance: ['签到活动', 'Check-in events'],
  treasury: ['平台积分与专款', 'Platform credits and funding'],
  account: ['账号删除', 'Account deletion'],
  checkin: ['签到', 'Check-in'],
  welfare: ['每日低保', 'Daily welfare'],
  thursday: ['疯狂星期四', 'Thursday event'],
  api: ['自用 API', 'Personal API'],
  charity: ['公益 API', 'Charity API'],
  donation: ['捐赠回馈', 'Donation rewards'],
  fishing: ['池塘垂钓', 'Fishing'],
  linklink: ['连连看', 'Link-link'],
  rps: ['三人猜拳', 'Rock paper scissors'],
  bidding: ['竞标对决', 'Bidding duel'],
  likes: ['回合制对战小游戏（测试）', 'Turn-based battle (Test)'],
  gwent: ['AI 昆特牌', 'AI Gwent'],
  bluewhale: ['贪玩蓝鲸（测试）', 'Blue Whale (Test)'],
  steadycatch: ['稳稳地接住你', 'Catch You Steadily'],
  blackjack: ['二十一点', 'Blackjack'],
  onboarding: ['新人奖励', 'Onboarding rewards'],
  loan: ['赛博网贷', 'Cyber loan'],
  picture_book: ['喵帕斯的绘本', 'Picture book'],
  whale_haven: ['鲸鱼湾小筑', 'Whale Haven'],
  fat_fish: ['饲养大肥鱼', 'Feed the Fat Fish'],
  gacha: ['真·抽卡模拟器', 'The Gacha Simulator'],
  inactivity: ['低活跃清理', 'Inactivity cleanup'],
  penalty: ['违规扣减', 'Penalties'],
  unclassified: ['未分类', 'Unclassified'],
};
export function channelLabel(channel: string, t: Text) {
  if (channel === 'lake_notes') return t.lakeTitle;
  return hasOwn(channels, channel) ? t(...channels[channel]) : channel;
}

// Only public, known operation/channel pairs belong in a shareable URL.
// Future operation names stay readable but survive navigation in history state.
const reasons: Record<string, readonly [channel: string | null, zh: string, en: string]> = {
  reward_grant: ['admin', '早期奖励（未细分）', 'Earlier unclassified rewards'],
  site_reward: ['site_reward', '普通派发', 'Standard delivery'],
  redemption_code: ['redemption_code', '普通兑换', 'Standard redemption'],
  attendance_tier: ['attendance', '签到档位奖励', 'Attendance milestone'],
  funded_site_reward: ['site_reward', '专款派发', 'Funded delivery'],
  funded_redemption_code: ['redemption_code', '专款兑换', 'Funded redemption'],
  platform_issue: ['treasury', '增发到平台', 'Issue to platform'],
  platform_retire: ['treasury', '销毁平台持有', 'Retire platform credits'],
  platform_exchange: ['treasury', '平台两种积分互转', 'Platform conversion'],
  pool_transfer: ['treasury', '活动奖池划转', 'Activity pool transfer'],
  fund_deposit: ['treasury', '拨入专款池', 'Allocate award funds'],
  fund_return: ['treasury', '退回平台', 'Return unused funds'],
  charity_retirement: ['charity', '公益实收批量销毁', 'Batch retirement of API fees'],
  fishing_payout: ['fishing', '回收饵价并派奖', 'Retire bait costs and pay prizes'],
  blackjack_payout: ['blackjack', '回收入场费并结算', 'Retire stakes and pay out'],
  admin_user_adjustment: ['admin', '调整用户余额', 'Wallet adjustment'],
  admin_pool_adjustment: ['admin', '旧版奖池增减', 'Past pool adjustment'],
  account_delete_zero: ['account', '余额归零', 'Clear balance'],
  checkin_award: ['checkin', '签到奖励', 'Daily reward'],
  anti_abuse_penalty: ['penalty', '违规扣款', 'Penalty'],
  welfare_claim: ['welfare', '领取低保', 'Claim'],
  thursday_contribution: ['thursday', '投入奖池', 'Contribution'],
  thursday_payout: ['thursday', '分派奖金', 'Payout'],
  thursday_finalize: ['thursday', '奖池结算', 'Pool settlement'],
  forward_reserve: ['api', '请求预扣', 'Request hold'],
  forward_settle: ['api', '结算与补差', 'Settle request'],
  forward_release: ['api', '退还预扣', 'Release hold'],
  charity_reserve: ['charity', '请求预扣', 'Request hold'],
  charity_settle: ['charity', '结算与补差', 'Settle request'],
  charity_release: ['charity', '退还预扣', 'Release hold'],
  donor_reward: ['donation', '捐赠奖励', 'Donation reward'],
  fishing_reserve: ['fishing', '预扣鱼饵费', 'Bait hold'],
  fishing_settle: ['fishing', '渔获结算', 'Settle catch'],
  fishing_release: ['fishing', '退还鱼饵费', 'Bait refund'],
  linklink_entry: ['linklink', '入场费', 'Entry fee'],
  linklink_refund: ['linklink', '退还入场费', 'Entry refund'],
  rps_refund: ['rps', '对局退款', 'Match refund'],
  rps_queue_reserve: ['rps', '排队预扣', 'Queue hold'],
  rps_queue_release: ['rps', '退出排队退款', 'Queue refund'],
  rps_session_start: ['rps', '转入对局', 'Fund match'],
  rps_round_cut: ['rps', '本轮抽成', 'Round fee'],
  rps_terminal: ['rps', '对局结算', 'Settle match'],
  duel_queue_reserve: [null, '排队预扣', 'Queue hold'],
  duel_queue_release: [null, '退出排队退款', 'Queue refund'],
  duel_session_start: [null, '转入对局', 'Fund match'],
  duel_terminal: [null, '对局结算', 'Settle match'],
  ai_ticket: [null, '旧版 AI 对局门票', 'Past paid AI match ticket'],
  ai_terminal: [null, '旧版 AI 对局结算', 'Past paid AI match settlement'],
  blackjack_reserve: ['blackjack', '下注预扣', 'Bet hold'],
  blackjack_settle: ['blackjack', '对局结算', 'Settle match'],
  blackjack_release: ['blackjack', '退还预扣', 'Release hold'],
  bluewhale_ticket: ['bluewhale', '门票', 'Entry ticket'],
  bluewhale_refund: ['bluewhale', '退还门票', 'Ticket refund'],
  bluewhale_reward: ['bluewhale', '首通奖励', 'First-clear reward'],
  bluewhale_badge_reward: ['bluewhale', '徽章捐赠回馈', 'Badge donation credit'],
  catch_ticket: ['steadycatch', '门票', 'Entry ticket'],
  catch_refund: ['steadycatch', '退还门票', 'Ticket refund'],
  catch_reward: ['steadycatch', '首通奖励', 'First-clear reward'],
  game_onboarding_reward: ['onboarding', '游戏新人奖励', 'New player reward'],
  activity_loan: ['loan', '放款与扣款', 'Disbursement and charge'],
  activity_exchange: ['picture_book', '兑换活动币', 'Currency exchange'],
  image_reserve: ['picture_book', '生图预扣', 'Image hold'],
  image_settle: ['picture_book', '生图结算', 'Image charge'],
  image_refund: ['picture_book', '生图退款', 'Image refund'],
  image_delete_finalize: ['picture_book', '删号结算', 'Account closure'],
  inactivity_decay: ['inactivity', '扣减余额', 'Balance deduction'],
  fatfish_unlock: ['fat_fish', '解锁关卡', 'Unlock level'],
  fatfish_ticket: ['fat_fish', '挑战门票', 'Challenge ticket'],
  fatfish_reward: ['fat_fish', '首次达成奖励', 'First achievement reward'],
  fatfish_refund: ['fat_fish', '退还门票', 'Ticket refund'],
  whale_haven_feed_purchase: ['whale_haven', '购买口粮', 'Buy feed'],
  whale_haven_exchange: ['whale_haven', '小鲸币兑出', 'Exchange Whale Coins'],
  lake_entry: ['lake_notes', '入场费', 'Entry fee'],
  lake_exchange: ['lake_notes', '兑换', 'Exchange'],
  lake_collection_reward: ['lake_notes', '钓点图鉴回馈', 'Collection reward'],
  gacha_ticket_purchase: ['gacha', '兑换抽奖券', 'Buy draw tickets'],
  gacha_theme_reward: ['gacha', '主题全收集回馈', 'Set completion reward'],
};
const duelChannels = ['bidding', 'likes', 'gwent', 'unclassified'];
export function publicDrill(kind: string, channel: string) {
  if (!hasOwn(reasons, kind)) return false;
  const source = reasons[kind][0];
  return source === null ? duelChannels.includes(channel) : source === channel;
}

export function reasonLabel(kind: string, t: Text) {
  if (!hasOwn(reasons, kind)) return kind;
  const [, zh, en] = reasons[kind];
  return t(zh, en);
}

export function accountLabel(kind: 'user' | 'pool' | 'external' | 'platform', t: Text) {
  return {
    user: t('用户钱包', 'User wallet'),
    pool: t('奖池', 'Pool'),
    platform: t('平台持有', 'Platform holdings'),
    external: t('发行与回收', 'Issuance and retirement'),
  }[kind];
}
