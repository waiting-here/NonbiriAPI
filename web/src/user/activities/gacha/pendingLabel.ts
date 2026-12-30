import { bulkTicketOffers, bulkTicketQuantity } from './bulk';
import { cards, themes } from './catalog';
import { shardTicket } from './ticketOffers';
import type { Action, Ticket } from './types';

// Use the original action, not today's prices, the selected tab or a saved
// success message. The player may have reopened the activity in another language.
export function pendingLabel(input: Action, english: boolean): string | null {
  const t = (zh: string, en: string) => (english ? en : zh);
  const tickets = (kind: Ticket, count: number) =>
    t(
      `${kind === 'limited' ? '限定' : '常驻'}券 ×${count}`,
      `${count} ${kind === 'limited' ? 'limited' : 'standard'} ${count === 1 ? 'ticket' : 'tickets'}`,
    );

  switch (input.action) {
    case 'redeem': {
      const bulk = bulkTicketOffers.find(({ id }) => id === input.product);
      if (bulk) return t('积分购买', 'Credits') + ' · ' + tickets(bulk.ticket, bulkTicketQuantity);

      const offer = shardTicket(input.product);
      if (offer) {
        const option =
          input.product === offer.id ? t('月限量', 'Monthly') : t('不限量', 'Unlimited');
        const cost = offer.rarity + t(' 碎片', ' shards');
        return [cost, option, tickets(offer.ticket, offer.quantity)].join(' · ');
      }

      const card = cards.find(({ id }) => id === input.product);
      return card
        ? t('碎片兑换', 'Spend shards') + ' · ' + t(card.name, card.name_en)
        : t('商店兑换', 'Shop exchange');
    }
    case 'claim': {
      const theme = themes.find(({ id }) => id === input.theme);
      const label = t('领取集齐奖励', 'Claim reward');
      return theme ? label + ' · ' + t(theme.name, theme.name_en) : label;
    }
    case 'check-in':
    case 'limited-check-in':
      return (
        t('签到', 'Check in') +
        ' · ' +
        tickets(input.action === 'limited-check-in' ? 'limited' : 'permanent', 1)
      );
    default:
      return null;
  }
}
