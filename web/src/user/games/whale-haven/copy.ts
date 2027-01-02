import { exceedsCodePointLimit } from '@shared/utils/textLimits';
import { useTranslation } from 'react-i18next';
import { costWithCoupon, type Profile } from './api';
import { CONCH_GACHA_POOL, FEED_CATALOG } from './game/catalog';
import type { FeedItemId, GameSnapshot } from './game/types';

export function useWhaleText() {
  const { i18n } = useTranslation();
  const english = (i18n.resolvedLanguage ?? i18n.language).startsWith('en');
  return (zh: string, en: string) => (english ? en : zh);
}

export function whaleNameProblem(raw: string, t: ReturnType<typeof useWhaleText>) {
  const name = raw.trim();
  if (exceedsCodePointLimit(name, 10)) {
    return t('昵称最多 10 个字，请缩短后再保存。', 'Use up to 10 characters for the nickname.');
  }
  if (/[\p{Cc}\p{Cs}]/u.test(name)) {
    return t(
      '请移除昵称中的控制字符或无效字符。',
      'Remove control or invalid characters from the nickname.',
    );
  }
  return '';
}

export function formatBowlGrams(grams: number, spaced = false): string {
  const unit = spaced ? ' g' : 'g';
  if (!Number.isFinite(grams) || grams <= 0) return '0' + unit;
  if (grams < 1) return '<1' + unit;
  return Math.round(grams) + unit;
}

function bowlSpace(grams: number, capacity: number) {
  if (grams >= capacity) return 'full';
  // Even a very small bowl may take its first serving, subject to spill confirmation.
  if (grams > 0 && capacity - grams <= 10) return 'nearly-full';
  return 'available';
}

export function bowlRefillStatusLabel(
  troughGrams: number,
  troughCapacity: number,
  t: ReturnType<typeof useWhaleText>,
): string {
  const space = bowlSpace(troughGrams, troughCapacity);
  if (space === 'full') return t('已满碗', 'Bowl full');
  if (space === 'nearly-full') return t('接近满碗', 'Nearly full');
  return t('+ 添饭', '+ Refill');
}

export function bowlRefillProblem(
  home: GameSnapshot['home'],
  capacity: number,
  feed: FeedItemId,
  t: ReturnType<typeof useWhaleText>,
) {
  if (feed === 'berry_teacake') return '';
  if (home.troughGrams > 0 && home.troughFeedType !== feed)
    return t('等碗里的主粮吃完，再换这一种。', 'Wait until the bowl is empty to switch foods.');
  const space = bowlSpace(home.troughGrams, capacity);
  if (space === 'full')
    return t('饭碗已满，等吃掉一些再添。', 'The bowl is full. Wait until there’s room.');
  if (space === 'nearly-full')
    return t(
      '碗里要空出超过 10 克才能再添。',
      'Wait until there’s more than 10 g of room in the bowl.',
    );
  return '';
}

export function feedDisplayName(id: FeedItemId, t: ReturnType<typeof useWhaleText>): string {
  const english = {
    silver_fish: 'Rice bowl',
    sweet_shrimp: 'Token rice bowl',
    chazuke: 'Ochazuke rice bowl',
    berry_teacake: 'Seaweed rice ball',
  };
  return t(FEED_CATALOG[id].name, english[id]);
}

export function feedSubtitleText(id: FeedItemId, t: ReturnType<typeof useWhaleText>): string {
  const english = {
    silver_fish: 'Soft white rice for your whale to enjoy from the bowl.',
    sweet_shrimp: 'Rice topped with concentrated Tokens, best enjoyed slowly.',
    chazuke: 'Savory dashi tea over hot rice.',
    berry_teacake: 'A hand-fed rice ball that improves satiety, mood and bond.',
  };
  return t(FEED_CATALOG[id].subtitle, english[id]);
}

export function conchRewardCopy(id: string | undefined, t: ReturnType<typeof useWhaleText>) {
  const prize = CONCH_GACHA_POOL.find((item) => item.id === id);
  if (!prize) return;
  return {
    name: t(...prize.name),
    destination:
      prize.id === 'affection_candy'
        ? t('小鲸已当场吃掉。', 'Your whale ate it right away.')
        : t(
            '已存入背包，可在「海螺扭蛋与道具」查看。',
            'You can find it under Conch draws and boosts in your bag.',
          ),
  };
}

export function unlockPriceText(
  profile: Profile,
  basePrice: number,
  t: ReturnType<typeof useWhaleText>,
) {
  const price = costWithCoupon(profile, basePrice);
  const total = t(
    `实付 ${price} 枚小鲸币`,
    `Total ${price} whale ${price === 1 ? 'coin' : 'coins'}`,
  );
  if (price < basePrice) {
    const saved = basePrice - price;
    return t(
      `原价 ${basePrice} 枚 · 1 张裁缝券抵 ${saved} 枚 · ${total}`,
      `List price ${basePrice} · One tailor coupon saves ${saved} · ${total}`,
    );
  }
  if (profile.snapshot.home.buffs?.wardrobeDiscountCoupons)
    return t(`${total} · 裁缝券保留`, `${total} · Tailor coupon kept`);
  return total;
}

export function guestVisitLabel(
  guest: Pick<Profile['social']['guests'][number], 'working' | 'allow_hire' | 'hire_blocked'>,
  t: ReturnType<typeof useWhaleText>,
) {
  if (guest.working) return t('正在帮工', 'Working');
  if (guest.hire_blocked === 'quota')
    return t('今日社交鲸币已满', 'Daily social coin limit reached');
  if (guest.hire_blocked === 'wallet_full') return t('暂时无法收取工资', 'Unable to receive wages');
  return guest.allow_hire ? t('愿意帮工', 'Available to hire') : t('只来串门', 'Visiting only');
}

export function visitMealDetail(
  eatenGrams: number,
  values: Profile['settings']['values'],
  paused: boolean | undefined,
  t: ReturnType<typeof useWhaleText>,
) {
  const eaten = Math.floor(eatenGrams * 10) / 10;
  if (paused)
    return t(
      `已吃 ${eaten} 克。屋主的存钱罐满了，收币后继续吃，也可现在召回。`,
      `${eaten} g eaten. Your whale can eat again when the host collects their coins, or you can recall her now.`,
    );
  const progress = t(
    `已吃 ${eaten} / ${values.guest_full_grams} 克`,
    `${eaten} / ${values.guest_full_grams} g eaten`,
  );
  if (values.visit_max_pearls === 0) return progress;
  return t(
    `${progress} · 每 ${values.visit_grams_per_pearl} 克可获 1 枚小鲸币，回家结算`,
    `${progress} · Each ${values.visit_grams_per_pearl} g can earn 1 whale coin on return`,
  );
}
